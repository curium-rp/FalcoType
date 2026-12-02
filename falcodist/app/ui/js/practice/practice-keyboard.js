// Practice's QWERTY board (English): mirrors the keys held in Practice's input,
// as Book's board does, with Practice's own settings (practice.board).
import { getZone } from "../core/settings-zones.js";
import { state } from "../core/state.js";
import { getKeyboardSettings, keyboardVisual } from "../keyboard/profiles.js";
import { renderNormalKeyboard, normalKeyboardEventCode } from "../keyboard/layouts.js";

export function initPracticeKeyboard() {
    const input = document.getElementById("practiceInput"), board = document.getElementById("practiceQwertyBoard");
    if (!input || !board) return () => {};
    const keys = new Set();
    const render = () => {
        const settings = getKeyboardSettings("normal");
        board.hidden = state.bookPractice || keyboardVisual("normal") !== "qwerty" || settings.mode === "off";
        // The same width rule as Book's board, from Practice's board size.
        if (!board.hidden) board.innerHTML = renderNormalKeyboard(settings, keys, getZone("practice.board").board_size);
        else board.replaceChildren();
    };
    const release = () => { if (keys.size) { keys.clear(); render(); } };
    input.addEventListener("keydown", event => {
        if (board.hidden || event.isComposing) return;
        const code = normalKeyboardEventCode(getKeyboardSettings("normal"), event);
        if (code && !keys.has(code)) { keys.add(code); render(); }
    });
    input.addEventListener("keyup", event => {
        if (keys.delete(normalKeyboardEventCode(getKeyboardSettings("normal"), event))) render();
    });
    input.addEventListener("blur", release);
    window.addEventListener("blur", release);
    for (const name of ["normal-keyboard-change", "book-practice-change"]) document.addEventListener(name, () => { keys.clear(); render(); });
    render();
    return render;
}
