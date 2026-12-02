import { BookTypingRun } from "../book-typing-run.js";
import { getBookPracticeSettings } from "../../settings/book-practice-preferences.js";
import { getTheory } from "../../steno-app/steno-engine.js";
import { markWordBoundary } from "../../steno-app/steno-dict.js";
import { CONTINUE_POSITION, chunkUntouched, planRunMove } from "../book-run-move.js";
import { isBookHistoryOutcomeEligible } from "../../history/book-history-contract.js";
import { stopSaveMs } from "../../history/history-save-rules.js";
import { BookRunCapture, acknowledgeBookSummary } from "../result/book-run-recording.js";
import { MOVE_TRIES, SAVED_REASONS, identity, send, staleSelection, trace } from "./state.js";
import { cancel, metrics, renderControl, selectTarget, setPhase, setupCapture } from "./display.js";
import { landFollowMove, moveFollow } from "./follow.js";
import { begin, consume, fail, publishPractice } from "./session.js";

export function releaseReview(ctx, keepCommands = true) {
    if (ctx.disposed) return;
    const keepResult = keepCommands && ctx.phase === "finished" && !ctx.result.hidden;
    ctx.resultView?.clear(keepResult); ctx.currentReview?.preview?.release(); ctx.currentReview = null;
    if (keepResult) ctx.resultView?.armCommands(ctx.terminal);
}

export function freshRun(ctx) {
    releaseReview(ctx, false); ctx.recording?.release();
    ctx.helper.clear();
    ctx.summaryCapture = null;
    ctx.run = new BookTypingRun({ mode: ctx.runMode, duration: ctx.duration, punctuation_mode: getBookPracticeSettings().punctuation,
        allow_skip_words: ctx.editing.skipWords, allow_delete_correct_words: ctx.editing.deleteCorrectWords });
    // begin() gives the new run the current Kokoro setting. A switch of who moves the
    // book still waits for its moment (switchMode).
    ctx.heldLimits = null; ctx.heldAudio &&= ctx.followMode === ctx.audioEnabled;
    ctx.runId = crypto.randomUUID(); ctx.runStart = null; ctx.runStartCursor = null; ctx.terminal = null; ctx.finishJob = null; ctx.holdResult = false;
    ctx.lastUnit = null; ctx.paragraphWrap = false; ctx.ahead = null; ctx.enterLearned = false;
    ctx.recording = new BookRunCapture(ctx.runId);
}

export function captureOutcome(ctx, reason) {
    if (!ctx.run || ctx.terminal) return ctx.terminal;
    const now = performance.now();
    // Reader updates can beat the interval callback after the deadline.
    // Finalize the same clock first, without making an interruption complete.
    if (ctx.run.mode === "time" && ctx.run.started !== null && ctx.run.elapsed(now) >= ctx.run.limit) {
        ctx.run.expired(now);
        if (["book_end", "manual_stop", "stopped_early"].includes(reason)) reason = "time_limit";
    }
    ctx.run.finish(now);
    const word = ctx.run.unfinishedWordOffset;
    ctx.terminal = Object.freeze({ ...ctx.run.summary(now), id: ctx.runId, reason, continue_cut: ctx.timeCutMode,
        time_limit_ms: ctx.run.mode === "time" ? ctx.run.limit : null,
        has_work: ctx.run.started !== null && ctx.run.attempts > 0, acknowledged: false, eligible: false,
        session: ctx.snapshot?.sync?.session_id, book_id: ctx.runBook, cursor: ctx.selectedPosition && { ...ctx.selectedPosition },
        chunk: ctx.chunks.current, head: ctx.chunks.head, word_offset: ctx.typingOffset + word,
        word_complete: ctx.run.complete || word === ctx.run.target.length, run_start: ctx.runStart,
        chunk_untouched: chunkUntouched({ started: ctx.run.started !== null, typedLength: ctx.run.typed.length, typingOffset: ctx.typingOffset,
            chunk: ctx.chunks.current, head: ctx.chunks.head, position: ctx.selectedPosition }) });
    ctx.lastOutcome = ctx.terminal;
    setupCapture(ctx);
    if (ctx.recording) ctx.recording.discarded = ctx.discarded;
    const captured = ctx.recording?.freeze(ctx.terminal, ctx.run, now, Date.now());
    // An abandoned attempt belongs to the next completed run; one that saves clears the tally.
    ctx.discarded = !SAVED_REASONS.includes(reason) ?
        ctx.terminal.has_work ? { count: ctx.discarded.count + 1, ms: ctx.discarded.ms + ctx.terminal.elapsed_ms } : ctx.discarded : ctx.terminal.has_work ? { count: 0, ms: 0 } : ctx.discarded;
    releaseReview(ctx, false);
    // The small ACK candidate outlives closing the disposable RAM preview.
    ctx.summaryCapture = captured?.context ? { run_id: ctx.runId, context: captured.context } : null;
    ctx.currentReview = captured ? { run_id: ctx.runId, ...captured, summary: null, summary_error: null } : null;
    if (!SAVED_REASONS.includes(reason)) { releaseReview(ctx); ctx.summaryCapture = null; }
    return ctx.terminal;
}

// A run left past the History cut-off saves. Unlimited has no target to
// fall short of, so its stop is a plain finish; a time or chunk run is marked stopped.
export function stoppedReason(ctx) {
    return ctx.run.mode === "unlimited" ? "manual_stop" : "stopped_early";
}

export function keepsStoppedRun(ctx) {
    return !!ctx.run && ctx.run.started !== null && ctx.run.finished === null &&
        ctx.run.elapsed(performance.now()) >= stopSaveMs() && ctx.run.words >= 1;
}

export function acknowledgeOutcome(ctx) {
    if (!ctx.terminal || ctx.terminal.acknowledged) return;
    const acknowledged = { ...ctx.terminal, acknowledged: true };
    ctx.terminal = Object.freeze({ ...acknowledged, eligible: isBookHistoryOutcomeEligible(acknowledged) });
    ctx.lastOutcome = ctx.terminal;
    if (ctx.summaryCapture?.run_id === ctx.terminal.id) {
        const context = ctx.summaryCapture.context;
        ctx.summaryCapture = null;
        try {
            const summary = acknowledgeBookSummary(ctx.terminal, context);
            if (ctx.currentReview?.run_id === ctx.terminal.id) ctx.currentReview.summary = summary;
            if (summary) {
                ctx.lastSummary = summary;
                if (ctx.phase === "finished" && !ctx.result.hidden) ctx.resultView?.setSummary(summary);
                document.dispatchEvent(new CustomEvent("book-summary-ready", { detail: ctx.lastSummary }));
            }
        } catch (error) { if (ctx.currentReview?.run_id === ctx.terminal.id) ctx.currentReview.summary_error = error.message; }
    }
}

export async function settleFinish(ctx) {
    const job = ctx.finishJob;
    if (!job || job.busy || job.ack) return;
    job.busy = true; job.error = null; renderControl(ctx);
    // Each reply can outlive this result; never use a fresh run's snapshot.
    try {
        await publishPractice(ctx, true);
        if (ctx.finishJob !== job || !ctx.active) return;
        await ctx.waitForConnection(true);
        if (ctx.finishJob !== job || !ctx.active) return;
        let accepted = await publishPractice(ctx, true);
        if (ctx.finishJob !== job || !ctx.active) return;
        if (ctx.followMode) {
            // A followed run has no speech to stop: the Reader taking its finished status
            // settles it. An answer other than accepted is not a refusal: a connection hold
            // replaces the status in flight, and the Reader can be between sessions. Send
            // it again once the connection is back; a lost connection ends this job.
            while (!accepted) {
                await ctx.waitForConnection(true);
                if (ctx.finishJob !== job || !ctx.active) return;
                accepted = await publishPractice(ctx, true);
                if (ctx.finishJob !== job || !ctx.active) return;
            }
        } else await send(ctx, "pause");
        if (ctx.finishJob === job) { job.ack = true; acknowledgeOutcome(ctx); ctx.setStatus(); }
    } catch (error) {
        if (ctx.finishJob === job && ctx.active) { job.error = error; ctx.setStatus(`${error.message} Press Ctrl+P to retry.`, true); }
    } finally { job.busy = false; if (ctx.finishJob === job) renderControl(ctx); }
}

// readerMoved: the Reader selected new text, so the run is already left behind.
export function showResult(ctx, reason = "book_end", { readerMoved = false } = {}) {
    if (!ctx.run || ctx.phase === "finished") return;
    captureOutcome(ctx, reason);
    ctx.manualPaused = false;
    cancel(ctx);
    setPhase(ctx, "finished");
    ctx.advancing = false;
    ctx.viewport.hidden = true;
    ctx.pageHost.hidden = true;
    ctx.mediaNext.hidden = true;
    ctx.result.hidden = false;
    ctx.resultView.open(ctx.currentReview, ctx.terminal);
    ctx.continueButton.hidden = !!ctx.snapshot.playback?.book_ended;
    ctx.setStatus();
    const summary = ctx.terminal;
    trace(ctx, "result_shown", { elapsed_ms: Math.round(summary.elapsed_ms), words: summary.words,
        reason: ctx.terminal.reason });
    const moved = identity(ctx.snapshot) !== ctx.selected;
    // A Reader selection ends an Unlimited run as manual_stop: hold it as a stopped one.
    // A stop during a mere page transition still settles its finish with the Reader.
    ctx.holdResult = ctx.terminal.reason === "stopped_early" || moved && (ctx.terminal.reason === "time_limit" || readerMoved);
    // The Reader has already left this run: there is nothing to settle with it.
    if (ctx.holdResult && moved) { ctx.finishJob = { busy: false, ack: true, error: null }; acknowledgeOutcome(ctx); renderControl(ctx); return; }
    // Summary eligibility waits for ACK; detailed preview stays RAM-only.
    ctx.finishJob = { busy: false, ack: false, error: null };
    void settleFinish(ctx);
}

export function applyRollover(ctx) {
    const pending = ctx.rollover, applied = ctx.snapshot?.playback?.[pending?.manual ? "run_action" : "time_cut"];
    if (!pending || pending.localError || applied?.operation_id !== pending.intent.operation_id || ctx.snapshot.transitioning ||
        applied.status === "pending" ||
        applied.selection_revision !== ctx.snapshot.current?.selection_revision) return false;
    return landRollover(ctx, pending, applied.book_ended || ctx.snapshot.playback.book_ended);
}

// The move has reached its unit (snapshot.current), or the book's end: the next run opens there.
export function landRollover(ctx, pending, ended) {
    acknowledgeOutcome(ctx);
    if (ended) {
        ctx.rollover = null; ctx.phase = "preparing";
        // An unsaved run has no next chunk to leave for, so it starts over instead of returning.
        if (pending.action?.action === "next_chunk" && !SAVED_REASONS.includes(ctx.terminal.reason)) { moveTo(ctx, "run_start"); return true; }
        showResult(ctx); return true;
    }
    cancel(ctx);
    ctx.advancing = false; ctx.manualPaused = false;
    ctx.selected = identity(ctx.snapshot); ctx.selectedRevision = ctx.snapshot.current.selection_revision;
    freshRun(ctx); ctx.runBook = ctx.snapshot.current.book_id;
    ctx.countdownMs = 0;
    ctx.typingOffset = pending.offset;
    // Keep the sampled current group for a word continuation. Skip uses the next
    // canonical group and applies any pending preset there. Loop and Restart return
    // to their chunk, or start a new one when the preset has changed since.
    const { mode, word_complete } = pending.intent, loop = mode === "loop";
    const saved = loop && pending.cursor?.current?.preset === ctx.chunkPreset ? pending.cursor : null;
    if (mode === "skip" || loop && !saved) ctx.chunks.leave();
    else if (!loop && word_complete) ctx.chunks.position = null;
    ctx.reportedKey = ""; ctx.advanceGate = "";
    ctx.stenoInput.clear(); markWordBoundary(); ctx.overlays.reset(); ctx.input.value = "";
    ctx.result.hidden = true; ctx.mediaNext.hidden = true;
    try {
        selectTarget(ctx, ["image", "scene"].includes(ctx.snapshot.current.kind), saved);
    } catch (error) { pending.localError = true; fail(ctx, error, ctx.token); return true; }
    ctx.rollover = null;
    metrics(ctx); trace(ctx, pending.manual ? "run_action_ready" : "time_cut_ready", { mode: pending.intent.mode, typing_offset: ctx.typingOffset });
    void begin(ctx, false, true);
    return true;
}

export async function performTimeCut(ctx) {
    const pending = ctx.rollover;
    if (!pending || pending.busy) return;
    if (ctx.followMode) { moveFollow(ctx, pending); return; }
    pending.busy = true;
    pending.refused = false;
    pending.localError = false;
    const owner = ctx.token;
    setPhase(ctx, "preparing"); ctx.setStatus();
    try {
        if (applyRollover(ctx)) return;
        // Stop status supersedes any in-flight typing completion. The
        // acknowledged intent is the only exception to the normal gates.
        await publishPractice(ctx, true);
        await ctx.waitForConnection(true);
        if (!ctx.active || owner !== ctx.token || ctx.rollover !== pending) return;
        if (!applyRollover(ctx)) {
            await send(ctx, pending.manual ? "run_action" : "time_cut", pending.manual ? { run_action: pending.action } : { time_cut: pending.intent });
            if (ctx.active && ctx.rollover === pending) applyRollover(ctx);
        }
    } catch (error) {
        if (ctx.rollover !== pending || applyRollover(ctx)) return;
        if (!staleSelection(error)) { fail(ctx, error, owner); return; }
        // The Reader's own handoff moved its selection under this move: consume() sends
        // the same operation again from the selection it reports next.
        pending.tries = (pending.tries || 0) + 1;
        pending.refused = pending.tries < MOVE_TRIES;
        if (pending.refused) return;
        pending.tries = 0;
        fail(ctx, new Error("The Reader did not take the move."), owner);
    } finally { pending.busy = false; }
}

export function timeExpired(ctx) {
    if (!ctx.run || !ctx.selectedPosition || ctx.rollover || ctx.phase === "finished") return;
    if (ctx.snapshot?.playback?.book_ended) { showResult(ctx); return; }
    const now = performance.now();
    captureOutcome(ctx, "time_limit");
    const wordOffset = ctx.run.unfinishedWordOffset;
    const offset = ctx.typingOffset + wordOffset;
    ctx.lastTimedResult = { ...ctx.run.summary(now), reason: "time_limit", action: ctx.timeCutMode,
        book_id: ctx.runBook, chunk: ctx.chunks.current, typing_offset: ctx.typingOffset,
        correct_prefix: ctx.typingOffset + ctx.run.prefix, unfinished_word_offset: offset,
        ...ctx.selectedPosition };
    // Keep the frozen run/preview until the user chooses a result action.
    // The captured cut mode is applied only by Continue, never by the clock.
    showResult(ctx, "time_limit");
}

export function leaveRun(ctx, next) {
    ctx.rollover = next; ctx.holdResult = false; ctx.ahead = null;
    ctx.resultView.clear(); cancel(ctx); ctx.result.hidden = true; ctx.manualPaused = false; ctx.advancing = false;
    void performTimeCut(ctx);
}

// Leaves a finished or discarded run for one of the shared positions (see applyRollover).
export function moveTo(ctx, position) {
    const plan = planRunMove(position, { terminal: ctx.terminal, runStart: ctx.runStart, runStartCursor: ctx.runStartCursor, cursor: ctx.chunks.capture(), sourceRevision: ctx.selectedRevision });
    trace(ctx, plan.manual ? "run_moved" : "time_cut", { position, mode: plan.intent.mode, typing_offset: plan.offset });
    leaveRun(ctx, plan);
}

export function resultAction(ctx, action) {
    if (ctx.active && !ctx.suspended && ctx.holdResult && ctx.snapshot?.current && !ctx.snapshot.transitioning && identity(ctx.snapshot) !== ctx.selected) {
        // The Reader already chose where to go, so every way out leads there.
        trace(ctx, `${action}_clicked`);
        ctx.holdResult = false; ctx.result.hidden = true;
        consume(ctx, ctx.reader, ctx.pageHost);
        return;
    }
    if (!ctx.active || ctx.suspended || ctx.phase !== "finished" || !ctx.snapshot?.current || ctx.snapshot.transitioning || !ctx.finishJob?.ack || ctx.rollover ||
        !ctx.terminal || ctx.terminal.session !== ctx.snapshot.sync?.session_id || ctx.terminal.book_id !== ctx.snapshot.current.book_id ||
        action === "continue" && ctx.snapshot.playback?.book_ended || action !== "continue" && !ctx.runStart) return;
    trace(ctx, `${action}_clicked`);
    const ended = ctx.snapshot.playback?.book_ended;
    if (action === "restart" || action === "reset" && ended) { moveTo(ctx, "run_start"); return; }
    if (action === "reset") { moveTo(ctx, ctx.resetCutMode); return; }
    // A finished chunk has nothing left to choose: the next text follows it.
    moveTo(ctx, ctx.terminal.reason === "chunk_end" ? "word" : CONTINUE_POSITION[ctx.terminal.continue_cut]);
}

export function resetRun(ctx, position = ctx.resetCutMode) {
    if (!ctx.active || ctx.suspended || ctx.controlBusy || !ctx.run || !ctx.snapshot?.current || ctx.snapshot.transitioning || ctx.rollover ||
        ctx.phase === "finished" || ctx.run.started === null || ctx.run.finished !== null) return false;
    if (ctx.run.expired(performance.now())) { timeExpired(ctx); return true; }
    if (keepsStoppedRun(ctx)) { showResult(ctx, stoppedReason(ctx)); return true; }
    captureOutcome(ctx, "abandoned");
    moveTo(ctx, position);
    return true;
}

export function stopRun(ctx) {
    if (!ctx.active || !ctx.run || ctx.run.finished !== null || ctx.phase === "finished" || ctx.phase === "idle" || ctx.rollover || ctx.controlBusy) return false;
    if (ctx.run.expired(performance.now())) { timeExpired(ctx); return true; }
    // Unlimited has no target: Ctrl+Enter is its finish. On a time or chunk
    // target it is a stop, saved only past the History cut-off.
    showResult(ctx, ctx.run.started === null ? "abandoned" : ctx.run.mode === "unlimited" ? "manual_stop" : keepsStoppedRun(ctx) ? "stopped_early" : "abandoned");
    return true;
}
