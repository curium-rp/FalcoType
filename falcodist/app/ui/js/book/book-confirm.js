// Book's answer to "the line is finished: what happens next?" Every reader
// (prompt, Enter button, Helper board, Auto Enter, debug view) uses it.
//   none   — not finished, already accepted, or not a typing phase
//   enter  — waits for Enter (Auto Enter off)
//   settle — Auto Enter, but a trailing "-" may still become "--"
//   auto   — Auto Enter accepts it now
export function bookConfirmState({ complete, accepted, phase, autoEnter, ambiguous }) {
    if (!complete || accepted || !["ready", "typing"].includes(phase)) return "none";
    if (!autoEnter) return "enter";
    return ambiguous ? "settle" : "auto";
}

export const BOOK_SETTLE_MS = 180;

// Auto Enter's only driver. reconcile() is safe after any change: it accepts,
// (re)starts the "--" wait, or does nothing. A blocked accept is not lost; the
// next reconcile (focus, resume, dialog close, input) retries it.
export class BookAutoEnter {
    constructor({ state, blocked, accept, text, owner, settleMs = BOOK_SETTLE_MS,
        setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id) }) {
        Object.assign(this, { state, blocked, accept, text, owner, settleMs, setTimer, clearTimer });
        this.timer = null; this.settling = null;
    }
    cancel() { if (this.timer !== null) this.clearTimer(this.timer); this.timer = null; this.settling = null; }
    reconcile() {
        const state = this.state();
        if (!["auto", "settle"].includes(state) || this.blocked()) { this.cancel(); return; }
        if (state === "auto") { this.cancel(); this.accept(false); return; }
        const text = this.text();
        // New input restarts the wait; an unchanged line keeps its timer.
        if (this.timer !== null && this.settling === text) return;
        this.cancel();
        const owner = this.owner();
        this.settling = text;
        this.timer = this.setTimer(() => {
            this.timer = null; this.settling = null;
            if (this.owner() === owner && this.text() === text && this.state() === "settle") this.accept(true);
        }, this.settleMs);
    }
}
