// @ts-check
// Shared keyboard highlight and key-mapping logic for Steno and QWERTY-steno boards.
// Pure, DOM-free module used by pre-drill (Practice), real-time reverse lookup (Book / English pool), and Replay.
import { parseStrokeKeys, normalizeOutline } from "./keys.js";
import { compareKeys } from "./feedback.js";

/** Default canonical steno key for every board position ID.
 * @type {Readonly<Record<string, string>>} */
export const OWN_STENO_KEY = Object.freeze({
  numberBar: "#",
  leftSUpper: "S-",
  leftSLower: "S-",
  leftT: "T-",
  leftK: "K-",
  leftP: "P-",
  leftW: "W-",
  leftH: "H-",
  leftR: "R-",
  leftA: "A-",
  leftO: "O-",
  leftStar: "*",
  rightStar: "*",
  leftStarUpper: "*",
  leftStarLower: "*",
  rightStarUpper: "*",
  rightStarLower: "*",
  rightE: "-E",
  rightU: "-U",
  rightF: "-F",
  rightR: "-R",
  rightP: "-P",
  rightB: "-B",
  rightL: "-L",
  rightG: "-G",
  rightT: "-T",
  rightS: "-S",
  rightD: "-D",
  rightZ: "-Z",
});

/** Chapter 25 (Emily's symbols/modifiers) tone groups by canonical steno key. */
export const EMILY_STENO_GROUPS = Object.freeze({
  "group-starter": Object.freeze(["S-", "K-", "W-", "H-"]),
  "group-spacing": Object.freeze(["A-", "O-"]),
  "group-capital": Object.freeze(["*"]),
  "group-variant": Object.freeze(["-E", "-U"]),
  "group-symbol": Object.freeze(["-F", "-R", "-P", "-B", "-L", "-G"]),
  "group-repeat": Object.freeze(["-T", "-S"]),
});

/** @type {readonly string[]} */
export const IDLE_LABEL_MODES = Object.freeze(["hide-all", "hide", "dim", "show"]);

/**
 * Whether an idle (unlit) board should stay visible when no hint is active.
 * Shared across Practice (drills + English words pool) and Book mode.
 *
 * @param {string} [presentation]
 * @param {{ idleLabels?: string } | null} [customLayout]
 * @returns {boolean}
 */
export function shouldShowIdleBoard(presentation, customLayout = null) {
  return presentation === "diagram" && customLayout?.idleLabels !== "hide-all";
}

/**
 * Whether an error-revealed hint stays visible after an Undo (`*`) step.
 * - `on-error`: word-level sticky until the word finishes, so same-word Undo
 *   always keeps the hint visible.
 * - `only-error` / `delay`: Option B — 1st Undo while an error is standing
 *   clears the red diff and holds the clean outline; a follow-up Undo when
 *   already clean clears the hint back to idle.
 *
 * @param {{ timing?: string, revealed?: boolean, hadError?: boolean, sameWord?: boolean }} [input]
 * @returns {boolean}
 */
export function retainErrorRevealOnUndo({ timing = "only-error", revealed = false, hadError = false, sameWord = true } = {}) {
  if (!sameWord || !revealed) return false;
  if (timing === "on-error") return true;
  return !!hadError;
}

/**
 * Whether a board hint should be shown for the current timing setting.
 * Shared across Practice (drills + English words pool) and Book mode.
 *
 * @param {{ timing?: string, forced?: boolean, errorRevealed?: boolean, delayReady?: boolean }} [input]
 * @returns {boolean}
 */
export function shouldRevealHint({ timing = "instant", forced = false, errorRevealed = false, delayReady = false } = {}) {
  if (forced) return true;
  if (timing === "off") return false;
  if (timing === "on-error" || timing === "only-error") return !!errorRevealed;
  if (timing === "delay") return !!delayReady || !!errorRevealed;
  return true;
}

/**
 * Resolve the canonical steno key assigned to a board position, respecting
 * customLayout.keyMap ("" means disabled/none) and legacy numberKeyAlt.
 * @param {string} positionId
 * @param {Record<string, any> | null | undefined} customLayout
 * @returns {string}
 */
export function positionStenoKey(positionId, customLayout) {
  const map = customLayout?.keyMap;
  if (map && Object.hasOwn(map, positionId)) return String(map[positionId] ?? "");
  if (positionId === "leftStar" || positionId === "rightStar") {
    const upperId = `${positionId}Upper`;
    const lowerId = `${positionId}Lower`;
    const hasUpper = !!(map && Object.hasOwn(map, upperId));
    const hasLower = !!(map && Object.hasOwn(map, lowerId));
    if (hasUpper || hasLower) {
      const upper = hasUpper ? String(map[upperId] ?? "") : "*";
      const lower = hasLower ? String(map[lowerId] ?? "") : "*";
      if (upper === lower) return upper;
      if (upper === "") return lower;
      if (lower === "") return upper;
      if (upper === "*" || lower === "*") return "*";
      return upper;
    }
    return "*";
  }
  if (positionId === "leftSUpper" && customLayout?.numberKeyAlt === "s1") return "#";
  return OWN_STENO_KEY[positionId] || "";
}

/**
 * Display label for a canonical steno key ("S-" -> "S", "-S" -> "S", "#" -> "#", "" -> "").
 * @param {string} stenoKey
 * @returns {string}
 */
export function positionLabel(stenoKey) {
  return stenoKey ? String(stenoKey).replace("-", "") : "";
}

/**
 * Shared board highlight descriptor for Practice (pre-drill & English pool),
 * Book (real-time lookup, commands, Emily symbols), and Replay.
 * @param {{ outline?: string, step?: number, compare?: string, partial?: boolean, tone?: string, keyGroups?: boolean }} [input]
 */
export function resolveBoardHighlight({
  outline = "",
  step = 0,
  compare = "",
  partial = false,
  tone = "",
  keyGroups = false,
} = {}) {
  const actual = String(compare || "");
  if (actual) {
    return {
      outline,
      step,
      compare: actual,
      tone: partial ? "half-diff" : "diff",
      severity: partial ? "partial" : "full",
      keyGroups: false,
    };
  }
  return {
    outline,
    step,
    compare: "",
    tone: tone || "theme",
    severity: partial ? "partial" : "full",
    keyGroups: !!keyGroups,
  };
}

/**
 * Compute per-canonical-steno-key tones for a single stroke brief.
 * @param {string} brief
 * @param {{ tone?: string, compare?: string, severity?: string, keyGroups?: boolean }} [options]
 * @returns {Map<string, string>}
 */
export function resolveStrokeKeyTones(brief, {
  tone = "theme",
  compare = "",
  severity = "full",
  keyGroups = false,
} = {}) {
  /** @type {Map<string, string>} */
  const tones = new Map();
  const expected = parseStrokeKeys(normalizeOutline(brief));

  if (tone === "diff" || tone === "half-diff") {
    const isHalf = tone === "half-diff" || severity === "partial";
    const actual = compare ? parseStrokeKeys(normalizeOutline(compare)) : null;
    const diff = compareKeys(expected || [], actual || []);
    for (const key of diff.extra) tones.set(key, isHalf ? "half-wrong" : "wrong");
    for (const key of diff.correct) tones.set(key, "correct");
    for (const key of diff.missing) tones.set(key, "expected");
    return tones;
  }

  if (!expected) return tones;

  if (tone === "theme" && keyGroups) {
    for (const [groupTone, keys] of Object.entries(EMILY_STENO_GROUPS)) {
      for (const key of keys) {
        if (expected.has(key)) tones.set(key, groupTone);
      }
    }
    for (const key of expected) {
      if (!tones.has(key)) tones.set(key, "theme");
    }
    return tones;
  }

  for (const key of expected) tones.set(key, tone);
  return tones;
}
