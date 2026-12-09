// Lookup rules for Lapwing AIO's emily-symbols.py.
// Source tables (uniqueStarters, attachmentMethod, symbols, version) are loaded from Python.
import { own, joinStroke, attachments, variants, repeats, strokeToBits, bankBits } from "./shared.js";

export function createEmilySymbols(data) {
    const { uniqueStarters, attachmentMethod = "space", symbols, version = "" } = data || {};
    if (!Array.isArray(uniqueStarters) || !symbols || typeof symbols !== "object") {
        throw new Error("emily-symbols data is missing");
    }
    const spaces = attachmentMethod === "space";
    // Precompute bitmask lookup: bits 0..7 (#STKPWHR) -> 64-entry table by bits 13..18 (-FRPBLG).
    const starterTables = new Map();
    let allBitIndexed = true;
    for (const start of uniqueStarters) {
        const sBits = bankBits(start, "#STKPWHR");
        const symMap = symbols[start];
        if (sBits < 0 || !symMap) { allBitIndexed = false; continue; }
        const table = new Array(64).fill(undefined);
        for (const [pat, entry] of Object.entries(symMap)) {
            const pBits = bankBits(pat, "FRPBLG");
            if (pBits >= 0) table[pBits] = entry;
            else allBitIndexed = false;
        }
        starterTables.set(sBits, table);
    }
    const formatOutput = (entry, index, attachA, attachO, capStar, repS, repT) => {
        const selected = Array.isArray(entry) ? entry[index] : entry;
        const left = spaces !== attachA, right = spaces !== attachO;
        let output = selected.repeat(1 + (repS ? 1 : 0) + (repT ? 2 : 0));
        if (selected !== "{*!}" && selected !== "{*?}") {
            output = " " + output + " "; if (left) output = "{^}" + output; if (right) output += "{^}";
        }
        if (spaces) { if (!left) output = "{}" + output; if (!right) output += "{}"; }
        return output + (capStar ? "{-|}" : "");
    };
    const lookupRegex = stroke => {
        const match = /^([#STKPWHR]*)([AO]*)([*-]?)([EU]*)([FRPBLG]*)([TS]*)$/u.exec(stroke);
        if (!match) return undefined;
        const [, start, attach, cap, variant, pattern, repeat] = match;
        if (!uniqueStarters.includes(start) || !own(symbols[start], pattern)) return undefined;
        return formatOutput(
            symbols[start][pattern],
            Number(variant.includes("E")) + 2 * Number(variant.includes("U")),
            attach.includes("A"), attach.includes("O"), cap === "*",
            repeat.includes("S"), repeat.includes("T")
        );
    };
    const lookupOne = (stroke, bits) => {
        if (bits && allBitIndexed) {
            if (bits & (3 << 21)) return undefined; // -D or -Z not allowed
            const table = starterTables.get(bits & 0xFF);
            if (!table) return undefined;
            const entry = table[(bits >>> 13) & 0x3F];
            if (entry === undefined) return undefined;
            return formatOutput(
                entry,
                ((bits >>> 11) & 1) + 2 * ((bits >>> 12) & 1),
                (bits & (1 << 8)) !== 0, (bits & (1 << 9)) !== 0, (bits & (1 << 10)) !== 0,
                (bits & (1 << 20)) !== 0, (bits & (1 << 19)) !== 0
            );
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
    const entries = {};
    for (const start of uniqueStarters) for (const attach of attachments) for (const cap of ["", "*"]) for (const variant of variants)
        for (const pattern of Object.keys(symbols[start] || {})) for (const repeat of repeats) {
            const stroke = joinStroke(start + attach + cap + variant, pattern + repeat), raw = lookup([stroke]);
            if (raw !== undefined) entries[stroke] = raw;
        }
    return Object.freeze({ name: "emily-symbols", version, longestKey: 1, lookup, lookupOne, entries: Object.freeze(entries), symbol_system: "emily" });
}
