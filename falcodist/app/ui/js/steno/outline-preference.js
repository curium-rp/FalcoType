// @ts-check
// The Short/Long outline preference ("Outline preference" in Layout), shared
// by Practice and the Book Helper. It only decides which outline is shown
// first. It never changes what is accepted: the strokes already typed pick
// the outline they follow, whatever the preference.
//   terminal, Short: TERPL/TPHAL first. Typing TER switches to TER/PHEU/TPHAL.
//   terminal, Long:  TER/PHEU/TPHAL first. Typing TERPL switches to TERPL/TPHAL.
import { normalizeOutline, parseStrokeKeys } from "./keys.js";

/** @typedef {"short" | "long"} OutlinePreference */

/** @param {unknown} value @returns {OutlinePreference} */
export const outlinePreference = value => value === "long" ? "long" : "short";

/** Strokes of an outline as written (callers normalize when they need to).
 * @param {unknown} outline @returns {string[]} */
export const outlineSteps = outline => String(outline || "").split("/").map(step => step.trim()).filter(Boolean);

const keyCounts = new Map();
/** Physical keys pressed over the whole outline. @param {string} outline */
export function outlineKeyCount(outline) {
    if (!keyCounts.has(outline)) {
        if (keyCounts.size >= 2048) keyCounts.delete(keyCounts.keys().next().value);
        keyCounts.set(outline, outlineSteps(outline).reduce((total, stroke) => total + (parseStrokeKeys(stroke)?.size ?? stroke.length), 0));
    }
    return keyCounts.get(outline);
}

/** Whether the typed strokes are a prefix of the outline.
 * @param {readonly string[]} typed @param {string | readonly string[]} outline */
export function followsOutline(typed, outline) {
    const steps = typeof outline === "string" ? outlineSteps(outline) : outline;
    return typed.length <= steps.length && typed.every((stroke, index) => stroke === steps[index]);
}

/** Order two outlines by preference: fewer strokes first for Short (more for
 * Long), then fewer keys (more for Long). 0 when the preference has no say.
 * @param {{steps: number, keys: number}} a @param {{steps: number, keys: number}} b
 * @param {OutlinePreference} preference */
export function compareOutlinePreference(a, b, preference) {
    const direction = preference === "long" ? -1 : 1;
    return (a.steps - b.steps) * direction || (a.keys - b.keys) * direction;
}

/** The outline a wrong chord was most likely aiming at: of the outlines still
 * on the typed path, the one whose next stroke shares the most keys with it.
 * Ties keep the given order (Short/Long, phrase briefs), so the setting only
 * decides when the chord itself cannot. A chord counts as an attempt only when
 * it shares at least half the keys of the larger of the two strokes; anything
 * less (TKOG "dog" for machine's PHAUBG, one shared -G) is another word, and
 * null leaves the grading to the preferred outline.
 *   preference, Long: PREFRP-D → PREFRPBS (6 keys shared), not PRE (3).
 *   "in the", Auto:   TP-T → TPH-T (3 shared), not TPH (2).
 * @param {string} stroke @param {readonly string[]} outlines in preference order
 * @param {readonly string[]} [typed] */
export function attemptedOutline(stroke, outlines, typed = []) {
    const keys = parseStrokeKeys(normalizeOutline(stroke));
    if (!keys?.size) return null;
    let best = null, most = 0;
    for (const outline of outlines) {
        const steps = outlineSteps(outline), next = steps[typed.length];
        if (!next || !followsOutline(typed, steps)) continue;
        const want = parseStrokeKeys(normalizeOutline(next));
        if (!want?.size) continue;
        let shared = 0;
        for (const key of keys) if (want.has(key)) shared++;
        if (shared * 2 >= Math.max(keys.size, want.size) && shared > most) { best = outline; most = shared; }
    }
    return best;
}

/** How close a chord is to a stroke: the shared share of the larger of the two,
 * or 0 under the half that counts as an attempt (see attemptedOutline).
 * @param {string} stroke @param {string} want */
export function strokeOverlap(stroke, want) {
    const keys = parseStrokeKeys(normalizeOutline(stroke)), wanted = parseStrokeKeys(normalizeOutline(want));
    if (!keys?.size || !wanted?.size) return 0;
    let shared = 0;
    for (const key of keys) if (wanted.has(key)) shared++;
    const larger = Math.max(keys.size, wanted.size);
    return shared * 2 >= larger ? shared / larger : 0;
}

/** The outlines still on the typed path, in preference order; a picked
 * outline goes first while it still follows.
 * @param {readonly string[]} outlines @param {readonly string[]} typed
 * @param {OutlinePreference} preference @param {string} [picked] */
export function preferredOutlines(outlines, typed, preference, picked = "") {
    const unique = [...new Set(outlines.map(value => normalizeOutline(value)).filter(Boolean))];
    const ordered = unique.map((outline, order) => ({ outline, order, steps: outlineSteps(outline).length, keys: outlineKeyCount(outline) }))
        .sort((a, b) => compareOutlinePreference(a, b, preference) || a.order - b.order).map(row => row.outline);
    const live = ordered.filter(outline => followsOutline(typed, outline));
    return picked && live.includes(picked) ? [picked, ...live.filter(outline => outline !== picked)] : live;
}
