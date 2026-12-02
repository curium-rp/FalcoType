import { buildStenoGraph } from "./steno-graph-data.js";
import { finite, bucketRate, smoothRate } from "../../graph/graph-model.js";
import { charsAt, wpm } from "../../shared/run-metrics.js";

// A bounded drawing model over the current result's RAM journal. Event IDs stay
// exact even when a long session needs wider drawing buckets. No dictionary or
// matching runs here, and nothing from this model belongs in saved history.

// What every Book graph shares: active time cut into drawing buckets, the
// metric snapshots, and the events the replay can seek to.
export function bookGraphFrame(preview) {
    const duration = Math.max(0, Math.min(preview.duration_ms, preview.through_ms));
    const width = Math.max(1000, Math.ceil(duration / 600)), count = Math.max(1, Math.ceil(duration / width));
    const journal = preview.events.filter(event => event.t <= duration), snapshots = journal.filter(event => finite(event.metrics?.wpm));
    return { duration, width, count, journal, snapshots, byId: new Map(journal.map(event => [event.id, event])),
        events: journal.filter(event => ["stroke", "edit", "target"].includes(event.type)),
        binAt: time => Math.min(count - 1, Math.max(0, Math.ceil(time / width) - 1)),
        // Measured for the whole run: every snapshot carries the counter.
        measured: key => snapshots.length > 0 && snapshots.every(event => finite(event.metrics[key])) };
}

// Each bucket's end, its latest snapshot and WPM, as Monkeytype's history:
// correct characters over the active time so far.
export function bookGraphSamples(frame) {
    const { count, width, duration, snapshots } = frame, rows = [];
    let cursor = 0, latest = null;
    for (let i = 0; i < count; i++) {
        const t = Math.min(duration, (i + 1) * width);
        while (cursor < snapshots.length && snapshots[cursor].t <= t) latest = snapshots[cursor++];
        const metrics = latest?.metrics;
        const chars = finite(metrics?.correct_chars) ? metrics.correct_chars : metrics ? charsAt(metrics.wpm, metrics.elapsed_ms ?? latest.t) : 0;
        rows.push({ t, metrics, wpm: wpm(chars, t) });
    }
    return rows;
}

export function buildBookResultGraph(preview, projector, noRaw = false) {
    if (!preview || preview.released) return { duration: 0, points: [], errors: [], events: [], raw: false, partial: false };
    return preview.input_mode === "steno" ? buildStenoGraph(preview, projector, noRaw) : buildTypedGraph(preview, projector);
}

// QWERTY (and a run with no input yet): letters are the unit, as Monkeytype.
function buildTypedGraph(preview, projector) {
    const frame = bookGraphFrame(preview), { duration, width, count, journal, byId, snapshots, events, binAt, measured } = frame;
    const errors = [];
    for (const entry of projector.errors) {
        const event = byId.get(entry.base.id);
        if (event?.source !== "qwerty") continue;
        const error = entry.base, target = projector.targets.get(error.target_id)?.target;
        errors.push({ ...error, source: "qwerty", stroke_ids: [],
            word: target ? projector.model(target.id).target.slice(error.word_start, error.word_end).join("") : "" });
    }
    errors.sort((a, b) => a.t - b.t || a.id - b.id || a.word_start - b.word_start);
    const bins = Array.from({ length: count }, () => ({ errors: [] }));
    for (const error of errors) bins[binAt(error.t)].errors.push(error);
    const qwerty = preview.input_mode === "qwerty";
    // Raw is the final text at each moment, as Monkeytype's history.
    const raw = qwerty && measured("final_chars");
    // Burst, as Monkeytype: characters entered within each bucket, wrong ones
    // included, from physical key presses. The counter stops for good once
    // input is unmeasured, so the final sample decides.
    const burst = qwerty && finite(snapshots.at(-1)?.metrics.typed_keys);
    // Wrong letters, as Monkeytype: each rise of the failed counter marks its
    // bucket. A later credit lowers the baseline but never erases a mark.
    const wrong = qwerty && measured("failed_attempts") ? new Array(count).fill(0) : null;
    if (wrong) {
        let previous = 0;
        for (const event of snapshots) {
            const failed = event.metrics.failed_attempts;
            if (failed > previous) wrong[binAt(event.t)] += failed - previous;
            previous = failed;
        }
    }
    // Consistency is one score over whole seconds (Raw per second), so it stays
    // in the summary; Burst shows that unevenness per second.
    const rows = bookGraphSamples(frame);
    const rates = burst ? bucketRate(rows, width, row => row.metrics?.typed_keys || 0, 12000) : [];
    const points = rows.map((row, i) => ({ t: row.t, wpm: row.wpm, wrong_letters: wrong ? wrong[i] : null,
        raw: raw && row.t ? wpm(row.metrics?.final_chars, row.t) : null,
        burst: burst ? rates[i] : null, errors: bins[i].errors, strokes: 0 }));
    if (burst) smoothRate(points, "burst");
    return { version: 3, metric_version: 1, time_basis: "active", sample_ms: 1000, mode: preview.input_mode,
        cadence_basis: qwerty ? "raw_per_second" : null,
        duration, width, points, errors, events, raw, burst, spm: false, pauses: [], partial: preview.partial,
        hasStrokes: journal.some(event => event.type === "stroke") };
}
