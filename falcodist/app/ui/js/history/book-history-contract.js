import { accuracy, wpm } from "../shared/run-metrics.js";

// C11.1: a pure summary boundary. No save queue, journal, replay or Reader calls.
export const BOOK_HISTORY_VERSION = 1;
export const BOOK_HISTORY_MAX_BYTES = 64 * 1024;
export const BOOK_HISTORY_FIELDS = Object.freeze(["id", "timestamp",
    "source", "outcome", "mode", "time_limit_ms", "input_mode", "theory", "wpm", "raw", "accuracy", "consistency", "elapsed_ms",
    "words_count", "stroke_count", "error_count", "undo_count", "error_chars", "extra_chars", "missed_chars",
    "interval_avg_ms", "interval_sd_ms", "interval_count", "idle_ms", "restart_count", "incomplete_ms", "hint_count", "raw_flag",
    "lessonTitle", "groupName", "book"]);
const BOOK_FIELDS = ["version", "metric_version", "book_id", "chapter_start", "chapter_end", "cross_chapter",
    "finish_reason", "correct_chars", "attempts", "correct_attempts", "settings_changed", "settings"];
const EDITING_FIELDS = ["auto_enter", "allow_delete_correct_words", "allow_skip_words"];
const SETTINGS_FIELDS = ["chunk", "time_cut_mode", "kokoro_enabled", "media_enabled", "punctuation_mode", ...EDITING_FIELDS];
// stopped_early: stopped before its time or chunk target, saved past the History
// cut-off and marked with the shared "stopped" tag. manual_stop: Ctrl+Enter on
// Unlimited, which has no target, so it is that run's finish.
const REASONS = ["time_limit", "chunk_end", "manual_stop", "book_end", "stopped_early"];
const PRESETS = ["short", "medium", "long", "thicc"];
const MAX_TIMESTAMP = 253402300799999;

function requireValue(condition, message) { if (!condition) throw new TypeError(`Book history: ${message}`); }
function record(value, fields, label) {
    requireValue(value && typeof value === "object" && !Array.isArray(value) &&
        Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key)), `${label} fields differ from version 1`);
}
function integer(value, min = 0, max = Number.MAX_SAFE_INTEGER) { return Number.isSafeInteger(value) && value >= min && value <= max; }
function number(value, min = 0, max = Infinity) { return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max; }
function string(value, min, max) {
    return typeof value === "string" && !/[\uD800-\uDFFF]/u.test(value) && [...value].length >= min && [...value].length <= max;
}
function freeze(value) {
    if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
    return value;
}
// Unicode-mode matching repairs only lone surrogates, preserving valid pairs.
const label = (value, max) => typeof value === "string" ? [...value.replace(/[\uD800-\uDFFF]/gu, "\uFFFD").normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/gu, " ").trim()].slice(0, max).join("") : "";

export function bookHistoryTitle({ title, filename } = {}) {
    return label(title, 512) || label(String(filename || "").replace(/\\/g, "/").split("/").at(-1), 512) || "Untitled book";
}
export function bookHistoryChapter(chapter = {}) {
    return label(chapter.title, 256) || (integer(chapter.index) ? `Chapter ${chapter.index + 1}` : "No chapter");
}
export function isBookHistoryOutcomeEligible(outcome) {
    return !!outcome && outcome.acknowledged === true && outcome.has_work === true &&
        number(outcome.elapsed_ms, Number.MIN_VALUE) && REASONS.includes(outcome.reason);
}

export function bookHistoryElapsedMs(elapsed) {
    requireValue(number(elapsed, Number.MIN_VALUE) && elapsed <= Number.MAX_SAFE_INTEGER, "invalid active elapsed time");
    return Math.max(1, Math.round(elapsed));
}

const validTextBasis = (block, summary) => !Object.hasOwn(block, "accuracy_basis") ||
    block.accuracy_basis === "stroke" && summary.input_mode === "steno" && !summary.raw_flag ||
    block.accuracy_basis === "word" && summary.input_mode === "steno" && summary.raw_flag === "NRS";

// Strict at every nested boundary: adding recordings/paths to a caller's object
// cannot make them durable through this adapter. Backend uses the same v1 shape.
export function validateBookHistorySummary(summary) {
    record(summary, BOOK_HISTORY_FIELDS, "summary");
    const b = summary.book, s = b?.settings;
    record(b, [...BOOK_FIELDS, ...(b && Object.hasOwn(b, "skipped_words") ? ["skipped_words"] : []),
        ...(b && Object.hasOwn(b, "accuracy_basis") ? ["accuracy_basis"] : [])], "book");
    record(s, SETTINGS_FIELDS, "settings");
    requireValue(EDITING_FIELDS.every(key => typeof s[key] === "boolean"), "invalid editing policy");
    requireValue(!Object.hasOwn(b, "skipped_words") || integer(b.skipped_words), "invalid skipped word count");
    // Absent means per character; steno-only runs count accepted strokes, simple
    // steno (no raw strokes) its settled words.
    requireValue(validTextBasis(b, summary), "invalid accuracy basis");
    requireValue(["strict", "auto"].includes(s.punctuation_mode), "invalid punctuation policy");
    requireValue(typeof summary.id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(summary.id), "invalid run ID");
    requireValue(integer(summary.timestamp, 0, MAX_TIMESTAMP), "invalid wall dates");
    requireValue(summary.source === "book" && summary.outcome === "completed" && b.version === 1 && b.metric_version === 1, "invalid source/version/outcome");
    requireValue(["time", "unlimited", "chunk"].includes(summary.mode), "invalid Book mode");
    requireValue(summary.mode !== "time" ? summary.time_limit_ms === null : integer(summary.time_limit_ms, 1, 599940000), "invalid time limit");
    requireValue(REASONS.includes(b.finish_reason) && !(summary.mode !== "time" && b.finish_reason === "time_limit") &&
        !(summary.mode !== "chunk" && b.finish_reason === "chunk_end") && !(summary.mode !== "unlimited" && b.finish_reason === "manual_stop") &&
        !(summary.mode === "unlimited" && b.finish_reason === "stopped_early"), "invalid finish reason");
    requireValue(["qwerty", "steno"].includes(summary.input_mode) && string(summary.theory, 0, 100), "invalid input identity");
    requireValue(summary.raw_flag === null || summary.raw_flag === "NRS" && summary.input_mode === "steno", "invalid raw stroke flag");
    requireValue(summary.input_mode === "steno" || !summary.theory && [summary.stroke_count, summary.undo_count, summary.hint_count].every(value => value === null), "a QWERTY run has no steno measurements");
    requireValue(!summary.raw_flag || ["consistency", "stroke_count", "error_count", "error_chars", "extra_chars", "missed_chars", "interval_avg_ms", "interval_sd_ms", "interval_count", "idle_ms"].every(key => summary[key] === null), "a no-raw-stroke run cannot save raw-only measurements");
    requireValue(number(summary.wpm) && number(summary.accuracy, 0, 100) && integer(summary.elapsed_ms, 1) && integer(summary.words_count), "invalid aggregate metrics");
    requireValue(summary.consistency === null || number(summary.consistency, 0, 100), "invalid consistency");
    requireValue((summary.raw === null || number(summary.raw)) && ["interval_avg_ms", "interval_sd_ms"].every(key => summary[key] === null || number(summary[key])) &&
        ["stroke_count", "undo_count", "error_count", "error_chars", "extra_chars", "missed_chars", "interval_count", "idle_ms", "restart_count", "incomplete_ms", "hint_count"].every(key => summary[key] === null || integer(summary[key])), "invalid summary counters");
    requireValue(summary.mode !== "time" || summary.elapsed_ms <= summary.time_limit_ms ||
        b.settings_changed === true && b.finish_reason === "time_limit", "elapsed exceeds unchanged finite limit");
    requireValue(string(summary.lessonTitle, 1, 512) && string(summary.groupName, 1, 516), "invalid labels");
    requireValue(string(b.book_id, 1, 200) && !/[\/\\:\u0000-\u001f\u007f]/.test(b.book_id) && ![".", ".."].includes(b.book_id), "expected opaque book ID, not a path");
    requireValue(string(b.chapter_start, 1, 256) && string(b.chapter_end, 1, 256) && typeof b.cross_chapter === "boolean", "invalid chapters");
    requireValue(b.cross_chapter || b.chapter_start === b.chapter_end, "single chapter labels differ");
    requireValue(summary.groupName === (b.cross_chapter ? `${b.chapter_start} → ${b.chapter_end}` : b.chapter_start), "chapter range label differs");
    requireValue(integer(b.correct_chars) && integer(b.attempts, 1) && integer(b.correct_attempts, 0, b.attempts) && typeof b.settings_changed === "boolean", "invalid aggregate counts");
    requireValue(PRESETS.includes(s.chunk) && ["loop", "word", "skip"].includes(s.time_cut_mode) &&
        typeof s.kokoro_enabled === "boolean" && typeof s.media_enabled === "boolean", "invalid practice settings");
    requireValue(new TextEncoder().encode(JSON.stringify(summary)).length <= BOOK_HISTORY_MAX_BYTES, "summary exceeds 64 KiB");
    return summary;
}

// C11.2 will supply these independently frozen aggregates and labels
// before clearing a run. An ineligible outcome never becomes a pending save.
export function buildBookHistorySummary(outcome, context) {
    if (!isBookHistoryOutcomeEligible(outcome) || outcome.eligible !== true) return null;
    const { timestamp,
        identity, input_mode, theory = "", time_limit_ms, settings, settings_changed = false, counts, raw_flag = null, cadence = {} } = context;
    const first = identity.chapter_start || {}, last = identity.chapter_end || first;
    let start = bookHistoryChapter(first), end = bookHistoryChapter(last);
    const cross = typeof identity.cross_chapter === "boolean" ? identity.cross_chapter :
        integer(first.index) && integer(last.index) ? first.index !== last.index : start !== end;
    // Later HTML may fill in a missing title for the same logical chapter.
    // Prefer available metadata without inventing a chapter crossing.
    if (!cross) start = end = label(first.title, 256) || label(last.title, 256) || bookHistoryChapter(integer(first.index) ? first : last);
    const summary = { id: outcome.id, timestamp,
        source: "book", outcome: "completed", mode: outcome.mode, time_limit_ms,
        // The frozen counters are the one authority: the percentage is their
        // ratio, in the same unit (strokes or characters) as the saved counts.
        input_mode, theory, wpm: outcome.wpm, accuracy: counts.attempts > 0 ? accuracy(counts.correct_attempts, counts.attempts) : outcome.accuracy,
        consistency: context.consistency ?? null,
        // Raw: all stroke output on Steno; the final text on QWERTY and NRS, as Monkeytype.
        raw: Number.isSafeInteger(counts.typed_chars) ? wpm(counts.typed_chars, bookHistoryElapsedMs(outcome.elapsed_ms)) : null,
        // Missing evidence stays null: no raw stream is not zero strokes.
        // Steno: wrong strokes, as Practice's; QWERTY: failed characters.
        stroke_count: counts.stroke_count ?? null, error_count: raw_flag ? null : counts.failed_attempts,
        undo_count: counts.undo_count ?? null, error_chars: counts.error_chars ?? null, extra_chars: counts.extra_chars ?? null, missed_chars: counts.missed_chars ?? null,
        interval_avg_ms: cadence.interval_avg_ms ?? null, interval_sd_ms: cadence.interval_sd_ms ?? null, interval_count: cadence.interval_count ?? null, idle_ms: cadence.idle_ms ?? null,
        restart_count: counts.restart_count ?? 0, incomplete_ms: counts.incomplete_ms ?? 0, hint_count: counts.hint_count ?? null,
        raw_flag,
        // Words passed, correct or skipped, as Practice counts them against a Words target.
        elapsed_ms: bookHistoryElapsedMs(outcome.elapsed_ms), words_count: outcome.words + (counts.skipped_words || 0),
        lessonTitle: bookHistoryTitle(identity), groupName: cross ? `${start} → ${end}` : start,
        book: { version: BOOK_HISTORY_VERSION, metric_version: 1, book_id: identity.book_id,
            chapter_start: start, chapter_end: end, cross_chapter: cross, finish_reason: outcome.reason,
            correct_chars: counts.correct_chars, attempts: counts.attempts, correct_attempts: counts.correct_attempts,
            ...(counts.skipped_words ? { skipped_words: counts.skipped_words } : {}),
            ...(["stroke", "word"].includes(counts.accuracy_basis) ? { accuracy_basis: counts.accuracy_basis } : {}),
            settings_changed, settings: Object.fromEntries(SETTINGS_FIELDS.map(key => [key, settings[key]])) } };
    validateBookHistorySummary(summary);
    return freeze(summary);
}

// ---- English on QWERTY: the same text run as Book's, over random pool words ----
// Its summary has Book's top-level fields with `pool`, and an `english` block in
// place of `book`. History files it as activity English (2) in the QWERTY store.
export const ENGLISH_HISTORY_FIELDS = Object.freeze([...BOOK_HISTORY_FIELDS.filter(key => key !== "book"), "pool", "english"]);
const ENGLISH_FIELDS = ["version", "metric_version", "finish_reason", "target_words", "correct_chars", "attempts", "correct_attempts", "settings_changed", "settings"];
const ENGLISH_SETTINGS = ["punctuation_mode", "allow_skip_words"];
const ENGLISH_POOLS = ["500", "1k", "5k", "10k", "25k", "50k", "60k", "310k"];
const ENGLISH_REASONS = ["time_limit", "words_end", "stopped_early"];

/** A Book-shaped text run: a Book summary, or English in Book's engine (QWERTY or simple steno). */
// Only a Drill keeps its graph and replay. English on Steno saves its summary alone, as Book.
// No source is a lesson, as the server reads it.
export function keepsRunDetail(summary) {
    return ["curriculum", "custom", "reader"].includes(summary?.source ?? "curriculum");
}
export function isTextRunSummary(summary) {
    return summary?.source === "book" || summary?.source === "english" && !!summary?.english && typeof summary.english === "object";
}
export function validateTextRunSummary(summary) {
    return summary?.source === "english" ? validateEnglishHistorySummary(summary) : validateBookHistorySummary(summary);
}

export function validateEnglishHistorySummary(summary) {
    record(summary, ENGLISH_HISTORY_FIELDS, "summary");
    const e = summary.english, s = e?.settings;
    record(e, [...ENGLISH_FIELDS, ...["skipped_words", "accuracy_basis"].filter(key => e && Object.hasOwn(e, key))], "english");
    record(s, ENGLISH_SETTINGS, "settings");
    requireValue(typeof s.allow_skip_words === "boolean" && ["strict", "auto"].includes(s.punctuation_mode), "invalid English settings");
    requireValue(typeof summary.id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(summary.id), "invalid run ID");
    requireValue(integer(summary.timestamp, 0, MAX_TIMESTAMP), "invalid wall dates");
    requireValue(summary.source === "english" && summary.outcome === "completed" && e.version === 1 && e.metric_version === 1, "invalid source/version/outcome");
    requireValue(ENGLISH_POOLS.includes(summary.pool), "invalid English pool");
    // QWERTY, or simple steno: Plover's own text with no raw strokes (NRS), graded by settled word.
    const simple = summary.input_mode === "steno";
    requireValue((simple ? summary.raw_flag === "NRS" && string(summary.theory, 0, 100) :
        summary.input_mode === "qwerty" && summary.theory === "" && summary.raw_flag === null) &&
        [summary.stroke_count, summary.undo_count, summary.hint_count].every(value => value === null), "an English text run is QWERTY or simple steno");
    requireValue(!Object.hasOwn(e, "accuracy_basis") || simple && e.accuracy_basis === "word", "invalid accuracy basis");
    requireValue(!simple || ["consistency", "error_chars", "extra_chars", "missed_chars", "interval_avg_ms", "interval_sd_ms", "interval_count", "idle_ms"].every(key => summary[key] === null), "a no-raw-stroke run cannot save raw-only measurements");
    requireValue(["time", "words"].includes(summary.mode) && ENGLISH_REASONS.includes(e.finish_reason), "invalid English mode");
    requireValue(summary.mode === "time" ? integer(summary.time_limit_ms, 1, 599940000) && e.target_words === null :
        summary.time_limit_ms === null && integer(e.target_words, 1) && e.finish_reason !== "time_limit", "invalid English limit");
    requireValue(number(summary.wpm) && number(summary.accuracy, 0, 100) && integer(summary.elapsed_ms, 1) && integer(summary.words_count), "invalid aggregate metrics");
    requireValue(summary.consistency === null || number(summary.consistency, 0, 100), "invalid consistency");
    requireValue((summary.raw === null || number(summary.raw)) && ["interval_avg_ms", "interval_sd_ms"].every(key => summary[key] === null || number(summary[key])) &&
        ["error_count", "error_chars", "extra_chars", "missed_chars", "interval_count", "idle_ms", "restart_count", "incomplete_ms"].every(key => summary[key] === null || integer(summary[key])), "invalid summary counters");
    requireValue(summary.mode !== "time" || summary.elapsed_ms <= summary.time_limit_ms, "elapsed exceeds the time limit");
    requireValue(summary.lessonTitle === `English ${summary.pool}` && summary.groupName === "", "invalid labels");
    requireValue(integer(e.correct_chars) && integer(e.attempts, 1) && integer(e.correct_attempts, 0, e.attempts) &&
        (!Object.hasOwn(e, "skipped_words") || integer(e.skipped_words)) && e.settings_changed === false, "invalid aggregate counts");
    requireValue(new TextEncoder().encode(JSON.stringify(summary)).length <= BOOK_HISTORY_MAX_BYTES, "summary exceeds 64 KiB");
    return summary;
}

// outcome: the run's frozen end (reason words_end, time_limit or stopped_early);
// context: BookRunCapture's frozen context; run: { pool, target_words }.
export function buildEnglishHistorySummary(outcome, context, { pool, target_words = null }) {
    if (!outcome || outcome.acknowledged !== true || outcome.has_work !== true || !ENGLISH_REASONS.includes(outcome.reason)) return null;
    const { timestamp, time_limit_ms, settings = {}, counts, cadence = {} } = context;
    const simple = context.input_mode === "steno";
    const summary = { id: outcome.id, timestamp,
        source: "english", outcome: "completed", mode: outcome.mode, time_limit_ms: outcome.mode === "time" ? time_limit_ms : null,
        input_mode: simple ? "steno" : "qwerty", theory: simple ? context.theory || "" : "", wpm: outcome.wpm,
        accuracy: counts.attempts > 0 ? accuracy(counts.correct_attempts, counts.attempts) : outcome.accuracy,
        consistency: context.consistency ?? null,
        raw: Number.isSafeInteger(counts.typed_chars) ? wpm(counts.typed_chars, bookHistoryElapsedMs(outcome.elapsed_ms)) : null,
        stroke_count: null, error_count: simple ? null : Math.max(0, counts.attempts - counts.correct_attempts), undo_count: null,
        error_chars: counts.error_chars ?? null, extra_chars: counts.extra_chars ?? null, missed_chars: counts.missed_chars ?? null,
        interval_avg_ms: cadence.interval_avg_ms ?? null, interval_sd_ms: cadence.interval_sd_ms ?? null, interval_count: cadence.interval_count ?? null, idle_ms: cadence.idle_ms ?? null,
        restart_count: counts.restart_count ?? 0, incomplete_ms: counts.incomplete_ms ?? 0, hint_count: null,
        raw_flag: simple ? "NRS" : null,
        elapsed_ms: bookHistoryElapsedMs(outcome.elapsed_ms), words_count: outcome.words + (counts.skipped_words || 0),
        lessonTitle: `English ${pool}`, groupName: "", pool,
        english: { version: 1, metric_version: 1, finish_reason: outcome.reason, target_words: outcome.mode === "words" ? target_words : null,
            correct_chars: counts.correct_chars, attempts: counts.attempts, correct_attempts: counts.correct_attempts,
            ...(counts.skipped_words ? { skipped_words: counts.skipped_words } : {}),
            ...(simple && counts.accuracy_basis === "word" ? { accuracy_basis: "word" } : {}),
            settings_changed: false, settings: Object.fromEntries(ENGLISH_SETTINGS.map(key => [key, settings[key]])) } };
    validateEnglishHistorySummary(summary);
    return freeze(summary);
}

