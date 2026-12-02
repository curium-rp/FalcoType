// What the lessons teach, for hints only: a dictionary can't say which of its
// outlines a learner met. Nothing here changes what a stroke types or what is accepted.
import { normalizeOutline } from "./keys.js";

// Each stroke's own glue and capital pick among a mark's strokes. This list only
// breaks a tie between strokes that do exactly the same thing, where fewest keys
// would hint one the lesson never taught (H-F for KW-PL, SKWR-R for Chapter 20's
// HRO*ER). Chapter 14 makes -Z the suffix key for {^s}, though -S writes the
// same. Plover has none.
const TAUGHT = { lapwing: new Set(["KW-PL", "KHR-PB", "#TPH-FPLT", "#TPH*FPLT", "KPA", "KPA*", "HRO*ER", "R*R", "-Z"].map(normalizeOutline)) };
export const isTaughtOutline = (theory, outline) => !!TAUGHT[theory]?.has(outline);

// Whether the lessons fold a suffix key into the stroke before it (KRAEUT/-Z as
// KRAEUTZ). Lapwing's Chapter 14 recommends not folding: a folded outline is
// accepted, as the translator writes it, but hinted only after the separate
// ending. Plover's own dictionary folds (TKAEUTS for "dates").
const FOLDS = { lapwing: false };
export const lessonFoldsSuffixKeys = theory => FOLDS[theory] ?? true;

// Under Auto a curly mark's plain form is its stand-in; a backtick or dash isn't.
const PLAIN = { "“": "\"", "”": "\"", "‘": "'", "’": "'", "…": "..." };
export const plainMark = mark => PLAIN[mark];

// Chapter 25, Emily's symbols: what each part of a starter stroke does. Which
// strokes those are comes from the provider that made them, not from this pattern.
const EMILY = /^([#STKPWHR]+)(A?)(O?)([*-]?)(E?)(U?)([FRPBLG]*)(T?)(S?)$/u;
const SPACING = { "": "attached both sides", A: "space before", O: "space after", AO: "space both sides" };
const repeats = { "": 1, S: 2, T: 3, TS: 4 };

export function emilyStrokeParts(stroke) {
    const match = EMILY.exec(stroke);
    if (!match) return null;
    const [, starter, a, o, star, e, u, , t, s] = match;
    return { starter, spacing: SPACING[a + o], capital: star === "*", variant: !!(e || u), repeat: repeats[t + s] };
}
export const emilyStrokeNote = stroke => {
    const parts = emilyStrokeParts(stroke);
    return parts && [`${parts.starter} symbol, ${parts.spacing}`, ...(parts.capital ? ["capitalizes the next word"] : []), ...(parts.repeat > 1 ? [`repeated ${parts.repeat} times`] : [])].join(", ");
};
