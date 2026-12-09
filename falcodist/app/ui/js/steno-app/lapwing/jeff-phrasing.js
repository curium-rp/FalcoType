// Lookup and reverse-lookup rules for Lapwing AIO's jeff-phrasing.py.
// Source tables (STARTERS, SIMPLE_STARTERS, SIMPLE_PRONOUNS, MIDDLES,
// STRUCTURES, STRUCTURE_EXCEPTIONS, SIMPLE_STRUCTURES, ENDERS,
// NON_PHRASE_STROKES, version) are loaded from Python.
import { record, own, strokeToBits, LEFT_STR, AO_STR, EU_STR, bankBits } from "./shared.js";

function dataLookup(value, key) {
    if (!record(value)) return value;
    if (value[key] != null) return value[key];
    if (key.includes("-")) { key = key.split("-")[1]; if (value[key] != null) return value[key]; }
    if (key.startsWith("b") && value[key.slice(1)] != null) return value[key.slice(1)];
    return value.null;
}

function lookupData(value, ...keys) { for (const key of keys) value = dataLookup(value, key); return value; }

export function createJeffPhrasing(data) {
    const {
        STARTERS,
        SIMPLE_STARTERS,
        SIMPLE_PRONOUNS,
        MIDDLES,
        STRUCTURES,
        STRUCTURE_EXCEPTIONS,
        SIMPLE_STRUCTURES,
        ENDERS,
        NON_PHRASE_STROKES,
        version = "",
    } = data || {};
    if (!STARTERS || !SIMPLE_STARTERS || !SIMPLE_PRONOUNS || !MIDDLES || !STRUCTURES || !STRUCTURE_EXCEPTIONS || !SIMPLE_STRUCTURES || !ENDERS || !NON_PHRASE_STROKES) {
        throw new Error("jeff-phrasing data is missing");
    }

    const matcher = /^(S?T?K?P?W?H?R?)(A?O?)-?(\*?)(E?U?)(F?)(R?P?B?L?G?T?S?D?Z?)$/u;
    // Bitmask tables for zero-regex single-stroke lookup (bits 14..22 = RPBLGTSDZ).
    const enderByBits = new Array(512).fill(null);
    let allEndersBitIndexed = true;
    for (const [endKey, enderVal] of Object.entries(ENDERS)) {
        const mask = bankBits(endKey, "RPBLGTSDZ");
        if (mask >= 0) enderByBits[mask] = [endKey, enderVal];
        else allEndersBitIndexed = false;
    }
    const nonPhraseSet = new Set(Object.keys(NON_PHRASE_STROKES));

    const resolveParts = (start, v1, star, v2, f, end, ender) => {
        let starter, middle, structure;
        const simpleMiddle = SIMPLE_STARTERS[start + v1];
        const simplePronoun = simpleMiddle && SIMPLE_PRONOUNS[star + v2];
        if (simplePronoun) {
            starter = simplePronoun; middle = simpleMiddle; structure = SIMPLE_STRUCTURES[f];
        } else {
            starter = STARTERS[start]; if (!starter || starter[2] && !own(starter[2], end)) return undefined;
            middle = MIDDLES[v1 + star];
            structure = STRUCTURE_EXCEPTIONS[start + v1 + star + v2 + f] ?? STRUCTURE_EXCEPTIONS[v1 + star + v2 + f] ?? STRUCTURES[star + v2 + f];
        }
        if (!middle || !structure) return undefined;
        const [word, original] = starter, [tense, verb] = ender;
        const middlePart = lookupData(middle, tense, original), structurePart = lookupData(structure, tense, original);
        if (!middlePart || !structurePart) return undefined;
        const [middleWord, middleForm] = middlePart, [format, useMiddle, update] = structurePart;
        let form = useMiddle && middleForm ? middleForm : original;
        const phrase = lookupData(format, tense, original + "-" + form);
        if (typeof phrase !== "string") return undefined;
        if (update) form = update;
        const ending = lookupData(verb, form);
        if (ending == null) return undefined;
        return phrase.replace("*", middleWord).replaceAll("!", word) + ending;
    };

    const lookupOne = (stroke, bits) => {
        if (bits && allEndersBitIndexed) {
            if (bits & 1) return undefined; // '#' never matches jeff-phrasing
            const enderRow = enderByBits[bits >>> 14];
            if (!enderRow) return undefined;
            if (nonPhraseSet.has(stroke)) return undefined;
            const start = LEFT_STR[(bits >>> 1) & 0x7F];
            const v1 = AO_STR[(bits >>> 8) & 3];
            const star = (bits & (1 << 10)) ? "*" : "";
            const v2 = EU_STR[(bits >>> 11) & 3];
            const f = (bits & (1 << 13)) ? "F" : "";
            return resolveParts(start, v1, star, v2, f, enderRow[0], enderRow[1]);
        }
        if (nonPhraseSet.has(stroke)) return undefined;
        const match = matcher.exec(stroke); if (!match) return undefined;
        const [, start, v1, star, v2, f, end] = match, ender = ENDERS[end];
        if (!ender) return undefined;
        return resolveParts(start, v1, star, v2, f, end, ender);
    };

    const lookup = outline => {
        if (outline.length !== 1) return undefined;
        const stroke = outline[0];
        // Fast path for uppercase steno strokes; fallback handles non-canonical/lowercase inputs.
        let hasLower = false;
        for (let i = 0; i < stroke.length; i++) {
            const c = stroke.charCodeAt(i);
            if (c >= 97 && c <= 122) { hasLower = true; break; }
        }
        const bits = hasLower ? 0 : strokeToBits(stroke);
        return lookupOne(stroke, bits);
    };
    const starters = new Map([["", new Map([["", "full"]])]]), middles = { full: new Map(), simple: new Map() }, structures = { full: new Map(), simple: new Map() }, enders = new Map();
    const add = (index, word, stroke) => { if (!index.has(word)) index.set(word, new Set()); index.get(word).add(stroke); };
    for (const [stroke, row] of Object.entries(STARTERS)) {
        if (!starters.has(row[0])) starters.set(row[0], new Map()); starters.get(row[0]).set(stroke, "full");
    }
    for (const [stroke, row] of Object.entries(SIMPLE_PRONOUNS)) {
        if (!starters.has(row[0])) starters.set(row[0], new Map()); starters.get(row[0]).set(stroke, "simple");
    }
    const leaves = (value, visit) => { if (record(value)) Object.values(value).forEach(row => leaves(row, visit)); else visit(value); };
    for (const [table, form] of [[MIDDLES, "full"], [SIMPLE_STARTERS, "simple"]])
        for (const [stroke, row] of Object.entries(table)) leaves(row, value => add(middles[form], value[0].trim(), stroke));
    for (const [table, form] of [[STRUCTURE_EXCEPTIONS, "full"], [STRUCTURES, "full"], [SIMPLE_STRUCTURES, "simple"]])
        for (const [stroke, row] of Object.entries(table)) leaves(row[0], value => {
            add(structures[form], value.trim(), stroke); add(structures[form], value.replaceAll("!", "").trim(), stroke);
        });
    for (const [stroke, row] of Object.entries(ENDERS)) leaves(row[1], value => add(enders, value.trim(), stroke));
    const reverseLookup = text => {
        if (!/^[a-zI ']+$/u.test(text) || text.split(" ").length > 7) return [];
        const results = new Set();
        const joinVerb = (prefix, suffix) => /[AO*EU-]/u.test(prefix + suffix) ? prefix + suffix : prefix + "-" + suffix;
        const verb = (remainder, prefix) => {
            for (const suffix of enders.get(remainder) || []) {
                const stroke = joinVerb(prefix.replace("**", "*"), suffix);
                if (lookup([stroke])?.trim() === text) results.add(stroke);
            }
        };
        const structure = (remainder, prefix, form) => {
            const words = remainder.split(" ");
            for (let count = 0; count <= words.length; count++) {
                const phrase = words.slice(0, count).join(" ");
                for (const stroke of structures[form].get(phrase) || []) verb(remainder.replace(phrase, "").trim(), joinVerb(prefix, stroke));
            }
        };
        const middle = (remainder, prefix, form) => {
            for (const [word, strokes] of middles[form]) if (remainder.includes(word)) {
                const next = remainder.replace(word, "*").replaceAll(" *", "*");
                for (const stroke of strokes) structure(next, form === "simple" ? joinVerb(stroke, prefix) : joinVerb(prefix, stroke), form);
            }
            structure(remainder, prefix, form);
        };
        for (const [word, rows] of starters) if (word && text.includes(word)) {
            const remainder = text.replace(new RegExp(`\\b${word}\\b`, "u"), "!");
            for (const [stroke, form] of rows) middle(remainder, stroke, form);
        }
        for (const stroke of starters.get("").keys()) middle(text, stroke, "full");
        return [...results].map(stroke => [stroke]);
    };
    // phrasing: its outlines are phrase briefs, marked and ordered by the Phrase briefs setting (ranking.js).
    return Object.freeze({ name: "jeff-phrasing", version, longestKey: 1, phrasing: true, lookup, lookupOne, reverseLookup });
}
