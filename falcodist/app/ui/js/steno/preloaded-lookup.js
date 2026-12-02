// @ts-check
import { normalizeOutline } from "./keys.js";
import { followsOutline, preferredOutlines } from "./outline-preference.js";

/** @typedef {"short" | "long"} StrokePreference */
/**
 * @typedef {object} PreloadedEntry
 * @property {string} [text]
 * @property {string} [phrase]
 * @property {string} [outline]
 * @property {string} [stroke]
 * @property {readonly string[]} [alternatives]
 * @property {readonly string[]} [alts]
 */
/** @typedef {Readonly<{outline: string, steps: readonly string[], text: string}>} PreloadedPath */
/**
 * @typedef {object} PreloadedQuery
 * @property {number} [index]
 * @property {string} [strokes]
 * @property {StrokePreference} [preference]
 * @property {string} [selected]
 */
/** @typedef {Readonly<{available: boolean, reason: "no_lesson_path" | "no_target" | null, candidates: readonly PreloadedPath[], source: "preloaded"}>} PreloadedResult */
/** @typedef {Readonly<{resolve: (query?: PreloadedQuery) => PreloadedResult}>} PreloadedLookup */

// Authored lesson paths remain intact, including write-outs whose early stroke
// happens to translate the whole word. Book's reverse-hint policy is separate.
/** @param {readonly string[]} outlines @param {StrokePreference} [preference] @returns {string[]} */
export function preloadedCandidates(outlines, preference = "short") {
    return preferredOutlines(outlines, [], preference);
}

/** @param {readonly PreloadedEntry[]} entries @returns {PreloadedLookup} */
export function createPreloadedLookup(entries) {
    const rows = entries.map(row => Object.freeze({ text: String(row.text ?? row.phrase ?? ""),
        outlines: Object.freeze([row.outline ?? row.stroke ?? "", ...(row.alternatives ?? row.alts ?? [])]) }));
    return Object.freeze({
        /** @param {PreloadedQuery} [query] @returns {PreloadedResult} */
        resolve({ index = 0, strokes = "", preference = "short", selected = "" } = {}) {
            const row = rows[index], prefix = normalizeOutline(strokes).split("/").filter(Boolean);
            const candidates = row ? preloadedCandidates(row.outlines, preference).map(outline =>
                Object.freeze({ outline, steps: Object.freeze(outline.split("/")), text: row.text }))
                .filter(path => followsOutline(prefix, path.steps)) : [];
            candidates.sort((a, b) => Number(b.outline === normalizeOutline(selected)) - Number(a.outline === normalizeOutline(selected)));
            return Object.freeze({ available: !!candidates.length, reason: candidates.length ? null : row ? "no_lesson_path" : "no_target",
                candidates: Object.freeze(candidates), source: "preloaded" });
        },
    });
}
