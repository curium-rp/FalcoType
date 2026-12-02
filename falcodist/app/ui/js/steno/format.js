// Shared, side-effect-free formatting for Book input and isolated helper trials.
// Normal practice keeps its existing translator profile.
import { applyStenoSuffix, applyCase } from "./orthography.js";
import { applyStenoKeyCommands } from "./commands.js";
import { englishOrthographyRank } from "./english-wordlist.js";
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const helperCharacters = text => [...segmenter.segment(String(text ?? "").normalize("NFC"))].map(part => part.segment);
// Plover treats punctuation and adjoining word text as separate word fragments.
const wordPattern = /(?:\d+(?:[.,]\d+)+|['\p{L}\p{N}_]+[-\p{L}\p{N}_']*|[^\p{L}\p{N}_\s]+)\s*/gu;
const wordBoundary = text => /^\s|\s$/u.test(text) || [...text.matchAll(wordPattern)].length > 1;
const lastWord = text => {
    const match = [...text.matchAll(wordPattern)].at(-1);
    return match && !/\s$/u.test(match[0]) ? match : null;
};
const textCase = (text, mode) => {
    if (mode !== "upper") return applyCase(text, mode);
    const first = [...text.matchAll(wordPattern)][0];
    return first?.index === 0 ? first[0].toUpperCase() + text.slice(first[0].length) : text;
};
const freeze = value => { if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
// Plover meta syntax, not theory-specific chords. The live Book translator and
// Helper trials consume this same map; dictionary/custom ownership chooses the
// outline (Lapwing's KPA* and R*R are combinations of these operations).
export const STENO_FORMAT_COMMANDS = freeze({
    "": { type: "reset" }, "^": { type: "attach" }, "^^": { type: "attach" },
    " ": { type: "text", text: " ", left: true, right: true }, "~|": { type: "carry_case", empty: true },
    "-|": { type: "case", mode: "cap" }, ">": { type: "case", mode: "lower" }, "<": { type: "case", mode: "upper" },
    ":case:cap_first_word": { type: "case", mode: "cap" }, ":case:lower_first_char": { type: "case", mode: "lower" },
    ":case:upper_first_word": { type: "case", mode: "upper" },
    "*-|": { type: "retro_case", mode: "cap" }, "*>": { type: "retro_case", mode: "lower" }, "*<": { type: "retro_case", mode: "upper" },
    ":retro_case:cap_first_word": { type: "retro_case", mode: "cap" }, ":retro_case:lower_first_char": { type: "retro_case", mode: "lower" },
    ":retro_case:upper_first_word": { type: "retro_case", mode: "upper" },
    "*?": { type: "retro_space", insert: true }, "*!": { type: "retro_space", insert: false },
    "$": { type: "word_end" }, ":word_end": { type: "word_end" }, ":word_end:": { type: "word_end" },
    "MODE:CAPS": { type: "mode", mode: "caps" }, "MODE:LOWER": { type: "mode", mode: "lower" }, "MODE:RESET": { type: "mode", mode: "reset" },
});
// Lookup asks for the same parsed entries thousands of times per search.
const entryOperations = new WeakMap();
export const stenoOperationsFor = entry => {
    if (!entry || typeof entry !== "object") return operationsOf(entry);
    let operations = entryOperations.get(entry);
    if (!operations) { operations = Object.freeze(operationsOf(entry)); entryOperations.set(entry, operations); }
    return operations;
};
const operationsOf = entry => [...new Set([...(entry.meta_operations || []), ...(entry.ops || []).flatMap(op => op.type === "raw" ? ["text"] : op.type === "text" ?
    ["text", ...(op.left || op.right ? ["attachment"] : []), ...(op.glue ? ["glue"] : []), ...(op.suffix ? ["suffix"] : []),
        ...(op.sentence ? ["sentence-case"] : []), ...(/\n/u.test(op.text) ? ["newline"] : []),
        ...(op.text && (op.left || op.right) && /^\s|\s$/u.test(op.text) ? ["explicit-space"] : [])] :
        op.type === "command" && !op.keys.trim() ? [] : [op.type.replaceAll("_", "-")])])];

/** Parse only text/formatting semantics we can evaluate. Unknown keyboard,
 * plugin and mode commands stay visible as unsupported effective entries. */
export function parseStenoTranslation(raw) {
    if (typeof raw !== "string" || raw.length > 65536) return freeze({ supported: false, reason: "invalid_translation", ops: [] });
    const macroName = raw.startsWith("=") && raw.endsWith(":") ? raw.slice(0, -1) : raw;
    if (macroName === "=undo") return freeze({ supported: true, undo: true, ops: [], text: "" });
    // plover-last-translation: =repeat_last_translation[:N], N translations (default 1).
    const repeat = /^=repeat_last_translation(?::([^,]*).*)?$/u.exec(raw);
    if (repeat) return freeze({ supported: true, macro: "repeat-translation", count: Math.max(1, Number.parseInt(repeat[1], 10) || 1), ops: [], text: "" });
    const macro = { "{*}": "toggle-star", "=retro_toggle_asterisk": "toggle-star",
        "{*+}": "repeat", "=repeat_last_stroke": "repeat" }[macroName];
    if (macro) return freeze({ supported: true, macro, ops: [], text: "" });
    if (macroName === "=retro_delete_space") raw = "{*!}";
    if (macroName === "=retro_insert_space") raw = "{*?}";
    if (/^\{plover:deleted\}$/iu.test(raw)) return freeze({ supported: false, reason: "deleted_translation", ops: [] });
    if (raw === "") return freeze({ supported: false, reason: "empty_translation", ops: [] });
    const isMacro = /^=\w+(?::|$)/u.test(raw);
    if (/^\p{Decimal_Number}+$/u.test(raw)) return freeze({ supported: true, ops: [{ type: "text", text: raw, glue: true }], text: raw });
    // Most dictionary entries are literal words. Preserve the tokenizer's ASCII
    // space trimming while avoiding meta parsing for these ordinary entries.
    if (raw && !isMacro && !/[{}\\]/u.test(raw)) {
        const text = raw.replace(/^ +| +$/gu, "");
        return freeze({ supported: true, reason: null, ops: text ? [{ type: "text", text }] : [], text });
    }
    const ops = []; let text = "", unsupported = "";
    const tokens = raw.match(/(?:\\[{}]|[^{}])+|\{(?:\\[{}]|[^{}])*\}/g) || [];
    if (tokens.join("") !== raw || isMacro) unsupported = "unknown_command";
    const unescape = value => value.replace(/\\([{}])/gu, "$1");
    for (const rawToken of tokens) {
        const token = rawToken.replace(/^ +| +$/gu, "");
        if (!token) continue;
        if (!token.startsWith("{")) { const value = unescape(token); ops.push({ type: "text", text: value }); text += value; continue; }
        let meta = unescape(token.slice(1, -1));
        if (Object.hasOwn(STENO_FORMAT_COMMANDS, meta)) {
            const op = STENO_FORMAT_COMMANDS[meta]; ops.push(op); text += op.text || ""; continue;
        }
        const mode = /^(?:MODE:|:mode:)([^:]+)(?::(.*))?$/isu.exec(meta);
        if (mode) {
            const name = mode[1].toLowerCase(), value = mode[2];
            if (name === "set_space" && (value || "").length <= 32 && !/[\r\n\t]/u.test(value || ""))
                ops.push({ type: "mode", mode: "space", value: value || "" });
            else if (value === undefined && ["caps", "lower", "title", "reset", "reset_case"].includes(name))
                ops.push({ type: "mode", mode: name });
            else if (value === undefined && ["snake", "reset_space"].includes(name))
                ops.push({ type: "mode", mode: "space", value: name === "snake" ? "_" : " " });
            else if (value === undefined && name === "camel")
                ops.push({ type: "mode", mode: "title" }, { type: "mode", mode: "space", value: "" }, { type: "case", mode: "lower" });
            else unsupported = "unknown_command";
            continue;
        }
        if (/^#(?:Return|Enter)$/i.test(meta)) {
            // Plover meta_key_combo copies formatter state. Represent its scoped
            // newline without consuming next-case/attachment as normal text.
            ops.push({ type: "text", text: "\n", left: true, right: true, key_combo: true }); text += "\n"; continue;
        }
        if (meta.startsWith("#")) { ops.push({ type: "command", keys: meta.slice(1) }); continue; }
        const namedAttach = meta.startsWith(":attach:");
        if (namedAttach) {
            meta = meta.slice(8);
            // The named meta defaults to attaching both sides. Its contents
            // are literal, including punctuation, ~| and command-like text.
            if (!meta.startsWith("^") && !meta.endsWith("^")) meta = `^${meta}^`;
            if (meta === "^" || meta === "^^") { ops.push(STENO_FORMAT_COMMANDS["^"]); continue; }
        }
        if (!namedAttach && /^\^?~\|/u.test(meta)) {
            // Carry syntax puts its optional leading ^ before ~|. A caret
            // after ~| belongs to the literal content (e.g. {~|^s}). Unlike
            // meta_attach, Plover's carry handler never applies orthography.
            const left = meta.startsWith("^");
            let value = meta.slice(left ? 3 : 2);
            const right = value.endsWith("^");
            if (right) value = value.slice(0, -1);
            ops.push({ type: "carry_case" }, { type: "text", text: value, left, right });
            text += value; continue;
        }
        if (/^(?:\.|\?|!|,|;|:|\.\.\.)$/.test(meta)) {
            ops.push({ type: "text", text: meta, left: true, sentence: /^(?:\.|\?|!)$/.test(meta) }); text += meta; continue;
        }
        if (/^(?:#|:|PLOVER:|MODE:|\*)/i.test(meta)) { unsupported = "unknown_command"; continue; }
        const glue = meta.startsWith("&");
        if (glue) meta = meta.slice(1);
        const left = !glue && meta.startsWith("^"), right = !glue && meta.endsWith("^");
        if (!glue && !left && !right) { unsupported = "unknown_command"; continue; }
        let value = meta.slice(left ? 1 : 0, right ? -1 : undefined);
        ops.push({ type: "text", text: value, left, right, glue,
            suffix: left && /\p{L}/u.test(value) && (!right || wordBoundary(value)) }); text += value;
    }
    const keys = ops.filter(op => op.type === "command").map(op => op.keys);
    if (ops.some(op => op.type === "retro_space") && ops.length !== 1) unsupported = "embedded_retro_macro";
    return freeze({ supported: !unsupported, reason: unsupported || null, ops, text,
        ...(keys.length && !text ? { command: { keys } } : {}) });
}

// Plover's untranslated output bypasses next-case and persistent case rendering.
// Treating a raw outline as a dictionary literal (e.g. after {>}) changes its
// displayed keys and can make Helper certify the wrong text.
export function parseStenoRawStroke(outline) {
    return freeze({ supported: true, text: outline, ops: [{ type: "raw", text: outline }] });
}

const preparedFormats = new WeakSet();
// Trials repeatedly use one immutable initial context. Validate/segment it once;
// ordinary caller-owned objects still go through every validation below.
export function prepareStenoFormat(context = {}) {
    if (preparedFormats.has(context)) return context;
    const format = freeze(initialStenoFormat(context));
    preparedFormats.add(format);
    return format;
}
export function initialStenoFormat(context = {}) {
    if (preparedFormats.has(context)) return { ...context };
    // resolve() passes its normalized format state back through evaluate().
    const text = String(context.before ?? context.text ?? "").normalize("NFC");
    const editable = context.editable_start ?? helperCharacters(text).length;
    if (!Number.isSafeInteger(editable) || editable < 0 || editable > helperCharacters(text).length) throw new TypeError("Invalid helper edit boundary");
    if (context.case_next && !["cap", "lower", "upper"].includes(context.case_next)) throw new TypeError("Unsupported helper case mode");
    if (context.case_mode && !["caps", "lower", "title"].includes(context.case_mode)) throw new TypeError("Unsupported persistent case mode");
    const previousWord = lastWord(text);
    return { text, attach_next: !!context.attach_next, word_finished: context.word_finished ?? !context.attach_next, orthography: context.orthography !== false, glue: !!context.glue, case_next: context.case_next || null, upper_carry: !!context.upper_carry, editable_start: editable,
        word: context.word ?? previousWord?.[0] ?? "", word_start: context.word_start ?? previousWord?.index ?? text.length,
        case_mode: context.case_mode || null, space_char: context.space_char ?? " ",
        ...(context.lookup_prefix ? { lookup_prefix: context.lookup_prefix.map(row => [...row]) } : {}) };
}
function applyEntry(format, entry, known) {
    const state = { ...format }; let carry = false;
    if (!entry.supported) return { supported: false, reason: entry.reason };
    const canEdit = index => helperCharacters(state.text.slice(0, index)).length >= state.editable_start;
    for (const op of entry.ops) {
        if (op.type === "raw") {
            const gap = state.text && !/\s$/u.test(state.text) && !state.attach_next ? state.space_char : "";
            state.word_start = state.text.length + gap.length; state.word = op.text;
            state.text += gap + op.text;
            state.case_next = null; state.attach_next = false; state.glue = false; state.upper_carry = false;
            state.word_finished = true;
            state.orthography = true;
            continue;
        }
        if (op.type === "word_end") { state.word_finished = true; continue; }
        if (op.type === "reset") { state.attach_next = false; state.word_finished = true; state.orthography = true; state.glue = false; state.case_next = null; state.upper_carry = false; state.word = ""; state.word_start = state.text.length; continue; }
        if (op.type === "command") {
            const result = applyStenoKeyCommands(state.text, [op.keys], state.editable_start);
            if (!result.supported) return result;
            state.text = result.text; continue;
        }
        if (op.type === "mode") {
            if (op.mode === "reset") { state.case_mode = null; state.space_char = " "; }
            else if (op.mode === "reset_case") state.case_mode = null;
            else if (op.mode === "space") state.space_char = op.value;
            else state.case_mode = op.mode;
            continue;
        }
        if (op.type === "case") { state.case_next = op.mode; continue; }
        if (op.type === "carry_case") {
            if (op.empty) { state.case_next = state.case_next === "cap" ? "cap" : null; state.attach_next = false; state.word_finished = true; state.orthography = true; state.glue = false; state.upper_carry = false; }
            else carry = true;
            continue;
        }
        if (op.type === "attach") {
            state.upper_carry = state.case_next === "upper" || !state.case_next && state.upper_carry;
            state.attach_next = true; state.word_finished = false; state.orthography = false; state.case_next = null; state.glue = false; continue;
        }
        if (op.type === "retro_case") {
            const match = [...state.text.matchAll(wordPattern)].at(-1);
            if (!match || !canEdit(match.index)) return { supported: false, reason: "edit_boundary" };
            state.text = state.text.slice(0, match.index) + applyCase(match[0], op.mode); continue;
        }
        if (op.type === "retro_space") {
            return { supported: false, reason: "retro_segment_unavailable" };
        }
        if (op.key_combo) { state.text += op.text; continue; }
        const left = op.left || state.attach_next || op.glue && state.glue;
        const mode = state.case_next || (left && state.upper_carry ? "upper" : null);
        const render = value => {
            value = textCase(value, mode);
            if (state.case_mode === "caps") value = value.toUpperCase();
            else if (state.case_mode === "lower") value = value.toLowerCase();
            else if (state.case_mode === "title") {
                if (!left) value = value.split(" ").map(word => applyCase(word.toLowerCase(), "cap")).join(" ");
                if (mode === "lower") value = applyCase(value, "lower");
            }
            return value.replaceAll(" ", state.space_char);
        };
        let value = op.text;
        const previousWord = state.word, previousStart = state.word_start, glued = op.glue && state.glue;
        const needsSpace = state.text && !/\s$/u.test(state.text) && !left && !/^\s/u.test(value);
        const continuesWord = !carry && (op.left || op.right && state.attach_next) || glued;
        let lexical = (continuesWord ? previousWord : "") + value;
        let wordStart = state.text.length + (needsSpace ? state.space_char.length : 0);
        let renderedStart = state.text.length + (needsSpace && value ? state.space_char.length : 0);
        let lexicalFrom = continuesWord ? previousWord.length : 0;
        // Next-text case is consumed by a text action, including a space or
        // quote. Only an explicit ~| carries capitalization across that action.
        state.case_next = null;
        if (op.suffix && left && state.orthography && /\p{L}$/u.test(state.text) && previousWord && value) {
            if (!canEdit(previousStart)) return { supported: false, reason: "edit_boundary" };
            // Orthography precedes casing. Keep the already rendered prefix
            // and apply the current case action only to the changed suffix.
            const root = previousWord;
            const expanded = applyStenoSuffix(root, value, known);
            let common = 0;
            while (common < root.length && root[common] === expanded[common]) common++;
            value = expanded.slice(common);
            const renderedRoot = state.text.slice(previousStart);
            const commonLength = state.upper_carry || state.case_mode === "caps" ? root.slice(0, common).toUpperCase().length : common;
            renderedStart = previousStart + renderedRoot.slice(0, commonLength).length; lexicalFrom = common;
            state.text = state.text.slice(0, previousStart) + renderedRoot.slice(0, commonLength) + render(value);
            lexical = expanded; wordStart = previousStart;
        } else {
            const rendered = render(value);
            state.text += (needsSpace && value ? state.space_char : "") + rendered;
            if (continuesWord) wordStart = previousStart;
        }
        const lexicalWord = lastWord(lexical);
        state.word = lexicalWord?.[0] || "";
        // Spacing modes can remove or replace lexical word separators. Locate
        // the root through the rendered lexical prefix, not a second word scan
        // of `oneTwo`/`one_two`, which would absorb and overwrite earlier words.
        // A word that starts inside the previous word's text (letters attached
        // to untranslated -RPBGT start at R) starts that far into its rendering.
        state.word_start = !lexicalWord ? state.text.length : lexicalWord.index < lexicalFrom ? wordStart + lexicalWord.index :
            renderedStart + render(lexical.slice(lexicalFrom, lexicalWord.index)).length;
        state.upper_carry = mode === "upper" && !wordBoundary(textCase(value, mode));
        state.attach_next = !!op.right; state.glue = !!op.glue;
        state.word_finished = !op.right;
        state.orthography = true;
        if (op.sentence) state.case_next = "cap";
        else if (carry && mode === "cap") state.case_next = mode;
        carry = false;
    }
    return { supported: true, format: state };
}

// The translation layer calls this before inserting a retro macro. The returned
// replacement owns the actual replaced translations, so later matching and Undo
// see the same history as Plover rather than an edit inferred from visible text.
export function prepareStenoRetro(entry, translations, lookup = () => null) {
    const operation = entry?.ops?.length === 1 && entry.ops[0];
    if (operation?.type !== "retro_space") return null;
    const previous = translations.at(-1), noop = { supported: true, count: 0 };
    if (!previous || previous.record?.entry?.retrospective) return noop;
    let sequence, count;
    if (operation.insert) {
        if (!previous.replaced?.length) return noop;
        if (previous.protected) return { supported: false, reason: "context_rewrite" };
        const last = previous.steps.at(-1);
        sequence = [...previous.replaced.map(row => row.record?.entry || parseStenoTranslation(row.steps.join("/"))),
            lookup([last])?.entry || parseStenoTranslation(last)];
        count = 1;
    } else {
        if (translations.length < 2) return noop;
        const replaced = translations.slice(-2);
        if (replaced.some(row => row.protected)) return { supported: false, reason: "context_rewrite" };
        sequence = replaced.map(row => row.record?.entry).filter(Boolean);
        if (sequence.length < 2) return noop;
        sequence.splice(1, 0, parseStenoTranslation("{^~|^}"));
        count = 2;
    }
    if (sequence.some(row => !row.supported || row.command || row.macro))
        return { supported: false, reason: "retro_segment_unavailable" };
    return { supported: true, count, entry: { supported: true, retrospective: true,
        text: sequence.map(row => row.text).join(""), ops: sequence.flatMap(row => row.ops), meta_operations: ["retro-space"] } };
}

export function formatStenoSequence(translations, context = {}, { known = englishOrthographyRank, lookup = () => null, capabilities = null, includeHistory = false, tolerateUnavailable = false } = {}) {
    const allowed = capabilities && new Set(capabilities);
    if (translations.some(row => row.record?.entry?.ops?.some(op => op.type === "retro_space"))) {
        const normalized = [];
        for (const row of translations) {
            const retro = prepareStenoRetro(row.record?.entry, normalized, lookup);
            if (!retro) { normalized.push(row); continue; }
            if (allowed && !allowed.has("retro-space")) return { supported: false, reason: "capability" };
            if (!retro.supported) return retro;
            if (retro.count) normalized.push({ ...row, replaced: normalized.splice(-retro.count), record: { ...row.record, entry: retro.entry } });
        }
        translations = normalized;
    }
    let format = initialStenoFormat(context);
    const before = format.text, provenance = [], entries = [], formats = [], history = [], operations = new Set();
    for (let index = 0; index < translations.length; index++) {
        const translation = translations[index];
        if (!translation.record) return { supported: false, reason: "unknown_outline" };
        for (const operation of stenoOperationsFor(translation.record.entry)) {
            if (allowed && !allowed.has(operation)) return { supported: false, reason: "capability" };
            operations.add(operation);
        }
        formats.push(format);
        let result = applyEntry(format, translation.record.entry, known);
        if (!result.supported && tolerateUnavailable && ["edit_boundary", "retro_segment_unavailable"].includes(result.reason)) result = { supported: true, format };
        if (!result.supported) return result;
        format = result.format;
        history.push(format);
        provenance.push({ outline: translation.steps.join("/"), source: translation.record.source });
        entries.push(translation.record.entry);
    }
    // A proposal cannot rewrite context outside its declared target span.
    if (!format.text.startsWith(before)) {
        const old = helperCharacters(before), next = helperCharacters(format.text); let start = 0;
        while (start < old.length && old[start] === next[start]) start++;
        if (start < format.editable_start) return { supported: false, reason: "context_rewrite", format };
        return { supported: true, text: next.slice(format.editable_start).join(""), format, provenance, entries, operations: [...operations], ...(includeHistory ? { formats, history } : {}),
            edit: { start, delete_count: old.length - start, text: next.slice(start).join("") } };
    }
    return { supported: true, text: format.text.slice(before.length), format, provenance, entries, operations: [...operations], ...(includeHistory ? { formats, history } : {}) };
}

export const bookStenoFormatter = Object.freeze({
    profile: "book", parse: parseStenoTranslation, sequence: formatStenoSequence,
    raw: parseStenoRawStroke,
    orthographyRank: englishOrthographyRank, retro: prepareStenoRetro,
    capabilities: Object.freeze(["text", "attachment", "attach", "glue", "suffix", "case", "undo", "sentence-case", "explicit-space", "newline", "carry-case", "retro-case", "retro-space", "mode", "reset", "word-end"]),
});
