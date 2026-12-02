// Presentation only, shared by Book and Practice. Each host measures its own
// text and owns input, matching and scrolling.
// A little under Monkeytype's 85/100/150 ms: the caret moves on the compositor
// and from the first painted frame, so the same feel needs less time.
export const TEXT_CURSOR_SPEEDS = Object.freeze({ off: 0, fast: 70, medium: 85, slow: 125 });
export const TEXT_CURSOR_STYLES = Object.freeze(["off", "default", "block", "outline", "underline"]);

export const textCursorCss = name => `
    .${name}{position:absolute;left:0;top:0;pointer-events:none;box-sizing:border-box;
        background:var(--mt-caret,var(--text-content));border-radius:.05em;
        transform-origin:top left;opacity:1;will-change:transform;contain:strict}
    .${name}[hidden]{display:none}
    .${name}[data-style="block"]{z-index:-1}
    .${name}[data-style="outline"]{background:transparent;border:.05em solid var(--mt-caret,var(--text-content))}
    .${name}[data-idle="true"]:not([data-style="outline"]){animation:text-cursor-smooth 1s infinite}
    .${name}[data-idle="true"][data-motion="off"]:not([data-style="outline"]){animation-name:text-cursor-hard}
    @keyframes text-cursor-smooth{0%,100%{opacity:1}50%{opacity:0}}
    @keyframes text-cursor-hard{0%,50%{opacity:1}51%,100%{opacity:0}}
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
const WPM_PER_EM_MS = 24000, MERGE = 12, PAUSE = 1000, RESET = 3000, HESITATE = 2;
const PACE_WEIGHT = .25, WARM = 3, MAX_SAMPLE_EM = 12;
const KEYS = Object.freeze(["left", "top", "width", "height"]);
const still = () => ({ left: 0, top: 0, width: 0, height: 0 });
const smoothstep = (from, to, x) => { const t = Math.min(1, Math.max(0, (x - from) / (to - from))); return t * t * (3 - 2 * t); };

// How long a move of this many ems takes: one letter or less takes the setting's time.
export function textCursorDuration(speed, distanceEm) {
    return speed * Math.min(MAX_STRETCH, 1 + JUMP_STRETCH * Math.log2(1 + Math.max(0, distanceEm - 1)));
}

// A glide's progress at t in [0, 1]: Monkeytype's inOut(1.25), plus a carried
// start slope that fades out by the end. Monotone and within [0, 1] for
// carry <= MAX_CARRY, so it never overshoots its target.
export function textCursorGlide(t, carry = 0) {
    const eased = t < .5 ? (2 * t) ** EASE / 2 : 1 - (2 * (1 - t)) ** EASE / 2;
    return eased + carry * t * (1 - t) ** 2;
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
export class TextCursor {
    constructor(element, clock = element.ownerDocument.defaultView) {
        this.element = element; this.clock = clock;
        this.frame = null; this.idleTimer = null; this.current = null; this.target = null;
        this.lastFrame = null; this.frameMs = 1000 / 60;
        this.velocity = still(); this.glide = null; this.anchor = null; this.pace = null;
        this.drawnWidth = null; this.drawnHeight = null;
        this.style = "default"; this.smooth = "medium"; this.disposed = false;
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
        this.idleTimer = this.clock.setTimeout(() => {
            this.idleTimer = null;
            if (!this.disposed && !this.element.hidden) this.element.dataset.idle = "true";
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
        if (!first) this.frameMs = Math.min(34, Math.max(4, now - this.lastFrame));
        this.lastFrame = now;
        const glide = this.glide;
        if (glide) glide.start ??= now - dt;
        const t = glide ? Math.min(1, (now - glide.start) / glide.duration) : 1;
        if (t >= 1) { this.frame = null; this.velocity = still(); this.glide = null; this.draw(this.target); return; }
        const p = textCursorGlide(t, glide.carry), box = {};
        for (const key of KEYS) {
            box[key] = glide.from[key] + (this.target[key] - glide.from[key]) * p;
            this.velocity[key] = (box[key] - this.current[key]) / dt; // for a move that lands next
        }
        this.draw(box);
        this.frame = this.clock.requestAnimationFrame(time => this.step(time));
    }
    // A sample per forward move along a line, from where the last sample ended.
    observe(box, fontSize, now, back) {
        const anchor = this.anchor, gap = anchor ? now - anchor.at : Infinity;
        if (gap >= RESET) this.pace = null;
        if (gap < MERGE) return; // one move in two parts: the next sample spans both
        if (!back && anchor && Math.abs(box.top - anchor.top) <= fontSize / 2) this.measure((box.left - anchor.left) / fontSize, gap);
        this.anchor = { left: box.left, top: box.top, at: now };
    }
    measure(ems, gap) {
        if (gap >= PAUSE || !(ems > 0)) return;
        const em = Math.min(MAX_SAMPLE_EM, ems);
        if (!this.pace) { this.pace = { ems: em, ms: gap, samples: 1 }; return; }
        const ms = Math.min(gap, this.pace.ms * HESITATE), keep = 1 - PACE_WEIGHT;
        this.pace = { ems: this.pace.ems * keep + em * PACE_WEIGHT, ms: this.pace.ms * keep + ms * PACE_WEIGHT, samples: this.pace.samples + 1 };
    }
    paceEmMs() { return this.pace ? this.pace.ems / Math.max(1, this.pace.ms) : 0; }
    move(metrics, settings, { visible = true, animate = false, snap = false } = {}) {
        if (this.disposed) return;
        const style = TEXT_CURSOR_STYLES.includes(settings.cursor_style) ? settings.cursor_style : "default";
        const smooth = Object.hasOwn(TEXT_CURSOR_SPEEDS, settings.cursor_smooth) ? settings.cursor_smooth : "medium";
        const changed = style !== this.style || smooth !== this.smooth;
        this.style = style; this.smooth = smooth;
        this.element.dataset.style = style; this.element.dataset.motion = smooth;
        if (!visible || style === "off" || !metrics) {
            this.hide();
            // Paused/media reflows still refresh geometry without scheduling work.
            if (metrics) this.draw(textCursorBox(metrics, style));
            return;
        }
        this.element.style.fontSize = `${metrics.fontSize}px`;
        const box = textCursorBox(metrics, style), wasHidden = this.element.hidden;
        this.element.hidden = false;
        if (wasHidden) this.element.dataset.idle = "true";
        const same = this.target && Object.keys(box).every(key => Math.abs(box[key] - this.target[key]) < .01);
        if (same && !changed && !wasHidden && !snap) return;
        const steady = !snap && !changed && !wasHidden && this.current && this.target;
        if (animate) this.activity();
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
        const back = Math.abs(box.top - from.top) <= fontSize / 2 ? box.left < from.left - .5 : box.top < from.top;
        this.observe(box, fontSize, now, back);
        // A new line never slides backward across the text: it enters just
        // beside its target, from the direction the caret is travelling, and
        // keeps its speed if it was already going that way.
        const lineChange = box.top - this.current.top;
        if (Math.abs(lineChange) > fontSize / 2) {
            const way = Math.sign(lineChange), along = this.velocity.left;
            this.place({ ...box, left: box.left - way * fontSize * LINE_ENTRY });
            if (Math.sign(along) === way) this.velocity.left = along;
        }
        const travel = box.left - this.current.left, distance = Math.abs(travel) / fontSize;
        // Backspace and Undo turn back crisply, at the fixed time.
        const duration = back ? textCursorDuration(speed, distance)
            : textCursorMoveDuration(smooth, distance, this.paceEmMs(), (this.pace?.samples ?? 0) / WARM);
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
        this.anchor = null; this.pace = null;
    }
    dispose() { this.hide(); this.disposed = true; }
}
