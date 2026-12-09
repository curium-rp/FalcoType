import { parseStenoTranslation as parseHelperTranslation, parseStenoRawStroke, prepareStenoFormat as initialFormat, formatStenoSequence, stenoOperationsFor, prepareStenoRetro } from "./format.js";
export { parseHelperTranslation };
import { normalizeOutline, parseStrokeKeys, formatKeys, getNumberBarEntries, numberStrokeText, strokeToBits, bitsToStroke } from "./keys.js";
import { helperOutlineKeyCount as keyCount, orderHelperPaths, phrasingBeaten, suggestedReverse } from "./ranking.js";
import { abort, searchRoutes, sentenceEnd, paragraphStart } from "./route-search.js";
import { isTaughtOutline, plainMark, lessonFoldsSuffixKeys } from "./lesson-outlines.js";
import { stenoCommandNote, stenoCommandName, stenoMarkName } from "./command-notes.js";
export { orderHelperPaths } from "./ranking.js";

import { helperCharacters, HelperTextCache } from "./text.js";
import { punctuationKey } from "./punctuation.js";
export { helperCharacters, HelperTextCache } from "./text.js";
export const HELPER_LIMITS = Object.freeze({ target: 128, words: 4, steps: 64, depth: 12, states: 1800,
    evaluations: 12000, candidates: 32, alternatives: 8, cache: 128, yieldEvery: 128 });
let taskChannel;
const taskQueue = [];
const yieldTask = () => new Promise(resolve => {
    // MessageChannel gives the browser an input/paint opportunity without the
    // nested-timer clamp. Node's equivalent avoids keeping MessagePorts alive.
    if (typeof globalThis.setImmediate === "function") globalThis.setImmediate(resolve);
    else if (typeof MessageChannel === "function") {
        if (!taskChannel) {
            taskChannel = new MessageChannel();
            taskChannel.port1.onmessage = () => taskQueue.shift()?.();
        }
        taskQueue.push(resolve); taskChannel.port2.postMessage(null);
    } else setTimeout(resolve, 0);
});
const freeze = value => { if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
const parts = outline => normalizeOutline(outline).split("/").filter(Boolean);
const canonicalText = (text, whitespace) => whitespace === "exact" ? String(text).normalize("NFC") :
    String(text).normalize("NFC").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\s+/gu, " ").trim();
const canonical = canonicalText;
// An entry that writes only plain text: no caret {^it}, no glue {&I}, no command.
const plainText = entry => !!entry.ops.length && entry.ops.every(op => op.type === "text" && !op.left && !op.right && !op.glue);
// A step may change earlier text for a moment; only the finished outline must not.
const passingReasons = new Set(["edit_boundary", "context_rewrite"]);
const SUFFIX_BITS = [["-Z", 1 << 22], ["-D", 1 << 21], ["-S", 1 << 20], ["-G", 1 << 18]];
const SUFFIX_MASK = (1 << 22) | (1 << 21) | (1 << 20) | (1 << 18);
function popcount32(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return (((x + (x >>> 4)) & 0x0F0F0F0F) * 0x01010101) >>> 24;
}
function isAsciiOnly(s) {
    for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) >= 128) return false;
    return true;
}
// Returns [stepCount, keyCount] for a normalized outline, or null if any stroke is invalid.
function outlineMetrics(outline) {
    if (!outline) return null;
    const slash = outline.indexOf("/");
    if (slash < 0) {
        const bits = strokeToBits(outline);
        return bits ? [1, popcount32(bits)] : null;
    }
    let start = outline.charCodeAt(0) === 47 ? 1 : 0;
    let steps = 0, keys = 0;
    while (start <= outline.length) {
        const next = outline.indexOf("/", start);
        const end = next < 0 ? outline.length : next;
        const bits = strokeToBits(outline.slice(start, end));
        if (!bits) return null;
        steps++;
        keys += popcount32(bits);
        if (next < 0) break;
        start = next + 1;
    }
    return steps ? [steps, keys] : null;
}
function outlineStepsCount(outline) {
    let start = outline.charCodeAt(0) === 47 ? 1 : 0;
    let count = 1;
    for (let i = start; i < outline.length; i++) if (outline.charCodeAt(i) === 47) count++;
    return count;
}
function outlineKeysSum(outline) {
    const slash = outline.indexOf("/");
    if (slash < 0) return popcount32(strokeToBits(outline));
    let start = outline.charCodeAt(0) === 47 ? 1 : 0, keys = 0;
    while (start <= outline.length) {
        const next = outline.indexOf("/", start);
        keys += popcount32(strokeToBits(outline.slice(start, next < 0 ? outline.length : next)));
        if (next < 0) break;
        start = next + 1;
    }
    return keys;
}
function matchesExactKey(entryText, key) {
    if (entryText === key) return true;
    const text = entryText.normalize("NFC");
    if (text === key) return true;
    const book = canonical(text, "book");
    if (book === key) return true;
    return punctuationKey(book, "strict") === key;
}

// Lazy view over shared `rawForward` + small override map (`extraRaw`) so
// HelperResolver shares steno-dict's dictionary table instead of holding 155k
// frozen record objects (~40 MB) in RAM.
class ForwardIndex {
    constructor(rawMap, extraRaw, invalidOutlines, sourcesDesc, aliasSources, extraOnlyCount) {
        this.rawMap = rawMap;
        this.extraRaw = extraRaw;
        this.invalidOutlines = invalidOutlines;
        this.sourcesDesc = sourcesDesc;
        this.aliasSources = aliasSources;
        this._size = rawMap.size - invalidOutlines.size + extraOnlyCount;
        this.cache = new Map();
    }
    get size() { return this._size; }
    has(outline) {
        if (this.invalidOutlines.size && this.invalidOutlines.has(outline)) return false;
        return this.extraRaw.has(outline) || this.rawMap.has(outline);
    }
    sourceOf(outline) {
        const alias = this.aliasSources?.get(outline);
        for (let i = 0; i < this.sourcesDesc.length; i++) {
            const src = this.sourcesDesc[i];
            if (alias && alias.order > src._order) return alias.name;
            if (Object.hasOwn(src.entries, outline)) return src.name;
        }
        return alias ? alias.name : "dictionary";
    }
    get(outline) {
        const hit = this.cache.get(outline);
        if (hit !== undefined) return hit;
        if (this.invalidOutlines.size && this.invalidOutlines.has(outline)) return undefined;
        let raw, source;
        const extra = this.extraRaw.get(outline);
        if (extra !== undefined) {
            if (extra.record) return extra.record;
            raw = extra.raw; source = extra.source;
        } else {
            raw = this.rawMap.get(outline);
            if (raw === undefined) return undefined;
            source = this.sourceOf(outline);
        }
        const wordStart = outline.charCodeAt(0) === 47;
        const steps = wordStart ? outline.slice(1).split("/") : (outline.indexOf("/") < 0 ? [outline] : outline.split("/"));
        const record = freeze({
            outline, steps, wordStart, raw, source,
            key_count: outlineKeysSum(outline),
            entry: parseHelperTranslation(raw),
        });
        if (this.cache.size >= 4096) this.cache.clear();
        this.cache.set(outline, record);
        return record;
    }
    *keys() {
        for (const outline of this.rawMap.keys()) {
            if (!this.invalidOutlines.size || !this.invalidOutlines.has(outline)) yield outline;
        }
        for (const outline of this.extraRaw.keys()) {
            if (!this.rawMap.has(outline)) yield outline;
        }
    }
    *values() {
        for (const outline of this.keys()) {
            const rec = this.get(outline);
            if (rec) yield rec;
        }
    }
    [Symbol.iterator]() { return this.entries(); }
    *entries() {
        for (const outline of this.keys()) {
            const rec = this.get(outline);
            if (rec) yield [outline, rec];
        }
    }
}

// Compact reverse table storing outline strings (bare string when 1 outline,
// array when >1) and resolving records on demand via ForwardIndex.
class LexemeView {
    constructor(outlinesMap, forward) {
        this.outlinesMap = outlinesMap;
        this.forward = forward;
        this.cache = new Map();
    }
    get size() { return this.outlinesMap.size; }
    has(key) { return this.outlinesMap.has(key); }
    get(key) {
        const hit = this.cache.get(key);
        if (hit !== undefined) return hit;
        const val = this.outlinesMap.get(key);
        if (val === undefined) return undefined;
        let rows;
        if (typeof val === "string") {
            const rec = this.forward.get(val);
            rows = rec ? [rec] : [];
        } else {
            rows = [];
            for (let i = 0; i < val.length; i++) {
                const rec = this.forward.get(val[i]);
                if (rec) rows.push(rec);
            }
        }
        if (this.cache.size >= 512) this.cache.clear();
        this.cache.set(key, rows);
        return rows;
    }
}

// Case-sensitive exact lexeme view derived from LexemeView without storing a
// duplicate ~12 MB Map of all 58k exact-case word arrays.
class ExactLexemeView {
    constructor(lexemes, exactSize) {
        this.lexemes = lexemes;
        this._size = exactSize;
        this.cache = new Map();
    }
    get size() { return this._size; }
    has(key) { return Boolean(this.get(key)); }
    get(key) {
        if (!this._size) return undefined;
        const hit = this.cache.get(key);
        if (hit !== undefined) return hit || undefined;
        const rows = this.lexemes.get(key.toLowerCase());
        if (!rows) return undefined;
        const matched = [];
        for (let i = 0; i < rows.length; i++) {
            if (matchesExactKey(rows[i].entry.text, key)) matched.push(rows[i]);
        }
        const out = matched.length ? matched : null;
        if (this.cache.size >= 512) this.cache.clear();
        this.cache.set(key, out);
        return out || undefined;
    }
}

// The index build() derives from a dictionary snapshot. It never changes once
// built, so every resolver of one snapshot shares it (Book and English-steno
// Practice); each resolver keeps its own caches and jobs.
const emptyIndex = () => ({ forward: new Map(), lexemes: new Map(), exactLexemes: new Map(), punctuationLexemes: new Map(),
    prefixes: new Set(), writable: new Set(), commands: [], longest: 1, hasWordStarts: false, undoOutline: "*" });
const INDEX_FIELDS = Object.keys(emptyIndex());
const sharedIndexes = new WeakMap();
// One build per snapshot. A waiter stops waiting on its own signal; the build
// stops only when nobody waits for it. The index lives while a resolver uses
// it, and the last one disposed releases it.
async function acquireIndex(snapshot, options) {
    abort(options.signal);
    let slot = sharedIndexes.get(snapshot);
    if (!slot) {
        const controller = new AbortController(), builder = new HelperResolver(snapshot, options);
        slot = { snapshot, users: 0, waiters: 0, controller, index: null };
        const built = slot;
        slot.promise = builder.build(controller.signal).then(() => built.index = Object.fromEntries(INDEX_FIELDS.map(key => [key, builder[key]])));
        slot.promise.catch(() => { if (sharedIndexes.get(snapshot) === built) sharedIndexes.delete(snapshot); });
        sharedIndexes.set(snapshot, slot);
    }
    if (!slot.index) {
        slot.waiters++;
        try {
            await new Promise((resolve, reject) => {
                const stop = () => reject(new DOMException("Helper dictionary index retired", "AbortError"));
                options.signal?.addEventListener("abort", stop, { once: true });
                slot.promise.then(resolve, reject).finally(() => options.signal?.removeEventListener("abort", stop));
            });
        } finally {
            if (--slot.waiters === 0 && !slot.index && !slot.users) {
                slot.controller.abort();
                if (sharedIndexes.get(snapshot) === slot) sharedIndexes.delete(snapshot);
            }
        }
    }
    slot.users++;
    return slot;
}
function releaseIndex(slot) {
    if (--slot.users === 0 && sharedIndexes.get(slot.snapshot) === slot) sharedIndexes.delete(slot.snapshot);
}

export class HelperResolver {
    static async create(snapshot, options = {}) {
        const resolver = new HelperResolver(snapshot, options);
        try {
            resolver.indexSlot = await acquireIndex(snapshot, options);
            Object.assign(resolver, resolver.indexSlot.index); resolver.sources = null; resolver.sharedSnapshot = null; resolver.ready = true;
            return resolver;
        } catch (error) { resolver.dispose(); throw error; }
    }
    constructor(snapshot, { limits = {}, yieldControl = yieldTask, now = () => performance.now() } = {}) {
        if (!snapshot || !["lapwing", "plover"].includes(snapshot.theory) || !Number.isSafeInteger(snapshot.generation) || snapshot.generation < 0 || snapshot.complete === false) throw new TypeError("Helper dictionary unavailable");
        this.theory = snapshot.theory; this.generation = snapshot.generation; this.sources = snapshot.sources;
        this.sharedSnapshot = snapshot.shared || null;
        this.providers = snapshot.theory === "lapwing" ? snapshot.providers || [] : [];
        this.symbolSystems = new Map(this.providers.filter(provider => provider.symbol_system).map(provider => [provider.name, provider.symbol_system]));
        this.phrasingSources = new Set(this.providers.filter(provider => provider.phrasing).map(provider => provider.name));
        this.targetText = new HelperTextCache();
        this.dynamic = new Map();
        this.limits = { ...HELPER_LIMITS, ...(snapshot.theory === "lapwing" ? { words: 7 } : {}), ...limits }; this.yieldControl = yieldControl; this.now = now;
        Object.assign(this, emptyIndex()); this.indexSlot = null; this.reverseCache = new Map();
        this.commandEffects = new WeakMap(); this.cache = new Map(); this.templates = new Map(); this.expandedTemplates = new WeakSet(); this.activeJobs = 0; this.ready = false;
    }
    async build(signal) {
        let count = 0, deadline = performance.now() + 8;
        const checkpoint = () => ++count % 128 === 0 && performance.now() >= deadline;
        const cooperate = async () => { abort(signal); await this.yieldControl(); abort(signal); deadline = performance.now() + 8; };

        const sources = [...this.sources].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
        const sourcesDesc = sources.map((src, order) => ({ name: src.name, entries: src.entries, _order: order })).reverse();
        const shared = this.sharedSnapshot;
        const canShareRaw = !!(shared?.rawForward && sources.every((s, idx) => (s.prefer ?? idx > 0) === (idx > 0)));
        const rawMap = canShareRaw ? shared.rawForward : new Map();
        const extraRaw = new Map();
        const invalidOutlines = new Set();
        let aliasSources = null;

        if (canShareRaw) {
            // Track any source keys whose normalized outline differs from raw key
            // (e.g. "1-9" -> "#S-T") so lazy sourceOf() stays 100% accurate.
            for (let order = 0; order < sources.length; order++) {
                const source = sources[order];
                for (const rawOutline in source.entries) {
                    if (!Object.hasOwn(source.entries, rawOutline)) continue;
                    const outline = normalizeOutline(rawOutline);
                    if (outline && outline !== rawOutline) {
                        if (!aliasSources) aliasSources = new Map();
                        aliasSources.set(outline, { name: source.name, order });
                    }
                    if (checkpoint()) await cooperate();
                }
            }
            for (const outline of rawMap.keys()) {
                if (!outlineMetrics(outline)) invalidOutlines.add(outline);
                if (checkpoint()) await cooperate();
            }
        } else {
            for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
                const source = sources[sourceIndex];
                const prefer = source.prefer ?? sourceIndex > 0;
                for (const rawOutline in source.entries) {
                    if (!Object.hasOwn(source.entries, rawOutline)) continue;
                    abort(signal);
                    const outline = normalizeOutline(rawOutline);
                    if (outline && outlineMetrics(outline) && (!rawMap.has(outline) || prefer)) {
                        rawMap.set(outline, source.entries[rawOutline]);
                        if (outline !== rawOutline) {
                            if (!aliasSources) aliasSources = new Map();
                            aliasSources.set(outline, { name: source.name, order: sourceIndex });
                        }
                    }
                    if (checkpoint()) await cooperate();
                }
            }
        }

        // The native English-stenotype number bar has a deterministic fallback.
        // A real dictionary entry, including an unsupported override, wins.
        let extraOnlyCount = 0;
        if (this.theory === "plover") {
            const numEntries = getNumberBarEntries();
            for (const outline in numEntries) {
                if (!Object.hasOwn(numEntries, outline)) continue;
                if (!rawMap.has(outline) || invalidOutlines.has(outline)) {
                    extraRaw.set(outline, { raw: numEntries[outline], source: "number-bar" });
                    extraOnlyCount++;
                }
            }
        }

        // Generated ownership is resolved before indexing reverse text. A command
        // or empty generated mapping still shadows a lower-priority JSON word.
        if (this.providers.length) {
            const maxProvLen = Math.max(0, ...this.providers.map(p => p.longestKey || 1));
            for (const outline of rawMap.keys()) {
                if (invalidOutlines.size && invalidOutlines.has(outline)) continue;
                const wordStart = outline.charCodeAt(0) === 47;
                const sCount = outlineStepsCount(outline);
                if (sCount <= maxProvLen) {
                    const steps = wordStart ? outline.slice(1).split("/") : (sCount === 1 ? [outline] : outline.split("/"));
                    const generated = this.generated(steps);
                    if (generated) {
                        extraRaw.set(outline, { raw: generated.raw, source: generated.source, record: generated });
                    }
                }
                if (checkpoint()) await cooperate();
            }
        }

        const forwardIndex = new ForwardIndex(rawMap, extraRaw, invalidOutlines, sourcesDesc, aliasSources, extraOnlyCount);
        const lexemeOutlines = new Map();
        const punctOutlines = new Map();
        const sharePrefixes = canShareRaw && !invalidOutlines.size && shared.prefixes;
        const prefixes = sharePrefixes ? shared.prefixes : new Set();
        const commands = [];
        let exactCount = 0;
        let firstUndo = null;
        let longest = 1;
        let hasWordStarts = false;

        const addOutlineToMap = (map, key, outline) => {
            const cur = map.get(key);
            if (cur === undefined) map.set(key, outline);
            else if (typeof cur === "string") map.set(key, [cur, outline]);
            else cur.push(outline);
        };

        const indexOutline = (outline, raw) => {
            const wordStart = outline.charCodeAt(0) === 47;
            const sCount = outlineStepsCount(outline);
            if (wordStart) hasWordStarts = true;
            const totalLen = sCount + (wordStart ? 1 : 0);
            if (totalLen > longest) longest = totalLen;
            if (!sharePrefixes && sCount > 1) {
                const steps = wordStart ? outline.slice(1).split("/") : outline.split("/");
                let acc = steps[0];
                prefixes.add(acc);
                for (let i = 1; i < steps.length - 1; i++) {
                    acc = `${acc}/${steps[i]}`;
                    prefixes.add(acc);
                }
            }
            // Fast path for plain literal words (avoids parsing + freezing ~140k entries during build).
            let supported = false, undo = false, isCommand = false, isMacro = false, rawText = null, isNullReset = false;
            if (typeof raw === "string" && raw.length > 0 && raw.length <= 65536) {
                const c0 = raw.charCodeAt(0);
                let hasSpecial = c0 === 61 || c0 === 123;
                let allDigits = !hasSpecial;
                if (!hasSpecial) {
                    for (let i = 0; i < raw.length; i++) {
                        const c = raw.charCodeAt(i);
                        if (c === 123 || c === 125 || c === 92) { hasSpecial = true; break; }
                        if (c < 48 || c > 57) allDigits = false;
                    }
                }
                if (!hasSpecial && !allDigits) {
                    let s = 0, e = raw.length;
                    while (s < e && raw.charCodeAt(s) === 32) s++;
                    while (e > s && raw.charCodeAt(e - 1) === 32) e--;
                    if (e > s) {
                        rawText = s === 0 && e === raw.length ? raw : raw.slice(s, e);
                        supported = true;
                    }
                }
            }
            if (!supported) {
                const entry = parseHelperTranslation(raw);
                supported = entry.supported;
                undo = !!entry.undo;
                isCommand = !!entry.command;
                isMacro = !!entry.macro;
                rawText = entry.text;
                if (supported && !rawText && !undo && !isCommand && !isMacro) {
                    isNullReset = entry.ops.every(op => op.type === "reset");
                }
            }
            if (undo && sCount === 1 && !firstUndo) firstUndo = outline;
            if (!supported || undo || isCommand || isMacro) return;
            const text = rawText ? (isAsciiOnly(rawText) ? rawText : rawText.normalize("NFC")) : "";
            if (text) {
                if (/[\p{P}`]/u.test(text)) {
                    const key = punctuationKey(canonical(text, "book"), "auto").toLowerCase();
                    addOutlineToMap(punctOutlines, key, outline);
                }
                if (/^\s+$/u.test(text) && text.includes("\n")) commands.push(forwardIndex.get(outline));
                const book = canonical(text, "book"), folded = punctuationKey(book, "strict");
                const k1 = text.toLowerCase(), k2 = book.toLowerCase(), k3 = folded.toLowerCase();
                if (k1) {
                    addOutlineToMap(lexemeOutlines, k1, outline);
                    for (const ch of k1) this.writable.add(ch);
                }
                if (k2 && k2 !== k1) {
                    addOutlineToMap(lexemeOutlines, k2, outline);
                    for (const ch of k2) this.writable.add(ch);
                }
                if (k3 && k3 !== k1 && k3 !== k2) {
                    addOutlineToMap(lexemeOutlines, k3, outline);
                    for (const ch of k3) this.writable.add(ch);
                }
                if (text) exactCount++;
            } else if (!isNullReset) {
                commands.push(forwardIndex.get(outline));
            }
        };

        for (const [outline, raw] of rawMap) {
            abort(signal);
            if (invalidOutlines.size && invalidOutlines.has(outline)) continue;
            const extra = extraRaw.get(outline);
            indexOutline(outline, extra !== undefined ? extra.raw : raw);
            if (checkpoint()) await cooperate();
        }
        for (const [outline, extra] of extraRaw) {
            if (rawMap.has(outline) && !invalidOutlines.has(outline)) continue;
            abort(signal);
            indexOutline(outline, extra.raw);
            if (checkpoint()) await cooperate();
        }

        const sortOutlines = (a, b) => outlineStepsCount(a) - outlineStepsCount(b) || outlineKeysSum(a) - outlineKeysSum(b);
        const sortRecords = (a, b) => a.steps.length - b.steps.length || (a.key_count ?? keyCount(a.outline)) - (b.key_count ?? keyCount(b.outline));
        // Sort small alias lists natively, and merge larger lists in bounded
        // chunks. A dictionary with thousands of aliases must also yield.
        const sortRows = async (rows, cmp) => {
            const width = 256;
            for (let at = 0; at < rows.length; at += width) {
                const chunk = rows.slice(at, at + width).sort(cmp);
                for (let i = 0; i < chunk.length; i++) rows[at + i] = chunk[i];
                if (checkpoint()) await cooperate();
            }
            for (let span = width; span < rows.length; span *= 2) {
                const merged = new Array(rows.length);
                for (let at = 0; at < rows.length; at += span * 2) {
                    let left = at, right = Math.min(at + span, rows.length);
                    const middle = right, end = Math.min(at + span * 2, rows.length);
                    for (let to = at; to < end; to++) {
                        merged[to] = left < middle && (right >= end || cmp(rows[left], rows[right]) <= 0) ? rows[left++] : rows[right++];
                        if (checkpoint()) await cooperate();
                    }
                }
                for (let at = 0; at < rows.length; at++) {
                    rows[at] = merged[at];
                    if (checkpoint()) await cooperate();
                }
            }
        };
        for (const map of [lexemeOutlines, punctOutlines]) for (const val of map.values()) {
            if (typeof val === "string") continue;
            if (val.length <= 256) { val.sort(sortOutlines); if (checkpoint()) await cooperate(); }
            else await sortRows(val, sortOutlines);
        }
        await sortRows(commands, sortRecords); abort(signal);

        const lexemesView = new LexemeView(lexemeOutlines, forwardIndex);
        this.forward = forwardIndex;
        this.lexemes = lexemesView;
        this.exactLexemes = new ExactLexemeView(lexemesView, exactCount);
        this.punctuationLexemes = new LexemeView(punctOutlines, forwardIndex);
        this.prefixes = prefixes;
        this.commands = commands;
        this.longest = longest;
        this.hasWordStarts = hasWordStarts;
        this.undoOutline = firstUndo || "*";
        this.sources = null;
        this.sharedSnapshot = null;
        this.ready = true;
    }
    generated(steps, parsed = null) {
        const outline = steps.length === 1 ? steps[0] : steps.join("/");
        if (this.dynamic.has(outline)) return this.dynamic.get(outline);
        const len = steps.length;
        const bits = len === 1 ? strokeToBits(steps[0]) : 0;
        for (let i = 0; i < this.providers.length; i++) {
            const provider = this.providers[i];
            if (len > provider.longestKey) continue;
            const raw = len === 1 && provider.lookupOne ? provider.lookupOne(steps[0], bits)
                : len === 2 && provider.lookupTwo ? provider.lookupTwo(steps[0], steps[1])
                : provider.lookup(steps);
            if (raw === undefined) continue;
            const record = freeze({ outline, steps, raw, source: provider.name, key_count: outlineKeysSum(outline),
                entry: parsed?.get(raw) || parseHelperTranslation(raw) });
            if (this.dynamic.size >= 2048) this.dynamic.delete(this.dynamic.keys().next().value);
            this.dynamic.set(outline, record); return record;
        }
        return null;
    }
    reverseRecords(text, policy = "strict") {
        if (this.disposed) return [];
        const cacheKey = `${policy}:${text}`;
        if (this.reverseCache.has(cacheKey)) return this.reverseCache.get(cacheKey);
        // I’ve asks for I've: an in-word apostrophe is one mark (punctuation.js).
        text = punctuationKey(text, "strict");
        const exact = this.exactLexemes.get(text) || [];
        const records = new Map([...exact, ...(this.lexemes.get(text.toLowerCase()) || [])].map(row => [row.outline, row]));
        if (policy === "auto") for (const row of this.punctuationLexemes.get(punctuationKey(text, "auto").toLowerCase()) || []) records.set(row.outline, row);
        const forms = new Set([text, text.slice(0, 1).toLowerCase() + text.slice(1), text.toLowerCase()]);
        // The dictionary's plain-text outlines for this text: a phrasing outline
        // none of them is as short as is offered (ranking.js phrasingBeaten).
        const dictionary = [...records.values()].filter(row => plainText(row.entry)).map(row => row.outline);
        for (const provider of this.providers) if (provider.reverseLookup) for (const form of forms)
            for (const steps of suggestedReverse(provider, form)) {
                const row = this.lookup(parts(steps.join("/")), false);
                if (!row || provider.phrasing && phrasingBeaten(row.outline, dictionary)) continue;
                records.set(row.outline, row);
            }
        const rows = Object.freeze([...records.values()]);
        if (this.reverseCache.size >= this.limits.cache) this.reverseCache.delete(this.reverseCache.keys().next().value);
        this.reverseCache.set(cacheKey, rows);
        return rows;
    }
    // The entries that can be a plain word's own outline. A target of letters and
    // spaces only ("It", "it was") asks for no suffix, prefix, glue or mark, so an
    // entry is one only when it writes plain text (no caret {^it}, no glue {&I},
    // no command inside) and its case is the target's or one case command away
    // ("it" capitalized; "IT" can't become "It"). Other targets keep every entry.
    // text arrives folded (punctuation.js: José asks for Jose), so the entry's
    // text is folded the same way: José and Jose both stay its outlines, and the
    // exact one leads (punctuation_rank).
    wordRecords(text, policy = "strict") {
        const rows = this.reverseRecords(text, policy);
        if (!/^\p{L}+(?: \p{L}+)*$/u.test(text)) return rows;
        const forms = value => new Set([value, value.charAt(0).toUpperCase() + value.slice(1),
            value.charAt(0).toLowerCase() + value.slice(1), value.replace(/^\S+/u, word => word.toUpperCase())]);
        return rows.filter(row => plainText(row.entry) && forms(punctuationKey(canonical(row.entry.text, "book"), policy)).has(text));
    }
    // Which symbol system a stroke that writes only a mark belongs to: its starter
    // provider's, or "lesson" with no starter. Words and commands say nothing, and
    // an override takes a stroke out of its starter system along with its meaning.
    symbolSystemOf(stroke) {
        const row = this.lookup([stroke], false), text = row?.entry.text || "";
        if (!/[\p{P}\p{S}]/u.test(text) || /[\p{L}\p{N}]/u.test(text)) return null;
        return this.symbolSystems.get(row.source) || "lesson";
    }
    // The chord that undoes a stroke: * unless the dictionary gave * another meaning.
    undoStroke() {
        const own = this.lookup(["*"], false);
        if (!own || own.entry.undo) return "*";
        return this.undoOutline || "*";
    }
    // A longer exact entry can replace temporary text unrelated to its final
    // word. Preserve the physical prefix, including any earlier case commands.
    *directContinuations(text, prefix, policy = "strict") {
        for (const record of this.reverseRecords(text, policy)) for (let from = 0; from < prefix.length; from++) {
            const length = prefix.length - from;
            if (length < record.steps.length && prefix.slice(from).every((stroke, i) => stroke === record.steps[i]))
                yield [...prefix.slice(0, from), ...record.steps];
        }
    }
    // A route's own dictionary entries, longest match first as the translator
    // reads them (RE | HRO*ER | SP-LS | A/SES), and what they add up to: how many
    // write whole-word letters (spelled {&a} letters don't count), whether one
    // only joins ({^^}, {*!}), whether a case-only entry (KPA, HRO*ER, KA*PD) stands
    // between the first and the last word, and whether one lowers. joined: where
    // each word a join command joins on ends (the word after {^^}, or the {*!}
    // after it), so its letters can be checked against the target.
    // Read from the strokes, not the result: {*!} merges translations.
    joinShape(steps) {
        // Mirror evaluate(): stroke-by-stroke longest match (exact first, then implicit
        // folded suffix) so a multi-stroke folded word (SEU/KHAOU/WAEUGSZ) replaces a
        // shorter exact prefix (SEU) instead of splitting early.
        const translations = [];
        for (const [index, stroke] of steps.entries()) {
            let match = null, at = translations.length;
            for (const withSuffix of [false, true]) {
                for (let i = 0; i <= translations.length; i++) {
                    const chunk = [...translations.slice(i).flatMap(row => row.steps), stroke];
                    const found = this.lookup(chunk, withSuffix);
                    if (found && !(found.entry.undo && chunk.length > 1)) { match = found; at = i; break; }
                }
                if (match) break;
            }
            const start = at < translations.length ? translations[at].start : index;
            translations.splice(at);
            translations.push({ steps: match?.steps || [stroke], match, start, end: index + 1 });
        }
        const rows = [];
        for (const { match, start, end } of translations) {
            const entry = match?.entry;
            if (!entry) continue;
            const silent = !/\S/u.test(entry.text || "") && entry.ops.length > 0;
            const caseOps = silent ? entry.ops.filter(op => op.type === "case" || op.type === "retro_case") : [];
            const folded = match.source === "implicit-suffix";
            const baseText = folded ? entry.ops.filter(op => op.type === "text" && !op.suffix).map(op => op.text).join("") : "";
            rows.push({ word: entry.ops.some(op => op.type === "text" && /\p{L}/u.test(op.text) && !op.glue),
                join: silent && entry.ops.every(op => op.type === "attach" || op.type === "retro_space"),
                retro: silent && entry.ops.some(op => op.type === "retro_space"),
                case: caseOps.length > 0, lower: caseOps.some(op => op.mode === "lower"), folded, baseText, start, end });
        }
        const first = rows.findIndex(row => row.word), last = rows.findLastIndex(row => row.word);
        const joined = rows.flatMap((row, i) => !row.word ? [] : rows[i - 1]?.join && !rows[i - 1].retro ? [row] :
            rows[i + 1]?.retro ? [{ ...row, end: rows[i + 1].end }] : []);
        return { words: rows.filter(row => row.word).length, joins: rows.some(row => row.join),
            innerCase: rows.some((row, i) => row.case && i > first && i < last), lowerCase: rows.some(row => row.lower), joined };
    }
    lookup(steps, withSuffix = true) {
        const exact = (steps[0] && this.generated(steps)) || this.forward.get(steps.length === 1 ? steps[0] : steps.join("/"));
        if (exact && exact.entry.reason !== "deleted_translation") return exact;
        if (!withSuffix) return null;
        const lastBits = strokeToBits(steps[steps.length - 1]);
        if (!(lastBits & SUFFIX_MASK)) return null;
        for (let s = 0; s < SUFFIX_BITS.length; s++) {
            const key = SUFFIX_BITS[s][0], bit = SUFFIX_BITS[s][1];
            if (!(lastBits & bit)) continue;
            const restBits = lastBits & ~bit;
            if (!restBits) continue;
            const suffix = this.lookup([key], false);
            if (!suffix) continue;
            const stripped = bitsToStroke(restBits);
            const baseSteps = steps.length === 1 ? [stripped] : [...steps.slice(0, -1), stripped];
            const base = this.lookup(baseSteps, false);
            // As in the live translator (and Plover), a bare number stroke is
            // untranslated, not a root: #TAGT is 25G9, never 259 + {^ing}.
            if (base && base.source !== "number-bar" && [base.entry, suffix.entry].every(entry => entry.supported || entry.reason === "empty_translation"))
                return { outline: steps.join("/"), steps: steps.filter(Boolean), source: "implicit-suffix",
                    entry: parseHelperTranslation(`${base.raw ?? base.entry.text} ${suffix.raw ?? suffix.entry.text}`) };
        }
        return null;
    }
    // The live translator's untranslated text: Plover theory writes number
    // strokes in digits (#STKR-LGS -> 12KR-8GS); Lapwing has no number key.
    rawText(steps) { return this.theory === "plover" ? steps.map(numberStrokeText).join("/") : steps.join("/"); }
    lookupWithPrefix(steps, withSuffix, finished) {
        return (this.hasWordStarts && finished && steps.length < this.longest && this.lookup(["", ...steps], withSuffix)) || this.lookup(steps, withSuffix);
    }
    evaluate(outline, context = {}, capabilities = null, { allowUntranslated = false } = {}) {
        if (!this.ready || this.disposed) return { supported: false, reason: "unavailable" };
        const strokes = parts(outline);
        if (!strokes.length || strokes.length > this.limits.steps) return { supported: false, reason: "step_limit" };
        if (capabilities !== null && !Array.isArray(capabilities)) throw new TypeError("Helper capabilities must be explicit operation names");
        const allowed = capabilities && new Set(capabilities);
        const prefix = context.lookup_prefix || [];
        if (prefix.reduce((count, steps) => count + steps.length, 0) + strokes.length > this.limits.steps)
            return { supported: false, reason: "context_limit" };
        const translations = prefix.map(steps => ({ steps, protected: true, replaced: [] }));
        const intermediate = (rows = translations, format = context) => formatStenoSequence(rows.filter(row => !row.protected).map(row => row.record ? row :
            // The live translator displays untranslated strokes literally until
            // a longer match replaces them. They still affect formatting now.
            { ...row, record: { entry: parseStenoRawStroke(this.rawText(row.steps)) } }),
            format, { capabilities, lookup: steps => this.lookup(steps) });
        const unbounded = { ...context, editable_start: 0 };
        // What the live translator shows after this stroke. It may reach back
        // into earlier text, as {^cy} after "The" does, so a step is only a
        // failure for a reason other than touching that text.
        let passing = false;
        const step = () => {
            const trial = intermediate();
            if (trial.supported) return null;
            if (!passingReasons.has(trial.reason)) return trial;
            passing = true; return null;
        };
        for (const [index, stroke] of strokes.entries()) {
            const finishedBefore = at => !this.hasWordStarts || (at <= prefix.length ? context.word_finished ?? !context.attach_next :
                intermediate(translations.slice(0, at), unbounded).format?.word_finished !== false);
            const own = this.lookupWithPrefix([stroke], false, finishedBefore(translations.length));
            if (own?.entry.macro) return { supported: false, reason: "keyboard_command" };
            if (own?.entry.undo || !own && stroke === "*") {
                if (allowed && !allowed.has("undo")) return { supported: false, reason: "capability" };
                const last = translations.pop();
                if (last?.protected) return { supported: false, reason: "context_rewrite" };
                if (last) translations.push(...last.replaced);
                continue;
            }
            const retro = prepareStenoRetro(own?.entry, translations, steps => this.lookup(steps));
            if (retro) {
                if (allowed && !allowed.has("retro-space")) return { supported: false, reason: "capability" };
                if (!retro.supported) return retro;
                if (retro.count) translations.push({ steps: [stroke], record: { ...own, entry: retro.entry }, replaced: translations.splice(-retro.count) });
                if (retro.count && index < strokes.length - 1) {
                    const failed = step(); if (failed) return failed;
                }
                continue;
            }
            let match = null, at = translations.length;
            // Like the live translator, try every exact match before allowing
            // a longer implicit suffix to absorb a shorter exact translation.
            for (const withSuffix of [false, true]) {
                for (let i = 0; i <= translations.length; i++) {
                    const steps = [...translations.slice(i).flatMap(row => row.steps), stroke];
                    const record = this.lookupWithPrefix(steps, withSuffix, finishedBefore(i));
                    if (record && !(record.entry.undo && steps.length > 1)) { match = record; at = i; break; }
                }
                if (match) break;
            }
            if (match?.entry.undo) {
                if (allowed && !allowed.has("undo")) return { supported: false, reason: "capability" };
                const last = translations.pop();
                if (last?.protected) return { supported: false, reason: "context_rewrite" };
                if (last) translations.push(...last.replaced); continue;
            }
            // A key press or unsupported action occurs when its stroke arrives;
            // a later text replacement cannot take it back.
            if (match) {
                if (!match.entry.supported) return { supported: false, reason: match.entry.reason };
                if (match.entry.macro || match.entry.ops.some(op => op.type === "command" && op.keys.trim()))
                    return { supported: false, reason: "keyboard_command" };
                if (allowed && stenoOperationsFor(match.entry).some(operation => !allowed.has(operation)))
                    return { supported: false, reason: "capability" };
            }
            const replaced = translations.splice(at);
            if (replaced.some(row => row.protected)) return { supported: false, reason: "context_rewrite" };
            translations.push({ steps: match?.steps || [stroke], record: match, replaced });
            if (index < strokes.length - 1) {
                const failed = step(); if (failed) return failed;
            }
        }
        while (translations[0]?.protected) translations.shift();
        if (translations.some(row => row.record?.entry?.macro || row.record?.entry?.ops?.some(op => op.type === "command" && op.keys.trim())))
            return { supported: false, reason: "keyboard_command" };
        // Only progress and completion checks use this display trial. An
        // untranslated raw prefix is visible in Book, but is never a dictionary
        // recommendation. With no boundary it shows what the screen shows, and
        // `text` stays this target's part of it even after a respelled word.
        if (allowUntranslated) {
            const shown = intermediate(translations, unbounded);
            return shown.supported && shown.edit ? { ...shown, text: helperCharacters(shown.format.text).slice(initialFormat(context).editable_start).join("") } : shown;
        }
        const result = formatStenoSequence(translations, context, { capabilities, lookup: steps => this.lookup(steps) });
        return passing && result.supported ? { ...result, passing } : result;
    }

    // Enter strokes that close a completed Book unit, best first. When the next
    // sentence needs a capital, an explicit Enter+cap (Lapwing R*R) leads,
    // then an Enter that carries a pending capital; otherwise an Enter that
    // leaves no capital pending.
    enterPaths(context = {}, capital = true) {
        const format = initialFormat(context), rows = [];
        for (const record of this.commands) {
            if (!/^\s+$/u.test(record.entry.text) || !record.entry.text.includes("\n")) continue;
            const effect = this.commandEffect(record.entry, format);
            if (!effect) continue;
            const explicit = record.entry.ops.some(op => op.type === "case" && op.mode === "cap");
            // With a capital already pending (after "."), the plain Enter that carries
            // it (R-R) needs no * and comes first; with none, Enter+cap (R*R) does.
            const pending = format.case_next === "cap";
            const score = capital ? (effect.format.case_next === "cap" ? explicit !== pending ? 2 : 1 : 0) : effect.format.case_next ? 0 : 1;
            rows.push({ outline: record.outline, steps: record.steps, case_next: effect.format.case_next, score });
        }
        // Commands are already shortest first; the stable sort keeps that order.
        return rows.sort((a, b) => b.score - a.score).map(({ score, ...row }) => freeze(row));
    }

    // Recovery is deliberately separate from prospective hints: a lowercase
    // word must not look correct merely because a later retro-case could fix it.
    // Forward-verify actual observed output before recommending that correction.
    caseRecovery(outline, actual, target, context = {}, capabilities = null) {
        const steps = parts(outline), current = steps.length && this.evaluate(outline, context, capabilities);
        if (!current?.supported || canonical(current.text, "book") !== canonical(actual, "book")) return null;
        for (const command of this.commands) {
            if (!command.entry.ops.length || !command.entry.ops.every(op => op.type === "retro_case")) continue;
            const next = [...steps, ...command.steps];
            const result = this.evaluate(next.join("/"), context, capabilities);
            if (result.supported && result.format.case_mode === current.format.case_mode && result.format.space_char === current.format.space_char &&
                canonical(result.text, "book") === canonical(target, "book") &&
                canonical(result.format.text, "book") === canonical((context.before ?? context.text ?? "") + target, "book")) {
                const { step_operations, step_notes, step_names, step_marks } = this.caseCommand(next, result, context);
                return { outline: next.join("/"), steps: next, step: steps.length, required_operations: result.operations, step_operations, step_notes, step_names, step_marks,
                    case_command: { kind: "previous", mode: command.entry.ops.at(-1).mode, step: steps.length, length: command.steps.length } };
            }
        }
        return null;
    }

    // A space slip one retro command fixes: the word came out with a space
    // before it that the target doesn't have (" Cat" for "was.Cat"). {*!} joins
    // the last two translations, and the live translator keeps the unit's
    // earlier words, so it reaches back past the word; the word's own strokes
    // can't show that in an evaluation, so this is read from the command, not
    // run, and Book's output decides once it is typed. The caller asks only
    // inside a unit, with text before the word. A missing space is not offered:
    // {*?} only splits a translation that joined others. The lesson's stroke first (SP-LS).
    spaceRecovery(outline, actual, target) {
        const steps = parts(outline);
        // A word or number, with only the space before it extra: a mark's spacing
        // is its own stroke's (a closing quote has an attached stroke).
        if (!steps.length || !/^[\p{L}\p{N}]/u.test(target) || !/^\s+$/u.test(actual.slice(0, actual.length - target.length)) ||
            !actual.endsWith(target) || actual === target) return null;
        const commands = this.commands.filter(command => command.steps.length === 1 && command.entry.ops.length === 1 &&
            command.entry.ops[0].type === "retro_space" && !command.entry.ops[0].insert && !this.symbolSystems.has(command.source))
            .sort((a, b) => Number(isTaughtOutline(this.theory, b.outline)) - Number(isTaughtOutline(this.theory, a.outline)));
        const command = commands[0];
        if (!command) return null;
        const next = [...steps, ...command.steps], note = stenoCommandNote(command.entry), name = stenoCommandName(command.entry);
        return { outline: next.join("/"), steps: next, step: steps.length, required_operations: ["retro-space"],
            step_operations: next.map((_, i) => i === steps.length ? ["retro-space"] : []),
            step_notes: next.map((_, i) => i === steps.length ? note : null), step_names: next.map((_, i) => i === steps.length ? name : null),
            case_command: null };
    }

    // Only silent/whitespace formatting belongs here. The memo contains no Book
    // text: it compares effects on formatting flags, not raw atom spellings.
    commandEffect(entry, context) {
        if (this.disposed) return null;
        // Effects depend only on the flags below. Parsed entries are long-lived,
        // so memoize by entry identity (null for entries with visible text).
        let effects = this.commandEffects.get(entry);
        if (effects === undefined) {
            effects = entry.ops.some(op => op.type === "text" && /\S/u.test(op.text) || ["retro_case", "retro_space", "command"].includes(op.type)) ? null : new Map();
            this.commandEffects.set(entry, effects);
        }
        if (!effects) return null;
        const format = { case_next: context.case_next, attach_next: context.attach_next, word_finished: context.word_finished, orthography: context.orthography, glue: context.glue,
            upper_carry: context.upper_carry, case_mode: context.case_mode, space_char: context.space_char };
        const key = `${format.case_next}|${format.attach_next}|${format.word_finished}|${format.orthography}|${format.glue}|${format.upper_carry}|${format.case_mode}|${format.space_char}`;
        if (effects.has(key)) return effects.get(key);
        const trial = formatStenoSequence([{ steps: [], record: { entry } }], format);
        const effect = trial.supported ? freeze({ format: trial.format, signature: JSON.stringify(trial.format) }) : null;
        if (effects.size >= 64) effects.delete(effects.keys().next().value);
        effects.set(key, effect);
        return effect;
    }

    // Describe a separate leading case action by its effective meaning. Keep
    // physical step ranges so the view labels that command, not the later word.
    // Separate formatting ranges also keep interior commands out of Long's
    // lexical length and out of redundancy checks on authored word strokes.
    caseCommand(steps, result, context) {
        let at = 0, formattingSteps = 0, command = null, leading = true, format = context;
        const stepOperations = [], stepNotes = [], stepNames = [], stepMarks = [], formattingRanges = [];
        for (const [index, row] of result.provenance.entries()) {
            const strokes = parts(row.outline), entry = result.entries?.[index] || this.lookup(strokes)?.entry;
            if (!entry || !strokes.every((stroke, index) => steps[at + index] === stroke)) break;
            // Classify effective translations, not each physical chord in
            // isolation: a command-shaped chord may belong to a whole word.
            if (!entry.ops.some(op => op.type === "text" && /\S/u.test(op.text)))
                formattingRanges.push({ start: at, length: strokes.length });
            let operations = stenoOperationsFor(entry);
            const effect = leading && this.commandEffect(entry, format);
            if (effect) {
                operations = operations.filter(op => op !== "case" || effect.format.case_next)
                    .filter(op => op !== "attach" || effect.format.attach_next);
                // A later reset/attachment can cancel an earlier case meta.
                if (!effect.format.case_next) command = null;
                else if (entry.ops.some(op => op.type === "case")) command = { kind: "next", mode: effect.format.case_next,
                    step: at, length: strokes.length, pending: format.case_next || null,
                    attach: effect.format.attach_next, newline: effect.format.text.includes("\n") };
                format = effect.format; formattingSteps += strokes.length;
            } else leading = false;
            // A punctuation entry's name for the board ("Full stop & Cap next"), on its last stroke.
            const note = stenoCommandNote(entry), name = note && stenoCommandName(entry), mark = stenoMarkName(entry);
            for (let i = 0; i < strokes.length; i++) { stepOperations.push(operations); stepNotes.push(note); stepNames.push(name); stepMarks.push(i === strokes.length - 1 ? mark : null); }
            at += strokes.length;
        }
        // A retro fix merges the translations before it (KPA/KAT/SP-LS reads as one
        // row), so the loop above stops early. Name each remaining stroke from its
        // own entry, and keep a leading command (KPA) as the route's first step.
        for (let lead = at === 0; at < steps.length; at++) {
            const entry = this.lookup([steps[at]], false)?.entry;
            const silent = !!entry && !entry.ops.some(op => op.type === "text" && /\S/u.test(op.text));
            if (lead && silent && !entry.ops.some(op => op.type === "retro_case" || op.type === "retro_space")) {
                formattingRanges.push({ start: at, length: 1 }); formattingSteps++;
            } else lead = false;
            const note = entry ? stenoCommandNote(entry) : null;
            stepOperations.push(entry ? stenoOperationsFor(entry) : []); stepNotes.push(note); stepNames.push(note && stenoCommandName(entry)); stepMarks.push(stenoMarkName(entry));
        }
        return { command, formatting_steps: formattingSteps, step_operations: stepOperations, step_notes: stepNotes, step_names: stepNames, step_marks: stepMarks, formatting_ranges: formattingRanges };
    }

    // How a path's first visible text joins the text before the target, if
    // it does: "caret" for an entry written {^it}, "attach" for a {^} the path
    // itself adds before it (KPA*). An attachment carried in from earlier
    // input is not the path's own {^}.
    leadingJoin(result, context) {
        let format = context;
        for (const [index, row] of result.provenance.entries()) {
            const entry = result.entries?.[index] || this.lookup(parts(row.outline))?.entry;
            if (!entry) return null;
            const text = entry.ops.find(op => op.type === "text" && /\S/u.test(op.text));
            if (!text) {
                const effect = this.commandEffect(entry, format);
                if (!effect) return null;
                format = effect.format; continue;
            }
            // A caret entry is an ending even when an earlier {^} (KPA*, then an
            // Undo back to it) already attaches: it still needs a root before it.
            if (text.left) return "caret";
            if (context.attach_next) return null;
            let attach = format.attach_next;
            for (const op of entry.ops) {
                if (op === text) break;
                if (op.type === "attach") attach = true;
                else if (op.type === "reset") attach = false;
            }
            return attach ? "attach" : null;
        }
        return null;
    }

    async resolve(request, options = {}) {
        if (options.background) return this.search(request, options);
        this.activeJobs++;
        try { return await this.search(request, options); }
        finally { this.activeJobs--; }
    }
    async prefetch(request, { signal, onCandidates } = {}) {
        return this.resolve(request, { signal, onCandidates, background: true, prepare: true });
    }
    async search(request, { signal, onCandidates, background = false, prepare = false } = {}) {
        const policy = request.punctuation_mode === "auto" ? "auto" : "strict";
        const canonical = (value, whitespace) => punctuationKey(canonicalText(value, whitespace), policy);
        const recordsFor = text => this.reverseRecords(text, policy);
        const limits = background ? { ...this.limits, evaluations: Math.min(2048, this.limits.evaluations),
            states: Math.min(256, this.limits.states), candidates: Math.min(16, this.limits.candidates), yieldEvery: Math.min(32, this.limits.yieldEvery) } : this.limits;
        let publishCandidates = () => {}, deadline = this.now() + 4;
        // Shared with the route search. `routes` counts built routes only.
        const run = { evaluations: 0, limited: false, routes: 0, listing: false };
        let nextYield = limits.yieldEvery;
        const shouldYield = () => run.evaluations >= nextYield || this.now() >= deadline;
        const yieldSearch = async () => {
            publishCandidates();
            await this.yieldControl();
            while (background && this.activeJobs) { abort(signal); await yieldTask(); }
            abort(signal);
            deadline = this.now() + 4; nextYield = run.evaluations + limits.yieldEvery;
        };
        if (background) while (this.activeJobs) { abort(signal); await yieldTask(); }
        abort(signal);
        if (!this.ready || this.disposed) return freeze({ available: false, reason: "unavailable", candidates: [], exhaustive: false });
        const all = this.targetText.characters(request.text), start = request.start ?? 0, end = request.end ?? all.length;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > all.length || end > (request.run_end ?? all.length)) throw new TypeError("Invalid helper target span");
        const text = all.slice(start, end).join(""), whitespace = request.whitespace || "book", goal = canonical(text, whitespace);
        const unavailable = reason => freeze({ available: false, reason, candidates: [], exhaustive: false, theory: this.theory, dictionary_generation: this.generation });
        if (end - start > this.limits.target || !goal || goal.split(/\s+/u).length > this.limits.words) return unavailable("target_limit");
        const context = initialFormat(request.format), prefix = parts(request.strokes || ""), preference = request.preference === "long" ? "long" : "short";
        const paragraphWrap = !!request.format?.paragraph_wrap;
        const phraseEnds = [...new Set(request.phrase_ends || [])].filter(value => Number.isSafeInteger(value) && value > end &&
            value <= Math.min(all.length, request.run_end ?? all.length) && value - start <= this.limits.target &&
            canonical(all.slice(start, value).join(""), whitespace).split(/\s+/u).length <= this.limits.words);
        const ordered = paths => orderHelperPaths(paths, preference, request.selected, request.phrase_mode);
        const windowEnd = Math.max(end, ...phraseEnds);
        const windowText = all.slice(start, windowEnd + 1).join("");
        const cacheKey = JSON.stringify([policy, windowText, start, end, request.run_end, context, prefix, preference, request.selected, whitespace, request.after, request.capabilities, phraseEnds, request.phrase_mode, !!request.observed, paragraphWrap]);
        // Templates contain outline/span seeds only. They are never accepted
        // from a predicted formatter state: evaluate every seed again below.
        const templateKey = JSON.stringify([policy, windowText, end - start, phraseEnds.map(value => value - start), whitespace]);
        if (this.cache.has(cacheKey)) return this.cache.get(cacheKey);
        // Outlines off only by case wait here for the route search to put their case
        // command in front; one that never got one is blocked after all.
        const candidates = new Map(), blocked = new Map(), evaluationsCache = new Map(), awaitingCase = new Map();
        let candidateRevision = 0, publishedRevision = 0;
        const blockedRows = () => [...blocked.values()];
        publishCandidates = () => {
            if (candidateRevision === publishedRevision) return;
            abort(signal); publishedRevision = candidateRevision;
            onCandidates?.(freeze({ available: true, reason: null, loading: true, exhaustive: false, theory: this.theory,
                dictionary_generation: this.generation, candidates: ordered([...candidates.values()]), blocked: blockedRows() }));
        };
        const immutableBefore = context.editable_start === helperCharacters(context.text).length;
        // Book canonicalizes formatting whitespace, but its input matcher still
        // requires the leading/trailing boundary. Trimming would promise an
        // extra space that prevents the live target from completing.
        const wholeText = value => punctuationKey(whitespace === "exact" ? String(value).normalize("NFC") :
            String(value).normalize("NFC").replace(/[​-‍﻿]/g, "").replace(/\s+/gu, " "), policy);
        const joinsNext = (format, targetText, steps) => {
            const nextStart = start + helperCharacters(targetText).length, next = all[nextStart] || "";
            if (!/[\p{P}\p{S}]$/u.test(targetText) || !/^[\p{L}\p{N}]/u.test(next) || format.attach_next) return true;
            if (!format.glue) return false;
            // A glue continuation may spell several characters. Replay effective
            // outlines together so overrides and replacements still apply.
            const until = Math.min(all.length, request.run_end ?? all.length, nextStart + limits.target);
            let following = "";
            for (let to = nextStart; to < until && !/\s/u.test(all[to]); to++) {
                following += all[to];
                for (const record of recordsFor(following)) {
                    const continuation = [...steps, ...record.steps];
                    if (continuation.length > limits.steps) continue;
                    const result = evaluate(continuation);
                    if (result.reason === "search_limit") return false;
                    if (result.supported && (result.format.case_mode === format.case_mode || format.case_mode && !result.format.case_mode) &&
                        result.format.space_char === format.space_char &&
                        wholeText(result.format.text) === wholeText(context.text + targetText + following)) return true;
                }
            }
            return false;
        };
        const fitsAfter = (format, targetText, steps) => (!request.after || Object.entries(request.after).every(([key, value]) => format[key] === value)) &&
            // A verified leading reset may repair an already active persistent
            // mode. Lookup must never silently introduce a different mode.
            (format.case_mode === context.case_mode || context.case_mode && !format.case_mode) && format.space_char === context.space_char &&
            (!immutableBefore || wholeText(format.text) === wholeText(context.text + targetText)) &&
            // Whitespace compares equal to the unit's opening newline, but an
            // explicit space ({^ ^}{&3}) would really be typed before the word.
            !(/\n$/u.test(context.text) && /^\n*[^\S\n]/u.test(format.text.slice(context.text.length))) &&
            // A standalone word cannot silently glue its following word, or the
            // next unit when it ends this one ({a^} for a closing "A").
            // Numbers and spelling still retain their normal glue semantics.
            (!format.attach_next || (all[start + helperCharacters(targetText).length] ? !/^\s/u.test(all[start + helperCharacters(targetText).length]) : !/\p{L}$/u.test(targetText))) &&
            // Punctuation written tight against the next word/number must also
            // join it. Matching ',' or ':' alone cannot certify a writing
            // comma/colon that would then turn 1,111 into 1, 111 or 10:38 into
            // 10: 38, leaving the next unit unreachable. Longer phrase
            // candidates check their own final boundary instead.
            joinsNext(format, targetText, steps);
        const evaluate = (steps, allowUntranslated = false) => {
            const outline = steps.join("/"), key = allowUntranslated ? `${outline}:raw-prefix` : outline;
            if (!evaluationsCache.has(key)) {
                if (!run.listing && run.evaluations >= limits.evaluations) { run.limited = true; return { supported: false, reason: "search_limit" }; }
                run.evaluations++;
                evaluationsCache.set(key, steps.length ? this.evaluate(outline, context, request.capabilities, { allowUntranslated }) : { supported: true, text: "", format: context, provenance: [], operations: [] });
            }
            return evaluationsCache.get(key);
        };
        // Why this outline cannot type the target here, or null when it can.
        const rejection = (steps, result, targetEnd) => {
            const targetText = all.slice(start, targetEnd).join("");
            if (!steps.length) return "empty";
            if (!result.supported) return result.reason;
            if (canonical(result.text, whitespace) !== canonical(targetText, whitespace)) return "other_text";
            // Book's text before a word ends with the space that, live, the word's
            // own stroke types. A join ({^} or a caret) there types no space, so
            // live it sticks to the previous word ("andit"). A unit start has no
            // text before it: a caret word there ({^it}) is an ending with no root.
            const join = this.leadingJoin(result, context);
            if (join && /[^\S\n]$/u.test(context.text)) return "joins_previous";
            if (join === "caret" && /\p{L}/u.test(targetText) && /(?:^|\s)$/u.test(context.text)) return "no_root";
            // A lone letter word built up with more pieces is spelling in disguise:
            // Plover's PW*/SP-S ("b") + {^o} for "bo". Glue letters spell it, after the
            // steno space bar (S-P) when it follows a spelled word. "a" and "I" are words.
            if (result.provenance.length > 1) {
                // Every piece that writes letters, glued letters included ("b" then {&o}).
                const words = result.provenance.map(row => this.lookup(parts(row.outline))?.entry).filter(entry =>
                    entry?.ops?.some(op => op.type === "text" && /\p{L}/u.test(op.text)));
                // Only a standalone letter word counts; a one-letter prefix ({e^}) or suffix ({^s}) is not one.
                const loneLetter = entry => /^\p{L}$/u.test((entry.text || "").trim()) && !/^[aAI]$/u.test((entry.text || "").trim()) &&
                    !entry.ops.some(op => op.type === "attach" || op.type === "text" && (op.left || op.right || op.glue));
                if (words.length > 1 && words.some(loneLetter)) return "letter_root";
                // Glue and case never mix: two words joined by a join command ({^^}
                // between them, {*!} after) carry no case command. HRO*ER/#RAOE/SP/A/SES
                // fixes "Re" to join it; RE/A/SES is the word. A one-word retro fix
                // (KPA/KAT/SP-LS) and spelled letters ({&a}) are not joins of words.
                // The word's capital may stand at the front (KPA*/HRERT/SP/PRES) or the
                // back (HRERT/SP/PRES/KA*PD): it is the whole word's. One between the
                // parts, or one that lowers a part, mixes the two.
                const shape = this.joinShape(steps);
                if (shape.words > 1 && shape.joins && (shape.innerCase || shape.lowerCase)) return "mixed_join";
                // A joined word stands in the target's letters as itself: no ending
                // after it may respell it. cyan + SP + ochre + {^oic} writes "ochroic"
                // only by dropping ochre's e, a split "cyanochroic" (cyano + chroic)
                // doesn't have; bed + SP + stave + {^s} keeps "stave" as written.
                // Letters only: a retro capital at the back (TKAOR/SP/TPHOB/KA*PD) changes case, not spelling.
                const letters = text => canonical(text, whitespace).toLowerCase();
                if (shape.words > 1 && shape.joins) for (const part of shape.joined) {
                    if (part.folded) {
                        const before = part.start > 0 ? evaluate(steps.slice(0, part.start), true) : { supported: true, text: "" };
                        if (before.supported && !letters(result.text).startsWith(letters(before.text + part.baseText))) return "respelled_join";
                        continue;
                    }
                    if (part.end >= steps.length) continue;
                    const written = evaluate(steps.slice(0, part.end), true);
                    if (written.supported && !letters(result.text).startsWith(letters(written.text))) return "respelled_join";
                }
            }
            if (!fitsAfter(result.format, targetText, steps)) return result.format.attach_next ? "joins_next" : "boundary";
            // Book hands off as soon as the text is complete. A required
            // trailing formatting command would no longer own that target.
            for (let length = 1; length < steps.length; length++) {
                const earlier = steps.slice(0, length);
                // Reuse an ordinary trial when available; otherwise check
                // its actual display directly, including temporary raw text.
                const known = evaluationsCache.get(earlier.join("/"));
                const previous = known?.supported ? known : evaluate(earlier, true);
                // Exhaustion is not proof that this prefix did not complete
                // the target. Keep the longer hint unavailable in that case.
                if (previous.reason === "search_limit") return "search_limit";
                if (previous.supported && wholeText(previous.format.text) === wholeText(context.text + targetText)) return "finishes_early";
            }
            // Long preference means useful longer paths, not padding a
            // hint with formatting commands whose effect is overwritten.
            for (const range of this.caseCommand(steps, result, context).formatting_ranges) {
                if (range.start >= prefix.length) {
                    const shorter = evaluate([...steps.slice(0, range.start), ...steps.slice(range.start + range.length)]);
                    // Carried upper case changes nothing in a target with no
                    // letters, so {<} before "5" is padding too.
                    const settled = format => JSON.stringify({ ...format, text: canonical(format.text, whitespace),
                        ...(/\p{L}/u.test(targetText) ? {} : { upper_carry: false }) });
                    if (shorter.supported && canonical(shorter.text, whitespace) === canonical(result.text, whitespace) &&
                        settled(shorter.format) === settled(result.format)) return "padding";
                }
            }
            return null;
        };
        // Routes ending on the same ending entry after the same strokes (inundate,
        // then -Z or -S, both {^s}) are one route with alias strokes: only the
        // first counts toward the route limit, and the board lists them together.
        const endingGroups = new Set();
        // The word's last piece, when it is an ending entry on its own stroke(s)
        // (inundate, then -Z {^s}, maybe then a comma): where it starts, the entry
        // it writes and the strokes after it, so its other strokes (-S) group with
        // it. A folded ending (TKAEUTZ) is not one. Read only when the translations
        // are the path's own strokes in order (a retro merge hides that).
        const endingAt = (steps, result) => {
            const rows = result.provenance || [], starts = [];
            for (let at = 0, i = 0; i < rows.length; i++) { starts.push(at); at += parts(rows[i].outline).length; }
            const piece = rows.findLastIndex((row, i) => result.entries?.[i]?.ops.some(op => op.type === "text" && /[\p{L}\p{N}]/u.test(op.text)));
            const entry = result.entries?.[piece];
            if (piece < 1 || rows.map(row => row.outline).join("/") !== steps.join("/") || rows[piece].source === "implicit-suffix" ||
                entry.ops.length !== 1 || entry.ops[0].type !== "text" || !entry.ops[0].suffix) return null;
            return { outline: rows[piece].outline, key: JSON.stringify(entry.ops), start: starts[piece],
                tail: steps.slice(starts[piece] + parts(rows[piece].outline).length).join("/") };
        };
        const endingGroupOf = (steps, found, targetEnd) => found ? `${targetEnd}|${steps.slice(0, found.start).join("/")}|${found.key}|${found.tail}` : null;
        const isDirect = (outline, targetText) => recordsFor(canonical(targetText, whitespace)).some(row => row.steps.join("/") === outline);
        const addPath = (steps, result, targetEnd, meta = null) => {
            const outline = steps.join("/"), targetText = all.slice(start, targetEnd).join("");
            const { command, formatting_steps: leadingFormatting, step_operations: stepOperations, step_notes: stepNotes,
                step_names: stepNames, step_marks: stepMarks, formatting_ranges: formattingRanges } = this.caseCommand(steps, result, context);
            const formattingPositions = new Set(formattingRanges.flatMap(range =>
                Array.from({ length: range.length }, (_, i) => range.start + i)));
            const lexicalSteps = steps.filter((_, i) => !formattingPositions.has(i));
            // Commands in front of the first text (KPA*), apart from ones inside the word.
            let leadingSteps = 0;
            while (formattingPositions.has(leadingSteps)) leadingSteps++;
            const formattingStrokes = steps.filter((_, i) => formattingPositions.has(i));
            const translations = result.provenance.map((row, index) => {
                const source = this.lookup(parts(row.outline));
                return source && { ...source, entry: result.entries?.[index] || source.entry };
            }).filter(Boolean);
            const records = translations.map(row => row.entry);
            // A stroke that only fixes the case or space of what came before.
            const retroOnly = entry => !!entry && !/\S/u.test(entry.text || "") && entry.ops.length > 0 &&
                entry.ops.every(op => op.type === "retro_case" || op.type === "retro_space");
            const insideEntry = i => steps.slice(0, i).some((_, j) => this.lookup(steps.slice(j, i + 1), false));
            const retroFix = steps.some((step, i) => i > 0 && retroOnly(this.lookup([step], false)?.entry) && !insideEntry(i));
            // Two whole words glued by a join command (#RE/SP/A/SES, door/knob/SP-LS): a
            // word the entries build on their own (RE/A/SES) comes first.
            const shape = this.joinShape(steps), joinedWords = shape.words > 1 && shape.joins;
            // A caret only says where a space goes, so {after^} is as much a
            // word as "after". Only single glued letters are spelling: glued
            // digits ({&4}{&2}, {&90}) are how a number is written, so they are
            // words. Glued text with letters in it ({&c4t}) is still spelling.
            const lexical = records.some(entry => entry.ops.some(op =>
                op.type === "text" && (op.glue ? /^\p{N}+$/u.test(op.text) : /[\p{L}\p{N}]/u.test(op.text))));
            const spelling = records.some(entry => helperCharacters(entry.text || "").length === 1 &&
                entry.ops.some(op => op.type === "text" && op.glue && /\p{L}/u.test(op.text)));
            // Cap+attach is the preferred capital, then plain cap.
            // Enter+cap (Lapwing R*R) stays accepted but ranks last,
            // except before a real word at a paragraph wrap, where it
            // leads even over a pending capital. A capital letter stroke
            // needs no command, so spelling is never led by one. A
            // required inter-word space still wins the full-context check
            // above. An explicit case override explains a pending-case
            // repair better than an attachment/reset that happens to clear it.
            const enterRank = paragraphWrap && lexical && !spelling && /\p{L}/u.test(targetText) ? -1 : 3;
            // Upper case ranks with them only for a word no capital can
            // spell (OK): "A" takes KPA*, not {<}.
            // A plain Enter that carries a pending capital (R-R after ".") leads like R*R.
            const carriedEnter = !command && context.case_next === "cap" &&
                steps.slice(0, leadingSteps).some(step => this.lookup([step], false)?.entry?.text?.includes("\n"));
            const commandRank = command ? command.mode === "cap" ? command.newline ? enterRank : command.attach ? 1 : 2 : command.mode === "upper" ? 3 : 0 :
                carriedEnter ? enterRank : context.case_next && leadingFormatting ? 3 : 0;
            // Prefer a complete dictionary word over a reconstructed
            // stem/affix path. Case commands and separate punctuation
            // do not turn that word into a composition. Productive
            // folded suffixes still count as composed translations.
            const wordRecords = translations.filter(row => row.entry.ops.some(op =>
                op.type === "text" && /[\p{L}\p{N}]/u.test(op.text)));
            const compositionRank = Number(wordRecords.length > 1 || wordRecords.some(row => row.source === "implicit-suffix" || row.entry.retrospective));
            // Retro spacing merges its earlier translations, hiding
            // their physical formatting steps from provenance. Likewise
            // a suffix folded onto a reset/attachment chord can look
            // like ordinary lexical work. Prefer clean suffix recipes
            // before Short/Long rewards either kind of repair chain.
            const formattingRank = Number(result.operations.includes("retro-space")) + translations.reduce((total, row) =>
                total + (row.source === "implicit-suffix" ? row.entry.ops.filter(op => op.type !== "text").length : 0), 0);
            const targetWord = canonical(targetText, whitespace).replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, "");
            const literal = !compositionRank && wordRecords.length === 1 ? canonical(wordRecords[0].entry.text, whitespace) : null;
            // A stand-in (José's entry for a book's "Jose", don't for don’t) matches
            // only once folded: it ranks after a route that writes the exact text,
            // even one that needs a case command (KPA/SKWR leads SKWROS for "Jose").
            const standIn = literal !== null && literal === canonical(targetText, whitespace) &&
                canonicalText(wordRecords[0].entry.text, whitespace) !== canonicalText(targetText, whitespace);
            const caseRank = literal === null ? 0 : standIn ? 3 : literal === canonical(targetText, whitespace) ? 0 : literal === targetWord ? 1 : 2;
            const found = endingAt(steps, result);
            const ending = found && found.start > leadingSteps ? { outline: found.outline, key: found.key, base: steps.slice(leadingSteps, found.start).join("/"),
                tail: found.tail, taught: isTaughtOutline(this.theory, found.outline) } : null;
            const endingGroup = ending && endingGroupOf(steps, found, targetEnd);
            // A suffix key folded into the stroke before it (EUPB/TKAEUTZ). Lapwing
            // teaches the separate ending, so there it is accepted, hinted after it.
            // Derive from evaluated provenance so exact dictionary strokes (PRES) never count as folded.
            const folded = result.provenance.some(row => row.source === "implicit-suffix");
            // The dictionary entries the strokes come from, in order, so the board
            // lists a word built from parts part by part ({hyper^}: HAOEURP or
            // HAOEU/PER, then mixolydian). key: what the entry writes, the same for
            // each of its outlines. Null when a retro merge hides the order.
            const pieces = (() => {
                const rows = result.provenance || [];
                if (!rows.length || rows.flatMap(row => parts(row.outline)).join("/") !== steps.join("/")) return null;
                let at = 0;
                return rows.map((row, index) => {
                    const strokes = parts(row.outline), from = at, entry = result.entries?.[index] || this.lookup(strokes)?.entry;
                    at += strokes.length;
                    const text = (entry?.ops || []).filter(op => op.type === "text").map(op => op.text).join("").trim();
                    return { outline: strokes.join("/"), steps: strokes, start: from, key: JSON.stringify(entry?.ops ?? row.outline),
                        text: text || stepNames?.[from] || "", suffix: !!entry && entry.ops.length === 1 && entry.ops[0].type === "text" && !!entry.ops[0].suffix };
                });
            })();
            const path = { outline, steps, span: { start, end: targetEnd }, phrase: targetEnd > end, text: result.text, pieces,
                theory: this.theory, dictionary_generation: this.generation, format_before: context, format_after: result.format,
                required_operations: result.operations, provenance: result.provenance, command_rank: commandRank,
                formatting_steps: formattingStrokes.length, formatting_keys: keyCount(formattingStrokes.join("/")), leading_steps: leadingSteps,
                lexical_steps: lexicalSteps.length, lexical_outline: lexicalSteps.join("/"), step_operations: stepOperations, step_notes: stepNotes, step_names: stepNames, step_marks: stepMarks,
                symbol_only: /^[\p{P}\p{S}]+$/u.test(canonical(targetText, whitespace)),
                guidance_rank: lexical && !spelling ? 0 : 1, composition_rank: compositionRank, case_rank: caseRank,
                // The word, then a retro fix of its case or space (KAT/KA*PD): accepted,
                // below a route that gets it right going forward (KPA*/KAT).
                repair_rank: Number(retroFix), join_rank: Number(joinedWords),
                fold_rank: Number(folded && !lessonFoldsSuffixKeys(this.theory)), ending,
                formatting_rank: formattingRank, case_command: command,
                // One dictionary entry for this text, with nothing added to it.
                direct: isDirect(outline, targetText),
                // A stroke from a phrasing system (Jeff phrasing): a phrase brief.
                phrasing: translations.some(row => this.phrasingSources.has(row?.source)),
                // An early stroke changes earlier text until a later one fixes it.
                passing: !!result.passing };
            // A mark that closes the Book unit is followed by a new unit, never
            // glued text: prefer {.} over an attached dot ({^}.{^}), and {:} over
            // a time colon ({^}:{^}), which would stick to the next unit's word.
            // A stand-in (cafe for café, ' for ’, / for ⁄) is accepted in every
            // mode (punctuation.js), but the exact text leads the hint.
            path.punctuation_rank = Number(canonicalText(result.text, whitespace) !== canonicalText(targetText, whitespace)) +
                Number(targetEnd >= (request.run_end ?? all.length) && !!result.format.attach_next && /[\p{P}\p{S}]$/u.test(targetText));
            if (path.symbol_only) {
                const single = steps.length === 1, exact = !path.punctuation_rank;
                path.emily = single && this.symbolSystems.has(translations[0]?.source);
                // One stroke that repeats a mark ("!!!!", "...") beats typing it
                // several times, so it isn't held back as a phrase.
                path.spam = single && exact && /^(\P{Z})\1+$/u.test(canonicalText(result.text, whitespace));
                // A taught stroke, then any other exact mark, then the plain form
                // of a curly mark under Auto, then a starter stroke, then other near
                // marks. Glue was settled above, and ties go to fewest keys.
                const standIn = !exact && !path.emily && canonicalText(result.text, whitespace) === plainMark(canonicalText(targetText, whitespace));
                path.lesson_rank = path.spam ? -1 : standIn ? 2 : !exact ? 4 : path.emily ? 3 : single && isTaughtOutline(this.theory, outline) ? 0 : 1;
                // The next word decides the capital. Only a closing mark can carry
                // it across; a digit or other symbol would use it up, so says nothing.
                const rest = all.slice(targetEnd, request.run_end ?? all.length).join("");
                const following = /^["'”’)\]}»]*\s*(\p{L})/u.exec(rest)?.[1] || "";
                // Only closing marks left is still the unit's end, where a sentence
                // mark's capital or a pending one carries to the next unit.
                const unitEnd = /^["'”’)\]}»]*$/u.test(rest);
                const capitalNext = /\p{Lu}/u.test(following) || unitEnd && (sentenceEnd(targetText) || context.case_next === "cap");
                const capital = result.format.case_next === "cap";
                // 2: a capital that is wrong, or that this stroke adds with nothing
                // to capitalize. 1: drops a capital the next word needs (a lesson
                // stroke may leave a mid-sentence one to KPA; at a paragraph start
                // KPA* goes before the mark), or glues the next unit.
                path.next_rank = capital && /\p{Ll}/u.test(following) ? 2 :
                    capital && context.case_next !== "cap" && !capitalNext && !sentenceEnd(targetText) ? 2 :
                    !capital && capitalNext && (sentenceEnd(targetText) || context.case_next === "cap" || path.emily ||
                        paragraphStart(context.text) && /\p{Lu}/u.test(following)) ? 1 :
                    !rest && result.format.attach_next ? 1 : 0;
            }
            candidates.set(outline, path); candidateRevision++;
            const alias = !!endingGroup && endingGroups.has(endingGroup);
            if (endingGroup) endingGroups.add(endingGroup);
            if (!path.direct && !alias) run.routes++;
            // The first hint publishes immediately. Other aliases are batched
            // at yields/finalization, rather than replaying the journal for
            // each dictionary entry.
            if (candidates.size === 1) publishCandidates();
            return path;
        };
        // A built route must fit the route budget; a dictionary outline never counts.
        const accept = (steps, result, targetEnd = end, meta = null) => {
            if (!prefix.every((stroke, index) => steps[index] === stroke)) return false;
            const reason = rejection(steps, result, targetEnd);
            if (reason) return reason === "padding";
            const outline = steps.join("/");
            if (candidates.has(outline)) return true;
            // An ending's other stroke (-S after -Z) is no new route, so it passes the cap.
            if (!isDirect(outline, all.slice(start, targetEnd).join("")) && run.routes >= limits.candidates &&
                !endingGroups.has(endingGroupOf(steps, endingAt(steps, result), targetEnd))) { run.limited = true; return true; }
            addPath(steps, result, targetEnd, meta);
            return true;
        };
        const finish = () => {
            publishCandidates();
            const value = freeze({ available: !!candidates.size, reason: candidates.size ? null : run.limited ? "search_limit" : "no_verified_path",
                candidates: ordered([...candidates.values()]), blocked: blockedRows(), limited: run.limited, exhaustive: false,
                theory: this.theory, dictionary_generation: this.generation, span: { start, end }, evaluations: run.evaluations });
            abort(signal);
            if (this.disposed) return unavailable("retired");
            if (!background) {
                if (this.cache.size >= this.limits.cache) this.cache.delete(this.cache.keys().next().value);
                this.cache.set(cacheKey, value);
            }
            if (candidates.size) {
                const previous = this.templates.get(templateKey) || [];
                const seeds = new Map(previous.map(row => [`${row.outline}:${row.length}`, row]));
                for (const path of candidates.values()) seeds.set(`${path.outline}:${path.span.end - start}`, { outline: path.outline, length: path.span.end - start });
                if (this.templates.size >= this.limits.cache) this.templates.delete(this.templates.keys().next().value);
                const rows = [...seeds.values()].slice(0, this.limits.candidates);
                if (!prepare || this.expandedTemplates.has(previous)) this.expandedTemplates.add(rows);
                this.templates.set(templateKey, rows);
            }
            return value;
        };
        const templateSeeds = this.templates.get(templateKey) || [];
        // Explicit alternatives stay available even when their formatting alias
        // is outside the small automatically suggested semantic group.
        if (request.selected) {
            const steps = parts(request.selected);
            if (steps.length <= limits.steps && prefix.every((stroke, i) => steps[i] === stroke))
                for (const targetEnd of [end, ...phraseEnds]) accept(steps, evaluate(steps), targetEnd);
        }
        // A live lookup lists every dictionary outline, whatever it costs. Only
        // background preparation keeps its evaluation budget.
        const listing = async work => {
            run.listing = !background;
            try { await work(); } finally { run.listing = false; }
        };
        // Every outline scanned is either usable here or recorded with the reason
        // it is not. A plain word scans only its own outlines (wordRecords): a
        // caret, glued or other-case entry is no outline of it, so it is neither.
        const list = steps => {
            const outline = steps.join("/");
            if (candidates.has(outline) || blocked.has(outline) || steps.length > limits.steps || !prefix.every((stroke, i) => steps[i] === stroke)) return;
            const result = evaluate(steps), reason = rejection(steps, result, end);
            // Only its case is off ("it" for "It"): it isn't blocked, it waits for a
            // case command, which the route search puts in front.
            const caseOnly = reason === "other_text" && result.supported &&
                canonical(result.text, whitespace).toLowerCase() === canonical(all.slice(start, end).join(""), whitespace).toLowerCase();
            if (!reason) addPath(steps, result, end);
            else if (caseOnly) awaitingCase.set(outline, freeze({ outline, steps, reason }));
            else if (reason !== "padding" && reason !== "search_limit") blocked.set(outline, freeze({ outline, steps, reason }));
        };
        await listing(async () => {
            // Exact case first, then the same letters in any other case. The
            // order only sets ties; ranking.js decides what leads. A plain word
            // never looks at entries that can't be its own outline (wordRecords).
            const rows = /^\p{L}+(?: \p{L}+)*$/u.test(goal) ? this.wordRecords(goal, policy) :
                [...(this.exactLexemes.get(canonicalText(text, whitespace)) || []), ...recordsFor(goal)];
            for (const record of rows) {
                list(record.steps);
                if (shouldYield()) await yieldSearch();
            }
            if (prefix.length) for (const steps of this.directContinuations(goal, prefix, policy)) {
                list(steps);
                if (shouldYield()) await yieldSearch();
            }
        });
        await searchRoutes({ resolver: this, run, signal, request, context, all, text, start, end, goal, prefix, limits, policy, whitespace, paragraphWrap, phraseEnds, templateSeeds,
            prepare, candidates, canonical, recordsFor, evaluate, accept, shouldYield, yieldSearch, listing });
        // An outline off only by case that no route put a command in front of
        // (the search ran out first) is blocked, so it never vanishes unexplained.
        const commanded = new Set([...candidates.values()].filter(path => path.span.end === end).map(path => path.steps.slice(path.leading_steps || 0).join("/")));
        for (const row of awaitingCase.values()) if (!commanded.has(row.outline)) blocked.set(row.outline, row);
        return finish();
    }
    // Drops this resolver's own state. The shared index is only let go of; it is
    // freed once no resolver uses it.
    dispose() {
        this.disposed = true; this.ready = false;
        if (this.indexSlot) { releaseIndex(this.indexSlot); this.indexSlot = null; }
        Object.assign(this, emptyIndex());
        this.targetText.clear(); this.symbolSystems.clear(); this.phrasingSources.clear(); this.reverseCache.clear(); this.commandEffects = new WeakMap();
        this.cache.clear(); this.templates.clear(); this.dynamic.clear(); this.providers = []; this.sources = null; this.sharedSnapshot = null;
    }
}
