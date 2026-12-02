import { bookDuration } from "../book-typing-run.js";
import { markWordBoundary } from "../../steno-app/steno-dict.js";
import { editingPolicy } from "../../shared/word-editing.js";
import {
    MEDIA_AUTO_TRIES, SPEECH_TRIES, autoAccepts, formatTime, identity,
    reconcileConfirm, send, speechOn, staleSelection, trace,
} from "./state.js";
import {
    cancel, cancelCountdown, metrics, renderControl,
    selectTarget, setPhase, setupCapture, startRun, updateDisplay,
} from "./display.js";
import {
    moveMedia, startMediaClock, startSpeech, tickMedia, waitCountdown, waitFigure,
} from "./media.js";
import { followAhead, moveAhead } from "./ahead.js";
import { followNext, followReader, landFollowMove, retryPage, switchMode } from "./follow.js";
import {
    acknowledgeOutcome, applyRollover, captureOutcome, freshRun, keepsStoppedRun,
    performTimeCut, settleFinish, showResult, stoppedReason, timeExpired,
} from "./finish.js";

export function advanceReason(ctx) {
    const audioPending = ctx.snapshot.playback.audio_enabled && !ctx.snapshot.playback.audio_ended;
    const typingRequired = !["image", "scene"].includes(ctx.snapshot.current.kind) && ctx.run.target.length > 0;
    if (typingRequired && !autoAccepts(ctx) && ctx.run.complete && !ctx.run.accepted) return audioPending ? "enter_and_audio_pending" : "enter_pending";
    if (typingRequired && (!ctx.run.accepted || !ctx.run.complete)) return audioPending ? "typing_and_audio_pending" : "typing_pending";
    return audioPending ? "audio_pending" : "ready";
}

export function reportGate(ctx, reason) {
    if (reason !== ctx.advanceGate) { ctx.advanceGate = reason; trace(ctx, "advance_gate", { reason }); }
}

export function fail(ctx, error, owner) {
    if (!ctx.active || owner !== ctx.token) return;
    trace(ctx, "typing_error", { error_name: error.name, http_status: error.status, reason: error.message });
    if (staleSelection(error)) {
        ctx.reportedKey = ""; ctx.statusDirty = true;
        // Nothing else restarts a preparation that stopped here on an unchanged selection.
        if (ctx.phase === "preparing" && !ctx.rollover && !ctx.waitingForAudio) ctx.beginAgain = true;
        // A rejected Continue returns to the media phase, so the handoff still continues this run.
        if (ctx.phase === "advancing" && ["image", "scene"].includes(ctx.snapshot?.current?.kind)) { ctx.advancing = false; setPhase(ctx, "media"); }
        if (ctx.phase === "media") ctx.mediaNext.disabled = ctx.suspended || ctx.manualPaused || !!ctx.controlBusy;
        return;
    }
    // Cancelling the countdown resolves its promise; invalidate the waiting begin() too.
    cancel(ctx, false);
    setPhase(ctx, "error");
    ctx.setStatus(`${error.message} Press Ctrl+P to retry.`, true);
    publishPractice(ctx).catch(() => {});
}

export function publishPractice(ctx, force = false) {
    if (!ctx.active || !ctx.run || ctx.selectedRevision === null || !ctx.snapshot?.sync?.applied) return Promise.resolve(false);
    // An in-flight media Continue still reports the media wait: a "preparing"
    // status here would cancel the Reader's handoff halfway.
    const onMedia = ctx.phase === "media" || ctx.phase === "advancing" && ctx.mediaClock?.revision === ctx.selectedRevision;
    const runState = ctx.run.finished !== null ? "finished" : ctx.manualPaused || (ctx.suspended && onMedia) || ctx.phase === "error" ? "paused" :
        onMedia || ctx.phase === "waiting" && ctx.run.accepted ||
            ["typing", "waiting"].includes(ctx.phase) && ctx.run.started !== null ? "running" : "preparing";
    // Follow mode names the position for the Reader to show; it has no media wait or speech handoff.
    const follow = ctx.followMode && ctx.followTarget && ctx.followEpoch !== null ? { epoch: ctx.followEpoch, id: ctx.followTarget.id, book_id: ctx.local.book_id,
        page_index: ctx.followTarget.page_index, sentence_index: ctx.followTarget.sentence_index } : null;
    const typingComplete = ctx.run.finished === null && (follow ? ctx.run.accepted && ctx.run.complete :
        ctx.ahead ? ctx.ahead.released : ctx.run.accepted && ctx.run.complete && !ctx.holdingRelease);
    const mediaWaiting = !follow && onMedia && ctx.run.finished === null;
    const nearing = !follow && ctx.nearEnd && !typingComplete && runState === "running";
    const clockPaused = ctx.run.pausedAt !== null || ctx.run.started === null || ctx.suspended || !!ctx.controlBusy;
    // The Reader is still on its own unit, which the chunk of a unit opened ahead may not hold.
    const chunk = ctx.ahead && ctx.run.finished === null ? ctx.ahead.chunk : ctx.chunks.current;
    // A followed status is not tied to the Reader's selection; it names the one last seen.
    const revision = follow ? ctx.reader?.current?.selection_revision ?? ctx.readerCurrent?.selection_revision ?? 0 : ctx.selectedRevision;
    const key = JSON.stringify([ctx.snapshot.sync.session_id, ctx.selectedRevision, runState, typingComplete, ctx.manualPaused, ctx.run.mode, ctx.run.limit, ctx.mediaEnabled, mediaWaiting, chunk, clockPaused, ctx.runId, ctx.terminal?.reason, nearing, follow]);
    if (!force && !ctx.statusDirty && key === ctx.reportedKey) return ctx.reportedPromise;
    ctx.reportedKey = key;
    ctx.statusDirty = false;
    ctx.reportedPromise = ctx.reportPractice({ selection_revision: revision, run_state: runState,
        typing_complete: typingComplete, user_paused: ctx.manualPaused, pause_echo: ctx.manualPaused && ctx.pauseEcho && !follow,
        media_enabled: ctx.mediaEnabled, media_waiting: mediaWaiting, near_end: nearing,
        chunk, follow,
        limit_kind: ctx.run.mode === "time" ? "finite" : ctx.run.mode, clock_paused: clockPaused,
        // The Reader refuses a changed outcome, and saving needs none: both are a manual stop to it.
        run_id: ctx.runId, run_start: ctx.run.started !== null || ctx.terminal ? ctx.runStart : null, outcome: ctx.terminal?.reason === "stopped_early" ? "manual_stop" : ctx.terminal?.reason || null,
        remaining_ms: ctx.run.mode === "time" ? Math.max(0, Math.floor(ctx.run.limit - ctx.run.elapsed(performance.now()))) : null }, ctx.snapshot);
    return ctx.reportedPromise;
}

export function syncPractice(ctx) {
    if (ctx.suspended || ctx.manualPaused || !["ready", "typing", "waiting"].includes(ctx.phase)) return;
    const gate = advanceReason(ctx);
    reportGate(ctx, gate);
    const owner = ctx.token;
    publishPractice(ctx).catch(error => fail(ctx, error, owner));
    // A followed run moves on as soon as its unit is confirmed.
    followNext(ctx);
}

export async function begin(ctx, continued = false, fresh = false) {
    // A committed media/blank handoff preserves the run even when Reader
    // left speech idle. Prepare that speech here instead of waiting for it.
    // Media before the first input still keeps the ordinary Ready start.
    continued = continued && ctx.run.started !== null && ctx.snapshot.playback?.state !== "idle";
    const owner = ++ctx.token;
    ctx.beginAgain = false;
    ctx.waitingForAudio = false;
    ctx.waitingForEngine = false;
    ctx.playOnInput = false;
    cancelCountdown(ctx);
    setPhase(ctx, "preparing");
    ctx.setStatus();
    const current = ctx.snapshot.current;
    try {
        await ctx.waitForConnection(fresh);
        if (!ctx.active || ctx.token !== owner) return;
        if (ctx.manualPaused) { setPhase(ctx, "paused"); await publishPractice(ctx); return; }
        await publishPractice(ctx);
        if (!ctx.active || ctx.token !== owner) return;
        // A followed status turns the Reader's speech off by itself.
        if (!ctx.followMode && ctx.snapshot.playback.audio_enabled !== ctx.audioEnabled) await send(ctx, "audio", { audio_enabled: ctx.audioEnabled });
        if (!ctx.active || ctx.token !== owner) return;
        if (["image", "scene"].includes(current.kind)) {
            // Hidden media shows no Continue; it comes back only if the move stalls.
            setPhase(ctx, "media"); ctx.mediaNext.hidden = !ctx.mediaEnabled; ctx.mediaNext.disabled = ctx.manualPaused;
            // Enter continues media; keep focus unless another field owns it.
            const focused = document.activeElement;
            if (!focused || focused === document.body || ctx.getEl("Stage")?.contains(focused)) ctx.input.focus({ preventScroll: true });
            // The media status goes first: hidden media sends media_next on the clock's first tick.
            await publishPractice(ctx, true);
            if (!ctx.active || ctx.token !== owner) return;
            startMediaClock(ctx);
            return;
        }
        // A truly blank reader unit is an ordered transition, not a lesson
        // or a speech request. Annotation-only units retain their old gate.
        // (A picture-only heading arrives as kind "image" and takes the media path above.)
        if (!ctx.run.target.length && !ctx.renderer.annotationOnly) return moveMedia(ctx);
        if (!ctx.run.target.length && !ctx.run.annotationOnly) throw new Error("The selected unit has no typable text.");
        const figure = ctx.snapshot.media;
        if (figure?.figure && ctx.mediaEnabled && figure.selection_revision === current.selection_revision &&
            ctx.figureShown !== current.selection_revision && !ctx.run.accepted && ctx.typingOffset === 0 && ctx.run.typed.length === 0) {
            if (await waitFigure(ctx, owner, figure.delay_ms)) ctx.figureShown = current.selection_revision;
            if (!ctx.active || ctx.token !== owner) return;
            if (ctx.manualPaused) { setPhase(ctx, "paused"); return; }
            setPhase(ctx, "preparing");
        }
        if (speechOn(ctx) && !(ctx.run.accepted && ctx.snapshot.playback.audio_ended) && ctx.snapshot.playback.state !== "playing") {
            const engine = ctx.snapshot.reader?.engine;
            if (engine === "failed") throw new Error(ctx.snapshot.reader.error || "Kokoro could not load.");
            // Not an error: consume() starts this unit again once the engine answers.
            if (engine === "loading") { ctx.waitingForEngine = true; return; }
        }
        // Observe the reader clearing its old error before a later phase reads it as a new
        // failure: Prepare no longer holds this start, and a running update would replace
        // the preparing status that clears it.
        if (!continued || ctx.run.accepted) while (ctx.snapshot.playback.state === "error") {
            await ctx.waitForConnection(true);
            if (!ctx.active || ctx.token !== owner) return;
        }
        const speaking = speechOn(ctx);
        const reuseAudio = speaking && ctx.snapshot.playback.audio_enabled && !ctx.snapshot.playback.user_paused &&
            ["playing", "loading", "ended"].includes(ctx.snapshot.playback.state);
        // Recover a completed local sentence before replaying audio or accepting more input.
        if (ctx.run.accepted) {
            if (!speaking || ctx.snapshot.playback.audio_ended ||
                (ctx.run.started !== null && ["playing", "loading"].includes(ctx.snapshot.playback.state))) {
                if (ctx.run.started !== null) startRun(ctx);
                setPhase(ctx, "waiting");
                syncPractice(ctx);
                return;
            }
        }
        if ((continued || reuseAudio) && speaking && current.kind !== "image") {
            if (ctx.snapshot.playback.state === "error") throw new Error(ctx.snapshot.playback.error || "Kokoro failed.");
            if (ctx.snapshot.playback.state === "paused") {
                if (ctx.snapshot.playback.user_paused) { ctx.manualPaused = true; ctx.pauseEcho = true; setPhase(ctx, ctx.run.started === null ? "ready" : "typing"); return; }
                return begin(ctx, false, true);
            }
            if (!["playing", "ended"].includes(ctx.snapshot.playback.state)) {
                ctx.waitingForAudio = true;
                return;
            }
        }
        const needsPlay = !continued && !reuseAudio && speaking;
        const awaitInput = ctx.run.started === null && !ctx.run.annotationOnly && !ctx.run.accepted;
        const speech = needsPlay ? startSpeech(ctx, !awaitInput) : null;
        ctx.playOnInput = needsPlay && awaitInput;
        if (ctx.manualPaused) { setPhase(ctx, "paused"); return; }
        ctx.setStatus();
        if (awaitInput && speaking && ctx.countdownMs > 0) await waitCountdown(ctx, owner, speech);
        if (!ctx.active || ctx.token !== owner) return;
        await ctx.waitForConnection();
        if (!ctx.active || ctx.token !== owner) return;
        ctx.playOnInput = needsPlay && awaitInput;
        if (ctx.run.started !== null) startRun(ctx);
        if (ctx.run.annotationOnly && ctx.run.complete) ctx.run.acceptSentence();
        setPhase(ctx, ctx.run.accepted ? "waiting" : awaitInput ? "ready" : "typing");
        ctx.setStatus();
        ctx.input.focus({ preventScroll: true });
        ctx.renderer.position();
        syncPractice(ctx);
    } catch (error) { fail(ctx, error, owner); }
}

export function consume(ctx, next, host) {
    if (ctx.disposed) return;
    ctx.pageHost = host;
    ctx.reader = next;
    next = ctx.followMode ? followReader(ctx, next) : followAhead(ctx, next);
    ctx.snapshot = next;
    if (!ctx.active) return;
    // FalcoType owns pause on media. The Reader's user_paused lags the status that
    // releases it, and adopting that stale value would re-pause after Resume.
    const ownsPause = ctx.phase === "figure" || ctx.phase === "media" && ["image", "scene"].includes(next.current?.kind);
    // A Prepare in progress is what clears the Reader's old pause, so it must not re-pause here.
    if (!ctx.controlBusy && !ctx.speechJob && !ownsPause && !ctx.rollover && ctx.phase !== "finished" && !!next.playback?.user_paused !== ctx.manualPaused) {
        ctx.manualPaused = !!next.playback?.user_paused;
        ctx.pauseEcho = ctx.manualPaused;
        setPhase(ctx, ctx.phase);
        ctx.statusDirty = true;
    }
    if (ctx.phase === "finished") ctx.continueButton.hidden = !!next.playback?.book_ended;
    if (next.transitioning) {
        ctx.input.readOnly = true;
        ctx.helper.state(false, false);
        return;
    }
    if (!next.current || !next.sync?.applied) return;
    if (ctx.run?.mode === "chunk" && ctx.run.started !== null && !ctx.terminal && ctx.selectedRevision === next.current.selection_revision &&
        next.playback?.advance_gate === "chunk_complete") {
        showResult(ctx, "chunk_end"); return;
    }
    if (ctx.rollover) {
        if (ctx.followMode ? landFollowMove(ctx) : applyRollover(ctx)) return;
        if (ctx.followMode ? !next.navigated : next.current.selection_revision === ctx.rollover.sourceRevision ||
            next.playback?.continuation_from === ctx.rollover.sourceRevision ||
            next.playback?.[ctx.rollover.manual ? "run_action" : "time_cut"]?.operation_id === ctx.rollover.intent.operation_id) {
            ctx.input.readOnly = true; renderControl(ctx);
            if (ctx.rollover.refused) void performTimeCut(ctx);
            return;
        }
        // An unrelated reader navigation owns its new target. Retire the
        // captured action rather than applying it to the newly selected book.
        ctx.rollover = null; cancel(ctx);
    }
    if (next.playback?.book_ended && (ctx.advancing || ctx.run?.accepted || ctx.phase === "media" || ctx.ahead)) { showResult(ctx); return; }
    const key = identity(next);
    const media = ["image", "scene"].includes(next.current.kind);
    host.hidden = true;
    if (key !== ctx.selected) {
        // Pending ACKs and local advancing state do not prove a handoff.
        // Explicit Reader navigation owns a fresh start immediately.
        const readerContinued = ctx.selectedRevision !== null && next.playback?.continuation_from === ctx.selectedRevision;
        if (ctx.phase === "finished" && ctx.terminal?.session === next.sync.session_id && ctx.runBook === next.current.book_id && readerContinued) {
            ctx.selected = key;
            ctx.selectedRevision = next.current.selection_revision;
            host.hidden = true;
            publishPractice(ctx, true).catch(() => {});
            if (ctx.finishJob?.ack) { ctx.finishJob.ack = false; void settleFinish(ctx); }
            return;
        }
        if (ctx.holdResult) {
            // The ACK belonged to the run's sentence and can no longer arrive: settle it here.
            if (!ctx.finishJob?.ack) { ctx.finishJob = { busy: false, ack: true, error: null }; acknowledgeOutcome(ctx); ctx.setStatus(); renderControl(ctx); }
            return;
        }
        const continueRun = readerContinued && (ctx.advancing || ctx.run?.accepted || ctx.phase === "media" || ctx.aheadDropped) && ctx.run && ctx.run.finished === null && ctx.runBook === next.current.book_id;
        const continued = continueRun && readerContinued;
        ctx.aheadDropped = false;
        if (!continueRun && ctx.run?.started !== null && ctx.run?.finished === null && ctx.run.expired(performance.now())) { timeExpired(ctx); return; }
        // A long run is offered as a result before the new selection replaces it.
        if (!continueRun && keepsStoppedRun(ctx)) { showResult(ctx, stoppedReason(ctx), { readerMoved: true }); return; }
        cancel(ctx, !continueRun);
        if (!continueRun) {
            ctx.chunks.reset();
            if (ctx.run && ctx.run.finished === null) captureOutcome(ctx, "abandoned");
            freshRun(ctx);
            ctx.runBook = next.current.book_id;
            ctx.countdownMs = 3000;
            ctx.overlays.reset();
        }
        ctx.advancing = false;
        ctx.reportedKey = "";
        ctx.advanceGate = "";
        ctx.selected = key;
        ctx.selectedRevision = next.current.selection_revision;
        ctx.typingOffset = 0;
        ctx.stenoInput.clear(); markWordBoundary({ preservePendingCase: !!continued });
        ctx.input.value = "";
        ctx.result.hidden = true;
        ctx.mediaNext.hidden = true;
        selectTarget(ctx, media);
        metrics(ctx);
        begin(ctx, continued);
    } else {
        // Preparation owns an acknowledged command; its prior error may still be in flight.
        // Continued audio has no host command, so its loading failure must still surface here.
        if (next.playback?.state === "error" && !["finished", "error"].includes(ctx.phase) &&
            (ctx.phase !== "preparing" || ctx.waitingForAudio)) fail(ctx, new Error(next.playback.error || "Kokoro failed."), ctx.token);
        if (ctx.beginAgain && ctx.phase === "preparing" && !ctx.manualPaused && !ctx.suspended) { begin(ctx, false, true); return; }
        if (!ctx.manualPaused && !ctx.suspended && !ctx.controlBusy) {
            // Kokoro loaded (or failed), or the Reader lifted a pause that held this unit's start.
            if (ctx.waitingForEngine && next.reader?.engine !== "loading" || ctx.phase === "paused") { begin(ctx, false, true); return; }
        }
        if (!ctx.ahead && ctx.heldLimits) {
            const limits = ctx.heldLimits;
            ctx.heldLimits = null;
            if (ctx.run?.finished === null && !ctx.terminal && applyRunLimits(ctx, limits)) return;
        }
        if (ctx.heldAudio && switchMode(ctx)) return;
        const interruptedAudio = next.playback?.state === "paused" && next.playback.audio_enabled && !next.playback.audio_ended;
        // Speech cut off while typing ahead would never release the Reader, so it recovers too.
        if (!ctx.manualPaused && !ctx.controlBusy && !ctx.recovering && !ctx.speechJob && ["typing", "waiting"].includes(ctx.phase) && !next.readerMoving) {
            // So does a started run's speech that never began.
            const unstartedSpeech = speechOn(ctx) && ctx.run.started !== null && !ctx.playOnInput && !ctx.waitingForAudio && ["idle", "ready"].includes(next.playback?.state) &&
                next.playback.audio_enabled && !next.playback.audio_ended && !next.playback.book_ended;
            if (unstartedSpeech && ctx.speechTries?.revision !== ctx.selectedRevision) ctx.speechTries = { revision: ctx.selectedRevision, count: 0 };
            if (unstartedSpeech && ++ctx.speechTries.count > SPEECH_TRIES) fail(ctx, new Error("Kokoro did not start."), ctx.token);
            else if (!ctx.ahead && next.playback?.advance_gate === "paused" || interruptedAudio || unstartedSpeech) {
                const job = {};
                ctx.recovering = job;
                void begin(ctx, false, true).then(() => ctx.speechJob).finally(() => { if (ctx.recovering === job) ctx.recovering = false; });
            }
        }
        if (ctx.waitingForAudio && !ctx.manualPaused && ["playing", "ended", "paused"].includes(next.playback?.state)) {
            begin(ctx, next.playback.state !== "paused", next.playback.state === "paused");
        }
        if (["ready", "typing"].includes(ctx.phase)) ctx.input.readOnly = ctx.suspended || ctx.manualPaused || ctx.controlBusy;
        if (ctx.phase === "media") ctx.mediaNext.disabled = ctx.suspended || ctx.manualPaused || ctx.controlBusy || ctx.advancing;
        syncPractice(ctx);
        if (ctx.phase === "media") publishPractice(ctx).catch(error => fail(ctx, error, ctx.token));
        if (ctx.manualPaused) publishPractice(ctx).catch(error => fail(ctx, error, ctx.token));
        tickMedia(ctx);
        renderControl(ctx);
        reconcileConfirm(ctx);
        // A unit finished while the Reader was catching up, or held by a pause, can move on now.
        if (ctx.followMode) followNext(ctx);
        else moveAhead(ctx);
    }
}

export async function pressControl(ctx) {
    if (ctx.active && ctx.phase === "finished" && ctx.finishJob?.error) { await settleFinish(ctx); return; }
    if (!ctx.active || ctx.suspended || ctx.controlBusy || ctx.phase === "finished" || !ctx.snapshot?.current) return;
    if (ctx.phase === "error") {
        trace(ctx, "retry_clicked");
        ctx.speechTries = null;
        if (ctx.rollover) { await performTimeCut(ctx); return; }
        if (ctx.pageWait) { retryPage(ctx); return; }
        ctx.manualPaused = false;
        const job = {};
        ctx.controlBusy = job;
        try { await begin(ctx, false, true); }
        finally { if (ctx.controlBusy === job) { ctx.controlBusy = false; setPhase(ctx, ctx.phase); if (!ctx.input.readOnly) ctx.input.focus({ preventScroll: true }); } }
        return;
    }
    const job = {};
    ctx.controlBusy = job;
    const owner = ctx.token, previousPhase = ctx.phase;
    try {
        if (ctx.manualPaused) {
            trace(ctx, "resume_clicked");
            ctx.manualPaused = false;
            setPhase(ctx, "preparing");
            await publishPractice(ctx, true);
            if (!ctx.active || ctx.token !== owner) return;
            const idleStart = ctx.run.started === null && ["ready", "countdown"].includes(previousPhase);
            const engineWait = speechOn(ctx) && ctx.snapshot.reader?.engine === "loading";
            // Media has no speech: the running status itself releases the Reader's hold.
            if (!ctx.followMode && !["image", "scene"].includes(ctx.snapshot.current.kind) && previousPhase !== "figure") {
                if (idleStart && ctx.playOnInput && ctx.audioEnabled && !engineWait) startSpeech(ctx, false);
                // While the voice loads, a Resume only lifts the Reader's pause.
                else if (engineWait || ctx.run.started !== null || idleStart) await send(ctx, "resume");
            }
            if (!ctx.active || ctx.token !== owner) return;
            // A move that landed during the pause never started this media or blank unit.
            const unstarted = previousPhase === "paused" && (["image", "scene"].includes(ctx.snapshot.current.kind) || !ctx.run.target.length);
            // A figure's own wait is still running; it keeps its remaining time.
            // A start the pause interrupted is made again, for the engine and Kokoro setting of now.
            if (unstarted || previousPhase !== "figure" && (previousPhase === "preparing" || engineWait && idleStart || ctx.run.started === null && !idleStart)) await begin(ctx, false, true);
            else {
                setPhase(ctx, previousPhase === "paused" ? ctx.run.accepted ? "waiting" : "typing" : previousPhase);
                await publishPractice(ctx, true);
                syncPractice(ctx);
            }
        } else {
            trace(ctx, "pause_clicked");
            ctx.manualPaused = true;
            ctx.pauseEcho = false;
            setPhase(ctx, ctx.phase);
            await publishPractice(ctx, true);
            if (!ctx.active || ctx.token !== owner) return;
            if (!ctx.followMode) await send(ctx, "pause");
        }
    } catch (error) { fail(ctx, error, owner); }
    finally { if (ctx.controlBusy === job) { ctx.controlBusy = false; setPhase(ctx, ctx.phase); if (!ctx.input.readOnly) ctx.input.focus({ preventScroll: true }); } }
}

export async function applyAudio(ctx) {
    if (!ctx.active || !ctx.snapshot?.current) return;
    if (ctx.followMode) {
        // The followed status stops the Reader's speech; nothing here waits for audio.
        ctx.waitingForAudio = false; ctx.playOnInput = false; ctx.statusDirty = true;
        if (["countdown", "preparing"].includes(ctx.phase) && !ctx.manualPaused) await begin(ctx);
        else { publishPractice(ctx, true).catch(error => fail(ctx, error, ctx.token)); followNext(ctx); }
        return;
    }
    // The Reader takes this run's status before its command. Right after a switch from
    // following, a followed status that reached it later would turn its speech off again.
    // A start that began meanwhile sends its own audio command.
    const statusThenAudio = async () => {
        const owner = ctx.token;
        try {
            await publishPractice(ctx, true);
            if (ctx.active && ctx.token === owner) await send(ctx, "audio", { audio_enabled: ctx.audioEnabled });
        } catch (error) { if (ctx.active && ctx.token === owner) ctx.setStatus(error.message, true); }
    };
    if (ctx.phase === "media") { await statusThenAudio(); return; }
    if (ctx.phase === "finished" || ctx.manualPaused) {
        if (ctx.run?.started === null) ctx.playOnInput = ctx.audioEnabled;
        await statusThenAudio();
        return;
    }
    const owner = ++ctx.token;
    cancelCountdown(ctx);
    try {
        if (["waiting", "media"].includes(ctx.phase)) {
            const previousPhase = ctx.phase;
            setPhase(ctx, "preparing");
            await publishPractice(ctx, true);
            if (ctx.token !== owner) return;
            await send(ctx, "audio", { audio_enabled: ctx.audioEnabled });
            if (ctx.token !== owner) return;
            if (ctx.audioEnabled && ctx.snapshot.current.kind !== "image") {
                await send(ctx, "prepare");
                if (ctx.token !== owner) return;
                await send(ctx, "play");
            }
            if (ctx.token === owner) {
                setPhase(ctx, previousPhase);
                await publishPractice(ctx, true);
                syncPractice(ctx);
            }
        } else await begin(ctx);
    } catch (error) { fail(ctx, error, owner); }
}

// Returns true when the new limit has already ended the run.
export function applyRunLimits(ctx, { mode, chunk }) {
    const now = performance.now();
    if (ctx.run.mode === "time" && ctx.run.started !== null && ctx.run.elapsed(now) >= ctx.run.limit) {
        timeExpired(ctx); return true;
    }
    ctx.run.setMode(ctx.runMode, ctx.duration, now);
    if (ctx.runMode === "chunk" && ctx.chunkSource && ctx.selectedPosition && (mode !== ctx.runMode || chunk !== ctx.chunkPreset)) {
        ctx.renderer.setChunk(ctx.chunks.select(ctx.chunkSource, ctx.selectedPosition.sentence_index, ctx.chunkPreset, false));
        // Picked at the run's start, it is the chunk Restart returns to.
        const atStart = ctx.runStart?.page_index === ctx.selectedPosition.page_index && ctx.runStart.sentence_index === ctx.selectedPosition.sentence_index;
        ctx.runStartCursor = atStart ? ctx.chunks.capture() : null;
    }
    setupCapture(ctx);
    if (ctx.run.expired(performance.now())) { timeExpired(ctx); return true; }
    metrics(ctx);
    publishPractice(ctx, true).catch(error => fail(ctx, error, ctx.token));
    return false;
}

export function onSettings(ctx, event) {
    const previousChunk = ctx.chunkPreset, previousMode = ctx.runMode;
    const next = event.detail;
    ctx.chunkPreset = next.chunk;
    ctx.runMode = next.target;
    ctx.timeCutMode = next.continue_from;
    ctx.resetCutMode = next.esc_goes_to;
    ctx.autoEnter = next.auto_enter;
    const editingChanged = ctx.editing.skipWords !== next.skip_words || ctx.editing.deleteCorrectWords !== next.delete_correct_words;
    ctx.editing = editingPolicy(next);
    // Before first text, replace only the empty local display/capture. Once
    // typing starts, the target's editing rules stay fixed for replay/Undo
    // and apply from the next target.
    // Punctuation follows the same rule: a run takes it before its first text, then
    // keeps it for replay and grading; a later change waits for the next run.
    const punctuation = next.punctuation;
    const punctuationChanged = !!ctx.run && ctx.run.punctuationMode !== punctuation && ctx.run.started === null && !ctx.run.typed.length && !ctx.run.accepted;
    if (punctuationChanged) ctx.run.punctuationMode = punctuation;
    if ((editingChanged || punctuationChanged) && ctx.active && ctx.run?.started === null && ctx.run.finished === null && !ctx.run.typed.length && !ctx.run.accepted && !ctx.rollover && ctx.snapshot?.current && ctx.pageHost)
        selectTarget(ctx, ["image", "scene"].includes(ctx.snapshot.current.kind));
    const nextDuration = bookDuration(next.time_seconds);
    const timeChanged = ctx.duration !== nextDuration;
    const audioChanged = ctx.audioEnabled !== next.speak;
    ctx.duration = nextDuration;
    ctx.audioEnabled = next.speak;
    const mediaChanged = ctx.mediaEnabled !== next.media;
    ctx.mediaEnabled = next.media;
    updateDisplay(ctx);
    reconcileConfirm(ctx);
    if (mediaChanged) publishPractice(ctx, true).catch(error => fail(ctx, error, ctx.token));
    if (mediaChanged && !ctx.mediaEnabled) {
        // Hidden mid-wait: nothing is left to show, so the picture or break ends now.
        if (ctx.phase === "figure") ctx.figureResolve?.(true);
        if (ctx.mediaClock?.delay) { ctx.mediaClock.delay = ctx.mediaClock.remaining = 0; tickMedia(ctx); }
    }
    if (mediaChanged && ctx.phase === "media") ctx.mediaNext.hidden = !ctx.mediaEnabled && !(ctx.mediaClock?.tries >= MEDIA_AUTO_TRIES);
    if ((previousMode !== ctx.runMode || timeChanged || ctx.runMode === "chunk" && previousChunk !== ctx.chunkPreset) && ctx.active && ctx.run && ctx.run.finished === null && !ctx.terminal && !ctx.rollover) {
        const limits = ctx.heldLimits || { mode: previousMode, chunk: previousChunk };
        if (ctx.ahead) ctx.heldLimits = limits;
        else if (applyRunLimits(ctx, limits)) return;
    }
    if (audioChanged) { ctx.heldAudio = true; switchMode(ctx); }
    setupCapture(ctx);
    if (!ctx.run) { const countEl = ctx.getEl("Count"); if (countEl) countEl.textContent = formatTime(ctx.duration); }
}
