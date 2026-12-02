import { comparePunctuation } from "../../steno/punctuation.js";
import { helperCharacters } from "../../steno/text.js";

// Space commits one word. There is no dictionary lookahead or inference from
// the next word: literal input and canonical book offsets remain separate.
export function compareQwertyText(source, output, mode = "strict", allowSkip = false) {
    const target = Array.isArray(source) ? source : helperCharacters(source);
    const input = Array.isArray(output) ? output : helperCharacters(output);
    const result = { target, input, projected: [], cells: [], clean: Array(input.length).fill(false),
        inputToSource: [0], sourceToInput: [0], skipped: [], skip_pending: [], extras: [],
        prefix: 0, resume_offset: 0, pending: false, complete: false, ambiguous: false, blocked: false };
    let s = 0, at = 0;
    while (at < input.length && s < target.length) {
        let end = s, stop = at;
        while (end < target.length && !/\s/u.test(target[end])) end++;
        while (stop < input.length && !/\s/u.test(input[stop])) stop++;
        const part = comparePunctuation(target.slice(s, end), input.slice(at, stop), mode);
        // Like Monkeytype, Space on a word with nothing typed is ignored, so a
        // doubled Space can never skip a word.
        const closed = stop < input.length, commit = closed && (part.complete || allowSkip && stop > at);
        if (closed && !commit) result.blocked = true;
        const count = commit ? end - s : Math.min(end - s, part.cells.length);
        for (let k = 0; k < count; k++) {
            const cell = part.cells[k];
            result.cells[s + k] = cell ? { ...cell, input_start: at + cell.input_start, input_end: at + cell.input_end } :
                { text: target[s + k], state: "skipped", input_start: stop, input_end: stop };
            result.projected[s + k] = part.projected[k] ?? target[s + k];
            result.sourceToInput[s + k] = at + (part.sourceToInput[k] ?? stop - at);
        }
        for (let k = 0; k < stop - at; k++) {
            result.clean[at + k] = !!part.clean[k];
            result.inputToSource[at + k] = s + Math.min(end - s, part.inputToSource[k] ?? end - s);
        }
        result.inputToSource[stop] = s + Math.min(end - s, part.projected.length);
        result.sourceToInput[end] = stop;
        const extraStart = part.sourceToInput[end - s] ?? stop - at;
        if (extraStart < stop - at) {
            const text = input.slice(at + extraStart, stop).join("");
            result.extras.push({ at: end, text });
            if (result.cells[end - 1]) result.cells[end - 1].extra = text;
        }
        result.pending = part.pending; result.ambiguous = part.ambiguous;
        if (!commit) {
            result.prefix = s + part.prefix;
            // Matched source letters do not finish a word with literal extras.
            // Continuation repeats this whole word until it is correct or an
            // allowed Space explicitly commits it.
            result.resume_offset = part.complete ? Math.min(target.length, end + 1) : s;
            result.complete = end === target.length && part.complete && stop === input.length;
            if (closed) {
                // Defensive input fallback: a rejected separator never advances.
                result.complete = false;
            }
            return result;
        }
        const next = end < target.length ? end + 1 : end;
        if (!part.complete) result.skipped.push({ start: s, end: next, input_start: at, input_end: stop + 1 });
        result.clean[stop] = true;
        result.inputToSource[stop] = end; result.inputToSource[stop + 1] = next;
        if (end < target.length) {
            result.cells[end] = { text: target[end], state: "correct", input_start: stop, input_end: stop + 1 };
            result.projected[end] = target[end]; result.sourceToInput[end] = stop;
        }
        result.sourceToInput[next] = stop + 1;
        s = next; at = stop + 1; result.prefix = s;
        result.resume_offset = s;
        result.pending = result.ambiguous = false;
        result.complete = s === target.length && at === input.length;
    }
    if (at < input.length) result.blocked = true;
    return result;
}

// Additional letters stay beside their word, without altering source spans.
export function paintQwertyExtras(host, spans, comparison, offset = 0) {
    const positions = new Map();
    if (!host?.querySelectorAll) return positions;
    host.querySelectorAll("[data-qwerty-extra]").forEach(node => node.remove());
    for (const extra of comparison.extras || []) {
        const anchor = spans[offset + extra.at - 1]; if (!anchor) continue;
        const node = anchor.ownerDocument.createElement("span");
        node.className = "book-qwerty-extra"; node.dataset.qwertyExtra = ""; node.dataset.bookAnnotation = "";
        node.textContent = extra.text; anchor.after(node);
        positions.set(offset + extra.at, node);
    }
    return positions;
}

// A collapsed range follows the last wrapped line, unlike the bounding box of
// the entire extra span. This is an insertion point, not another source slot.
export function qwertyExtraCaret(node) {
    if (!node?.isConnected || !node.textContent) return null;
    const range = node.ownerDocument.createRange();
    range.selectNodeContents(node.lastChild); range.collapse(false);
    return range.getBoundingClientRect();
}
