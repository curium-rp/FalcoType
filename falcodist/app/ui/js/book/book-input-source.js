// The first observed input source belongs to the whole explicit Book run.
// Paste/IME without physical evidence cannot choose or change its category.
export class BookRunInputSource {
    constructor() { this.reset(); }
    // The user's manual Steno/QWERTY switch chooses the run's source.
    reset(preference = "steno") { this.value = "unknown"; this.route = "unknown"; this.locked = false; this.configure(preference); }
    configure(preference) { if (!this.locked) this.preference = preference === "qwerty" ? "qwerty" : "steno"; }
    get mode() { return this.route !== "unknown" ? this.route : this.preference; }
    accepts(source) { return source === "unknown" || source === this.mode; }
    lock(route) { if (!this.locked) { this.route = route; this.locked = true; } }
    accept(source) {
        if (!this.accepts(source)) return false;
        if (source === "steno" || source === "qwerty") { this.value = source; this.lock(source); }
        return true;
    }
}

export function bookEventSource(event) {
    if (event.kind === "stroke" || event.bookSteno) return "steno";
    if (event.bookComposition || event.composition || /Paste|Drop|Composition|Replacement|history/i.test(event.inputType || "")) return "unknown";
    return ["steno", "qwerty"].includes(event.source) ? event.source : "unknown";
}
