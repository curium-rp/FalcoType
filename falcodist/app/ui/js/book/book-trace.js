// Standalone diagnostics. No text, paths, session IDs or request bodies.
// On with DEBUG (app/config.py); writes userdata logs/epub_sync.log.
// Use for debug the bridge between Typing and submodule connection or API.
export let ENABLE_BOOK_TRACE = false;
export function enableBookTrace() { ENABLE_BOOK_TRACE = false; } // this line for enable or disable book mode and bridge it self
const FIELDS = new Set(["sequence", "phase", "previous_phase", "suspended", "mode_active", "session_active",
    "page", "sentence", "page_revision", "selection_revision", "kind", "audio_state", "audio_enabled",
    "audio_ended", "practice_complete", "book_ended", "transitioning", "reader_state", "ack_id", "ack_status",
    "command", "command_id", "attempt", "http_status", "error_name", "reason", "failures", "elapsed_ms",
    "typed_chars", "target_chars", "accepted", "words", "status_sequence", "run_state", "advance_gate", "user_paused",
    "dropped", "media_delay_ms", "media_waiting", "follow_mode", "follow_target", "follow_id", "follow_epoch"]);
let sequence = 0, sending = false, retry = null, dropped = 0, warned = false;
const queue = [];

export function bookTraceState(snapshot) {
    const current = snapshot?.current, playback = snapshot?.playback;
    return { session_active: !!snapshot?.sync?.session_id, page: current ? current.page_index + 1 : null,
        sentence: current ? current.sentence_index + 1 : null, page_revision: current?.page_revision,
        selection_revision: current?.selection_revision, kind: current?.kind, audio_state: playback?.state,
        audio_enabled: playback?.audio_enabled, audio_ended: playback?.audio_ended,
        practice_complete: playback?.practice_complete, book_ended: playback?.book_ended,
        status_sequence: playback?.practice_sequence, advance_gate: playback?.advance_gate,
        user_paused: playback?.user_paused, media_waiting: snapshot?.media?.confirmed, media_delay_ms: snapshot?.media?.delay_ms,
        transitioning: snapshot?.transitioning, reader_state: snapshot?.reader_state,
        ack_id: snapshot?.ack?.id, ack_status: snapshot?.ack?.status,
        follow_id: playback?.follow?.id, follow_epoch: playback?.follow?.epoch };
}

// A failed write keeps its events and retries: the gap is usually the moment being diagnosed.
async function flush() {
    if (sending || retry || !queue.length) return;
    sending = true;
    try {
        while (queue.length) {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 3000);
            const entry = queue[0];
            // The first event written after an overflow says how many were lost.
            if (dropped) { entry.fields.dropped = (entry.fields.dropped || 0) + dropped; dropped = 0; }
            try {
                const response = await fetch("/api/system/debug-log", { method: "POST",
                    headers: { "Content-Type": "application/json" }, body: JSON.stringify(entry), signal: controller.signal });
                if (!response.ok || (await response.json()).status !== "ok") throw new Error("Diagnostic log unavailable");
            } finally { clearTimeout(timeout); }
            queue.shift();
        }
    } catch {
        if (!warned) console.warn("[BOOK_SYNC] File logging is slow or unavailable; events are kept and retried.");
        warned = true;
        retry = setTimeout(() => { retry = null; void flush(); }, 1000);
    } finally { sending = false; }
}

export function traceBook(event, details = {}, snapshot = null) {
    if (!ENABLE_BOOK_TRACE) return;
    const fields = { sequence: ++sequence };
    for (const [key, value] of Object.entries({ ...bookTraceState(snapshot), ...details })) {
        if (!FIELDS.has(key) || value === undefined) continue;
        if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) fields[key] = value;
        else if (typeof value === "string") fields[key] = value.slice(0, 80);
    }
    const entry = { timestamp: new Date().toISOString(), tag: "BOOK_SYNC", event, fields };
    console.debug("[BOOK_SYNC]", event, fields);
    // Overflow drops the oldest waiting event, never the one in flight.
    if (queue.length >= 500) { queue.splice(sending ? 1 : 0, 1); dropped++; }
    queue.push(entry);
    void flush();
}
