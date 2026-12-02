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

// --- Translation parsing (subset of Plover formatting that affects practice text) ---

const PUNCTUATION = new Set([".", ",", "?", "!", ":", ";", "..."]);
const WORD_ERASE = /^#(BackSpace|Control_[lLrR]?\(BackSpace\)|Control\(BackSpace\))$/;

// plover-last-translation: =repeat_last_translation[:N], N translations (default 1).
function repeatTranslationCount(raw) {
  const match = /^=repeat_last_translation(?::([^,]*).*)?$/u.exec(raw);
  return match ? Math.max(1, Number.parseInt(match[1], 10) || 1) : 0;
}

function parseTranslation(raw) {
  const original = String(raw ?? ""), trimmed = original.trim();
  if (!trimmed) return null;
  const macroName = original.startsWith("=") && original.endsWith(":") ? original.slice(0, -1) : original;
  if (macroName === "=undo") return { text: "", undo: true };
  const repeatCount = repeatTranslationCount(original);
  if (repeatCount) return { text: "", macro: "repeat-translation", count: repeatCount };
  const macro = { "{*}": "toggle-star", "=retro_toggle_asterisk": "toggle-star",
    "{*+}": "repeat", "=repeat_last_stroke": "repeat" }[macroName];
  if (macro) return { text: "", macro };
  if (/^=\w+(?::|$)/u.test(trimmed)) return null;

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
  return applyStenoSuffix(word, suffix);
}


// --- Dictionaries ---

const reverse = new Map();
const reverseFold = new Map();
const forward = new Map();
// Book opts into the shared formatter; Normal keeps its existing parsed entries.
const rawForward = new Map(), bookEntries = new Map(), bookPrefixes = new Set();
const bookSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
let bookFormatter = null, bookLongest = 1, bookPreviousText = "", hasWordStarts = false;
let bookBaseFormat = {};
let generatedProviders = [], generatedNormalEntries = new Map();
function generatedRecord(outline) {
  const steps = outline.split("/");
  for (const provider of generatedProviders) {
    const raw = steps.length <= provider.longestKey ? provider.lookup(steps) : undefined;
    if (raw !== undefined) return { raw, source: provider.name };
  }
  return null;
}
export function setStenoFormatter(formatter = null) {
  if (bookFormatter === formatter) return;
  bookFormatter = formatter; bookEntries.clear(); resetStrokeBuffer();
}
// Plover writes an untranslated number stroke in digits (#STKR-LGS -> 12KR-8GS).
// Lapwing has no number key, so its # strokes keep their steno spelling.
const untranslatedText = outline => loadedTheory === "plover" ? outline.split("/").map(stenoCore.numberStrokeText).join("/") : outline;
function currentEntry(outline) {
  const generated = generatedRecord(outline), raw = generated ? generated.raw : rawForward.get(outline);
  const fallback = loadedTheory === "plover" && raw === undefined ? getNumberBarEntries()[outline] : undefined;
  if (typeof raw === "string" && /^\{plover:deleted\}$/iu.test(raw)) return undefined;
  if (raw === undefined && fallback === undefined) return undefined;
  if (raw === "") return bookFormatter ? { ...bookFormatter.raw(untranslatedText(outline)), raw: "", untranslated: true } : { text: untranslatedText(outline), raw: "", untranslated: true };
  if (!bookFormatter) {
    if (!generated) return forward.get(outline) || (fallback ? { ...parseTranslation(fallback), number: true } : { text: "", command: { keys: [] } });
    if (!generatedNormalEntries.has(outline)) {
      if (generatedNormalEntries.size >= 2048) generatedNormalEntries.clear();
      generatedNormalEntries.set(outline, parseTranslation(raw) || { text: "", command: { keys: [] } });
    }
    return generatedNormalEntries.get(outline);
  }
  if (!bookEntries.has(outline)) {
    if (bookEntries.size >= 4096) bookEntries.clear();
    const parsed = bookFormatter.parse(raw ?? fallback), number = raw === undefined ? { number: true } : {};
    bookEntries.set(outline, parsed.supported ? { ...parsed, raw: raw ?? fallback, ...number } : { ...parsed, raw: raw ?? fallback, ...number, supported: true, ops: [], text: "", command: { keys: [] }, unavailable: parsed.reason });
  }
  return bookEntries.get(outline);
}
const prefixes = new Set();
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

function addEntry(outline, rawTranslation, prefer) {
  const stroke = normalizeOutline(outline);
  if (!stroke) return;
  if (rawForward.has(stroke) && !prefer) return;
  rawForward.set(stroke, String(rawTranslation ?? ""));
  const entry = parseTranslation(rawTranslation);
  if (!entry) { forward.delete(stroke); return; }

  if (!forward.has(stroke) || prefer) {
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
  bookEntries.clear(); generatedNormalEntries.clear(); bookPrefixes.clear(); bookLongest = 1;
  hasWordStarts = false;
  for (const outline of rawForward.keys()) {
    if (outline.startsWith("/")) hasWordStarts = true;
    const steps = outline.split("/"); bookLongest = Math.max(bookLongest, steps.length);
    for (let i = 1; i < steps.length; i++) bookPrefixes.add(steps.slice(0, i).join("/"));
  }
  prefixes.clear();
  longestKey = 1;
  for (const outline of forward.keys()) {
    const parts = outline.split("/");
    if (parts.length > longestKey) longestKey = parts.length;
    let acc = "";
    for (let i = 0; i < parts.length - 1; i += 1) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      prefixes.add(acc);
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
const boundaries = []; // Earlier boundaries, newest last: { at, reopen }.
const HISTORY = 100;
let boundary = 0;
let reopen = null;
let translationSeq = 0;
let bufferEpoch = 0;
export function getStenoBufferEpoch() { return bufferEpoch; }

export function resetStrokeBuffer({ retire = true } = {}) {
  if (retire) bufferEpoch++;
  translations.length = 0;
  boundaries.length = 0;
  boundary = 0;
  reopen = null;
  bookPreviousText = "";
  bookBaseFormat = {};
}

// Sequence IDs stay global so temporary strokes cannot collide with parked undo entries.
export function suspendStrokeBuffer() {
  bufferEpoch++;
  const saved = { translations: translations.splice(0), boundaries: boundaries.splice(0), boundary, reopen, bookPreviousText, bookBaseFormat };
  boundary = 0;
  reopen = null;
  bookPreviousText = "";
  bookBaseFormat = {};
  return () => {
    resetStrokeBuffer();
    translations.push(...saved.translations);
    boundaries.push(...saved.boundaries);
    boundary = saved.boundary;
    reopen = saved.reopen;
    bookPreviousText = saved.bookPreviousText;
    bookBaseFormat = saved.bookBaseFormat;
  };
}

// A Book edit can be rejected after translation (e.g. protected correct words).
// Restore its last accepted state without consuming sequence IDs or retiring
// subsequent queued strokes from the same owner.
export function checkpointStrokeBuffer() {
  const saved = { translations: translations.slice(), boundaries: boundaries.slice(), boundary, reopen, bookPreviousText, bookBaseFormat,
    formatter: bookFormatter, generation: dictionaryGeneration, epoch: bufferEpoch };
  return () => {
    if (saved.formatter !== bookFormatter || saved.generation !== dictionaryGeneration || saved.epoch !== bufferEpoch) return false;
    translations.splice(0, translations.length, ...saved.translations);
    boundaries.splice(0, boundaries.length, ...saved.boundaries);
    boundary = saved.boundary; reopen = saved.reopen; bookPreviousText = saved.bookPreviousText; bookBaseFormat = saved.bookBaseFormat;
    return true;
  };
}

// Book moves to its next unit on this stroke's word. The newest translation steps
// aside so the unit's word boundary lands before it, then comes back as the next
// unit's first word, where later strokes can still join it (TER/PHEU/TPHAL).
export function holdLastTranslation() {
  const last = translations.at(-1);
  if (!bookFormatter || !last || last.replaced.length || translations.length <= boundary) return null;
  const cancel = checkpointStrokeBuffer();
  translations.pop();
  return {
    cancel,
    replay() {
      translations.push(last);
      return { ...currentToken(), seq: last.seq, format_state: getStenoFormattingContext() };
    },
  };
}

// `reopen(seq)`: whether Undo of the finished word's last translation `seq` may step back
// into it. Without it the word stays closed. The newest mark of a boundary decides.
export function markWordBoundary({ preservePendingCase = false, reopen: rule = null } = {}) {
  const mode = bookFormatter && getStenoFormattingContext();
  const moved = boundary !== translations.length;
  if (moved) { boundaries.push({ at: boundary, reopen }); boundary = translations.length; }
  reopen = rule;
  if (!moved && !mode) return;
  bookPreviousText = "";
  bookBaseFormat = mode ? { case_mode: mode.case_mode, space_char: mode.space_char,
    ...(preservePendingCase ? { case_next: mode.case_next, upper_carry: mode.upper_carry } : {}),
    case_commands: (mode.case_commands || []).filter(row => row.field === "case_mode" || preservePendingCase) } : {};
}

function rememberTranslation(strokes, entry, replaced) {
  const seq = ++translationSeq;
  translations.push({ strokes: strokes.slice(), entry: entry || null, replaced: replaced || [], seq });
  if (translations.length > HISTORY) {
    if (bookFormatter && boundary === 0) {
      const sequence = bookSequence(), first = sequence.history?.[0];
      if (first) bookBaseFormat = { ...first, case_commands: bookCaseCommands(sequence, translations.slice(0, 1)) };
    }
    translations.shift();
    boundary = Math.max(0, boundary - 1);
    // New rows: checkpoints share the old ones.
    for (let i = 0; i < boundaries.length; i += 1) boundaries[i] = { ...boundaries[i], at: Math.max(0, boundaries[i].at - 1) };
  }
  return seq;
}

// Ruby says what a command entry does ("No space · Cap next").
const commandNote = entry => { const note = bookFormatter && stenoCore.stenoCommandNote(entry); return note ? { command_note: note } : {}; };

// The paper tape reads the stroke's own dictionary entry in every profile: Book
// entries are parsed already; Normal keeps the raw text beside its entries.
const tapeEntries = new Map();
function tapeInfo(strokes, entry) {
  if (!entry || entry.untranslated) return {};
  const outline = strokes.join("/");
  let tape;
  if (entry.ops) tape = stenoCore.stenoTapeTags(entry, typeof entry.raw === "string" ? entry.raw : "");
  else {
    const generated = generatedRecord(outline);
    const raw = generated ? generated.raw : rawForward.get(outline) ?? (loadedTheory === "plover" ? getNumberBarEntries()[outline] : undefined);
    if (typeof raw === "string") {
      let parsed = tapeEntries.get(raw);
      if (!parsed) {
        if (tapeEntries.size >= 2048) tapeEntries.clear();
        parsed = stenoCore.parseStenoTranslation(raw); tapeEntries.set(raw, parsed);
      }
      tape = stenoCore.stenoTapeTags(parsed, raw);
    } else if (entry.text) tape = { text: entry.text, tags: [], title: "" }; // A word with a folded suffix.
  }
  return tape ? { tape } : {};
}

/** One stroke's own entry as the live paper tape shows it ({ text, tags, title,
 * attach }), or null when the stroke writes nothing known on its own. */
export function strokeTape(stroke) {
  const outline = normalizeOutline(stroke);
  return outline ? tapeInfo([outline], currentEntry(outline)).tape || null : null;
}

function lookupEntry(strokes) {
  const entry = currentEntry(strokes.join("/"));
  if (!entry || (entry.undo && strokes.length > 1)) return null;
  return entry;
}

/** Plover implicit suffix: KATS -> KAT + -S when KATS itself is not defined. */
function lookupWithSuffix(strokes) {
  const keys = parseStrokeKeys(strokes[strokes.length - 1]);
  if (!keys) return null;
  for (const suffixKey of SUFFIX_KEYS) {
    if (!keys.has(suffixKey)) continue;
    const suffix = currentEntry(formatKeys(new Set([suffixKey])));
    if (!suffix) continue;
    const rest = new Set(keys);
    rest.delete(suffixKey);
    if (!rest.size) continue;
    const main = lookupEntry([...strokes.slice(0, -1), formatKeys(rest)]);
    // Plover folds a suffix only onto a dictionary entry. A bare number stroke
    // is untranslated there (its digits are raw output), so #TAGT stays 25G9.
    if (!main || main.number) continue;
    if (bookFormatter) return bookFormatter.parse(`${main.raw ?? main.text} ${suffix.raw ?? suffix.text}`);
    if (main.undo || main.macro || suffix.undo || suffix.macro) continue;
    const tail = applyCase(suffix.text, main.caseNext);
    const text = suffix.left ? addSuffix(main.text, tail) : `${main.text}${main.text && tail && !main.right && !(main.glue && suffix.glue) ? " " : ""}${tail}`;
    return { text, left: main.left, right: suffix.right, glue: suffix.glue, caseNext: suffix.caseNext };
  }
  return null;
}

function lookupWithPrefix(strokes, withSuffix, index, start = boundary) {
  const lookup = withSuffix ? lookupWithSuffix : strokes.length === 1 ? steps => currentEntry(steps.join("/")) : lookupEntry;
  const maximum = bookFormatter ? bookLongest : longestKey;
  if (hasWordStarts && strokes.length < maximum) {
    const previous = index > start ? translations[index - 1] : null;
    const finished = !previous || (bookFormatter ? bookSequence().history?.[index - boundary - 1]?.word_finished !== false :
      previous.entry?.wordFinished || !previous.entry?.right);
    if (finished) {
      const entry = lookup(["", ...strokes]);
      if (entry) return entry;
    }
  }
  return strokes.length <= maximum ? lookup(strokes) : null;
}

function reachableCount(extra) {
  let count = 0;
  let total = extra;
  for (let i = translations.length - 1; i >= boundary; i -= 1) {
    total += translations[i].strokes.length;
    if (total > (bookFormatter ? bookLongest : longestKey)) break;
    count += 1;
  }
  return count;
}

function longestMatch(stroke, withSuffix) {
  const start = translations.length - reachableCount(1);
  for (let i = start; i <= translations.length; i += 1) {
    const strokes = [];
    for (let j = i; j < translations.length; j += 1) strokes.push(...translations[j].strokes);
    strokes.push(stroke);
    // Plover already looked up the single stroke before scanning history. Its
    // word-start eligibility must not change when a long prior outline falls
    // outside this shorter matching window.
    if (!withSuffix && strokes.length < 2) continue;
    const entry = lookupWithPrefix(strokes, withSuffix, i, start);
    if (entry) return { strokes, entry, replacedCount: translations.length - i };
  }
  return null;
}

function tailIsPrefix() {
  const start = translations.length - reachableCount(0);
  for (let i = start; i < translations.length; i += 1) {
    const strokes = [];
    for (let j = i; j < translations.length; j += 1) strokes.push(...translations[j].strokes);
    if ((bookFormatter ? bookPrefixes : prefixes).has(strokes.join("/"))) return true;
  }
  return false;
}

function pieceText(index) {
  const item = translations[index];
  if (!item.entry || item.entry.untranslated) return untranslatedText(item.strokes.join("/"));
  const prev = index > boundary ? translations[index - 1] : null;
  const mode = prev?.entry?.caseNext;
  return mode ? applyCase(item.entry.text, mode) : item.entry.text;
}

function attachesToPrevious(index) {
  if (index <= boundary) return false;
  const cur = translations[index].entry;
  const prev = translations[index - 1].entry;
  if (cur?.left || prev?.right) return true;
  return !!(cur?.glue && prev?.glue);
}

function collectSeqs(item, out) {
  for (const prev of item.replaced) {
    out.push(prev.seq);
    collectSeqs(prev, out);
  }
  return out;
}

/** The space-delimited word Plover would currently show for the newest translation. */
function currentToken() {
  if (bookFormatter) return formattedBookToken();
  const end = translations.length - 1;
  if (end < boundary) return null;
  let start = end;
  while (attachesToPrevious(start)) start -= 1;
  let text = "";
  const strokes = [];
  const absorbed = collectSeqs(translations[end], []);
  let matched = true;
  for (let i = start; i <= end; i += 1) {
    const item = translations[i];
    const piece = pieceText(i);
    strokes.push(...item.strokes);
    if (!item.entry || item.entry.untranslated) matched = false;
    if (i < end) absorbed.push(item.seq, ...collectSeqs(item, []));
    if (i > start && item.entry?.left && !item.entry.glue && /^[a-z]/.test(piece) && /[A-Za-z]$/.test(text)) {
      text = addSuffix(text, piece);
    } else {
      text += piece;
    }
  }
  return { text, outline: strokes.join("/"), matched, absorbed, merged: start < end };
}

function bookSequence() {
  const items = translations.slice(boundary).map(item => ({ steps: item.strokes,
    record: { entry: item.entry?.supported ? item.entry : bookFormatter.raw(untranslatedText(item.strokes.join("/"))), source: "live" } }));
  return bookFormatter.sequence(items, { ...bookBaseFormat, editable_start: [...bookSegmenter.segment(bookBaseFormat.text || "")].length }, {
    known: bookFormatter.orthographyRank || isKnownWord, includeHistory: true, tolerateUnavailable: true,
    lookup: steps => { const entry = lookupEntry(steps) || lookupWithSuffix(steps); return entry && { entry, steps }; },
  });
}
// Book targets normalize line breaks. A trailing Enter is a control event;
// normalize both sides of token offsets so its next word still gets its space.
const bookLineText = text => String(text || "").replace(/^[\r\n]+|[\r\n]+$/gu, "").replace(/[\r\n]+/gu, " ");
function formattedBookToken() {
  const current = translations.slice(boundary);
  if (!current.length) { bookPreviousText = ""; return { text: "", outline: "", matched: true, absorbed: [], merged: false, formatted: true }; }
  const result = bookSequence(), text = bookLineText(result.format?.text ?? bookPreviousText);
  let prefix = 0;
  while (prefix < text.length && prefix < bookPreviousText.length && text[prefix] === bookPreviousText[prefix]) prefix++;
  let first = current.length - 1;
  if (text !== bookPreviousText) {
    const index = result.history?.findIndex(format => bookLineText(format.text).length > prefix);
    if (index >= 0) first = index;
  }
  // Book rolls back to the text before the first absorbed translation, so the
  // new text must still begin with it. A suffix can rewrite its root's ending
  // (beauty + ful -> beautiful, then + fulness): start where it is unchanged.
  while (first > 0 && !text.startsWith(bookLineText(result.formats?.[first]?.text))) first--;
  const from = bookLineText(result.formats?.[first]?.text).length, absorbed = collectSeqs(current.at(-1), []);
  for (let i = first; i < current.length - 1; i++) absorbed.push(current[i].seq, ...collectSeqs(current[i], []));
  // An unchanged replacement still absorbs older input segments. Send their
  // surviving text back to Book; an ordinary silent command absorbs nothing.
  const word = text === bookPreviousText && !absorbed.length ? "" : text.slice(from);
  bookPreviousText = text;
  return { text: word, outline: current.slice(first).flatMap(item => item.strokes).join("/"),
    matched: current.slice(first).every(item => item.entry?.supported && !item.entry.untranslated), absorbed: [...new Set(absorbed)],
    merged: first < current.length - 1, formatted: true, format_has_prefix: from > 0 };
}

export function undoLastTranslation() {
  const index = translations.length - 1;
  // A closed finished word is out of reach: Undo has nothing left, as with no history.
  if (index < 0 || index < boundary && !reopen?.(translations[index].seq)) {
    return { undo: true, word: "", seq: 0, seqs: [], silent: false };
  }
  const last = translations.pop();
  translations.push(...last.replaced);
  while (index < boundary) ({ at: boundary, reopen } = boundaries.pop() ?? { at: 0, reopen: null });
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
  for (let i = boundary; i < translations.length; i += 1) strokes.push(...translations[i].strokes);
  return strokes;
}

function bookCaseCommands(sequence, items = translations.slice(boundary)) {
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
    const origin = { outline: item.strokes.join("/"), seq: item.seq };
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
  const previous = translations.length > boundary ? translations[translations.length - 1] : null;
  const lookupPrefix = [];
  let strokeCount = 0;
  for (let i = translations.length - 1; i >= boundary; i--) {
    strokeCount += translations[i].strokes.length;
    if (strokeCount >= (bookFormatter ? bookLongest : longestKey)) break;
    lookupPrefix.unshift(Object.freeze(translations[i].strokes.slice()));
  }
  const sequence = bookFormatter && bookSequence(), formatted = sequence?.format;
  return Object.freeze({ theory: snapshot.theory, dictionary_generation: snapshot.generation,
    profile: bookFormatter?.profile || "normal", seq: previous?.seq || 0,
    case_next: formatted ? formatted.case_next : previous?.entry?.caseNext || null,
    attach_next: formatted ? formatted.attach_next : !!previous?.entry?.right, glue: formatted ? formatted.glue : !!previous?.entry?.glue,
    ...(formatted ? { case_mode: formatted.case_mode, space_char: formatted.space_char, upper_carry: formatted.upper_carry,
      word_finished: formatted.word_finished, orthography: formatted.orthography,
      book_line_break: /[\r\n]$/u.test(formatted.text) } : {}),
    ...(formatted ? { case_commands: bookCaseCommands(sequence) } : {}),
    lookup_prefix: Object.freeze(lookupPrefix) });
}

export function translateStroke(outline) {
  const result = translateInputStroke(outline);
  // Capture at translation receipt, before a later stroke can advance the
  // formatter. Readers must not infer current case from an Undo's removed seq.
  return bookFormatter ? { ...result, format_state: getStenoFormattingContext() } : result;
}

function translateInputStroke(outline, macroChain = new Set()) {
  const stroke = normalizeOutline(outline);
  if (!stroke) return { undo: false, word: "", seq: 0, silent: false };
  const own = lookupWithPrefix([stroke], false, translations.length);
  if (own?.macro && macroChain.has(stroke)) return { seq: 0, word: "", silent: true };
  if (own?.macro === "repeat") {
    const previous = translations.at(-1);
    const repeated = previous && translations.length > boundary && previous.strokes.at(-1);
    if (!repeated || currentEntry(repeated)?.macro) return { seq: 0, word: "", silent: true };
    macroChain.add(stroke);
    return translateInputStroke(repeated, macroChain);
  }
  const retroRow = item => ({ steps: item.strokes, record: item.entry && { entry: item.entry }, replaced: item.replaced.map(retroRow) });
  const retro = own?.ops?.[0]?.type === "retro_space" && bookFormatter?.retro?.(own, translations.slice(boundary).map(retroRow), steps => {
    const entry = lookupEntry(steps) || lookupWithSuffix(steps); return entry && { entry };
  });
  if (retro) {
    if (!retro.supported || !retro.count) return { seq: 0, word: "", silent: true };
    const replaced = translations.splice(-retro.count);
    const seq = rememberTranslation([stroke], retro.entry, replaced), token = currentToken();
    return { undo: false, seq, word: token.text, outline: token.outline, matched: token.matched,
      replaced: true, absorbed: token.absorbed, silent: !token.text, formatted: true, format_has_prefix: !!token.format_has_prefix,
      ...commandNote(retro.entry), ...tapeInfo([stroke], retro.entry) };
  }
  if (own?.macro === "toggle-star") {
    const previous = translations.at(-1);
    if (!previous || translations.length <= boundary) {
      return { seq: 0, word: "", outline: stroke, matched: true, silent: true };
    }
    const keys = parseStrokeKeys(previous.strokes.at(-1));
    if (!keys) return { seq: 0, word: "", silent: true };
    if (keys.has("*")) keys.delete("*"); else keys.add("*");
    const toggled = formatKeys(keys);
    // A user mapping can make the toggled chord another toggle macro. Keep
    // that command neutral rather than recursively consuming prior input.
    if (currentEntry(toggled)?.macro) {
      const seq = rememberTranslation([stroke], own, []);
      return { seq, word: "", outline: stroke, matched: true, silent: true, command: { keys: [] } };
    }
    translations.pop(); translations.push(...previous.replaced);
    if (bookFormatter) bookPreviousText = "";
    macroChain.add(stroke);
    const result = translateInputStroke(toggled, macroChain);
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
      const seq = rememberTranslation([...item.strokes], item.entry, []), token = currentToken(), command = item.entry?.command;
      return { undo: false, word: token.text, outline: token.outline, matched: token.matched, replaced: !!token.merged,
        absorbed: token.absorbed, silent: token.matched && !token.text, ...(command ? { command } : {}), ...tapeInfo(item.strokes, item.entry),
        ...(token.formatted ? { formatted: true, format_has_prefix: token.format_has_prefix } : {}), seq,
        ...(bookFormatter ? { format_state: getStenoFormattingContext() } : {}) };
    });
    return { ...packets.at(-1), ...(packets.length > 1 ? { before: packets.slice(0, -1) } : {}) };
  }
  const match = longestMatch(stroke, false) || (own && { strokes: [stroke], entry: own, replacedCount: 0 }) || longestMatch(stroke, true);
  const replaced = match ? translations.splice(translations.length - match.replacedCount) : [];
  const seq = rememberTranslation(match ? match.strokes : [stroke], match?.entry || null, replaced);
  const token = currentToken();
  const pending = !match && tailIsPrefix();
  return {
    undo: false,
    word: token.text,
    outline: token.outline,
    matched: token.matched,
    pending,
    replaced: replaced.length > 0 || token.merged,
    absorbed: token.absorbed,
    silent: token.matched && !token.text,
    ...(match?.entry?.command ? { command: match.entry.command } : {}),
    ...commandNote(match?.entry),
    ...(match ? tapeInfo(match.strokes, match.entry) : {}),
    ...(bookFormatter && match?.entry?.ops?.some(op => op.type === "text" && /[\r\n]/u.test(op.text)) &&
      match.entry.ops.every(op => ["case", "attach"].includes(op.type) || op.type === "text" && /^\s*$/u.test(op.text)) ? { enter: true } : {}),
    ...(token.formatted ? { formatted: true, format_has_prefix: token.format_has_prefix } : {}),
    seq,
  };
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
      if (same) return forward.size > 0;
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
      providers === generatedProviders && generatedAvailable === dictionarySnapshot.generated_available) return forward.size > 0;
    reverse.clear(); reverseFold.clear(); forward.clear(); rawForward.clear();
    generatedProviders = providers; generatedNormalEntries.clear(); bookEntries.clear();
    if (!same) resetStrokeBuffer({ retire: false });
    // The extra providers sit above the static stack, Standard or Modify alike.
    const finite = [...providers].reverse().filter(provider => provider.entries);
    const stacks = [...stack.sources.map(source => source.entries), ...finite.map(provider => provider.entries)];
    const names = [...stack.sources.map(source => source.name), ...finite.map(provider => provider.name)];
    stacks.forEach((data, index) => {
      for (const [outline, translation] of Object.entries(data)) addEntry(outline, translation, index > 0);
    });
    rebuildIndexes(); loadedProfile = target; loadedTheory = theory;
    dictionarySnapshot = Object.freeze({ version: 2, profile: target, theory, modify, installed: Boolean(stack.installed),
      generation: ++dictionaryGeneration, complete: !loadError, load_error: loadError, folder: stack.folder,
      files: Object.freeze(stack.sources.map(({ name, revision, entries }) => Object.freeze({ name, revision, entries: Object.keys(entries).length }))),
      providers: Object.freeze([...providers]), generated_available: generatedAvailable,
      sources: Object.freeze(stacks.map((data, index) => Object.freeze({ name: names[index], priority: index, prefer: index > 0, entries: Object.freeze(data) }))) });
    document.dispatchEvent(new CustomEvent("steno-dict-ready", { detail: { theory, profile: target, generation: dictionaryGeneration } }));
    return forward.size > 0;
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
