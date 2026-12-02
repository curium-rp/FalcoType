// The journal is the only historical authority. Undo appends a rewind; it never erases events.
let journal = [];
let sessionId = "";
let context = {};
let clock = () => 0;
const copy = value => JSON.parse(JSON.stringify(value));

// Park the current journal by reference while a separate RAM-only run is active.
export function suspendRecording() {
    const saved = { journal, sessionId, context, clock };
    resetRecording();
    clock = () => 0;
    return () => { ({ journal, sessionId, context, clock } = saved); };
}

export function resetRecording() {
    sessionId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    journal = [];
    context = {};
}

export function setRecordingContext(value, timeSource) {
    context = { ...value };
    if (timeSource) clock = timeSource;
}

export function recordPracticeEvent(type, data = {}, at = clock()) {
    if (!sessionId) resetRecording();
    const last = journal[journal.length - 1];
    const event = copy({ ...context, ...data, id: (last?.id || 0) + 1,
        t: Math.max(last?.t || 0, Math.round(Number(at) || 0)), type });
    journal.push(event);
    return event.id;
}

export function recordingHead() { return journal[journal.length - 1]?.id || 0; }
export function recordingId() { if (!sessionId) resetRecording(); return sessionId; }

export function recordedStrokeIds(attemptId, seqs, eventIds = []) {
    const sequences = new Set(seqs);
    const ids = new Set(eventIds);
    return journal.filter(e => e.type === "stroke" && e.attemptId === attemptId &&
        (ids.has(e.id) || (e.seq && sequences.has(e.seq)))).map(e => e.id);
}

// A confirmed next word can own strokes first received while the preceding word was active.
export function projectRecordingEvents(recording = { events: journal }) {
    const events = recording?.events || [];
    const owners = new Map();
    events.filter(e => e.type === "reassign").forEach(e => {
        (e.eventIds || []).forEach((id, step) => owners.set(id, {
            ...e.owner, step, tapeExpected: e.parts?.[step] || "", accurate: true, status: "partial",
            // A lookahead stroke kept the caret of the word it missed; this is the next word's.
            ...(e.carets?.[id] ? { caret: e.carets[id] } : {}),
        }));
    });
    return events.map(e => owners.has(e.id) ? { ...e, ...owners.get(e.id) } : e);
}

function mistakeEvents(events) {
    const forgiven = new Set(events.filter(e => e.type === "forgive").flatMap(e => e.seqs || []));
    return events.filter(e => (e.type === "mistake" ||
        (["stroke", "input", "skip"].includes(e.type) && e.accurate === false)) &&
        !(e.seq && forgiven.has(e.seq)));
}

export function recordedAttemptMistake(attemptId) {
    const mistake = mistakeEvents(projectRecordingEvents()).find(e => e.attemptId === attemptId);
    return mistake ? mistake.stroke || mistake.actual || (mistake.type === "skip" ? "skipped" : "corrected") : "";
}

export function rememberRecordedMistake(attemptId, actual) {
    if (!recordedAttemptMistake(attemptId)) recordPracticeEvent("mistake", { attemptId, actual, accurate: false });
}

export function recordingMisses(recording = { events: journal }) {
    const rows = new Map();
    const events = projectRecordingEvents(recording);
    const seen = new Set();
    if (events[0]?.type === "checkpoint") {
        (events[0].totals || []).forEach(row => {
            const key = `${row.word}\0${row.expected}`;
            rows.set(key, { ...row, attemptIds: [...(row.attemptIds || [])], eventIds: [] });
            (row.attemptIds || []).forEach(id => seen.add(`${key}\0${id}`));
        });
    }
    mistakeEvents(events).forEach(event => {
        if (!event.phrase) return;
        const key = `${event.phrase}\0${event.expected || ""}`;
        const row = rows.get(key) || { word: event.phrase, expected: event.expected || "", count: 0, eventIds: [], attemptIds: [] };
        const attempt = `${key}\0${event.attemptId}`;
        if (!seen.has(attempt)) { row.count += 1; seen.add(attempt); row.attemptIds.push(event.attemptId); }
        row.actual = event.stroke || event.actual || (event.type === "skip" ? "" : "skipped");
        if (event.type === "skip") row.skipped = true;
        row.eventIds.push(event.id);
        rows.set(key, row);
    });
    return Array.from(rows.values());
}

export function recordingCompletions() {
    let rows = [];
    journal.forEach(event => {
        if (event.type === "complete") rows.push(event);
        if (event.type === "rewind") rows = rows.filter(row => row.id <= event.head);
    });
    return rows;
}

export function recordingFrames(recording) {
    const events = projectRecordingEvents(recording);
    const forgiven = new Set(events.filter(e => e.type === "forgive").flatMap(e => e.seqs || []));
    return events.filter(e => ["stroke", "input", "undo", "skip", "complete", "mistake"].includes(e.type))
        .map(e => ({ ...e, accurate: e.seq && forgiven.has(e.seq) ? true : e.accurate }));
}

export function snapshotRecording(material, settings, samples) {
    return copy({ version: 1, partial: false, events: journal, material, settings, samples });
}
