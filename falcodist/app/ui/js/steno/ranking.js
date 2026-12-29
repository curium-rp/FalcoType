// Suggestion order is separate from dictionary translation and input acceptance.
import { formatKeys, normalizeOutline, parseStrokeKeys } from "./keys.js";
import { compareOutlinePreference, outlineKeyCount } from "./outline-preference.js";

// Same key count as Practice's Short/Long order (outline-preference.js).
export const helperOutlineKeyCount = outline => outlineKeyCount(normalizeOutline(outline));
const keyCount = helperOutlineKeyCount;
// A passing route glues onto earlier text and fixes it later (SEU {^cy} in
// SEU/KHAOU/WAEUGS writes "thecy" first): accepted, below a clean entry. A
// folded suffix key the lessons don't teach (Lapwing's EUPB/TKAEUTZ) comes last.
export const compareHelperPathTiers = (a, b) => (a.guidance_rank || 0) - (b.guidance_rank || 0) || (a.repair_rank || 0) - (b.repair_rank || 0) ||
    (a.composition_rank || 0) - (b.composition_rank || 0) || (a.join_rank || 0) - (b.join_rank || 0) || Number(!!a.passing) - Number(!!b.passing) || (a.case_rank || 0) - (b.case_rank || 0) ||
    (a.punctuation_rank || 0) - (b.punctuation_rank || 0) || (a.formatting_rank || 0) - (b.formatting_rank || 0) || (a.fold_rank || 0) - (b.fold_rank || 0);
// Two strokes for one ending entry (-Z and -S both {^s}) tie on keys; the
// lesson's leads. A rank of each path alone, so the order stays transitive.
const endingRank = path => Number(!!path.ending && !path.ending.taught);
// Outlines as the board shows them: an ending's strokes after the same word
// strokes read as one, "EUPB/TKAEUT/-Z, -S". Paths in their order.
const helperEndingLabel = (base, endings, tail) => `${base}/${endings.join(", ")}${tail ? `/${tail}` : ""}`;
export function helperOutlineLabels(paths) {
    const groups = new Map(), rows = [];
    for (const path of paths) {
        const lead = path.steps.slice(0, path.leading_steps || 0).join("/");
        const key = path.ending ? `${path.span.end}|${lead}|${path.ending.base}|${path.ending.key}|${path.ending.tail}` : null;
        if (key && groups.has(key)) { groups.get(key).endings.push(path.ending.outline); continue; }
        const row = { outline: path.outline, base: key && [lead, path.ending.base].filter(Boolean).join("/"), tail: path.ending?.tail, endings: key ? [path.ending.outline] : [] };
        if (key) groups.set(key, row);
        rows.push(row);
    }
    return rows.map(row => row.endings.length ? helperEndingLabel(row.base, row.endings, row.tail) : row.outline);
}
export const sameHelperPathTier = (a, b) => compareHelperPathTiers(a, b) === 0;

// A provider's reverse lookup as suggestions. A phrasing system writes the same
// text with many strokes: STWRU, STWRUD, STKPWHRU and STKPWHRUD are all "to"
// (the -D tense and the STKPWHR starter add nothing to it). Every result writes
// the text asked for, so one that only adds keys to another is a near-copy:
// still written when typed, never suggested. STWRU stays.
export function suggestedReverse(provider, text) {
    const results = provider.reverseLookup(text);
    if (!provider.phrasing || results.length < 2) return results;
    const keys = results.map(steps => steps.map(parseStrokeKeys));
    const covers = (a, b) => a.length === b.length && b.every((stroke, i) => [...stroke].every(key => a[i].has(key)));
    return results.filter((_, i) => !keys.some((other, j) => j !== i && covers(keys[i], other) && (!covers(other, keys[i]) || j < i)));
}
// The dictionary comes first: a phrasing outline is suggested only where no
// dictionary outline for the same text is as short (fewer strokes, then fewer
// keys). TO beats STWRU for "to", TOB beats STWRUB for "to be"; SWRA stays for
// "I can" when the dictionary has nothing shorter. A hidden one still types.
const outlineSize = outline => { const steps = normalizeOutline(outline).split("/").filter(Boolean); return { steps: steps.length, keys: keyCount(steps.join("/")) }; };
export function phrasingBeaten(outline, dictionaryOutlines) {
    const own = outlineSize(outline);
    return dictionaryOutlines.some(other => compareOutlinePreference(outlineSize(other), own, "short") <= 0);
}
// A phrase brief: one stroke over several words of the target, or an outline
// from a phrasing system (Jeff phrasing's STWRU for "to"). The Phrase briefs
// setting orders them: Auto after the dictionary's outlines, Prefer first. It
// only orders suggestions; what a stroke types never changes.
export const isPhraseBrief = path => (!!path.phrase || !!path.phrasing) && !path.spam;

// A starter system makes every spacing of a mark, so at a unit start {^} and {}
// write the same. Show one stroke per effect; the others are still accepted.
export function distinctStarterPaths(paths, selected) {
    const effect = path => JSON.stringify([path.text, path.span.end, path.format_after?.case_next || null, !!path.format_after?.attach_next]);
    const seen = new Set(selected.emily ? [effect(selected)] : []);
    return paths.filter(path => {
        if (!path.emily) return true;
        if (seen.has(effect(path))) return false;
        seen.add(effect(path)); return true;
    });
}

// A leading command stands alone on the board; it never joins a word in the
// list. For "It" the board shows KPA*, then EUT, and the list holds only words.
// A word pick keeps the shown command when it can. Other commands with the same
// word (KPA) are returned for the hover, not the list.
// A phrase brief is marked (brief: board.js gives it its border) and, when it
// covers other words than the hint's, names them for the hover (writes "to be"
// for TOB under "to").
// options: Short/Long preference and Phrase briefs mode, for compact's slots.
export function helperBoardChoices(alternatives, selected, candidates, step = 0, mode = "compact", options = {}) {
    const split = path => ({ lead: path.steps.slice(0, path.leading_steps || 0).join("/"),
        word: path.steps.slice(path.leading_steps || 0).join("/") });
    const own = split(selected), words = [], commands = [];
    const seenWords = new Set([own.word]), seenCommands = new Set([own.lead]);
    // Only paths that follow the strokes already typed can still be picked.
    const typed = selected.steps.slice(0, step), follows = path => typed.every((stroke, i) => path.steps[i] === stroke);
    // When the dictionary holds the word in its own case ("The" = #-T), that is
    // the word: an outline in another case (-T after KPA) stays accepted but isn't
    // offered. Only a word with no such entry ("It") offers commands + words.
    const exact = candidates.some(path => path.span.start === selected.span.start && !path.case_rank && !path.composition_rank && !path.guidance_rank);
    // The hint's own ending's other strokes (-S after EUPB/TKAEUT) go in the
    // hover on the ending's step too.
    const group = path => path.ending ? `${path.span.end}|${path.ending.base}|${path.ending.key}|${path.ending.tail}` : null;
    const ownGroup = group(selected);
    for (const path of alternatives) {
        if (exact && path.case_rank) continue;
        // A retro fix route (T/KPA*D) is named in the hover, never a word pill,
        // and so is a folded suffix key the lessons don't teach (EUPB/TKAEUTZ).
        if (path.repair_rank || path.fold_rank) continue;
        const { word } = split(path);
        if (!word || seenWords.has(word)) continue;
        seenWords.add(word);
        const keep = candidates.find(row => row.span.end === path.span.end && split(row).word === word && split(row).lead === own.lead);
        // Listed by the word's dictionary parts (alternativeParts).
        const brief = isPhraseBrief(path), writes = brief && path.span.end !== selected.span.end ? (path.text || "").trim() || null : null;
        words.push({ outline: (keep || path).outline, label: word, steps: word.split("/"), pieces: wordPieces(path), brief, writes });
    }
    const endings = ownGroup ? [...new Set(candidates.filter(path => path.outline !== selected.outline && group(path) === ownGroup &&
        split(path).lead === own.lead && follows(path)).map(path => path.ending.outline))] : [];
    // The hint's ending folded into the stroke before it: EUPB/TKAEUT/-Z as EUPB/TKAEUTZ.
    // The root's last stroke with the hint's own ending key in it, not another
    // ending's fold (EUPB/TKAEUTZ for -Z, never EUPB/TKAEUTS).
    const base = selected.ending?.base.split("/") || [], tail = selected.ending?.tail ? selected.ending.tail.split("/") : [];
    const ending = selected.ending && !selected.ending.outline.includes("/") && parseStrokeKeys(selected.ending.outline), last = base.length && parseStrokeKeys(base.at(-1));
    const foldedStroke = ending && last ? formatKeys(new Set([...last, ...ending])) : null;
    const folds = word => !!foldedStroke && word.length === base.length + tail.length && base.slice(0, -1).every((stroke, i) => word[i] === stroke) &&
        normalizeOutline(word[base.length - 1]) === normalizeOutline(foldedStroke) && tail.every((stroke, i) => word[base.length + i] === stroke);
    const fold = base.length ? candidates.find(path => path.fold_rank && path.span.start === selected.span.start && path.span.end === selected.span.end &&
        follows(path) && folds(split(path).word.split("/"))) : null;
    for (const path of candidates) {
        const { lead, word } = split(path);
        if (!lead || word !== own.word || path.span.end !== selected.span.end || seenCommands.has(lead) || !follows(path)) continue;
        seenCommands.add(lead);
        // A bundle (SP-S/KPA) reads its strokes' notes in order: "No space + Cap next".
        const notes = [...new Set((path.step_notes || []).slice(0, path.leading_steps || 1).filter(Boolean))];
        commands.push({ outline: path.outline, label: lead, note: notes.join(" + ") });
    }
    // Routes that type the word and then fix it with a retro stroke
    // (SP-S, KAT, then KA*PD): accepted, named in the hover, never a pill.
    // One route per fix stroke: SP-S and TK-LS both write {^^}, so one is enough.
    const fixes = new Set();
    const repairs = candidates.filter(path => path.repair_rank && path.outline !== selected.outline &&
        path.span.start === selected.span.start && path.span.end === selected.span.end && follows(path))
        .filter(path => {
            const at = (path.step_operations || []).findIndex(ops => ops?.includes("retro-case") || ops?.includes("retro-space"));
            const fix = path.steps[at < 0 ? path.steps.length - 1 : at];
            return !fixes.has(fix) && fixes.add(fix);
        })
        .slice(0, 2).map(path => ({ outline: path.outline, label: path.steps.join(", ").replace(/, ([^,]+)$/u, ", then $1") }));
    const listed = mode === "off" ? [] : alternativeParts(words, { outline: selected.outline, steps: own.word.split("/"), pieces: wordPieces(selected) },
        Math.max(0, step - (selected.leading_steps || 0)), mode, options);
    return { words: listed, commands, repairs, endings, fold: fold?.outline || null };
}

const EMPTY_BOARD_CHOICES = Object.freeze({ words: [], commands: [], repairs: [], endings: [], fold: null });

/**
 * Filter verified HelperResolver candidates to the alternatives shown on the board
 * and build the pills + hover metadata. Shared by Book and English-steno Practice
 * so both apply the exact same tier, folded-suffix, starter-stroke, command-step
 * and dictionary-part rules.
 */
export function helperBoardAlternatives(candidates, selected, {
    step = 0,
    typed = null,
    mode = "compact",
    preference = "short",
    phraseMode = "auto",
    targetEnd = selected?.span?.end,
    symbolEnds = null,
    punctuationMode = "strict",
    requireRemaining = false,
} = {}) {
    if (!selected || !candidates?.length) return EMPTY_BOARD_CHOICES;
    const prefix = typed ?? selected.steps.slice(0, step);
    const sameUnit = path => path.span.end === targetEnd || symbolEnds?.includes(path.span.end);
    const sameTier = path => sameHelperPathTier(path, selected) ||
        punctuationMode === "auto" && path.symbol_only && selected.symbol_only &&
        sameHelperPathTier({ ...path, punctuation_rank: 0 }, { ...selected, punctuation_rank: 0 });
    // A one-stroke symbol shows the strokes that fit here: the same written
    // mark, or the exact one, with the right capital for the next word. Every
    // other stroke is still accepted, and still graded if it is typed.
    const fitting = path => path.steps.length === 1 && (path.next_rank || 0) === (selected.next_rank || 0) &&
        (!path.punctuation_rank || path.text.trim() === selected.text.trim());
    const oneStrokeSymbol = !!selected.symbol_only && selected.steps.length === 1;
    // Over other words than the hint: an attached ending to the unit's end, or
    // a phrase brief from this word (TOB "to be" under TO, TO under TOB), as
    // clean as the hint. Unrelated later-word spans stay out of this list.
    const briefSpan = path => isPhraseBrief(path) || isPhraseBrief(selected);
    const otherSpan = path => (sameUnit(path) && sameUnit(selected) || briefSpan(path)) && compareHelperPathTiers(path, selected) <= 0 &&
        (!oneStrokeSymbol || !selected.spam && fitting(path));
    // An attached ending leads so a long alias list can't bury it; a phrase
    // brief keeps the candidates' order (the Phrase briefs mode's).
    const leads = path => path.span.end !== selected.span.end && !briefSpan(path);
    const alternatives = distinctStarterPaths(candidates.filter(path => path.outline !== selected.outline &&
        path.span.start === selected.span.start &&
        (path.span.end === selected.span.end ? oneStrokeSymbol ? fitting(path) : path.direct || sameTier(path) : otherSpan(path)) &&
        (!requireRemaining || path.steps.length > prefix.length) &&
        prefix.every((stroke, index) => path.steps[index] === stroke)), selected)
        .sort((a, b) => Number(leads(b)) - Number(leads(a)) || (leads(a) && leads(b) ? b.span.end - a.span.end : 0));
    const listOptions = { preference, phraseMode };
    const listMode = mode === "off" || step < (selected.leading_steps || 0) ? "off" : mode;
    if (oneStrokeSymbol) {
        return {
            ...EMPTY_BOARD_CHOICES,
            words: listMode === "off" ? [] : alternativeParts(alternatives.map(path => ({ outline: path.outline, steps: path.steps, pieces: null })),
                { outline: selected.outline, steps: selected.steps, pieces: null }, step, listMode, listOptions),
        };
    }
    return helperBoardChoices(alternatives, selected, candidates, step, listMode, listOptions);
}

const ALTERNATIVE_LIMIT = 4;

// A path's dictionary parts after its leading commands (KPA*), counted from the
// word's first stroke; null when they don't cover the word's strokes.
export function wordPieces(path) {
    const lead = path.leading_steps || 0;
    if (!path.pieces) return null;
    const rest = path.pieces.filter(piece => piece.start >= lead);
    if (rest.reduce((count, piece) => count + piece.steps.length, 0) !== path.steps.length - lead) return null;
    return rest.map(piece => ({ ...piece, start: piece.start - lead }));
}

/**
 * The other outlines as the board lists them. Parts that mix and match never
 * multiply into a wall of near-copies (hypermixolydian: {hyper^} has 2 outlines,
 * mixolydian 5, so 9 routes): the list follows the word's dictionary parts.
 * - A whole-word entry shows in full, every one alike.
 * - Word + ending ({^s}): each root with the ending's strokes, "E/TKEUT/-S, -Z";
 *   on the ending's stroke, its other strokes ("-Z").
 * - Built from more parts: the part being typed, one part at a time until the
 *   word is done. A pick keeps the hint's other parts where a route has them.
 * - Another breakdown with no more parts than the hint's shows in full; one
 *   with more parts (hyper + mix + ol + ... against hyper + mixolydian) is still
 *   accepted, not listed.
 * Compact: outlines that share the next stroke are one (they part as it is
 * typed), those sharing the hint's next stroke wait for where they differ, and
 * at most `limit` show (compactAlternatives: both ends of Short/Long, phrase
 * briefs by the Phrase briefs mode). "all": every outline of the part being typed and the
 * parts after it, grouped by part, the hint's own marked current.
 * rows: { outline, steps, pieces, label? } in hint order, each on the typed
 * strokes; hint: { outline, steps, pieces }; one frame for all steps; step: the
 * next stroke's index.
 * rows may carry brief (a phrase brief) and writes (its words), kept on their items.
 * options: { preference: Short/Long, phraseMode: Phrase briefs, limit }.
 * @returns {{ outline: string, label: string, group?: string, typed?: number, current?: boolean, brief?: boolean, writes?: string }[]}
 */
export function alternativeParts(rows, hint, step = 0, mode = "compact", { preference = "short", phraseMode = "auto", limit = ALTERNATIVE_LIMIT } = {}) {
    const all = mode === "all";
    const recipe = row => row.pieces?.length > 1 ? row.pieces.map(piece => piece.key).join("\u0001") : null;
    const own = recipe(hint), mine = own ? hint.pieces : [];
    const whole = [], same = [], other = [];
    for (const row of rows) {
        if (row.outline === hint.outline) continue;
        const key = recipe(row);
        if (!key) whole.push(row);
        else if (key === own) same.push(row);
        else if (!own || row.pieces.length <= mine.length) other.push(row);
    }
    // A phrase brief keeps its mark and words (board.js shows them).
    const mark = row => ({ ...(row.brief ? { brief: true } : {}), ...(row.writes ? { writes: row.writes } : {}) });
    const items = whole.map(row => ({ outline: row.outline, label: row.label ?? row.outline, ...mark(row) }));
    // The hint's own route counts among its recipe's: its ending is one of its root's.
    const pool = own ? [hint, ...same] : [];
    // Compact: one per next stroke, none on the hint's own next stroke.
    const nexts = new Set();
    const fresh = (steps, at, hintNext) => {
        const next = steps[at];
        if (all) return true;
        if (next === undefined || next === hintNext || nexts.has(next)) return false;
        nexts.add(next); return true;
    };
    // The route through `outline` at part i that keeps most of the hint's other parts.
    const pick = (i, outline) => {
        let best = null, score = -1;
        for (const row of pool) {
            if (row.pieces[i].outline !== outline) continue;
            const kept = row.pieces.filter((piece, j) => piece.outline === mine[j].outline).length;
            if (kept > score) { best = row; score = kept; }
        }
        return best?.outline;
    };
    const outlinesAt = (i, keep = () => true) => [...new Set(pool.filter(keep).map(row => row.pieces[i].outline))];
    const current = own ? mine.findIndex(piece => step < piece.start + piece.steps.length) : -1;
    if (current >= 0) {
        const bundle = mine.length === 2 && mine[1].suffix;
        const last = all ? (bundle ? current : mine.length - 1) : current;
        for (let i = current; i <= last; i++) {
            // A suffix part reads as one: "-s", "-ing".
            const part = mine[i], typed = i === current ? step - part.start : 0;
            // "all" groups the list by part; compact has no groups.
            const grouped = all ? { group: part.suffix && part.text ? `-${part.text}` : part.text || part.outline } : {};
            const atPart = bundle && i === 1 ? row => row.pieces[0].outline === mine[0].outline : () => true;
            const options = outlinesAt(i, atPart).filter(outline => outline !== part.outline);
            nexts.clear();
            const chosen = options.filter(outline => fresh(outline.split("/"), typed, part.steps[typed]));
            const label = outline => bundle && i === 0 ? `${outline}/${outlinesAt(1, row => row.pieces[0].outline === outline).join(", ")}` : outline;
            if (all && chosen.length) items.push({ outline: hint.outline, label: label(part.outline), ...grouped, typed, current: true });
            for (const outline of chosen) {
                const to = pick(i, outline);
                if (to) items.push({ outline: to, label: label(outline), ...grouped, typed });
            }
        }
    }
    // Other breakdowns, in full, where they leave the hint's route.
    nexts.clear();
    for (const row of other) if (fresh(row.steps, step, hint.steps[step]))
        items.push({ outline: row.outline, label: row.label ?? row.outline, typed: step, ...mark(row), ...(all ? { group: "other routes" } : {}) });
    const seen = new Set();
    const unique = items.filter(item => !seen.has(`${item.outline}|${item.label}`) && seen.add(`${item.outline}|${item.label}`));
    return all ? unique : compactAlternatives(unique, preference, phraseMode, limit);
}

// Compact: the side the Phrase briefs mode favors takes the slots, and the
// other side always keeps one, in the list's order.
// - Auto: the word's outlines lead, from both ends of Short/Long (half the
//   slots nearest the preference, the rest from the other end: Long for "To"
//   keeps the two longest and still TO). Then phrase briefs, at least one.
// - Prefer: phrase briefs lead, shortest first (orderHelperPaths); then the
//   word's own outlines, at least one, nearest Short/Long, to type it word by word.
// At most limit + 1 pills, when both sides are full.
function compactAlternatives(items, preference, phraseMode, limit) {
    if (items.length <= limit) return items;
    const prefer = phraseMode === "prefer";
    const main = items.filter(item => !!item.brief === prefer), minor = items.filter(item => !!item.brief !== prefer);
    const picked = prefer ? main.slice(0, limit) : bothEnds(main, preference, limit);
    const chosen = new Set([...picked, ...minor.slice(0, Math.max(minor.length ? 1 : 0, limit - picked.length))]);
    return items.filter(item => chosen.has(item));
}
function bothEnds(items, preference, limit) {
    if (items.length <= limit) return items;
    const half = Math.ceil(limit / 2), other = preference === "long" ? "short" : "long";
    const size = item => { const outline = normalizeOutline(item.outline); return { item, steps: outline.split("/").length, keys: keyCount(outline) }; };
    const far = items.slice(half).map(size).sort((a, b) => compareOutlinePreference(a, b, other)).slice(0, limit - half).map(row => row.item);
    return [...items.slice(0, half), ...far];
}

export function orderHelperPaths(paths, preference = "short", selected = "", phraseMode = "auto", symbolSystem = "lesson") {
    const direction = preference === "long" ? -1 : 1;
    // Once the writer uses a starter chord, its exact strokes lead Chapter 20's.
    const symbolRank = path => symbolSystem === "emily" && path.emily && !path.punctuation_rank && !path.spam ? -0.5 : path.lesson_rank || 0;
    return paths.map((path, order) => ({ path, order })).sort((a, b) => {
        const briefs = phraseMode === "prefer" && isPhraseBrief(a.path) && isPhraseBrief(b.path);
        const phraseOrder = ((phraseMode === "prefer" ? -1 : 1) * (Number(isPhraseBrief(a.path)) - Number(isPhraseBrief(b.path)))) ||
            (briefs ? b.path.span.end - a.path.span.end : 0);
        if (phraseOrder) return phraseOrder;
        // Prefer's briefs over the same words: the shortest leads whatever
        // Short/Long says (a brief is there to save strokes), the dictionary's
        // before a phrasing system's at a tie. "to be": TOB, not STWRUB.
        if (briefs) return compareHelperPathTiers(a.path, b.path) ||
            (a.path.lexical_steps ?? a.path.steps.length) - (b.path.lexical_steps ?? b.path.steps.length) ||
            (a.path.command_rank || 0) - (b.path.command_rank || 0) ||
            (a.path.formatting_steps || 0) - (b.path.formatting_steps || 0) ||
            keyCount(a.path.lexical_outline ?? a.path.outline) - keyCount(b.path.lexical_outline ?? b.path.outline) ||
            Number(!!a.path.phrasing) - Number(!!b.path.phrasing) || a.order - b.order;
        // Short/Long is a word-outline preference. A punctuation target follows
        // the lesson, and must not prefer typing a spaced symbol and repairing it
        // over one chord.
        const symbolsA = !!a.path.symbol_only, symbolsB = !!b.path.symbol_only;
        if (symbolsA !== symbolsB) return Number(symbolsB) - Number(symbolsA);
        // A capital only a later command can add doesn't outweigh one stroke for a
        // whole repeated mark ("..."); a wrong capital still does. Keep every key
        // unary so the comparator is always a strict weak ordering.
        const effectiveNextRank = path => path.spam && (path.next_rank || 0) < 2 ? 0 : path.next_rank || 0;
        const spamSpan = path => path.spam ? path.span.end : 0;
        if (symbolsA) return effectiveNextRank(a.path) - effectiveNextRank(b.path) ||
            symbolRank(a.path) - symbolRank(b.path) ||
            spamSpan(b.path) - spamSpan(a.path) ||
            (a.path.next_rank || 0) - (b.path.next_rank || 0) ||
            // Both fit here, so glue that nothing needs loses.
            Number(!!a.path.format_after?.attach_next) - Number(!!b.path.format_after?.attach_next) ||
            (a.path.punctuation_rank || 0) - (b.path.punctuation_rank || 0) ||
            // A capital led through an opening mark: KPA* before KPA, as for a word.
            (a.path.command_rank || 0) - (b.path.command_rank || 0) ||
            a.path.steps.length - b.path.steps.length ||
            keyCount(a.path.outline) - keyCount(b.path.outline) || a.order - b.order;
        // Short/Long chooses among whole-word entries before composed
        // stem/affix fallbacks; it must not manufacture a longer word recipe.
        return compareHelperPathTiers(a.path, b.path) ||
            ((a.path.lexical_steps ?? a.path.steps.length) - (b.path.lexical_steps ?? b.path.steps.length)) * direction ||
            (a.path.command_rank || 0) - (b.path.command_rank || 0) ||
            (a.path.formatting_steps || 0) - (b.path.formatting_steps || 0) ||
            (a.path.formatting_keys || 0) - (b.path.formatting_keys || 0) ||
            (keyCount(a.path.lexical_outline ?? a.path.outline) - keyCount(b.path.lexical_outline ?? b.path.outline)) * direction ||
            endingRank(a.path) - endingRank(b.path) || a.order - b.order;
    })
        .map(item => item.path).sort((a, b) => (b.outline === selected) - (a.outline === selected));
}
