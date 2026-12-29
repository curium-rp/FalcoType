import * as stenoCore from "../steno/core.js";
import { loadEnglishWordlist } from "../steno/english-wordlist.js";
import { phrasingBeaten, suggestedReverse } from "../steno/ranking.js";

export function getNumberBarEntries(...args) { return stenoCore.getNumberBarEntries(...args); }
export function parseStrokeKeys(...args) { return stenoCore.parseStrokeKeys(...args); }
export function formatKeys(...args) { return stenoCore.formatKeys(...args); }
export function normalizeOutline(...args) { return stenoCore.normalizeOutline(...args); }
export function applyStenoSuffix(...args) { return stenoCore.applyStenoSuffix(...args); }
export function applyCase(...args) { return stenoCore.applyCase(...args); }

const FINGERSPELL = {
  a: "A*", b: "PW*", c: "KR*", d: "TK*", e: "*E", f: "TP*", g: "TKPW*",
  h: "H*", i: "*EU", j: "SKWR*", k: "K*", l: "HR*", m: "PH*", n: "TPH*",
  o: "O*", p: "P*", q: "KW*", r: "R*", s: "S*", t: "T*", u: "*U", v: "SR*",
  w: "W*", x: "KP*", y: "KWR*", z: "STKPW*",
  A: "A*P", B: "PW*P", C: "KR*P", D: "TK*P", E: "*EP", F: "TP*P", G: "TKPW*P",
  H: "H*P", I: "*EUP", J: "SKWR*P", K: "K*P", L: "HR*P", M: "PH*P", N: "TPH*P",
  O: "O*P", P: "P*P", Q: "KW*P", R: "R*P", S: "S*P", T: "T*P", U: "*UP", V: "SR*P",
  W: "W*P", X: "KP*P", Y: "KWR*P", Z: "STKPW*P",
  " ": "S-P", "-": "H-PB", "'": "A*E", ".": "P-P", ",": "KW-BG", "?": "H-F",
  "!": "SKHRAPL", ":": "KHR-PB", ";": "TH-FL", "/": "OEU", "&": "SKP*",
  "1": "#S", "2": "#T", "3": "#P", "4": "#H", "5": "#A", "0": "#O",
  "6": "#F", "7": "#-P", "8": "#L", "9": "#-T",
};

// --- Stroke normalization (Plover english_stenotype key order) ---

const SUFFIX_KEYS = ["-Z", "-D", "-S", "-G"];
// Bitmasks matching steno/keys.js STENO_ORDER indices: -Z(22), -D(21), -S(20), -G(18).
const SUFFIX_INFO = [
  ["-Z", 1 << 22],
  ["-D", 1 << 21],
  ["-S", 1 << 20],
  ["-G", 1 << 18],
];
const SUFFIX_MASK = (1 << 22) | (1 << 21) | (1 << 20) | (1 << 18);
const STAR_BIT = 1 << 10;
const EMPTY_FROZEN_ARRAY = Object.freeze([]);
const EMPTY_ARRAY = Object.freeze([]);

// --- Translation parsing (subset of Plover formatting that affects practice text) ---

const PUNCTUATION = new Set([".", ",", "?", "!", ":", ";", "..."]);
const WORD_ERASE = /^#(BackSpace|Control_[lLrR]?\(BackSpace\)|Control\(BackSpace\))$/;
const PARSE_MACROS = {
  "{*}": "toggle-star", "=retro_toggle_asterisk": "toggle-star",
  "{*+}": "repeat", "=repeat_last_stroke": "repeat",
};

// plover-last-translation: =repeat_last_translation[:N], N translations (default 1).
function repeatTranslationCount(raw) {
  const match = /^=repeat_last_translation(?::([^,]*).*)?$/u.exec(raw);
  return match ? Math.max(1, Number.parseInt(match[1], 10) || 1) : 0;
}

function parseTranslation(raw) {
  const original = typeof raw === "string" ? raw : String(raw ?? "");
  const trimmed = original.trim();
  if (!trimmed) return null;
  const c0 = original.charCodeAt(0);
  if (c0 === 61) { // '='
    const macroName = original.charCodeAt(original.length - 1) === 58 ? original.slice(0, -1) : original;
    if (macroName === "=undo") return { text: "", undo: true };
    const repeatCount = repeatTranslationCount(original);
    if (repeatCount) return { text: "", macro: "repeat-translation", count: repeatCount };
    const macro = PARSE_MACROS[macroName];
    if (macro) return { text: "", macro };
    if (/^=\w+(?::|$)/u.test(trimmed)) return null;
  } else if (c0 === 123) { // '{'
    const macro = PARSE_MACROS[original];
    if (macro) return { text: "", macro };
  } else {
    // Fast path for ordinary literal words (no braces, backslashes, or leading '=').
    let hasSpecial = false, allDigits = true, nonAscii = false;
    for (let i = 0; i < trimmed.length; i++) {
      const c = trimmed.charCodeAt(i);
      if (c === 123 || c === 125 || c === 92) { hasSpecial = true; break; }
      if (c >= 128) nonAscii = true;
      else if (c < 48 || c > 57) allDigits = false;
    }
    if (!hasSpecial) {
      if (allDigits && (!nonAscii || /^\p{Decimal_Number}+$/u.test(trimmed))) return { text: trimmed, glue: true };
      return { text: trimmed };
    }
  }
  if (trimmed.charCodeAt(0) === 61 && /^=\w+(?::|$)/u.test(trimmed)) return null;

  const parts = trimmed.match(/(?:\\[{}]|[^{}])+|\{(?:\\[{}]|[^{}])*\}/g) || [];
  const entry = { text: "" };
  let text = "";
  parts.forEach((part, index) => {
    if (entry.skip) return;
    const first = index === 0;
    const last = index === parts.length - 1;
    if (!(part.startsWith("{") && part.endsWith("}"))) {
      text += part;
      return;
    }
    let meta = part.slice(1, -1);
    if (!meta) return;
    if (meta.startsWith("#")) {
      if (WORD_ERASE.test(meta)) entry.undo = true;
      else (entry.command ||= { keys: [] }).keys.push(meta.slice(1));
      return;
    }
    if (/^(PLOVER|MODE):/i.test(meta)) {
      entry.skip = true;
      return;
    }
    if (meta === "-|" || meta === ":case:cap_first_word") {
      entry.caseNext = "cap";
      return;
    }
    if (meta === ">" || meta === ":case:lower_first_char") {
      entry.caseNext = "lower";
      return;
    }
    if (meta === "<" || meta === ":case:upper_first_word") {
      entry.caseNext = "upper";
      return;
    }
    if (meta.startsWith("*") || meta.startsWith(":retro_")) return;
    if (meta === "$" || meta === ":word_end:") { entry.wordFinished = true; return; }
    if (PUNCTUATION.has(meta)) {
      if (first) entry.left = true;
      text += meta;
      return;
    }
    if (meta.startsWith("&")) {
      entry.glue = true;
      text += meta.slice(1);
      return;
    }
    if (meta.startsWith("~|")) meta = meta.slice(2);
    if (meta.startsWith(":attach:")) meta = meta.slice(8);
    if (meta.startsWith(":")) {
      entry.skip = true;
      return;
    }
    if (meta === "^" || meta === "^^") {
      if (first) entry.left = true;
      if (last) entry.right = true;
      return;
    }
    if (meta.startsWith("^")) {
      if (first) entry.left = true;
      meta = meta.slice(1);
    }
    if (meta.endsWith("^")) {
      if (last) entry.right = true;
      meta = meta.slice(0, -1);
    }
    text += meta;
  });
  if (entry.skip) return null;
  entry.text = text.trim().replace(/\\([{}])/gu, "$1");
  if (/^\p{Decimal_Number}+$/u.test(trimmed)) entry.glue = true;
  return entry;
}

function isKnownWord(word) {
  return reverse.has(word) || reverse.has(word.toLowerCase());
}

/** English-system orthography is shared by Normal, live Book and lookup. */
function addSuffix(word, suffix) {
  return stenoCore.applyStenoSuffix(word, suffix);
}


// --- Dictionaries ---

const reverse = new Map();
const reverseFold = new Map();
// Sparse Normal-mode table: only non-plain entries (flags or text !== raw) live
// here; plain literal words read straight from `rawForward` to avoid ~18 MB of
// duplicate wrapper objects. `skippedForward` marks the ~70 raw entries where
// Normal's parseTranslation returned null (deleted, empty, or skipped commands).
const forward = new Map();
const skippedForward = new Set();
let forwardCount = 0;
// Book opts into the shared formatter; `rawForward` and `bookPrefixes` are
// rebound on reload so previous snapshots' shared references stay immutable.
let rawForward = new Map(), bookPrefixes = new Set();
const bookEntries = new Map(), skippedOnlyPrefixes = new Set();
// Last-stroke -> max multi-stroke outline length ending in that stroke; avoids
// scanning up to longestKey (~10) on strokes that cannot end a multi-stroke entry.
const multiEndingMax = new Map();
const wordStartEndings = new Set();
const bookSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
let bookFormatter = null, bookLongest = 1, bookPreviousText = "", hasWordStarts = false;
let bookBaseFormat = {};
let bookBaseState = null, bookBaseLine = "", bookBaseCommands = EMPTY_FROZEN_ARRAY, bookBaseVersion = 0;
let ploverNumberEntries = null;
let generatedProviders = [], oneProviders = [], multiProviders = [], maxProviderLongest = 0, dynamicMaxLongest = 0;
let generatedNormalEntries = new Map();

function setGeneratedProviders(providers) {
  generatedProviders = providers || [];
  oneProviders = [];
  multiProviders = [];
  maxProviderLongest = 0;
  dynamicMaxLongest = 0;
  for (let i = 0; i < generatedProviders.length; i++) {
    const p = generatedProviders[i];
    const lk = p.longestKey || 1;
    if (lk > maxProviderLongest) maxProviderLongest = lk;
    if (!p.entries && lk > dynamicMaxLongest) dynamicMaxLongest = lk;
    if (lk >= 1) oneProviders.push(p);
    if (lk >= 2) multiProviders.push(p);
  }
}

function generatedRecord(outline) {
  if (!generatedProviders.length) return null;
  const steps = outline.split("/");
  for (let i = 0; i < generatedProviders.length; i++) {
    const provider = generatedProviders[i];
    const raw = steps.length <= provider.longestKey ? provider.lookup(steps) : undefined;
    if (raw !== undefined) return { raw, source: provider.name };
  }
  return null;
}

function generatedRawOne(stroke, bits) {
  for (let i = 0; i < oneProviders.length; i++) {
    const p = oneProviders[i];
    const raw = p.lookupOne ? p.lookupOne(stroke, bits) : p.lookup([stroke]);
    if (raw !== undefined) return raw;
  }
  return undefined;
}

function generatedRawMulti(outline, stepCount) {
  if (!multiProviders.length || stepCount > maxProviderLongest) return undefined;
  if (stepCount === 2) {
    const slash = outline.indexOf("/");
    const a = outline.slice(0, slash), b = outline.slice(slash + 1);
    for (let i = 0; i < multiProviders.length; i++) {
      const p = multiProviders[i];
      const raw = p.lookupTwo ? p.lookupTwo(a, b) : p.lookup([a, b]);
      if (raw !== undefined) return raw;
    }
    return undefined;
  }
  const steps = outline.split("/");
  for (let i = 0; i < multiProviders.length; i++) {
    const p = multiProviders[i];
    if (stepCount <= p.longestKey) {
      const raw = p.lookup(steps);
      if (raw !== undefined) return raw;
    }
  }
  return undefined;
}

function isBookEnterEntry(entry) {
  const ops = entry?.ops;
  if (!ops || !ops.length) return false;
  let hasNewline = false;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op.type === "text") {
      if (op.text.indexOf("\n") >= 0 || op.text.indexOf("\r") >= 0) hasNewline = true;
      if (!/^\s*$/u.test(op.text)) return false;
    } else if (op.type !== "case" && op.type !== "attach") {
      return false;
    }
  }
  return hasNewline;
}

export function setStenoFormatter(formatter = null) {
  if (bookFormatter === formatter) return;
  bookFormatter = formatter; bookEntries.clear(); resetStrokeBuffer();
}
// Plover writes an untranslated number stroke in digits (#STKR-LGS -> 12KR-8GS).
// Lapwing has no number key, so its # strokes keep their steno spelling.
const untranslatedText = outline => {
  if (loadedTheory !== "plover") return outline;
  return outline.indexOf("/") < 0 ? stenoCore.numberStrokeText(outline) : outline.split("/").map(stenoCore.numberStrokeText).join("/");
};
function currentEntry(outline, stepCount = 0, bits = 0) {
  if (!stepCount) stepCount = outline.indexOf("/") < 0 ? 1 : outline.split("/").length;
  if (bookFormatter) {
    const cached = bookEntries.get(outline);
    if (cached !== undefined) return cached;
  }
  const generatedRaw = stepCount === 1
    ? (oneProviders.length ? generatedRawOne(outline, bits || stenoCore.strokeToBits(outline)) : undefined)
    : generatedRawMulti(outline, stepCount);
  if (!bookFormatter && generatedRaw === undefined) {
    const special = forward.get(outline);
    if (special !== undefined) return special;
    const raw = rawForward.get(outline);
    if (raw !== undefined) {
      if (!skippedForward.has(outline)) return { text: raw, _raw: raw };
      if (raw.length === 16 && raw.charCodeAt(0) === 123 && /^\{plover:deleted\}$/iu.test(raw)) return undefined;
      if (raw === "") return { text: untranslatedText(outline), raw: "", untranslated: true };
      return { text: "", command: { keys: [] }, _raw: raw };
    }
    const fallback = loadedTheory === "plover" && stepCount === 1 && outline.charCodeAt(0) === 35
      ? (ploverNumberEntries ||= stenoCore.getNumberBarEntries())[outline] : undefined;
    if (fallback === undefined) return undefined;
    const parsed = parseTranslation(fallback);
    return { ...parsed, number: true, _raw: fallback };
  }
  const raw = generatedRaw !== undefined ? generatedRaw : rawForward.get(outline);
  const fallback = loadedTheory === "plover" && raw === undefined && stepCount === 1 && outline.charCodeAt(0) === 35
    ? (ploverNumberEntries ||= stenoCore.getNumberBarEntries())[outline] : undefined;
  if (typeof raw === "string" && raw.length === 16 && raw.charCodeAt(0) === 123 && /^\{plover:deleted\}$/iu.test(raw)) return undefined;
  if (raw === undefined && fallback === undefined) return undefined;
  if (raw === "") return bookFormatter ? { ...bookFormatter.raw(untranslatedText(outline)), raw: "", untranslated: true } : { text: untranslatedText(outline), raw: "", untranslated: true };
  if (!bookFormatter) {
    let cached = generatedNormalEntries.get(outline);
    if (cached === undefined) {
      if (generatedNormalEntries.size >= 16384) generatedNormalEntries.clear();
      const parsed = parseTranslation(raw) || { text: "", command: { keys: [] } };
      parsed._raw = raw;
      generatedNormalEntries.set(outline, parsed);
      cached = parsed;
    }
    return cached;
  }
  if (bookEntries.size >= 8192) bookEntries.clear();
  const src = raw ?? fallback;
  if (raw !== undefined && bookFormatter.parse === stenoCore.parseStenoTranslation && isPlainTapeRaw(src)) {
    return { supported: true, reason: null, ops: [{ type: "text", text: src }], text: src, raw: src, _cmdNote: null, _enter: false, _plain: true };
  }
  const parsed = bookFormatter.parse(src);
  const entry = parsed.supported
    ? (raw === undefined ? { ...parsed, raw: src, number: true } : { ...parsed, raw: src })
    : (raw === undefined
      ? { ...parsed, raw: src, number: true, supported: true, ops: EMPTY_FROZEN_ARRAY, text: "", command: { keys: [] }, unavailable: parsed.reason }
      : { ...parsed, raw: src, supported: true, ops: EMPTY_FROZEN_ARRAY, text: "", command: { keys: [] }, unavailable: parsed.reason });
  entry._cmdNote = stenoCore.stenoCommandNote(entry);
  entry._enter = isBookEnterEntry(entry);
  bookEntries.set(outline, entry);
  return entry;
}
let longestKey = 1;
// A profile is a theory plus its dictionary source: Standard (bundled) or
// Modify (only the user's files). The theory alone drives the number bar and
// the Lapwing extra providers.
const DICTIONARY_PROFILES = ["lapwing", "lapwing_modify", "plover", "plover_modify"];
export function normalizeDictionaryProfile(profile) { return DICTIONARY_PROFILES.includes(profile) ? profile : "lapwing"; }
export function profileTheory(profile) { return normalizeDictionaryProfile(profile).replace(/_modify$/u, ""); }
let loadedTheory = "", loadedProfile = "";
let wantedProfile = "lapwing";
let loadingPromise = null;
let dictionaryGeneration = 0, dictionarySnapshot = null;

/** Read-only source data for optional consumers, including unsupported commands
 * and override provenance. Reading it never loads a theory or touches input. */
export function getStenoDictionarySnapshot() {
  return loadedProfile && loadedProfile === wantedProfile ? dictionarySnapshot : null;
}

/** Whether the wanted dictionary profile has usable entries loaded. */
export function getDictionaryAvailability() {
  const profile = wantedProfile, theory = profileTheory(profile), modify = profile.endsWith("_modify");
  const snapshot = getStenoDictionarySnapshot();
  if (!snapshot || snapshot.profile !== profile) {
    return { loading: true, missing: false, profile, theory, modify, reason: "loading" };
  }
  if (snapshot.load_error) {
    return { loading: false, missing: true, profile, theory, modify, reason: "error", error: snapshot.load_error };
  }
  if (!modify && !snapshot.installed) {
    return { loading: false, missing: true, profile, theory, modify, reason: "not_downloaded" };
  }
  const totalEntries = (snapshot.files || []).reduce((sum, file) => sum + (file.entries || 0), 0);
  if (!snapshot.files?.length || totalEntries === 0) {
    return { loading: false, missing: true, profile, theory, modify, reason: "empty" };
  }
  return { loading: false, missing: false, profile, theory, modify, reason: "ready" };
}

function outlineScore(outline) {
  const text = String(outline || "");
  const strokes = text.split("/").filter(Boolean);
  return strokes.length * 1000 + text.length;
}

function isPlainNormalEntry(entry, rawStr) {
  return entry.text === rawStr && !entry.left && !entry.right && !entry.glue && !entry.caseNext &&
    !entry.undo && !entry.macro && !entry.command && !entry.wordFinished;
}

function addEntry(outline, rawTranslation, prefer) {
  const stroke = stenoCore.normalizeOutline(outline);
  if (!stroke) return;
  if (rawForward.has(stroke) && !prefer) return;
  const rawStr = typeof rawTranslation === "string" ? rawTranslation : String(rawTranslation ?? "");
  rawForward.set(stroke, rawStr);
  const entry = parseTranslation(rawStr);
  if (!entry) {
    forward.delete(stroke);
    skippedForward.add(stroke);
    return;
  }
  skippedForward.delete(stroke);
  if (isPlainNormalEntry(entry, rawStr)) {
    forward.delete(stroke);
  } else {
    entry._raw = rawStr;
    forward.set(stroke, entry);
  }

  const word = entry.text;
  if (!word || entry.undo) return;
  const rec = reverse.get(word) || { best: stroke, alts: [] };
  const affixPenalty = entry.left || entry.right ? 100 : 0;
  const score = outlineScore(stroke) + affixPenalty - (prefer ? 500 : 0);
  const bestScore = rec.best === stroke ? Infinity : outlineScore(rec.best) + (rec.affix ? 100 : 0);
  if (score < bestScore || (prefer && stroke !== rec.best)) {
    if (rec.best && rec.best !== stroke && !rec.alts.includes(rec.best)) rec.alts.unshift(rec.best);
    rec.best = stroke;
    rec.affix = !!affixPenalty;
  } else if (stroke !== rec.best && !rec.alts.includes(stroke)) {
    rec.alts.push(stroke);
  }
  reverse.set(word, rec);
  const fold = word.toLowerCase();
  if (!reverseFold.has(fold)) reverseFold.set(fold, rec);
}

function fingerspell(text) {
  const parts = [];
  for (const ch of String(text || "")) {
    parts.push(FINGERSPELL[ch] || "xxx");
  }
  return parts.join("/") || "xxx";
}

function rebuildIndexes() {
  // An override must disappear from the reverse suggestions of its old text.
  for (const [word, record] of reverse) {
    const valid = [record.best, ...record.alts].filter(outline => {
      const entry = currentEntry(outline); return entry?.text === word && !entry.undo && !entry.command;
    });
    if (!valid.length) reverse.delete(word);
    else { record.best = valid[0]; record.alts = valid.slice(1); }
  }
  reverseFold.clear();
  for (const [word, record] of reverse) if (!reverseFold.has(word.toLowerCase())) reverseFold.set(word.toLowerCase(), record);
  bookEntries.clear(); generatedNormalEntries.clear(); bookPrefixes = new Set(); skippedOnlyPrefixes.clear();
  bookLongest = 1; longestKey = 1;
  forwardCount = rawForward.size - skippedForward.size;
  multiEndingMax.clear(); wordStartEndings.clear();
  hasWordStarts = false;
  // Pre-seed prefixes that appear in skipped entries; any non-skipped entry
  // sharing the same prefix deletes it below, leaving only skipped-only prefixes.
  for (const outline of skippedForward) {
    if (outline.indexOf("/") < 0) continue;
    const parts = outline.split("/");
    let acc = parts[0];
    skippedOnlyPrefixes.add(acc);
    for (let i = 1; i < parts.length - 1; i++) {
      acc = `${acc}/${parts[i]}`;
      skippedOnlyPrefixes.add(acc);
    }
  }
  for (const outline of rawForward.keys()) {
    if (outline.indexOf("/") < 0) continue;
    const wordStart = outline.charCodeAt(0) === 47; // '/'
    const steps = outline.split("/");
    const skipped = skippedForward.has(outline);
    if (steps.length > bookLongest) bookLongest = steps.length;
    if (!skipped && steps.length > longestKey) longestKey = steps.length;
    const last = steps[steps.length - 1];
    if (wordStart) {
      hasWordStarts = true;
      wordStartEndings.add(last);
      if (steps.length >= 3) {
        const phys = steps.length - 1;
        const prev = multiEndingMax.get(last) || 0;
        if (phys > prev) multiEndingMax.set(last, phys);
      }
    } else {
      const prev = multiEndingMax.get(last) || 0;
      if (steps.length > prev) multiEndingMax.set(last, steps.length);
    }
    let acc = steps[0];
    bookPrefixes.add(acc);
    if (!skipped && skippedOnlyPrefixes.size) skippedOnlyPrefixes.delete(acc);
    for (let i = 1; i < steps.length - 1; i++) {
      acc = `${acc}/${steps[i]}`;
      bookPrefixes.add(acc);
      if (!skipped && skippedOnlyPrefixes.size) skippedOnlyPrefixes.delete(acc);
    }
  }
}

// --- Translator state ---
// Mirrors Plover's Translator: each translation owns its strokes and the translations it
// replaced, so undo restores exactly what was there. `boundary` is the first translation of the
// word the practice is currently on; strokes never combine with translations of finished words.
// Undo steps back past `boundary` into the finished word only when `reopen(seq)` agrees: the
// owner that finished the word must rewind it too, or the translator would drop text (a
// suffix) the owner still shows. Book never reopens a sentence; Practice does when it rewinds.

const translations = [];
const boundaries = []; // Earlier boundaries, newest last: { at, reopen } using absolute indices.
const HISTORY = 100;
let historyBase = 0; // Total translations shifted off the front of `translations`.
let boundaryAbs = 0; // Absolute index of the active word boundary (>= historyBase).
let reopen = null;
let translationSeq = 0;
let bufferEpoch = 0;
const boundaryIndex = () => (boundaryAbs > historyBase ? boundaryAbs - historyBase : 0);
export function getStenoBufferEpoch() { return bufferEpoch; }

function bookGraphemeLen(text) {
  if (!text) return 0;
  return bookFormatter?.graphemeLength ? bookFormatter.graphemeLength(text) : [...bookSegmenter.segment(text)].length;
}

// Book targets normalize line breaks. A trailing Enter is a control event;
// normalize both sides of token offsets so its next word still gets its space.
const bookLineText = text => {
  const s = typeof text === "string" ? text : String(text || "");
  if (!s || (s.indexOf("\n") < 0 && s.indexOf("\r") < 0)) return s;
  return s.replace(/^[\r\n]+|[\r\n]+$/gu, "").replace(/[\r\n]+/gu, " ");
};

function freezeCommands(rows) {
  if (!rows || !rows.length) return EMPTY_FROZEN_ARRAY;
  return Object.freeze(rows.map(row => (Object.isFrozen(row) ? row : Object.freeze({ ...row }))));
}

function syncBookBase(nextFormat, prebuiltState = null, prebuiltCommands = null) {
  bookBaseFormat = nextFormat;
  bookBaseVersion++;
  if (bookFormatter?.initial) {
    bookBaseState = prebuiltState || bookFormatter.initial({
      ...bookBaseFormat,
      editable_start: bookGraphemeLen(bookBaseFormat.text || ""),
    });
    bookBaseLine = bookBaseState.text ? bookLineText(bookBaseState.text) : "";
    bookBaseCommands = prebuiltCommands || freezeCommands(bookBaseFormat.case_commands);
  } else {
    bookBaseState = null;
    bookBaseLine = "";
    bookBaseCommands = EMPTY_FROZEN_ARRAY;
  }
}

export function resetStrokeBuffer({ retire = true } = {}) {
  if (retire) bufferEpoch++;
  translations.length = 0;
  boundaries.length = 0;
  historyBase = 0;
  boundaryAbs = 0;
  reopen = null;
  bookPreviousText = "";
  syncBookBase({});
}

// Sequence IDs stay global so temporary strokes cannot collide with parked undo entries.
export function suspendStrokeBuffer() {
  bufferEpoch++;
  const saved = { translations: translations.splice(0), boundaries: boundaries.splice(0), historyBase, boundaryAbs, reopen, bookPreviousText, bookBaseFormat };
  historyBase = 0;
  boundaryAbs = 0;
  reopen = null;
  bookPreviousText = "";
  syncBookBase({});
  return () => {
    resetStrokeBuffer();
    translations.push(...saved.translations);
    boundaries.push(...saved.boundaries);
    historyBase = saved.historyBase;
    boundaryAbs = saved.boundaryAbs;
    reopen = saved.reopen;
    bookPreviousText = saved.bookPreviousText;
    syncBookBase(saved.bookBaseFormat);
  };
}

// A Book edit can be rejected after translation (e.g. protected correct words).
// Restore its last accepted state without consuming sequence IDs or retiring
// subsequent queued strokes from the same owner.
export function checkpointStrokeBuffer() {
  const saved = { translations: translations.slice(), boundaries: boundaries.slice(), historyBase, boundaryAbs, reopen, bookPreviousText, bookBaseFormat,
    formatter: bookFormatter, generation: dictionaryGeneration, epoch: bufferEpoch };
  return () => {
    if (saved.formatter !== bookFormatter || saved.generation !== dictionaryGeneration || saved.epoch !== bufferEpoch) return false;
    translations.splice(0, translations.length, ...saved.translations);
    boundaries.splice(0, boundaries.length, ...saved.boundaries);
    historyBase = saved.historyBase; boundaryAbs = saved.boundaryAbs; reopen = saved.reopen; bookPreviousText = saved.bookPreviousText;
    syncBookBase(saved.bookBaseFormat);
    return true;
  };
}

// Book moves to its next unit on this stroke's word. The newest translation steps
// aside so the unit's word boundary lands before it, then comes back as the next
// unit's first word, where later strokes can still join it (TER/PHEU/TPHAL).
export function holdLastTranslation() {
  const last = translations.at(-1);
  if (!bookFormatter || !last || last.replaced.length || translations.length <= boundaryIndex()) return null;
  const cancel = checkpointStrokeBuffer();
  translations.pop();
  return {
    cancel,
    replay() {
      last.bfVer = -1;
      translations.push(last);
      return { ...currentToken(), seq: last.seq, format_state: getStenoFormattingContext() };
    },
  };
}

function currentBookTail() {
  const relBoundary = boundaryIndex();
  if (translations.length > relBoundary) {
    if (bookFormatter?.step) {
      const last = ensureBookComputed(translations.length - 1);
      return { format: last.bfAfter, commands: last.bfCmds };
    }
    const sequence = bookSequence();
    return { format: sequence?.format, commands: bookCaseCommands(sequence) };
  }
  if (bookFormatter?.step) {
    if (!bookBaseState) syncBookBase(bookBaseFormat);
    return { format: bookBaseState, commands: bookBaseCommands };
  }
  const sequence = bookSequence();
  return { format: sequence?.format, commands: bookCaseCommands(sequence) };
}

// `reopen(seq)`: whether Undo of the finished word's last translation `seq` may step back
// into it. Without it the word stays closed. The newest mark of a boundary decides.
export function markWordBoundary({ preservePendingCase = false, reopen: rule = null } = {}) {
  const hasSnapshot = !!(loadedProfile && loadedProfile === wantedProfile && dictionarySnapshot);
  const mode = bookFormatter && hasSnapshot ? currentBookTail() : null;
  const endAbs = historyBase + translations.length;
  const moved = boundaryAbs !== endAbs;
  if (moved) {
    if (!rule && !reopen) boundaries.length = 0;
    else boundaries.push({ at: boundaryAbs, reopen });
    boundaryAbs = endAbs;
  }
  reopen = rule;
  if (!moved && !mode) return;
  bookPreviousText = "";
  if (mode && mode.format) {
    const f = mode.format;
    const cmds = mode.commands.length
      ? (preservePendingCase ? mode.commands : freezeCommands(mode.commands.filter(row => row.field === "case_mode")))
      : EMPTY_FROZEN_ARRAY;
    const nextCase = preservePendingCase ? (f.case_next || null) : null;
    const nextUpper = preservePendingCase ? !!f.upper_carry : false;
    const nextBase = {
      case_mode: f.case_mode, space_char: f.space_char,
      ...(preservePendingCase ? { case_next: f.case_next, upper_carry: f.upper_carry } : {}),
      case_commands: cmds,
    };
    const prebuilt = bookFormatter?.initial ? {
      text: "", attach_next: false, word_finished: true, orthography: true, glue: false,
      case_next: nextCase, upper_carry: nextUpper, editable_start: 0,
      word: "", word_start: 0, case_mode: f.case_mode || null, space_char: f.space_char ?? " ",
    } : null;
    syncBookBase(nextBase, prebuilt, cmds);
  } else {
    syncBookBase({});
  }
}

function rollOverBookBase() {
  if (!bookFormatter.step) {
    const sequence = bookSequence(), first = sequence.history?.[0];
    if (first) bookBaseFormat = { ...first, case_commands: bookCaseCommands(sequence, translations.slice(0, 1)) };
    return;
  }
  const item0 = ensureBookComputed(0);
  let first = item0.bfAfter;
  const cmds = item0.bfCmds;
  if (!first) return;

  // Without word boundaries, first.text would otherwise grow with every typed
  // word forever. Trim an immutable prefix once it exceeds 512 chars while
  // keeping bookLineText offsets and bookPreviousText exact.
  if (first.text.length > 512) {
    let cut = first.text.length - 64;
    if (first.word_start > 64 && first.word_start < cut) cut = first.word_start;
    while (cut > 0) {
      const prev = first.text.charCodeAt(cut - 1);
      const curr = first.text.charCodeAt(cut);
      if (prev !== 10 && prev !== 13 && curr !== 10 && curr !== 13 && !(curr >= 0xDC00 && curr <= 0xDFFF)) break;
      cut--;
    }
    if (cut > 0) {
      const dropped = first.text.slice(0, cut);
      const droppedLineLen = bookLineText(dropped).length;
      const keptText = first.text.slice(cut);
      const newEditable = bookGraphemeLen(keptText);
      const trimmedFirst = {
        ...first,
        text: keptText,
        word_start: Math.max(0, first.word_start - cut),
        editable_start: newEditable,
      };
      bookPreviousText = bookPreviousText.slice(droppedLineLen);
      const newBase = { ...trimmedFirst, case_commands: cmds };
      bookBaseFormat = newBase;
      bookBaseState = trimmedFirst;
      bookBaseLine = bookLineText(keptText);
      bookBaseCommands = cmds;
      // Shift remaining cached items in O(HISTORY) only once every ~450 chars,
      // falling back to version bump if any item edited into the dropped prefix.
      let shifted = true;
      for (let i = 1; i < translations.length; i++) {
        const it = translations[i];
        if (it.bfVer !== bookBaseVersion) break;
        if (!it.bfPrev.text.startsWith(dropped) || !it.bfAfter.text.startsWith(dropped)) { shifted = false; break; }
      }
      if (shifted) {
        for (let i = 1; i < translations.length; i++) {
          const it = translations[i];
          if (it.bfVer !== bookBaseVersion) break;
          it.bfPrev = { ...it.bfPrev, text: it.bfPrev.text.slice(cut), word_start: Math.max(0, it.bfPrev.word_start - cut), editable_start: newEditable };
          it.bfAfter = { ...it.bfAfter, text: it.bfAfter.text.slice(cut), word_start: Math.max(0, it.bfAfter.word_start - cut), editable_start: newEditable };
          it.bfBeforeLine = it.bfBeforeLine.slice(droppedLineLen);
          it.bfAfterLine = it.bfAfterLine.slice(droppedLineLen);
        }
      } else {
        bookBaseVersion++;
      }
      return;
    }
  }

  const newEditable = bookGraphemeLen(first.text);
  const nextState = first.editable_start === newEditable ? first : { ...first, editable_start: newEditable };
  bookBaseFormat = { ...first, case_commands: cmds };
  bookBaseState = nextState;
  bookBaseLine = item0.bfAfterLine;
  bookBaseCommands = cmds;
}

function rememberTranslation(strokes, entry, replaced) {
  const seq = ++translationSeq;
  const copy = strokes.slice();
  const outline = copy.length === 1 ? copy[0] : copy.join("/");
  translations.push({ strokes: copy, frozenStrokes: null, outline, entry: entry || null, replaced: replaced || EMPTY_ARRAY, seq, bfVer: -1 });
  if (translations.length > HISTORY) {
    if (bookFormatter && boundaryIndex() === 0) rollOverBookBase();
    translations.shift();
    historyBase++;
    if (boundaryAbs <= historyBase) {
      boundaryAbs = historyBase;
      boundaries.length = 0;
    } else if (boundaries.length >= 2 && boundaries[1].at <= historyBase) {
      // Keep only the newest boundary at or below historyBase; older ones are
      // unreachable by Undo because boundary stops at 0.
      while (boundaries.length >= 2 && boundaries[1].at <= historyBase) boundaries.shift();
    }
  }
  return seq;
}

// Ruby says what a command entry does ("No space · Cap next").
function commandNoteValue(entry) {
  if (!bookFormatter || !entry) return null;
  return entry._cmdNote !== undefined ? entry._cmdNote : stenoCore.stenoCommandNote(entry);
}

// Plain literal dictionary words (no braces/backslashes/newlines, not '=' macro,
// no leading/trailing space, contains an ASCII letter) have trivial tape tags.
function isPlainTapeRaw(raw) {
  const len = raw.length;
  if (!len || len > 65536) return false;
  const c0 = raw.charCodeAt(0);
  if (c0 === 61 || c0 === 32 || raw.charCodeAt(len - 1) === 32) return false;
  let hasLetter = false;
  for (let i = 0; i < len; i++) {
    const c = raw.charCodeAt(i);
    if (c === 123 || c === 125 || c === 92 || c === 10 || c === 13) return false;
    if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90)) hasLetter = true;
  }
  return hasLetter;
}

// The paper tape reads the stroke's own dictionary entry in every profile: Book
// entries are parsed already; Normal keeps the raw text beside its entries.
const tapeEntries = new Map();
function tapeTagFor(strokes, entry) {
  if (!entry || entry.untranslated) return null;
  if (entry._plain) return stenoCore.stenoPlainTapeTag(entry.text, entry.raw);
  if (entry.ops) {
    return stenoCore.stenoTapeTags(entry, typeof entry.raw === "string" ? entry.raw : "");
  }
  let raw = entry._raw;
  if (raw === undefined && !entry._folded) {
    const outline = strokes.length === 1 ? strokes[0] : strokes.join("/");
    const gen = oneProviders.length || multiProviders.length ? (strokes.length === 1 ? generatedRawOne(outline, stenoCore.strokeToBits(outline)) : generatedRawMulti(outline, strokes.length)) : undefined;
    raw = gen !== undefined ? gen : rawForward.get(outline) ?? (loadedTheory === "plover" && strokes.length === 1 && outline.charCodeAt(0) === 35 ? (ploverNumberEntries ||= stenoCore.getNumberBarEntries())[outline] : undefined);
  }
  if (typeof raw === "string") {
    if (isPlainTapeRaw(raw)) return stenoCore.stenoPlainTapeTag(raw, raw);
    let cached = tapeEntries.get(raw);
    if (cached === undefined) {
      if (tapeEntries.size >= 8192) tapeEntries.clear();
      const parsed = stenoCore.parseStenoTranslation(raw);
      cached = stenoCore.stenoTapeTags(parsed, raw) || null;
      tapeEntries.set(raw, cached);
    }
    return cached ? stenoCore.stenoCloneTapeTag(cached) : null;
  }
  if (entry.text) return stenoCore.stenoPlainTapeTag(entry.text); // A word with a folded suffix.
  return null;
}

/** One stroke's own entry as the live paper tape shows it ({ text, tags, title,
 * attach }), or null when the stroke writes nothing known on its own. */
export function strokeTape(stroke) {
  const outline = stenoCore.normalizeOutline(stroke);
  return outline ? tapeTagFor([outline], currentEntry(outline)) : null;
}

function lookupEntry(strokes) {
  const stepCount = strokes.length;
  const outline = stepCount === 1 ? strokes[0] : strokes.join("/");
  const entry = currentEntry(outline, stepCount);
  if (!entry || (entry.undo && stepCount > 1)) return null;
  return entry;
}

function foldSuffixEntry(main, suffix) {
  if (bookFormatter) return bookFormatter.parse(`${main.raw ?? main.text} ${suffix.raw ?? suffix.text}`);
  if (main.undo || main.macro || suffix.undo || suffix.macro) return null;
  const tail = stenoCore.applyCase(suffix.text, main.caseNext);
  const text = suffix.left ? addSuffix(main.text, tail) : `${main.text}${main.text && tail && !main.right && !(main.glue && suffix.glue) ? " " : ""}${tail}`;
  return { text, left: main.left, right: suffix.right, glue: suffix.glue, caseNext: suffix.caseNext, _folded: true };
}

/** Plover implicit suffix: KATS -> KAT + -S when KATS itself is not defined. */
function lookupWithSuffix(strokes) {
  const lastStroke = strokes[strokes.length - 1];
  const bits = stenoCore.strokeToBits(lastStroke);
  if (!(bits & SUFFIX_MASK)) return null;
  const prefixCount = strokes.length - 1;
  const prefix = prefixCount === 0 ? "" : (prefixCount === 1 ? strokes[0] : strokes.slice(0, -1).join("/"));
  for (let s = 0; s < SUFFIX_INFO.length; s++) {
    const suffixKey = SUFFIX_INFO[s][0], suffixBit = SUFFIX_INFO[s][1];
    if (!(bits & suffixBit)) continue;
    const restBits = bits & ~suffixBit;
    if (!restBits) continue;
    const suffix = currentEntry(suffixKey, 1, suffixBit);
    if (!suffix) continue;
    const stripped = stenoCore.bitsToStroke(restBits);
    const mainOutline = prefixCount ? `${prefix}/${stripped}` : stripped;
    const main = currentEntry(mainOutline, strokes.length, prefixCount ? 0 : restBits);
    // Plover folds a suffix only onto a dictionary entry. A bare number stroke
    // is untranslated there (its digits are raw output), so #TAGT stays 25G9.
    if (!main || main.number || (main.undo && strokes.length > 1)) continue;
    const folded = foldSuffixEntry(main, suffix);
    if (folded) return folded;
  }
  return null;
}

function isPreviousWordFinished(index, start) {
  const previous = index > start ? translations[index - 1] : null;
  if (!previous) return true;
  if (!bookFormatter) return !!(previous.entry?.wordFinished || !previous.entry?.right);
  if (bookFormatter.step) {
    return ensureBookComputed(index - 1).bfAfter.word_finished !== false;
  }
  return bookSequence().history?.[index - boundaryIndex() - 1]?.word_finished !== false;
}

function lookupSingleStroke(stroke, bits) {
  const maximum = bookFormatter ? bookLongest : longestKey;
  if (hasWordStarts && 1 < maximum && wordStartEndings.has(stroke)) {
    const wsEntry = currentEntry(`/${stroke}`, 2, 0);
    if (wsEntry && isPreviousWordFinished(translations.length, boundaryIndex())) return wsEntry;
  }
  return 1 <= maximum ? currentEntry(stroke, 1, bits) : null;
}

function reachableCountUpTo(extra, limit) {
  const relBoundary = boundaryIndex();
  let count = 0;
  let total = extra;
  for (let i = translations.length - 1; i >= relBoundary; i -= 1) {
    total += translations[i].strokes.length;
    if (total > limit) break;
    count += 1;
  }
  return count;
}

function buildStrokesFrom(i, tailStroke) {
  const strokes = [];
  for (let j = i; j < translations.length; j += 1) {
    const s = translations[j].strokes;
    for (let k = 0; k < s.length; k += 1) strokes.push(s[k]);
  }
  strokes.push(tailStroke);
  return strokes;
}

function longestMatch(stroke, strokeBits, withSuffix) {
  const maximum = bookFormatter ? bookLongest : longestKey;
  if (!withSuffix) {
    if (translations.length <= boundaryIndex()) return null;
    const maxForStroke = Math.max(multiEndingMax.get(stroke) || 0, dynamicMaxLongest);
    if (maxForStroke < 2) return null;
    const cap = maxForStroke < maximum ? maxForStroke : maximum;
    const start = translations.length - reachableCountUpTo(1, cap);
    if (start >= translations.length) return null;
    const canWordStart = hasWordStarts && wordStartEndings.has(stroke);
    let fullStart = -1;
    for (let i = start; i < translations.length; i += 1) {
      let outline = translations[i].outline;
      let stepCount = translations[i].strokes.length + 1;
      for (let j = i + 1; j < translations.length; j += 1) {
        outline += "/" + translations[j].outline;
        stepCount += translations[j].strokes.length;
      }
      outline += "/" + stroke;
      if (canWordStart && stepCount < maximum) {
        const wsOutline = "/" + outline;
        if (stepCount + 1 <= maxProviderLongest || rawForward.has(wsOutline)) {
          const wsEntry = currentEntry(wsOutline, stepCount + 1, 0);
          if (wsEntry && !wsEntry.undo) {
            if (fullStart < 0) fullStart = translations.length - reachableCountUpTo(1, maximum);
            if (isPreviousWordFinished(i, fullStart)) {
              return { strokes: buildStrokesFrom(i, stroke), entry: wsEntry, replacedCount: translations.length - i };
            }
          }
        }
      }
      if (stepCount <= maximum && (stepCount <= maxProviderLongest || rawForward.has(outline))) {
        const entry = currentEntry(outline, stepCount, 0);
        if (entry && !entry.undo) {
          return { strokes: buildStrokesFrom(i, stroke), entry, replacedCount: translations.length - i };
        }
      }
    }
    return null;
  }

  // Folded suffix path (-Z, -D, -S, -G).
  if (!(strokeBits & SUFFIX_MASK)) return null;
  const active = [];
  let maxCap = 1;
  for (let s = 0; s < SUFFIX_INFO.length; s++) {
    const suffixKey = SUFFIX_INFO[s][0], suffixBit = SUFFIX_INFO[s][1];
    if (!(strokeBits & suffixBit)) continue;
    const restBits = strokeBits & ~suffixBit;
    if (!restBits) continue;
    const suffixEntry = currentEntry(suffixKey, 1, suffixBit);
    if (!suffixEntry) continue;
    const stripped = stenoCore.bitsToStroke(restBits);
    const endMax = Math.max(1, dynamicMaxLongest, multiEndingMax.get(stripped) || 0);
    if (endMax > maxCap) maxCap = endMax;
    active.push({ suffixEntry, stripped, restBits, canWordStart: hasWordStarts && wordStartEndings.has(stripped) });
  }
  if (!active.length) return null;

  const cap = maxCap < maximum ? maxCap : maximum;
  const start = translations.length - reachableCountUpTo(1, cap);
  let fullStart = -1;
  for (let i = start; i <= translations.length; i += 1) {
    let prefix = "";
    let stepCount = 1;
    if (i < translations.length) {
      prefix = translations[i].outline;
      stepCount += translations[i].strokes.length;
      for (let j = i + 1; j < translations.length; j += 1) {
        prefix += "/" + translations[j].outline;
        stepCount += translations[j].strokes.length;
      }
    }
    // Check word-start folded match first (exact Plover priority: /prefix/stripped before prefix/stripped).
    if (hasWordStarts && stepCount < maximum) {
      for (let a = 0; a < active.length; a++) {
        const act = active[a];
        if (!act.canWordStart) continue;
        const wsOutline = prefix ? `/${prefix}/${act.stripped}` : `/${act.stripped}`;
        const main = currentEntry(wsOutline, stepCount + 1, 0);
        if (!main || main.number || main.undo) continue;
        if (fullStart < 0) fullStart = translations.length - reachableCountUpTo(1, maximum);
        if (!isPreviousWordFinished(i, fullStart)) continue;
        const folded = foldSuffixEntry(main, act.suffixEntry);
        if (folded) return { strokes: buildStrokesFrom(i, stroke), entry: folded, replacedCount: translations.length - i };
      }
    }
    if (stepCount <= maximum) {
      for (let a = 0; a < active.length; a++) {
        const act = active[a];
        const mainOutline = prefix ? `${prefix}/${act.stripped}` : act.stripped;
        const main = currentEntry(mainOutline, stepCount, prefix ? 0 : act.restBits);
        if (!main || main.number || (main.undo && stepCount > 1)) continue;
        const folded = foldSuffixEntry(main, act.suffixEntry);
        if (folded) return { strokes: buildStrokesFrom(i, stroke), entry: folded, replacedCount: translations.length - i };
      }
    }
  }
  return null;
}

function tailIsPrefix() {
  const maximum = bookFormatter ? bookLongest : longestKey;
  const start = translations.length - reachableCountUpTo(0, maximum);
  for (let i = start; i < translations.length; i += 1) {
    let outline = translations[i].outline;
    for (let j = i + 1; j < translations.length; j += 1) outline += "/" + translations[j].outline;
    if (bookPrefixes.has(outline) && (bookFormatter || !skippedOnlyPrefixes.has(outline))) return true;
  }
  return false;
}

function pieceText(index) {
  const item = translations[index];
  if (!item.entry || item.entry.untranslated) return untranslatedText(item.outline);
  const prev = index > boundaryIndex() ? translations[index - 1] : null;
  const mode = prev?.entry?.caseNext;
  return mode ? stenoCore.applyCase(item.entry.text, mode) : item.entry.text;
}

function attachesToPrevious(index) {
  if (index <= boundaryIndex()) return false;
  const cur = translations[index].entry;
  const prev = translations[index - 1].entry;
  if (cur?.left || prev?.right) return true;
  return !!(cur?.glue && prev?.glue);
}

function collectSeqs(item, out) {
  const rep = item.replaced;
  for (let i = 0; i < rep.length; i++) {
    const prev = rep[i];
    out.push(prev.seq);
    if (prev.replaced.length) collectSeqs(prev, out);
  }
  return out;
}

/** The space-delimited word Plover would currently show for the newest translation. */
function currentToken() {
  if (bookFormatter) return formattedBookToken();
  const relBoundary = boundaryIndex();
  const end = translations.length - 1;
  if (end < relBoundary) return null;
  let start = end;
  while (attachesToPrevious(start)) start -= 1;
  if (start === end) {
    const item = translations[end];
    const absorbed = item.replaced.length ? collectSeqs(item, []) : [];
    return { text: pieceText(end), outline: item.outline, matched: !!(item.entry && !item.entry.untranslated), absorbed, merged: false };
  }
  let text = "";
  let outline = "";
  const absorbed = itemAbsorbed(translations[end]);
  let matched = true;
  for (let i = start; i <= end; i += 1) {
    const item = translations[i];
    const piece = pieceText(i);
    outline = outline ? `${outline}/${item.outline}` : item.outline;
    if (!item.entry || item.entry.untranslated) matched = false;
    if (i < end) {
      absorbed.push(item.seq);
      if (item.replaced.length) collectSeqs(item, absorbed);
    }
    if (i > start && item.entry?.left && !item.entry.glue && /^[a-z]/.test(piece) && /[A-Za-z]$/.test(text)) {
      text = addSuffix(text, piece);
    } else {
      text += piece;
    }
  }
  return { text, outline, matched, absorbed, merged: true };
}

function itemAbsorbed(item) {
  return item.replaced.length ? collectSeqs(item, []) : [];
}

function stepBookCaseCommands(prevCommands, item, before, after) {
  if (!after.case_next && !after.case_mode && !after.upper_carry) return EMPTY_FROZEN_ARRAY;
  const commands = new Map();
  for (let i = 0; i < prevCommands.length; i++) commands.set(prevCommands[i].field, prevCommands[i]);
  const pending = commands.get("case_next"), ops = item.entry?.ops || EMPTY_FROZEN_ARRAY;
  let nextIndex = -1, textIndex = -1, carriesCase = false, mode = null;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op.type === "case") nextIndex = i;
    else if (op.type === "text" && !op.key_combo) textIndex = i;
    else if (op.type === "carry_case" && !op.empty) carriesCase = true;
    else if (op.type === "mode" && op.mode !== "space") mode = op;
  }
  const next = nextIndex >= 0 ? ops[nextIndex] : undefined;
  const origin = { outline: item.outline, seq: item.seq };
  const hasMark = textIndex >= 0 && /\S/u.test(ops[textIndex].text);
  if (next && after.case_next === next.mode && (nextIndex > textIndex || carriesCase && !ops[textIndex]?.sentence))
    commands.set("case_next", hasMark ? { ...origin, field: "case_next", mode: next.mode, mark: true } : { ...origin, field: "case_next", mode: next.mode });
  else if (textIndex >= 0 && ops[textIndex].sentence && after.case_next === "cap" && !(nextIndex > textIndex))
    commands.set("case_next", { ...origin, field: "case_next", mode: "cap", mark: true });
  else if (textIndex >= 0 && (ops[textIndex].sentence || !carriesCase))
    commands.delete("case_next");
  if (mode && after.case_mode === mode.mode) commands.set("case_mode", { ...origin, field: "case_mode", mode: mode.mode });
  if (after.upper_carry && !before?.upper_carry) {
    const owner = next?.mode === "upper" ? { ...origin, mode: "upper" } : pending;
    if (owner) commands.set("upper_carry", { ...owner, field: "upper_carry", mode: "upper" });
  }
  if (!after.case_next) commands.delete("case_next");
  if (!after.case_mode) commands.delete("case_mode");
  if (!after.upper_carry) commands.delete("upper_carry");
  if (!commands.size) return EMPTY_FROZEN_ARRAY;
  const out = [];
  for (const row of commands.values()) out.push(Object.isFrozen(row) ? row : Object.freeze({ ...row }));
  return Object.freeze(out);
}

function ensureBookComputed(targetIndex) {
  const relBoundary = boundaryIndex();
  if (!bookBaseState) syncBookBase(bookBaseFormat);
  let first = targetIndex;
  while (first >= relBoundary && translations[first].bfVer !== bookBaseVersion) first--;
  first++;
  if (first <= targetIndex) {
    const known = bookFormatter.orthographyRank || isKnownWord;
    const baseEditable = bookBaseState.editable_start;
    for (let i = first; i <= targetIndex; i++) {
      let prevFormat = i === relBoundary ? bookBaseState : translations[i - 1].bfAfter;
      if (prevFormat.editable_start !== baseEditable) prevFormat = { ...prevFormat, editable_start: baseEditable };
      const prevLine = i === relBoundary ? bookBaseLine : translations[i - 1].bfAfterLine;
      const prevCmds = i === relBoundary ? bookBaseCommands : translations[i - 1].bfCmds;
      const item = translations[i];
      let after, isPlain = false;
      if (item.entry?.supported) {
        isPlain = !!item.entry._plain;
        after = bookFormatter.step(prevFormat, item.entry, known);
      } else if (bookFormatter.stepRaw) {
        after = bookFormatter.stepRaw(prevFormat, untranslatedText(item.outline));
      } else {
        after = bookFormatter.step(prevFormat, bookFormatter.raw(untranslatedText(item.outline)), known);
      }
      item.bfPrev = prevFormat;
      item.bfAfter = after;
      item.bfBeforeLine = prevLine;
      item.bfAfterLine = after === prevFormat ? prevLine : (!prevFormat.text.length && isPlain ? after.text : bookLineText(after.text));
      item.bfCmds = (!after.case_next && !after.case_mode && !after.upper_carry) ? EMPTY_FROZEN_ARRAY : stepBookCaseCommands(prevCmds, item, prevFormat, after);
      item.bfVer = bookBaseVersion;
    }
  }
  return translations[targetIndex];
}

function bookSequence() {
  const relBoundary = boundaryIndex();
  const items = translations.slice(relBoundary).map(item => ({ steps: item.strokes,
    record: { entry: item.entry?.supported ? item.entry : bookFormatter.raw(untranslatedText(item.outline)), source: "live" } }));
  return bookFormatter.sequence(items, { ...bookBaseFormat, editable_start: bookGraphemeLen(bookBaseFormat.text || "") }, {
    known: bookFormatter.orthographyRank || isKnownWord, includeHistory: true, tolerateUnavailable: true,
    lookup: steps => { const entry = lookupEntry(steps) || lookupWithSuffix(steps); return entry && { entry, steps }; },
  });
}

function dedupeSeqs(list) {
  if (list.length <= 1) return list;
  if (list.length === 2) return list[0] === list[1] ? [list[0]] : list;
  return [...new Set(list)];
}

function formattedBookToken() {
  const relBoundary = boundaryIndex();
  const len = translations.length - relBoundary;
  if (!len) { bookPreviousText = ""; return { text: "", outline: "", matched: true, absorbed: [], merged: false, formatted: true }; }

  if (bookFormatter.step) {
    const lastIdx = translations.length - 1;
    const lastItem = ensureBookComputed(lastIdx);
    const text = lastItem.bfAfterLine;
    // Fast common case: first translation after a word boundary.
    if (len === 1) {
      const from = lastItem.bfBeforeLine.length;
      const absorbed = dedupeSeqs(itemAbsorbed(lastItem));
      const word = text === bookPreviousText && !absorbed.length ? "" : (from ? text.slice(from) : text);
      bookPreviousText = text;
      return {
        text: word, outline: lastItem.outline,
        matched: !!(lastItem.entry?.supported && !lastItem.entry.untranslated),
        absorbed, merged: false, formatted: true, format_has_prefix: from > 0,
      };
    }
    let prefix = 0;
    const minLen = text.length < bookPreviousText.length ? text.length : bookPreviousText.length;
    while (prefix < minLen && text.charCodeAt(prefix) === bookPreviousText.charCodeAt(prefix)) prefix++;
    let first = len - 1;
    if (text !== bookPreviousText) {
      // Fast append check: previous text is unchanged and new translation appended after it.
      if (prefix === bookPreviousText.length && lastItem.bfBeforeLine.length === prefix) {
        first = len - 1;
      } else {
        for (let k = 0; k < len; k++) {
          if (translations[relBoundary + k].bfAfterLine.length > prefix) { first = k; break; }
        }
      }
    }
    // Book rolls back to the text before the first absorbed translation, so the
    // new text must still begin with it. A suffix can rewrite its root's ending
    // (beauty + ful -> beautiful, then + fulness): start where it is unchanged.
    while (first > 0 && !text.startsWith(translations[relBoundary + first].bfBeforeLine)) first--;
    const firstAbs = relBoundary + first;
    const from = translations[firstAbs].bfBeforeLine.length;
    const absorbed = itemAbsorbed(lastItem);
    let outline = translations[firstAbs].outline;
    let matched = !!(translations[firstAbs].entry?.supported && !translations[firstAbs].entry.untranslated);
    for (let i = firstAbs; i < lastIdx; i++) {
      const item = translations[i];
      absorbed.push(item.seq);
      if (item.replaced.length) collectSeqs(item, absorbed);
    }
    for (let i = firstAbs + 1; i <= lastIdx; i++) {
      const item = translations[i];
      outline += "/" + item.outline;
      if (matched && !(item.entry?.supported && !item.entry.untranslated)) matched = false;
    }
    const word = text === bookPreviousText && !absorbed.length ? "" : (from ? text.slice(from) : text);
    bookPreviousText = text;
    return {
      text: word, outline, matched, absorbed: dedupeSeqs(absorbed),
      merged: first < len - 1, formatted: true, format_has_prefix: from > 0,
    };
  }

  const current = translations.slice(relBoundary);
  const result = bookSequence(), text = bookLineText(result.format?.text ?? bookPreviousText);
  let prefix = 0;
  while (prefix < text.length && prefix < bookPreviousText.length && text[prefix] === bookPreviousText[prefix]) prefix++;
  let first = current.length - 1;
  if (text !== bookPreviousText) {
    const index = result.history?.findIndex(format => bookLineText(format.text).length > prefix);
    if (index >= 0) first = index;
  }
  while (first > 0 && !text.startsWith(bookLineText(result.formats?.[first]?.text))) first--;
  const from = bookLineText(result.formats?.[first]?.text).length, absorbed = collectSeqs(current.at(-1), []);
  for (let i = first; i < current.length - 1; i++) absorbed.push(current[i].seq, ...collectSeqs(current[i], []));
  const word = text === bookPreviousText && !absorbed.length ? "" : text.slice(from);
  bookPreviousText = text;
  return { text: word, outline: current.slice(first).flatMap(item => item.strokes).join("/"),
    matched: current.slice(first).every(item => item.entry?.supported && !item.entry.untranslated), absorbed: [...new Set(absorbed)],
    merged: first < current.length - 1, formatted: true, format_has_prefix: from > 0 };
}

export function undoLastTranslation() {
  const relBoundary = boundaryIndex();
  const index = translations.length - 1;
  // A closed finished word is out of reach: Undo has nothing left, as with no history.
  if (index < 0 || index < relBoundary && !reopen?.(translations[index].seq)) {
    return { undo: true, word: "", seq: 0, seqs: [], silent: false };
  }
  const last = translations.pop();
  const rep = last.replaced;
  if (rep.length) {
    for (let i = 0; i < rep.length; i++) {
      rep[i].bfVer = -1;
      translations.push(rep[i]);
    }
  }
  const absIndex = historyBase + index;
  let movedBoundary = false;
  while (absIndex < boundaryAbs) {
    movedBoundary = true;
    const prev = boundaries.pop();
    if (prev) { boundaryAbs = prev.at > historyBase ? prev.at : historyBase; reopen = prev.reopen; }
    else { boundaryAbs = historyBase; reopen = null; break; }
  }
  if (movedBoundary && bookFormatter) bookBaseVersion++;
  const token = currentToken();
  return {
    undo: true,
    word: token?.text || "",
    seq: last.seq,
    seqs: [last.seq],
    silent: false,
  };
}

export function recentStrokes() {
  const strokes = [];
  for (let i = boundaryIndex(); i < translations.length; i += 1) strokes.push(...translations[i].strokes);
  return strokes;
}

function bookCaseCommands(sequence, items = translations.slice(boundaryIndex())) {
  // Actual formatting ownership is independent of visible text and Ruby's Undo
  // ledger. Retain only the commands whose effects still exist in this state.
  const commands = new Map((bookBaseFormat.case_commands || []).map(row => [row.field, row]));
  if (sequence) for (const [index, item] of items.entries()) {
    const after = sequence.history?.[index];
    if (!after) continue;
    const pending = commands.get("case_next"), ops = item.entry?.ops || [];
    const nextIndex = ops.findLastIndex(op => op.type === "case"), next = ops[nextIndex];
    const textIndex = ops.findLastIndex(op => op.type === "text" && !op.key_combo);
    const carriesCase = ops.some(op => op.type === "carry_case" && !op.empty);
    const mode = ops.findLast(op => op.type === "mode" && op.mode !== "space");
    const origin = { outline: item.outline, seq: item.seq };
    // A mark that types text and leaves the capital (KW-BGS {} " {^}{-|}, TP-PL {.})
    // owns it too, so Ruby shows "TP-PL Cap next" until the next word, dimmed.
    const mark = textIndex >= 0 && /\S/u.test(ops[textIndex].text) ? { mark: true } : {};
    if (next && after.case_next === next.mode && (nextIndex > textIndex || carriesCase && !ops[textIndex]?.sentence))
      commands.set("case_next", { ...origin, field: "case_next", mode: next.mode, ...mark });
    else if (textIndex >= 0 && ops[textIndex].sentence && after.case_next === "cap" && !(nextIndex > textIndex))
      commands.set("case_next", { ...origin, field: "case_next", mode: "cap", mark: true });
    else if (textIndex >= 0 && (ops[textIndex].sentence || !carriesCase)) commands.delete("case_next");
    if (mode && after.case_mode === mode.mode) commands.set("case_mode", { ...origin, field: "case_mode", mode: mode.mode });
    if (after.upper_carry && !sequence.formats?.[index]?.upper_carry) {
      const owner = next?.mode === "upper" ? { ...origin, mode: "upper" } : pending;
      if (owner) commands.set("upper_carry", { ...owner, field: "upper_carry", mode: "upper" });
    }
    for (const field of ["case_next", "case_mode", "upper_carry"]) if (!after[field]) commands.delete(field);
  }
  return Object.freeze([...commands.values()].map(row => Object.freeze({ ...row })));
}

/** Read-only formatting for the next translation in the current input boundary.
 * Helpers must correlate seq/theory/generation before using it as context. */
export function getStenoFormattingContext() {
  const snapshot = getStenoDictionarySnapshot();
  if (!snapshot) return null;
  const relBoundary = boundaryIndex();
  const previous = translations.length > relBoundary ? translations[translations.length - 1] : null;
  const maxLen = bookFormatter ? bookLongest : longestKey;
  let lookupPrefix = EMPTY_FROZEN_ARRAY;
  if (previous) {
    const list = [];
    let strokeCount = 0;
    for (let i = translations.length - 1; i >= relBoundary; i--) {
      const item = translations[i];
      strokeCount += item.strokes.length;
      if (strokeCount >= maxLen) break;
      list.push(item.frozenStrokes || (item.frozenStrokes = Object.freeze(item.strokes.slice())));
    }
    if (list.length > 1) list.reverse();
    if (list.length) lookupPrefix = Object.freeze(list);
  }
  if (!bookFormatter) {
    return Object.freeze({
      theory: snapshot.theory, dictionary_generation: snapshot.generation,
      profile: "normal", seq: previous?.seq || 0,
      case_next: previous?.entry?.caseNext || null,
      attach_next: !!previous?.entry?.right, glue: !!previous?.entry?.glue,
      lookup_prefix: lookupPrefix,
    });
  }
  const { format: formatted, commands } = currentBookTail();
  if (!formatted) {
    return Object.freeze({
      theory: snapshot.theory, dictionary_generation: snapshot.generation,
      profile: bookFormatter.profile || "normal", seq: previous?.seq || 0,
      case_next: previous?.entry?.caseNext || null,
      attach_next: !!previous?.entry?.right, glue: !!previous?.entry?.glue,
      lookup_prefix: lookupPrefix,
    });
  }
  const fText = formatted.text;
  const lastCode = fText.length ? fText.charCodeAt(fText.length - 1) : 0;
  return Object.freeze({
    theory: snapshot.theory, dictionary_generation: snapshot.generation,
    profile: bookFormatter.profile || "normal", seq: previous?.seq || 0,
    case_next: formatted.case_next,
    attach_next: formatted.attach_next, glue: formatted.glue,
    case_mode: formatted.case_mode, space_char: formatted.space_char, upper_carry: formatted.upper_carry,
    word_finished: formatted.word_finished, orthography: formatted.orthography,
    book_line_break: lastCode === 10 || lastCode === 13,
    case_commands: commands,
    lookup_prefix: lookupPrefix,
  });
}

export function translateStroke(outline) {
  const result = translateInputStroke(outline, null);
  // Capture at translation receipt, before a later stroke can advance the
  // formatter. Readers must not infer current case from an Undo's removed seq.
  if (bookFormatter) result.format_state = getStenoFormattingContext();
  return result;
}

function translateInputStroke(outline, macroChain) {
  const stroke = stenoCore.normalizeOutline(outline);
  if (!stroke) return { undo: false, word: "", seq: 0, silent: false };
  const strokeBits = stenoCore.strokeToBits(stroke);
  const own = lookupSingleStroke(stroke, strokeBits);
  if (own?.macro && macroChain?.has(stroke)) return { seq: 0, word: "", silent: true };
  if (own?.macro === "repeat") {
    const previous = translations.at(-1);
    const repeated = previous && translations.length > boundaryIndex() && previous.strokes.at(-1);
    if (!repeated || currentEntry(repeated, 1)?.macro) return { seq: 0, word: "", silent: true };
    const chain = macroChain || new Set();
    chain.add(stroke);
    return translateInputStroke(repeated, chain);
  }
  if (own?.ops?.[0]?.type === "retro_space" && bookFormatter?.retro) {
    const retroRow = item => ({ steps: item.strokes, record: item.entry && { entry: item.entry }, replaced: item.replaced.map(retroRow) });
    const retro = bookFormatter.retro(own, translations.slice(boundaryIndex()).map(retroRow), steps => {
      const entry = lookupEntry(steps) || lookupWithSuffix(steps); return entry && { entry };
    });
    if (retro) {
      if (!retro.supported || !retro.count) return { seq: 0, word: "", silent: true };
      const replaced = translations.splice(-retro.count);
      const seq = rememberTranslation([stroke], retro.entry, replaced), token = currentToken();
      const note = commandNoteValue(retro.entry);
      const tape = tapeTagFor([stroke], retro.entry);
      const out = { undo: false, seq, word: token.text, outline: token.outline, matched: token.matched,
        replaced: true, absorbed: token.absorbed, silent: !token.text, formatted: true, format_has_prefix: !!token.format_has_prefix };
      if (note) out.command_note = note;
      if (tape) out.tape = tape;
      return out;
    }
  }
  if (own?.macro === "toggle-star") {
    const previous = translations.at(-1);
    if (!previous || translations.length <= boundaryIndex()) {
      return { seq: 0, word: "", outline: stroke, matched: true, silent: true };
    }
    const prevBits = stenoCore.strokeToBits(previous.strokes.at(-1));
    if (!prevBits) return { seq: 0, word: "", silent: true };
    const toggled = stenoCore.bitsToStroke(prevBits ^ STAR_BIT);
    // A user mapping can make the toggled chord another toggle macro. Keep
    // that command neutral rather than recursively consuming prior input.
    if (currentEntry(toggled, 1, prevBits ^ STAR_BIT)?.macro) {
      const seq = rememberTranslation([stroke], own, EMPTY_ARRAY);
      return { seq, word: "", outline: stroke, matched: true, silent: true, command: { keys: [] } };
    }
    translations.pop();
    for (let i = 0; i < previous.replaced.length; i++) {
      previous.replaced[i].bfVer = -1;
      translations.push(previous.replaced[i]);
    }
    if (bookFormatter) {
      const relBoundary = boundaryIndex();
      if (translations.length <= relBoundary) bookPreviousText = "";
      else if (bookFormatter.step) bookPreviousText = ensureBookComputed(translations.length - 1).bfAfterLine;
      else bookPreviousText = bookLineText(bookSequence().format?.text ?? "");
    }
    const chain = macroChain || new Set();
    chain.add(stroke);
    const result = translateInputStroke(toggled, chain);
    return { ...result, replaced: true, undo_from: previous.seq,
      absorbed: [...new Set([previous.seq, ...collectSeqs(previous, []), ...(result.absorbed || [])])] };
  }
  if (own?.undo || (!own && stroke === "*")) return undoLastTranslation();

  // plover-last-translation 0.0.2 (a Lapwing AIO dependency) replays the last
  // N translations as new translations with their original strokes and
  // mapping: a later stroke can extend them (KAT/#/TKOG -> cat catalogue) and
  // Undo removes one at a time. With nothing to repeat it does nothing at all.
  // Each repeated translation is its own packet (earlier ones in `before`),
  // so Book's per-translation Undo history matches the translator.
  // A word boundary (a drill accepting its word) only stops later outlines from
  // absorbing earlier words; the completed word can still be repeated. Copies
  // land after the boundary. A reset (new run) clears what can be repeated.
  if (own?.macro === "repeat-translation") {
    const previous = translations.slice(Math.max(0, translations.length - (own.count || 1)));
    if (!previous.length) return { seq: 0, word: "", silent: true };
    const packets = previous.map(item => {
      const seq = rememberTranslation(item.strokes, item.entry, EMPTY_ARRAY), token = currentToken(), command = item.entry?.command;
      const tape = tapeTagFor(item.strokes, item.entry);
      const packet = { undo: false, word: token.text, outline: token.outline, matched: token.matched, replaced: !!token.merged,
        absorbed: token.absorbed, silent: token.matched && !token.text };
      if (command) packet.command = command;
      if (tape) packet.tape = tape;
      if (token.formatted) { packet.formatted = true; packet.format_has_prefix = token.format_has_prefix; }
      packet.seq = seq;
      if (bookFormatter) packet.format_state = getStenoFormattingContext();
      return packet;
    });
    const last = packets[packets.length - 1];
    return packets.length > 1 ? { ...last, before: packets.slice(0, -1) } : last;
  }

  let match = longestMatch(stroke, strokeBits, false);
  let matchedStrokes, matchedEntry, replacedCount = 0;
  if (match) {
    matchedStrokes = match.strokes;
    matchedEntry = match.entry;
    replacedCount = match.replacedCount;
  } else if (own) {
    matchedStrokes = [stroke];
    matchedEntry = own;
  } else {
    match = longestMatch(stroke, strokeBits, true);
    if (match) {
      matchedStrokes = match.strokes;
      matchedEntry = match.entry;
      replacedCount = match.replacedCount;
    } else {
      matchedStrokes = [stroke];
      matchedEntry = null;
    }
  }
  const replaced = replacedCount ? translations.splice(translations.length - replacedCount) : EMPTY_ARRAY;
  const seq = rememberTranslation(matchedStrokes, matchedEntry, replaced);
  const token = currentToken();
  const pending = !matchedEntry && tailIsPrefix();
  const out = {
    undo: false,
    word: token.text,
    outline: token.outline,
    matched: token.matched,
    pending,
    replaced: replacedCount > 0 || token.merged,
    absorbed: token.absorbed,
    silent: token.matched && !token.text,
  };
  if (matchedEntry) {
    if (matchedEntry.command) out.command = matchedEntry.command;
    if (bookFormatter) {
      const note = commandNoteValue(matchedEntry);
      if (note) out.command_note = note;
    }
    const tape = tapeTagFor(matchedStrokes, matchedEntry);
    if (tape) out.tape = tape;
    if (bookFormatter && (matchedEntry._enter !== undefined ? matchedEntry._enter : isBookEnterEntry(matchedEntry))) {
      out.enter = true;
    }
  }
  if (token.formatted) {
    out.formatted = true;
    out.format_has_prefix = token.format_has_prefix;
  }
  out.seq = seq;
  return out;
}

// One loader for every profile: the server serves the bundled Standard stack
// and the user's Modify files through the same manifest, lowest priority first.
async function readDictionaryStack(profile) {
  const root = `/api/steno/dictionaries/${profile}`;
  const response = await fetch(root, { cache: "no-store" });
  if (!response.ok) throw new Error("Dictionary service is unavailable");
  const manifest = await response.json();
  if (manifest?.version !== 2 || manifest.profile !== profile || !Array.isArray(manifest.files)) throw new Error("Restart FalcoType to load dictionary profiles");
  if (manifest.errors?.length) throw new Error(manifest.errors.join("; "));
  if (manifest.files.length > 32) throw new Error("At most 32 dictionaries can be loaded");
  const sources = await Promise.all(manifest.files.map(async file => {
    if (typeof file.name !== "string" || /[/\\]/u.test(file.name) || !/\.json$/iu.test(file.name) || !/^[a-f0-9]{64}$/u.test(file.revision)) throw new Error("Invalid dictionary manifest");
    const result = await fetch(`${root}/file/${encodeURIComponent(file.name)}?revision=${file.revision}`, { cache: "no-store" });
    if (!result.ok) throw new Error(`${file.name}: could not load this revision; retry Reload`);
    const entries = await result.json();
    if (!entries || typeof entries !== "object" || Array.isArray(entries) || Object.entries(entries).some(([key, value]) => !key.trim() || typeof value !== "string")) throw new Error(`${file.name}: expected outline-to-text JSON`);
    return { name: file.name, revision: file.revision, entries };
  }));
  return {
    folder: typeof manifest.folder === "string" ? manifest.folder : null,
    installed: manifest.modify ? sources.length > 0 : manifest.installed !== false,
    sources,
  };
}

export async function reloadStenoDictionaries(profile) {
  // A Reload belongs to the profile it was asked for; it never selects one.
  if (normalizeDictionaryProfile(profile) !== wantedProfile) throw new Error("The dictionary profile changed; Reload again");
  const loaded = await ensureStenoDict(profile, { reload: true, throwOnError: true });
  // An empty Modify folder is a valid, honest state; the status line reports it.
  if (!loaded && !dictionarySnapshot?.modify) throw new Error("No usable dictionaries were loaded");
  return true;
}

// Commits only a complete, validated stack. A failed Reload keeps the previous
// dictionaries, generation and live buffer; a failed switch commits an empty,
// incomplete profile with its error rather than falling back to other data.
export function ensureStenoDict(profile, { retryIncomplete = false, reload = false, throwOnError = false } = {}) {
  if (profile) wantedProfile = normalizeDictionaryProfile(profile);
  const target = wantedProfile;
  if (loadedProfile === target && !loadingPromise && !reload && !(retryIncomplete && dictionarySnapshot?.complete === false)) return Promise.resolve(true);

  const job = (loadingPromise || Promise.resolve()).catch(() => {}).then(async () => {
    void loadEnglishWordlist();
    const same = loadedProfile === target;
    const repair = (retryIncomplete || reload) && same && dictionarySnapshot?.complete === false;
    if (same && !repair && !reload) return true;
    const theory = profileTheory(target), modify = target.endsWith("_modify");
    let stack, loadError = null;
    try { stack = await readDictionaryStack(target); }
    catch (error) {
      // A failed Reload or repair keeps what is loaded; a failed switch shows its error.
      if (reload) throw error;
      if (same) return forwardCount > 0;
      stack = { folder: null, installed: false, sources: [] }; loadError = String(error.message || error);
    }
    let providers = same ? generatedProviders : [], generatedAvailable = same ? dictionarySnapshot.generated_available : null;
    if (theory === "lapwing" && (!same || reload || generatedAvailable === false)) {
      try {
        const mod = await import("./lapwing-providers.js");
        providers = mod.loadLapwingProviders ? await mod.loadLapwingProviders(target) : mod.createLapwingProviders();
        generatedAvailable = providers.length > 0;
      } catch (error) {
        providers = []; generatedAvailable = false;
        console.warn("[Steno] Lapwing extra dictionaries unavailable:", error);
      }
    }
    const fileKey = sources => JSON.stringify(sources.map(source => [source.name, source.revision]));
    if (same && !loadError && !dictionarySnapshot.load_error && Boolean(stack.installed) === Boolean(dictionarySnapshot.installed) &&
      fileKey(stack.sources) === fileKey(dictionarySnapshot.files) &&
      providers === generatedProviders && generatedAvailable === dictionarySnapshot.generated_available) return forwardCount > 0;
    reverse.clear(); reverseFold.clear(); forward.clear(); skippedForward.clear(); rawForward = new Map();
    setGeneratedProviders(providers); generatedNormalEntries.clear(); bookEntries.clear();
    if (!same) resetStrokeBuffer({ retire: false });
    // The extra providers sit above the static stack, Standard or Modify alike.
    const finite = [...providers].reverse().filter(provider => provider.entries);
    const stacks = [...stack.sources.map(source => source.entries), ...finite.map(provider => provider.entries)];
    const names = [...stack.sources.map(source => source.name), ...finite.map(provider => provider.name)];
    stacks.forEach((data, index) => {
      for (const [outline, translation] of Object.entries(data)) addEntry(outline, translation, index > 0);
    });
    rebuildIndexes(); loadedProfile = target; loadedTheory = theory;
    const snap = { version: 2, profile: target, theory, modify, installed: Boolean(stack.installed),
      generation: ++dictionaryGeneration, complete: !loadError, load_error: loadError, folder: stack.folder,
      files: Object.freeze(stack.sources.map(({ name, revision, entries }) => Object.freeze({ name, revision, entries: Object.keys(entries).length }))),
      providers: Object.freeze([...providers]), generated_available: generatedAvailable,
      sources: Object.freeze(stacks.map((data, index) => Object.freeze({ name: names[index], priority: index, prefer: index > 0, entries: Object.freeze(data) }))) };
    // Non-enumerable shared read-only view so HelperResolver reuses rawForward
    // and prefixes instead of duplicating ~40 MB of dictionary tables in RAM.
    Object.defineProperty(snap, "shared", {
      value: Object.freeze({ rawForward, prefixes: bookPrefixes, longest: bookLongest, hasWordStarts }),
      enumerable: false,
    });
    dictionarySnapshot = Object.freeze(snap);
    document.dispatchEvent(new CustomEvent("steno-dict-ready", { detail: { theory, profile: target, generation: dictionaryGeneration } }));
    return forwardCount > 0;
  }).catch(err => {
    console.warn("[Steno] Dictionary load failed:", err);
    if (throwOnError) throw err;
    return false;
  });
  const completion = job.finally(() => { if (loadingPromise === completion) loadingPromise = null; });
  loadingPromise = completion;
  return completion;
}

/** The loaded dictionary file or Lapwing extra that owns an outline, for the
 * Chord Test; null when nothing translates it. */
export function outlineSource(outline) {
  const stroke = normalizeOutline(outline);
  if (!stroke || !dictionarySnapshot || loadedProfile !== wantedProfile) return null;
  const generated = generatedRecord(stroke);
  if (generated) return generated.source;
  if (!rawForward.has(stroke)) return loadedTheory === "plover" && getNumberBarEntries()[stroke] !== undefined ? "Plover number bar" : null;
  for (let index = dictionarySnapshot.sources.length - 1; index >= 0; index--)
    if (Object.hasOwn(dictionarySnapshot.sources[index].entries, stroke)) return dictionarySnapshot.sources[index].name;
  return "dictionary";
}

export function lookupOutline(outline) {
  const stroke = normalizeOutline(outline);
  if (!stroke) return "";
  return currentEntry(stroke)?.text || "";
}

export function lookupPhrase(phrase) {
  const raw = String(phrase || "").trim();
  if (!raw) return { best: "", alts: [], phrasing: [], fingerspelled: false };
  const stripped = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  const keys = [raw, raw.toLowerCase(), stripped, stripped.toLowerCase()];
  const hit = keys.map((key) => key && reverse.get(key)).find((rec) => rec?.best)
    || keys.map((key) => key && reverseFold.get(key.toLowerCase())).find((rec) => rec?.best);
  {
    const allAlts = new Set(hit ? [hit.best, ...(hit.alts || [])] : []);
    for (const key of keys) {
      if (!key) continue;
      const rec = reverse.get(key) || reverseFold.get(key.toLowerCase());
      if (rec) {
        if (rec.best) allAlts.add(rec.best);
        (rec.alts || []).forEach((item) => allAlts.add(item));
      }
    }
    // A phrasing system's outlines (Jeff phrasing) are named so Practice can
    // list them after the dictionary's, marked; near-copies aren't suggested.
    const phrasing = new Set();
    for (const provider of generatedProviders) if (provider.reverseLookup)
      for (const key of new Set(keys)) for (const steps of suggestedReverse(provider, key)) {
        const outline = normalizeOutline(steps.join("/"));
        allAlts.add(outline);
        if (provider.phrasing) phrasing.add(outline);
      }
    const matching = [...allAlts].filter(outline => {
      const entry = currentEntry(outline); return entry && !entry.command && keys.some(key => key.toLowerCase() === entry.text?.toLowerCase());
    });
    // The dictionary first: a phrasing outline is hidden (it still types) when
    // the dictionary has one as short for the same text.
    const dictionary = matching.filter(outline => !phrasing.has(outline));
    const valid = matching.filter(outline => !phrasing.has(outline) || !phrasingBeaten(outline, dictionary));
    if (valid.length) {
      const best = valid.includes(hit?.best) ? hit.best : valid.sort((a, b) => phrasing.has(a) - phrasing.has(b) || outlineScore(a) - outlineScore(b))[0];
      return { best, alts: valid.filter(outline => outline !== best), phrasing: valid.filter(outline => phrasing.has(outline)), fingerspelled: false };
    }
  }
  return { best: fingerspell(raw), alts: [], phrasing: [], fingerspelled: true };
}

export function isDictReady() {
  return !!loadedProfile && loadedProfile === wantedProfile;
}
