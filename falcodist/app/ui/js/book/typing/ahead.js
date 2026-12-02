import { isBookParagraphWrap } from "../book-text.js";
import { markWordBoundary } from "../../steno-app/steno-dict.js";
import { canAcceptInput, identity, nextTextUnit, speechOn, trace } from "./state.js";
import { cancel, metrics, selectTarget, setPhase, startRun } from "./display.js";
import { fail, syncPractice } from "./session.js";

// What the Reader looks like from the unit opened ahead of it.
export function aheadSnapshot(ctx, next) {
    return { ...next, transitioning: false, readerMoving: !!next.transitioning, media: null,
        current: { ...(next.current || ctx.snapshot.current), sentence_index: ctx.ahead.index, kind: ctx.ahead.kind } };
}

export function nextAhead(ctx) {
    if (ctx.followMode || ctx.ahead || !ctx.active || !ctx.run?.accepted || ctx.run.started === null || ctx.run.finished !== null || ctx.phase !== "waiting" || ctx.rollover ||
        // The unit's own speech still has to be released by its first input's play.
        ctx.manualPaused || ctx.suspended || ctx.controlBusy || ctx.playOnInput || ctx.speechHolder) return null;
    return nextTextUnit(ctx);
}

// Kokoro on, Auto Enter on: the next unit opens now, and the Reader moves to it and
// releases its speech on the last action before it. On steno that is the punctuation
// just typed. On QWERTY it is Space. Before a new paragraph it is Enter on both.
export function holdsRelease(ctx) {
    const next = ctx.autoEnter && speechOn(ctx) ? nextAhead(ctx) : null;
    return !!next && (ctx.run.inputKind === "qwerty" || isBookParagraphWrap(ctx.pageHost, next.index, ctx.lastUnit?.kind));
}

// Any typing in the unit also releases it, since a skipped Enter must not silence the book.
export function releaseAhead(ctx) {
    if (!ctx.ahead || ctx.ahead.released || !canAcceptInput(ctx)) return;
    ctx.ahead.released = true;
    trace(ctx, "speech_released");
    syncPractice(ctx);
    ctx.wakePoll();
}

export function moveAhead(ctx) {
    const held = ctx.holdingRelease, next = nextAhead(ctx);
    ctx.holdingRelease = false;
    if (!next) return;
    const { index, unit } = next, owner = ctx.token;
    try {
        cancel(ctx, false);
        if (ctx.speechOwner?.token === owner) ctx.speechOwner.token = ctx.token;
        ctx.ahead = { index, kind: unit.kind || "text", from: ctx.selectedRevision, released: !held, chunk: ctx.chunks.current };
        ctx.snapshot = aheadSnapshot(ctx, ctx.snapshot);
        ctx.selected = identity(ctx.snapshot);
        ctx.advanceGate = "";
        ctx.typingOffset = 0;
        ctx.stenoInput.clear(); markWordBoundary({ preservePendingCase: true });
        ctx.input.value = "";
        selectTarget(ctx, false);
        metrics(ctx);
        trace(ctx, "unit_ahead", { sentence: index + 1 });
        startRun(ctx);
        setPhase(ctx, "typing");
        ctx.setStatus();
        ctx.input.focus({ preventScroll: true });
        ctx.renderer.position();
    } catch (error) { fail(ctx, error, owner + 1); }
}

export function followAhead(ctx, next) {
    if (!ctx.ahead) return next;
    if (next.transitioning || next.current?.selection_revision === ctx.ahead.from) return aheadSnapshot(ctx, next);
    if (!next.current) return next;
    const caughtUp = next.playback?.continuation_from === ctx.ahead.from && next.current.sentence_index === ctx.ahead.index &&
        next.current.book_id === ctx.runBook && next.current.page_index === ctx.snapshot.current.page_index &&
        next.current.page_revision === ctx.snapshot.current.page_revision;
    ctx.ahead = null;
    if (!caughtUp) { ctx.aheadDropped = true; return next; }
    ctx.selected = identity(next);
    ctx.selectedRevision = next.current.selection_revision;
    ctx.renderer.feedback.location = { ...ctx.renderer.feedback.location, selection_revision: ctx.selectedRevision };
    ctx.reportedKey = ""; ctx.statusDirty = true; ctx.advanceGate = "";
    return next;
}
