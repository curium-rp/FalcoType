import { getTheory } from "../../steno-app/steno-engine.js";
import { isBookParagraphWrap, readBookChunkUnits } from "../book-text.js";
import { captureBookReplayFragment } from "../result/book-replay.js";
import { getBookDisplaySettings } from "../../settings/book-profile.js";
import { getZone } from "../../core/settings-zones.js";
import { helperCharacters } from "../../steno/text.js";
import { formatAccuracy, formatWpm } from "../../shared/run-metrics.js";
import {
    NEAR_END_MS, cancelPunctuation, checkpointSteno, confirmState, continuesParagraph,
    formatTime, nextCapital, reconcileConfirm, speechOn, trace, unitStatus,
} from "./state.js";
import { timeExpired } from "./finish.js";
import { syncPractice } from "./session.js";

// Only the word's outlines are kept here; a map is worked out when the caret
// first needs it. It never changes the Helper's candidates or their order.
export function offerCaretMaps(ctx, state) {
    try {
        const resolver = ctx.helper.helper.resolver, target = state?.target;
        if (!resolver || resolver.disposed || !target || !state.candidates?.length) return;
        const word = helperCharacters(target.text).slice(target.word_start, target.word_end).join("");
        if (!/^[\p{L}\p{N}]+$/u.test(word)) return;
        // The word's own outlines, without the commands in front (KPA*): those are
        // not the word's strokes. The selected hint comes first.
        const rows = state.candidates.filter(path => !path.phrase && !path.guidance_rank && (path.text || "").trim().toLowerCase() === word.toLowerCase())
            .map(path => ({ selected: path.outline === state.selected, steps: (path.lexical_outline || path.outline).split("/").filter(Boolean) }))
            .sort((a, b) => Number(b.selected) - Number(a.selected));
        ctx.caretMaps.offer(resolver.theory, resolver.generation, word, rows, step => resolver.lookup([step], false)?.entry?.text || "");
    } catch { /* the caret falls back to its simple walk */ }
}

// The live tape stamps each stroke's caret word; the result tape replays the same one.
export function stampCaret(ctx, strokeId, options) {
    ctx.overlays.annotate(ctx.renderer.tapeView(), strokeId, options);
    if (strokeId && ctx.run && !ctx.terminal && ctx.run.finished === null) ctx.recording?.caret(strokeId, ctx.overlays.strokeCaret(strokeId), ctx.run, performance.now());
}

export function renderConfirmation(ctx) {
    const waitingForEnter = confirmState(ctx) === "enter";
    if (!waitingForEnter) ctx.enterAsked = false;
    if (ctx.readyPrompt) {
        const message = ctx.manualPaused ? "Paused—Ctrl+P to resume" : speechOn(ctx) ? "Ready—start typing" : "Start typing";
        if (ctx.readyPrompt.textContent !== message) ctx.readyPrompt.textContent = message;
        ctx.readyPrompt.hidden = !ctx.manualPaused && ctx.phase !== "ready" || ctx.suspended || !!ctx.controlBusy;
    }
    const cueEnter = !ctx.enterLearned || ctx.enterAsked;
    if (ctx.enterButton) {
        ctx.enterButton.hidden = !ctx.active || !waitingForEnter || !cueEnter || continuesParagraph(ctx);
        ctx.enterButton.disabled = ctx.suspended || ctx.manualPaused || !!ctx.controlBusy;
    }
    const showEnter = waitingForEnter && cueEnter && !continuesParagraph(ctx) && !ctx.suspended && !ctx.manualPaused && !ctx.controlBusy && ctx.overlays.runSource.mode !== "qwerty";
    ctx.helperView.enter(showEnter ? ctx.helper.enterHint(nextCapital(ctx)) : null, { now: ctx.enterAsked });
}

export function syncBarsTyping(ctx) {
    const typing = !!(ctx.active && ctx.run && ctx.run.started !== null && ctx.run.finished === null &&
        !ctx.manualPaused && !ctx.suspended && !["idle", "finished", "error", "paused"].includes(ctx.phase));
    if (typing === !!ctx.barsTyping) return;
    ctx.barsTyping = typing;
    ctx.el("bookPracticeBars")?.classList.toggle("is-typing", typing);
    ctx.el("voiceSettingsBtn")?.classList.toggle("is-typing", typing);
    ctx.el("practiceSettingsBtn")?.classList.toggle("is-typing", typing);
    globalThis.document?.querySelectorAll?.(".voice-settings-button").forEach(btn => {
        btn.classList.toggle("is-typing", typing);
    });
}

export function updateDisplay(ctx) {
    syncBarsTyping(ctx);
    const visible = ctx.active && ctx.snapshot?.current && !["idle", "finished"].includes(ctx.phase);
    ctx.renderer.setMediaVisible(ctx.mediaEnabled);
    ctx.viewport.hidden = !visible;
    // Hidden media is skipped by the Reader at once; shown media gets the stage.
    const kind = ctx.snapshot?.current?.kind, media = ["image", "scene"].includes(kind);
    // A figure shows its picture on the media stage before the caption is typed.
    const figure = ctx.phase === "figure";
    ctx.mediaView.update(visible && (figure || media && ctx.mediaEnabled && ctx.renderer.current?.dataset.bookKind === kind) ? ctx.renderer.current : null,
        figure ? "image" : kind,
        ctx.suspended || ctx.manualPaused);
    if (ctx.pageHost) ctx.pageHost.hidden = true;
    ctx.renderer.setCaretVisible(visible && !ctx.input.readOnly && ["ready", "typing"].includes(ctx.phase));
    ctx.renderer.feedbackState(!!visible, !ctx.input.readOnly && ["ready", "typing"].includes(ctx.phase) && !ctx.suspended && !ctx.manualPaused && !ctx.controlBusy);
    // Only a unit waiting for Enter hands the board over to the Enter hint.
    // That wait and a pending skip only stand the Helper aside: its words
    // keep their strokes, so an Undo back into one goes on from them.
    const guided = !!visible && ctx.overlays.runSource.mode !== "qwerty" && !ctx.overlays.simpleSteno() && !["image", "scene"].includes(ctx.snapshot?.current?.kind);
    const aside = unitStatus(ctx).next === "enter" || !!ctx.run?.comparison.skip_pending.length;
    ctx.helper.state(guided && !aside, !ctx.input.readOnly && ["ready", "typing"].includes(ctx.phase) && !ctx.suspended && !ctx.manualPaused && !ctx.controlBusy,
        { park: guided && aside });
    ctx.overlays.state(ctx.active && !["idle", "finished"].includes(ctx.phase), !ctx.input.readOnly && ["ready", "typing"].includes(ctx.phase), ctx.run?.typed.join("") || "");
    renderConfirmation(ctx);
}

export function renderControl(ctx) {
    updateDisplay(ctx);
    const resultBusy = ctx.suspended || !!ctx.rollover || !!ctx.finishJob && !ctx.finishJob.ack;
    ctx.continueButton.disabled = resultBusy;
    if (ctx.restartButton) { ctx.restartButton.hidden = !ctx.runStart; ctx.restartButton.disabled = resultBusy; }
}

export function updatePause(ctx) {
    ctx.recording?.clock(ctx.run, performance.now(), Date.now());
    // Only the writer's own pause breaks the rhythm. The app's barriers between
    // targets (preparing, advancing, a figure, a countdown, a busy control)
    // pause the run clock, so their time is already left out of the gap: a
    // short line no longer cuts the stroke chain into scoreless pieces.
    const away = !ctx.active || ctx.suspended || ctx.manualPaused;
    if (away !== ctx.cadenceAway) ctx.recording?.interruptCadence();
    ctx.cadenceAway = away;
    if (ctx.suspended || ctx.manualPaused || ctx.controlBusy || ["error", "preparing", "countdown", "figure", "advancing"].includes(ctx.phase) || ["image", "scene"].includes(ctx.snapshot?.current?.kind)) ctx.run?.pause(performance.now());
    else ctx.run?.unpause(performance.now());
}

export function setPhase(ctx, value) {
    if (ctx.phase !== value) trace(ctx, "typing_phase", { previous_phase: ctx.phase, phase: value });
    ctx.phase = value;
    updatePause(ctx);
    ctx.input.readOnly = ctx.suspended || ctx.manualPaused || ctx.controlBusy || !["ready", "typing"].includes(value);
    renderControl(ctx);
    // After readOnly, which canAcceptInput() reads.
    reconcileConfirm(ctx);
}

export function cancelCountdown(ctx) {
    clearInterval(ctx.countdownTimer);
    ctx.countdownTimer = null;
    ctx.countdownResolve?.();
    ctx.countdownResolve = null;
    ctx.countdown.hidden = true;
}

export function cancel(ctx, stopClock = true) {
    cancelPunctuation(ctx);
    ctx.token++; cancelCountdown(ctx);
    clearInterval(ctx.mediaTimer);
    ctx.mediaTimer = null; ctx.mediaClock = null;
    ctx.mediaView.timing(null);
    ctx.figureResolve?.();
    ctx.waitingForAudio = false;
    ctx.waitingForEngine = false;
    ctx.playOnInput = false;
    if (stopClock) { clearInterval(ctx.clock); ctx.clock = null; }
}

export function metrics(ctx) {
    if (!ctx.run) {
        if (ctx.getEl("Wpm")) ctx.getEl("Wpm").textContent = "0";
        if (ctx.getEl("Accuracy")) ctx.getEl("Accuracy").textContent = "100%";
        if (ctx.getEl("Count")) ctx.getEl("Count").textContent = formatTime(ctx.duration);
        return;
    }
    ctx.recording?.clock(ctx.run, performance.now(), Date.now());
    // TTS needs the Reader right when this unit ends, so the Reader checks faster near the end.
    const typedChars = ctx.run.correctChars, typedMs = ctx.run.elapsed(performance.now());
    // Too little typing says nothing about speed: the first stroke alone would look instant.
    const near = speechOn(ctx) && ctx.run.finished === null && (!!ctx.ahead && !ctx.ahead.released || !ctx.run.accepted && typedChars > 0 && typedMs >= NEAR_END_MS &&
        (ctx.run.target.length - ctx.run.prefix) * typedMs / typedChars < NEAR_END_MS);
    if (near !== ctx.nearEnd) { ctx.nearEnd = near; syncPractice(ctx); }
    const summary = ctx.run.summary(performance.now());
    const wpmEl = ctx.getEl("Wpm");
    const accEl = ctx.getEl("Accuracy");
    const countEl = ctx.getEl("Count");
    if (wpmEl) wpmEl.textContent = formatWpm(summary.wpm);
    if (accEl) accEl.textContent = formatAccuracy(summary.accuracy);
    if (countEl) countEl.textContent = ctx.run.mode === "time" ? formatTime(Math.max(0, ctx.run.limit - summary.elapsed_ms)) : `${formatTime(summary.elapsed_ms)} ↑`;
}

// The History record keeps its own key names.
export function captureSettings(ctx) {
    return { chunk: ctx.chunks.current?.preset || ctx.chunkPreset, time_cut_mode: ctx.timeCutMode,
        kokoro_enabled: ctx.audioEnabled, media_enabled: ctx.mediaEnabled, punctuation_mode: ctx.run?.punctuationMode || "strict",
        auto_enter: ctx.autoEnter, allow_delete_correct_words: ctx.run?.allowDeleteCorrectWords ?? ctx.editing.deleteCorrectWords, allow_skip_words: ctx.run?.allowSkipWords ?? ctx.editing.skipWords };
}

export function setupCapture(ctx) {
    return ctx.recording?.setup({ ...captureSettings(ctx), mode: ctx.run?.mode, limit: ctx.run?.limit }, getTheory());
}

export function selectTarget(ctx, media, restart = null) {
    if (ctx.chunkToken !== ctx.pageHost.firstChild) {
        ctx.chunkSource = { ...ctx.pageHost.bookPage, units: readBookChunkUnits(ctx.pageHost) };
        ctx.chunkToken = ctx.pageHost.firstChild;
    }
    const group = restart ? ctx.chunks.rewind(ctx.chunkSource, ctx.snapshot.current.sentence_index, restart) :
        ctx.chunks.select(ctx.chunkSource, ctx.snapshot.current.sentence_index, ctx.chunkPreset);
    const { page_index: unitPage, sentence_index: unitIndex } = ctx.snapshot.current;
    // Selecting the same unit again must not read it as its own predecessor.
    if (ctx.lastUnit?.page !== unitPage || ctx.lastUnit.index !== unitIndex) {
        ctx.paragraphWrap = !!ctx.lastUnit && isBookParagraphWrap(ctx.pageHost, unitIndex, ctx.lastUnit.kind);
        ctx.lastUnit = { page: unitPage, index: unitIndex, kind: ctx.chunkSource.units[unitIndex]?.kind };
    }
    const text = ctx.renderer.load(ctx.pageHost, ctx.snapshot.current.sentence_index, ctx.typingOffset,
        { run_id: ctx.runId, session_id: ctx.snapshot.sync?.session_id, book_id: ctx.snapshot.current.book_id,
            page_index: ctx.snapshot.current.page_index, page_revision: ctx.snapshot.current.page_revision,
            unit_index: ctx.snapshot.current.sentence_index, selection_revision: ctx.snapshot.current.selection_revision });
    ctx.renderer.feedback.punctuationMode = ctx.run.punctuationMode;
    ctx.renderer.feedback.allowSkipWords = ctx.editing.skipWords;
    ctx.renderer.setChunk(group);
    ctx.run.setEditing(ctx.editing);
    ctx.run.select(media ? "" : text, { annotationOnly: !media && (ctx.renderer.annotationOnly || !text.trim()) });
    ctx.run.setInputKind(ctx.overlays.inputPath());
    ctx.renderer.feedback.inputKind = ctx.run.inputKind;
    // Transition snapshots have no current unit. Keep the position owned by
    // this typing target until its replacement has actually been loaded.
    ctx.selectedPosition = { page_index: ctx.snapshot.current.page_index, sentence_index: ctx.snapshot.current.sentence_index };
    // Before the first real input a run can still pass over media and blank units.
    if (!ctx.runStart || ctx.run.started === null) {
        ctx.runStart = { book_id: ctx.snapshot.current.book_id, ...ctx.selectedPosition,
            page_revision: ctx.snapshot.current.page_revision, grapheme_offset: ctx.typingOffset };
        ctx.runStartCursor = ctx.chunks.capture();
    }
    ctx.renderer.setRunStart(ctx.runStart.page_index === ctx.selectedPosition.page_index ? ctx.runStart : null);
    ctx.overlays.selection();
    checkpointSteno(ctx);
    const chapter = ctx.pageHost.bookPage?.chapters?.find(scope => scope.start <= ctx.snapshot.current.sentence_index && ctx.snapshot.current.sentence_index < scope.end);
    setupCapture(ctx);
    ctx.recording?.select({ id: ctx.renderer.feedback.id, text: ctx.renderer.fullSpans.map(span => span.textContent).join(""),
        offset: ctx.typingOffset, kind: ctx.snapshot.current.kind, location: ctx.renderer.feedback.location,
        identity: { title: ctx.snapshot.current.title || "", filename: ctx.pageHost.bookPage?.filename || "",
            chapter_id: chapter?.id?.startsWith("page:") ? "unmapped" : chapter?.id || "unmapped",
            chapter: { title: chapter?.title || "", ...(Number.isInteger(chapter?.index) ? { index: chapter.index } : {}) } },
        settings: captureSettings(ctx), theory: getTheory() }, () => captureBookReplayFragment(ctx.renderer, getBookDisplaySettings()),
        ctx.run, performance.now(), Date.now());
}

export function startRun(ctx) {
    ctx.run.start(performance.now());
    if (!ctx.clock) ctx.clock = setInterval(() => {
        if (ctx.run.expired(performance.now())) timeExpired(ctx);
        else metrics(ctx);
    }, 100);
}

export function showStatus(ctx) {
    const scores = ctx.getEl("LiveScores");
    if (scores) scores.hidden = !getZone("app.view").live_scores;
}
