import { fetchJSON } from "../../core/api.js";
import { showToast } from "../../core/ui.js";
import { registerCloseFlush, flushSettingsWrites, loadZone } from "../../core/settings-zones.js";
import { hasRawStenoStream } from "../../steno-app/steno-engine.js";
import { isTextRunSummary, keepsRunDetail, validateTextRunSummary } from "../../history/book-history-contract.js";
import { historySaveRejection, historyRejectionStatus, historyRejectionToast } from "../../history/history-save-rules.js";
import { historyDetailLabel, resultState, setText } from "./result-state.js";

const pendingSaves = new Map();
let pendingLoaded = false;
let pendingLoad = null;
let bookRecoveryError = null;
let rejectedRecoveryCount = 0;
let lastBookSave = null;
let bookSavingWired = false;
let saveHooks = { onSaved: null, onSettled: null };

export function setSaveHooks(hooks) {
    saveHooks = hooks || {};
}

registerCloseFlush(() => flushHistoryWrites({ closing: true }));

// "Book" or "English": the text run a save message is about.
const runNoun = summary => summary?.source === "english" ? "English" : "Book";

export function initBookHistorySaving() {
    if (bookSavingWired) return;
    bookSavingWired = true;
    document.addEventListener("book-summary-ready", event => {
        try {
            queueBookHistorySummary(event.detail).catch(() => showToast(`Could not save ${runNoun(event.detail)} summary. Retry save.`, "error"));
        } catch {
            // A contract failure cannot be repaired by retrying a write. Only
            // valid frozen candidates enter the durable queue and Retry UI.
            showToast(`Could not prepare ${runNoun(event.detail)} summary for saving.`, "error");
        }
    });
    document.addEventListener("book-history-deleted", event => {
        const id = event.detail?.id, pending = pendingSaves.get(id);
        if (isTextRunSummary(pending?.session)) pending.deleted = true;
        if (!lastBookSave || lastBookSave.id !== id) return;
        lastBookSave.deleted = true;
        paintBookSaveStatus();
    });
    document.getElementById("bookPracticeSaveRetry")?.addEventListener("click", () => {
        flushHistoryWrites().catch(() => showToast("Could not save summaries. Retry save.", "error"));
    });
    paintBookSaveStatus();
}

export function buildHistorySummary(session) {
    // Text runs (Book, English on QWERTY) are already the complete allowlist, never
    // a recording from which it is safe to pick a few fields. Recovery uses the same gate.
    if (isTextRunSummary(session)) {
        validateTextRunSummary(session);
        return JSON.parse(JSON.stringify(session));
    }
    const keys = ["id", "timestamp", "wpm", "raw", "consistency", "accuracy", "mode", "input_mode", "tags",
        "elapsed_ms", "words_count", "time_limit_ms", "lessonTitle", "groupName", "source", "pool", "outcome", "theory", "learning_enabled", "history_identity",
        "accuracy_basis", "attempts", "correct_attempts",
        "stroke_count", "error_count", "undo_count", "skip_count", "correct_chars", "error_chars", "extra_chars", "missed_chars",
        "interval_avg_ms", "interval_sd_ms", "interval_count", "idle_ms", "restart_count", "incomplete_ms", "hint_count", "raw_flag", "scoring"];
    const summary = Object.fromEntries(keys.filter(key => session[key] !== undefined).map(key => [key, session[key]]));
    summary.mode_settings = Object.fromEntries(["words_count", "time_target", "repeat_rule"]
        .filter(key => session.mode_settings?.[key] !== undefined).map(key => [key, session.mode_settings[key]]));
    return summary;
}

function paintBookSaveStatus() {
    const panel = document.getElementById("bookPracticeSave");
    if (!panel) return;
    const pending = [...pendingSaves.values()].filter(item => isTextRunSummary(item.session));
    const noun = runNoun(pending.at(-1)?.session || lastBookSave);
    const failed = pending.filter(item => item.error).length;
    const error = failed || bookRecoveryError;
    const deleted = !error && !pending.length && !!lastBookSave?.deleted;
    const ruled = !error && !pending.length && lastBookSave?.rejected;
    // One symbol by History; hover (and the screen-reader status) says what it
    // means. A text run saves only its summary, never the lesson typing.
    panel.dataset.saveState = error ? "error" : pending.length ? "saving" : deleted ? "deleted" : ruled ? "rejected" : lastBookSave ? "saved" : "warn";
    panel.hidden = !pending.length && !lastBookSave && !bookRecoveryError && !rejectedRecoveryCount;
    const message = failed ? `${failed} ${noun} ${failed === 1 ? "summary" : "summaries"} not saved to history. Retry to save.` :
        bookRecoveryError ? "Could not recover unsaved summaries. Retry to save." :
        pending.length ? `Saving the ${noun} summary to history...` :
        deleted ? `The last ${noun} summary was deleted from history.` :
        ruled ? `${historyRejectionStatus(ruled)}.` :
        lastBookSave ? "Saved to history as a summary only. Your lesson typing (replay and graph) is not saved." : "";
    const rejected = rejectedRecoveryCount ? `${rejectedRecoveryCount} queued ${rejectedRecoveryCount === 1 ? "summary" : "summaries"} rejected (invalid or unsupported data; retained).` : "";
    const text = [message, rejected].filter(Boolean).join(" ");
    const status = document.getElementById("bookPracticeSaveStatus");
    if (status) status.textContent = text;
    panel.title = text;
    const retry = document.getElementById("bookPracticeSaveRetry");
    if (retry) { retry.hidden = !error; retry.disabled = !!pendingLoad || pending.some(item => item.task); }
}

export function queueBookHistorySummary(summary) {
    const payload = buildHistorySummary(summary);
    if (!isTextRunSummary(payload)) throw new TypeError("Expected a Book or English text-run summary");
    const id = payload.id;
    // Under a History save rule: the result stays on screen, nothing is queued.
    const rejection = !pendingSaves.has(id) && historySaveRejection(payload);
    if (rejection) {
        if (lastBookSave?.id !== id) showToast(historyRejectionToast(rejection), "warning", 5000);
        lastBookSave = { id, source: payload.source, deleted: false, rejected: rejection };
        paintBookSaveStatus();
        return Promise.resolve();
    }
    if (!pendingSaves.has(id)) {
        const body = JSON.stringify(payload);
        pendingSaves.set(id, { summary: body, body, session: payload, summaryOnly: true,
            recover: false, saved: null, task: null, error: null });
    } else if (pendingSaves.get(id).session.source !== payload.source) throw new TypeError("Run ID belongs to another source");
    lastBookSave = { id, source: payload.source, deleted: false };
    return savePending(id);
}

export function paintSaveStatus(session) {
    if (!session) return;
    const pending = pendingSaves.get(session.id);
    setText("practiceResultSaveStatus", session.rejected ? historyRejectionStatus(session.rejected) : pending?.error ? "Summary not saved" : pending ?
        (pending.recover ? "Checking saved summary..." : "Saving summary...") : session.summary_deleted ? "Summary deleted" :
        session.stored || session.summary_saved ? `Summary saved / ${historyDetailLabel(session.recording_state)}` : "Summary not saved");
    document.getElementById("practiceResultRetry")?.classList.toggle("hidden", !pending?.error);
}

export function persistSession(session, savedHook) {
    if (!session || session.stored || session.transient || session.rejected) return;
    if (!pendingSaves.has(session.id)) {
        const hasRaw = !session.raw_flag && (session.has_raw ?? (typeof hasRawStenoStream === "function" ? hasRawStenoStream() : true));
        const payload = buildHistorySummary(session);
        const details = ["spm", "source_ref", "learning", "graph", "mode_settings"];
        if (hasRaw) details.push("recording");
        const full = { ...payload, ...Object.fromEntries(details.filter(key => session[key] !== undefined).map(key => [key, session[key]])) };
        pendingSaves.set(session.id, { summary: JSON.stringify(payload), body: JSON.stringify(full), session,
            recover: false, summaryOnly: !keepsRunDetail(session), saved: savedHook, task: null, error: null });
    }
    savePending(session.id).catch(err => showToast(err.message || "Could not save this result", "error"));
}

function savePending(id) {
    const pending = pendingSaves.get(id);
    if (!pending) return Promise.resolve();
    if (pending.task) return pending.task;
    pending.error = null;
    pending.task = Promise.resolve().then(async () => {
        if (pending.durable || pending.session.summary_saved) return;
        const summary = JSON.parse(pending.summary);
        const native = window.pywebview?.api;
        const staged = native?.stage_history_summary ? await native.stage_history_summary(summary) :
            await fetchJSON("/api/practice/history/pending", { method: "POST", body: pending.summary });
        if (staged?.rejected) throw Object.assign(new Error("The server rejected this summary"), { status: staged.rejected });
        if (isTextRunSummary(pending.session) && (staged?.summary_deleted || staged?.queued === false && staged?.recording_state)) {
            pending.stagedResult = staged;
        }
        pending.durable = true;
    }).then(() => isTextRunSummary(pending.session) ? null : flushSettingsWrites().then(() => loadZone("app.history")))
        .then(async policy => {
            if (isTextRunSummary(pending.session)) {
                return pending.stagedResult || fetchJSON("/api/practice/history", { method: "POST", body: pending.summary });
            }
            if (pending.recover) {
                try { return await fetchJSON(`/api/practice/history/${encodeURIComponent(id)}?kind=steno`); }
                catch (err) {
                    if (err.status !== 404) throw err;
                    if (pending.session.summary_saved) return { summary_deleted: true };
                }
            }
            // Raw availability controls the journal, not measured graph data.
            const allowRecording = policy.save_recordings && !pending.summaryOnly;
            return fetchJSON("/api/practice/history", { method: "POST",
                body: allowRecording ? pending.body : pending.summary });
        })
        .then(async row => {
            // A save response can arrive after its committed row was deleted.
            // The deletion event is newer evidence than that delayed response.
            const deleted = !!row.summary_deleted || !!pending.deleted;
            if (pending.recover && !isTextRunSummary(pending.session)) {
                await fetchJSON(`/api/practice/history/pending/${encodeURIComponent(id)}`, { method: "DELETE" });
            }
            pending.session.summary_deleted = deleted;
            pending.session.summary_saved = !deleted;
            if (!deleted) {
                pending.session.recording_state = row.recording_state;
                await pending.saved?.(row);
            }
            pendingSaves.delete(id);
            if (isTextRunSummary(pending.session) && lastBookSave?.id === id) lastBookSave.deleted = deleted;
            document.dispatchEvent(new CustomEvent("history-saved"));
            saveHooks.onSaved?.(id);
        }).catch(err => { pending.error = err; throw err; })
        .finally(() => { pending.task = null; paintSaveStatus(resultState.active?.session); paintBookSaveStatus(); saveHooks.onSettled?.(id); });
    paintSaveStatus(resultState.active?.session);
    paintBookSaveStatus();
    return pending.task;
}

// The server answered and would answer the same again: a retry cannot repair it.
const finalRejection = error => error?.status >= 400 && error.status < 500;

export async function flushHistoryWrites({ closing = false } = {}) {
    // Only a failure that a retry could repair may hold the app open.
    const blocks = error => !(closing && finalRejection(error));
    let recoveryError = null;
    if (!pendingLoaded) {
        pendingLoad ||= fetchJSON("/api/practice/history/pending").then(result => {
            if (!Array.isArray(result?.items) || (result.rejected_count !== undefined &&
                (!Number.isSafeInteger(result.rejected_count) || result.rejected_count < 0))) {
                throw new TypeError("Invalid summary recovery response");
            }
            let rejected = result.rejected_count || 0;
            for (const session of result.items) {
                // Reject each durable entry independently. Keep only a count in
                // RAM, never copy its invalid fields into a save job or delete it.
                if (!session || typeof session !== "object" || Array.isArray(session) ||
                    typeof session.id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(session.id) ||
                    !["book", "curriculum", "custom", "reader", "english"].includes(session.source)) {
                    rejected++; continue;
                }
                if (pendingSaves.has(session.id)) continue;
                let summary;
                try { summary = JSON.stringify(buildHistorySummary(session)); }
                catch { rejected++; continue; }
                pendingSaves.set(session.id, { summary, body: summary, session, durable: true,
                    recover: true, summaryOnly: true, saved: null, task: null, error: null });
                if (isTextRunSummary(session)) lastBookSave = { id: session.id, source: session.source, deleted: false };
            }
            // Unsupported/corrupt entries stay on disk for a later compatible
            // recovery. They are warnings, not failures a close retry can repair.
            rejectedRecoveryCount = rejected;
            pendingLoaded = true;
        }).finally(() => { pendingLoad = null; });
        try { await pendingLoad; bookRecoveryError = null; }
        catch (error) { recoveryError = error; bookRecoveryError = error; }
    }
    const attempted = new Set();
    let failure = null;
    // A finish ACK can enqueue another run while a previous save is awaited.
    // Drain those candidates too, but try each job only once per flush so a
    // failed write remains retryable instead of looping forever during close.
    while (true) {
        const batch = [...pendingSaves].filter(([, pending]) => !attempted.has(pending));
        if (!batch.length) break;
        batch.forEach(([, pending]) => attempted.add(pending));
        const results = await Promise.allSettled(batch.map(([id]) => savePending(id)));
        failure ||= results.find(result => result.status === "rejected" && blocks(result.reason));
    }
    paintBookSaveStatus();
    if (recoveryError && blocks(recoveryError)) throw recoveryError;
    if (failure) throw failure.reason;
}
