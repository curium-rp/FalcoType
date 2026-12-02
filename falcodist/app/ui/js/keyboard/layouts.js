import { DEFAULT_QWERTY_LAYOUT, generateQwertyKeyboardSvg, resolveQwertyLayout } from "../steno/qwerty.js";
import { KEYMAPS } from "./keymaps.js";
export { KEYMAPS } from "./keymaps.js";

export const KEYBOARD_STYLES = Object.freeze({ staggered: "Staggered", split: "Split", matrix: "Matrix", split_matrix: "Split matrix", alice: "Alice" });
const leftCodes = new Set(["Backquote", ..."123456".split("").map(n => `Digit${n}`), "Tab", ..."QWERTASDFGZXCVB".split("").map(c => `Key${c}`),
    "CapsLock", "ShiftLeft", "ControlLeft", "MetaLeft", "AltLeft"]);
const charCodes = DEFAULT_QWERTY_LAYOUT.rows.slice(0, 4).map(row => row.keys.filter(key => key.label.length === 1).map(key => key.code));
const cache = new Map();
const extents = new WeakMap();

export function createNormalKeyboardLayout(settings, shift = false) {
    const { style, layout, number_row, split_distance } = settings;
    if (!Object.hasOwn(KEYBOARD_STYLES, style) || !Object.hasOwn(KEYMAPS, layout)) throw new TypeError("Unknown normal keyboard preset");
    const stamp = JSON.stringify([style, layout, number_row, split_distance, shift]);
    if (cache.has(stamp)) return cache.get(stamp);
    const labels = new Map();
    for (const [rowIndex, codes] of charCodes.entries()) {
        const characters = Array.from(KEYMAPS[layout].rows[rowIndex][Number(shift)]);
        if (characters.length !== codes.length) throw new TypeError(`Incomplete keyboard map: ${layout}`);
        codes.forEach((code, i) => labels.set(code, /^[a-z]$/i.test(characters[i]) ? characters[i].toUpperCase() : characters[i]));
    }
    const matrix = style === "matrix" || style === "split_matrix";
    const split = style === "split" || style === "split_matrix" || style === "alice";
    const gap = split ? (style === "alice" ? 2 : 0) + Math.max(0, Math.min(100, split_distance)) * 7 / 100 : 0;
    const keys = [];
    for (const [rowIndex, row] of DEFAULT_QWERTY_LAYOUT.rows.entries()) {
        if (!number_row && rowIndex === 0) continue;
        let cursor = matrix && rowIndex === 4 ? 1 : 0;
        for (const base of row.keys) {
            const w = matrix ? (base.code === "Space" ? 5 : 1) : base.w;
            const key = { ...base, label: labels.get(base.code) ?? base.label, x: cursor, y: rowIndex - Number(!number_row), w,
                hand: leftCodes.has(base.code) ? "left" : "right" };
            if (matrix && key.code === "Backspace") key.label = "Bksp";
            cursor += w;
            if (split && base.code === "Space") {
                keys.push({ ...key, id: "SpaceLeft", hand: "left", w: w / 2 });
                keys.push({ ...key, id: "SpaceRight", hand: "right", x: key.x + w / 2, w: w / 2 });
            } else keys.push(key);
        }
    }
    for (const key of keys) {
        if (key.hand === "right") key.x += gap;
        if (style === "alice") {
            const angle = (key.hand === "left" ? -10 : 10) * Math.PI / 180;
            const originX = key.hand === "left" ? 3.5 : 10.5 + gap, originY = 1.5;
            const halfW = (key.w - .075) / 2, halfH = .925 / 2;
            const x = key.x + halfW - originX, y = key.y + halfH - originY;
            key.x = originX + x * Math.cos(angle) - y * Math.sin(angle) - halfW;
            key.y = originY + x * Math.sin(angle) + y * Math.cos(angle) - halfH;
            key.rotation = key.hand === "left" ? -10 : 10;
        }
        Object.freeze(key);
    }
    const result = Object.freeze({ id: `${style}-${layout}`, label: `${KEYMAPS[layout].label} keyboard`,
        unit: 40, gap: 3, padding: 2, rows: Object.freeze([Object.freeze({ keys: Object.freeze(keys) })]) });
    cache.set(stamp, result);
    if (cache.size > 32) cache.delete(cache.keys().next().value);
    return result;
}

// QWERTY board width in px at 100% board size. Tuned so a QWERTY board and a
// steno board at the same size percent look about the same size on screen.
export const QWERTY_WIDTH_AT_100 = 337;
// Downward shift of the QWERTY board, in key rows, so its position lines up
// with the steno board at the same position percent.
export const QWERTY_ROW_OFFSET = 1;

export function renderNormalKeyboard(settings, physicalKeys = new Set(), boardSize = 100) {
    const width = boardSize / 100 * QWERTY_WIDTH_AT_100;
    const shift = physicalKeys.has("ShiftLeft") || physicalKeys.has("ShiftRight");
    const layout = createNormalKeyboardLayout(settings, shift);
    const base = createNormalKeyboardLayout({ ...settings, split_distance: 0 }, shift);
    const extent = preset => {
        if (!extents.has(preset)) extents.set(preset, resolveQwertyLayout(preset).viewBox[2]);
        return extents.get(preset);
    };
    // Keep nominal key scale as the gap grows. Host max-width/max-height may
    // temporarily fit the full keyboard to a constrained viewport.
    const svg = generateQwertyKeyboardSvg({}, { plain: true, physicalKeys,
        width: width * extent(layout) / extent(base), layout });
    // Sit QWERTY_ROW_OFFSET key rows lower than the steno board at the same position.
    const rowPx = (layout.unit ?? 40) * width / extent(base);
    return svg.replace("<svg ", `<svg style="margin-top:${(rowPx * QWERTY_ROW_OFFSET).toFixed(1)}px" `);
}

/** Trust physical codes. Without one, resolve a unique character in the chosen
 * map rather than inventing a US position; ambiguous modifiers remain unknown.
 */
export function normalKeyboardEventCode(settings, event) {
    if (event.code && event.code !== "Unidentified") return event.code;
    const key = String(event.key ?? "");
    const names = { " ": "Space", Spacebar: "Space", Backspace: "Backspace", Enter: "Enter", Tab: "Tab", CapsLock: "CapsLock", ContextMenu: "ContextMenu" };
    if (Object.hasOwn(names, key)) return names[key];
    if (["Shift", "Control", "Alt", "Meta"].includes(key))
        return event.location === 1 ? `${key}Left` : event.location === 2 ? `${key}Right` : "";
    const map = KEYMAPS[settings.layout];
    if (!map || Array.from(key).length !== 1) return "";
    const matches = new Set(), fold = value => /^[a-z]$/i.test(value) ? value.toLowerCase() : value;
    for (const [row, codes] of charCodes.entries()) for (const variant of map.rows[row])
        Array.from(variant).forEach((value, index) => { if (fold(value) === fold(key)) matches.add(codes[index]); });
    return matches.size === 1 ? matches.values().next().value : "";
}
