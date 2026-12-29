// Presentation only, shared by Book and Practice. Each host measures its own
// text and owns input, matching and scrolling.
// A little under Monkeytype's 85/100/150 ms: the caret moves on the compositor
// and from the first painted frame, so the same feel needs less time.
export const TEXT_CURSOR_SPEEDS = Object.freeze({ off: 0, fast: 70, medium: 85, slow: 125 });
export const TEXT_CURSOR_STYLES = Object.freeze(["off", "default", "block", "outline", "underline"]);
export const TEXT_CURSOR_BLINKS = Object.freeze(["solid", "blink", "smooth", "phase", "expand"]);

export const textCursorCss = name => `
    .${name}{position:absolute;left:0;top:0;pointer-events:none;box-sizing:border-box;
        background:var(--mt-caret,var(--text-content));border-radius:.05em;
        transform-origin:top left;opacity:1;will-change:transform;contain:strict}
    .${name}[hidden]{display:none}
    .${name}[data-style="block"]{z-index:-1}
    .${name}[data-style="outline"]{background:transparent;border:.05em solid var(--mt-caret,var(--text-content))}
    .${name}[data-idle="true"][data-blink="blink"]{animation:text-cursor-blink 1s step-end infinite}
    .${name}[data-idle="true"][data-blink="smooth"]{animation:text-cursor-smooth .5s ease-in-out infinite alternate}
    .${name}[data-idle="true"][data-blink="phase"]{animation:text-cursor-phase .6s ease-in-out infinite alternate}
    .${name}[data-idle="true"][data-blink="expand"]{animation:text-cursor-expand .5s ease-in-out infinite alternate}
    .${name}[data-idle="true"][data-blink="expand"][data-style="underline"]{animation-name:text-cursor-expand-x}
    @keyframes text-cursor-blink{0%,100%{opacity:1}50%{opacity:0}}
    @keyframes text-cursor-smooth{0%,35%{opacity:1}75%,100%{opacity:0}}
    @keyframes text-cursor-phase{0%,15%{opacity:1}90%,100%{opacity:0}}
    @keyframes text-cursor-expand{0%,20%{clip-path:inset(0% 0%)}80%,100%{clip-path:inset(50% 0%)}}
    @keyframes text-cursor-expand-x{0%,20%{clip-path:inset(0% 0%)}80%,100%{clip-path:inset(0% 50%)}}
`;

// One motion at every speed: Monkeytype's glide, eased inOut(1.25), from where
// the caret is drawn to the new place. Only its length follows the writing:
// - Slow writing (QWERTY letters, a steno word now and then) takes the
//   setting's time, longer for a jump, and the caret rests: Monkeytype's caret.
// - Fast writing (steno, a whole word per outline) is paced to the writing's
//   speed in ems per ms, so a long word and a short one travel at one speed and
//   each glide runs about until the next stroke lands, instead of stepping and
//   stopping once per stroke.
// The two blend over a band of WPM, so no speed switches modes, and a
// hesitation only lengthens the glides a little.
const EASE = 1.25;
// A move past one letter (a steno word, a word deleted) takes longer at the fixed
// pace, per doubling of the distance beyond that letter, so a jump reads as travel.
const JUMP_STRETCH = .5, MAX_STRETCH = 2.4;
// A glide that starts mid-move carries the caret's speed in (up to this slope).
const MAX_CARRY = 2.5;
const LINE_ENTRY = .6;
// Per setting: `flow`, the WPM band where pacing takes over from the fixed
// glide; `reach`, the caret's speed against the writing's (1 lands as the next
// stroke comes, under 1 trails a little and never stops in a run); `cap`, the
// longest a paced glide takes (ms), which also bounds how far it trails.
export const TEXT_CURSOR_PROFILES = Object.freeze({
    fast: Object.freeze({ flow: [110, 160], reach: 1, cap: 300 }),
    medium: Object.freeze({ flow: [90, 140], reach: .92, cap: 400 }),
    slow: Object.freeze({ flow: [60, 110], reach: .8, cap: 500 }),
});
// The writing's speed from the caret's forward moves along a line. A letter with
// its share of the spaces is about half an em and a word five letters, so 1 em/ms
// is 24000 WPM. Moves under MERGE ms apart are one move (a stroke and its
// translation). A gap of PAUSE ms or more is no sample; RESET or more starts the
// run fresh. A hesitation counts as at most HESITATE times the usual gap.
// Pacing is trusted fully after WARM samples; one move counts MAX_SAMPLE_EM at most.
const WPM_PER_EM_MS = 24000, MERGE = 12, MIN_SAMPLE_MS = 45, MAX_SAMPLE_WPM = 450, PAUSE = 1000, RESET = 3000, HESITATE = 2;
const PACE_WEIGHT = .25, WARM = 3, MAX_SAMPLE_EM = 12;
// A single QWERTY key is ~0.5 em; a steno stroke jumps a whole word (2–6 em) or
// skips across words. Word-sized jumps warm into WPM pacing faster (sample 1 at
// 65%, sample 2 at 100%) and use a softer starter glide on a cold Word 1 so the
// first 3 words flow smoothly instead of stepping and stopping until sample 3.
const WORD_JUMP_EM = 1.25, STARTER_WPM = 200, STARTER_BLEND = .42, WORD_WARM_FIRST = .65;
const KEYS = Object.freeze(["left", "top", "width", "height"]);
const still = () => ({ left: 0, top: 0, width: 0, height: 0 });
const smoothstep = (from, to, x) => { const t = Math.min(1, Math.max(0, (x - from) / (to - from))); return t * t * (3 - 2 * t); };

// How long a move of this many ems takes: one letter or less takes the setting's time.
export function textCursorDuration(speed, distanceEm) {
    return speed * Math.min(MAX_STRETCH, 1 + JUMP_STRETCH * Math.log2(1 + Math.max(0, distanceEm - 1)));
}

// A glide's progress at t in [0, 1]: Monkeytype's inOut(1.25) from rest,
// blending into a cubic Hermite curve as carried start velocity rises so a
// mid-glide retarget matches velocity without an initial acceleration surge.
// Monotone and within [0, 1] for carry <= MAX_CARRY, so it never overshoots.
export function textCursorGlide(t, carry = 0) {
    const eased = t < .5 ? (2 * t) ** EASE / 2 : 1 - (2 * (1 - t)) ** EASE / 2;
    if (!(carry > 0)) return eased;
    const blend = Math.min(1, carry), hermite = t * t * (3 - 2 * t);
    return eased + (hermite - eased) * blend + carry * t * (1 - t) ** 2;
}

// How long a forward move of `distanceEm` glides at a writing pace of `pace` em
// per ms (0 when unknown), trusted as far as `warm` in [0, 1]. Never shorter than
// the fixed glide, never longer than the setting's cap unless the fixed glide is.
export function textCursorMoveDuration(smooth, distanceEm, pace = 0, warm = 1) {
    const fixed = textCursorDuration(TEXT_CURSOR_SPEEDS[smooth] ?? 0, distanceEm), profile = TEXT_CURSOR_PROFILES[smooth];
    if (!profile || !(pace > 0)) return fixed;
    const flow = smoothstep(profile.flow[0], profile.flow[1], pace * WPM_PER_EM_MS) * Math.min(1, Math.max(0, warm));
    if (!flow) return fixed;
    const paced = Math.max(fixed, Math.min(profile.cap, distanceEm / (pace * profile.reach)));
    return fixed + (paced - fixed) * flow;
}

// Cold-start duration before any WPM sample exists: single-letter QWERTY keeps
// the crisp fixed glide; whole-word steno jumps (or word skips) soften into a
// starter glide so Word 1 matches Words 2–3 smoothly without slamming to a stop.
export function textCursorStartDuration(smooth, distanceEm) {
    const fixed = textCursorDuration(TEXT_CURSOR_SPEEDS[smooth] ?? 0, distanceEm);
    if (distanceEm <= WORD_JUMP_EM) return fixed;
    return Math.max(fixed, textCursorMoveDuration(smooth, distanceEm, STARTER_WPM / WPM_PER_EM_MS, STARTER_BLEND));
}

// `inset`: where a lowered Ruby ends in the glyph box; the cursor starts under it.
export function textCursorBox({ left, top, width, height, fontSize, inset = 0 }, style) {
    const full = ["block", "outline", "underline"].includes(style);
    const w = full ? Math.max(1, width) : fontSize * .1;
    const h = fontSize * (style === "underline" ? .1 : 1.2);
    const natural = style === "underline" ? height : (height - h) / 2;
    const cut = style !== "underline" && inset ? Math.max(0, inset - natural) : 0;
    return { left: left - (full ? 0 : w / 2), top: top + natural + cut, width: w, height: h - cut };
}

// QWERTY letters and steno words share one caret, with what a desktop app adds
// over Monkeytype: it moves on the compositor (transform, no layout per frame),
// it is already moving on the first painted frame, and it carries its speed
// from one move into the next.
const MIN_FRAME_MS = 2, MAX_FRAME_MS = 34;
const FRAME_SMOOTH = .2, HITCH_RATIO = 1.45;
let displayFrameMs = 1000 / 60;
let cursorWarmup = null;
let frameSampleJob = null;
const activeCursors = new Set();

function applyDisplayFrameMs(ms) {
    displayFrameMs = Math.min(MAX_FRAME_MS, Math.max(MIN_FRAME_MS, ms));
    for (const cursor of activeCursors) {
        if (cursor.frame === null) { cursor.frameMs = displayFrameMs; cursor.slowFrames = 0; }
    }
    return displayFrameMs;
}

// Samples several rAF intervals and picks the lower-quartile clean delta so a
// single dropped frame during startup or resize cannot skew the refresh period.
function sampleDisplayFrameMs(clock, { samples = 10, probe = false } = {}) {
    if (!clock?.requestAnimationFrame) return Promise.resolve(displayFrameMs);
    if (frameSampleJob) return frameSampleJob;
    const doc = clock.document;
    let probeEl = null, probeCursor = null;
    if (probe && doc?.body) {
        probeEl = doc.createElement("span");
        probeEl.setAttribute("aria-hidden", "true");
        probeEl.style.cssText = "position:fixed;left:0;top:0;width:2px;height:24px;opacity:0;pointer-events:none;will-change:transform;contain:strict;transform:translate3d(0px,0px,0)";
        doc.body.append(probeEl);
        // Exercise a real TextCursor instance on the hidden probe so move/step/observe/draw
        // and compositor transforms are JIT- and layer-warmed before the user's Word 1.
        const warmSettings = { cursor_style: "default", cursor_smooth: "medium", cursor_blink: "solid" };
        probeCursor = new TextCursor(probeEl, clock);
        probeCursor.move({ left: 0, top: 0, width: 12, height: 24, fontSize: 24 }, warmSettings, { visible: true, snap: true });
        probeCursor.move({ left: 72, top: 0, width: 12, height: 24, fontSize: 24 }, warmSettings, { visible: true, animate: true });
    }
    frameSampleJob = new Promise(resolve => {
        let prev = null, count = 0;
        const deltas = [];
        const step = now => {
            if (prev !== null) {
                const dt = now - prev;
                if (dt >= 1 && dt <= 50) deltas.push(dt);
            }
            prev = now;
            count++;
            if (probeEl && !probeCursor) probeEl.style.transform = `translate3d(${count}px,0px,0)`;
            if (count <= samples) { clock.requestAnimationFrame(step); return; }
            probeCursor?.dispose();
            probeEl?.remove();
            if (deltas.length) {
                deltas.sort((a, b) => a - b);
                applyDisplayFrameMs(deltas[Math.floor((deltas.length - 1) * 0.2)]);
            }
            frameSampleJob = null;
            resolve(displayFrameMs);
        };
        clock.requestAnimationFrame(step);
    });
    return frameSampleJob;
}

/** Pre-warms the caret glide math, compositor transform path, and real display
 * frame interval at startup so the very first typed stroke glides smoothly at
 * the monitor's native refresh rate. Idempotent and safe without a DOM. */
export function warmTextCursor(clock = globalThis.window) {
    if (cursorWarmup) return cursorWarmup;
    if (!clock?.requestAnimationFrame) return Promise.resolve(displayFrameMs);
    for (const style of TEXT_CURSOR_STYLES) {
        if (style === "off") continue;
        textCursorBox({ left: 0, top: 0, width: 12, height: 24, fontSize: 24 }, style);
    }
    for (const smooth of Object.keys(TEXT_CURSOR_SPEEDS)) {
        textCursorMoveDuration(smooth, 2, 0.008, 0.5);
    }
    for (let i = 0; i <= 8; i++) textCursorGlide(i / 8, 0.5);

    cursorWarmup = sampleDisplayFrameMs(clock, { samples: 10, probe: true });
    // Re-measure refresh cadence when the window resizes/moves across monitors
    // or returns to the foreground (e.g. 60 Hz laptop <-> 165 Hz external display).
    let resampleTimer = null;
    const scheduleResample = () => {
        if (clock.document?.visibilityState === "hidden") return;
        if (resampleTimer !== null) clock.clearTimeout?.(resampleTimer);
        resampleTimer = clock.setTimeout?.(() => {
            resampleTimer = null;
            void sampleDisplayFrameMs(clock, { samples: 8, probe: false });
        }, 250) ?? null;
    };
    clock.addEventListener?.("resize", scheduleResample, { passive: true });
    clock.document?.addEventListener?.("visibilitychange", scheduleResample, { passive: true });
    return cursorWarmup;
}

export class TextCursor {
    constructor(element, clock = element.ownerDocument.defaultView) {
        this.element = element; this.clock = clock;
        this.frame = null; this.idleTimer = null; this.current = null; this.target = null;
        this.lastFrame = null; this.frameMs = displayFrameMs; this.slowFrames = 0;
        this.velocity = still(); this.glide = null; this.anchor = null; this.lastMoveAt = null; this.pace = null;
        this.drawnWidth = null; this.drawnHeight = null;
        this.style = "default"; this.smooth = "medium"; this.blink = "solid"; this.disposed = false;
        activeCursors.add(this);
        element.setAttribute("aria-hidden", "true"); element.hidden = true;
    }
    cancelMotion() {
        if (this.frame !== null) this.clock.cancelAnimationFrame(this.frame);
        this.frame = null;
    }
    cancelIdle() {
        if (this.idleTimer !== null) this.clock.clearTimeout(this.idleTimer);
        this.idleTimer = null;
    }
    activity() {
        if (this.disposed || this.element.hidden) return;
        this.cancelIdle(); this.element.dataset.idle = "false";
        if (this.blink === "solid") return;
        this.idleTimer = this.clock.setTimeout(() => {
            this.idleTimer = null;
            if (!this.disposed && !this.element.hidden && this.blink !== "solid") this.element.dataset.idle = "true";
        }, 1000);
    }
    // Position stays on the compositor. Size changes only for full-letter styles.
    draw(box) {
        this.current = box;
        this.element.style.transform = `translate3d(${box.left}px,${box.top}px,0)`;
        if (box.width !== this.drawnWidth) this.element.style.width = `${this.drawnWidth = box.width}px`;
        if (box.height !== this.drawnHeight) this.element.style.height = `${this.drawnHeight = box.height}px`;
    }
    place(box) {
        this.cancelMotion(); this.velocity = still(); this.glide = null; this.draw(box);
    }
    // The text moved under the caret (a line reflowed, Ruby's spacer), not the
    // caret through the text: a move in flight is carried along whole, the way
    // BookScroller.shift carries a scroll, instead of jumping to its end.
    shift(box) {
        const from = this.target, moved = key => box[key] - from[key];
        this.target = box;
        if (this.glide) this.glide.from = Object.fromEntries(KEYS.map(key => [key, this.glide.from[key] + moved(key)]));
        if (this.anchor) { this.anchor.left += moved("left"); this.anchor.top += moved("top"); }
        this.draw(Object.fromEntries(KEYS.map(key => [key, this.current[key] + moved(key)])));
    }
    step(now) {
        // The first frame after input starts before the input was timestamped (it
        // runs inside that frame), so it counts as one whole frame: the caret is
        // already moving when it is first painted, not one frame later.
        const first = this.lastFrame === null;
        const dt = first ? this.frameMs : Math.max(now - this.lastFrame, 1);
        if (!first) {
            const clamped = Math.min(MAX_FRAME_MS, Math.max(MIN_FRAME_MS, dt));
            if (clamped <= this.frameMs * HITCH_RATIO) {
                this.frameMs = this.frameMs * (1 - FRAME_SMOOTH) + clamped * FRAME_SMOOTH;
                this.slowFrames = 0;
            } else if (++this.slowFrames >= 3) {
                // Three consecutive slow frames indicate a real refresh-rate change.
                this.frameMs = clamped;
                this.slowFrames = 0;
            }
        }
        this.lastFrame = now;
        const glide = this.glide;
        const lead = first ? this.frameMs : Math.min(dt, this.frameMs * 1.25);
        const started = !!glide && glide.start === null;
        if (started) glide.start = now - lead;
        const t = glide ? Math.min(1, (now - glide.start) / glide.duration) : 1;
        if (t >= 1) { this.frame = null; this.velocity = still(); this.glide = null; this.slowFrames = 0; this.draw(this.target); return; }
        const stepDt = started ? lead : dt;
        const p = textCursorGlide(t, glide.carry), box = {};
        for (const key of KEYS) {
            box[key] = glide.from[key] + (this.target[key] - glide.from[key]) * p;
            this.velocity[key] = (box[key] - this.current[key]) / stepDt; // for a move that lands next
        }
        this.draw(box);
        this.frame = this.clock.requestAnimationFrame(time => this.step(time));
    }
    // A sample per forward move along a line, from where the last sample ended.
    // A snap/restart clears `anchor` (new coordinates), never `lastMoveAt`, so
    // the writer's pace stays warm across lessons and sentences until a real stop.
    observe(box, fontSize, now, back, wrapped = 0) {
        const sinceLast = this.lastMoveAt !== null ? now - this.lastMoveAt : Infinity;
        if (sinceLast >= RESET) this.pace = null;
        const anchor = this.anchor, gap = anchor ? now - anchor.at : Infinity;
        if (gap < MERGE) return; // one move in two parts: the next sample spans both
        if (!back && !wrapped && anchor && Math.abs(box.top - anchor.top) <= fontSize / 2) this.measure((box.left - anchor.left) / fontSize, gap);
        this.anchor = { left: box.left, top: box.top, at: now };
        this.lastMoveAt = now;
    }
    measure(ems, gap) {
        if (gap >= PAUSE || !(ems > 0)) return;
        const em = Math.min(MAX_SAMPLE_EM, ems);
        const minMs = Math.max(MIN_SAMPLE_MS, em * WPM_PER_EM_MS / MAX_SAMPLE_WPM);
        const floored = Math.max(minMs, gap);
        if (!this.pace) { this.pace = { ems: em, ms: floored, samples: 1 }; return; }
        const ms = Math.min(floored, this.pace.ms * HESITATE), keep = 1 - PACE_WEIGHT;
        this.pace = { ems: this.pace.ems * keep + em * PACE_WEIGHT, ms: this.pace.ms * keep + ms * PACE_WEIGHT, samples: this.pace.samples + 1 };
    }
    paceEmMs() { return this.pace ? this.pace.ems / Math.max(1, this.pace.ms) : 0; }
    move(metrics, settings, { visible = true, animate = false, snap = false, lineWrap = 0 } = {}) {
        if (this.disposed) return;
        const style = TEXT_CURSOR_STYLES.includes(settings.cursor_style) ? settings.cursor_style : "default";
        const smooth = Object.hasOwn(TEXT_CURSOR_SPEEDS, settings.cursor_smooth) ? settings.cursor_smooth : "medium";
        const blink = TEXT_CURSOR_BLINKS.includes(settings.cursor_blink) ? settings.cursor_blink : "solid";
        const blinkChanged = blink !== this.blink;
        const changed = style !== this.style || smooth !== this.smooth || blinkChanged;
        this.style = style; this.smooth = smooth; this.blink = blink;
        this.element.dataset.style = style; this.element.dataset.motion = smooth; this.element.dataset.blink = blink;
        if (!visible || style === "off" || !metrics) {
            this.hide();
            // Paused/media reflows still refresh geometry without scheduling work.
            if (metrics) this.draw(textCursorBox(metrics, style));
            return;
        }
        this.element.style.fontSize = `${metrics.fontSize}px`;
        const box = textCursorBox(metrics, style), wasHidden = this.element.hidden;
        this.element.hidden = false;
        if (blink === "solid") {
            this.cancelIdle();
            this.element.dataset.idle = "false";
        } else if (wasHidden || blinkChanged) {
            this.cancelIdle();
            this.element.dataset.idle = "true";
        }
        if (animate) this.activity();
        const same = this.target && Object.keys(box).every(key => Math.abs(box[key] - this.target[key]) < .01);
        if (same && !changed && !wasHidden && !snap) return;
        const steady = !snap && !changed && !wasHidden && this.current && this.target;
        // An un-animated refresh mid-move is the text moving, not the caret.
        if (!animate && steady && this.frame !== null) { this.shift(box); return; }
        const from = this.target;
        this.target = box;
        const speed = animate && steady ? TEXT_CURSOR_SPEEDS[smooth] : 0;
        if (!speed) {
            // A refresh moves the text, so the sample anchor moves with it; a snap,
            // a new style or a show starts sampling again (the pace is kept).
            if (steady && this.anchor && from) { this.anchor.left += box.left - from.left; this.anchor.top += box.top - from.top; }
            else this.anchor = null;
            this.place(box); return;
        }
        const now = this.clock.performance.now(), fontSize = metrics.fontSize;
        const lineChange = box.top - this.current.top;
        // A line wrap either changes `top` directly (Book, non-scrolled Practice)
        // or is passed via `lineWrap` when a scrolling window reuses the same row.
        const wrapped = lineWrap ? Math.sign(lineWrap) : (Math.abs(lineChange) > fontSize / 2 ? Math.sign(lineChange) : 0);
        const back = wrapped ? wrapped < 0 : (Math.abs(box.top - from.top) <= fontSize / 2 ? box.left < from.left - .5 : box.top < from.top);
        this.observe(box, fontSize, now, back, wrapped);
        // A new line never slides backward across the text: it enters just
        // beside its target, from the direction the caret is travelling, and
        // keeps its speed if it was already going that way.
        if (wrapped) {
            const along = this.velocity.left;
            this.place({ ...box, left: box.left - wrapped * fontSize * LINE_ENTRY });
            if (Math.sign(along) === wrapped) this.velocity.left = along;
        }
        const travel = box.left - this.current.left, distance = Math.abs(travel) / fontSize;
        const stepEm = Math.abs(box.left - from.left) / fontSize;
        const samples = this.pace?.samples ?? 0, wordJump = !wrapped && distance > WORD_JUMP_EM && stepEm > WORD_JUMP_EM;
        // Backspace and Undo turn back crisply, at the fixed time. Forward moves
        // soften cold word-sized steno jumps on Word 1 and lock onto measured WPM
        // within 2 strokes; single-letter QWERTY stays on the fixed glide.
        const duration = back ? textCursorDuration(speed, distance)
            : samples === 0 && wordJump ? textCursorStartDuration(smooth, distance)
            : textCursorMoveDuration(smooth, distance, this.paceEmMs(),
                wordJump ? (samples >= 2 ? 1 : WORD_WARM_FIRST) : samples / WARM);
        // The caret's speed as a start slope; none from rest, or when the move
        // turns it back (Backspace, Undo).
        const carry = Math.abs(travel) > .5 ? Math.min(MAX_CARRY, Math.max(0, this.velocity.left * duration / travel)) : 0;
        this.glide = { from: { ...this.current }, start: null, duration, carry };
        if (this.frame !== null) return;
        this.lastFrame = null;
        this.frame = this.clock.requestAnimationFrame(time => this.step(time));
    }
    hide() {
        this.cancelMotion(); this.cancelIdle(); this.element.hidden = true;
        this.current = null; this.target = null; this.velocity = still(); this.glide = null;
        this.anchor = null;
    }
    dispose() { this.hide(); activeCursors.delete(this); this.disposed = true; }
}
