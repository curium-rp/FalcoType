import { BookStenoInput, bookTapeStatus, normalizeTarget } from "./book-typing-run.js";
import { BookAutoEnter } from "./book-confirm.js";
import { getBookPracticeSettings } from "../settings/book-practice-preferences.js";
import { BookRenderer } from "./book-renderer.js";
import { BookMediaView } from "./book-media-view.js";
import { getTheory } from "../steno-app/steno-engine.js";
import { ensureStenoDict, getStenoFormattingContext, isDictReady, setStenoFormatter } from "../steno-app/steno-dict.js";
import { bookStenoFormatter } from "../steno/format.js";
import { BookOverlays } from "./feedback/book-overlays.js";
import { BookChunkCursor } from "./book-chunks.js";
import { captureStenoReplayFeedback } from "./result/book-replay-steno.js";
import { projectBookReplay, renderBookReplayContent } from "./result/book-replay.js";
import { getBookDisplaySettings } from "../settings/book-profile.js";
import { BookResultView } from "./result/book-result.js";
import { BookHelperInput } from "./helper/book-input.js";
import { BookHelperView } from "./helper/book-view.js";
import { CaretMaps } from "../caret/caret-position.js";
import {
    canAcceptInput, carryTarget, confirmBlock, confirmState, continuesParagraph,
    controlState, createTypingState, formatTime, nextCapital, trace, unitStatus, unitType,
} from "./typing/state.js";
import { cancel, metrics, offerCaretMaps, renderControl, setPhase, setupCapture, showStatus, stampCaret } from "./typing/display.js";
import { resetFollow } from "./typing/follow.js";
import { captureOutcome, releaseReview, resetRun, resultAction, stopRun } from "./typing/finish.js";
import { consume, pressControl, publishPractice } from "./typing/session.js";
import { acceptComplete, wireTypingInput } from "./typing/input.js";

/** Create the Book typing controller for the active Book practice DOM. */
export function initBookTyping({ command, reportPractice, setStatus, waitForConnection = () => Promise.resolve(), wakePoll = () => {} }) {
    const el = id => document.getElementById(id);
    const getEl = name => el(`bookPractice${name}`);
    const input = getEl("Input");
    const viewport = getEl("BookViewport");
    if (!input || !viewport) return null;
    if (input.bookTypingController) return input.bookTypingController;
    const listeners = [];
    const listen = (target, type, handler, options) => {
        target?.addEventListener(type, handler, options);
        listeners.push(() => target?.removeEventListener(type, handler, options));
    };
    const ctx = createTypingState({ command, reportPractice, setStatus, waitForConnection, wakePoll, input, viewport, el, getEl, listen, listeners });
    ctx.renderer = new BookRenderer(viewport);
    // Caret maps, one set per theory and dictionary generation: the Helper offers
    // each word's outlines as it shows them, and the caret reads the map of the
    // outline being typed when a chord's output doesn't place it (caret-position.js).
    ctx.caretMaps = new CaretMaps();
    const warmBookCaretMaps = () => ctx.caretMaps.warm(getTheory());
    if (isDictReady()) warmBookCaretMaps();
    listen(document, "steno-dict-ready", warmBookCaretMaps);
    listen(document, "steno-theory-changed", warmBookCaretMaps);
    ctx.mediaView = new BookMediaView(getEl("Canvas"));
    ctx.stenoInput = new BookStenoInput();
    ctx.chunks = new BookChunkCursor();
    ctx.autoEnterDriver = new BookAutoEnter({ state: () => confirmState(ctx), blocked: () => confirmBlock(ctx),
        accept: explicit => acceptComplete(ctx, explicit), text: () => input.value, owner: () => ctx.run });
    ctx.helperView = new BookHelperView(el("bookHelper"), { getSettings: getBookDisplaySettings,
        focusInput: () => { if (canAcceptInput(ctx)) input.focus({ preventScroll: true }); },
        choose: (outline, owner) => ctx.helper.helper.choose(outline, owner), retry: async () => {
            const owner = ctx.helper.helper.owner;
            await ensureStenoDict(null, { retryIncomplete: true });
            if (ctx.helper.helper.owner === owner) return ctx.helper.retry();
        } });
    ctx.helper = new BookHelperInput({ feedback: () => ctx.renderer.feedback, getTheory, eventTarget: document,
        presentState: (state, context) => {
            ctx.helperPresentation = context; ctx.helperView.update(state, context); offerCaretMaps(ctx, state);
            // The Helper moved on to a word with nothing typed yet: the last word is
            // done, so the stroke diagram under the board drops its last stroke. A new
            // lookup of the same word (a command changed its format) is not a move.
            const word = state?.target ? `${state.target.run_id}:${state.target.target_id}:${state.target.word_start}` : null;
            if (word && word !== ctx.helperWord) {
                ctx.helperWord = word;
                if (!state.actual && !state.step) ctx.overlays.wordDone();
            }
            // A hint shown while the sentence before waited counts for the word it was for.
            if ((state?.reveal?.visible || context.seen) && !context.preview && state.owner && state.target) ctx.recording?.noteHint(`${state.owner.target_id}:${state.target.word_start}`);
        },
        getInputFormat: getStenoFormattingContext,
        getCapabilities: () => bookStenoFormatter.capabilities,
        // With Auto Enter off, the Enter board has already asked for it.
        isParagraphWrap: () => ctx.paragraphWrap && ctx.autoEnter,
        getCarryTarget: () => carryTarget(ctx),
        settings: getBookDisplaySettings(), present: detail => {
            document.dispatchEvent(new CustomEvent("book-helper-feedback", { detail }));
            // A wrong stroke holds the caret where the good strokes reached; the tape
            // takes that caret for it.
            if (detail.tape?.isMiss && detail.tape.miss_kind === "stroke")
                stampCaret(ctx, detail.tape.stroke_id, { restamp: true });
            if (ctx.run && !ctx.terminal && ctx.run.finished === null)
                ctx.recording?.feedback(captureStenoReplayFeedback(ctx.renderer.feedback, detail.tape), ctx.run, performance.now());
        } });
    ctx.overlays = new BookOverlays(input, () => canAcceptInput(ctx), event => {
        ctx.renderer.observeInput(event);
        if (ctx.run && !ctx.terminal && ctx.run.finished === null && !(event.kind === "stroke" && ctx.run.mode === "time" &&
            ctx.run.started !== null && ctx.run.elapsed(performance.now()) >= ctx.run.limit)) {
            setupCapture(ctx); ctx.recording?.observe({ ...event, source: event.inputSource || event.source,
                feedback: captureStenoReplayFeedback(ctx.renderer.feedback) }, ctx.run, performance.now(), Date.now());
        }
        // Simple steno has no strokes for the Helper to follow.
        if ((event.kind === "stroke" || event.source === "steno") && event.input_kind !== "steno_text") ctx.helper.observe(event);
        else ctx.helper.clear();
    });
    ctx.renderer.cursorProgress.mapsFor = word => {
        const resolver = ctx.helper.helper.resolver;
        return resolver && !resolver.disposed ? ctx.caretMaps.get(resolver.theory, resolver.generation, word) : [];
    };
    ctx.resultView = new BookResultView(ctx.result, { action: action => resultAction(ctx, action), release: (keep = true) => releaseReview(ctx, keep) });

    wireTypingInput(ctx);
    showStatus(ctx);
    const countEl = getEl("Count"); if (countEl) countEl.textContent = formatTime(ctx.duration);

    const api = {
        consume(next, host) { consume(ctx, next, host); },
        // Keyboard shortcuts. Each runs only when its control could be pressed.
        resetRun(position = ctx.resetCutMode) { return resetRun(ctx, position); },
        // Pause, Resume, or Retry after a failure, whichever applies.
        togglePause() { if (controlState(ctx).available) { void pressControl(ctx); return true; } return false; },
        // Typing doesn't wait while the Reader moves: a unit opened ahead, or a followed run.
        get localAhead() { return !!ctx.ahead || ctx.followMode; },
        get speaks() { return ctx.audioEnabled; },
        // A handoff is on its way: the new unit or its speech matters within milliseconds.
        get handoffPending() {
            // A result or an error waits for the user, not the Reader: the normal pace.
            if (ctx.followMode) return !["finished", "error"].includes(ctx.phase) &&
                (!!ctx.pageWait || ctx.heldAudio && !(ctx.audioEnabled && ctx.reader?.reader?.engine === "loading") || ctx.phase === "preparing");
            return ctx.advancing || ctx.phase === "preparing" && !ctx.waitingForEngine ||
                ctx.phase === "waiting" && !!ctx.run?.accepted && (!!ctx.ahead || !ctx.snapshot?.playback?.audio_enabled || !!ctx.snapshot.playback.audio_ended);
        },
        stopRun() { return stopRun(ctx); },
        get control() { return { ...controlState(ctx), paused: ctx.manualPaused }; },
        get lastTimedResult() { return ctx.lastTimedResult; },
        get lastOutcome() { return ctx.lastOutcome; },
        get lastSummary() { return ctx.lastSummary; },
        get currentReview() { return ctx.currentReview; },
        get helperState() { return ctx.helper.helper.state; },
        // Read-only view for the DEBUG autopilot panel.
        debugView() {
            const model = ctx.renderer.feedback, core = ctx.helper.helper, word = ctx.active && ctx.run ? ctx.helper.word() : null;
            const cells = ctx.run?.comparison.cells || [];
            const confirm = confirmState(ctx);
            return { active: ctx.active, phase: ctx.phase, suspended: ctx.suspended, paused: ctx.manualPaused || !!ctx.controlBusy, auto_enter: ctx.autoEnter,
                confirm, confirm_block: confirm === "none" ? null : confirmBlock(ctx), unit_status: unitStatus(ctx),
                enter_hint: confirm === "enter" && !continuesParagraph(ctx) && ctx.overlays.runSource.mode !== "qwerty" ? ctx.helper.enterHint(nextCapital(ctx))?.outline || null : null,
                can_input: canAcceptInput(ctx), input_path: ctx.overlays.inputPath(), theory: getTheory(),
                run_id: ctx.runId, run_mode: ctx.run?.mode, complete: !!ctx.run?.complete, accepted: !!ctx.run?.accepted,
                cadence: ctx.recording && { ...ctx.recording.rhythm.stats(), strokes: ctx.recording.rhythm.strokes, undos: ctx.recording.rhythm.undos,
                    consistency: ctx.recording.rhythm.consistency },
                punctuation: model.punctuationMode || "strict", punctuation_setting: getBookPracticeSettings().punctuation,
                location: model.location, unit: unitType(ctx),
                target: model.target.slice(model.offset).join(""), typed: model.typed.join(""),
                wrong: cells.filter(cell => cell && (cell.state === "wrong" || cell.extra)).length,
                word: word && { start: word.start, end: word.end, text: model.target.slice(word.start, word.end).join("") },
                helper: core.state, presentation: ctx.helperPresentation, last_accepted: ctx.debugAccepted,
                helper_busy: !!(core.indexBuild || core.observedJob || core.state?.phase === "loading" || core.resolveResult?.loading),
                outline_preference: getBookDisplaySettings().helper_preference, phrase_mode: getBookDisplaySettings().helper_phrase_mode };
        },
        // DEBUG Helper dump: the current paragraph, word by word, as the Helper looks it up.
        async debugHelperDump() {
            const units = ctx.renderer.paragraphUnits().map(unit => ({ ...unit, text: normalizeTarget(unit.text) })).filter(unit => unit.text);
            if (!units.length) return { available: false, reason: "no Book sentence selected" };
            const display = getBookDisplaySettings(), punctuation = ctx.renderer.feedback.punctuationMode || "strict";
            return { ...(await ctx.helper.debugLookup(units, punctuation)), theory: getTheory(), punctuation, auto_enter: ctx.autoEnter,
                outline_preference: display.helper_preference, phrase_mode: display.helper_phrase_mode };
        },
        // The paper tape's rows, for the debug window.
        debugTape() {
            return { rows: ctx.overlays.model.rows.map(row => {
                const note = row.note || (!row.word && row.tags?.length ? row.tags.join(" · ") : "");
                return { id: row.id, outline: row.outline, word: row.word, note, tags: row.tags || [],
                    joined: row.joined || "", caret: row.caret || "", miss: !!row.isMiss, status: bookTapeStatus(row) };
            }) };
        },
        acceptDebugSentence() { return acceptComplete(ctx, true); },
        holdDebugCadence() {
            const owner = ctx.recording;
            owner?.interruptCadence();
            let released = false;
            return () => {
                if (!released && owner && ctx.recording === owner) owner.interruptCadence();
                released = true;
            };
        },
        reviewAt(time, eventId) { return projectBookReplay(ctx.currentReview?.preview, time, eventId); },
        renderReview(host, time, eventId) { return renderBookReplayContent(host, projectBookReplay(ctx.currentReview?.preview, time, eventId)); },
        releaseReview(keepCommands = true) { return releaseReview(ctx, keepCommands); },
        suspend(value, reportPause = true) {
            if (ctx.disposed) return;
            if (ctx.suspended === value) return;
            ctx.suspended = value;
            trace(ctx, "typing_suspended");
            setPhase(ctx, ctx.phase);
            ctx.mediaNext.disabled = value || ctx.manualPaused || ctx.controlBusy;
            ctx.continueButton.disabled = value;
            renderControl(ctx);
            ctx.statusDirty = true;
            if (value && reportPause) publishPractice(ctx, true).catch(() => {});
        },
        active(value) {
            if (ctx.disposed) return;
            setStenoFormatter(value ? bookStenoFormatter : null);
            ctx.helper.release();
            if (ctx.run && ctx.run.finished === null) captureOutcome(ctx, "abandoned");
            releaseReview(ctx, false); ctx.recording?.release(); ctx.recording = null;
            ctx.summaryCapture = null; ctx.holdResult = false;
            ctx.runId = null; ctx.runStart = null; ctx.runStartCursor = null; ctx.terminal = null; ctx.finishJob = null;
            ctx.rollover = null; ctx.typingOffset = 0; ctx.lastTimedResult = null;
            ctx.chunks.reset(); ctx.chunkSource = null; ctx.chunkToken = null;
            ctx.stenoInput.clear();
            ctx.acceptedSteno = null;
            ctx.active = value;
            ctx.suspended = false;
            ctx.manualPaused = false; ctx.controlBusy = false; ctx.recovering = false;
            cancel(ctx);
            ctx.run = null; ctx.runBook = null; ctx.selected = ""; ctx.snapshot = null; ctx.advancing = false; ctx.ahead = null;
            resetFollow(ctx);
            ctx.selectedRevision = null; ctx.selectedPosition = null;
            ctx.reportedKey = "";
            ctx.statusDirty = false;
            ctx.advanceGate = "";
            setPhase(ctx, "idle");
            ctx.result.hidden = true;
            ctx.viewport.hidden = true;
            ctx.mediaNext.hidden = true;
            ctx.input.value = "";
            metrics(ctx);
            ctx.renderer.clear();
            ctx.overlays.reset();
        },
        unavailable() {
            if (!ctx.active) return;
            ctx.helper.release();
            if (ctx.run && ctx.run.finished === null) captureOutcome(ctx, "interrupted");
            releaseReview(ctx, false); ctx.recording?.release(); ctx.recording = null;
            ctx.summaryCapture = null; ctx.holdResult = false;
            ctx.runId = null; ctx.runStart = null; ctx.runStartCursor = null; ctx.terminal = null; ctx.finishJob = null;
            ctx.rollover = null; ctx.typingOffset = 0; ctx.lastTimedResult = null;
            ctx.chunks.reset(); ctx.chunkSource = null; ctx.chunkToken = null;
            ctx.suspended = false;
            ctx.manualPaused = false; ctx.controlBusy = false; ctx.recovering = false;
            cancel(ctx);
            setPhase(ctx, "idle");
            ctx.viewport.hidden = true;
            ctx.result.hidden = true;
            ctx.mediaNext.hidden = true;
            ctx.selected = ""; ctx.ahead = null;
            resetFollow(ctx);
            ctx.selectedRevision = null; ctx.selectedPosition = null;
            ctx.reportedKey = "";
            ctx.run = null; ctx.runBook = null; ctx.snapshot = null; ctx.pageHost = null;
            ctx.input.value = "";
            metrics(ctx);
            ctx.renderer.clear();
            ctx.overlays.reset();
        },
        get runActive() {
            return !!(ctx.run && ctx.run.started !== null && ctx.run.finished === null && ctx.run.pausedAt === null && !ctx.manualPaused);
        },
        dispose() {
            if (ctx.disposed) return;
            api.active(false); ctx.disposed = true;
            ctx.listeners.splice(0).forEach(remove => remove());
            ctx.resultView?.dispose(); ctx.overlays.dispose(); ctx.helper.dispose(); ctx.helperView.dispose(); ctx.renderer.dispose(); ctx.mediaView.dispose();
            ctx.pageHost = null;
            if (input.bookTypingController === api) delete input.bookTypingController;
        },
    };
    input.bookTypingController = api;
    listen(window, "pagehide", () => api.dispose(), { once: true });
    return api;
}
