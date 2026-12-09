// Standalone Ruby entry: import-safe without DOM, app settings or dictionaries.
// One look for every host: compact strokes, earlier strokes dim, the latest lit.
// Hosts only place it. It shows what was pressed and never adds an expected key.
import { strokeColIndices, RIGHT_COLS } from "./stroke-geometry.js";
import { parseStrokeKeys } from "./keys.js";
export { RubyFeedback } from "./ruby-feedback.js";

const WRONG = "var(--ruby-wrong,var(--tape-extra,var(--mt-error,#f87171)))";
// A host colors it with --ruby-wrong; otherwise it follows the theme's tape color.
export const RUBY_CSS = `
    .ruby-feedback{display:inline-flex;align-items:baseline;white-space:pre;font-weight:700;letter-spacing:.03em;font-variant-numeric:lining-nums}
    .ruby-feedback[hidden]{display:none}
    .ruby-feedback .ruby-stroke{display:inline-flex;align-items:baseline}
    .ruby-feedback .ruby-stroke-sep{margin:0 .12em;color:var(--text-muted,currentColor);opacity:.45;font-weight:500}
    .ruby-feedback .ruby-stroke.is-prior{color:var(--text-muted,currentColor);opacity:.5;filter:grayscale(.5)}
    .ruby-feedback .ruby-key,.ruby-feedback .ruby-stroke.is-plain{color:color-mix(in srgb,currentColor 80%,transparent)}
    .ruby-feedback .ruby-key.is-dim,.ruby-feedback .ruby-stroke.is-incomplete{color:color-mix(in srgb,currentColor 48%,transparent)}
    .ruby-feedback .ruby-key.is-wrong,.ruby-feedback .ruby-stroke.is-atomic-miss{color:${WRONG}}
    .ruby-feedback .ruby-key.is-wrong{text-shadow:0 0 4px var(--tape-extra-shadow,rgba(248,113,113,.4))}
    .ruby-feedback .ruby-command-note{font-size:.75em;font-weight:500;opacity:.7;margin-inline-start:.35em;align-self:center;white-space:nowrap}
    .ruby-feedback .ruby-command-note.is-dim{opacity:.45;font-weight:400}
`;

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

/** One stroke as typed. A miss reddens only keys `expected` lacks and dims valid
 * keys to neutral (including a chord with only missing keys); with nothing to
 * compare it is all red. An atomic stroke (command, symbol) is never split. */
export function renderRubyStroke(stroke, expected = "", isMiss = false, atomic = false, document = globalThis.document) {
    const span = document.createElement("span"); span.className = "ruby-stroke";
    const text = String(stroke || ""), keys = atomic ? null : literalKeys(text);
    const want = isMiss && keys && expected && parseStrokeKeys(expected) ? strokeColIndices(expected) : null;
    if (isMiss && !want) span.classList.add(atomic && expected === text ? "is-incomplete" : "is-atomic-miss");
    if (!keys) {
        if (!isMiss) span.classList.add("is-plain");
        span.textContent = text;
        return span;
    }
    const isWrongKey = ({ char, column }) => !!want && column !== null && (!want.has(column) || /[0-9]/u.test(char) && !want.has(0));
    // A bank hyphen follows the right-hand keys beside it: red only if all of them are wrong.
    const rightKeys = want ? keys.filter(item => item.column !== null && item.column >= RIGHT_COLS.F) : [];
    const wrongHyphen = rightKeys.length > 0 && rightKeys.every(isWrongKey);
    for (const item of keys) {
        const wrong = item.column === null ? wrongHyphen : isWrongKey(item);
        const key = document.createElement("span");
        key.className = wrong ? "ruby-key is-wrong" : want ? "ruby-key is-dim" : "ruby-key";
        key.textContent = item.char;
        span.append(key);
    }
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
