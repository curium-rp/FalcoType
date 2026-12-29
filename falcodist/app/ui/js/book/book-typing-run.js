import { applyStenoKeyCommands, classifyStenoKeyCombo } from "../steno/commands.js";
import { compareBookText, wordAligned } from "./feedback/book-word-match.js";
import { editingPolicy, wordLocked } from "../shared/word-editing.js";
import { caretWord, wordBounds } from "../caret/stroke-caret.js";
import { accuracy, wpm } from "../shared/run-metrics.js";
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const characterSegments = text => segmenter.segment(String(text));
export const characters = text => [...characterSegments(String(text).normalize("NFC"))].map(item => item.segment);
export const normalizeBookText = text => String(text).normalize("NFC").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\s+/gu, " ");
export const normalizeTarget = text => normalizeBookText(text).trim();

export function isBookEnterTranslation(detail) {
    if (detail?.enter === true) return true;
    const keys = detail?.command?.keys;
    if (keys?.length && keys.every(key => {
        const action = classifyStenoKeyCombo(key);
        return action.kind === "insert" && /^[\r\n]+$/u.test(action.text);
    })) return true;
    if (detail?.formatted && /[\r\n]/u.test(detail.word || "") && /^\s*$/u.test(detail.word)) return true;
    // A newline that carries the case on (R-R, {^~|\n^}) arrives with an empty
    // word; its command note still says it is an Enter.
    return !!detail?.formatted && !!detail.silent && /^Enter(?: ·|$)/u.test(detail.command_note || "");
}

// Offsets are canonical graphemes, like the typing matcher. A partially typed
// punctuation suffix belongs to its word; completed separators lead to the next.
export function unfinishedBookWord(target, prefix) {
    const chars = Array.isArray(target) ? target : characters(normalizeTarget(target));
    let offset = Math.max(0, Math.min(chars.length, prefix));
    if (offset === chars.length) return offset;
    if (/\s/u.test(chars[offset])) {
        while (offset < chars.length && /\s/u.test(chars[offset])) offset++;
        return offset;
    }
    const text = chars.join(""), positions = [0];
    for (const char of chars) positions.push(positions.at(-1) + char.length);
    const words = [];
    for (const part of new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)) {
        if (/^\s+$/u.test(part.segment)) continue;
        const previous = words.at(-1);
        if (previous && previous.end === part.index && /^\p{P}+$/u.test(part.segment)) previous.end += part.segment.length;
        else words.push({ start: part.index, end: part.index + part.segment.length });
    }
    const word = words.find(word => word.start <= positions[offset] && positions[offset] < word.end);
    return word ? positions.findIndex(position => position >= word.start) : offset;
}

// Observational state only: no typing, timing, translation or correctness decisions.
export class BookInputDisplay {
    constructor() { this.reset(); }
    reset() { this.source = "unknown"; this.outline = ""; this.text = ""; this.rows = []; this.serial = 0; this.seen = new Set(); }
    stroke(detail) {
        const outline = String(detail.outline || "").split("/").at(-1);
        if (!outline) return false;
        const id = detail.strokeId ? `stroke:${detail.strokeId}` : detail.seq ? `seq:${detail.seq}` : `local:${++this.serial}`;
        if (this.seen.has(id)) return false;
        this.source = "steno";
        this.outline = outline;
        this.seen.add(id); if (this.seen.size > 256) this.seen.delete(this.seen.values().next().value);
        this.rows.push({ id, outline: this.outline, word: "", seq: 0 });
        if (this.rows.length > 40) this.rows.shift();
        return true;
    }
    accept(before, after, { steno, inputType = "", composition = false } = {}) {
        this.text = after;
        if (steno) {
            this.source = "steno";
            if (steno.outline) {
                this.stroke(steno);
                // An accepted delayed translation may follow a QWERTY source change.
                this.outline = String(steno.outline).split("/").at(-1);
            }
            const id = steno.strokeId ? `stroke:${steno.strokeId}` : `seq:${steno.seq}`;
            const row = this.rows.find(item => item.id === id);
            if (row) {
                const word = String(steno.word || "");
                // Absorbed strokes keep what they wrote; they only note the word it became.
                for (const item of this.rows) if (item !== row && (steno.absorbed || []).includes(item.seq)) {
                    item.joined = word.trim(); item.joinedSeq = steno.seq;
                }
                // An Undo with nothing in reach (seq 0) takes nothing back.
                if (steno.undo && steno.seq) for (const item of this.rows) {
                    if (item !== row && !item.undo && item.seq === steno.seq) item.isUndone = true;
                    if (item.joinedSeq === steno.seq) { delete item.joined; delete item.joinedSeq; }
                }
                // Like the Normal tape: the stroke's own entry, its text then short tags ("no sp · cap").
                const tape = !steno.undo && steno.tape;
                Object.assign(row, { word: steno.undo ? "*" : tape ? tape.text : word, tags: tape?.tags || [], title: tape?.title || "", attach: tape?.attach || "",
                    seq: steno.seq, undo: !!steno.undo, isUndo: !!steno.undo, note: "" });
            }
            return;
        }
        if (composition || /Paste|Drop|Composition|Replacement|history/i.test(inputType)) return;
        const old = characters(before), next = characters(after);
        let prefix = 0, suffix = 0;
        while (prefix < old.length && prefix < next.length && old[prefix] === next[prefix]) prefix++;
        while (suffix < old.length - prefix && suffix < next.length - prefix && old.at(-1 - suffix) === next.at(-1 - suffix)) suffix++;
        if (prefix + suffix === next.length) return; // No new text; keep the last source.
        this.source = "qwerty";
        this.outline = ""; // Never infer physical steno keys from translated text.
    }
    // Each stroke's caret word, stamped once when it lands, and whether that word is
    // finished or was closed unfinished, read from the letters Book painted. Rows of an
    // earlier unit keep the state they had when it was left. `restamp`: a stroke
    // graded a miss after it landed takes the caret Book holds for it.
    annotate({ unit, target, offset = 0, caret, finished = [], marks = [] }, strokeId = null, { restamp = false } = {}) {
        let changed = false;
        const stamped = strokeId && this.rows.find(item => item.id === `stroke:${strokeId}`);
        if (stamped && (!stamped.unit || restamp && stamped.unit === unit) && caret) {
            const at = Math.min(target.length, offset + caret.index);
            Object.assign(stamped, { unit, start: wordBounds(target, at).start, caret: caretWord(target, at) });
            changed = true;
        }
        for (const row of this.rows) {
            if (row.unit !== unit) continue;
            const { start, end } = wordBounds(target, row.start), letters = [];
            for (let index = start; index < end; index++) if (/[\p{L}\p{N}]/u.test(target[index])) letters.push(index);
            const skip = letters.some(index => marks[index] === "wrong" || marks[index] === "missed"), done = !skip && letters.length > 0 && letters.every(index => finished[index]);
            if (row.skip !== skip || row.done !== done) { row.skip = skip; row.done = done; changed = true; }
        }
        return changed;
    }
    grade(feedback) {
        if (!feedback || !Number.isSafeInteger(feedback.stroke_id)) return false;
        const row = this.rows.find(item => item.id === `stroke:${feedback.stroke_id}`);
        if (!row || row.outline !== feedback.actual || row.seq && row.seq !== feedback.seq) return false;
        if (row.expected === feedback.expected && !!row.isMiss === feedback.isMiss && !!row.isPartial === feedback.isPartial) return false;
        Object.assign(row, { expected: feedback.expected, isMiss: feedback.isMiss, isPartial: feedback.isPartial });
        return true;
    }
}

// One symbol per stroke row: + finished, ~ in progress, × closed unfinished, * Undo,
// − undone, ◆ command, ⏎ Enter.
export function bookTapeStatus(row) {
    if (row.isUndone) return "−";
    if (row.undo) return "*";
    const note = row.note || (!row.word && row.tags?.length ? row.tags.join(" · ") : "");
    if (note) return /\bEnter\b/i.test(note) ? "⏎" : "◆";
    if (row.skip) return "×";
    return row.done ? "+" : "~";
}

// book.run.time_seconds in ms; null is unlimited.
export function bookDuration(seconds) {
    return seconds === null ? null : seconds * 1000;
}

// Translation sequence snapshots preserve replacements, affixes and undo.
export class BookStenoInput {
    constructor() { this.applied = new Set(); this.clear(); }
    // Snapshot invalidation must not make an already-consumed delivery new again.
    clear() { this.history = new Map(); this.value = null; }
    checkpoint() { return { history: new Map(this.history), value: this.value }; }
    restore(saved) { this.history = new Map(saved.history); this.value = saved.value; }
    translationId(detail, undo = false) {
        if (undo && detail.strokeId) return `undo:stroke:${detail.strokeId}`;
        return detail.seq ? `${undo ? "undo" : "word"}:seq:${detail.seq}` : null;
    }
    isDuplicate(detail, undo = false) {
        return this.applied.has(this.translationId(detail, undo)) || (!undo && this.history.has(detail.seq));
    }
    remember(detail, undo = false) {
        const id = this.translationId(detail, undo);
        if (!id) return;
        this.applied.add(id);
        if (this.applied.size > 256) this.applied.delete(this.applied.values().next().value);
    }
    word(detail, value) {
        if (!detail.seq || this.isDuplicate(detail)) return value;
        if (this.value !== value) this.clear();
        this.remember(detail);
        const before = value;
        if (detail.command) {
            const result = applyStenoKeyCommands(value, detail.command.keys);
            if (result.supported) value = normalizeBookText(result.text);
            this.history.set(detail.seq, { before, after: value }); this.value = value;
            return value;
        }
        const absorbed = new Set(detail.absorbed || []);
        for (const [seq, entry] of this.history) if (absorbed.has(seq)) { value = entry.before; break; }
        const word = detail.formatted ? normalizeBookText(detail.word || "") : String(detail.word || "");
        if (!detail.silent) value += (value && word && !(detail.formatted && detail.format_has_prefix) && !/\s$/.test(value) && !/^[\s.,!?;:)\]}]/.test(word) ? " " : "") + word;
        if (detail.formatted) value = normalizeBookText(value);
        this.history.set(detail.seq, { before: this.history.get(detail.undo_from)?.before ?? before, after: value });
        this.value = value;
        return value;
    }
    undo(detail, value) {
        if (this.isDuplicate(detail, true)) return value;
        this.remember(detail, true);
        if (this.value !== value) { this.clear(); return value; }
        const entry = this.history.get(detail.seq);
        if (!entry) return value;
        let remove = false;
        for (const seq of this.history.keys()) { if (seq === detail.seq) remove = true; if (remove) this.history.delete(seq); }
        this.value = entry.before;
        return this.value;
    }
}

export class BookTypingRun {
    constructor({ mode = "unlimited", duration = 60000, punctuation_mode = "strict", allow_skip_words = false, allow_delete_correct_words = true } = {}) {
        this.punctuationMode = punctuation_mode === "auto" ? "auto" : "strict";
        this.setEditing(editingPolicy({ skip_words: allow_skip_words, delete_correct_words: allow_delete_correct_words }));
        this.mode = mode === "chunk" ? "chunk" : mode === "time" && duration !== null ? "time" : "unlimited";
        this.limit = this.mode === "time" ? duration : null;
        this.started = null;
        this.finished = null;
        this.pausedAt = null;
        this.pausedMs = 0;
        this.committedWords = 0;
        this.committedChars = 0;
        this.committedAllCorrect = 0;
        this.committedSkippedWords = 0;
        this.committedLetters = { wrong: 0, extra: 0, missed: 0 };
        this.attempts = 0;
        this.cleanAttempts = 0;
        // Steno is graded per accepted translation that typed text: the
        // character attempts it added, clean once all of them are credited.
        this.strokeRows = [];
        this.charInput = false;
        // Simple steno is graded per word, once it settles (steno-text-match.js).
        this.wordAttempts = 0;
        this.cleanWords = 0;
        this.inputKind = "steno";
        this.select("");
    }

    select(text, { annotationOnly = false } = {}) {
        this.target = characters(normalizeTarget(text));
        this.annotationOnly = annotationOnly && this.target.length === 0;
        this.typed = [];
        this.comparisons = new Map();
        this.comparison = this.compare(this.typed);
        this.typedAttempts = [];
        this.translationAttempts = new Map(); this.verifiedRewrites = [];
        this.settledWords = new Set();
        this.accepted = false;
        this.creditedChars = new Set();
        this.creditedWordEnds = new Set();
        this.creditedSkippedStarts = new Set();
        this.wordEnds = [];
        for (let i = 0; i < this.target.length; i++) {
            if (this.target[i] !== " " && (i + 1 === this.target.length || this.target[i + 1] === " ")) this.wordEnds.push(i + 1);
        }
    }

    start(now) { if (this.started === null) this.started = now; }

    pause(now) {
        if (this.started !== null && this.finished === null && this.pausedAt === null) this.pausedAt = now;
    }
    unpause(now) {
        if (this.pausedAt === null) return;
        this.pausedMs += Math.max(0, (this.finished ?? now) - this.pausedAt);
        this.pausedAt = null;
    }
    elapsed(now) {
        return this.started === null ? 0 : Math.max(0, (this.finished ?? this.pausedAt ?? now) - this.started - this.pausedMs);
    }

    resume(typed) {
        this.typed = [...typed];
        this.comparison = this.compare(this.typed);
        // Carried text has no new attempt to credit. Retire translation proof
        // when restoring a literal snapshot rather than an accepted raw edit.
        this.typedAttempts = this.typed.map(() => null);
        this.translationAttempts.clear(); this.verifiedRewrites = [];
        this.creditedChars = new Set(this.comparison.cells.flatMap((cell, index) => cell.state === "correct" ? [index] : []));
        this.creditedWordEnds = new Set(this.correctWordEnds);
        this.creditedSkippedStarts = new Set(this.comparison.skipped.map(skip => skip.start));
    }

    compare(typed) {
        const input = Array.isArray(typed) ? typed.join("") : typed;
        const key = `${this.inputKind}:${this.punctuationMode}:${this.allowSkipWords}:${input}`;
        if (this.comparisons.has(key)) return this.comparisons.get(key);
        const value = compareBookText(this.target, input, this.punctuationMode, this.allowSkipWords, this.inputKind);
        if (this.comparisons.size >= 2) this.comparisons.delete(this.comparisons.keys().next().value);
        this.comparisons.set(key, value); return value;
    }
    // A target takes the drawer's editing rules at select and keeps them while
    // it is typed (shared/word-editing.js); the caller selects again to apply a change.
    setEditing(policy) { this.editing = policy; }
    get allowSkipWords() { return this.editing.skipWords; }
    get allowDeleteCorrectWords() { return this.editing.deleteCorrectWords; }
    setInputKind(kind) { this.inputKind = ["qwerty", "steno_text"].includes(kind) ? kind : "steno"; this.comparison = this.compare(this.typed); }
    // Simple steno: each word before `end` is judged once, as it settles; a later
    // fix or rewrite of a settled word does not change its verdict.
    settleWords(end) {
        if (this.inputKind !== "steno_text") return;
        const { cells } = this.comparison;
        this.wordEnds.forEach((wordEnd, i) => {
            const start = i ? this.wordEnds[i - 1] + 1 : 0;
            if (start >= end || this.settledWords.has(start)) return;
            this.settledWords.add(start);
            this.wordAttempts++;
            if (cells.slice(start, wordEnd).every(cell => cell?.state === "correct" && !cell.extra)) this.cleanWords++;
        });
    }
    creditAttempt(attempt) {
        if (!attempt || attempt.credited) return;
        attempt.credited = true;
        this.cleanAttempts++;
    }
    canEdit(value, verifiedUndo = false) {
        // Text up to the last correct word is locked unless Delete correct words is on.
        // Plover's own text is never refused: a refused rewrite leaves Plover out of step.
        if (this.inputKind === "steno_text" || !wordLocked(this.editing, true)) return true;
        const next = characters(value.replace(/[\r\n]/g, " "));
        const correctEnds = this.correctWordEnds, end = correctEnds.at(-1) || 0;
        const boundary = this.comparison.sourceToInput[end] ?? 0;
        if (next.length >= boundary && next.slice(0, boundary).join("") === this.typed.slice(0, boundary).join("")) return true;
        // A skip can be revoked without unlocking unrelated correct words.
        // Ordinary deletion may undo only its following word; a correlated raw
        // Undo may restore a whole multi-word translation's exact prior value.
        if (!this.comparison.skipped.length || next.length >= this.typed.length ||
            next.join("") !== this.typed.slice(0, next.length).join("")) return false;
        const remaining = this.compare(next).skipped;
        const revoked = this.comparison.skipped.filter(skip => !remaining.some(row => row.start === skip.start));
        if (!revoked.length || remaining.some(skip => !this.comparison.skipped.some(row => row.start === skip.start))) return false;
        const first = revoked[0], precedingEnd = correctEnds.findLast(wordEnd => wordEnd <= first.start) || 0;
        if (next.length < (this.comparison.sourceToInput[precedingEnd] ?? 0)) return false;
        return verifiedUndo || revoked.length === 1 && end === this.wordEnds.find(wordEnd => wordEnd > first.end);
    }

    input(value, now, translation = null) {
        this.verifiedRewrites = [];
        if (this.finished !== null || this.accepted || this.pausedAt !== null) return false;
        if (this.expired(now)) return false;
        const previousText = this.typed.join("");
        const next = characters(value.replace(/[\r\n]/g, " "));
        const comparison = this.compare(next);
        if (this.inputKind === "qwerty" && comparison.blocked) return false;
        let prefix = 0, suffix = 0;
        while (prefix < next.length && prefix < this.typed.length && next[prefix] === this.typed[prefix]) prefix++;
        while (suffix < next.length - prefix && suffix < this.typed.length - prefix &&
            next[next.length - 1 - suffix] === this.typed[this.typed.length - 1 - suffix]) suffix++;
        // Only newly entered text starts a run; carried text, empty events and
        // deletion alone leave its timer and word accounting idle.
        if (prefix + suffix < next.length) this.start(now);
        const added = Array.from({ length: next.length - prefix - suffix }, () => ({ credited: false }));
        const attempts = [...this.typedAttempts.slice(0, prefix), ...added,
            ...(suffix ? this.typedAttempts.slice(-suffix) : [])];
        this.attempts += added.length;
        for (let i = prefix; i < next.length - suffix; i++) {
            if (comparison.clean[i]) this.creditAttempt(attempts[i]);
        }
        if (comparison.skipped.some(skip => !this.comparison.skipped.some(old => old.start === skip.start))) for (let i = 0; i < next.length; i++) {
            if ((i < prefix || i >= next.length - suffix) && comparison.clean[i]) this.creditAttempt(attempts[i]);
        }
        this.typedAttempts = attempts;
        this.typed = next;
        this.comparison = comparison;
        this.settleWords(comparison.settled_end ?? 0);
        if (translation?.undo) {
            const undone = this.translationAttempts.get(translation.seq);
            const known = undone?.after === previousText && undone.before === next.join("");
            let remove = false;
            for (const seq of this.translationAttempts.keys()) {
                if (seq === translation.seq) remove = true;
                if (remove) this.translationAttempts.delete(seq);
            }
            if (known) {
                const restored = [...this.translationAttempts.values()].filter(row => row.after === next.join(""));
                const owner = restored.findLast(row => row.outline && undone.outline.startsWith(row.outline + "/")) || restored.at(-1);
                // Undo may reinsert a temporary spelling (happiness -> happy).
                // Its new attempts belong to the restored physical prefix and
                // may be credited once by a subsequent verified continuation.
                if (owner) for (const attempt of added) owner.attempts.add(attempt);
            }
        } else if (translation?.strokeId && translation.seq) {
            const absorbed = (translation.absorbed || []).map(seq => this.translationAttempts.get(seq)).filter(Boolean);
            const ancestors = new Set(absorbed.flatMap(row => [row.seq, ...row.ancestors]));
            // A forward-translated longer dictionary outline proves its own
            // absorbed prefixes, including spelling changes (happy -> happiness).
            // The prefix may be one translation (TER/PHEU) or several separate
            // ones (#HRAOE "Lee", KWRO "o", then TPHARD "Leonard"): the absorbed
            // rows no other absorbed row replaced, in stroke order, must spell
            // the outline's start, and the last of them must be the text just shown.
            // A native edit or standalone retro command is not that evidence.
            const prefix = absorbed.filter(row => !absorbed.some(other => other.ancestors.has(row.seq))).sort((a, b) => a.seq - b.seq);
            const extended = translation.matched && translation.replaced && prefix.length > 0 && prefix.at(-1).after === previousText && prefix.every(row => row.outline) &&
                String(translation.outline || "").startsWith(prefix.map(row => row.outline).join("/") + "/");
            if (extended && comparison.clean.every(Boolean)) for (const seq of ancestors) {
                const row = this.translationAttempts.get(seq);
                if (!row) continue;
                for (const attempt of row.attempts) this.creditAttempt(attempt);
                this.verifiedRewrites.push(seq);
            }
            if (added.length) this.strokeRows.push(added);
            this.translationAttempts.set(translation.seq, { seq: translation.seq,
                before: this.translationAttempts.get(translation.undo_from)?.before ?? previousText,
                after: next.join(""), outline: translation.outline || "", ancestors, attempts: new Set(added) });
            if (this.translationAttempts.size > 256) this.translationAttempts.delete(this.translationAttempts.keys().next().value);
        } else if (previousText !== next.join("")) {
            // Any typed edit, a deletion too, makes the run character-graded,
            // as capture freezes a mixed source with character counters.
            this.translationAttempts.clear();
            this.charInput = true;
        }
        return this.complete;
    }

    get prefix() {
        return this.comparison.prefix;
    }
    get unfinishedWordOffset() {
        return wordAligned(this.inputKind) ? this.comparison.resume_offset : unfinishedBookWord(this.target, this.prefix);
    }
    get complete() { return this.comparison.complete || this.annotationOnly && !this.typed.length; }
    get correctWordEnds() { return this.wordEnds.filter((end, i) => end <= this.prefix &&
        this.comparison.cells.slice(i ? this.wordEnds[i - 1] + 1 : 0, end).every(cell => cell?.state === "correct" && !cell.extra)); }
    get skippedWords() { return this.committedSkippedWords + (this.accepted ? 0 : this.comparison.skipped.filter(skip => !this.creditedSkippedStarts.has(skip.start)).length); }
    get words() { return this.committedWords + (this.accepted ? 0 : this.correctWordEnds.filter(end => !this.creditedWordEnds.has(end)).length); }
    // WPM, as Monkeytype's correctWord: letters of fully correct words with their
    // following space, plus the correct start of an unfinished word.
    get correctChars() {
        if (this.accepted) return this.committedChars;
        const { cells } = this.comparison, clean = cell => cell?.state === "correct" && !cell.extra;
        let total = this.committedChars;
        this.wordEnds.forEach((end, i) => {
            const start = i ? this.wordEnds[i - 1] + 1 : 0, word = cells.slice(start, end);
            if (!word.every(clean)) return;
            for (let at = start; at < start + word.length; at++) if (!this.creditedChars.has(at)) total++;
            if (word.length === end - start && this.target[end] === " " && clean(cells[end]) && !this.creditedChars.has(end)) total++;
        });
        return total;
    }
    get allCorrectChars() { return this.committedAllCorrect + (this.accepted ? 0 : this.comparison.cells.filter((cell, i) => cell.state === "correct" && !this.creditedChars.has(i)).length); }
    // Monkeytype's Raw: the final text, right or wrong. Deleted text drops out.
    get finalChars() { const { wrong, extra } = this.letters; return this.allCorrectChars + wrong + extra; }

    // What became of the letters, like Monkeytype's character counts. Accuracy
    // keeps its own attempt counters; a corrected letter is not wrong here.
    get letters() {
        const total = { ...this.committedLetters };
        if (this.accepted) return total;
        const { cells, extras } = this.comparison;
        cells.forEach((cell, index) => {
            if (cell.state === "skipped") total.missed++;
            else if (cell.state === "wrong") total[index < this.target.length ? "wrong" : "extra"]++;
        });
        for (const extra of extras || []) total.extra += characters(extra.text).length;
        return total;
    }
    // A later verified rewrite can still credit a stroke (un -> unhappiness).
    get strokeAttempts() { return this.strokeRows.length; }
    get cleanStrokes() { return this.strokeRows.filter(row => row.every(attempt => attempt.credited)).length; }
    // One wrong stroke costs one attempt, however long its wrong output is.
    // Typed QWERTY text keeps the whole run per character; simple steno counts words.
    get accuracyBasis() {
        if (this.inputKind === "steno_text") return "word";
        return this.strokeRows.length && !this.charInput ? "stroke" : "character";
    }
    get accuracyAttempts() { return { stroke: this.strokeAttempts, word: this.wordAttempts }[this.accuracyBasis] ?? this.attempts; }
    get accuracyCorrect() { return { stroke: this.cleanStrokes, word: this.cleanWords }[this.accuracyBasis] ?? this.cleanAttempts; }

    acceptSentence() {
        if (this.accepted || !this.complete) return false;
        this.settleWords(this.target.length);
        this.committedWords = this.words;
        this.committedChars = this.correctChars;
        this.committedAllCorrect = this.allCorrectChars;
        this.committedSkippedWords = this.skippedWords;
        this.committedLetters = this.letters;
        this.accepted = true;
        return true;
    }

    expired(now) {
        if (this.mode === "time" && this.started !== null && this.elapsed(now) >= this.limit) this.finish(this.started + this.pausedMs + this.limit);
        return this.finished !== null;
    }
    setMode(mode, duration, now) {
        this.mode = mode === "chunk" ? "chunk" : duration === null ? "unlimited" : "time";
        this.limit = this.mode === "time" ? duration : null;
        // A changed setting cannot erase already accepted input/time. If the
        // new deadline has passed, stop at the real current active position.
        if (this.mode === "time" && this.started !== null && this.elapsed(now) >= duration) this.finish(now);
    }
    finish(now) {
        if (this.finished !== null) return;
        this.finished = Math.min(now, this.pausedAt ?? now);
        // The words written before the open one are final now.
        if (!this.accepted) this.settleWords(this.comparison.complete ? this.target.length : this.comparison.resume_offset ?? 0);
    }

    summary(now) {
        const elapsed = this.elapsed(now);
        return { mode: this.mode, words: this.words, elapsed_ms: elapsed,
            ...(this.skippedWords ? { skipped_words: this.skippedWords } : {}),
            wpm: wpm(this.correctChars, elapsed),
            accuracy_basis: this.accuracyBasis,
            accuracy: accuracy(this.accuracyCorrect, this.accuracyAttempts) };
    }
}
