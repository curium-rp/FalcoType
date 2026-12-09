// Lookup rules for Lapwing AIO's abby-left-hand-modifiers.py.
// Source tables (modifiers, keys, version) are loaded from Python via /api/steno/dictionaries/source/lapwing/extras.

export function createAbbyLeftHandModifiers(data) {
    const { modifiers, keys, version = "" } = data || {};
    if (!Array.isArray(modifiers) || !keys || typeof keys !== "object") {
        throw new Error("abby-left-hand-modifiers data is missing");
    }
    const modifierIndex = new Map(modifiers.map((m, i) => [m, i]));
    const lookupOne = stroke => (modifierIndex.has(stroke) ? "{#}" : undefined);
    const lookupTwo = (first, second) => {
        const index = modifierIndex.get(first);
        if (index === undefined) return undefined;
        if (second === "SKPH") return "{#}";
        let key = keys[second];
        if (key === undefined) return undefined;
        if (index & 8) key = "super_l(" + key + ")";
        if (index & 4) key = "shift_l(" + key + ")";
        if (index & 2) key = "alt_l(" + key + ")";
        if (index & 1) key = "control_l(" + key + ")";
        return ("{#" + key + "}").replaceAll("()", "");
    };
    const lookup = outline => {
        if (outline.length === 1) return lookupOne(outline[0]);
        if (outline.length === 2) return lookupTwo(outline[0], outline[1]);
        return undefined;
    };
    const entries = {};
    for (const start of modifiers) {
        entries[start] = lookup([start]);
        for (const key of [...Object.keys(keys), "SKPH"]) entries[start + "/" + key] = lookup([start, key]);
    }
    return Object.freeze({ name: "abby-left-hand-modifiers", version, longestKey: 2, lookup, lookupOne, lookupTwo, entries: Object.freeze(entries) });
}
