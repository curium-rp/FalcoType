// Lookup rules for Lapwing AIO's emily-modifiers.py.
// Source tables (uniqueEnders, spelling, symbols, version) are loaded from Python.
import { own, joinStroke, attachments, variants } from "./shared.js";

export function createEmilyModifiers(data) {
    const { uniqueEnders, spelling, symbols, version = "" } = data || {};
    if (!Array.isArray(uniqueEnders) || !spelling || !symbols) {
        throw new Error("emily-modifiers data is missing");
    }
    const lookup = outline => {
        if (outline.length !== 1) return undefined;
        const match = /^([#STKPWHR]*)([AO]*)([*-]*)([EU]*)([FRPB]*)([LGTSDZ]*)$/u.exec(outline[0]);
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
    const entries = {}, shapes = [""];
    for (const key of "STKPWHR") for (const prior of [...shapes]) shapes.push(prior + key);
    const modifiers = [""]; for (const key of "FRPB") for (const prior of [...modifiers]) modifiers.push(prior + key);
    for (const shape of shapes) for (const v1 of attachments) for (const star of ["", "*"]) for (const v2 of variants)
        for (const mods of modifiers.slice(1)) for (const end of uniqueEnders) {
        const stroke = joinStroke(shape + v1 + star + v2, mods + end), raw = lookup([stroke]);
        if (raw !== undefined) entries[stroke] = raw;
    }
    return Object.freeze({ name: "emily-modifiers", version, longestKey: 1, lookup, entries: Object.freeze(entries) });
}
