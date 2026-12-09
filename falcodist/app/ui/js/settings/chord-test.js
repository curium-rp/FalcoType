// Chord Test (Steno Engine & Layout > Chord Test): a plain notepad with a
// status line under it for the last chord: its outline, translation, the
// dictionary or Lapwing extra that owns it, and the keys pressed.
//
// Who writes the text:
// - Plover (plugin on or off) types into the notepad itself, like any app.
// - The in-app engines (QWERTY, Gemini PR, Plover HID) type nothing, so the
//   notepad writes each translation at the caret, and takes it back when a
//   later stroke absorbs it or an Undo removes it.
// The notepad clears when the modal closes, and with its Reset button.
import { getEngineMode, hasRawStenoStream } from "../steno-app/steno-engine.js";
import { outlineSource } from "../steno-app/steno-dict.js";

const MODE_NAME = { plover: "Plover plugin", keyboard: "QWERTY keyboard", gemini_pr: "Gemini PR", plover_hid: "Plover HID", plover_life: "Plover-life" };
// A word that starts with these joins the text before it without a space.
const JOINS = /^[\s.,!?;:)\]}'’]/u;

let resetPad = () => {};
let syncPad = () => {};
/** Empty the notepad and its status line. */
export function resetChordTest() { resetPad(); }
/** Refresh the mode badge and raw-stream state when the modal or tab opens. */
export function syncChordTest() { syncPad(); }

let initialized = false;
export function initChordTest() {
    if (initialized) return;
    const el = id => document.getElementById(id);
    const input = el("chordTestInput"), mode = el("chordTestMode"), resetBtn = el("chordTestReset");
    const outlineEl = el("chordTestOutline"), wordEl = el("chordTestTranslation"), sourceEl = el("chordTestSource"), keysEl = el("chordTestRawKeys");
    if (!input || !mode || !outlineEl || !wordEl || !sourceEl || !keysEl) return;
    initialized = true;
    const modal = el("layoutSettingsModal"), panel = el("layoutTabViewTheory");
    const isOpen = () => {
        if (!modal || modal.classList.contains("hidden")) return false;
        if (panel && panel.classList.contains("hidden")) return false;
        const arrange = el("dictionaryArrangePanel");
        if (arrange && !arrange.hidden && !arrange.classList.contains("hidden")) return false;
        const focused = document.activeElement;
        if (focused && focused !== input && focused !== document.body &&
            focused.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return false;
        return true;
    };
    let raw = null, current = null;
    // What the notepad itself wrote, newest last: each piece with the translations
    // (seqs) it shows. Valid only while the caret stays where the last write left it.
    let written = [], caret = -1;

    const clearStatus = () => {
        current = null;
        for (const node of [outlineEl, wordEl, sourceEl, keysEl]) node.textContent = "—";
    };
    resetPad = () => { input.value = ""; written = []; caret = -1; clearStatus(); };
    resetBtn?.addEventListener("click", () => { resetPad(); input.focus(); });

    // The notepad writes only for the in-app engines; Plover types for itself.
    const writes = () => raw && getEngineMode() !== "plover";
    const atCaret = () => input.selectionStart === input.selectionEnd && input.selectionStart === caret;
    const insert = text => {
        if (!atCaret()) written = [];
        const at = input.selectionStart, before = input.value.slice(0, at);
        const piece = text && before && !/\s$/u.test(before) && !JOINS.test(text) ? ` ${text}` : text;
        input.setRangeText(piece, at, input.selectionEnd, "end");
        caret = input.selectionStart;
        input.scrollTop = input.scrollHeight;
        return piece;
    };
    // Take back the newest piece, if it still sits right before the caret.
    const takeBack = () => {
        const piece = written.pop();
        if (!piece || !atCaret() || !input.value.slice(0, caret).endsWith(piece.text)) { written = []; return null; }
        input.setRangeText("", caret - piece.text.length, caret, "end");
        caret = input.selectionStart;
        return piece;
    };

    const paintMode = () => {
        const next = hasRawStenoStream();
        if (next !== raw) { raw = next; written = []; clearStatus(); }
        mode.textContent = raw ? `Raw strokes · ${MODE_NAME[getEngineMode()] || getEngineMode()}` : "Text only";
        mode.className = `protocol-status-badge ${raw ? "is-connected" : "is-disconnected"}`;
        mode.title = raw ? "Each chord shows its outline, translation, the dictionary it came from and the keys pressed."
            : "No raw strokes: Plover is typing text without its WebSocket plugin. Text shows here, but outlines, keys, the Helper board, Ruby and stroke stats stay off until the plugin connects.";
        input.placeholder = !raw ? "Write here with Plover… (outlines and keys need its WebSocket plugin)"
            : writes() ? "Chord here: each stroke writes its translation." : "Write here with Plover…";
    };
    syncPad = paintMode;

    // The stroke arrives first; the translation that follows fills the same line.
    const onStroke = event => {
        if (!raw || !isOpen()) return;
        const outline = event.detail?.outline || "", keys = event.detail?.rawKeys || [];
        current = { outline, word: null };
        outlineEl.textContent = outline || "—";
        keysEl.textContent = keys.join(" ") || "none";
        wordEl.textContent = "…"; sourceEl.textContent = "—";
        queueMicrotask(() => {
            if (!isOpen() || current?.outline !== outline || current.word !== null) return;
            current.word = ""; wordEl.textContent = "(nothing)"; sourceEl.textContent = outlineSource(outline) || "untranslated";
        });
    };
    const onWord = event => {
        if (!raw || !isOpen()) return;
        const detail = event.detail || {}, text = detail.command ? "" : String(detail.word || "");
        const entry = detail.outline || current?.outline || "";
        if (current) {
            current.word = text;
            wordEl.textContent = detail.command ? "(command)" : text || (detail.silent ? "(formatting)" : "(nothing)");
            sourceEl.textContent = outlineSource(entry) || "untranslated";
            if (entry !== current.outline) outlineEl.textContent = `${current.outline}  (${entry})`;
        }
        if (!writes()) return;
        // Pieces this translation absorbed come off before it is written.
        const absorbed = new Set(detail.absorbed || []), seqs = new Set([detail.seq, ...absorbed]);
        while (written.length && [...written.at(-1).seqs].some(seq => absorbed.has(seq))) takeBack()?.seqs.forEach(seq => seqs.add(seq));
        const piece = insert(text);
        written.push({ seqs, text: piece });
    };
    const onUndo = event => {
        if (!raw || !isOpen()) return;
        const detail = event.detail || {};
        if (current) { current.word = "(undo)"; wordEl.textContent = "Undo"; sourceEl.textContent = outlineSource(current.outline) || "—"; }
        if (!writes() || !written.at(-1)?.seqs.has(detail.seq)) return;
        const piece = takeBack();
        if (!piece) return;
        // Undoing a translation that absorbed others brings their word back.
        const rest = new Set([...piece.seqs].filter(seq => seq !== detail.seq));
        if (!rest.size || !detail.word) return;
        const restored = insert(String(detail.word));
        written.push({ seqs: rest, text: restored });
    };
    const onText = () => {
        if (raw || !isOpen()) return;
        wordEl.textContent = input.value.trim().split(/\s+/u).at(-1) || "—";
        sourceEl.textContent = "Plover's own dictionaries";
    };
    document.addEventListener("steno-stroke", onStroke);
    document.addEventListener("steno-word", onWord);
    document.addEventListener("steno-undo", onUndo);
    for (const name of ["steno-link-status", "steno-engine-mode-changed"]) document.addEventListener(name, paintMode);
    input.addEventListener("input", onText);
    paintMode();
}
