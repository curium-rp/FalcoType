import { projectRecordingEvents } from "./practice-recording.js";
import { windowRate } from "../graph/graph-model.js";
import { wpm, round1 } from "../shared/run-metrics.js";
import { StenoRhythm, stenoPauses } from "../graph/steno-rhythm.js";

// Graphs are projections of the journal. Rewinds change output, never input effort or errors.
// Steno rhythm is the shared stroke-to-stroke model (graph/steno-rhythm.js), as Book's.
export function buildPracticeMetrics(recording, elapsedMs) {
    const events = projectRecordingEvents(recording);
    const seed = events[0]?.type === "checkpoint" ? events[0] : null;
    const from = Math.max(0, Number(seed?.t) || 0);
    const end = Math.max(from, Math.round(Number(elapsedMs) || 0), events.at(-1)?.t || 0);
    const bucketMs = Math.max(1000, Math.ceil((end - from) / 600));
    const forgiven = new Set(events.filter(e => e.type === "forgive").flatMap(e => e.seqs || []));
    const physicalMisses = new Set(events.filter(e => ["stroke", "input", "skip"].includes(e.type) && e.accurate === false)
        .map(e => e.attemptId));
    const synthetic = new Set();
    const physicalIds = new Set(events.filter(e => e.type === "chord" && e.strokeId).map(e => e.strokeId));
    // A chord is recorded for every physical stroke, an ID-less one too (ID 0).
    // Its graded stroke event then never counts it again; only a recording made
    // before chords were journaled counts strokes from its graded events.
    const hasChords = events.some(e => e.type === "chord");
    const countedPhysical = new Set();
    let correct = Number(seed?.metrics?.correct) || 0;
    let raw = Number(seed?.metrics?.raw) || 0;
    let final = Number.isFinite(seed?.metrics?.final) ? seed.metrics.final : correct;
    const finals = [];
    let strokes = Number(seed?.metrics?.strokes) || 0;
    const rhythm = StenoRhythm.restore(seed?.metrics?.rhythm);
    let errors = 0, undos = 0, skips = 0, cursor = 0;
    // Every physical stroke in order, its * flagged later by its Undo event.
    const points = [], mistakes = [], strokeTimes = [], strokeRows = [], rowByKey = new Map();
    let segment = 0;
    const consume = e => {
        // No interval crosses a pause, as in Book.
        if (e.type === "pause") { rhythm.interrupt(); segment++; }
        if (Number.isFinite(e.matchedChars)) {
            correct = Math.max(0, e.matchedChars);
            final = Number.isFinite(e.finalChars) ? e.finalChars : Math.max(final, correct);
        }
        raw += Math.max(0, Number(e.chars) || 0);
        if ((e.type === "chord" || e.physical !== false && (e.strokeId ? !physicalIds.has(e.strokeId) : !hasChords) &&
            (e.type === "stroke" || (e.type === "undo" && e.strokeId))) && (!e.strokeId || !countedPhysical.has(e.strokeId))) {
            strokes++; strokeTimes.push(e.t);
            const key = e.strokeId ? `stroke:${e.strokeId}` : null, row = { t: e.t, undo: false, segment };
            rhythm.stroke(key, e.t); strokeRows.push(row);
            if (key) rowByKey.set(key, row);
            if (e.strokeId) countedPhysical.add(e.strokeId);
        }
        // An Undo voids its own stroke and the one it took back: lost rhythm.
        // A hand Backspace (the Undo with no stroke ID) beside a raw stroke stream is a
        // correction, not an Undo stroke; without the stream, Plover's `*` arrives only
        // as that Backspace. A `*` stroke always counts, keyboard steno's included.
        if (e.type === "undo") {
            if (e.strokeId || !(e.source === "keyboard" && e.physical)) undos++;
            rhythm.undo(e.strokeId ? `stroke:${e.strokeId}` : null, { removePrevious: !e.noop });
            const row = e.strokeId && rowByKey.get(`stroke:${e.strokeId}`);
            if (row) row.undo = true;
        }
        if (e.type === "skip") skips++;
        const physical = (e.type === "stroke" || (e.type === "input" && e.chars > 0)) && e.accurate === false;
        const fallback = e.type === "mistake" && !physicalMisses.has(e.attemptId) && !synthetic.has(e.attemptId);
        if ((physical || fallback) && !(e.seq && forgiven.has(e.seq))) {
            errors++;
            mistakes.push(e);
            if (fallback) synthetic.add(e.attemptId);
        }
    };
    let previous = from;
    while (previous < end) {
        const boundary = Math.min(end, previous + bucketMs);
        const beforeErrors = errors, beforeUndos = undos, beforeSkips = skips, beforeStrokes = strokes;
        while (cursor < events.length && events[cursor].t <= boundary) consume(events[cursor++]);
        points.push({ t: boundary, wpm: round1(wpm(correct, boundary)), raw: round1(wpm(raw, boundary)),
            spm: null, strokes: strokes - beforeStrokes,
            errors: errors - beforeErrors, undos: undos - beforeUndos, skips: skips - beforeSkips, pause_ms: 0 });
        finals.push(round1(wpm(final, boundary)));
        previous = boundary;
    }
    while (cursor < events.length) consume(events[cursor++]);
    // Strokes/min over the last few seconds, as Book's.
    const rates = windowRate(strokeTimes, points.map(point => point.t), from);
    points.forEach((point, i) => { point.spm = rates[i] === null ? null : round1(rates[i]); });
    // Hesitation, never correction time: judged once every * is known.
    const pauses = stenoPauses(strokeRows);
    for (const pause of pauses) {
        const point = points[Math.min(points.length - 1, Math.max(0, Math.ceil((pause.end - from) / bucketMs) - 1))];
        if (point) point.pause_ms = Math.max(point.pause_ms, pause.ms);
    }
    const consistency = rhythm.consistency;
    return { graph: { version: 3, metric_version: 1, time_basis: "active", cadence_basis: "physical_chord",
        sample_ms: 1000, from_ms: from, duration_ms: end, through_ms: end,
        partial: from > 0 || !!recording?.partial, bucket_ms: bucketMs, points, pauses }, finals, mistakes,
        totals: { correct, raw, final, strokes, rhythm: rhythm.snapshot(), errors, undos, skips }, cadence: rhythm.stats(end),
        wpm: round1(wpm(correct, end)), raw: round1(wpm(raw, end)),
        spm: round1(end ? strokes * 60000 / end : 0), consistency };
}

export function insertedCharacters(previous, next) {
    const before = Array.from(previous || ""), after = Array.from(next || "");
    let prefix = 0, suffix = 0;
    while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
    while (suffix < before.length - prefix && suffix < after.length - prefix &&
        before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
    return after.length - prefix - suffix;
}

export function nearestTimedIndex(rows, time) {
    if (!rows.length) return -1;
    let lo = 0, hi = rows.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (rows[mid].t < time) lo = mid + 1;
        else hi = mid;
    }
    return lo > 0 && Math.abs(rows[lo - 1].t - time) <= Math.abs(rows[lo].t - time) ? lo - 1 : lo;
}
