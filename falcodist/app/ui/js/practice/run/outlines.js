// Which outlines Practice accepts and teaches for a word, the path the strokes
// typed so far follow, where they put the caret, and how a wrong stroke is graded.
import { preloadedCandidates } from "../../steno/preloaded-lookup.js";
import { attemptedOutline, followsOutline, outlineSteps } from "../../steno/outline-preference.js";
import { helperCharacters } from "../../steno/text.js";
import { CaretMaps, wordCaret } from "../../caret/caret-position.js";
import { caretWord, outputMatch } from "../../caret/stroke-caret.js";
import { getStenoDictionarySnapshot, isDictReady, lookupOutline, lookupPhrase, normalizeOutline } from "../../steno-app/steno-dict.js";
import { getTheory } from "../../steno-app/steno-engine.js";
import { practiceCaretIndex } from "../practice-letters.js";
import { practice, englishOutlines, englishSteno, multiStrokePreference, currentPhrase } from "./run-state.js";
import { currentSplit, currentLetters } from "./grading.js";

// Short/Long and typed-path following are shared with the Book Helper.
export function outlineParts(outline) {
    return outlineSteps(outline);
}

export function followsPath(typed, outline) {
    return followsOutline(typed, outline);
}

const NO_CANDIDATES = Object.freeze({ key: "", list: [], paths: null, fingerspelled: false, pending: false });
let candidateMemo = NO_CANDIDATES;
/** Drops the remembered candidates: the dictionary, preference or run changed. */
export function forgetCandidates() { candidateMemo = NO_CANDIDATES; }

/** Every outline accepted for the word at `index` (lesson stroke, best, alternates), in preference order.
 *  paths: English reverse lookup's route per outline (its dictionary parts); null for a lesson's whole entries.
 *  pending: an English word whose reverse lookup is still coming; the list is the stand-in, for grading only. */
export function candidateInfo(index = practice.index) {
    const phrase = practice.phrases[index] || "";
    const pasted = practice.strokes[index] || "";
    const alternatives = practice.learn ? (practice.learn.queue[index]?.alts || []) : [];
    const pref = multiStrokePreference();
    // An English word has no authored outline: once reverse lookup is back, its outlines lead.
    const reverse = englishSteno() && !pasted && !!phrase;
    const key = `${phrase}\u0000${pasted}\u0000${alternatives.join("/")}\u0000${pref}\u0000${isDictReady() ? 1 : 0}\u0000${getStenoDictionarySnapshot()?.generation ?? ""}\u0000${reverse ? englishOutlines.stamp(phrase) : ""}\u0000${reverse && englishOutlines.pending(phrase) ? 1 : 0}`;
    if (candidateMemo.key === key) return candidateMemo;
    const found = reverse ? englishOutlines.outlines(phrase, pref) : null;
    if (found?.list.length) {
        const phrasing = new Set(found.list.filter((outline) => found.paths?.get(outline)?.phrasing));
        candidateMemo = { key, list: found.list, paths: found.paths, phrasing, fingerspelled: found.spelled, pending: false };
        return candidateMemo;
    }
    const lookup = phrase ? lookupPhrase(phrase) : { best: "", alts: [], fingerspelled: false };
    const fingerspelled = !!lookup.fingerspelled && !pasted;
    const raw = [pasted, ...alternatives, lookup.fingerspelled && pasted ? "" : lookup.best, ...(lookup.alts || [])];
    const pending = reverse && englishOutlines.pending(phrase);
    // A phrasing system's outline (Jeff phrasing's STWRU for "to") follows the
    // dictionary's whatever Short/Long says, marked, as Book's Phrase briefs
    // Auto. One the lesson itself names stays where the lesson puts it.
    const authored = new Set([pasted, ...alternatives].filter(Boolean).map(normalizeOutline));
    const phrasing = new Set((lookup.phrasing || []).filter((outline) => !authored.has(outline)));
    const ordered = preloadedCandidates(raw, pref);
    const list = [...ordered.filter((outline) => !phrasing.has(outline)), ...ordered.filter((outline) => phrasing.has(outline))];
    candidateMemo = { key, list, paths: null, phrasing, fingerspelled, pending };
    return candidateMemo;
}

export function candidateOutlines(index = practice.index) {
    return candidateInfo(index).list;
}

/** Candidates the strokes typed so far are still on, the user's picked outline first. */
export function livePaths() {
    const typed = practice.partialStrokes;
    const list = candidateOutlines().filter((outline) => followsPath(typed, outline));
    const picked = practice.activeOutline;
    if (picked && list.includes(picked)) return [picked, ...list.filter((outline) => outline !== picked)];
    return list;
}

/** The outline the board teaches: the picked alternate, else the preferred one still on path. */
export function activeOutline(index = practice.index) {
    const list = candidateOutlines(index);
    if (index !== practice.index) return list[0] || "";
    if (practice.activeOutline && list.includes(practice.activeOutline) && (!practice.partialStrokes.length || followsPath(practice.partialStrokes, practice.activeOutline))) return practice.activeOutline;
    return livePaths()[0] || list[0] || "";
}

export function expectedOutline(index) {
    return activeOutline(index);
}

export function resetStrokePath() {
    practice.partialOutput = "";
    practice.partialStrokes = [];
    practice.partialSeqs = [];
    practice.partialCarets = [];
    practice.activeOutline = "";
    practice.strokeStep = 0;
    practice.miss = null;
    practice.skipCandidate = null;
}

export const writtenSoFar = () => practice.partialCarets.at(-1) || 0;

const caretMaps = new CaretMaps();
/** Pre-builds the active theory's caret mapper ahead of the first partial stroke. */
export function warmPracticeCaretMaps(theory = getTheory()) {
    caretMaps.warm(theory);
}
/** A word's caret maps, from its own outlines, the one being followed first. */
function mapsFor(word, outlines) {
    const generation = getStenoDictionarySnapshot()?.generation;
    if (generation == null || !/^[\p{L}\p{N}]+$/u.test(word)) return [];
    const theory = getTheory();
    caretMaps.offer(theory, generation, word, outlines.filter(Boolean).map((outline) => ({ steps: outlineParts(outline) })),
        (step) => lookupOutline(step));
    return caretMaps.get(theory, generation, word);
}

/** Where accepted strokes put the caret in `phrase`: never back, and short of the end until the last one. */
export function strokeCaret(phrase, { strokes, output, from, outlines }) {
    const letters = helperCharacters(phrase), written = helperCharacters(output);
    const { index } = wordCaret({ letters, output: written, strokes, from, maps: () => mapsFor(phrase, outlines()) });
    return Math.min(letters.length - 1, Math.max(from, index, outputMatch(letters, written).matched));
}

/** The caret as drawn, in the form recordings keep. */
export function drawnCaret(split = currentSplit()) {
    return caretWord(helperCharacters(currentPhrase()), practiceCaretIndex(currentLetters(split)));
}

/** A wrong stroke's one grade: against the live path it most likely aimed at
 * (most shared keys; ties keep the preference order). */
export function gradeMiss(latest, before, target, output) {
    const step = practice.partialStrokes.length;
    const outline = attemptedOutline(latest, before, practice.partialStrokes) || target;
    const parts = outlineParts(outline), expected = parts[step] || "";
    const letters = helperCharacters(currentPhrase()).length;
    // A fingerspelled word misses one letter at a time.
    const letter = !!expected && parts.length > 1 && (candidateInfo().fingerspelled ||
        parts.length === letters && /^\p{L}$/u.test(lookupOutline(expected).trim()));
    return { stroke: latest, outline, step, expected, partial: parts.length > 1, letter, output };
}
