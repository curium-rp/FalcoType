// Pure estimate of how far one stroke writes through a word, from its shape: left
// consonants, then vowels, then right consonants. Never a grade, and never used
// without a raw stroke. Output still corrects it as soon as text arrives.
import { handParts } from "../steno/stroke-geometry.js";

// One right-hand sound can take several keys (PB is n), so count sounds, not keys.
const SOUND_CHORDS = /PBLG|PBG|FP|RB|PB|PL|BG/g;

const isVowel = (letters, index) => {
    const letter = (letters[index] || "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
    return /^[aeiou]+$/u.test(letter) || letter === "y" && index > 0 && !isVowel(letters, index - 1);
};

// How much of a word the output itself accounts for. This comes first: when all of it
// fits, there is nothing to estimate. Spelling rules only let real output fit. Output
// split across strokes may write a doubled consonant once ("a par" for "appar"), and
// one written word may end in y where a suffix makes it i ("beauty" for "beautiful").
// The target's own spaces are passed, never matched: "doyou" is "do you".
export function outputMatch(letters, output) {
    const same = (a, b) => (a || "").toLowerCase() === (b || "").toLowerCase();
    const chars = output.filter(char => !/\s/u.test(char)), split = chars.length !== output.length;
    let matched = 0, written = 0;
    while (matched < letters.length && written < chars.length) {
        // Only a letter after the space moves past it: "do you" stands at "you|", not "|want".
        let next = matched;
        if (written) while (next < letters.length && /\s/u.test(letters[next])) next++;
        if (same(letters[next], chars[written])) { matched = next + 1; written++; }
        else if (split && matched && !isVowel(letters, matched) && same(letters[matched], letters[matched - 1])) matched++;
        else if (!split && written === chars.length - 1 && same(chars[written], "y") && same(letters[matched], "i")) { matched++; written++; }
        else break;
    }
    return { matched, full: written > 0 && written === chars.length };
}

// The letters a left-hand chord starts a word with, in steno key order. Only what the
// caret needs to tell a word's first stroke from a stray one: TK is d, S is s or a soft c.
const LEFT_LETTERS = [["STKPW", "z"], ["SKWR", "j"], ["TKPW", "g"], ["KWR", "y"], ["TPH", "n"], ["SR", "v"], ["SH", "sh"],
    ["TK", "d"], ["TP", "f"], ["TH", "th"], ["KW", "q"], ["KP", "x"], ["KH", "ch"], ["PW", "b"], ["PH", "m"], ["HR", "l"],
    ["S", "s", "c"], ["T", "t"], ["K", "k", "c"], ["P", "p"], ["W", "w"], ["H", "h"], ["R", "r"]];

/** Whether a stroke's shape can start this word: its left hand gives the first letter,
 * or with no left hand its vowel does. SEU starts "situation" and "cigar"; -S starts nothing. */
export function strokeStartsWord(letters, stroke) {
    const { number, left, vowel } = handParts(stroke), word = letters.join("").toLowerCase();
    if (number || /\d/u.test(stroke) || !word) return false;
    if (!left) return !!vowel.replace("*", "") && isVowel(letters, 0);
    return LEFT_LETTERS.some(([chord, ...starts]) => left.startsWith(chord) && starts.some(start => word.startsWith(start)));
}

export function strokeCaretAdvance(letters, from, stroke) {
    const { number, left, vowel, right } = handParts(stroke);
    if (number || /\d/u.test(stroke)) return from;
    const vowelKeys = vowel.replace("*", "");
    // A fingerspelled stroke writes one letter. With both hands, `*` only separates
    // a word stroke from its twin (TAO*EU from TAOEU), so the shape still counts.
    if (vowel.includes("*") && !right && (!left || !vowelKeys)) return Math.min(letters.length, from + 1);
    let index = from;
    // A doubled consonant is one sound, filled only once the next stroke moves past
    // it: AP is "ap", then RA is "para". A left hand starting with that letter
    // writes it itself, as K does in BAOBG/KAOEP for "bookkeep".
    const letter = (letters[index] || "").toLowerCase();
    if (index > 0 && letter && !isVowel(letters, index) && letter === letters[index - 1].toLowerCase() && left[0]?.toLowerCase() !== letter) index++;
    const skipVowels = () => { while (index < letters.length && isVowel(letters, index)) index++; };
    const skipConsonants = () => { while (index < letters.length && !isVowel(letters, index)) index++; };
    // KWR before a vowel only joins syllables, with no letter of its own (A/PAR/KWRA/TUS).
    const joiner = left === "KWR" && vowel && isVowel(letters, index);
    if (left && !joiner) { skipVowels(); skipConsonants(); }
    // Vowel keys are one sound, so usually one letter (KRAOE is "cre" of "create").
    if (vowelKeys) { skipConsonants(); if (index < letters.length) index++; }
    if (right) {
        // A right hand passes any other vowels first (RAOED is all of "read").
        skipVowels();
        // Stop at the sounds it has: TER takes the r of "terminal", not "rm".
        for (let sounds = right.replace(SOUND_CHORDS, "x").length; sounds && index < letters.length && !isVowel(letters, index); sounds--) index++;
    }
    return index;
}

/** Where the word at `index` starts and ends in `target` (an array of characters).
 * On a space, it is the word just written. */
export function wordBounds(target, index) {
    let start = index, end = index;
    while (start > 0 && !/\s/u.test(target[start - 1])) start--;
    while (end < target.length && !/\s/u.test(target[end])) end++;
    return { start, end };
}

/** The word the caret is in, with "|" where it stands ("ter|minal"), as tapes and recordings keep it. */
export function caretWord(target, index) {
    const at = Math.max(0, Math.min(target.length, index)), { start, end } = wordBounds(target, at);
    return `${target.slice(start, at).join("")}|${target.slice(at, end).join("")}`;
}

/** What a wrong stroke left unwritten, red at once in both modes: from the last good
 * caret to the item's end. A fingerspelled stroke misses one letter; a symbol the whole mark. */
export function missRange({ start, end, caret = start, letter = false, symbol = false }) {
    const from = Math.max(start, Math.min(end, caret));
    return { from, to: letter && !symbol ? Math.min(end, from + 1) : end };
}
