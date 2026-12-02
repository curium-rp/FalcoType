// Standalone options remain independent of app storage; in the app, Book's
// view (settings/book-profile.js) fills them.
const BOOK_HELPER_DEFAULTS = Object.freeze({ helper_timing: "off", helper_delay_ms: 1000, helper_preference: "short",
    helper_presentation: "diagram", helper_ruby: true, helper_alternatives: true, helper_y: 85, helper_phrase_mode: "prefer" });
export function helperSettings(values = {}) {
    const mode = "helper_timing" in values ? values.helper_timing : BOOK_HELPER_DEFAULTS.helper_timing;
    const delay = "helper_delay_ms" in values ? values.helper_delay_ms : BOOK_HELPER_DEFAULTS.helper_delay_ms;
    if (!["off", "instant", "on-error", "only-error", "delay"].includes(mode) || !Number.isFinite(delay) || delay < 0 || delay > 60000)
        throw new RangeError("Helper timing must be Off, On, On error, Only error or Delay, with 0–60000 milliseconds");
    if ("helper_preference" in values && !["short", "long"].includes(values.helper_preference)) throw new RangeError("Helper preference must be Short or Long");
    if ("helper_phrase_mode" in values && !["auto", "prefer"].includes(values.helper_phrase_mode)) throw new RangeError("Phrase briefs must be Auto or Prefer phrase briefs");
    const settings = { ...BOOK_HELPER_DEFAULTS, ...Object.fromEntries(Object.keys(BOOK_HELPER_DEFAULTS).filter(key => key in values).map(key => [key, values[key]])), helper_timing: mode, helper_delay_ms: delay };
    if (!["diagram", "text", "off"].includes(settings.helper_presentation)) throw new RangeError("Helper presentation must be Diagram, Text or Off");
    for (const key of ["helper_ruby", "helper_alternatives"]) if (typeof settings[key] !== "boolean") throw new TypeError("Helper visibility must be a boolean");
    if (!Number.isFinite(settings.helper_y) || settings.helper_y < 0 || settings.helper_y > 100) throw new RangeError("Helper position must be from 0 to 100 percent");
    return settings;
}
