import { characters } from "../book-typing-run.js";
import { BookFeedback } from "../feedback/book-feedback.js";
import { decorateBookText } from "../book-text.js";
import { StenoReplayFeedback, paintStenoReplay } from "./book-replay-steno.js";
import { paintQwertyReplay } from "./book-replay-qwerty.js";
import { BOOK_FEEDBACK_CSS } from "../feedback/book-feedback.js";
import { compareBookText, wordAligned } from "../feedback/book-word-match.js";
import { bookLetterStates } from "../feedback/book-letter-highlight.js";
import { applyBookEdit } from "./book-run-recording.js";

const TAGS = new Set("p span h1 h2 h3 h4 h5 h6 strong em b i br hr sup sub ruby rt rp code pre blockquote figure figcaption ul ol li table caption thead tbody tfoot tr td th".split(" "));
const APPEARANCE = ["font_family", "font_size", "font_thickness", "line_height", "paragraph_spacing", "text_align", "text_indent", "text_indent_size", "indent_mode", "hyphenation",
    "h1_align", "h2_align", "h3_align", "margin_left", "margin_right", "ruby_gap"];

// Capture only the practiced unit and its ancestor structure, not a chapter DOM
// reference. Media is a placeholder; the replay never requests book images.
export function captureBookReplayFragment(renderer, appearance = {}) {
    const unit = renderer.current;
    if (!unit) return null;
    let nodes = 0, textSize = 0;
    const encode = node => {
        if (++nodes > 4096) throw new RangeError("Preview fragment node limit");
        if (node.nodeType === 3) {
            textSize += node.textContent.length;
            if (textSize > 24000) throw new RangeError("Preview fragment text limit");
            return node.textContent;
        }
        if (node.nodeType !== 1 || node.matches("[data-book-feedback]")) return null;
        // Book's per-character spans are decoration; replay adds them again.
        if (node.matches(".book-typing-char")) {
            textSize += node.textContent.length;
            if (textSize > 24000) throw new RangeError("Preview fragment text limit");
            return node.textContent;
        }
        if (node.matches("img,image,[data-book-kind=image]")) return { tag: "span", media: "image", children: ["[Illustration]"] };
        if (node.matches('[role=separator],[data-book-kind=scene]')) return { tag: "span", media: "scene", children: ["* * *"] };
        const tag = node.tagName.toLowerCase(), children = [];
        for (const child of node.childNodes) {
            const result = encode(child);
            if (result === null) continue;
            // Adjacent text joins into one string.
            if (typeof result === "string" && typeof children.at(-1) === "string") children[children.length - 1] += result;
            else children.push(result);
        }
        return { tag: TAGS.has(tag) ? tag : "span", annotation: node.hasAttribute("data-book-annotation"), children };
    };
    const tree = encode(unit); if (!tree) return null;
    tree.target = true;
    let wrapped = tree, ancestor = unit.parentElement;
    while (ancestor && ancestor !== renderer.content) {
        const tag = ancestor.tagName.toLowerCase();
        const annotation = ancestor.hasAttribute("data-book-annotation");
        if (TAGS.has(tag) || annotation) wrapped = { tag: TAGS.has(tag) ? tag : "span", annotation, children: [wrapped] };
        ancestor = ancestor.parentElement;
    }
    const context = (before, limit = 400) => {
        const walker = document.createTreeWalker(renderer.content, NodeFilter.SHOW_TEXT, {
            acceptNode: node => unit.contains(node) || node.parentElement.closest("rt,rp,[data-book-annotation],[data-book-feedback]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
        });
        walker.currentNode = unit;
        let text = "", previousBlock = null;
        while (text.length < limit && (before ? walker.previousNode() : walker.nextNode())) {
            const node = walker.currentNode, block = node.parentElement.closest("p,h1,h2,h3,h4,h5,h6,li,figcaption,blockquote,pre");
            const separator = text && block !== previousBlock ? "\n" : "";
            const remaining = Math.max(0, limit - text.length - separator.length), part = node.textContent;
            if (!remaining) break;
            text = before ? part.slice(-remaining) + separator + text : text + separator + part.slice(0, remaining);
            previousBlock = block;
        }
        return text.replace(/[\uD800-\uDFFF]/gu, "\uFFFD");
    };
    return { tree: wrapped, context_before: context(true), context_after: context(false),
        appearance: Object.fromEntries(APPEARANCE.filter(key => appearance[key] !== undefined).map(key => [key, appearance[key]])) };
}

const wordModel = target => {
    const model = new BookFeedback(); model.select(target.text, target.id, target.offset);
    model.punctuationMode = target.settings?.punctuation_mode || "strict";
    model.allowSkipWords = target.settings?.allow_skip_words === true;
    return model;
};

// Include a wrong separator and the full trailing overrun, not only the target
// word's letters. Carried characters before the run's offset are not new input.
const skippedSeparator = (comparison, index) => comparison.cells[index]?.state === "skipped" && /\s/u.test(comparison.target[index]);
const errorText = (error, model, chars, offset, comparison) => {
    if (wordAligned(model.inputKind) && comparison) {
        const from = Math.max(0, error.word_start - offset), to = error.word_end - offset;
        return { actual: comparison.input.slice(comparison.sourceToInput[from] ?? comparison.input.length,
            comparison.sourceToInput[to] ?? comparison.input.length).join(""), expected: model.target.slice(error.word_start, error.word_end).join("") };
    }
    const start = Math.max(offset, error.input_start);
    const end = error.word_end === model.target.length ? Math.max(error.word_end, offset + chars.length) : error.input_end;
    return { actual: chars.slice(start - offset, end - offset).join(""), expected: model.target.slice(start, end).join("") };
};

const unavailableReplay = () => ({ available: false, reason: "released", targets: [], tape: [], errors: [], graph: [] });
function versionAt(versions, id) {
    let low = 0, high = versions.length;
    while (low < high) {
        const middle = (low + high) >>> 1;
        if (versions[middle].at <= id) low = middle + 1; else high = middle;
    }
    return versions[low - 1];
}
function rememberVersion(versions, at, value) {
    const next = { at, ...value };
    if (versions.at(-1)?.at === at) versions[versions.length - 1] = next;
    else versions.push(next);
}

// Index text errors by the span that can correct them and by their literal
// output for Undo. Repeated wrong replacements do not rescan the whole ledger.
class ReplayTextErrors {
    constructor(targetEnd) {
        this.targetEnd = targetEnd; this.groups = new Map(); this.ordered = []; this.sequences = new Map(); this.skipped = [];
    }
    add(entry) {
        const error = entry.value, tail = error.word_end === this.targetEnd;
        const key = [error.word_start, error.word_end, error.input_start, tail ? "tail" : error.input_end].join(":");
        if (!this.groups.has(key)) {
            const group = { example: error, start: error.input_start, end: tail ? Infinity : error.input_end,
                entries: [], open: new Set(), actual: new Map(), skipped: !!error.skipped };
            this.groups.set(key, group);
            let low = 0, high = this.ordered.length;
            while (low < high) {
                const mid = (low + high) >>> 1, other = this.ordered[mid];
                if (other.end < group.end || other.end === group.end && other.start <= group.start) low = mid + 1;
                else high = mid;
            }
            this.ordered.splice(low, 0, group);
        }
        const group = this.groups.get(key);
        group.entries.push(entry); group.open.add(entry);
        this.index(group, entry);
        if (error.translation_seq) {
            if (!this.sequences.has(error.translation_seq)) this.sequences.set(error.translation_seq, []);
            this.sequences.get(error.translation_seq).push(entry);
        }
    }
    index(group, entry) {
        const text = entry.value.actual;
        if (!group.actual.has(text)) group.actual.set(text, new Set());
        group.actual.get(text).add(entry);
    }
    update(event, comparison, model, chars, offset, linked, deferred) {
        const changed = new Set();
        let from = offset + event.start, through = offset + Math.max(event.old_end, event.new_end);
        // Insertion/deletion also shifts the remaining literal suffix. A skip
        // rebase can change evidence before the first changed projected letter.
        if (event.old_end !== event.new_end) through = offset + Math.max(chars.length, model.project(event.before).projected.length);
        const sameSkip = (a, b) => a.start === b.start && a.end === b.end;
        for (const skip of [...this.skipped.filter(old => !comparison.skipped.some(next => sameSkip(old, next))),
            ...comparison.skipped.filter(next => !this.skipped.some(old => sameSkip(old, next)))]) {
            from = Math.min(from, offset + skip.start); through = Math.max(through, offset + skip.end);
        }
        this.skipped = comparison.skipped;
        let low = 0, high = this.ordered.length;
        while (low < high) {
            const mid = (low + high) >>> 1;
            if (this.ordered[mid].end < from) low = mid + 1; else high = mid;
        }
        for (let i = low; i < this.ordered.length && this.ordered[i].start <= through; i++) {
            const group = this.ordered[i];
            const sample = group.example;
            const skipped = comparison.skipped.find(skip => offset + skip.start < sample.word_end && offset + skip.end > sample.word_start);
            if (!!skipped !== group.skipped) {
                group.skipped = !!skipped;
                group.actual.clear();
                for (const entry of group.entries) {
                    const error = entry.value;
                    if (skipped && !error.skipped) {
                        Object.assign(error, { skipped: true, evidence: "word", stroke_ids: [],
                            actual: comparison.input.slice(skipped.input_start, skipped.input_end).join("").trimEnd() });
                        changed.add(entry);
                    } else if (!skipped && error.skipped) {
                        error.skipped = false; error.actual = errorText(error, model, chars, offset, comparison).actual; changed.add(entry);
                    }
                    this.index(group, entry);
                }
            }
            const value = errorText(sample, model, chars, offset, comparison);
            let corrected = value.actual === value.expected;
            if (!corrected && wordAligned(model.inputKind) && comparison) {
                const from = Math.max(0, sample.word_start - offset), to = sample.word_end - offset;
                if (to > from) {
                    corrected = true;
                    for (let j = from; j < to; j++) if (comparison.cells[j]?.state !== "correct" || comparison.cells[j]?.extra) { corrected = false; break; }
                }
            }
            if (!deferred && !skipped && corrected) for (const entry of group.open) {
                if (entry.value.id >= event.id) continue;
                entry.value.corrected_by = event.id; group.open.delete(entry); changed.add(entry);
            }
            if (event.detail.undo && event.before !== event.after) for (const entry of group.actual.get(value.actual) || []) {
                const error = entry.value;
                if (error.voided_by || error.stroke_ids.length && !error.stroke_ids.some(id => linked.has(id))) continue;
                error.corrected_by = null; error.restored_by = event.id; group.open.add(entry); changed.add(entry);
            }
        }
        for (const seq of event.verified_rewrites || []) for (const entry of this.sequences.get(seq) || []) {
            entry.value.voided_by = event.id; entry.value.corrected_by = event.id; changed.add(entry);
        }
        return changed;
    }
}

// Build once for a sealed RAM journal. Small version histories index edits,
// corrections and tape changes; arbitrary backward seeks never inherit future
// state and forward frames never replay earlier edits. Captured HTML is shared,
// not copied into per-event snapshots. This index must leave with its preview.
export class BookReplayProjector {
    constructor(preview) {
        this.preview = preview; this.frames = []; this.targets = new Map(); this.models = new Map();
        this.rows = new Map(); this.errors = []; this.strokeWords = new Map(); this.graph = [];
        this.steno = new Map(); this.rawRows = new Map();
        // Furthest position each target's input ever reached in the run.
        this.reach = new Map();
        if (!preview || preview.released) return;
        this.stopRelease = preview.onRelease?.(() => this.release());
        for (const target of preview.targets) this.targets.set(target.id, { target, versions: [] });
        const states = new Map(preview.targets.map(target => [target.id, { target, typed: "", length: 0, edit: null, pending_words: [], feedback: null }]));
        const pendingHistories = new Map(), targetErrors = new Map(), strokeErrors = new Map(), graph = new Map();
        const bucket = Math.max(1000, Math.ceil(preview.duration_ms / 600));
        let current = null, metrics = null, word = null, selectedStroke = null, wordFromStroke = false, inputMode = "unknown";
        // Edits store only their change; rebuild each full text in order.
        const texts = new Map();
        for (const stored of preview.events) {
            const event = stored.type === "edit" ? { ...stored, ...applyBookEdit(texts, stored) } : stored;
            const t = Math.min(event.t, preview.duration_ms);
            if (event.metrics) graph.set(Math.floor(t / bucket), { id: event.id, t, ...event.metrics });
            if (event.type === "target") {
                current = states.get(event.target_id) || current;
                word = current ? this.model(current.target.id).wordAt(current.target.offset) : null;
                selectedStroke = null; wordFromStroke = false;
            }
            if (event.type === "stroke") {
                inputMode = "steno";
                current = states.get(event.target_id) || current;
                word = current ? this.model(current.target.id).wordAt(current.target.offset + current.length) : null;
                selectedStroke = event.id; wordFromStroke = true;
                const base = { id: event.id, target_id: event.target_id, t,
                    stroke_id: event.detail.strokeId, outline: event.detail.outline || "", raw_keys: [...(event.detail.rawKeys || [])] };
                const value = { word: "", caret: "", tags: [], title: "", attach: "", joined: "", joinedSeq: null, isUndo: false, isUndone: false,
                    state: "pending", mistake: false, expected: "", isMiss: false, isPartial: false };
                const row = { base, value, versions: [{ at: event.id, ...value }] };
                this.rows.set(event.id, row);
                if (base.stroke_id) this.rawRows.set(`${event.target_id}:${base.stroke_id}`, row);
            }
            if (event.type === "caret") {
                // The caret word the live tape stamped for this stroke.
                const row = this.rawRows.get(`${event.target_id}:${event.stroke_id}`);
                if (row) {
                    row.value.caret = event.caret; rememberVersion(row.versions, event.id, row.value);
                    // Selecting the row lands here, where its caret first shows.
                    if (!row.caretSettled) { Object.assign(row.base, { settle_t: t, settle_id: event.id }); row.caretSettled = true; }
                }
            }
            if (event.type === "edit" && states.has(event.target_id)) {
                inputMode = event.source;
                const state = states.get(event.target_id), model = this.model(event.target_id);
                model.inputKind = event.input_kind || (event.source === "qwerty" ? "qwerty" : "steno");
                current = state; state.typed = event.after; state.edit = event;
                const comparison = model.project(event.after), chars = comparison.projected, offset = state.target.offset;
                state.length = chars.length;
                this.reach.set(event.target_id, Math.max(this.reach.get(event.target_id) || 0, offset + chars.length));
                word = model.wordAt(event.raw_word_start ?? offset + event.start); selectedStroke = event.raw_event_id; wordFromStroke = false;
                const deferred = event.detail.silent || event.detail.pending || !!event.skip_pending?.length;
                const linked = new Set(event.stroke_ids), affected = new Set(linked);
                for (const id of event.stroke_ids) {
                    const row = this.rows.get(id), previous = this.strokeWords.get(id);
                    if (word && row?.base.target_id === event.target_id && (!event.detail.undo || id === event.raw_event_id) &&
                        (!previous || previous.pending && !deferred)) {
                        this.strokeWords.set(id, { target_id: event.target_id, ...word, pending: !!deferred });
                    }
                }
                if (!pendingHistories.has(event.target_id)) pendingHistories.set(event.target_id, new Map());
                const history = pendingHistories.get(event.target_id);
                if (event.source !== "steno" && event.before !== event.after) history.clear();
                if (event.detail.seq && !event.detail.undo) history.set(event.detail.seq, {
                    before: event.before, after: event.after, pending_words: [...state.pending_words] });
                const undone = event.detail.undo && history.get(event.detail.seq);
                if (undone && undone.before === event.after && undone.after === event.before) {
                    state.pending_words = [...undone.pending_words]; history.delete(event.detail.seq);
                } else if (event.skip_pending?.length) {
                    for (const start of event.skip_pending) if (!state.pending_words.includes(start)) state.pending_words.push(start);
                } else if (event.detail.pending) {
                    for (let i = event.start; i < event.new_end; i++) {
                        const pendingWord = model.wordAt(offset + i);
                        if (pendingWord && !state.pending_words.includes(pendingWord.start)) state.pending_words.push(pendingWord.start);
                    }
                } else if (!event.detail.silent) state.pending_words = [];
                rememberVersion(this.targets.get(event.target_id).versions, event.id,
                    { typed: state.typed, edit: event, pending_words: [...state.pending_words], feedback: state.feedback });
                const added = new Map();
                if (!deferred && !event.detail.undo) for (let i = event.start; i < event.new_end; i++) {
                    if (chars[i] === model.target[offset + i] && comparison.cells[i]?.state !== "skipped" && !comparison.cells[i]?.extra) continue;
                    // A skipped separator belongs to the omitted word, not to
                    // wordAt()'s next-word fallback. Never grade its real stroke.
                    // Simple steno leaves a word Plover may still rewrite unjudged.
                if (skippedSeparator(comparison, i) || comparison.cells[i]?.pending) continue;
                    const wrongWord = model.wordAt(offset + i); if (!wrongWord) continue;
                    const skipped = comparison.skipped.find(skip => offset + skip.start < wrongWord.end && offset + skip.end > wrongWord.start);
                    let error = added.get(wrongWord.start);
                    if (!error) {
                        error = { id: event.id, attempt_id: event.attempt_id, t, target_id: event.target_id,
                            word_id: `${event.target_id}:${wrongWord.start}`, word_start: wrongWord.start, word_end: wrongWord.end,
                            input_start: Math.max(offset, wrongWord.start), input_end: wrongWord.end,
                            stroke_ids: skipped ? [] : [...event.stroke_ids], evidence: !skipped && event.stroke_ids.length ? "stroke" : "word",
                            ...(skipped ? { skipped: true } : {}),
                            actual: "", corrected_by: null,
                            ...(event.source === "steno" && event.raw_event_id && event.detail.seq ? { translation_seq: event.detail.seq } : {}) };
                        added.set(wrongWord.start, error);
                    }
                    error.input_start = Math.min(error.input_start, offset + i);
                    error.input_end = Math.max(error.input_end, offset + i + 1);
                    error.actual = skipped ? comparison.input.slice(skipped.input_start, skipped.input_end).join("").trimEnd() : errorText(error, model, chars, offset, comparison).actual;
                }
                if (!targetErrors.has(event.target_id)) targetErrors.set(event.target_id, new ReplayTextErrors(model.target.length));
                const errors = targetErrors.get(event.target_id);
                for (const error of added.values()) {
                    const entry = { base: error, value: { ...error }, versions: [{ at: event.id, corrected_by: null }] };
                    errors.add(entry); this.errors.push(entry);
                    for (const id of error.stroke_ids) {
                        if (!strokeErrors.has(id)) strokeErrors.set(id, []);
                        strokeErrors.get(id).push(entry);
                    }
                }
                for (const entry of errors.update(event, comparison, model, chars, offset, linked, deferred)) {
                    const error = entry.value;
                    rememberVersion(entry.versions, event.id, { corrected_by: error.corrected_by,
                        ...(error.skipped === undefined ? {} : { skipped: error.skipped, actual: error.actual, evidence: error.evidence, stroke_ids: [...error.stroke_ids] }),
                        ...(error.voided_by === undefined ? {} : { voided_by: error.voided_by }),
                        ...(error.restored_by === undefined ? {} : { restored_by: error.restored_by }) });
                    error.stroke_ids.forEach(id => affected.add(id));
                }
                // The same rule as the live tape: the edit's own stroke shows its own
                // entry (text, then short tags); strokes it absorbed keep what they
                // wrote and note the word they became. Undo frees them again.
                const { undo, seq, tape } = event.detail, into = String(event.detail.word || "").trim();
                for (const id of event.stroke_ids) {
                    const row = this.rows.get(id); if (!row) continue;
                    const mine = id === event.raw_event_id;
                    if (undo && !mine) {
                        if (seq && row.value.seq === seq && !row.value.isUndo) row.value.isUndone = true;
                        if (seq && row.value.joinedSeq === seq) Object.assign(row.value, { joined: "", joinedSeq: null });
                        continue;
                    }
                    if (event.verified_rewrites?.includes(row.value.seq)) {
                        Object.assign(row.value, { expected: "", isMiss: false, isPartial: false, mistake: false });
                    }
                    if (!mine) {
                        if (into && row.value.seq !== seq) Object.assign(row.value, { joined: into, joinedSeq: seq });
                    } else {
                        // Until its caret is stamped, selecting the row lands after its own text.
                        if (!row.caretSettled) Object.assign(row.base, { settle_t: t, settle_id: event.id });
                        const own = !undo && tape;
                        Object.assign(row.value, { word: undo ? "*" : own ? own.text : event.detail.word || event.after,
                            tags: own?.tags || [], title: own?.title || "", attach: own?.attach || "", isUndo: !!undo, seq });
                    }
                    // A translated word mismatch is not a verdict against every
                    // physical prefix stroke. Only captured correlated grades
                    // may identify missing/extra keys on an actual stroke.
                    row.value.state = deferred ? "pending" : "neutral";
                }
                for (const id of affected) {
                    const row = this.rows.get(id); if (!row) continue;
                    if (row.value.mistake) row.value.state = strokeErrors.get(id)?.some(entry => entry.value.corrected_by === null) ? "mistake" : "corrected";
                    rememberVersion(row.versions, event.id, row.value);
                }
            }
            if (states.has(event.target_id) && ["stroke", "edit", "feedback"].includes(event.type)) {
                const state = states.get(event.target_id);
                if (event.type === "feedback") {
                    if (event.feedback?.target_id === event.target_id && event.feedback.revision === state.feedback?.revision)
                        state.feedback = event.feedback;
                    else continue;
                } else if (event.type === "stroke" || event.source === "steno") {
                    if (!this.steno.has(event.target_id)) this.steno.set(event.target_id, new StenoReplayFeedback(state.target));
                    const feedback = this.steno.get(event.target_id); feedback.observe(event); state.feedback = feedback.value;
                } else state.feedback = null;
                const grade = state.feedback?.grade;
                for (const id of state.feedback?.neutral_strokes || []) {
                    const neutral = this.rawRows.get(`${event.target_id}:${id}`);
                    if (neutral) {
                        Object.assign(neutral.value, { expected: "", isMiss: false, isPartial: false, mistake: false, state: "neutral" });
                        rememberVersion(neutral.versions, event.id, neutral.value);
                    }
                }
                const row = grade && this.rawRows.get(`${event.target_id}:${grade.stroke_id}`);
                if (row && row.base.outline === grade.actual && row.value.seq === grade.seq) {
                    Object.assign(row.value, { expected: grade.expected, isMiss: grade.isMiss, isPartial: grade.isPartial });
                    row.value.mistake ||= grade.isMiss;
                    row.value.state = grade.isMiss ? "mistake" : row.value.mistake ? "corrected" : "neutral";
                    rememberVersion(row.versions, event.id, row.value);
                }
                rememberVersion(this.targets.get(event.target_id).versions, event.id, { typed: state.typed,
                    edit: state.edit, pending_words: [...state.pending_words], feedback: state.feedback });
            }
            if (event.metrics) metrics = event.metrics;
            this.frames.push({ id: event.id, t, target_id: current?.target.id ?? null,
                word_start: word?.start ?? null, word_end: word?.end ?? null, selected_stroke_id: selectedStroke, word_from_stroke: wordFromStroke, input_mode: inputMode, metrics });
        }
        this.graph = [...graph.values()];
    }
    toJSON() { throw new TypeError("Book replay index is RAM-only"); }
    model(id) {
        if (!this.models.has(id)) this.models.set(id, wordModel(this.targets.get(id).target));
        return this.models.get(id);
    }
    position(time) {
        const preview = this.preview, end = Math.min(preview.duration_ms, preview.partial ? preview.through_ms : preview.duration_ms);
        return { end, time: Math.max(0, Math.min(time === Infinity ? end : Number.isFinite(time) ? time : 0, end)) };
    }
    frameAt(time, id) {
        let low = 0, high = this.frames.length;
        while (low < high) {
            const middle = (low + high) >>> 1, frame = this.frames[middle];
            if (frame.t < time || frame.t === time && !(frame.id > id)) low = middle + 1; else high = middle;
        }
        return this.frames[low - 1];
    }
    eventAt(time, id = Infinity) {
        if (!this.preview || this.preview.released) { this.release(); return 0; }
        return this.frameAt(this.position(time).time, id)?.id || 0;
    }
    project(time, eventId = Infinity) {
        if (!this.preview || this.preview.released) { this.release(); return unavailableReplay(); }
        const position = this.position(time), frame = this.frameAt(position.time, eventId), cursor = frame?.id || 0;
        const targets = [...this.targets.values()].map(({ target, versions }) => {
            const state = versionAt(versions, cursor);
            return { target, typed: state?.typed || "", edit: state?.edit || null, pending_words: [...(state?.pending_words || [])],
                feedback: state?.feedback ? structuredClone(state.feedback) : null };
        });
        const current = targets.find(state => state.target.id === frame?.target_id) || null;
        const tape = [];
        for (const row of this.rows.values()) {
            const state = versionAt(row.versions, cursor); if (!state) continue;
            const { at, ...value } = state;
            tape.push({ ...row.base, raw_keys: [...row.base.raw_keys], ...value });
        }
        const errors = [];
        for (const entry of this.errors) {
            const state = versionAt(entry.versions, cursor); if (!state) continue;
            if (state.voided_by) continue;
            const { at, ...value } = state;
            errors.push({ ...entry.base, stroke_ids: [...entry.base.stroke_ids], ...value });
        }
        const feedback = [], unresolved = new Map();
        if (current) {
            for (const error of errors) if (error.target_id === current.target.id && error.corrected_by === null) unresolved.set(error.word_start, error);
            const model = this.model(current.target.id), offset = current.target.offset;
            const kind = current.edit?.input_kind || (frame?.input_mode === "qwerty" ? "qwerty" : "steno");
            const comparison = compareBookText(model.target.slice(offset), current.typed, current.target.settings?.punctuation_mode, current.target.settings?.allow_skip_words === true, kind);
            const chars = comparison.projected;
            for (let i = 0; i < chars.length; i++) if (chars[i] !== model.target[offset + i] || comparison.cells[i]?.state === "skipped" || comparison.cells[i]?.extra) {
                // Simple steno leaves a word Plover may still rewrite unjudged.
                if (skippedSeparator(comparison, i) || comparison.cells[i]?.pending) continue;
                const wrongWord = model.wordAt(offset + i);
                if (!wrongWord || feedback.some(item => item.start === wrongWord.start) || current.pending_words.includes(wrongWord.start)) continue;
                const error = unresolved.get(wrongWord.start);
                feedback.push({ ...wrongWord, evidence: error?.evidence || "word", stroke_ids: error?.stroke_ids || [], style: error?.evidence === "stroke" ? "mistake" : "dim" });
            }
        }
        const association = frame?.word_from_stroke ? this.strokeWords.get(frame.selected_stroke_id) : null;
        const word = association && association.target_id === current?.target.id ? association : { start: frame?.word_start ?? null, end: frame?.word_end ?? null };
        return { available: !!current, reason: current ? "" : "no_content", partial: this.preview.partial, through_ms: position.end,
            input_mode: ["steno", "qwerty"].includes(this.preview.input_mode) ? this.preview.input_mode : frame?.input_mode || "unknown",
            content_limited: !!current?.target.content_limited,
            position_ms: position.time, event_id: cursor, selected_stroke_id: frame?.selected_stroke_id ?? null,
            current: current && { ...current, word_start: word.start, word_end: word.end, reach: this.reach.get(current.target.id) || 0 },
            targets, tape, errors, feedback, graph: this.graph.map(point => ({ ...point })), metrics: frame?.metrics || null };
    }
    /** Every stroke of the run for the result tape: its state at `eventId`, or, for a
     * stroke still ahead of it, its state as it landed marked `future` (dimmed, not cut),
     * as the Practice tape shows a later stroke. */
    runTape(eventId = Infinity) {
        if (!this.preview || this.preview.released) { this.release(); return []; }
        const tape = [];
        for (const row of this.rows.values()) {
            const now = versionAt(row.versions, eventId), { at, ...value } = now || versionAt(row.versions, row.base.settle_id ?? Infinity);
            tape.push({ ...row.base, raw_keys: [...row.base.raw_keys], ...value, future: !now });
        }
        return tape;
    }
    release() {
        this.stopRelease?.(); this.stopRelease = null;
        this.preview = null; this.frames = []; this.graph = []; this.errors = [];
        this.targets.clear(); this.models.clear(); this.rows.clear(); this.strokeWords.clear(); this.steno.clear(); this.rawRows.clear(); this.reach.clear();
    }
}

// Pure one-shot adapter retained for detached callers. The result player owns
// one reusable projector and explicitly releases it with its RAM preview.
export function projectBookReplay(preview, time, eventId = Infinity) {
    const projector = new BookReplayProjector(preview);
    try { return projector.project(time, eventId); }
    finally { projector.release(); }
}

// Read-only DOM foundation for C11.6; no live BookRenderer/input/helper setup,
// speech, lookup, history write or Reader request is involved in rendering it.
const replayViews = new WeakMap();
export function renderBookReplayContent(host, projection) {
    replayViews.get(host)?.dispose();
    host.replaceChildren();
    if (!projection.available) { host.textContent = "Temporary Book preview unavailable"; return { spans: [] }; }
    const { target, typed } = projection.current;
    const material = target.fragment;
    const decode = tree => {
        if (typeof tree === "string") return document.createTextNode(tree);
        const node = document.createElement(TAGS.has(tree.tag) ? tree.tag : "span");
        if (tree.target) node.dataset.bookReplayTarget = "";
        if (tree.annotation) node.dataset.bookAnnotation = "";
        if (tree.media) { node.dataset.bookMedia = tree.media; node.dataset.bookAnnotation = ""; }
        node.append(...(tree.children || []).map(decode)); return node;
    };
    const article = document.createElement("article"); article.className = "chapter-text book-replay-content";
    const style = document.createElement("style"); style.textContent = `.book-replay-content .book-replay-context{opacity:.4;white-space:pre-line}
        .book-replay-content .book-replay-error-dim{color:color-mix(in srgb,#f87171 30%,var(--text-content,#ccc))}
        .book-replay-content .book-replay-error,.book-replay-content .book-replay-extra{color:#f87171}
        .book-replay-content [data-book-media],.book-replay-content .book-replay-untyped{opacity:.5}
        .book-replay-content [data-book-media]{margin-inline:.15em}
        .book-replay-content [data-book-annotation]:not([data-book-media]):not(.book-replay-extra){opacity:.4}
        .book-replay-content .book-replay-carried{opacity:.35}
        .book-replay-content .book-replay-beyond{display:none}
        .book-replay-content [data-book-input]{color:#f87171}
        .book-replay-content .book-replay-error-dim[data-book-input]{color:color-mix(in srgb,#f87171 30%,var(--text-content,#ccc))}
        ${BOOK_FEEDBACK_CSS}`;
    const context = value => { const p = document.createElement("p"); p.className = "book-replay-context"; p.textContent = value || ""; return p; };
    article.append(context(material?.context_before));
    let unit;
    if (material?.tree) { article.append(decode(material.tree)); unit = article.querySelector("[data-book-replay-target]"); }
    if (!unit) { unit = document.createElement("p"); unit.textContent = target.text; article.append(unit); }
    if (target.content_limited) article.dataset.contentFallback = "true";
    article.append(context(material?.context_after)); host.append(style, article);
    const appearance = material?.appearance || {};
    const resolvedFontFamily = typeof globalThis.__lrResolveFontStack === "function"
        ? globalThis.__lrResolveFontStack(appearance.font_family || "Georgia")
        : (appearance.font_family || "Georgia");
    article.style.setProperty("--reader-text-indent", `${appearance.text_indent_size ?? 1.1}em`);
    for (const [key, value] of Object.entries(appearance)) if (APPEARANCE.includes(key) && !["text_indent", "text_indent_size", "indent_mode", "hyphenation", "ruby_gap"].includes(key)) {
        const suffix = key === "font_size" ? "px" : key === "paragraph_spacing" ? "em" : "";
        const resolved = key === "font_family" ? resolvedFontFamily : `${value}${suffix}`;
        article.style.setProperty(`--reader-${key.replaceAll("_", "-")}`, resolved);
    }
    article.style.hyphens = appearance.hyphenation ? "auto" : "none";
    article.style.fontFamily = resolvedFontFamily;
    article.style.fontSize = `${appearance.font_size || 26}px`;
    article.style.lineHeight = `calc(${appearance.line_height || 1} + var(--line-gap))`;
    article.style.fontWeight = String(appearance.font_weight || 400);
    article.classList.toggle("indent-on", !!appearance.text_indent);
    article.classList.toggle("indent-all", appearance.indent_mode === "all");
    article.classList.toggle("indent-follow", appearance.indent_mode === "follow");
    if (["image", "scene"].includes(target.kind)) return { article, unit, spans: [] };
    let { spans } = decorateBookText(unit);
    if (spans.map(span => span.textContent).join("") !== target.text) {
        unit.replaceChildren(document.createTextNode(target.text)); ({ spans } = decorateBookText(unit));
        article.dataset.contentFallback = "true";
    }
    const kind = projection.current.edit?.input_kind || (projection.input_mode === "qwerty" ? "qwerty" : "steno");
    const comparison = compareBookText(characters(target.text).slice(target.offset), typed, target.settings?.punctuation_mode, target.settings?.allow_skip_words === true, kind);
    const chars = comparison.projected;
    const letters = kind === "qwerty" ? null : bookLetterStates(spans.length, comparison, target.offset, { inputKind: kind });
    // A "reached" target (English's random words) shows only what the run got to
    // plus the next word, as Monkeytype; Book keeps its whole paragraph.
    let shownEnd = Infinity;
    if (target.view === "reached") {
        const text = characters(target.text);
        shownEnd = Math.max(target.offset, projection.current.reach || 0);
        while (shownEnd < text.length && /\s/u.test(text[shownEnd])) shownEnd++;
        while (shownEnd < text.length && !/\s/u.test(text[shownEnd])) shownEnd++;
    }
    spans.forEach((span, index) => {
        span.dataset.bookPosition = String(index);
        span.classList.toggle("book-replay-beyond", index >= shownEnd);
        span.classList.toggle("book-replay-carried", index < target.offset);
        span.classList.toggle("book-replay-untyped", index >= target.offset + chars.length);
        const cell = comparison.cells[index - target.offset];
        if (cell && cell.state !== "wrong") span.textContent = cell.text;
        // Steno projects a whole skipped word as "skipped"; its letters are graded as live.
        const right = letters ? letters.finished[index] && index >= target.offset : cell?.state === "correct";
        span.classList.toggle("is-correct", index >= target.offset && (cell?.state === "correct" || right));
        span.classList.toggle("is-skipped", letters ? letters.marks[index] === "missed" : cell?.state === "skipped");
        span.classList.toggle("is-skip-wrong", !!letters && cell?.state === "skipped" && letters.marks[index] === "wrong");
    });
    const inputMode = projection.input_mode || projection.current.edit?.source || "unknown";
    article.dataset.inputMode = inputMode;
    const view = inputMode === "steno" && !wordAligned(kind) ? paintStenoReplay(host, article, spans, projection.current, appearance.ruby_gap) :
        (paintQwertyReplay(unit, spans, projection), { layout() {}, dispose() {} });
    const result = { article, unit, spans, layout: view.layout, dispose() {
        view.dispose();
        if (replayViews.get(host) === result) replayViews.delete(host);
    } };
    replayViews.set(host, result);
    return result;
}
