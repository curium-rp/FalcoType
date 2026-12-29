// The caret inside a word being written in steno, from what each chord gives:
//   1. Output that spells the word 1:1 so far: the caret follows it, no map.
//   2. A chord with no output, or output that doesn't spell the word here
//      (KWREUPBLG untranslated, KHAOU "chew" for "tu"): the prepared caret map
//      of the outline being typed (CaretMap), at the strokes typed so far.
//   3. No outline matches those strokes: the stroke-shape estimate.
// Book and Practice both use it. Pure: callers pass the item, the output, its
// strokes and maps, and keep their own rules for when the caret may move.
import { normalizeOutline } from "../steno/keys.js";
import { CaretMap } from "./caret-map.js";
import { outputMatch, strokeCaretAdvance, wordBounds } from "./stroke-caret.js";

/** The map of the outline whose first strokes are the ones typed, or null. Maps
 * come in preference order (the Helper's selected outline first). */
export function mapCaret(maps, strokes) {
    if (!strokes.length) return null;
    const typed = strokes.map(normalizeOutline);
    const map = (maps || []).find(row => row.steps.length >= typed.length && typed.every((stroke, i) => row.steps[i] === stroke));
    return map ? map.carets[typed.length - 1] : null;
}

// A stroke's shape writes inside one word, also when the item is a phrase.
function shapeCaret(letters, from, stroke) {
    let at = from;
    if (at) while (at < letters.length && /\s/u.test(letters[at])) at++;
    const { start, end } = wordBounds(letters, at);
    return start + strokeCaretAdvance(letters.slice(start, end), at - start, stroke);
}

/** Where the caret stands in `letters` after the latest of `strokes`.
 * output: what the item's strokes wrote so far, from its start.
 * maps: its caret maps, or a function read only when output does not place the caret.
 * from: how far the writing had reached before this stroke (shape walk).
 * stroke: the stroke whose shape may walk; null when none may. */
export function wordCaret({ letters, output, strokes = [], maps = [], from = 0, stroke = strokes.at(-1) }) {
    const { matched, full } = outputMatch(letters, output);
    if (full) return { index: matched, source: "output", full: true };
    let mapped = null;
    if (strokes.length) try { mapped = mapCaret(typeof maps === "function" ? maps() : maps, strokes); } catch { /* the shape walk */ }
    if (mapped !== null) return { index: mapped, source: "map", full: false };
    if (stroke) return { index: shapeCaret(letters, from, stroke), source: "shape", full: false };
    return { index: from, source: "none", full: false };
}

// Caret maps, one set per theory and dictionary generation. The Helper offers a
// word's outlines as it shows them (cheap: only the strokes are kept); a map is
// worked out the first time the caret reads it, then kept. A word with no offer
// has no map, and the caret uses its simple walk. Nothing here can throw into
// the Helper or the caret: a map that fails is an empty one.
export class CaretMaps {
    constructor({ limit = 512 } = {}) { this.limit = limit; this.mappers = new Map(); this.words = new Map(); }
    key(theory, generation, word) { return `${theory}\0${generation}\0${String(word).toLowerCase()}`; }
    mapper(theory) {
        if (!this.mappers.has(theory)) this.mappers.set(theory, new CaretMap(theory));
        return this.mappers.get(theory);
    }
    /** Pre-builds the theory's tables and exercises the DP scorer ahead of typing. */
    warm(theory) {
        try {
            if (!theory) return;
            this.mapper(theory).map(["TER", "PHEU", "TPHAL"], "terminal");
        } catch { /* fallback remains intact */ }
    }
    /** rows: [{ steps: [...] }] in preference order; textOf(stroke): that stroke's own
     * dictionary text, asked only when a map is worked out. */
    offer(theory, generation, word, rows, textOf = null) {
        try {
            if (!theory || !word || !rows?.length) return;
            const key = this.key(theory, generation, word), known = this.words.get(key)?.rows || new Map(), ordered = new Map();
            for (const row of rows) {
                const steps = row.steps.map(normalizeOutline), outline = steps.join("/");
                if (steps.length && !ordered.has(outline)) ordered.set(outline, known.get(outline) || { steps, carets: null });
            }
            for (const [outline, row] of known) if (!ordered.has(outline)) ordered.set(outline, row);
            this.words.delete(key); this.words.set(key, { theory, word, rows: ordered, textOf });
            while (this.words.size > this.limit) this.words.delete(this.words.keys().next().value);
        } catch { /* a word without maps uses the simple walk */ }
    }
    get(theory, generation, word) {
        const entry = this.words.get(this.key(theory, generation, word));
        if (!entry) return [];
        const out = [];
        for (const row of entry.rows.values()) {
            if (!row.carets) {
                try {
                    const texts = entry.textOf ? row.steps.map(step => { try { return entry.textOf(step) || ""; } catch { return ""; } }) : [];
                    row.carets = this.mapper(entry.theory).map(row.steps, entry.word, { texts }).carets || [];
                } catch { row.carets = []; }
            }
            if (row.carets.length === row.steps.length) out.push(row);
        }
        return out;
    }
    clear() { this.words.clear(); }
}
