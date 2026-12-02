import {
    MEDIA_ADVANCE_WAIT_MS, MEDIA_AUTO_TRIES, MEDIA_RETRY_MS, MEDIA_TRANSITION_WAIT_MS,
    send, speechOn, trace,
} from "./state.js";
import { cancelCountdown, setPhase } from "./display.js";
import { stepLocal } from "./follow.js";
import { timeExpired } from "./finish.js";
import { fail, publishPractice } from "./session.js";

// Media block: FalcoType owns the image/scene wait. The Reader confirms the media
// status (media_waiting) and reports its Behavior delay; the count runs here and
// ends in one media_next. Pause and connection holds stop the count.
export function stopMediaClock(ctx) {
    clearInterval(ctx.mediaTimer);
    ctx.mediaTimer = null; ctx.mediaClock = null;
    ctx.mediaView.timing(null);
}

export function tickMedia(ctx) {
    const clock = ctx.mediaClock, now = performance.now();
    if (!clock || clock.revision !== ctx.selectedRevision) return;
    // The count starts once the Reader confirms this unit's media block. Hidden media
    // has no delay to take from the Reader, so it moves on at once.
    const media = ctx.snapshot?.media;
    if (clock.delay === null && (!ctx.mediaEnabled || media?.confirmed && media.selection_revision === clock.revision &&
        ctx.snapshot.current?.selection_revision === clock.revision)) {
        clock.delay = clock.remaining = ctx.mediaEnabled ? Math.max(0, media.delay_ms) : 0;
        clock.last = now;
        trace(ctx, "media_wait", { media_delay_ms: clock.delay });
    }
    // A status the Reader lost would leave the count unstarted; report it again.
    if (clock.delay === null && ctx.phase === "media" && !ctx.manualPaused && !ctx.suspended && !ctx.controlBusy && now >= clock.reportAt) {
        clock.reportAt = now + MEDIA_RETRY_MS;
        publishPractice(ctx, true).catch(error => fail(ctx, error, ctx.token));
    }
    const running = clock.delay !== null && ctx.phase === "media" && !ctx.advancing && !ctx.manualPaused && !ctx.suspended && !ctx.controlBusy;
    if (running) clock.remaining = Math.max(0, clock.remaining - (now - clock.last));
    clock.last = now;
    ctx.mediaView.timing(clock.delay ? { remaining: clock.remaining, delay: clock.delay, running } : null);
    if (running && clock.remaining === 0 && now >= clock.retryAt && clock.tries < MEDIA_AUTO_TRIES) {
        clock.tries++;
        void moveMedia(ctx);
    }
}

export function startMediaClock(ctx) {
    if (ctx.mediaClock?.revision !== ctx.selectedRevision)
        ctx.mediaClock = { revision: ctx.selectedRevision, delay: null, remaining: 0, last: performance.now(), tries: 0, retryAt: 0, reportAt: performance.now() + MEDIA_RETRY_MS };
    if (!ctx.mediaTimer) ctx.mediaTimer = setInterval(() => tickMedia(ctx), 100);
    tickMedia(ctx);
}

// Back to the media Continue after a failed or unanswered media_next; the clock retries.
export function mediaStalled(ctx, owner, reason) {
    if (!ctx.active || owner !== ctx.token) return;
    trace(ctx, "media_stalled", { reason });
    ctx.advancing = false;
    ctx.statusDirty = true;
    if (ctx.mediaClock) ctx.mediaClock.retryAt = performance.now() + MEDIA_RETRY_MS;
    setPhase(ctx, "media");
    ctx.mediaNext.disabled = ctx.suspended || ctx.manualPaused || !!ctx.controlBusy;
    const exhausted = !ctx.mediaClock || ctx.mediaClock.tries >= MEDIA_AUTO_TRIES;
    if (exhausted) ctx.mediaNext.hidden = false;
    ctx.setStatus(exhausted ? `${reason} Press Enter to continue.` : "", exhausted);
}

// The ack proves media_next ran, not that the selection moved. Never hold
// "advancing" without a new selection; a slow page load gets a longer wait.
export function watchAdvance(ctx, owner, revision, since = performance.now()) {
    return setTimeout(() => {
        if (!ctx.active || owner !== ctx.token || !ctx.advancing || ctx.phase !== "advancing" || ctx.selectedRevision !== revision) return;
        if (ctx.snapshot?.transitioning && performance.now() - since < MEDIA_TRANSITION_WAIT_MS) { watchAdvance(ctx, owner, revision, since); return; }
        mediaStalled(ctx, owner, "The Reader did not move past this break.");
    }, MEDIA_ADVANCE_WAIT_MS);
}

export async function moveMedia(ctx) {
    if (ctx.advancing || !ctx.active || ctx.suspended || ctx.manualPaused || !ctx.run || !ctx.snapshot?.current || ctx.snapshot.transitioning || ctx.phase === "finished") return;
    if (!["image", "scene"].includes(ctx.snapshot.current.kind) && ctx.run.target.length) return;
    if (ctx.run.expired(performance.now())) { timeExpired(ctx); return; }
    if (ctx.followMode) { stepLocal(ctx); return; }
    const owner = ctx.token, revision = ctx.selectedRevision, media = ctx.mediaClock?.revision === revision;
    ctx.advancing = true;
    try {
        await publishPractice(ctx);
        if (owner !== ctx.token || !ctx.active) return;
        setPhase(ctx, "advancing");
        ctx.setStatus();
        await send(ctx, "media_next");
        if (media) watchAdvance(ctx, owner, revision);
    }
    catch (error) {
        if (owner !== ctx.token) return;
        if (media) mediaStalled(ctx, owner, error.message);
        else { ctx.advancing = false; fail(ctx, error, owner); }
    }
}

// The count runs while Kokoro prepares the unit's speech, and ends only once both are
// done: typing never opens before its audio exists. A voice slower than the count
// shows "…" until it is ready. A failed Prepare fails the run, which ends this wait.
export function waitCountdown(ctx, owner, speech = null) {
    return new Promise(resolve => {
        let previous = performance.now(), prepared = !speech;
        speech?.then(() => { prepared = true; });
        ctx.countdownResolve = resolve;
        ctx.countdown.hidden = false;
        setPhase(ctx, "countdown");
        const tick = () => {
            if (owner !== ctx.token || !ctx.active) { cancelCountdown(ctx); return; }
            const now = performance.now();
            if (!ctx.suspended && !ctx.manualPaused && ctx.phase === "countdown") ctx.countdownMs = Math.max(0, ctx.countdownMs - (now - previous));
            previous = now;
            const remaining = Math.ceil(ctx.countdownMs / 1000);
            if (remaining <= 0 && prepared) { cancelCountdown(ctx); return; }
            ctx.countdown.textContent = remaining > 0 ? String(remaining) : "…";
        };
        tick();
        ctx.countdownTimer = setInterval(tick, 50);
    });
}

// Show a figure's picture for the Reader's Img delay. Pause and connection holds stop
// the count; Enter ends it early. Resolves true once the picture has been seen.
export function waitFigure(ctx, owner, delay) {
    return new Promise(resolve => {
        let previous = performance.now(), remaining = delay, timer = null;
        const done = (seen = false) => {
            clearInterval(timer); ctx.figureResolve = null;
            ctx.mediaView.timing(null);
            resolve(seen);
        };
        ctx.figureResolve = done;
        setPhase(ctx, "figure");
        trace(ctx, "figure_shown", { media_delay_ms: delay });
        // Enter ends the figure; keep focus unless another field owns it.
        const focused = document.activeElement;
        if (!focused || focused === document.body || ctx.getEl("Stage")?.contains(focused)) ctx.input.focus({ preventScroll: true });
        const tick = () => {
            if (owner !== ctx.token || !ctx.active) { done(); return; }
            const now = performance.now(), running = !ctx.suspended && !ctx.manualPaused && ctx.phase === "figure";
            if (running) remaining = Math.max(0, remaining - (now - previous));
            previous = now;
            ctx.mediaView.timing({ remaining, delay, running });
            if (remaining <= 0) done(true);
        };
        timer = setInterval(tick, 100);
        tick();
    });
}

// Kokoro must not hold the keyboard. Commands run in order, so a first input's Play follows
// this Prepare, and a stop status aborts the synthesis behind it.
export function trackSpeech(ctx, work) {
    const job = work.finally(() => { if (ctx.speechJob === job) ctx.speechJob = null; });
    ctx.speechJob = job;
    return job;
}

// Speech can fail after typing has opened the next unit, and that failure still counts.
export function currentSpeechOwner(ctx) {
    return ctx.speechOwner?.token === ctx.token ? ctx.speechOwner : (ctx.speechOwner = { token: ctx.token });
}

// Resolves once Prepare (and any Play) has settled; it never rejects.
export function startSpeech(ctx, thenPlay) {
    const owner = currentSpeechOwner(ctx);
    // Opening the next unit would cancel a Play still to come for this one.
    const holder = thenPlay ? {} : null;
    ctx.speechHolder = holder;
    return trackSpeech(ctx, (async () => {
        try {
            await send(ctx, "prepare");
            if (thenPlay && ctx.active && ctx.token === owner.token && !ctx.manualPaused) await send(ctx, "play");
        } catch (error) {
            // Speech turned off meanwhile: the Reader refusing it is no error of the run.
            if (!ctx.manualPaused && speechOn(ctx)) fail(ctx, error, owner.token);
        } finally { if (holder && ctx.speechHolder === holder) ctx.speechHolder = null; }
    })());
}
