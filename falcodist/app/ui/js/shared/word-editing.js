// Delete correct words and Skip words: one rule for Practice and Book.
//
// Each mode compares a typed word with a book word its own way (Practice by
// its case and space settings, Book by its punctuation mode) and hands the
// result here as { complete, prefix }: complete, the word is typed right;
// prefix, everything typed so far is right but the word is not finished.
// What Practice's Learning and Drill do with a skipped word is theirs; it
// never changes what is skipped or how a skipped word looks.

// A word or target takes the drawer's values and keeps them, so replay and Undo
// agree with what was typed: a Practice word while it has no input, a Book target
// when it is selected (or at once before the run's first input). A change applies
// from the next word or target.
export function editingPolicy(drawer) {
    return Object.freeze({ deleteCorrectWords: !!drawer?.delete_correct_words, skipWords: !!drawer?.skip_words });
}

// A finished correct word stays locked unless Delete correct words is on. A
// skipped word was never correct, so it can always be reopened.
export function wordLocked(policy, correct) {
    return !!correct && !policy.deleteCorrectWords;
}

const letters = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * One-word lookahead: does this typed word move past the current book word?
 *   current  the current book word (text)
 *   attempt  the typed word being compared with it (text)
 *   closed   more input follows the attempt
 *   own      attempt vs current; same: attempt vs the next word;
 *   after    the typed word after the attempt vs the next word (null if none)
 * Returns { skip: "before" } when the attempt is the next word itself (nothing
 * was typed for the current one), { skip: "with" } when the attempt was the
 * current word's try and the following typed word is the next word,
 * { pending: "attempt" | "following" } when that typed word is still a right
 * prefix of the next word, or null. A case or punctuation slip, or a word
 * still being typed toward the current word, belongs to the current word.
 */
export function decideSkip({ current, attempt, closed, own, same, after = null }) {
    if (own.complete || !attempt) return null;
    const lower = attempt.toLowerCase();
    const ambiguous = letters(current) === letters(attempt) ||
        !closed && (current.toLowerCase().startsWith(lower) || own.prefix);
    if (!ambiguous && same.complete) return { skip: "before" };
    if (after?.complete) return { skip: "with" };
    if (!ambiguous && same.prefix) return { pending: "attempt" };
    if (after?.prefix) return { pending: "following" };
    return null;
}

// A word moved past unfinished: each letter typed right stays finished, a
// letter typed wrong is red, and a letter never typed is missed (dim red).
// `equal(index)` grades the letter typed at that position; `reached` letters
// count as written even with no text for them (Practice's stroke caret).
export function skippedWordStates(length, typedLength, equal, reached = 0) {
    return Array.from({ length }, (_, index) =>
        index < reached ? "done" : index >= typedLength ? "missed" : equal(index) ? "done" : "wrong");
}
