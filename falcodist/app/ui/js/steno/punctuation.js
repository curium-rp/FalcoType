// Pure opt-in equivalence. Source graphemes and physical output stay separate.
import { helperCharacters } from "./text.js";

const families = new Map([
    ...["(", "[", "{"].map(mark => [mark, "("]),
    ...[")", "]", "}"].map(mark => [mark, ")"]),
    ...['"', "“", "”", "`"].map(mark => [mark, '"']),
    ...["'", "‘", "’"].map(mark => [mark, "'"]),
    ...["-", "–", "—"].map(mark => [mark, "—"]),
]);
// An apostrophe inside a word (I’ve, don’t, rock’s) is one mark in every mode,
// Strict too: dictionaries and keyboards write ', books print ’. Only one with a
// letter on each side counts; at a word's edge (’tis, goin’) it may be a quote.
const APOSTROPHES = new Set(["'", "’"]);
const inWord = (chars, at) => APOSTROPHES.has(chars[at]) && /\p{L}/u.test(chars[at - 1] || "") && /\p{L}/u.test(chars[at + 1] || "");
// Typographic stand-ins no keyboard or dictionary writes: one mark in every mode.
// Books set fractions with a fraction slash (1⁄500); the writer strokes /.
const ALWAYS = new Map([["⁄", "/"], ["∕", "/"]]);
// A Latin letter with accents is its plain letter in every mode, Strict too:
// books print vice versâ, dictionaries write vice versa. Latin only; marks in
// other scripts are vowels (कि is not क).
const ACCENTED = /^\p{Script=Latin}\p{M}+$/u;
// Comparison reads one past the source's end when output runs longer (a typed
// -- after the last mark); that slot has no mark.
function plain(mark) {
    if (mark === undefined) return mark;
    const always = ALWAYS.get(mark);
    if (always) return always;
    const parts = mark.normalize("NFD");
    return ACCENTED.test(parts) ? parts.replace(/\p{M}+/gu, "") : mark;
}
function token(chars, at) {
    if (chars[at] === "." && chars[at + 1] === "." && chars[at + 2] === ".") return { key: "…", size: 3 };
    if (chars[at] === "-" && chars[at + 1] === "-") return { key: "—", size: 2 };
    // Backticks are quotation alternatives, never apostrophes inside a word.
    const internal = chars[at] === "`" && /[\p{L}\p{N}]/u.test(chars[at - 1] || "") && /[\p{L}\p{N}]/u.test(chars[at + 1] || "");
    return { key: internal ? "`" : families.get(chars[at]) || plain(chars[at]), size: 1, apostrophe: inWord(chars, at) };
}
function strictToken(chars, at) {
    const apostrophe = inWord(chars, at);
    return { key: apostrophe ? "'" : plain(chars[at]), size: 1, apostrophe };
}
const reader = mode => mode === "auto" ? token : strictToken;
export const punctuationTokenSize = (chars, at) => token(chars, at).size;
export function punctuationKey(text, mode = "strict") {
    // Every Strict fold (’, ⁄, accents) is outside ASCII.
    if (mode !== "auto" && /^\p{ASCII}*$/u.test(String(text))) return String(text);
    const chars = helperCharacters(text), read = reader(mode), result = [];
    for (let i = 0; i < chars.length;) { const part = read(chars, i); result.push(part.key); i += part.size; }
    return result.join("");
}

/** Map literal output onto immutable source slots, including 1:many marks.
 * `projected` is for comparison/ownership only; cells retain actual display.
 * No edit, decoder, dictionary or DOM state belongs to this module. */
export function comparePunctuation(source, output, mode = "strict") {
    const target = Array.isArray(source) ? source : helperCharacters(source);
    const input = Array.isArray(output) ? output : helperCharacters(output);
    const projected = [], cells = [], clean = [], inputToSource = [0], sourceToInput = [0];
    let i = 0, j = 0, prefix = 0, matching = true, pending = false;
    const read = reader(mode);
    while (j < input.length) {
        const a = read(target, i), b = read(input, j);
        const partial = mode === "auto" && a.key === "…" && /^\.{1,2}$/u.test(input.slice(j).join(""));
        // The source decides: the last mark typed has no letter after it yet,
        // so an in-word apostrophe of the source takes either mark there.
        const equal = i < target.length && (a.key === b.key || a.apostrophe && APOSTROPHES.has(input[j]));
        const sourceSize = equal ? a.size : 1, inputSize = partial ? input.length - j : equal ? b.size : 1;
        const end = Math.min(target.length, i + sourceSize), text = input.slice(j, j + inputSize).join("");
        for (let k = 0; k < inputSize; k++) { clean[j + k] = equal || partial; inputToSource[j + k] = i; }
        if (partial) {
            // Pending output owns the entire token for display, even though it
            // earns no completed source slots until the final period arrives.
            for (let k = 0; k < a.size; k++)
                cells[i + k] = { text: k ? "" : text, state: "partial", input_start: j, input_end: j + inputSize };
            pending = true; j += inputSize; inputToSource[j] = i; break;
        }
        for (let k = 0; k < sourceSize; k++) {
            cells[i + k] = { text: k ? "" : text, state: equal ? "correct" : "wrong", input_start: j, input_end: j + inputSize };
            projected.push(equal ? target[i + k] : input[j]);
            sourceToInput[i + k] = j;
        }
        i += sourceSize; j += inputSize; inputToSource[j] = i; sourceToInput[i] = j;
        if (!equal) matching = false;
        if (matching) prefix = end;
    }
    return { target, input, projected, cells, clean, inputToSource, sourceToInput, prefix, pending,
        complete: !!target.length && matching && !pending && i === target.length && j === input.length,
        // Allow a second hyphen to arrive before auto-enter leaves this target.
        ambiguous: mode === "auto" && matching && i === target.length && input.at(-1) === "-" && input.at(-2) !== "-" };
}
/** Whether `output` is a clean start of `source` under the punctuation mode. */
export const punctuationPrefix = (source, output, mode = "strict") => comparePunctuation(source, output, mode).clean.every(Boolean);
