// The session graph's shared model rules, for every result that draws one:
// Book (steno and QWERTY) and Practice drills. A mode builds its own points;
// these decide how a score, a rate and an inspection work, so both read alike.
//
// A model is { mode, duration, width, points, events, partial, and flags for
// what it can draw: raw, burst, spm, undos, skips, pauses }. A
// point is { t, wpm, raw, burst, spm, errors: [{ id, t, ... }],
// error_count?, wrong_letters?, strokes, undos, skips, pause_ms }.

export function finite(value) { return typeof value === "number" && Number.isFinite(value) && value >= 0; }

// Monkeytype's kogasa mapping of a spacing's coefficient of variation (sd / mean).
// Any interval scores: one alone is perfectly even (100). A caller that wants
// a minimum sample (QWERTY's per-second rate) checks its own count.
export function kogasa({ count, mean, m2 }) {
    if (!(count >= 1) || !(mean > 0)) return null;
    const cov = Math.sqrt(m2 / count) / mean;
    return Math.max(0, Math.min(100, Math.round(10000 * (1 - Math.tanh(cov + cov ** 3 / 3 + cov ** 5 / 5))) / 100));
}

// The last row at or before `time` (rows sorted by t), or -1.
export function graphIndex(rows, time) {
    let low = 0, high = rows.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (rows[mid].t <= time) low = mid + 1; else high = mid;
    }
    return low - 1;
}

// Monkeytype's default Burst smoothing (smoothWithValueWindow, window 1, value
// window a quarter of the highest value): each sample averages with its direct
// neighbours that are near it in value. Wobble calms; a real pause or sprint,
// far from its neighbours, keeps its height. Burst and Strokes/min use it.
export function smoothRate(points, key) {
    const values = points.map(point => point[key]), near = Math.max(0, ...values.filter(Number.isFinite)) * .25;
    points.forEach((point, i) => {
        const value = values[i];
        if (value === null || value === undefined) return;
        const around = [values[i - 1], value, values[i + 1]].filter(other => Number.isFinite(other) && Math.abs(other - value) <= near);
        point[key] = around.reduce((sum, other) => sum + other, 0) / around.length;
    });
}

// A rate per bucket from a running counter, as Monkeytype's tail rule: a last
// bucket under half its width has too little time for one (a key in 3 ms is
// 4000 WPM). `rows` carry each bucket's end time t.
export function bucketRate(rows, width, value, perMinute, from = 0) {
    let before = null, lastT = from;
    return rows.map((row, i) => {
        const now = value(row, i), previous = before ?? 0;
        const rate = row.t - lastT >= width / 2 ? Math.max(0, now - previous) * perMinute / (row.t - lastT) : null;
        before = now; lastT = row.t;
        return rate;
    });
}

// Strokes per minute at each end time, over the last `windowMs` (from `from`
// at the start). A per-second count is only 0 or 60 at a drill's pace of one
// stroke every two seconds; a few seconds of strokes give a readable rate.
export const RATE_WINDOW_MS = 5000;
export function windowRate(times, ends, from = 0, windowMs = RATE_WINDOW_MS) {
    let low = 0, high = 0;
    return ends.map(end => {
        while (high < times.length && times[high] <= end) high++;
        const start = Math.max(from, end - windowMs);
        // The window is (start, end]; at the run's start a stroke at `from` counts.
        while (low < high && (start > from ? times[low] <= start : times[low] < start)) low++;
        // Under a second is too little time for a rate (a stroke in 3 ms).
        return end - start >= 1000 ? (high - low) * 60000 / (end - start) : null;
    });
}

// Error marks per bucket: QWERTY's wrong letters, a saved count, or the listed errors.
export const graphMarks = point => point.wrong_letters ?? point.error_count ?? point.errors?.length ?? 0;

// What is under a time or a marker: its bucket, the error picked within it,
// and the nearest event, for the readout and for seeking.
export function inspectGraph(model, time, markerIndex = null, errorIndex = 0) {
    if (!model.points.length) return null;
    const last = model.points.length - 1, at = Math.max(0, Math.min(model.duration, time));
    // A free pointer snaps to the nearest sample, as Monkeytype's chart: the
    // line, the dot and the readout then all show the same moment.
    const start = model.points[0].t - model.width;
    let index = markerIndex ?? Math.min(last, Math.max(0, Math.ceil((at - start) / model.width) - 1));
    if (markerIndex === null && index > 0 && at - model.points[index - 1].t < model.points[index].t - at) index--;
    const point = model.points[index];
    if (!point) return null;
    const group = markerIndex === null ? [] : point.errors || [];
    const error = group[Math.max(0, Math.min(group.length - 1, errorIndex))] || null;
    const t = markerIndex === null ? point.t : at;
    const event = model.events?.[graphIndex(model.events, error?.t ?? t)] || null;
    return { time: error?.t ?? t, id: error?.id ?? Infinity, error, group, errorIndex: group.indexOf(error), index, point, event };
}
