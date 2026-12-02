// Blur words, shared by Practice and Book. The first word stays clear, so the
// start is easy to find. Every word after it is blurred, the one being typed
// included, and its letters clear as the caret passes them: a letter the
// caret reached was typed (steno strokes reach letters through the caret maps).
// A letter the caret has not reached, or a red miss past it, stays blurred.
// Once shown, a letter stays shown for the run: Undo or Backspace moves the
// caret back, but blurring what was just read would only flicker, not hide it.

export const BLUR_REVEAL_MS = 140;

/** Paints the blur by key (a word or a letter), remembering what each key was,
 * so a key that goes from blurred to clear fades in, even across a redraw. */
export class BlurFade {
    constructor() { this.reset(); }
    reset() { this.blurred = new Map(); this.shown = new Map(); this.kept = new Set(); }
    /** Keep a key clear from now on, until reset(). */
    keep(key) { this.kept.add(key); }
    isKept(key) { return this.kept.has(key); }
    /** Record a key's state without painting it (a word whose letters carry the blur). */
    mark(key, blurred, now = performance.now()) {
        const was = this.blurred.get(key);
        this.blurred.set(key, blurred);
        if (blurred) this.shown.delete(key);
        else if (was === true) this.shown.set(key, now);
    }
    /** With `latch`, a key once clear stays clear until reset(). */
    paint(el, key, blurred, latch = false, now = performance.now()) {
        if (latch) {
            if (this.kept.has(key)) blurred = false;
            else if (!blurred) this.kept.add(key);
        }
        this.mark(key, blurred, now);
        el.classList.toggle("is-blurred", blurred);
        const since = this.shown.get(key), age = since === undefined ? null : now - since;
        if (age === null || age >= BLUR_REVEAL_MS) {
            if (age !== null) this.shown.delete(key);
            el.classList.remove("is-unblurring");
            return;
        }
        // A redrawn element picks the fade up where the last one was; a kept one keeps its own.
        if (el.classList.contains("is-unblurring")) return;
        el.style.animationDelay = `${-Math.round(age)}ms`;
        el.classList.add("is-unblurring");
    }
    /** Take the blur off these elements; what was shown is still remembered. */
    strip(elements) {
        for (const el of elements) el.classList.remove("is-blurred", "is-unblurring");
    }
}

// The blur is a soft shadow of the text with the glyphs themselves clear: one
// paint per letter, cheap even on Book's per-letter spans. The color stays
// `color`, so a marked letter blurs in its own color. Practice keeps the same
// rules in reader-typography.css.
export const BLUR_CSS = `
    .is-blurred{-webkit-text-fill-color:transparent!important;text-shadow:0 0 .45em currentColor!important;user-select:none}
    .is-blurred img,.is-blurred svg,img.is-blurred{filter:blur(10px)}
    .is-unblurring{animation:falco-unblur ${BLUR_REVEAL_MS}ms ease-out backwards}
    @keyframes falco-unblur{from{-webkit-text-fill-color:transparent;text-shadow:0 0 .45em currentColor}}
    @media (prefers-reduced-motion:reduce){.is-unblurring{animation:none}}
`;
