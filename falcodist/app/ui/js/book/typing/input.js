import { isBookEnterTranslation } from "../book-typing-run.js";
import { holdLastTranslation, markWordBoundary } from "../../steno-app/steno-dict.js";
import { getBookDisplaySettings } from "../../settings/book-profile.js";
import { captureStenoReplayFeedback } from "../result/book-replay-steno.js";
import {
    ENTER_ECHO_MS, autoAccepts, canAcceptInput, cancelPunctuation, checkpointSteno,
    confirmBlock, confirmState, continuesParagraph, inputOwned, nextTextUnit,
    reconcileConfirm, trace,
} from "./state.js";
import { metrics, renderConfirmation, setPhase, showStatus, stampCaret, startRun, updateDisplay } from "./display.js";
import { currentSpeechOwner, moveMedia, trackSpeech } from "./media.js";
import { holdsRelease, moveAhead, releaseAhead } from "./ahead.js";
import { resultAction, timeExpired } from "./finish.js";
import { fail, onSettings, syncPractice } from "./session.js";

export function acceptComplete(ctx, explicit = false) {
    const state = confirmState(ctx);
    if (state === "none" || !explicit && state !== "auto" || confirmBlock(ctx)) return false;
    if (ctx.run.expired(performance.now())) { timeExpired(ctx); return false; }
    ctx.autoEnterDriver.cancel();
    if (state === "enter" && !continuesParagraph(ctx)) ctx.enterLearned = true;
    const model = ctx.renderer.feedback;
    ctx.debugAccepted = { run_id: ctx.runId, location: model.location, target: model.target.slice(model.offset).join(""), typed: model.typed.join("") };
    ctx.run.acceptSentence(); trace(ctx, "typing_completed"); setPhase(ctx, "waiting"); ctx.setStatus();
    ctx.holdingRelease = holdsRelease(ctx);
    syncPractice(ctx);
    moveAhead(ctx);
    ctx.wakePoll();
    return true;
}

// A translation Book won't take: the translator goes back to the last accepted
// input, and the stroke is left ungraded.
export function dropStroke(ctx, detail) {
    if (ctx.acceptedSteno?.restore()) ctx.stenoInput.restore(ctx.acceptedSteno.input);
    else { ctx.stenoInput.clear(); markWordBoundary({ preservePendingCase: true }); }
    // The text is back where it was, so the word keeps the strokes it took.
    ctx.helper.park();
    ctx.renderer.feedback.neutralizeStroke(detail.strokeId);
    ctx.renderer.feedback.feedback = null; ctx.renderer.feedback.gradeScope = null;
    ctx.overlays.neutralizeTranslation(detail);
    ctx.recording?.feedback(captureStenoReplayFeedback(ctx.renderer.feedback), ctx.run, performance.now());
}

// Auto Enter off: finished text stays open for fixes until a new word starts.
export function startsWord(ctx, detail) {
    if (autoAccepts(ctx) || !ctx.run?.complete || ctx.run.accepted || detail.command || detail.silent || detail.replaced ||
        detail.undo_from || detail.absorbed?.length) return false;
    const word = String(detail.word || "");
    return /^\s+\S/u.test(word) || !!word && !detail.format_has_prefix && !/^[\s.,!?;:)\]}]/u.test(word);
}

// Inside a paragraph that word's stroke accepts the sentence and becomes the next
// one's first word. Returns the stroke's translation there, or null if it is used up.
export function carryWord(ctx, detail) {
    const next = nextTextUnit(ctx), held = holdLastTranslation();
    if (!held) return detail;
    if (!acceptComplete(ctx, true)) { held.cancel(); return detail; }
    const opened = ctx.followMode ? ctx.local?.index === next.index && ctx.phase === "typing" : ctx.ahead?.index === next.index;
    if (!opened) {
        // Accepted, but the Reader has to move first: the word is lost, as with Auto Enter.
        dropStroke(ctx, detail); markWordBoundary({ preservePendingCase: true });
        return null;
    }
    const token = held.replay();
    ctx.overlays.carry(detail.strokeId);
    return { ...detail, word: token.text, outline: token.outline, matched: token.matched, absorbed: token.absorbed,
        formatted: true, format_has_prefix: token.format_has_prefix, format_state: token.format_state };
}

export function enterOnMedia(ctx) {
    if (ctx.phase === "figure" && !ctx.manualPaused) { ctx.figureResolve?.(true); return true; }
    if (ctx.phase === "media" && !ctx.mediaNext.hidden) { ctx.mediaNext.click(); return true; }
    return false;
}

// QWERTY only reaches the input through focus, and a click outside the page or
// a move can leave it on nothing. Steno strokes refocus by themselves.
export function reclaimInput(ctx) {
    const focused = document.activeElement;
    if (canAcceptInput(ctx) && (!focused || focused === document.body || ctx.getEl("Stage")?.contains(focused))) ctx.input.focus({ preventScroll: true });
}

export function wireTypingInput(ctx) {
    const { listen, input, viewport, result, mediaNext, continueButton, restartButton, enterButton } = ctx;
    const onReconcile = () => reconcileConfirm(ctx);

    listen(document, "book-render-error", event => {
        if (ctx.active && ctx.renderer === event.detail.renderer) fail(ctx, event.detail.error, ctx.token);
    });
    listen(continueButton, "click", () => resultAction(ctx, "continue"));
    listen(restartButton, "click", () => resultAction(ctx, "restart"));

    listen(input, "beforeinput", event => {
        if (!ctx.active) return;
        if (ctx.overlays.usesRawInput()) event.preventDefault();
        else if (!event.isComposing && ["insertLineBreak", "insertParagraph"].includes(event.inputType)) {
            event.preventDefault(); acceptComplete(ctx, true);
        }
    });
    listen(input, "input", event => {
        // Plover also emits native characters/backspaces. Raw strokes already
        // own translation and Undo, as in Normal practice. Reject native edits
        // even if beforeinput was noncancelable or the lesson just completed.
        if (ctx.active && !event.bookSteno && ctx.overlays.usesRawInput()) {
            input.value = ctx.run?.typed.join("") || "";
            ctx.overlays.rejectNative();
            return;
        }
        if (event.isComposing || ctx.suspended || ctx.manualPaused || ctx.controlBusy || !["ready", "typing"].includes(ctx.phase)) return;
        ctx.overlays.prepareInput(event, ctx.run?.typed.join("") || "", input.value);
        if (!canAcceptInput(ctx) || !ctx.overlays.acceptsInput(event)) { input.value = ctx.run.typed.join(""); return; }
        // Space is the QWERTY release action and types nothing.
        if (ctx.ahead && !ctx.ahead.released && !ctx.paragraphWrap && ctx.run.inputKind === "qwerty" && !event.bookSteno && !ctx.run.typed.length && input.value === " ") {
            input.value = "";
            releaseAhead(ctx);
            return;
        }
        const wasStarted = ctx.run.started !== null;
        const wasComplete = ctx.run.complete;
        const before = ctx.run.typed.join("");
        ctx.run.setInputKind(ctx.overlays.inputKindFor(event));
        // Space on finished text never types: it confirms inside a paragraph, and can't strand Enter at its end.
        if (!autoAccepts(ctx) && ctx.run.complete && !ctx.run.accepted && input.value === `${before} `) { input.value = before; if (continuesParagraph(ctx)) acceptComplete(ctx, true); return; }
        if (ctx.run.inputKind === "qwerty" && ctx.run.compare(input.value).blocked) { input.value = before; return; }
        const undone = event.bookSteno?.undo && ctx.acceptedSteno?.input.history.get(event.bookSteno.seq);
        const verifiedUndo = !!undone && undone.after === before && undone.before === input.value;
        if (!ctx.run.canEdit(input.value, verifiedUndo)) {
            input.value = before;
            if (event.bookSteno) dropStroke(ctx, event.bookSteno);
            return;
        }
        // Rejected input must not revoke a valid edit's pending completion.
        // Only an accepted input can replace that owner.
        cancelPunctuation(ctx);
        const previousSkips = JSON.stringify(ctx.run.comparison.skipped);
        const wasPendingSkip = ctx.run.comparison.skip_pending.length > 0;
        const complete = ctx.run.input(input.value, performance.now(), event.bookSteno);
        if (event.bookSteno) checkpointSteno(ctx);
        const rebasedSkip = previousSkips !== JSON.stringify(ctx.run.comparison.skipped);
        const pendingSkip = !!event.bookSteno && ctx.run.comparison.skip_pending.length > 0;
        // A skip stands the Helper aside, but the words keep their strokes: an
        // Undo that takes the skip back returns to the word's own journal. A word
        // whose text no longer replays from it falls back to an unseen prefix.
        if (rebasedSkip || pendingSkip && !wasPendingSkip) ctx.helper.park();
        ctx.overlays.accept(before, ctx.run.typed.join(""), event);
        if ((rebasedSkip || pendingSkip) && event.bookSteno) ctx.overlays.neutralizeTranslation(event.bookSteno);
        const firstInput = !wasStarted && ctx.run.started !== null;
        if (firstInput) { startRun(ctx); setPhase(ctx, "typing"); }
        ctx.renderer.paint(ctx.run.typed);
        stampCaret(ctx, event.bookSteno?.strokeId);
        metrics(ctx);
        if (ctx.run.finished !== null) {
            timeExpired(ctx);
            return;
        }
        releaseAhead(ctx);
        onReconcile();
        // The Enter prompt appears or goes, or a pending skip changes the Helper.
        const enterChanged = !autoAccepts(ctx) && wasComplete !== complete;
        const skipChanged = wasPendingSkip !== (ctx.run.comparison.skip_pending.length > 0);
        if (enterChanged || skipChanged) updateDisplay(ctx);
        else renderConfirmation(ctx);
        if (firstInput && ctx.phase !== "waiting") syncPractice(ctx);
        if (firstInput && ctx.playOnInput) {
            ctx.playOnInput = false;
            const owner = currentSpeechOwner(ctx);
            // The existing command queue fences and retries this one release.
            // Keep accepting input while its acknowledgment travels back.
            trackSpeech(ctx, ctx.command("play", {}, ctx.snapshot, () => !ctx.followMode).catch(error => fail(ctx, error, owner.token)));
        }
    });
    ctx.listeners.push(() => cancelPunctuation(ctx));

    listen(input, "compositionend", () => {
        const event = new Event("input"); event.bookComposition = true; input.dispatchEvent(event);
    });
    for (const [name, method] of [["steno-word", "word"], ["steno-undo", "undo"]]) listen(document, name, event => {
        if (!ctx.active) return;
        if (method === "word" && isBookEnterTranslation(event.detail)) ctx.stenoEnterAt = performance.now();
        // Input is read-only here, so this stroke never reaches the typing path below.
        if (method === "word" && ["figure", "media"].includes(ctx.phase) && isBookEnterTranslation(event.detail) &&
            ctx.overlays.acceptsControl(event.detail) && !ctx.stenoInput.isDuplicate(event.detail) && inputOwned(ctx)) {
            ctx.stenoInput.remember(event.detail);
            markWordBoundary({ preservePendingCase: true });
            enterOnMedia(ctx);
            return;
        }
        const enter = method === "word" && isBookEnterTranslation(event.detail);
        // Between units a pending capital belongs to the next text: the closed input
        // keeps a command's capital and gives back the one a dropped word used.
        if (input.readOnly && ctx.phase !== "finished" && (ctx.run?.accepted || !ctx.run?.typed.length) &&
            ctx.overlays.acceptsControl(event.detail || {}) && !ctx.stenoInput.isDuplicate(event.detail || {}, method === "undo")) {
            if (enter) ctx.stenoInput.remember(event.detail);
            else if ((method === "undo" || event.detail?.word) && ctx.acceptedSteno?.restore()) ctx.stenoInput.restore(ctx.acceptedSteno.input);
            markWordBoundary({ preservePendingCase: true });
            checkpointSteno(ctx);
            return;
        }
        if (!ctx.overlays.acceptsTranslation(event.detail || {})) return;
        if (ctx.stenoInput.isDuplicate(event.detail || {}, method === "undo")) return;
        if (!canAcceptInput(ctx)) {
            if (enter) ctx.stenoInput.remember(event.detail);
            markWordBoundary({ preservePendingCase: !!ctx.run?.accepted }); return;
        }
        if (enter) {
            // Enter is a control, not a normalized space or another typed letter.
            // Observe its accepted format even before completion, so R*R's case
            // reaches Helper/Ruby and the journal without starting/counting text.
            // It belongs only at a paragraph's end: while Book waits for it after
            // the last sentence, or opening the next paragraph's first sentence.
            // Anywhere else, inside a paragraph or a sentence, the Helper grades it
            // a miss, and it confirms nothing. Its effect stays, as any stroke's
            // does; Undo takes it back.
            const atEnd = confirmState(ctx) === "enter" && !continuesParagraph(ctx) || ctx.paragraphWrap && !ctx.run.typed.length;
            const detail = { ...event.detail, word: "", silent: true, command: null, ...(atEnd ? {} : { misplaced: true }) };
            ctx.stenoInput.word(detail, input.value);
            checkpointSteno(ctx);
            ctx.overlays.accept(input.value, input.value, { bookSteno: detail });
            ctx.renderer.paint(ctx.run.typed);
            stampCaret(ctx, detail.strokeId);
            // Finished, unconfirmed text has no word Helper to grade it; the tape and
            // the recording take the same miss the Helper would give.
            if (detail.misplaced && !ctx.helperPresentation?.active) {
                const tape = { stroke_id: detail.strokeId, seq: detail.seq, actual: detail.outline, expected: detail.outline, isMiss: true, miss_kind: "place", isPartial: false };
                document.dispatchEvent(new CustomEvent("book-helper-feedback", { detail: { ...ctx.renderer.feedback.context(), clear: true, fill: true, tape } }));
                if (!ctx.terminal && ctx.run.finished === null) ctx.recording?.feedback(captureStenoReplayFeedback(ctx.renderer.feedback, tape), ctx.run, performance.now());
            }
            if (atEnd) acceptComplete(ctx, true);
            releaseAhead(ctx);
            return;
        }
        let detail = event.detail || {};
        if (method === "word" && startsWord(ctx, detail)) {
            // Where only Enter continues, the word waits for it.
            if (!continuesParagraph(ctx)) { dropStroke(ctx, detail); ctx.enterAsked = true; renderConfirmation(ctx); return; }
            detail = carryWord(ctx, detail);
            if (!detail) return;
        }
        input.value = ctx.stenoInput[method](detail, input.value);
        input.focus({ preventScroll: true });
        const edit = new Event("input"); edit.bookSteno = { ...detail, undo: method === "undo" };
        input.dispatchEvent(edit);
    });
    listen(input, "keydown", event => {
        if (event.key === "Enter") {
            event.preventDefault();
            const plain = !event.repeat && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey;
            // Enter confirms only at a paragraph end. Between a paragraph's sentences
            // Space or the next word moves on, on steno too. A steno Enter's native echo was
            // already handled by its stroke, which confirms only where Enter belongs.
            const spaceOwns = continuesParagraph(ctx) || ctx.run?.inputKind === "qwerty" && ctx.ahead && !ctx.ahead.released && !ctx.paragraphWrap;
            const echo = performance.now() - ctx.stenoEnterAt < ENTER_ECHO_MS;
            if (plain && !spaceOwns && !echo && !enterOnMedia(ctx)) { acceptComplete(ctx, true); releaseAhead(ctx); }
        }
        // On keydown, since a raw steno stream discards the key's own edit.
        if (event.key === " " && !event.repeat && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey &&
            ctx.run?.complete && !ctx.run.accepted && continuesParagraph(ctx)) { event.preventDefault(); acceptComplete(ctx, true); }
        if (event.key === "Backspace" && ctx.overlays.usesRawInput()) event.preventDefault();
    });
    listen(enterButton, "click", () => { if (!acceptComplete(ctx, true) && canAcceptInput(ctx)) input.focus({ preventScroll: true }); });
    // Input may become usable again without a Book event: the window or the
    // input regains focus, or a dialog closes and hands focus back.
    listen(document, "settings-drawer-change", onReconcile);
    listen(window, "focus", onReconcile);
    listen(document, "focusin", onReconcile);
    listen(document, "visibilitychange", onReconcile);
    listen(viewport, "click", () => input.focus({ preventScroll: true }));
    listen(window, "focus", () => reclaimInput(ctx));
    // Focus moved during keydown takes this key's text, so the key isn't lost.
    listen(document, "keydown", event => {
        if (event.target === input || event.defaultPrevented || ctx.overlays.runSource.mode !== "qwerty") return;
        if (event.ctrlKey || event.metaKey || event.altKey && !event.getModifierState?.("AltGraph")) return;
        if ([...event.key].length !== 1 && event.key !== "Backspace") return;
        reclaimInput(ctx);
        if (document.activeElement === input) ctx.overlays.qwerty.receive(event);
    });
    for (const name of ["wheel", "touchmove"]) listen(ctx.getEl("Stage"), name, event => {
        if (ctx.active && !result.contains(event.target) && !ctx.helperView.host?.contains(event.target)) event.preventDefault();
    }, { passive: false });
    listen(mediaNext, "click", async () => {
        if (!ctx.active || ctx.suspended || ctx.manualPaused || ctx.phase !== "media" || mediaNext.disabled) return;
        mediaNext.disabled = true;
        const owner = ctx.token;
        try {
            if (!ctx.active || owner !== ctx.token) return;
            await moveMedia(ctx);
        } catch (error) { fail(ctx, error, owner); }
    });
    listen(document, "book-settings-change", event => onSettings(ctx, event));
    listen(document, "book-display-change", () => ctx.helper.configure(getBookDisplaySettings()));
    listen(document, "book-input-policy-change", () => {
        if (ctx.run && ctx.run.started === null) {
            ctx.run.setInputKind(ctx.overlays.inputPath()); ctx.renderer.feedback.inputKind = ctx.run.inputKind;
            ctx.renderer.paint(ctx.run.typed); updateDisplay(ctx);
        }
    });
    listen(document, "settings-change", event => { if (event.detail.zone === "app.view") showStatus(ctx); });
}
