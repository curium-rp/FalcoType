// Steno rhythm, measured stroke to stroke. A chord's keys land together, so a
// letter has no timing of its own, and a word can take one stroke or three
// while one stroke can write a phrase, so words have none either: the unit is
// the interval between strokes. QWERTY keeps its own key-rate measures.
//
// - Consistency: Monkeytype's kogasa mapping of the coefficient of variation
//   (sd / mean) of the productive intervals, from one kept stroke to the next.
//   An Undo voids its own stroke and the stroke it took back, so the interval
//   spans the whole correction: a misstroke and its * cost rhythm, as court
//   reporting training treats them.
// - Pause (hesitation): stenoPauses, judged after the run from every physical
//   stroke and its Undo flag. A stall to recall an outline, not a slow but even
//   pace, and never correction time (see stenoPauses).
// - Strokes and Undos: physical chords, once each.
import { kogasa } from "./graph-model.js";

export const PAUSE_FACTOR = 2.5;
export const PAUSE_FLOOR_MS = 500;
const PAUSE_SAMPLE = 16, PAUSE_MIN_SAMPLE = 3;
// Kept strokes an Undo can still take back; older intervals settle into the totals.
const UNDO_REACH = 64, SNAPSHOT_REACH = 11;
const SEEN_LIMIT = 256;
const PENDING_LIMIT = 30000;

const newStats = () => ({ count: 0, mean: 0, m2: 0 });
const add = (stats, value) => {
    const delta = value - stats.mean;
    stats.count++; stats.mean += delta / stats.count;
    stats.m2 = Math.max(0, stats.m2 + delta * (value - stats.mean));
};
const median = values => {
    const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// Hesitation: a stall before a stroke, far longer than this writer's own pace.
// Correction time is not hesitation: a gap into or out of an Undo stroke (the
// misstroke to its *, the * to the retry) is already marked by the error and
// the Undo, and stays out of the pace as well. A long gap before the misstroke
// is still a stall. The pace is the median of the last PAUSE_SAMPLE productive
// gaps; nothing is judged before PAUSE_MIN_SAMPLE of them exist, so there is no
// guessed warm-up limit. Each pause keeps its pace, so a longer stall can be
// drawn darker. `strokes`: [{ t, undo, segment? }] in time order, every
// physical stroke, Undo strokes included; no gap crosses a segment.
export function stenoPauses(strokes) {
    const pauses = [], sample = [];
    for (let i = 1; i < strokes.length; i++) {
        const before = strokes[i - 1], stroke = strokes[i], gap = stroke.t - before.t;
        if ((before.segment ?? 0) !== (stroke.segment ?? 0) || !(gap > 0) || before.undo || stroke.undo) continue;
        if (sample.length >= PAUSE_MIN_SAMPLE) {
            const pace = median(sample);
            if (gap >= Math.max(PAUSE_FLOOR_MS, PAUSE_FACTOR * pace))
                pauses.push({ start: before.t, end: stroke.t, ms: Math.round(gap), pace_ms: Math.max(1, Math.round(pace)) });
        }
        sample.push(gap); if (sample.length > PAUSE_SAMPLE) sample.shift();
    }
    return pauses;
}
// How far past its limit a pause ran, 0 (just over) to 1 (three times over),
// for its shade. A pause saved without its pace sits in the middle.
export function pauseDepth(pause) {
    if (!(pause?.pace_ms > 0)) return .5;
    const limit = Math.max(PAUSE_FLOOR_MS, PAUSE_FACTOR * pause.pace_ms);
    return Math.max(0, Math.min(1, (pause.ms / limit - 1) / 2));
}
const keyOf = detail => detail.strokeId ? `stroke:${detail.strokeId}` : detail.seq ? `seq:${detail.seq}` : null;

export class StenoRhythm {
    constructor() { this.reset(); }
    reset() {
        // Kept strokes still within an Undo's reach: { key, at, segment }.
        this.kept = []; this.settled = newStats(); this.segment = 0;
        this.strokes = 0; this.undos = 0; this.idle = 0;
        this.last = null; this.origin = null;
        this.seen = new Set(); this.undone = new Set(); this.pending = new Map(); this.incomplete = false;
    }
    // Plain numbers for a resumable checkpoint; restore() takes them back.
    // A checkpoint keeps the last SNAPSHOT_REACH kept strokes for a later Undo
    // and settles the rest, so it stays small however long the run.
    snapshot() {
        const settled = { ...this.settled }, cut = Math.max(0, this.kept.length - SNAPSHOT_REACH);
        this.intervals(this.kept.slice(0, cut + 1), value => add(settled, value));
        return { settled, kept: this.kept.slice(cut).map(({ key, at, segment }) => ({ key, at, segment })), segment: this.segment,
            strokes: this.strokes, undos: this.undos, idle: this.idle, last: this.last && { ...this.last },
            origin: this.origin, incomplete: this.incomplete };
    }
    static restore(state) {
        const rhythm = new StenoRhythm(), number = value => Number.isFinite(value) && value >= 0;
        const settled = state?.settled, kept = Array.isArray(state?.kept) ? state.kept : null;
        if (!state || !settled || !number(settled.count) || !number(settled.mean) || !number(settled.m2) || !kept ||
            !kept.every(row => number(row?.at) && Number.isSafeInteger(row.segment)) || !["strokes", "undos", "idle"].every(key => number(state[key]))) return rhythm;
        Object.assign(rhythm, { settled: { count: settled.count, mean: settled.mean, m2: settled.m2 },
            kept: kept.map(row => ({ key: typeof row.key === "string" ? row.key : null, at: row.at, segment: row.segment })),
            segment: Number.isSafeInteger(state.segment) ? state.segment : 0, strokes: state.strokes, undos: state.undos, idle: state.idle,
            last: number(state.last?.at) && Number.isSafeInteger(state.last.segment) ? { at: state.last.at, segment: state.last.segment } : null,
            origin: number(state.origin) ? state.origin : null, incomplete: !!state.incomplete });
        // A checkpoint resumes the same run: the interval into it still counts.
        return rhythm;
    }
    // An application-imposed input barrier: no interval or gap crosses it.
    interrupt() { this.segment++; this.last = null; }
    // A physical stroke at `at` (ms with pauses removed).
    stroke(key, at, segment = this.segment) {
        if (key && this.seen.has(key)) return;
        if (key) { this.seen.add(key); if (this.seen.size > SEEN_LIMIT) this.seen.delete(this.seen.values().next().value); }
        this.strokes++;
        if (!Number.isFinite(at) || at < 0 || this.last && at < this.last.at) return;
        this.origin ??= at;
        if (this.last?.segment === segment) {
            // Clock seconds with no stroke between these two: 0.9s and 3.1s leave seconds 1 and 2 empty.
            this.idle += Math.max(0, Math.floor((at - this.origin) / 1000) - Math.floor((this.last.at - this.origin) / 1000) - 1) * 1000;
        }
        this.last = { at, segment };
        this.kept.push({ key, at, segment });
        if (this.kept.length > UNDO_REACH * 2) this.settle(this.kept.length - UNDO_REACH);
    }
    // Stroke `key` was an Undo: it and (when it actually undid something) the
    // stroke it took back leave the kept chain, so the next kept stroke measures
    // from the one before them.
    undo(key, { removePrevious = true } = {}) {
        if (key && this.undone.has(key)) return;
        if (key) { this.undone.add(key); if (this.undone.size > SEEN_LIMIT) this.undone.delete(this.undone.values().next().value); }
        this.undos++;
        const at = key ? this.kept.findLastIndex(row => row.key === key) : -1;
        if (at < 0) return;
        if (removePrevious && at > 0) this.kept.splice(at - 1, 2);
        else this.kept.splice(at, 1);
    }
    settle(count) {
        const rows = this.kept.splice(0, count);
        // The last settled stroke stays as the anchor of the next interval.
        this.intervals(rows.concat(this.kept[0] ? [this.kept[0]] : []), value => add(this.settled, value));
    }
    intervals(rows, fn) {
        for (let i = 1; i < rows.length; i++) if (rows[i].segment === rows[i - 1].segment) fn(rows[i].at - rows[i - 1].at);
    }
    totals() {
        const stats = { ...this.settled };
        this.intervals(this.kept, value => add(stats, value));
        return stats;
    }
    // No warm-up: a kept stroke with no interval yet has nothing uneven, so it
    // reads 100 like one even gap. Zero-length gaps (no timing) still score none.
    score(stats) { return stats.count === 0 && this.kept.length ? 100 : kogasa(stats); }
    // The whole run's score, as Monkeytype's: one percent for the summary and
    // saved history, never a graph line (the Strokes/min line, Undo marks and
    // pauses already show where the rhythm broke).
    get consistency() { return this.incomplete ? null : this.score(this.totals()); }
    // The saved spacing numbers, empty exactly when Consistency is. `end` is the
    // run's end on the strokes' clock: seconds with no stroke after the last one
    // are idle too, as Monkeytype's AFK seconds run to the end of a test.
    stats(end = null) {
        const stats = this.totals();
        if (this.consistency === null) return { interval_avg_ms: null, interval_sd_ms: null, interval_count: null, idle_ms: null };
        const timed = stats.count > 0;
        const trailing = Number.isFinite(end) && this.last && this.origin !== null
            ? Math.max(0, Math.floor((end - this.origin) / 1000) - Math.floor((this.last.at - this.origin) / 1000) - 1) * 1000 : 0;
        return { interval_avg_ms: timed ? Math.round(stats.mean * 10) / 10 : null,
            interval_sd_ms: timed ? Math.round(Math.sqrt(stats.m2 / stats.count) * 10) / 10 : null,
            interval_count: stats.count, idle_ms: this.idle + trailing };
    }
    // Book's input events, as the capture sees them. Strokes before the run
    // starts wait: a Ready formatting command has no rhythm, and a lexical
    // prefix joins the run when its word arrives. `clock` is the run's state.
    observe(event, source, { started, paused, pausedMs, now, target }) {
        const detail = event.detail || {}, key = keyOf(detail);
        if (event.kind === "stroke") {
            if (!started) {
                if (key && !this.pending.has(key)) {
                    if (this.pending.size < PENDING_LIMIT) this.pending.set(key, { key, at: now - pausedMs, target, segment: this.segment });
                    else this.incomplete = true;
                }
                return null;
            }
            if (!paused) this.stroke(key, now - pausedMs);
            return null;
        }
        if (source !== "steno") { if (started) this.pending.clear(); return null; }
        if (started && detail.undo && detail.strokeId) this.undo(`stroke:${detail.strokeId}`);
        if (!this.pending.size) return null;
        const raw = this.pending.get(key);
        if (!started) {
            if (detail.silent && !detail.pending) this.pending.delete(key);
            else if (raw) raw.seq = detail.seq;
            return null;
        }
        if (raw) {
            // The run started on this translation: its strokes, and the prefix
            // strokes it absorbed, keep their physical receipt times.
            const absorbed = new Set(detail.absorbed || []);
            const rows = [...this.pending.values()].filter(row => row.target === target);
            const first = rows.filter(row => row === raw || absorbed.has(row.seq)).reduce((a, b) => a.at <= b.at ? a : b, raw);
            // A barrier since they were pressed still splits them from what follows.
            for (const row of rows) if (row.at >= first.at) this.stroke(row.key, row.at, row.segment);
        } else this.incomplete = true;
        this.pending.clear();
        return null;
    }
}
