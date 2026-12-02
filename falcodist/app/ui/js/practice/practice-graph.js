// Practice's model for the shared session graph (graph/session-graph.js). A
// drill is steno: its points come from buildPracticeMetrics (the shared
// stroke-to-stroke rhythm). A History row draws one only while its replay is
// kept: the graph is part of that detail and expires with it.
import { finite } from "../graph/graph-model.js";

// Each mistake goes to the bucket that ends at or after it: buckets are (previous t, t].
function groupByBucket(points, rows) {
    const groups = points.map(() => []);
    for (const row of rows) {
        let low = 0, high = points.length - 1;
        while (low < high) { const mid = (low + high) >>> 1; if (points[mid].t < row.t) low = mid + 1; else high = mid; }
        groups[Math.max(0, low)]?.push(row);
    }
    return groups;
}

export function practiceGraphModel(session, mistakes = []) {
    const graph = session.graph?.points?.length ? session.graph : null;
    if (!graph) return null;
    const source = graph.points;
    const width = graph.bucket_ms || (source.length > 1 ? source[1].t - source[0].t : Math.max(1000, source[0].t || 1000));
    // A no-raw-stroke run (errors unmeasured) marks none, as its summary says.
    const measured = source.some(point => point.errors != null);
    const errors = groupByBucket(source, measured ? mistakes.map(event => ({ id: event.id, t: event.t, event })) : []);
    const count = value => Number(value) || 0;
    const points = source.map((point, i) => ({ t: point.t, wpm: point.wpm, raw: finite(point.raw) ? point.raw : null, burst: null,
        spm: finite(point.spm) ? point.spm : null,
        // Without the mistakes themselves, a bucket keeps its count.
        errors: errors[i], error_count: !errors[i].length && count(point.errors) ? count(point.errors) : null,
        strokes: count(point.strokes), undos: count(point.undos), skips: count(point.skips), pause_ms: count(point.pause_ms) }));
    const frames = (session.playback || []).filter(event => !["complete", "mistake"].includes(event.type));
    const duration = Math.max(Number(session.elapsed_ms) || 0, points.at(-1).t);
    return { mode: "steno", duration, width, points, events: frames, partial: !!graph.partial,
        raw: points.some(point => point.raw !== null), burst: false, spm: points.some(point => point.spm !== null),
        undos: points.some(point => point.undos > 0),
        skips: points.some(point => point.skips > 0), pauses: graph.pauses || [], hasStrokes: points.some(point => point.strokes > 0) };
}
