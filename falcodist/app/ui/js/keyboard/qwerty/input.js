import { helperCharacters } from "../../steno/text.js";

// Keyboard receipts belong to the input element, never to translated output.
// Keep one pending key; its synchronous browser edit consumes it once.
export class QwertyInput {
    constructor(input, enabled, clock = () => performance.now()) {
        this.input = input; this.enabled = enabled; this.clock = clock; this.serial = 0; this.listeners = [];
        const listen = (node, name, fn) => { node.addEventListener(name, fn); this.listeners.push(() => node.removeEventListener(name, fn)); };
        listen(input, "keydown", event => this.receive(event));
        listen(input, "keyup", () => this.clear());
        listen(input, "blur", () => this.clear());
        listen(input, "compositionstart", () => { this.composing = true; this.clear(); });
        listen(input, "compositionend", () => { this.composing = false; this.pinEnd(); });
        for (const name of ["focus", "select", "beforeinput"]) listen(input, name, () => this.pinEnd());
    }
    // Also for a key that arrived just before the input got its focus back.
    receive(event) {
        this.pending = null;
        if (!this.enabled() || event.isComposing || this.composing) return;
        // Book supports typing/backspacing at the end, like a word test.
        // Native navigation must not move an invisible insertion point.
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key) ||
            (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
            event.preventDefault(); this.pinEnd(); return;
        }
        this.pinEnd();
        const deletion = ["Backspace", "Delete"].includes(event.key);
        if (!event.isTrusted || (event.metaKey || event.ctrlKey) && !deletion ||
            event.altKey && !event.getModifierState?.("AltGraph")) return;
        if (helperCharacters(event.key).length !== 1 && !["Backspace", "Delete"].includes(event.key)) return;
        this.pending = { id: ++this.serial, code: event.code, key: event.key, repeat: !!event.repeat,
            shift: event.shiftKey, alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey, physical_at_ms: this.clock() };
    }
    pinEnd() {
        if (!this.enabled() || this.composing) return;
        const end = this.input.value.length;
        if (this.input.selectionStart !== end || this.input.selectionEnd !== end) this.input.setSelectionRange(end, end);
    }
    take(event, before, after) {
        const key = this.pending; this.pending = null;
        if (!key || !this.enabled() || !event.isTrusted || event.bookComposition || event.isComposing) return null;
        if (/^delete/u.test(event.inputType || "")) return ["Backspace", "Delete"].includes(key.key) && before !== after ? key : null;
        if (event.inputType !== "insertText" || event.data !== key.key || helperCharacters(event.data).length !== 1) return null;
        return key;
    }
    clear() { this.pending = null; }
    dispose() { this.clear(); this.listeners.splice(0).forEach(remove => remove()); }
}
