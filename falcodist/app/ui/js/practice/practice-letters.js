import { TextCursor, textCursorCss } from "../core/text-cursor.js";
import { helperCharacters } from "../steno/text.js";
import { missRange } from "../caret/stroke-caret.js";
import { skippedWordStates } from "../shared/word-editing.js";

// A word missed only by a capital can still be fixed by a stroke: dim it until moving on.
function capitalMiss(chars, output, equal) {
    const actual = helperCharacters(output || "");
    return actual.length === chars.length && actual.some((char, index) => !equal(char, chars[index])) &&
        actual.every((char, index) => char.toLowerCase() === chars[index].toLowerCase()) ? actual : null;
}

// `split` compares the whole expected text, including any space padding that
// Practice's space setting adds around the phrase. Padding is never drawn.
// Typed text is graded per position, like Monkeytype. Accepted strokes finish the
// letters up to `written`, their caret. A misstroke reddens what they left unwritten
// ("miss"), whatever Ruby shows; a capital one stroke can fix is only dim.
export function practiceLetters(phrase, split, { equal, written = 0, miss = null }) {
    const expected = split.matchedExpected + split.unmatchedExpected;
    const matched = split.matchedExpected.length, typed = split.unmatchedActual;
    const lead = expected.length > phrase.length && expected.startsWith(" ") ? 1 : 0;
    const chars = helperCharacters(phrase);
    const capital = capitalMiss(chars, miss?.output, equal);
    if (capital) return chars.map((char, index) => ({ char, state: equal(char, capital[index]) ? "done" : "pending" }));
    const red = miss && missRange({ start: 0, end: chars.length, caret: written, letter: miss.letter });
    let at = lead;
    return chars.map((char, index) => {
        const start = at, actual = typed.slice(start - matched, start - matched + char.length);
        at += char.length;
        if (start < matched || index < written) return { char, state: "done" };
        if (red && index >= red.from && index < red.to) return { char, state: "miss" };
        if (!actual) return { char, state: "waiting" };
        return { char, state: equal(char, actual) ? "done" : "wrong" };
    });
}

// A word left behind unfinished, drawn as Book draws one (shared/word-editing.js):
// what was written stays finished, a wrong letter is red, an untyped one missed.
export function skippedLetters(phrase, { equal, typed = "", written = 0, miss = null }) {
    const chars = helperCharacters(phrase);
    const actual = helperCharacters(typed || (capitalMiss(chars, miss?.output, equal) ? miss.output : ""));
    const states = skippedWordStates(chars.length, actual.length, index => equal(chars[index], actual[index]),
        actual.length ? 0 : written);
    return chars.map((char, index) => ({ char, state: states[index] }));
}

// The caret stands right after the last letter reached. A missed one was not.
export function practiceCaretIndex(letters) {
    return letters.filter(letter => letter.state !== "waiting" && letter.state !== "miss").length;
}

export function fillPracticeLetters(parent, letters) {
    for (const { char, state } of letters) {
        const span = document.createElement("span");
        span.className = "mt-letter"; span.textContent = char;
        if (state !== "waiting") span.dataset.state = state;
        parent.append(span);
    }
}

// Same word, same letters: repaint only the ones that changed, so each can fade.
export function updatePracticeLetters(word, letters) {
    const spans = word.querySelectorAll(".mt-letter");
    if (spans.length !== letters.length) return false;
    letters.forEach(({ state }, index) => {
        const span = spans[index], next = state === "waiting" ? undefined : state;
        if (span.dataset.state === next) return;
        if (next) span.dataset.state = next;
        else delete span.dataset.state;
    });
    return true;
}

// One overlay caret that outlives every word redraw, so it can always glide.
export class PracticeCaret {
    constructor(canvas) {
        this.canvas = canvas;
        const style = document.createElement("style");
        style.textContent = `${textCursorCss("practice-caret")}
            .practice-caret{z-index:3}.practice-caret[data-style="block"]{z-index:1}`;
        document.head.append(style);
        const element = document.createElement("span");
        element.className = "practice-caret";
        canvas.append(element);
        this.cursor = new TextCursor(element);
    }
    hide(settings) { this.cursor.move(null, settings, { visible: false }); }
    // Measures the letter it stands before, or the end of the last one.
    place(host, word, index, settings, { inset = 0, ...options } = {}) {
        const letters = word?.querySelectorAll(".mt-letter") || [], letter = letters[index] || letters[letters.length - 1];
        const box = (letter || host).getBoundingClientRect(), frame = this.canvas.getBoundingClientRect();
        const style = getComputedStyle(letter || host), fontSize = parseFloat(style.fontSize);
        const empty = !letter, top = empty ? box.top + parseFloat(style.paddingTop) : box.top;
        const left = letter && !letters[index] ? box.right : box.left;
        this.cursor.move({ left: left - frame.left, top: top - frame.top, width: (!empty && box.width) || fontSize / 3,
            height: empty ? fontSize * 1.2 : box.height, fontSize, inset }, settings, options);
    }
    activity() { this.cursor.activity(); }
}
