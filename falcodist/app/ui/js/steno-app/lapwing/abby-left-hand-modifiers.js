// Lookup rules for Lapwing AIO's abby-left-hand-modifiers.py.
// Source tables (modifiers, keys, version) are loaded from Python via /api/steno/dictionaries/source/lapwing/extras.

export function createAbbyLeftHandModifiers(data) {
    const { modifiers, keys, version = "" } = data || {};
    if (!Array.isArray(modifiers) || !keys || typeof keys !== "object") {
        throw new Error("abby-left-hand-modifiers data is missing");
    }
    const lookup = outline => {
        const index = modifiers.indexOf(outline[0]);
        if (index < 0 || !outline.length || outline.length > 2) return undefined;
        if (outline.length === 1 || outline[1] === "SKPH") return "{#}";
        let key = keys[outline[1]];
        if (key === undefined) return undefined;
        for (const [bit, mod] of [[8, "super_l"], [4, "shift_l"], [2, "alt_l"], [1, "control_l"]]) if (index & bit) key = mod + "(" + key + ")";
        return ("{#" + key + "}").replaceAll("()", "");
    };
    const entries = {};
    for (const start of modifiers) {
        entries[start] = lookup([start]);
        for (const key of [...Object.keys(keys), "SKPH"]) entries[start + "/" + key] = lookup([start, key]);
    }
    return Object.freeze({ name: "abby-left-hand-modifiers", version, longestKey: 2, lookup, entries: Object.freeze(entries) });
}
