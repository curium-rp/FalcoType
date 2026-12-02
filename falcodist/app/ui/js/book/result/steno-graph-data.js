// The steno result graph. Steno is timed stroke to stroke, never letter by
// letter, so its pace line is physical Strokes/min instead of QWERTY's Burst
// (a stroke's text is a whole word or phrase: characters per second would only
// track word length). Undo strokes and long pauses mark where the rhythm
// broke; Consistency is one whole-run percent in the summary, never a line.
import { bookGraphFrame, bookGraphSamples } from "./book-result-graph-data.js";
import { finite, windowRate } from "../../graph/graph-model.js";
import { stenoPauses } from "../../graph/steno-rhythm.js";
import { wpm } from "../../shared/run-metrics.js";
const wordOf = (projector, targetId, start, end) => {
    const target = projector.targets.get(targetId)?.target;
    return target ? projector.model(target.id).target.slice(start, end).join("") : "";
};

// Misstrokes. A text replacement is not evidence that a physical stroke was
// wrong: use the correlated Helper grades the replay projector accepted, then
// the replay's own text errors caused by a stroke the Helper did not judge.
function stenoErrors(projector, journal, byId) {
    const errors = [];
    for (const row of projector.rows.values()) {
        if (!row.value.mistake) continue;
        let grade = null;
        for (const version of row.versions) {
            if (!version.mistake) grade = null;
            else if (version.isMiss && !grade) grade = version;
        }
        const event = grade && byId.get(grade.at), word = projector.strokeWords.get(row.base.id);
        if (!event || !word) continue;
        errors.push({ id: event.id, t: event.t, target_id: row.base.target_id,
            word_start: word.start, word_end: word.end, stroke_ids: [row.base.id], source: "steno",
            actual: row.base.outline, expected: grade.expected, output: grade.word,
            word: wordOf(projector, row.base.target_id, word.start, word.end), isPartial: !!grade.isPartial });
    }
    // Skip text errors a verified rewrite later voided (un -> unhappiness), a
    // skipped word, or a stroke the Helper judged either way (a neutral verdict
    // is a valid partial, not a mistake).
    const graded = new Set(errors.flatMap(error => error.stroke_ids));
    for (const event of journal) if (event.type === "feedback") {
        const feedback = event.feedback || {};
        for (const id of [feedback.grade?.stroke_id, ...(feedback.neutral_strokes || [])]) {
            const row = id == null ? null : projector.rawRows?.get(`${event.target_id}:${id}`);
            if (row) graded.add(row.base.id);
        }
    }
    for (const entry of projector.errors) {
        const event = byId.get(entry.base.id), final = entry.versions.at(-1) || {};
        // A replacement lists every stroke it absorbed; only the stroke that
        // caused it is judged. A verdict on an earlier prefix stroke (K, then
        // K/TKOG) says nothing about the later stroke's mistake.
        const cause = event?.raw_event_id ?? entry.base.stroke_ids.at(-1);
        if (event?.source !== "steno" || final.voided_by || entry.base.skipped || final.skipped ||
            entry.base.evidence !== "stroke" || !entry.base.stroke_ids.length || graded.has(cause)) continue;
        const error = entry.base;
        errors.push({ id: event.id, t: event.t, target_id: error.target_id, word_start: error.word_start, word_end: error.word_end,
            stroke_ids: [...error.stroke_ids], source: "steno", output: error.actual,
            word: wordOf(projector, error.target_id, error.word_start, error.word_end), isPartial: false });
    }
    return errors.sort((a, b) => a.t - b.t || a.id - b.id || a.word_start - b.word_start);
}

export function buildStenoGraph(preview, projector, noRaw) {
    const frame = bookGraphFrame(preview), { duration, width, count, journal, byId, events, binAt, measured } = frame;
    const errors = stenoErrors(projector, journal, byId);
    const bins = Array.from({ length: count }, () => ({ errors: [], strokes: 0, undos: 0, pause_ms: 0 }));
    for (const error of errors) bins[binAt(error.t)].errors.push(error);
    // Every physical stroke in order, the * strokes flagged, for the hesitation rule.
    const strokes = [], strokeTimes = [], undoIds = new Set();
    for (const event of journal) {
        if (event.type === "stroke") {
            bins[binAt(event.t)].strokes++; strokeTimes.push(event.t);
            strokes.push({ t: event.t, id: event.detail?.strokeId, undo: false });
        } else if (event.type === "edit" && event.detail?.undo) {
            bins[binAt(event.t)].undos++;
            if (event.detail.strokeId) undoIds.add(event.detail.strokeId);
        }
    }
    for (const stroke of strokes) stroke.undo = !!stroke.id && undoIds.has(stroke.id);
    // A pause is drawn over the gap it measured, from the stroke before to the stroke that ended it.
    const pauses = noRaw ? [] : stenoPauses(strokes);
    for (const pause of pauses) { const bin = bins[binAt(pause.end)]; bin.pause_ms = Math.max(bin.pause_ms, pause.ms); }
    const hasStrokes = bins.some(bin => bin.strokes);
    // With raw strokes, Raw is all text the strokes produced (wrong or later
    // undone included); without, the final text at each moment.
    const rawKey = noRaw ? "final_chars" : "output_chars", raw = measured(rawKey);
    // Measured physical input only: a no-raw-stroke run has no chord timing.
    const spm = !noRaw && hasStrokes;
    const rows = bookGraphSamples(frame);
    const rates = spm ? windowRate(strokeTimes, rows.map(row => row.t)) : [];
    const points = rows.map((row, i) => ({ t: row.t, wpm: row.wpm, wrong_letters: null,
        raw: raw && row.t ? wpm(row.metrics?.[rawKey], row.t) : null, burst: null, spm: spm && rates[i] !== null ? Math.round(rates[i] * 10) / 10 : null,
        errors: bins[i].errors, strokes: bins[i].strokes, undos: bins[i].undos, pause_ms: bins[i].pause_ms }));
    return { version: 4, metric_version: 1, time_basis: "active", sample_ms: 1000, mode: "steno", cadence_basis: "physical_chord",
        duration, width, points, errors, events, raw, burst: false, spm, pauses, partial: preview.partial,
        undos: !noRaw && bins.some(bin => bin.undos), hasStrokes };
}
