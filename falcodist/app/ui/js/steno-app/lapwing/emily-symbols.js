// Lookup rules for Lapwing AIO's emily-symbols.py.
// Source tables (uniqueStarters, attachmentMethod, symbols, version) are loaded from Python.
import { own, joinStroke, attachments, variants, repeats } from "./shared.js";

export function createEmilySymbols(data) {
    const { uniqueStarters, attachmentMethod = "space", symbols, version = "" } = data || {};
    if (!Array.isArray(uniqueStarters) || !symbols || typeof symbols !== "object") {
        throw new Error("emily-symbols data is missing");
    }
    const lookup = outline => {
        if (outline.length !== 1) return undefined;
        const match = /^([#STKPWHR]*)([AO]*)([*-]?)([EU]*)([FRPBLG]*)([TS]*)$/u.exec(outline[0]);
        if (!match) return undefined;
        const [, start, attach, cap, variant, pattern, repeat] = match;
        if (!uniqueStarters.includes(start) || !own(symbols[start], pattern)) return undefined;
        const entry = symbols[start][pattern], index = Number(variant.includes("E")) + 2 * Number(variant.includes("U"));
        const selected = Array.isArray(entry) ? entry[index] : entry;
        const spaces = attachmentMethod === "space", left = spaces !== attach.includes("A"), right = spaces !== attach.includes("O");
        let output = selected.repeat(1 + Number(repeat.includes("S")) + 2 * Number(repeat.includes("T")));
        if (!["{*!}", "{*?}"].includes(selected)) {
            output = " " + output + " "; if (left) output = "{^}" + output; if (right) output += "{^}";
        }
        if (spaces) { if (!left) output = "{}" + output; if (!right) output += "{}"; }
        return output + (cap === "*" ? "{-|}" : "");
    };
    const entries = {};
    for (const start of uniqueStarters) for (const attach of attachments) for (const cap of ["", "*"]) for (const variant of variants)
        for (const pattern of Object.keys(symbols[start] || {})) for (const repeat of repeats) {
            const stroke = joinStroke(start + attach + cap + variant, pattern + repeat), raw = lookup([stroke]);
            if (raw !== undefined) entries[stroke] = raw;
        }
    return Object.freeze({ name: "emily-symbols", version, longestKey: 1, lookup, entries: Object.freeze(entries), symbol_system: "emily" });
}
