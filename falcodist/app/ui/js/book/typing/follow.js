import { markWordBoundary } from "../../steno-app/steno-dict.js";
import { PAGE_LOAD_WAIT_MS, PAGE_TRIES, PAGE_WAIT_MS, identity, pastChunk, trace } from "./state.js";
import { cancel, metrics, selectTarget, setPhase, startRun } from "./display.js";
import { landRollover, showResult, timeExpired } from "./finish.js";
import { applyAudio, begin, fail, publishPractice, syncPractice } from "./session.js";

// ---- Follow mode (Kokoro off) ----
export function heldUnits(ctx) {
    return ctx.pageHost ? ctx.pageHost.querySelectorAll("[data-falco-unit]").length : 0;
}

export function nextRevision(ctx) {
    return (ctx.localSerial = Math.max(ctx.localSerial, ctx.selectedRevision ?? 0) + 1);
}

// Unit `index` of the page held here, as a local position.
export function localAt(ctx, index, from = null) {
    const page = ctx.pageHost.bookPage, element = ctx.pageHost.querySelector(`[data-falco-unit="${index}"]`);
    return { book_id: page.book_id, page_index: page.page_index, page_revision: page.page_revision, index,
        kind: element?.dataset.bookKind || "text", figure: !!element?.dataset.bookFigure, revision: nextRevision(ctx), from };
}

// Images and scene breaks wait the Reader's Behavior delay, counted here, as does a
// figure's picture before its caption.
export function localMedia(ctx, next) {
    const delays = next.playback?.media_delays || { image: 3000, scene: 1000 };
    if (["image", "scene"].includes(ctx.local.kind))
        return { selection_revision: ctx.local.revision, kind: ctx.local.kind, delay_ms: delays[ctx.local.kind], confirmed: true, figure: false };
    return ctx.local.figure ? { selection_revision: ctx.local.revision, kind: "image", delay_ms: delays.image, confirmed: false, figure: true } : null;
}

// The Reader snapshot as the rest of this controller reads it: the current unit is
// the local one, the Reader holds nothing back, and only FalcoType pauses. `from`
// says the run continued there, as continuation_from does for the Reader's own move.
// The unit being typed is on the page held here. A page the Reader loaded under it
// holds typing until consume() sees where the Reader went.
export function holdsLocal(ctx) {
    const page = ctx.pageHost?.bookPage;
    return !!ctx.local && !!page && page.book_id === ctx.local.book_id && page.page_index === ctx.local.page_index && page.page_revision === ctx.local.page_revision;
}

export function followView(ctx, next) {
    return { ...next, transitioning: !!ctx.pageWait && !!next.transitioning || !holdsLocal(ctx), readerMoving: !!next.transitioning,
        media: localMedia(ctx, next),
        current: { ...(next.current || ctx.readerCurrent), book_id: ctx.local.book_id, page_index: ctx.local.page_index, page_revision: ctx.local.page_revision,
            sentence_index: ctx.local.index, kind: ctx.local.kind, selection_revision: ctx.local.revision },
        playback: { ...next.playback, state: "idle", audio_enabled: false, audio_ended: false, user_paused: ctx.manualPaused,
            continuation_from: ctx.local.from, advance_gate: "following",
            book_ended: !!next.playback?.book_ended && next.playback.follow?.id === ctx.followTarget?.id } };
}

// Tell the Reader where to show the run: a new id, sent with the next status.
export function tellReader(ctx, target = { page_index: ctx.local.page_index, sentence_index: ctx.local.index }) {
    ctx.followTarget = { id: ++ctx.followId, page_index: target.page_index, sentence_index: target.sentence_index };
    ctx.statusDirty = true;
}

// The Reader moved by itself (the user's pick, Previous, a jump), or this is the first
// snapshot: the run starts over from the Reader's selection, as any Reader move does.
export function adoptReader(ctx, next, reason) {
    ctx.followEpoch = next.playback.follow.epoch; ctx.pageWait = null;
    ctx.local = localAt(ctx, next.current.sentence_index);
    tellReader(ctx);
    if (reason) trace(ctx, "reader_moved", { reason });
    return { ...followView(ctx, next), navigated: true };
}

// A Reader snapshot in follow mode. A page asked for opens there; otherwise the run
// stays where this controller put it. Any other Reader selection is the user's: a
// new epoch, or (should a Reader path miss raising it) a selection that isn't where
// the Reader last confirmed this run, or a page loaded under the one typed on.
export function followReader(ctx, next) {
    if (next.current) ctx.readerCurrent = next.current;
    const at = next.playback?.follow, current = next.current, held = ctx.pageHost?.bookPage;
    // Nothing adopted yet: no unit to type until the Reader's selection is held here.
    if (!at) return { ...next, current: null };
    const settled = !!current && !next.transitioning && !!held && current.book_id === held.book_id &&
        current.page_index === held.page_index && current.page_revision === held.page_revision;
    if (settled && !ctx.local) return adoptReader(ctx, next, null);
    if (settled && at.epoch !== ctx.followEpoch) return adoptReader(ctx, next, "reader_epoch");
    // Only once the Reader has confirmed the newest position: an older one still landing
    // (a page it was asked for before a move here) is not the Reader going elsewhere.
    if (settled && !ctx.pageWait && at.id === ctx.followTarget?.id && (!holdsLocal(ctx) || !next.playback.book_ended &&
        (current.page_index !== ctx.followTarget.page_index || current.sentence_index !== ctx.followTarget.sentence_index)))
        return adoptReader(ctx, next, "reader_strayed");
    if (!ctx.local) return { ...next, current: null };
    const wait = ctx.pageWait;
    if (wait && !wait.arrived && at.id === wait.id && at.epoch === ctx.followEpoch && !next.transitioning) {
        if (next.playback.book_ended) wait.arrived = wait.ended = true;
        else if (next.current && next.current.page_index === ctx.pageHost?.bookPage?.page_index &&
            next.current.page_revision === ctx.pageHost.bookPage.page_revision) {
            wait.arrived = true;
            // A move from a result opens a fresh run; a page turn continues this one.
            ctx.local = localAt(ctx, next.current.sentence_index, wait.move ? null : ctx.local.revision);
            ctx.followTarget = { ...ctx.followTarget, page_index: ctx.local.page_index, sentence_index: ctx.local.index };
            trace(ctx, "page_followed", { sentence: ctx.local.index + 1 });
        }
        // A page turn's run continues (or ends at the book's end) through consume().
        if (wait.arrived && !wait.move) ctx.pageWait = null;
    }
    return followView(ctx, next);
}

// Opens unit `index` of this page in the same run. Plain text opens for typing at
// once; media, a figure and a blank unit take begin()'s waits.
// A move that fails shows its error with Ctrl+P, never a unit left waiting.
export function openLocal(ctx, index) {
    try {
        ctx.local = localAt(ctx, index);
        tellReader(ctx);
        ctx.snapshot = followView(ctx, ctx.reader);
        cancel(ctx, false);
        ctx.advancing = false; ctx.reportedKey = ""; ctx.advanceGate = "";
        ctx.selected = identity(ctx.snapshot); ctx.selectedRevision = ctx.local.revision;
        ctx.typingOffset = 0;
        ctx.stenoInput.clear(); markWordBoundary({ preservePendingCase: true });
        ctx.input.value = ""; ctx.result.hidden = true; ctx.mediaNext.hidden = true;
        const media = ["image", "scene"].includes(ctx.local.kind);
        selectTarget(ctx, media);
        metrics(ctx);
        trace(ctx, "unit_followed", { sentence: index + 1 });
        if (media || ctx.local.figure || !ctx.run.target.length || ctx.run.started === null || ctx.manualPaused || ctx.suspended) { void begin(ctx, true); return; }
        startRun(ctx);
        setPhase(ctx, "typing");
        ctx.setStatus();
        ctx.input.focus({ preventScroll: true });
        ctx.renderer.position();
        syncPractice(ctx);
    } catch (error) { fail(ctx, error, ctx.token); }
}

// Past the current unit: the next one on this page, a chunk's end, or the next page.
export function stepLocal(ctx) {
    if (ctx.run.expired(performance.now())) { timeExpired(ctx); return; }
    // The page under this unit was replaced: consume() takes the Reader's selection.
    if (!holdsLocal(ctx)) return;
    const index = ctx.local.index + 1;
    if (ctx.run.started !== null && !ctx.terminal && pastChunk(ctx, index)) {
        showResult(ctx, "chunk_end"); return;
    }
    if (index < heldUnits(ctx)) openLocal(ctx, index);
    else requestPage(ctx, { page_index: ctx.local.page_index + 1, sentence_index: 0 });
}

export function followNext(ctx) {
    if (!ctx.followMode || !ctx.active || !ctx.run?.accepted || ctx.run.finished !== null || ctx.phase !== "waiting" || ctx.rollover || ctx.pageWait ||
        ctx.manualPaused || ctx.suspended || ctx.controlBusy) return;
    stepLocal(ctx);
}

// A position on a page not held here: the Reader opens it (or the first unit after it,
// or the book's end), then the page loads here. The run's clock holds meanwhile.
export function askPage(ctx) {
    const wait = ctx.pageWait;
    wait.tries++; wait.since = performance.now();
    tellReader(ctx, wait.target);
    wait.id = ctx.followTarget.id;
    trace(ctx, "page_requested", { attempt: wait.tries });
    publishPractice(ctx, true).catch(error => fail(ctx, error, ctx.token));
    ctx.wakePoll();
    const watch = () => setTimeout(() => {
        if (!ctx.active || ctx.pageWait !== wait || wait.arrived || wait.id !== ctx.followTarget?.id) return;
        // A finished run needs no next page: its result's own move asks for the one it needs.
        if (!wait.move && ctx.run?.finished !== null) return;
        if (ctx.reader?.transitioning && performance.now() - wait.since < PAGE_LOAD_WAIT_MS) { watch(); return; }
        if (wait.tries < PAGE_TRIES) askPage(ctx);
        else fail(ctx, new Error("The Reader did not open the next page."), ctx.token);
    }, PAGE_WAIT_MS);
    watch();
}

export function requestPage(ctx, target, move = null) {
    ctx.pageWait = { id: 0, target, move, tries: 0, arrived: false, ended: false };
    if (!move) { ctx.advancing = true; setPhase(ctx, "advancing"); ctx.setStatus(); }
    askPage(ctx);
}

// Press Ctrl+P after a page never opened: ask again.
export function retryPage(ctx) {
    ctx.pageWait.tries = 0;
    if (ctx.pageWait.move) setPhase(ctx, "preparing");
    else { ctx.advancing = true; setPhase(ctx, "advancing"); }
    ctx.setStatus();
    askPage(ctx);
}

// A result's move needs no Reader command: on this page it opens at once. Elsewhere,
// or during a page turn, the Reader opens that page first. Its positions match the Reader's
// time cut: the run's or chunk's head, the cut word, or the unit after it or the chunk.
export function moveFollow(ctx, pending) {
    if (ctx.pageWait?.move === pending) { retryPage(ctx); return; }
    // The Reader may have left for the next page: the held one comes back as a new revision.
    const turning = !!ctx.pageWait;
    ctx.pageWait = null;
    setPhase(ctx, "preparing"); ctx.setStatus();
    const { mode, head, cursor, chunk, word_complete: complete } = pending.intent;
    const target = mode === "loop" ? head : mode === "word" && !complete ? cursor :
        mode === "word" ? { page_index: cursor.page_index, sentence_index: cursor.sentence_index + 1 } :
            { page_index: chunk.page_index, sentence_index: chunk.end };
    const page = ctx.pageHost?.bookPage;
    if (!turning && page && page.book_id === ctx.terminal?.book_id && page.page_index === target.page_index && target.sentence_index < heldUnits(ctx)) {
        ctx.local = localAt(ctx, target.sentence_index);
        tellReader(ctx);
        ctx.snapshot = followView(ctx, ctx.reader);
        landRollover(ctx, pending, false);
    } else requestPage(ctx, { page_index: target.page_index, sentence_index: target.sentence_index }, pending);
}

export function landFollowMove(ctx) {
    const wait = ctx.pageWait;
    if (!wait?.arrived || wait.move !== ctx.rollover) return false;
    ctx.pageWait = null;
    return landRollover(ctx, ctx.rollover, wait.ended);
}

// The Reader shows the local unit, so speech can start there.
export function readerShows(ctx, next) {
    return !!next?.current && !next.transitioning && !next.playback?.book_ended &&
        next.playback?.follow?.id === ctx.followTarget?.id && next.playback.follow.epoch === ctx.followEpoch &&
        next.current.page_index === ctx.local.page_index && next.current.page_revision === ctx.local.page_revision && next.current.sentence_index === ctx.local.index;
}

// Kokoro turned on or off changes who moves the book. Off follows at once, from the
// unit being typed. On waits until the Reader shows that unit, so its speech starts
// there. A result, a move between runs or a page on its way keep the current way
// until the next run opens. Returns true when it switched.
export function switchMode(ctx) {
    if (!ctx.heldAudio || !ctx.active) return false;
    const follow = !ctx.audioEnabled;
    if (!ctx.run) {
        ctx.heldAudio = false; ctx.followMode = follow;
        ctx.local = null; ctx.followEpoch = null; ctx.followTarget = null; ctx.pageWait = null;
        return false;
    }
    // A Reader between units shows none yet: the switch waits until it lands.
    if (!ctx.snapshot?.current) return false;
    // A handoff in flight finishes first; one that stalls returns to its media wait.
    if (ctx.rollover || ctx.phase === "finished" || ctx.pageWait || ctx.advancing) return false;
    if (follow === ctx.followMode) {
        if (ctx.ahead) return false;
        ctx.heldAudio = false; void applyAudio(ctx);
        return true;
    }
    if (follow) {
        if (!ctx.pageHost?.bookPage || !ctx.reader?.playback?.follow) return false;
        const current = ctx.snapshot.current;
        ctx.local = { book_id: current.book_id, page_index: current.page_index, page_revision: current.page_revision, index: current.sentence_index,
            kind: current.kind, figure: !!ctx.pageHost.querySelector(`[data-falco-unit="${current.sentence_index}"]`)?.dataset.bookFigure,
            revision: ctx.selectedRevision, from: null };
        ctx.followEpoch = ctx.reader.playback.follow.epoch;
        ctx.ahead = null; ctx.aheadDropped = false; ctx.holdingRelease = false; ctx.nearEnd = false;
        ctx.followMode = true;
        tellReader(ctx);
        ctx.snapshot = followView(ctx, ctx.reader);
    } else {
        if (!readerShows(ctx, ctx.reader) || ctx.reader.reader?.engine === "loading") return false;
        const previous = ctx.local.revision;
        ctx.followMode = false; ctx.local = null; ctx.followTarget = null; ctx.followEpoch = null;
        ctx.snapshot = ctx.reader;
        ctx.selected = identity(ctx.reader); ctx.selectedRevision = ctx.reader.current.selection_revision;
        ctx.renderer.feedback.location = { ...ctx.renderer.feedback.location, selection_revision: ctx.selectedRevision };
        if (ctx.mediaClock?.revision === previous) ctx.mediaClock.revision = ctx.selectedRevision;
        if (ctx.figureShown === previous) ctx.figureShown = ctx.selectedRevision;
        ctx.reportedKey = ""; ctx.statusDirty = true; ctx.advanceGate = "";
    }
    ctx.heldAudio = false;
    trace(ctx, "follow_mode");
    void applyAudio(ctx);
    return true;
}

// A new connection or mode: the Kokoro setting picks the way, and the first snapshot the position.
export function resetFollow(ctx) {
    ctx.followMode = !ctx.audioEnabled; ctx.heldAudio = false;
    ctx.local = null; ctx.reader = null; ctx.readerCurrent = null; ctx.followEpoch = null; ctx.followTarget = null; ctx.pageWait = null;
}
