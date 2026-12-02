// Standalone Ruby entry: import-safe without DOM, app settings or dictionaries.
// One look for every host: hands grouped, earlier strokes dim, the latest lit. Hosts
// only place it. It shows what was pressed and never adds an expected key.
import { strokeColIndices, VOWEL_COLS, RIGHT_COLS } from "./stroke-geometry.js";
import { parseStrokeKeys } from "./keys.js";
export { RubyFeedback } from "./ruby-feedback.js";

const WRONG = "var(--ruby-wrong,var(--tape-extra,var(--mt-error,#f87171)))";
// A host colors it with --ruby-wrong; otherwise it follows the theme's tape color.
export const RUBY_CSS = `
    .ruby-feedback{display:inline-flex;align-items:baseline;white-space:pre;font-weight:700;letter-spacing:.03em}
    .ruby-feedback[hidden]{display:none}
    .ruby-feedback .ruby-stroke,.ruby-feedback .ruby-hand-group{display:inline-flex;align-items:baseline}
    .ruby-feedback .ruby-hand-group + .ruby-hand-group{margin-inline-start:.15em}
    .ruby-feedback .ruby-stroke-sep{margin:0 .2em;color:var(--text-muted,currentColor);opacity:.45;font-weight:500}
    .ruby-feedback .ruby-stroke.is-prior{color:var(--text-muted,currentColor);opacity:.5;filter:grayscale(.5)}
    .ruby-feedback .tape-key{color:inherit}
    .ruby-feedback .is-partial-key{color:color-mix(in srgb,${WRONG} 60%,transparent)}
    .ruby-feedback .tape-key.is-extra,.ruby-feedback .is-atomic-miss{color:${WRONG}}
    .ruby-feedback .tape-key.is-extra{text-shadow:0 0 4px var(--tape-extra-shadow,rgba(248,113,113,.4))}
    .ruby-feedback .ruby-command-note{font-size:.75em;font-weight:500;opacity:.7;margin-inline-start:.35em;align-self:center;white-space:nowrap}
    .ruby-feedback .ruby-command-note.is-dim{opacity:.45;font-weight:400}
`;

const bankOf = column => column === 0 ? "number" : column < VOWEL_COLS.A ? "left" : column < RIGHT_COLS.F ? "vowel" : "right";

// A stroke's literal characters with the column each one presses, or null for text
// that is no chord. Valid keys are ordered even when the bank hyphen is left out
// (KRT is KR-T), so their order gives the column without changing the text.
function literalKeys(text) {
    if (text !== text.toUpperCase() || !parseStrokeKeys(text)) return null;
    const columns = [...strokeColIndices(text)].filter(column => column !== 0).sort((a, b) => a - b);
    const keys = [];
    let index = 0;
    for (const char of text) keys.push({ char, column: char === "-" ? null : char === "#" ? 0 : columns[index++] });
    return index === columns.length ? keys : null;
}

/** One stroke as typed. A miss reddens the keys `expected` lacks; with no wrong key
 * (only missing ones) the stroke is soft red; with nothing to compare it is all red.
 * An atomic stroke (command, symbol) is never split into keys. */
export function renderRubyStroke(stroke, expected = "", isMiss = false, atomic = false, document = globalThis.document) {
    const span = document.createElement("span"); span.className = "ruby-stroke";
    const text = String(stroke || ""), keys = atomic ? null : literalKeys(text);
    const want = isMiss && keys && expected && parseStrokeKeys(expected) ? strokeColIndices(expected) : null;
    if (isMiss && !want) span.classList.add(atomic && expected === text ? "is-partial-key" : "is-atomic-miss");
    if (!keys) { span.textContent = text; return span; }
    let group = null, bank = null, extra = false;
    for (const { char, column } of keys) {
        const next = column === null ? "right" : bankOf(column);
        if (next !== bank) {
            bank = next;
            group = document.createElement("span"); group.className = "ruby-hand-group";
            span.append(group);
        }
        const wrong = !!want && column !== null && (!want.has(column) || /[0-9]/u.test(char) && !want.has(0));
        extra ||= wrong;
        const key = document.createElement("span"); key.className = wrong ? "tape-key is-extra" : "tape-key"; key.textContent = char;
        group.append(key);
    }
    if (want && !extra) span.classList.add("is-partial-key");
    return span;
}

// An annotation contains only actual input. Neutral mode deliberately renders
// only the latest item without a comparison.
export function renderRubyAnnotation(host, annotation, { mode = "feedback", document = globalThis.document } = {}) {
    if (!["neutral", "feedback"].includes(mode)) throw new RangeError("Ruby mode must be neutral or feedback");
    host.classList.remove("is-command");
    host.classList.add("ruby-feedback");
    if (annotation?.command) host.classList.add("is-command");
    host.hidden = !annotation;
    host.replaceChildren();
    if (!annotation) return host;
    const strokes = mode === "neutral" ? annotation.strokes.slice(-1) : annotation.strokes;
    strokes.forEach((stroke, index) => {
        if (index) {
            const separator = document.createElement("span"); separator.className = "ruby-stroke-sep"; separator.textContent = "/";
            host.append(separator);
        }
        const state = mode === "feedback" ? stroke.state || "neutral" : "neutral";
        const span = renderRubyStroke(stroke.text, stroke.expected, state === "mistake", stroke.atomic, document);
        span.classList.add(state);
        // Waiting commands stand side by side; in an outline only the latest stroke is lit.
        // A miss keeps its red wherever it is.
        if (index === strokes.length - 1) span.classList.add("is-latest");
        else if (state !== "mistake" && !stroke.atomic) span.classList.add("is-prior");
        host.append(span);
        // What a command does, from its dictionary entry (steno/command-notes.js).
        if (stroke.note) {
            // A mark's capital (TP-PL Cap next) is a side effect of typing the mark: dimmer.
            const note = document.createElement("span"); note.className = stroke.dim ? "ruby-command-note is-dim" : "ruby-command-note"; note.textContent = stroke.note;
            host.append(note);
        }
    });
    return host;
}
