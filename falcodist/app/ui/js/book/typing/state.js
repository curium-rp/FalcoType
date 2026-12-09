import { bookDuration } from "../book-typing-run.js";
import { bookConfirmState } from "../book-confirm.js";
import { getBookPracticeSettings } from "../../settings/book-practice-preferences.js";
import { traceBook } from "../book-trace.js";
import { isWindowActive } from "../../steno-app/steno-engine.js";
import { checkpointStrokeBuffer } from "../../steno-app/steno-dict.js";
import { isBookSameParagraph } from "../book-text.js";
import { editingPolicy } from "../../shared/word-editing.js";

// stopped_early: stopped before its time or chunk target past the History cut-off; saved, marked stopped.
export const SAVED_REASONS = ["time_limit", "chunk_end", "manual_stop", "book_end", "stopped_early"];
export const NEAR_END_MS = 1500;
export const SPEECH_TRIES = 3;
export const MOVE_TRIES = 5;
export const MEDIA_ADVANCE_WAIT_MS = 6000;
export const MEDIA_TRANSITION_WAIT_MS = 20000;
export const MEDIA_RETRY_MS = 1500;
export const MEDIA_AUTO_TRIES = 3;
export const PAGE_WAIT_MS = 6000;
export const PAGE_LOAD_WAIT_MS = 20000;
export const PAGE_TRIES = 3;
export const ENTER_ECHO_MS = 300;

export const identity = snapshot => JSON.stringify([snapshot.sync?.session_id, snapshot.current?.book_id,
    snapshot.current?.page_index, snapshot.current?.page_revision, snapshot.current?.sentence_index,
    snapshot.current?.selection_revision]);

export const formatTime = ms => ms === null ? "0:00 ↑" : `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

// The Reader can move on (a media wait ending) while a status or command for the
// old sentence is in flight. That 409 is a race, not a failure: drop it and let
// the next snapshot hand the run over to the new selection.
export const staleSelection = error => error?.name === "StaleSelection";

/** Create per-instance state for one Book typing controller. */
export function createTypingState({ command, reportPractice, setStatus, waitForConnection, wakePoll, input, viewport, el, getEl, listen, listeners }) {
    const settings = getBookPracticeSettings();
    return {
        command, reportPractice, setStatus, waitForConnection, wakePoll,
        input, viewport, el, getEl, listen, listeners,
        countdown: getEl("Countdown"),
        readyPrompt: getEl("Ready"),
        result: getEl("Result"),
        mediaNext: getEl("MediaNext"),
        continueButton: getEl("Continue"),
        restartButton: getEl("Restart"),
        enterButton: getEl("Enter"),
        renderer: null,
        caretMaps: null,
        mediaView: null,
        stenoInput: null,
        chunks: null,
        helperView: null,
        helper: null,
        overlays: null,
        resultView: null,
        autoEnterDriver: null,
        disposed: false,
        active: false,
        barsTyping: false,
        token: 0,
        selected: "",
        snapshot: null,
        pageHost: null,
        selectedRevision: null,
        selectedPosition: null,
        // The next text unit opens here at once and the Reader follows, after its speech ends
        // with TTS on. selectedRevision stays on the unit the Reader was told is complete until
        // it moves, and only one unit opens ahead, so speech is never more than one unit behind.
        ahead: null,
        aheadDropped: false,
        holdingRelease: false,
        nearEnd: false,
        suspended: false,
        manualPaused: false,
        controlBusy: false,
        recovering: false,
        speechJob: null,
        speechHolder: null,
        speechOwner: null,
        speechTries: null,
        beginAgain: false,
        // Settings changed while a unit is open ahead wait for the Reader to catch up.
        // heldAudio: Kokoro was turned on or off, and the switch below waits for its moment.
        heldLimits: null,
        heldAudio: false,
        // Follow mode (Kokoro off): this controller moves through the page itself, images,
        // scene breaks and figures included, and the Reader only shows where it is. Nothing
        // waits for the Reader but a page FalcoType doesn't hold yet. `local` is the unit being
        // typed; `reader` the Reader's last snapshot; `followTarget` the position the Reader is
        // told to show, a new id each time; `followEpoch` the Reader's count of the user's own
        // moves; `pageWait` a move to another page, which the Reader opens first.
        followMode: !settings.speak,
        local: null,
        reader: null,
        readerCurrent: null,
        followEpoch: null,
        followId: 0,
        followTarget: null,
        pageWait: null,
        localSerial: 0,
        run: null,
        runBook: null,
        phase: "idle",
        advancing: false,
        clock: null,
        reportedKey: "",
        reportedPromise: Promise.resolve(),
        statusDirty: false,
        waitingForAudio: false,
        // Standby until the Reader's Kokoro has loaded.
        waitingForEngine: false,
        // The pause was the Reader's own: the status that reports it back is no order to pause.
        pauseEcho: false,
        playOnInput: false,
        advanceGate: "",
        countdownTimer: null,
        countdownResolve: null,
        mediaClock: null,
        mediaTimer: null,
        // Figure (picture + caption unit): the revision whose picture was shown, and the wait's release.
        figureShown: null,
        figureResolve: null,
        countdownMs: 3000,
        duration: bookDuration(settings.time_seconds),
        runMode: settings.target,
        audioEnabled: settings.speak,
        mediaEnabled: settings.media,
        autoEnter: settings.auto_enter,
        // Delete correct words and Skip words; each target keeps the rules it was selected with.
        editing: editingPolicy(settings),
        acceptedSteno: null,
        chunkSource: null,
        chunkToken: null,
        chunkPreset: settings.chunk,
        timeCutMode: settings.continue_from,
        resetCutMode: settings.esc_goes_to,
        // A Stopped early result stays open even if the Reader selects another sentence.
        holdResult: false,
        // The unit before this one in this run, for the Helper's paragraph-wrap hint.
        lastUnit: null,
        paragraphWrap: false,
        typingOffset: 0,
        rollover: null,
        lastTimedResult: null,
        runId: null,
        runStart: null,
        runStartCursor: null,
        terminal: null,
        lastOutcome: null,
        finishJob: null,
        recording: null,
        currentReview: null,
        summaryCapture: null,
        lastSummary: null,
        discarded: { count: 0, ms: 0 },
        cadenceAway: true,
        // The unit last accepted, as it stood when accepted, for the DEBUG autopilot:
        // auto-Enter can replace the view with the next unit before the driver looks.
        debugAccepted: null,
        // A word stroked where only Enter can continue shows the Enter board at once.
        enterAsked: false,
        // With Auto-enter off, the Enter button and board show until the first
        // Enter of the run; after that they return only when a word asks for Enter.
        enterLearned: false,
        helperPresentation: null,
        helperWord: null,
        stenoEnterAt: -Infinity,
    };
}

// The current unit's type for the DEBUG autopilot: scene, image (including a
// picture-only heading), figure (picture, then a typable caption), heading or text.
export function unitType(ctx) {
    const kind = ctx.snapshot?.current?.kind;
    if (!kind || ["image", "scene"].includes(kind)) return kind || null;
    if (ctx.snapshot.media?.figure && ctx.snapshot.media.selection_revision === ctx.snapshot.current.selection_revision) return "figure";
    return kind;
}

// Kokoro speaks in this run. audioEnabled is the setting; a run still following (its
// switch to Kokoro held until the Reader shows the unit) has no speech yet.
export function speechOn(ctx) {
    return ctx.audioEnabled && !ctx.followMode;
}

export function checkpointSteno(ctx) {
    ctx.acceptedSteno = { restore: checkpointStrokeBuffer(), input: ctx.stenoInput.checkpoint() };
}

// Only the part that reaches the target ends a chunk. Any other runs into the next page.
export function pastChunk(ctx, index) {
    return ctx.run.mode === "chunk" && !!ctx.chunks.current?.last && index >= ctx.chunks.current.end;
}

// A chunk's last sentence ends the chunk at its own end: nothing follows it to
// confirm, so it accepts by itself, as with Auto Enter.
export function endsChunk(ctx) {
    return !!ctx.run && !!ctx.snapshot?.current && pastChunk(ctx, ctx.snapshot.current.sentence_index + 1);
}

export function autoAccepts(ctx) {
    return ctx.autoEnter || endsChunk(ctx);
}

export function confirmState(ctx) {
    return bookConfirmState({ complete: ctx.run?.complete, accepted: ctx.run?.accepted, phase: ctx.phase, autoEnter: autoAccepts(ctx),
        ambiguous: ctx.run?.comparison.ambiguous });
}

export function inputOwned(ctx) {
    if (!isWindowActive()) return false;
    const focused = document.activeElement;
    if (focused !== ctx.input && focused?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return false;
    // Hardware events are document-wide. A dialog owns input even when it
    // focuses a button or leaves the lesson's textarea focused underneath.
    return ![...document.querySelectorAll('[role="dialog"], [id$="Modal"], .voice-settings-drawer.open, .study-mode-drawer:not(.hidden)')]
        .some(dialog => !dialog.hidden && !dialog.inert && !dialog.classList.contains("hidden") &&
            dialog.getAttribute("aria-hidden") !== "true" && dialog.getClientRects().length > 0);
}

export function canAcceptInput(ctx) {
    return ctx.active && !ctx.input.readOnly && inputOwned(ctx);
}

// Why an accept cannot happen right now, or null when it can.
export function confirmBlock(ctx) {
    if (!ctx.active) return "inactive";
    if (ctx.suspended) return "suspended";
    if (ctx.manualPaused) return "paused";
    if (ctx.controlBusy) return "busy";
    if (!canAcceptInput(ctx)) return "input_blocked";
    return null;
}

export function reconcileConfirm(ctx) {
    ctx.autoEnterDriver.reconcile();
}

export function cancelPunctuation(ctx) {
    ctx.autoEnterDriver.cancel();
}

// The next text unit, if typing can reach it without the Reader's handoff: media,
// figures, a chunk's end and a page's end still need that.
export function nextTextUnit(ctx) {
    const index = ctx.snapshot.current.sentence_index + 1, unit = ctx.chunkSource?.units[index];
    const element = ctx.pageHost?.querySelector(`[data-falco-unit="${index}"]`);
    if (!unit?.text.trim() || element?.querySelector("img") || element?.dataset.bookPicture || pastChunk(ctx, index)) return null;
    return { index, unit };
}

// Auto Enter off: a sentence with more of its paragraph after it needs no Enter. The
// next word's stroke, or Space on QWERTY, moves on. Enter ends a paragraph.
export function continuesParagraph(ctx) {
    if (!ctx.run || ctx.autoEnter || !ctx.snapshot?.current) return false;
    const next = nextTextUnit(ctx);
    return !!next && isBookSameParagraph(ctx.pageHost, next.index);
}

// Where this unit stands. `typing` until its text is complete and correct;
// then `finished`, until it is confirmed. A finished unit moves on by
// itself (`auto`, Auto Enter on or a chunk's end), on the next sentence's
// first stroke (`carry`, inside a paragraph), or only on Enter (`enter`, at a
// paragraph end). Undo or a delete reopens it as `typing`.
export function unitStatus(ctx) {
    if (!ctx.run) return { unit: "none", next: null };
    if (ctx.run.accepted) return { unit: "confirmed", next: null };
    if (!ctx.run.complete) return { unit: "typing", next: null };
    return { unit: "finished", next: autoAccepts(ctx) ? "auto" : continuesParagraph(ctx) ? "carry" : "enter" };
}

// The sentence a carry moves on to, which the Helper looks up while this one waits.
export function carryTarget(ctx) {
    if (unitStatus(ctx).next !== "carry") return null;
    const next = nextTextUnit(ctx);
    return next && { index: next.index, text: next.unit.text };
}

// Whether the next text unit, past any image or scene break, opens with a
// capital letter. Unknown (end of page) counts as a new sentence.
export function nextCapital(ctx) {
    const index = ctx.snapshot?.current?.sentence_index;
    const next = Number.isInteger(index) ? ctx.chunkSource?.units.slice(index + 1).find(unit => unit.text.trim()) : null;
    const first = next?.text.match(/[\p{L}\p{N}]/u)?.[0];
    return !first || first !== first.toLowerCase();
}

export function trace(ctx, event, details = {}) {
    return traceBook(event, { phase: ctx.phase, suspended: ctx.suspended, accepted: !!ctx.run?.accepted,
        typed_chars: ctx.run?.typed.length, target_chars: ctx.run?.target.length, follow_mode: ctx.followMode, follow_target: ctx.followTarget?.id, ...details }, ctx.snapshot);
}

// A followed run sends the Reader no command: one queued before a switch to following is dropped.
export function send(ctx, type, extra = {}) {
    return ctx.command(type, extra, ctx.snapshot, () => !ctx.followMode);
}

// What Ctrl+P does right now. Book has no on-screen Pause or Stop.
export function controlState(ctx) {
    return {
        action: ctx.phase === "error" || ctx.finishJob?.error ? "retry" : ctx.manualPaused ? "resume" : "pause",
        available: !ctx.suspended && !ctx.controlBusy && ctx.active && !!ctx.snapshot?.current && ctx.phase !== "idle" && (ctx.phase !== "finished" || !!ctx.finishJob?.error) &&
            (ctx.phase !== "preparing" || ctx.manualPaused || ["playing", "loading"].includes(ctx.snapshot.playback?.state)),
        stoppable: ctx.active && !!ctx.run && !["idle", "finished"].includes(ctx.phase) && !ctx.rollover && !ctx.controlBusy,
    };
}
