import { characters } from "../book-typing-run.js";
import { buildBookHistorySummary } from "../../history/book-history-contract.js";
import { bookEventSource } from "../book-input-source.js";
import { compareBookText } from "../feedback/book-word-match.js";
import { observeCadence, cadenceConsistency, cadenceStats, newCadence, newKeyRate, advanceKeyRate, observeKeyRate } from "../../shared/run-metrics.js";
import { StenoRhythm } from "../../graph/steno-rhythm.js";

export const BOOK_PREVIEW_LIMITS = Object.freeze({ bytes: 8 * 1024 * 1024, events: 30000, targets: 512, targetBytes: 64 * 1024 });
const copy = value => structuredClone(value);
export function freezeBookValue(value) {
    if (value && typeof value === "object") { Object.values(value).forEach(freezeBookValue); Object.freeze(value); }
    return value;
}
const encodedSize = value => new TextEncoder().encode(JSON.stringify(value)).length;
const CADENCE_SEEN_LIMIT = 256;
// Steno mistakes are wrong strokes whatever the accuracy unit, so the graph's
// marks add up to error_count; a run without graded strokes counts characters.
const failedAttempts = run => run.accuracyAttempts - run.accuracyCorrect;
// Preview-only counters for the graph. Durable summary fields stay unchanged.
const graphMetrics = (run, now, capture) => {
    const source = capture.sources.size === 1 ? capture.sources.values().next().value : "unknown";
    return { ...run.summary(now), correct_chars: run.correctChars, attempts: run.attempts, failed_attempts: failedAttempts(run),
        final_chars: run.finalChars, output_chars: source === "steno" && capture.stenoReliable ? capture.stenoOutput : null,
        typed_keys: source === "qwerty" && capture.qwertyReliable ? capture.typedKeys : null };
};
// An edit stores only its change, not the whole typed text before and after:
// a paragraph typed one key at a time would otherwise store its text again on
// every key. Readers rebuild the full texts in journal order (applyBookEdit).
export function bookEditChange(before, after) {
    let at = 0, end = 0;
    while (at < before.length && at < after.length && before[at] === after[at]) at++;
    while (end < before.length - at && end < after.length - at && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
    return { at, remove: before.length - at - end, insert: after.slice(at, after.length - end) };
}
/** Rebuild one edit's full texts. `texts` holds each target's current text and
 * is advanced; call it for every edit, in journal order. */
export function applyBookEdit(texts, event) {
    const before = event.rebase ?? texts.get(event.target_id) ?? "";
    const { at, remove, insert } = event.change;
    const after = before.slice(0, at) + insert + before.slice(at + remove);
    texts.set(event.target_id, after);
    return { before, after };
}
const detailOf = detail => Object.fromEntries(["strokeId", "seq", "outline", "word", "source", "undo", "silent", "pending", "matched", "replaced", "absorbed", "rawKeys", "tape"]
    .filter(key => detail?.[key] !== undefined).map(key => [key, copy(detail[key])]));

// Transferrable RAM ownership. Nothing in this object can enter a JSON save or
// checkpoint accidentally. A retired result also invalidates retained handles.
export class BookPreviewBuffer {
    constructor(runId, limits = {}) {
        this.run_id = runId; this.limits = { ...BOOK_PREVIEW_LIMITS, ...limits };
        this.events = []; this.targets = []; this.bytes = 0; this.duration_ms = 0;
        this.through_ms = 0; this.partial = false; this.reason = ""; this.released = false; this.sealed = false;
        this.serial = 0; this.inputGeneration = 0; this.strokes = new Map(); this.translations = new Map(); this.seen = new Set();
        this.feedbackOwners = new Map(); this.input_mode = "unknown"; this.texts = new Map(); this.carets = new Map();
        this.releaseListeners = new Set();
    }
    toJSON() { throw new TypeError("Book preview is RAM-only"); }
    limit(reason) { this.partial = true; this.reason ||= reason; }
    add(value, target = false) {
        if (this.partial || this.sealed || this.released) return null;
        const size = encodedSize(value);
        if (this.bytes + size > this.limits.bytes || this.events.length >= this.limits.events ||
            target && (size > this.limits.targetBytes || this.targets.length >= this.limits.targets)) {
            this.limit(target ? "content_limit" : "event_limit"); return null;
        }
        this.bytes += size;
        if (target) this.targets.push(freezeBookValue(value));
        else { this.events.push(freezeBookValue(value)); this.through_ms = value.t; }
        return value;
    }
    event(type, t, fields = {}) {
        return this.add({ ...fields, id: ++this.serial, type,
            t: Math.max(this.through_ms, Math.max(0, t)) });
    }
    select(target, t, fragment) {
        if (this.partial || this.sealed || this.released) return;
        if (encodedSize(target) > this.limits.targetBytes) { this.limit("content_limit"); return; }
        let content = null;
        try { content = fragment?.(); } catch { /* A missing optional preview never blocks typing. */ }
        // An oversized layout falls back to plain text for this paragraph only.
        if (content && encodedSize({ ...target, fragment: content }) > this.limits.targetBytes) content = null;
        const captured = this.add({ ...copy(target), fragment: content, content_limited: !content }, true);
        if (captured) this.event("target", t, { target_id: captured.id });
    }
    observe(event, targetId, t, metrics) {
        if (this.partial || this.sealed || this.released) return;
        const target = this.targets.find(item => item.id === targetId); if (!target) return;
        if ((event.before?.length || 0) + (event.after?.length || 0) > this.limits.targetBytes) { this.limit("event_limit"); return; }
        const detail = detailOf(event.detail);
        const feedback = event.feedback?.target_id === targetId ? copy(event.feedback) : null;
        const ownFeedback = recorded => {
            if (!recorded) return;
            if (feedback) this.feedbackOwners.set(targetId, { revision: feedback.revision,
                generation: this.inputGeneration, signature: JSON.stringify(feedback) });
            else this.feedbackOwners.delete(targetId);
        };
        if (event.kind === "stroke") {
            const key = detail.strokeId ? `stroke:${detail.strokeId}` : detail.seq ? `raw-seq:${detail.seq}` : null;
            if (key && this.seen.has(key)) return;
            const raw = this.event("stroke", t, { target_id: targetId, input_generation: this.inputGeneration, detail, feedback, metrics: { ...metrics },
                ...(Number.isFinite(event.physical_at_ms) ? { physical_at_ms: event.physical_at_ms } : {}) });
            if (!raw) return;
            ownFeedback(raw);
            if (key) this.seen.add(key);
            if (detail.strokeId) this.strokes.set(detail.strokeId, raw);
            if (detail.seq) this.translations.set(detail.seq, { target_id: targetId, generation: this.inputGeneration, stroke_ids: [raw.id] });
            return;
        }
        const key = detail.undo ? `undo:${detail.strokeId || detail.seq}` : detail.seq ? `text:${detail.seq}` : null;
        if (key && this.seen.has(key)) return;
        if (event.source !== "steno" && event.before !== event.after) this.inputGeneration++;
        const linked = new Set();
        const raw = this.strokes.get(detail.strokeId);
        const matchingRaw = raw?.target_id === targetId && raw.input_generation === this.inputGeneration;
        if (matchingRaw) linked.add(raw.id);
        for (const seq of [detail.seq, ...(detail.absorbed || [])]) {
            const prior = this.translations.get(seq);
            if (prior?.target_id === targetId && prior.generation === this.inputGeneration) prior.stroke_ids.forEach(id => linked.add(id));
        }
        const policy = target.settings?.punctuation_mode || "strict", source = characters(target.text).slice(target.offset);
        const inputKind = event.input_kind || "steno";
        const before = compareBookText(source, event.before || "", policy, target.settings?.allow_skip_words === true, inputKind).projected;
        const comparison = compareBookText(source, event.after || "", policy, target.settings?.allow_skip_words === true, inputKind);
        const after = comparison.projected;
        let literalStart = 0;
        while (literalStart < (event.before || "").length && (event.before || "")[literalStart] === (event.after || "")[literalStart]) literalStart++;
        let start = 0, suffix = 0;
        while (start < before.length && start < after.length && before[start] === after[start]) start++;
        while (suffix < before.length - start && suffix < after.length - start && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix++;
        for (const extra of comparison.extras || []) start = Math.min(start, Math.max(0, extra.at - 1));
        const beforeText = event.before || "", afterText = event.after || "";
        const edit = this.event("edit", t, { target_id: targetId, change: bookEditChange(beforeText, afterText),
            ...(beforeText === (this.texts.get(targetId) ?? "") ? {} : { rebase: beforeText }),
            ...(matchingRaw && event.verified_rewrites?.length ? { verified_rewrites: [...event.verified_rewrites] } : {}),
            ...(event.source === "steno" && comparison.skip_pending.length ? { skip_pending: comparison.skip_pending.map(skip => target.offset + skip.anchor) } : {}),
            ...(comparison.skipped.length ? { raw_word_start: target.offset + (comparison.inputToSource[characters((event.after || "").slice(0, literalStart)).length] ?? 0) } : {}),
            attempt_id: `${this.run_id}:${this.serial + 1}`, canonical_start: target.offset + start, canonical_end: target.offset + after.length - suffix,
            start, old_end: before.length - suffix, new_end: after.length - suffix, source: event.source || "unknown",
            input_type: event.inputType || "", input_kind: inputKind, composition: !!event.composition, detail,
            ...(event.key_receipt ? { key_receipt: copy(event.key_receipt) } : {}),
            stroke_ids: [...linked].sort((a, b) => a - b), raw_event_id: matchingRaw ? raw.id : null,
            association: linked.size ? "linked" : "unknown", feedback, metrics: { ...metrics } });
        if (!edit) return;
        this.texts.set(targetId, afterText);
        ownFeedback(edit);
        if (key) this.seen.add(key);
        if (detail.seq && !detail.undo) this.translations.set(detail.seq, { target_id: targetId, generation: this.inputGeneration, stroke_ids: [...linked] });
    }
    // The caret the live tape stamped for a stroke ("through|out"), once per change.
    caret(strokeId, caret, targetId, t) {
        if (this.partial || this.sealed || this.released || !strokeId || !caret || this.carets.get(strokeId) === caret) return;
        if (this.event("caret", t, { target_id: targetId, stroke_id: strokeId, caret })) this.carets.set(strokeId, caret);
    }
    feedback(snapshot, targetId, t) {
        const owner = this.feedbackOwners.get(targetId);
        if (!snapshot || !owner || snapshot.target_id !== targetId || owner.revision !== snapshot.revision ||
            owner.generation !== this.inputGeneration) return false;
        const signature = JSON.stringify(snapshot);
        if (signature === owner.signature) return false;
        const recorded = this.event("feedback", t, { target_id: targetId, feedback: copy(snapshot) });
        if (!recorded) return false;
        owner.signature = signature;
        return true;
    }
    seal(duration) {
        if (this.sealed || this.released) return this;
        this.duration_ms = duration; this.through_ms = Math.min(duration, this.partial ? this.through_ms : duration);
        Object.freeze(this.events); Object.freeze(this.targets);
        this.sealed = true; this.strokes.clear(); this.translations.clear(); this.seen.clear(); this.feedbackOwners.clear(); this.texts.clear(); this.carets.clear();
        return this;
    }
    onRelease(listener) {
        if (this.released) { listener(); return () => {}; }
        this.releaseListeners.add(listener);
        return () => this.releaseListeners.delete(listener);
    }
    release() {
        if (this.released) return;
        this.released = true; this.events = []; this.targets = []; this.bytes = 0;
        this.strokes.clear(); this.translations.clear(); this.seen.clear(); this.feedbackOwners.clear(); this.texts.clear(); this.carets.clear();
        const listeners = [...this.releaseListeners]; this.releaseListeners.clear();
        for (const listener of listeners) listener();
    }
}

// Summary aggregates live independently of the capped preview. Active clock
// samples use C10 elapsed time; physical cadence retains its own receipt times.
// This instance owns exactly one run, without introducing a lesson timer.
export class BookRunCapture {
    constructor(id, limits) {
        this.id = id; this.preview = new BookPreviewBuffer(id, limits); this.elapsed = 0;
        this.sources = new Set(); this.settingsChanged = false; this.lastSample = 0;
        this.first = null; this.last = null; this.current = null;
        // QWERTY rhythm is key to key; steno's is stroke to stroke, in its own module.
        this.cadences = { qwerty: newCadence() }; this.cadenceSeen = new Set(); this.rhythm = new StenoRhythm();
        this.qwertyReliable = true; this.qwertyOrigin = null; this.qwertyRate = newKeyRate();
        // Typed characters with a physical key, wrong ones included: the graph's Burst.
        this.typedKeys = 0;
        // False once steno text arrives without a linked physical stroke.
        this.stenoReliable = true;
        // Text the strokes produced, wrong or later undone included. A rewrite adds only its new part.
        this.stenoOutput = 0;
        // Summary counters: physical steno chords and Undo translations, once each.
        this.strokeCount = 0; this.undoCount = 0; this.counted = new Set();
        this.hinted = new Set(); this.discarded = { count: 0, ms: 0 };
        this.graphSamples = []; this.lastFailed = 0;
    }
    // A word whose Helper suggestion became visible counts once, whichever outline it showed.
    noteHint(wordKey) { this.hinted.add(wordKey); }
    // One point a second, halved when long, so the summary never needs the preview.
    sampleGraph(run, now, source) {
        const failed = failedAttempts(run);
        this.graphSamples.push({ t: run.elapsed(now), wpm: run.summary(now).wpm, errors: Math.max(0, failed - this.lastFailed) });
        // A later credit removes its newest mark, so the marks always add up to the saved count.
        let credited = this.lastFailed - failed;
        for (let i = this.graphSamples.length - 1; credited > 0 && i >= 0; i--) {
            const removed = Math.min(credited, this.graphSamples[i].errors);
            this.graphSamples[i].errors -= removed; credited -= removed;
        }
        this.lastFailed = failed;
        if (this.graphSamples.length > 1200) this.graphSamples = this.graphSamples.flatMap((point, i, all) =>
            i % 2 ? [{ ...point, errors: point.errors + all[i - 1].errors }] : i === all.length - 1 ? [point] : []);
    }
    select(target, fragment, run, now, wall) {
        this.clock(run, now, wall);
        if (run.started === null) { this.rhythm.pending.clear(); this.rhythm.incomplete = false; }
        this.current = { id: target.id, identity: copy(target.identity), settings: copy(target.settings), theory: target.theory || "" };
        this.preview.select(target, run.elapsed(now), fragment);
    }
    setup(settings, theory) {
        if (this.first && JSON.stringify([settings, theory]) !== this.baseline) this.settingsChanged = true;
        this.settings = copy(settings); this.theory = theory || "";
    }
    consistency(source) {
        // Scored from typed characters per second, so unmeasured typing leaves it empty.
        if (source === "qwerty") return this.qwertyReliable ? cadenceConsistency(this.qwertyRate) : null;
        return source === "steno" ? this.rhythm.consistency : null;
    }
    interruptCadence() {
        // No interval crosses an application-imposed input barrier. Keep all
        // completed intervals, without treating blocked time as typing hesitation.
        this.rhythm.interrupt(); this.cadences.qwerty.last = null;
    }
    clock(run, now, wall) {
        if (!run || run.started === null) return;
        const elapsed = run.elapsed(now);
        this.elapsed = elapsed;
        advanceKeyRate(this.qwertyRate, elapsed);
        if (elapsed >= this.lastSample + 1000) {
            const metrics = graphMetrics(run, now, this);
            this.preview.event("sample", elapsed, { metrics }); this.lastSample = elapsed;
            this.sampleGraph(run, now, this.sources.size === 1 ? this.sources.values().next().value : "unknown");
        }
    }
    observe(event, run, now, wall) {
        this.clock(run, now, wall);
        if (!this.current) return;
        const source = bookEventSource(event);
        this.rhythm.observe(event, source, { started: run.started !== null, paused: run.pausedAt !== null,
            pausedMs: run.pausedMs, now, target: this.current.id });
        const detail = event.detail || {}, id = detail.strokeId ?? detail.seq;
        const counter = event.kind === "stroke" ? "stroke" : detail.undo ? "undo" : null;
        if (counter && (id === undefined || !this.counted.has(`${counter}:${id}`))) {
            if (id !== undefined) this.counted.add(`${counter}:${id}`);
            if (counter === "stroke") this.strokeCount++; else this.undoCount++;
        }
        if (event.kind !== "stroke" && source === "steno" && event.before !== event.after && !detail.undo) {
            if (!detail.strokeId) this.stenoReliable = false;
            if (detail.seq === undefined || !this.counted.has(`output:${detail.seq}`)) {
                if (detail.seq !== undefined) this.counted.add(`output:${detail.seq}`);
                this.stenoOutput += characters(bookEditChange(event.before || "", event.after || "").insert).length;
            }
        }
        if (event.kind !== "stroke" && source !== "steno" && event.before !== event.after) {
            this.stenoReliable = false;
            const key = event.key_receipt, id = key && `qwerty:${key.id}`;
            if (source === "qwerty" && key && Number.isSafeInteger(key.id) && key.id > 0 &&
                Number.isFinite(key.physical_at_ms) && key.physical_at_ms >= 0 && key.physical_at_ms <= now && !key.repeat) {
                if (!this.cadenceSeen.has(id)) {
                    this.qwertyOrigin ??= key.physical_at_ms - run.pausedMs;
                    // Corrections are not rhythm samples, as Monkeytype's tracked keys.
                    if (!["Backspace", "Delete"].includes(key.key)) observeCadence(this.cadences.qwerty, key.physical_at_ms - run.pausedMs - this.qwertyOrigin);
                    this.cadenceSeen.add(id);
                    if (this.cadenceSeen.size > CADENCE_SEEN_LIMIT) this.cadenceSeen.delete(this.cadenceSeen.values().next().value);
                    if (/^insert/u.test(event.inputType || "")) { observeKeyRate(this.qwertyRate, run.elapsed(key.physical_at_ms)); this.typedKeys++; }
                }
            // A held correction adds no typed characters, so Consistency stays measured.
            } else if (!(key?.repeat && /^delete/u.test(event.inputType || ""))) this.qwertyReliable = false;
        }
        if (event.kind === "stroke" || event.before !== event.after) {
            if (source !== "unknown") this.sources.delete("unknown");
            if (source !== "unknown" || !this.sources.size) this.sources.add(source);
        }
        // The live input owner rejects a second physical source, so a run has one.
        this.preview.input_mode = this.sources.size === 1 ? this.sources.values().next().value : "unknown";
        if (run.started !== null && (event.kind === "stroke" || event.before !== event.after)) {
            if (!this.first) { this.first = copy(this.current.identity); this.baseline = JSON.stringify([this.settings, this.theory]); }
            this.last = copy(this.current.identity);
        }
        const observed = event.kind === "stroke" ? { ...event, physical_at_ms: now } :
            event.source === "steno" && run.verifiedRewrites.length ? { ...event, verified_rewrites: [...run.verifiedRewrites] } : event;
        this.preview.observe(observed, this.current.id, run.elapsed(now), graphMetrics(run, now, this));
    }
    caret(strokeId, caret, run, now) {
        if (this.preview.input_mode !== "qwerty" && this.current) this.preview.caret(strokeId, caret, this.current.id, run.elapsed(now));
    }
    feedback(snapshot, run, now) {
        return this.preview.input_mode !== "qwerty" && this.current && this.preview.feedback(snapshot, this.current.id, run.elapsed(now));
    }
    freeze(outcome, run, now, wall) {
        this.clock(run, now, wall);
        const duration = Math.max(0, outcome.elapsed_ms);
        this.preview.event("sample", duration, { metrics: graphMetrics(run, now, this) });
        const preview = this.preview.seal(duration);
        if (!outcome.has_work || !this.first || duration <= 0) { preview.release(); return { context: null, preview: null }; }
        const chapterStart = this.first.chapter, chapterEnd = this.last.chapter;
        // Book's manual switch chose this run's history; text with no key evidence follows it.
        const observed = this.sources.size === 1 ? this.sources.values().next().value : null;
        const source = ["steno", "qwerty"].includes(observed) ? observed : run.inputKind === "qwerty" ? "qwerty" : "steno";
        // Durable stroke counters need measured physical input for the whole run.
        const stenoMeasured = source === "steno" && this.stenoReliable && this.strokeCount > 0;
        const noRaw = source === "steno" && !stenoMeasured;
        const letters = run.letters;
        this.sampleGraph(run, now, source);
        const cadence = this.cadences[source], scored = !noRaw && this.consistency(source) !== null;
        const context = freezeBookValue({ timestamp: Math.round(wall),
            identity: { book_id: outcome.book_id, title: this.first.title || this.last.title, filename: this.first.filename,
                chapter_start: chapterStart, chapter_end: chapterEnd, cross_chapter: this.first.chapter_id !== this.last.chapter_id },
            input_mode: source, theory: source === "steno" ? this.theory || "" : "", time_limit_ms: run.mode === "time" ? run.limit : null,
            consistency: noRaw ? null : this.consistency(source), raw_flag: noRaw ? "NRS" : null,
            cadence: !scored ? {} : source === "steno" ? this.rhythm.stats(run.started + duration) : cadenceStats(cadence),
            settings: copy(this.settings), settings_changed: this.settingsChanged,
            counts: { correct_chars: run.correctChars, failed_attempts: failedAttempts(run), typed_chars: source === "steno" && !noRaw ? this.stenoOutput : run.finalChars,
                error_chars: noRaw ? null : letters.wrong, extra_chars: noRaw ? null : letters.extra, missed_chars: noRaw ? null : letters.missed,
                restart_count: this.discarded.count, incomplete_ms: Math.round(this.discarded.ms), hint_count: source === "steno" ? this.hinted.size : null,
                stroke_count: stenoMeasured ? this.strokeCount : null, undo_count: stenoMeasured ? this.undoCount : source === "steno" && this.undoCount ? this.undoCount : null, ...(run.accuracyBasis === "stroke" && source === "steno" && !noRaw ?
                    { attempts: run.strokeAttempts, correct_attempts: run.cleanStrokes, accuracy_basis: "stroke" } :
                    // Simple steno: settled words. A run that settled none keeps characters.
                    run.accuracyBasis === "word" && source === "steno" && run.wordAttempts ?
                    { attempts: run.wordAttempts, correct_attempts: run.cleanWords, accuracy_basis: "word" } :
                    { attempts: run.attempts, correct_attempts: run.cleanAttempts }),
                ...(run.skippedWords ? { skipped_words: run.skippedWords } : {}) } });
        return { context, preview };
    }
    release() {
        this.preview.release(); this.current = this.first = this.last = null; this.cadenceSeen.clear();
        this.rhythm.reset(); this.qwertyOrigin = null; this.counted.clear();
    }
}

export function acknowledgeBookSummary(outcome, context) {
    return context ? buildBookHistorySummary(outcome, context) : null;
}
