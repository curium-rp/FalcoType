import { characters } from "../book-typing-run.js";
import { compareBookText } from "../feedback/book-word-match.js";
import { paintQwertyExtras } from "../../keyboard/qwerty/match.js";

// Literal text feedback only. This path never constructs stroke annotations,
// consults dictionaries, or grades physical keys.
export function paintQwertyReplay(unit, spans, { current, feedback = [] }) {
    const { target, typed } = current;
    const comparison = compareBookText(characters(target.text).slice(target.offset), typed, target.settings?.punctuation_mode, target.settings?.allow_skip_words === true, current.edit?.input_kind || "qwerty");
    const chars = comparison.projected;
    spans.forEach((span, index) => {
        const cell = comparison.cells[index - target.offset];
        const settled = !!cell && !cell.pending;
        span.classList.toggle("is-skipped", settled && cell.state === "skipped");
        if (settled && cell.state === "wrong") span.dataset.bookInput = cell.text;
        if (feedback.some(word => index >= word.start && index < word.end)) span.classList.add("book-replay-error-dim");
    });
    paintQwertyExtras(unit, spans, comparison, target.offset);
    const extra = comparison.extras ? "" : chars.slice(spans.length - target.offset).join("");
    if (extra) {
        const node = document.createElement("span"); node.className = "book-replay-extra";
        node.dataset.bookAnnotation = ""; node.textContent = extra; unit.append(node);
    }
}
