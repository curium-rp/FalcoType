// @ts-check
// Pure English-stenotype stroke normalization; no dictionaries or app state.
const STENO_ORDER = [
  "#", "S-", "T-", "K-", "P-", "W-", "H-", "R-", "A-", "O-", "*",
  "-E", "-U", "-F", "-R", "-P", "-B", "-L", "-G", "-T", "-S", "-D", "-Z",
];
const KEY_CHARS = "#STKPWHRAO*EUFRPBLGTSDZ";
const RIGHT_START = 11; // index of "-E"
const MIDDLE_BITS = 0b1_1111 << 8; // A- O- * -E -U
const RIGHT_BITS = 0b11_1111_1111 << 13; // -F .. -Z
const LEFT_BANK = ["S-", "T-", "K-", "P-", "W-", "H-", "R-"];
const MIDDLE_BANK = ["A-", "O-", "*", "-E", "-U"];
const RIGHT_BANK = ["-F", "-R", "-P", "-B", "-L", "-G", "-T", "-S", "-D", "-Z"];
/** @type {Readonly<Partial<Record<string, string>>>} */
const NUMBER_KEYS = {
  "1": "S-", "2": "T-", "3": "P-", "4": "H-", "5": "A-",
  "0": "O-", "6": "-F", "7": "-P", "8": "-L", "9": "-T",
};
const DIGIT_BY_INDEX = new Array(23).fill("");
/** @type {Int8Array} */
const CHAR_FIRST = new Int8Array(128).fill(-1);
/** @type {Int8Array} */
const CHAR_SECOND = new Int8Array(128).fill(-1);
/** @type {Int8Array} */
const DIGIT_INDEX = new Int8Array(128).fill(-1);
let NUMBER_DIGIT_MASK = 0;
for (let i = 1; i < STENO_ORDER.length; i++) {
  const code = KEY_CHARS.charCodeAt(i);
  if (CHAR_FIRST[code] < 0) CHAR_FIRST[code] = i;
  else CHAR_SECOND[code] = i;
}
for (const [digit, key] of Object.entries(NUMBER_KEYS)) {
  const idx = STENO_ORDER.indexOf(/** @type {string} */ (key));
  DIGIT_INDEX[digit.charCodeAt(0)] = idx;
  DIGIT_BY_INDEX[idx] = digit;
  NUMBER_DIGIT_MASK |= 1 << idx;
}

/** @type {Map<string, string>} */
const strokeCache = new Map();
/** @type {Map<string, number>} */
const strokeBitsCache = new Map();
/** @type {Map<number, string>} */
const bitsStrokeCache = new Map();
const NUMBER_VALUES = new Map(Object.entries(NUMBER_KEYS).map(([digit, key]) => [key, digit]));
/** @type {Readonly<Record<string, string>> | null} */
let numberBarEntries = null;
/** @returns {Readonly<Record<string, string>>} */
export function getNumberBarEntries() {
  if (numberBarEntries) return numberBarEntries;
  const keys = STENO_ORDER.filter(key => NUMBER_VALUES.has(key));
  /** @type {Record<string, string>} */
  const entries = {};
  for (let bits = 1; bits < (1 << keys.length); bits++) {
    const chord = keys.filter((_key, index) => bits & (1 << index));
    entries[formatKeys(new Set(["#", ...chord]))] = `{&${chord.map(key => NUMBER_VALUES.get(key)).join("")}}`;
  }
  return numberBarEntries = Object.freeze(entries);
}

/** Parses one stroke into its 23-bit steno bitmask, or 0 when invalid/empty.
 * Bit i corresponds to STENO_ORDER[i] (bit 0 = #, bit 10 = *, bit 22 = -Z).
 * @param {unknown} text @returns {number} */
export function strokeToBits(text) {
  if (typeof text !== "string") text = String(text || "");
  if (!text) return 0;
  const cached = strokeBitsCache.get(/** @type {string} */ (text));
  if (cached !== undefined) return cached;
  const raw = /** @type {string} */ (text);
  let bits = 0;
  let pos = 1;
  for (let i = 0; i < raw.length; i++) {
    let code = raw.charCodeAt(i);
    if (code === 35) { // '#'
      bits |= 1;
      continue;
    }
    if (code === 45) { // '-'
      if (pos < RIGHT_START) pos = RIGHT_START;
      continue;
    }
    if (code >= 128) {
      if (strokeBitsCache.size < 200000) strokeBitsCache.set(raw, 0);
      return 0;
    }
    if (code >= 97 && code <= 122) code -= 32; // a-z -> A-Z
    let idx = DIGIT_INDEX[code];
    if (idx >= 0) {
      if (idx < pos) {
        if (strokeBitsCache.size < 200000) strokeBitsCache.set(raw, 0);
        return 0;
      }
      bits |= 1 | (1 << idx);
      pos = idx + 1;
      continue;
    }
    idx = CHAR_FIRST[code];
    if (idx < pos) idx = CHAR_SECOND[code];
    if (idx < pos) {
      if (strokeBitsCache.size < 200000) strokeBitsCache.set(raw, 0);
      return 0;
    }
    bits |= 1 << idx;
    pos = idx + 1;
  }
  if (strokeBitsCache.size < 200000) strokeBitsCache.set(raw, bits);
  return bits;
}

/** Canonical steno spelling for a 23-bit stroke mask.
 * @param {number} bits @returns {string} */
export function bitsToStroke(bits) {
  if (!bits) return "";
  const cached = bitsStrokeCache.get(bits);
  if (cached !== undefined) return cached;
  let out = (bits & 1) ? "#" : "";
  for (let i = 1; i <= 12; i++) {
    if (bits & (1 << i)) out += KEY_CHARS[i];
  }
  if ((bits & RIGHT_BITS) && !(bits & MIDDLE_BITS)) out += "-";
  for (let i = 13; i < 23; i++) {
    if (bits & (1 << i)) out += KEY_CHARS[i];
  }
  if (bitsStrokeCache.size < 200000) bitsStrokeCache.set(bits, out);
  return out;
}

/** @param {unknown} text @returns {Set<string> | null} */
export function parseStrokeKeys(text) {
  const bits = strokeToBits(text);
  if (!bits) return null;
  /** @type {Set<string>} */
  const keys = new Set();
  for (let i = 0; i < 23; i++) {
    if (bits & (1 << i)) keys.add(STENO_ORDER[i]);
  }
  return keys;
}

/** @param {ReadonlySet<string>} keys @returns {string} */
export function formatKeys(keys) {
  let out = keys.has("#") ? "#" : "";
  const hasMiddle = MIDDLE_BANK.some((key) => keys.has(key));
  const hasRight = RIGHT_BANK.some((key) => keys.has(key));
  for (const key of LEFT_BANK) if (keys.has(key)) out += key[0];
  for (const key of MIDDLE_BANK) if (keys.has(key)) out += key.replace("-", "");
  if (hasRight && !hasMiddle) out += "-";
  for (const key of RIGHT_BANK) if (keys.has(key)) out += key[1];
  return out;
}

/** Plover's text for an untranslated stroke with the number key: number keys
 * become digits and # is dropped (#STKR-LGS -> 12KR-8GS, #*T -> *9). A stroke
 * without number keys keeps its steno spelling.
 * @param {string} stroke @returns {string} */
export function numberStrokeText(stroke) {
  const bits = strokeToBits(stroke);
  if (!(bits & 1) || !(bits & NUMBER_DIGIT_MASK)) return stroke;
  let out = "";
  for (let i = 1; i <= 12; i++) {
    if (bits & (1 << i)) out += DIGIT_BY_INDEX[i] || KEY_CHARS[i];
  }
  if ((bits & RIGHT_BITS) && !(bits & MIDDLE_BITS)) out += "-";
  for (let i = 13; i < 23; i++) {
    if (bits & (1 << i)) out += DIGIT_BY_INDEX[i] || KEY_CHARS[i];
  }
  return out;
}

/** @param {string} stroke @returns {string} */
function normalizeStroke(stroke) {
  const cached = strokeCache.get(stroke);
  if (cached !== undefined) return cached;
  const raw = stroke.trim();
  if (!raw) return "";
  if (raw !== stroke) {
    const trimmedCached = strokeCache.get(raw);
    if (trimmedCached !== undefined) return trimmedCached;
  }
  const bits = strokeToBits(raw);
  const out = bits ? bitsToStroke(bits) : raw;
  if (strokeCache.size < 200000) strokeCache.set(raw, out);
  return out;
}

/**
 * Canonical letter form: "1-9", "#S-T" and "#ST" style numbers compare equal.
 * @param {unknown} outline
 * @returns {string}
 */
export function normalizeOutline(outline) {
  const raw = typeof outline === "string" ? outline : String(outline || "");
  if (!raw) return "";
  const slash = raw.indexOf("/");
  if (slash < 0) return normalizeStroke(raw);
  const parts = raw.split("/");
  let normalized = "";
  for (let i = 0; i < parts.length; i++) {
    const part = normalizeStroke(parts[i]);
    if (part) normalized = normalized ? `${normalized}/${part}` : part;
  }
  // Plover's empty leading stroke is a word-start constraint, not a chord.
  // Removing it aliases /KAT to KAT and corrupts dictionary ownership.
  return normalized && raw.trimStart().startsWith("/") ? `/${normalized}` : normalized;
}


/** @param {unknown} text @returns {boolean} */
export function looksLikeOutline(text) {
    const value = String(text || "").trim();
    if (!value || value === "skipped") return false;
    return /^[STKPWHRAO*\-EUFRPBLGTSDZ#0-9/ ]+$/i.test(value);
}

