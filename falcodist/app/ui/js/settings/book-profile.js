import { getZone } from "../core/settings-zones.js";

// Book's display as one read-only view: book.text, book.display, book.board and
// book.feedback under their own key names, Book's drawer display rows, the
// shared outline preference, and the Reader's paragraph settings. The Helper
// keeps its own option names (helper_*), filled here at the boundary.
// "book-display-change" fires whenever any of these change.
const BOOK_ZONES = new Set(["book.text", "book.display", "book.board", "book.feedback", "book.drawer", "app.steno_layout"]);
const READER_DEFAULTS = Object.freeze({ paragraph_spacing: 1.1, text_align: "justify", text_indent: true,
    text_indent_size: 1.1, indent_mode: "follow", h1_align: "center", h2_align: "left", h3_align: "left" });
let reader = null;

const announce = (source = "local") => document.dispatchEvent(new CustomEvent("book-display-change", {
    detail: { profile: "book", source, settings: getBookDisplaySettings() },
}));

export function getBookDisplaySettings() {
    const feedback = getZone("book.feedback");
    const { phrase_briefs, cursor_style, cursor_smooth, cursor_blink } = getZone("book.drawer");
    const outline = getZone("app.steno_layout").outline_preference;
    return { ...READER_DEFAULTS, ...reader?.settings,
        ...getZone("book.text"), ...getZone("book.display"), ...getZone("book.board"), ...feedback,
        phrase_briefs, cursor_style, cursor_smooth, cursor_blink, outline_preference: outline,
        helper_timing: feedback.hints, helper_delay_ms: feedback.hint_delay_ms, helper_presentation: feedback.diagram,
        helper_ruby: feedback.ruby_highlight,
        helper_preference: outline, helper_phrase_mode: phrase_briefs };
}

export function clearReaderDisplay() { reader = null; announce("reader"); }
export function applyReaderDisplay(snapshot) {
    const fields = ["paragraph_spacing", "text_align", "text_indent", "indent_mode", "h1_align", "h2_align", "h3_align"];
    const s = snapshot?.settings;
    const alignment = (value, justify = false) => ["left", "center", "right", ...(justify ? ["justify"] : [])].includes(value);
    if (!/^[a-f0-9]{64}$/.test(snapshot?.revision) || !s || Object.keys(s).some(key => !fields.includes(key) && key !== "text_indent_size") ||
        fields.some(key => !(key in s)) || !Number.isFinite(s.paragraph_spacing) || s.paragraph_spacing < 0 || s.paragraph_spacing > 2 ||
        ("text_indent_size" in s && (!Number.isFinite(s.text_indent_size) || s.text_indent_size < 0 || s.text_indent_size > 4)) ||
        !alignment(s.text_align, true) || typeof s.text_indent !== "boolean" || !["follow", "all"].includes(s.indent_mode) ||
        ![s.h1_align, s.h2_align, s.h3_align].every(value => alignment(value))) throw new Error("Reader display settings are invalid.");
    if (reader?.revision === snapshot.revision) return;
    reader = { revision: snapshot.revision, settings: { text_indent_size: 1.1, ...s } };
    announce("reader");
}

if (typeof document !== "undefined") {
    document.addEventListener("settings-change", event => { if (BOOK_ZONES.has(event.detail.zone)) announce(); });
    document.addEventListener("custom-steno-layout-changed", () => announce("layout"));
}
