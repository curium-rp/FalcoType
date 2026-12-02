// @ts-check
// Pure stroke geometry. No input engine, renderer, settings or stores.
import { normalizeOutline } from "./keys.js";
export const STENO_HEADER = "#STKPWHRAO*EUFRPBLGTSDZ";
/** @type {Readonly<Partial<Record<string, number>>>} */
export const LEFT_COLS = { S: 1, T: 2, K: 3, P: 4, W: 5, H: 6, R: 7 };
/** @type {Readonly<Partial<Record<string, number>>>} */
export const VOWEL_COLS = { A: 8, O: 9, "*": 10, E: 11, U: 12 };
/** @type {Readonly<Partial<Record<string, number>>>} */
export const RIGHT_COLS = { F: 13, R: 14, P: 15, B: 16, L: 17, G: 18, T: 19, S: 20, D: 21, Z: 22 };

/** @param {string} stroke @returns {{number: boolean, left: string, vowel: string, right: string}} */
export function handParts(stroke) {
    let body = normalizeOutline(stroke);
    const number = body.includes("#");
    body = body.replace(/#/g, "");
    let left = "";
    let vowel = "";
    let right = "";
    if (body.includes("-")) {
        const split = body.split("-");
        left = split[0] || "";
        right = split.slice(1).join("");
    } else {
        let seenVowel = false;
        for (const ch of body) {
            if ("AO*EU".includes(ch)) {
                seenVowel = true;
                vowel += ch;
            } else if (!seenVowel) {
                left += ch;
            } else {
                right += ch;
            }
        }
    }
    return { number, left, vowel, right };
}

/** @param {string} stroke @returns {Set<number>} */
export function strokeColIndices(stroke) {
    /** @type {Set<number>} */
    const indices = new Set();
    let body = normalizeOutline(stroke);
    if (!body) return indices;

    if (body.includes("#")) {
        indices.add(0);
        body = body.replace(/#/g, "");
    }

    // Map steno digits 0-9 to their physical key and # bar
    for (const ch of body) {
        if (ch === "1") { indices.add(0); indices.add(1); }
        else if (ch === "2") { indices.add(0); indices.add(2); }
        else if (ch === "3") { indices.add(0); indices.add(4); }
        else if (ch === "4") { indices.add(0); indices.add(6); }
        else if (ch === "5") { indices.add(0); indices.add(8); }
        else if (ch === "0") { indices.add(0); indices.add(9); }
        else if (ch === "6") { indices.add(0); indices.add(13); }
        else if (ch === "7") { indices.add(0); indices.add(15); }
        else if (ch === "8") { indices.add(0); indices.add(17); }
        else if (ch === "9") { indices.add(0); indices.add(19); }
    }
    body = body.replace(/[0-9]/g, "");
    if (!body) return indices;

    let leftPart = "";
    let midVowels = "";
    let rightPart = "";

    if (body.includes("-")) {
        const parts = body.split("-");
        const before = parts[0] || "";
        const after = parts.slice(1).join("");
        for (const ch of before) {
            if ("AO*EU".includes(ch)) midVowels += ch;
            else leftPart += ch;
        }
        for (const ch of after) {
            if ("AO*EU".includes(ch)) midVowels += ch;
            else rightPart += ch;
        }
    } else {
        let seenVowel = false;
        for (const ch of body) {
            if ("AO*EU".includes(ch)) {
                seenVowel = true;
                midVowels += ch;
            } else if (!seenVowel) {
                leftPart += ch;
            } else {
                rightPart += ch;
            }
        }
    }

    for (const ch of leftPart) {
        if (LEFT_COLS[ch] != null) indices.add(LEFT_COLS[ch]);
    }
    for (const ch of midVowels) {
        if (VOWEL_COLS[ch] != null) indices.add(VOWEL_COLS[ch]);
    }
    for (const ch of rightPart) {
        if (RIGHT_COLS[ch] != null) indices.add(RIGHT_COLS[ch]);
    }

    return indices;
}

