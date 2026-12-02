// @ts-check
// Stroke utilities.
import { handParts, strokeColIndices, STENO_HEADER } from "./stroke-geometry.js";
export * from "./stroke-geometry.js";
export { looksLikeOutline } from "./keys.js";

/** @param {string} outline @param {string} expected @returns {boolean} */
export function strokeOnExpectedPath(outline, expected) {
    const got = String(outline || "").split("/").filter(Boolean);
    const want = String(expected || "").split("/").filter(Boolean);
    if (!got.length || !want.length || got.length > want.length) return false;
    return got.every((stroke, index) => stroke === want[index]);
}

/** @param {string} stroke @returns {string} */
export function formatSpacedStroke(stroke) {
    const hands = handParts(stroke);
    const bits = [];
    if (hands.number) bits.push("#");
    if (hands.left) bits.push(hands.left);
    if (hands.vowel) bits.push(hands.vowel);
    if (hands.right) bits.push(`-${hands.right}`);
    return bits.join(" ");
}

/** @param {string} outline @returns {string} */
export function formatSpacedOutline(outline) {
    return String(outline || "").split("/").filter(Boolean).map(formatSpacedStroke).join("/  ");
}

/** @param {string} stroke @returns {string} */
export function paperColumns(stroke) {
    const active = strokeColIndices(stroke);
    return Array.from(STENO_HEADER, (ch, i) => (active.has(i) ? ch : " ")).join("");
}

