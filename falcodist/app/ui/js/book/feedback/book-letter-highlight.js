import { skippedWordStates } from "../../shared/word-editing.js";

// Book keeps inline chapter layout; only Practice's theme colors are shared.
const FINISHED = "var(--mt-word-current,var(--text-content))";
export const BOOK_LETTER_CSS = `
    .chapter-text{color:var(--mt-word,var(--text-content))}
    .book-typing-char{color:var(--mt-word,var(--text-content));transition:color 80ms linear}
    .book-fade-off .book-typing-char,.book-repaint .book-typing-char{transition:none}
    .book-typing-char[data-book-highlight="done"],.book-passed-unit,.book-passed-unit .book-typing-char{color:${FINISHED}}
    .book-before-start,.book-before-start .book-typing-char{color:var(--mt-word-done,var(--text-content));text-decoration:line-through}
    .book-typing-char:is([data-book-mark="pending"],[data-book-mark="missed"]){color:color-mix(in srgb,var(--mt-error,#f87171) 55%,transparent)}
    .book-typing-char:is([data-book-mark="wrong"],[data-book-mark="miss"]){color:var(--mt-error,#f87171)}
`;

const fold = char => (char || "").toLowerCase();
const isSpace = char => /\s/u.test(char);

function foldedPrefix({ target, projected }) {
    let size = 0;
    while (size < target.length && size < projected.length && fold(target[size]) === fold(projected[size])) size++;
    return size;
}

// Words the writer has moved on from, each with the output written for it. A word
// is closed once the next word's text matches, by the existing skip comparison.
function closedWords({ target, input, skipped = [], skip_pending: pending = [] }) {
    const word = (start, end, typed) => {
        while (end > start && isSpace(target[end - 1])) end--;
        return { start, end, typed: typed.filter(char => !isSpace(char)) };
    };
    const lastWord = chars => {
        let start = chars.length;
        while (start > 0 && isSpace(chars[start - 1])) start--;
        const end = start;
        while (start > 0 && !isSpace(chars[start - 1])) start--;
        return chars.slice(start, end);
    };
    return [...skipped.map(skip => word(skip.start, skip.end, input.slice(skip.input_start, skip.input_end))),
        ...pending.map(skip => word(skip.start, skip.end, skip.anchor === skip.end ? lastWord(input.slice(0, skip.input_start)) : []))];
}

// QWERTY finishes each correct letter, even inside a word committed with mistakes.
// Steno output is temporary (make -> making), so while a word is open only its
// unbroken matching prefix counts, plus the raw caret's estimate, which is never
// red. Output alone is certain enough for red: a capital that only output can fix
// is dim, and a closed word is compared letter by letter. One raw stroke that
// missed from its first letter was simply the wrong stroke: the whole word is red.
// `miss` ({start, end}, unit positions) is the open word's part a graded wrong
// stroke left unwritten: red at once ("miss", not "wrong": the word isn't closed),
// until Undo or the word closes.
export function bookLetterStates(length, comparison, offset = 0, { inputKind = "steno", caret = null, strokesOn = () => 0, miss = null } = {}) {
    const finished = Array(length).fill(false), marks = Array(length).fill(undefined);
    finished.fill(true, 0, Math.min(offset, length));
    if (inputKind === "qwerty" || inputKind === "steno_text") {
        // A word committed with mistakes is graded as steno grades a closed word: right
        // letters finished, wrong ones red, untyped ones missed. The marks outlast the
        // unit, as steno's do, so a passed sentence keeps them. Simple steno marks
        // nothing in a word still pending (steno-text-match.js).
        const skipped = index => comparison.skipped?.some(skip => index >= skip.start && index < skip.end);
        comparison.cells.forEach((cell, index) => {
            if (cell?.state === "correct") finished[offset + index] = true;
            else if (cell?.state === "skipped" && !cell.pending) marks[offset + index] = "missed";
            else if (cell?.state === "wrong" && skipped(index)) marks[offset + index] = "wrong";
        });
        return { finished, marks };
    }
    const prefix = foldedPrefix(comparison);
    const { target, projected } = comparison;
    // A capital miss needs the whole word written. An untranslated "POE" against
    // "position" only looks like wrong capitals on its first letters.
    const wholeWord = index => {
        let end = index;
        while (end < target.length && !isSpace(target[end])) end++;
        return prefix >= end && (end >= projected.length || isSpace(projected[end]));
    };
    comparison.cells.forEach((cell, index) => {
        if (index >= prefix) return;
        if (cell?.state === "correct") finished[offset + index] = true;
        else if (cell?.state === "wrong" && wholeWord(index)) marks[offset + index] = "pending";
    });
    if (caret?.fill) finished.fill(true, offset + caret.start, offset + caret.index);
    if (miss) for (let index = Math.max(0, miss.start); index < Math.min(length, miss.end); index++) {
        finished[index] = false; marks[index] = "miss";
    }
    for (const { start, end, typed } of closedWords(comparison)) {
        const whole = typed.length && strokesOn(offset + start) === 1 && fold(typed[0]) !== fold(target[start]);
        // Drawn as Practice draws a skipped word (shared/word-editing.js).
        const states = skippedWordStates(end - start, whole ? Infinity : typed.length, at => !whole && (typed[at] === target[start + at] ||
            at === typed.length - 1 && fold(typed[at]) === "y" && fold(target[start + at]) === "i"));
        for (let index = start; index < end; index++) {
            const state = states[index - start];
            finished[offset + index] = state === "done";
            marks[offset + index] = state === "done" ? undefined : state;
        }
    }
    return { finished, marks };
}

export function paintBookLetters(spans, comparison, offset, options) {
    const states = bookLetterStates(spans.length, comparison, offset, options), { finished, marks } = states;
    spans.forEach((span, index) => {
        if (finished[index] !== (span.dataset.bookHighlight === "done")) {
            if (finished[index]) span.dataset.bookHighlight = "done";
            else delete span.dataset.bookHighlight;
        }
        if (span.dataset.bookMark === marks[index]) return;
        if (marks[index]) span.dataset.bookMark = marks[index];
        else delete span.dataset.bookMark;
    });
    return states;
}
