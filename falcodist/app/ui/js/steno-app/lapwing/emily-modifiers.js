// Lookup rules for Lapwing AIO's emily-modifiers.py.
// Source tables (uniqueEnders, spelling, symbols, version) are loaded from Python.
import { own, joinStroke, attachments, variants, strokeToBits, LEFT_STR, AO_STR, EU_STR, bankBits } from "./shared.js";

export function createEmilyModifiers(data) {
    const { uniqueEnders, spelling, symbols, version = "" } = data || {};
    if (!Array.isArray(uniqueEnders) || !spelling || !symbols) {
        throw new Error("emily-modifiers data is missing");
    }
    const validEnder = new Uint8Array(64);
    let allEndersBitIndexed = true;
    for (const end of uniqueEnders) {
        const mask = bankBits(end, "LGTSDZ");
        if (mask >= 0) validEnder[mask] = 1;
        else allEndersBitIndexed = false;
    }
    const lookupRegex = stroke => {
        const match = /^([#STKPWHR]*)([AO]*)([*-]*)([EU]*)([FRPB]*)([LGTSDZ]*)$/u.exec(stroke);
        if (!match) return undefined;
        const [, key, v1, separator, v2, mods, ender] = match, pattern = key + v1 + v2;
        if (!mods || !uniqueEnders.includes(ender)) return undefined;
        let character = "";
        if (pattern && separator.includes("*")) {
            if (!own(symbols, key)) return undefined;
            const entry = symbols[key]; character = Array.isArray(entry) ? entry[Number(v1.includes("A")) + 2 * Number(v1.includes("O"))] : entry;
            if (!character) return undefined;
        } else if (pattern) {
            if (v1 === "AO" && !v2) {
                const count = Number(key.includes("R")) + 2 * Number(key.includes("W")) + 4 * Number(key.includes("K")) + 8 * Number(key.includes("S"));
                const fn = key.includes("T") && key.includes("P");
                if (count > (fn ? 12 : 9)) return undefined;
                character = (fn ? "F" : "") + count;
            } else { character = spelling[pattern]; if (!character) return undefined; }
        }
        for (const [flag, mod] of [["R", "shift"], ["B", "alt"], ["P", "super"], ["F", "control"]])
            if (mods.includes(flag)) character = mod + "(" + character + ")";
        return "{^}{#" + character + "}{^}";
    };
    const lookupOne = (stroke, bits) => {
        if (bits && allEndersBitIndexed) {
            const modsBits = (bits >>> 13) & 0xF; // -F(1) -R(2) -P(4) -B(8)
            if (!modsBits || !validEnder[bits >>> 17]) return undefined;
            if (bits & 1) return lookupRegex(stroke); // rare '#' fallback
            const leftBits = (bits >>> 1) & 0x7F;
            const v1Bits = (bits >>> 8) & 3;
            const v2Bits = (bits >>> 11) & 3;
            const hasPattern = (leftBits | v1Bits | v2Bits) !== 0;
            let character = "";
            if (hasPattern && (bits & (1 << 10))) {
                const key = LEFT_STR[leftBits];
                if (!own(symbols, key)) return undefined;
                const entry = symbols[key];
                character = Array.isArray(entry) ? entry[v1Bits] : entry;
                if (!character) return undefined;
            } else if (hasPattern) {
                if (v1Bits === 3 && !v2Bits) {
                    const count = ((leftBits >>> 6) & 1) + 2 * ((leftBits >>> 4) & 1) + 4 * ((leftBits >>> 2) & 1) + 8 * (leftBits & 1);
                    const fn = (leftBits & 2) !== 0 && (leftBits & 8) !== 0; // T and P
                    if (count > (fn ? 12 : 9)) return undefined;
                    character = (fn ? "F" : "") + count;
                } else {
                    const pattern = LEFT_STR[leftBits] + AO_STR[v1Bits] + EU_STR[v2Bits];
                    character = spelling[pattern];
                    if (!character) return undefined;
                }
            }
            if (modsBits & 2) character = "shift(" + character + ")";
            if (modsBits & 8) character = "alt(" + character + ")";
            if (modsBits & 4) character = "super(" + character + ")";
            if (modsBits & 1) character = "control(" + character + ")";
            return "{^}{#" + character + "}{^}";
        }
        return lookupRegex(stroke);
    };
    const lookup = outline => {
        if (outline.length !== 1) return undefined;
        const stroke = outline[0];
        let hasLower = false;
        for (let i = 0; i < stroke.length; i++) {
            const c = stroke.charCodeAt(i);
            if (c >= 97 && c <= 122) { hasLower = true; break; }
        }
        return lookupOne(stroke, hasLower ? 0 : strokeToBits(stroke));
    };
    const entries = {}, shapes = [""];
    for (const key of "STKPWHR") for (const prior of [...shapes]) shapes.push(prior + key);
    const modifiers = [""]; for (const key of "FRPB") for (const prior of [...modifiers]) modifiers.push(prior + key);
    for (const shape of shapes) for (const v1 of attachments) for (const star of ["", "*"]) for (const v2 of variants)
        for (const mods of modifiers.slice(1)) for (const end of uniqueEnders) {
        const stroke = joinStroke(shape + v1 + star + v2, mods + end), raw = lookup([stroke]);
        if (raw !== undefined) entries[stroke] = raw;
    }
    return Object.freeze({ name: "emily-modifiers", version, longestKey: 1, lookup, lookupOne, entries: Object.freeze(entries) });
}
