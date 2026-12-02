// Book's one writer of the chapter's scrollTop. Following the caret glides to a
// target; a layout shift above the caret (the Ruby spacer moving to a new line)
// moves the current place and the target together, so a glide in flight keeps
// going instead of stopping where the shift happened.
//
// The place is kept unclamped: a shift the scroller cannot show yet (at the
// chapter's top) still counts for the next shift, so a spacer leaving one line
// and reaching the next in one handoff nets out. A new target retires it.
const GLIDE_MS = 80; // time constant: about 95% of the way in three of these

export class BookScroller {
    constructor(viewport) {
        this.viewport = viewport;
        this.place = 0; this.written = null; this.target = null;
        this.frame = 0; this.time = 0;
    }
    get gliding() { return this.target !== null; }
    // Something else moved the scroll (a reset, the browser clamping a shorter
    // chapter): start from where it really is.
    sync() {
        const actual = this.viewport.scrollTop;
        if (this.written === null || Math.abs(actual - this.written) > .5) this.place = actual;
        return this.place;
    }
    write(place) {
        this.place = place;
        this.viewport.scrollTop = place;
        this.written = this.viewport.scrollTop;
    }
    to(target, { instant = false } = {}) {
        this.place = this.written = this.viewport.scrollTop;
        if (instant || matchMedia("(prefers-reduced-motion: reduce)").matches) { this.stop(); this.write(target); return; }
        if (!this.gliding && Math.abs(target - this.place) <= 1) return;
        this.target = target;
        if (!this.frame) { this.time = performance.now(); this.frame = requestAnimationFrame(now => this.step(now)); }
    }
    shift(delta) {
        const place = this.sync() + delta;
        if (this.gliding) this.target += delta;
        // A sub-pixel change would only round back; keep it for the next shift.
        if (Math.abs(place - this.viewport.scrollTop) < .5) { this.place = place; return; }
        this.write(place);
    }
    step(now) {
        this.frame = 0;
        if (!this.gliding || !this.viewport.isConnected) { this.target = null; return; }
        const place = this.sync(), elapsed = Math.max(0, now - this.time);
        this.time = now;
        const next = place + (this.target - place) * (1 - Math.exp(-elapsed / GLIDE_MS));
        if (Math.abs(this.target - next) < .5) { const target = this.target; this.target = null; this.write(target); return; }
        this.write(next);
        this.frame = requestAnimationFrame(time => this.step(time));
    }
    stop() {
        if (this.frame) cancelAnimationFrame(this.frame);
        this.frame = 0; this.target = null;
    }
    reset() { this.stop(); this.write(0); }
}
