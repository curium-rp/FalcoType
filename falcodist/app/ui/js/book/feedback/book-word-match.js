import { comparePunctuation } from "../../steno/punctuation.js";
import { helperCharacters } from "../../steno/text.js";
import { compareQwertyText } from "../../keyboard/qwerty/match.js";
import { decideSkip } from "../../shared/word-editing.js";
import { compareStenoText } from "./steno-text-match.js";

// Input kinds: "steno" (raw strokes), "qwerty", and "steno_text" (simple steno:
// Plover's typed output without its raw link). The last two line words up by position.
export const wordAligned = kind => kind === "qwerty" || kind === "steno_text";

const words = chars => {
    const result = [];
    for (let start = 0; start < chars.length;) {
        if (/\s/u.test(chars[start])) { start++; continue; }
        let end = start + 1;
        while (end < chars.length && !/\s/u.test(chars[end])) end++;
        result.push({ start, end }); start = end;
    }
    return result;
};

// One-word lookahead, within this Reader target only. Prefer the current word,
// including an unfinished prefix or a case/punctuation-only mistake.
export function compareBookText(source, output, mode = "strict", allowSkipWords = false, inputKind = "steno") {
    if (inputKind === "qwerty") return compareQwertyText(source, output, mode, allowSkipWords);
    if (inputKind === "steno_text") return compareStenoText(source, output, mode);
    const target = Array.isArray(source) ? source : helperCharacters(source);
    const input = Array.isArray(output) ? output : helperCharacters(output);
    if (!allowSkipWords) return { ...comparePunctuation(target, input, mode), skipped: [], skip_pending: [] };
    const expected = words(target), actual = words(input), skipped = [], skipPending = [];
    if (actual[0]?.start || actual.some((word, i) => i && input.slice(actual[i - 1].end, word.start).join("") !== " "))
        return { ...comparePunctuation(target, input, mode), skipped, skip_pending: skipPending };
    const text = (chars, word) => chars.slice(word.start, word.end);
    const matches = (a, b) => {
        const comparison = comparePunctuation(text(target, a), text(input, b), mode);
        return { complete: comparison.complete, prefix: comparison.clean.every(Boolean) };
    };
    // The skip rule itself is shared with Practice (shared/word-editing.js).
    for (let i = 0, j = 0; i < expected.length && j < actual.length;) {
        const own = matches(expected[i], actual[j]);
        if (own.complete) { i++; j++; continue; }
        const next = expected[i + 1];
        if (!next) break;
        const decision = decideSkip({ current: text(target, expected[i]).join(""), attempt: text(input, actual[j]).join(""),
            closed: actual[j].end < input.length, own, same: matches(next, actual[j]),
            after: actual[j + 1] ? matches(next, actual[j + 1]) : null });
        if (decision?.skip === "before") {
            skipped.push({ start: expected[i].start, end: next.start, input_start: actual[j].start, input_end: actual[j].start });
            i++;
        } else if (decision?.skip === "with") {
            skipped.push({ start: expected[i].start, end: next.start, input_start: actual[j].start, input_end: actual[j + 1].start });
            i++; j++;
        } else {
            const candidate = decision?.pending === "attempt" ? actual[j] : decision?.pending === "following" ? actual[j + 1] : null;
            if (candidate) skipPending.push({ start: expected[i].start, end: next.start,
                input_start: candidate.start, input_end: candidate.end, anchor: candidate === actual[j] ? expected[i].start : next.start });
            break;
        }
    }
    if (!skipped.length) return { ...comparePunctuation(target, input, mode), skipped, skip_pending: skipPending };
    return { ...projectBookInput(target, input, mode, skipped), skip_pending: skipPending };
}

export function projectBookInput(target, input, mode, skipped) {
    // Projection is display/alignment data only. The input and journal retain
    // exactly what was typed; omitted text never earns characters or attempts.
    const virtual = [], starts = [], ends = [], synthetic = [];
    let cursor = 0;
    const append = end => {
        for (; cursor < end; cursor++) {
            virtual.push(input[cursor]); starts.push(cursor); ends.push(cursor + 1); synthetic.push(false);
        }
    };
    for (const skip of skipped) {
        append(Math.min(skip.input_start, input.length));
        for (const char of target.slice(skip.start, skip.end)) {
            virtual.push(char); starts.push(skip.input_start); ends.push(skip.input_end); synthetic.push(true);
        }
        cursor = Math.min(skip.input_end, input.length);
    }
    append(input.length);
    const comparison = comparePunctuation(target, virtual, mode);
    const clean = Array(input.length).fill(false), inputToSource = Array(input.length + 1).fill(0);
    for (let i = 0; i < virtual.length; i++) if (!synthetic[i]) {
        clean[starts[i]] = comparison.clean[i];
        inputToSource[starts[i]] = comparison.inputToSource[i];
        inputToSource[ends[i]] = comparison.inputToSource[i + 1];
    }
    for (const skip of skipped) for (let i = skip.input_start; i < Math.min(skip.input_end, input.length); i++) {
        inputToSource[i] = skip.start;
        if (/\s/u.test(input[i])) clean[i] = true;
    }
    return { ...comparison, input, clean, inputToSource, skipped, skip_pending: [],
        sourceToInput: comparison.sourceToInput.map(index => starts[index] ?? input.length),
        cells: comparison.cells.map((cell, index) => ({ ...cell,
            ...(skipped.some(skip => index >= skip.start && index < skip.end) ? { state: "skipped", text: target[index] } : {}),
            input_start: starts[cell.input_start] ?? input.length,
            input_end: ends[cell.input_end - 1] ?? input.length,
        })) };
}
