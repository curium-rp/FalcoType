// Image and scene-break presentation for Book mode. Book typing counts the wait
// (the Reader's Behavior delay Img/S) and passes it here; this view shows the
// current image fitted to the stage and a top-right countdown.
// The floats an image hides that sit outside the Book stage.
const OUTSIDE_FLOATS = ".voice-settings-button, .book-input-tape, .tape-quick-settings";
export class BookMediaView {
    constructor(canvas) {
        this.root = document.createElement("div");
        this.root.className = "book-media-view"; this.root.hidden = true;
        this.figure = document.createElement("figure"); this.figure.className = "book-media-figure";
        this.timer = document.createElement("div"); this.timer.className = "book-media-timer"; this.timer.setAttribute("role", "timer");
        this.label = document.createElement("span");
        this.bar = document.createElement("span"); this.bar.className = "book-media-bar";
        this.fill = document.createElement("span"); this.bar.append(this.fill);
        this.timer.append(this.label, this.bar);
        this.root.append(this.figure, this.timer);
        canvas?.append(this.root);
        this.unit = null; this.clock = null; this.frame = 0;
    }
    // clock: { remaining, delay, running } from Book typing, or null to hide the timer.
    // Between its ticks the remaining time runs down locally.
    timing(clock) {
        this.clock = clock?.delay > 0 ? { remaining: Math.max(0, clock.remaining), delay: clock.delay,
            at: performance.now(), running: !!clock.running } : null;
        this.paint();
    }
    // unit: the active Book unit element (image or scene), or null to hide.
    // paused: a manual pause or suspended window, which also holds the Reader's wait.
    update(unit, kind, paused) {
        this.paused = paused;
        if (!unit) { this.hide(); return; }
        if (this.unit !== unit) {
            this.unit = unit;
            const images = unit.matches("img") ? [unit] : [...unit.querySelectorAll("img")];
            this.figure.replaceChildren(...images.map(source => {
                const image = document.createElement("img");
                image.src = source.src; image.alt = source.alt || "Illustration"; image.draggable = false;
                return image;
            }));
            if (kind === "image" && !images.length) {
                const caption = document.createElement("figcaption"); caption.textContent = "Illustration";
                this.figure.append(caption);
            }
        }
        this.root.dataset.kind = kind;
        this.root.hidden = false;
        this.ownScreen(kind === "image");
        this.paint();
    }
    // An image owns the screen: style.css hides the floats while body has book-image-open.
    // A float being hidden gives up focus first, so Book typing hands Enter to its input.
    ownScreen(open) {
        if (document.body.classList.contains("book-image-open") === open) return;
        document.body.classList.toggle("book-image-open", open);
        if (open && document.activeElement?.closest?.(OUTSIDE_FLOATS)) document.activeElement.blur();
    }
    // paint() schedules the next frame; scheduling here too doubled the frames every tick.
    tick = () => {
        this.frame = 0;
        if (!this.root.hidden) this.paint();
    };
    counting() { return !!this.clock?.running && !this.paused; }
    remaining(now = performance.now()) {
        const clock = this.clock;
        if (!clock) return null;
        return Math.max(0, clock.remaining - (this.counting() ? now - clock.at : 0));
    }
    paint() {
        const left = this.remaining();
        this.timer.hidden = left === null || this.root.hidden;
        if (left === null) return;
        const seconds = `${Math.ceil(left / 1000)}s`;
        // At zero Book is sending Continue (and the Reader may start speech); say so instead of a frozen 0s.
        const text = this.paused ? `Paused · ${seconds}` : left > 0 ? seconds : "Continuing…";
        if (this.label.textContent !== text) this.label.textContent = text;
        this.timer.classList.toggle("is-paused", !!this.paused);
        this.fill.style.transform = `scaleX(${left / this.clock.delay})`;
        if (this.counting() && !this.frame && !this.root.hidden) this.frame = requestAnimationFrame(this.tick);
    }
    hide() {
        if (this.frame) cancelAnimationFrame(this.frame);
        this.frame = 0; this.unit = null;
        this.ownScreen(false);
        if (this.root.hidden) return;
        this.root.hidden = true; this.figure.replaceChildren();
    }
    dispose() { this.hide(); this.root.remove(); }
}
