// Shared stroke/data helpers for the Lapwing JavaScript dictionary providers.
import { strokeToBits } from "../../steno/keys.js";
export { strokeToBits };
export const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
export const own = (object, key) => Object.hasOwn(object, key);
export const joinStroke = (left, right) => left + (right && !/[AO*EU-]/u.test(left) ? "-" : "") + right;
export const variants = Object.freeze(["", "E", "U", "EU"]);
export const attachments = Object.freeze(["", "A", "O", "AO"]);
export const repeats = Object.freeze(["", "S", "T", "TS"]);

// Precomputed bit-mask -> steno substring tables (matching keys.js bit positions).
const LEFT_KEYS = "STKPWHR";
export const LEFT_STR = Object.freeze(Array.from({ length: 128 }, (_, mask) => {
    let s = "";
    for (let i = 0; i < 7; i++) if (mask & (1 << i)) s += LEFT_KEYS[i];
    return s;
}));
export const AO_STR = Object.freeze(["", "A", "O", "AO"]);
export const EU_STR = Object.freeze(["", "E", "U", "EU"]);

/** Convert an ordered subset of `bank` letters (e.g. "RPBGT" in "RPBLGTSDZ")
 * to its bitmask (starting at bit 0 of the bank), or -1 if invalid/out of order. */
export function bankBits(text, bank) {
    let mask = 0, pos = 0;
    for (let i = 0; i < text.length; i++) {
        const idx = bank.indexOf(text[i], pos);
        if (idx < 0) return -1;
        mask |= 1 << idx;
        pos = idx + 1;
    }
    return mask;
}
