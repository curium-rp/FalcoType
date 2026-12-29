import { BookHelper } from "./book-helper.js";
import { helperCharacters, normalizeOutline, helperBoardChoices, helperOutlineLabels } from "../../steno/index.js";
import { comparePunctuation } from "../../steno/punctuation.js";
import { BookHelperPrefetch } from "./book-prefetch.js";
import { projectBookInput } from "../feedback/book-word-match.js";
import { BookFeedback } from "../feedback/book-feedback.js";

// Compatibility profile for callers using Normal's formatter. Live Book input
// explicitly supplies the shared Book formatter's richer capability profile.
export const BOOK_INPUT_HELPER_CAPABILITIES = Object.freeze(["text", "attachment", "attach", "glue", "suffix", "case", "undo"]);
const FORMAT_CONTEXT_LIMIT = 256;
// Live Book tokens fold an interior newline into a space when text follows it.
// Lookup sees the literal prefix before that Enter, so model the same pending
// separator instead of promising an attached word or recommending Enter again.
const bookLookupFormat = format => format?.book_line_break ? { ...format,
    attach_next: false, word_finished: true, orthography: false, glue: false } : format;

/** Adapts the existing Book observer to canonical word spans. No DOM input,
 * translator, device, bridge or recorder subscription belongs here. */
export class BookHelperInput {
    constructor({ feedback, present = () => {}, presentState = () => {}, eventTarget, getInputFormat = () => null, getCapabilities = () => BOOK_INPUT_HELPER_CAPABILITIES,
        isParagraphWrap = () => false, getCarryTarget = () => null, ...options }) {
        this.feedback = feedback; this.present = present; this.presentState = presentState; this.getInputFormat = getInputFormat;
        this.getCapabilities = getCapabilities; this.isParagraphWrap = isParagraphWrap; this.getCarryTarget = getCarryTarget;
        // The next sentence's lookup while a finished one waits (`carry`), and the
        // strokes it took, held for that sentence once Book moves on (`carried`).
        this.carry = null; this.carried = null; this.handoff = null;
        this.serial = 0; this.held = true; this.words = new Map();
        this.helper = new BookHelper({ ...options, onState: state => this.render(state) });
        this.prefetch = new BookHelperPrefetch(() => this.helper.warm());
        if (eventTarget) this.helper.attachDictionaryEvents(eventTarget);
    }
    word() {
        const word = this.caretWord();
        return word && this.outlineHeld(word) ? this.feedback().wordAt(this.helper.context.word_start) : word;
    }
    // An outline in progress can respell the previous word for a moment (happy +
    // {^er} -> happier). The caret falls back, but the word stays this one's.
    outlineHeld(caret) {
        const { helper } = this, model = this.feedback();
        return helper.context?.target_id === model.id && helper.owns(helper.owner) && caret.start < helper.context.word_start && helper.steps.length > 0 &&
            helper.candidates.some(row => row.steps.length > helper.steps.length && helper.steps.every((stroke, i) => row.steps[i] === stroke));
    }
    caretWord() {
        const model = this.feedback(), target = model.target, typed = model.typed;
        let prefix = 0;
        while (prefix < typed.length && target[model.offset + prefix] === typed[prefix]) prefix++;
        const position = model.offset + prefix;
        if (position >= target.length && typed.length <= prefix) return null;
        return model.wordAt(position);
    }
    alignScope() {
        const model = this.feedback(), snapshot = this.helper.getSnapshot();
        const location = JSON.stringify([model.location.run_id, model.id, model.offset]);
        const scope = JSON.stringify([model.location.run_id, model.id, model.offset, this.helper.getTheory(), snapshot?.generation, this.helper.dictionaryEpoch]);
        if (scope === this.scope) return;
        this.prefetch.cancel();
        // A dictionary event may already have installed a current helper owner
        // before the next display poll/input arrives. Retire old word caches,
        // not that freshly resolved owner or its new alternative selection.
        // The epoch also catches same-theory resets with no dictionary reload.
        const refreshed = this.scopeLocation === location && this.helper.context?.target_id === model.id && this.helper.owns(this.helper.owner);
        // Strokes held from the wait belong only to the sentence it looked up.
        if (this.scopeLocation !== location) {
            this.leaveCarry();
            const held = this.carried, hint = this.carriedHint; this.carried = this.carriedHint = null;
            const ours = row => !!row && row.run_id === model.location.run_id && model.offset === 0 && model.target.join("") === row.text;
            this.handoff = ours(held) ? held : null; this.seenHint = ours(hint);
        }
        if (this.scope != null && !refreshed) this.helper.retire();
        this.scope = scope; this.scopeLocation = location;
        this.key = refreshed ? `${model.location.run_id}:${model.id}:${this.helper.context.word_start}:${model.offset}` : null;
        this.words.clear(); this.phraseWord = null; this.latestRaw = null; this.latestInput = null;
    }
    localEvent(event, context) {
        if (event.kind === "stroke") return event;
        const model = this.feedback(), from = Math.max(0, context.start - model.offset), end = context.lookahead_end ?? context.end;
        const skips = model.allowSkipWords ? model.project(event.after || "").skipped : [];
        const local = text => {
            if (!model.allowSkipWords) return helperCharacters(text || "").slice(from, end === model.target.length ? undefined : end - model.offset).join("");
            const previous = model.project(text || "");
            const match = JSON.stringify(previous.skipped) === JSON.stringify(skips) ? previous
                : projectBookInput(model.target.slice(model.offset), previous.input, model.punctuationMode, skips);
            return match.input.slice(match.sourceToInput[from] ?? match.input.length,
                end === model.target.length ? undefined : match.sourceToInput[end - model.offset] ?? match.input.length).join("");
        };
        return { ...event, event_id: event.event_id || `book:${++this.serial}`, before: local(event.before), after: local(event.after) };
    }
    remember() {
        const context = this.helper.context, model = this.feedback();
        if (!context || context.target_id !== model.id || !this.helper.owns(this.helper.owner)) return;
        const key = `${model.location.run_id}:${model.id}:${context.word_start}:${model.offset}`;
        const path = this.helper.candidates.find(row => row.outline === this.helper.selected);
        const input = this.helper.captureInput();
        // A previous-word checkpoint ends at its last accepted edit. Later raw
        // strokes belong to the incoming word, not to an earlier-word Undo.
        input.events = input.events.slice(0, input.events.findLastIndex(row => row.kind === "input") + 1);
        this.words.delete(key); this.words.set(key, { context, input, span: path?.phrase ? path.span : null,
            phraseWord: this.phraseWord?.owner === this.helper.owner ? this.phraseWord : null });
        // Earlier-word Undo is a bounded, sentence-local RAM convenience.
        if (this.words.size > 32) this.words.delete(this.words.keys().next().value);
    }
    prepareTarget(model) {
        if (this.targetArray === model.target) return;
        this.targetArray = model.target; this.targetText = model.target.join("");
        this.targetOffsets = [0];
        for (const character of model.target) this.targetOffsets.push(this.targetOffsets.at(-1) + character.length);
    }
    before(model, start) {
        this.prepareTarget(model);
        // Everything before this target is immutable. Formatting only needs
        // its trailing context; older chapter text cannot be edited by a hint.
        if (model.punctuationMode === "auto" || model.allowSkipWords) return helperCharacters(model.literalBefore(start)).slice(-FORMAT_CONTEXT_LIMIT).join("");
        return this.targetText.slice(this.targetOffsets[Math.max(0, start - FORMAT_CONTEXT_LIMIT)], this.targetOffsets[start]);
    }
    inputFormat() {
        // The latest raw stroke can still be waiting for translation. The
        // accepted edit owns this boundary's format, even behind newer raws.
        const captured = this.latestInput?.source === "steno" && this.latestInput.detail?.format_state;
        const snapshot = this.helper.getSnapshot();
        return bookLookupFormat(captured?.profile === "book" && captured.theory === this.helper.getTheory() &&
            captured.dictionary_generation === snapshot?.generation ? captured : this.getInputFormat());
    }
    format(start, word, current = this.inputFormat()) {
        current = bookLookupFormat(current);
        const model = this.feedback(), snapshot = this.helper.getSnapshot();
        const preceding = model.offset + model.typed.length <= word.start;
        const sameDictionary = current && current.theory === this.helper.getTheory() && current.dictionary_generation === snapshot?.generation;
        const remembered = model.source === "steno" && model.formatState?.seq === current?.seq &&
            model.formatState?.theory === current?.theory && model.formatState?.dictionary_generation === current?.dictionary_generation;
        // A Book unit opens a new sentence or block. Its untouched start takes
        // the live formatter's carried state (a capital pending after "." even
        // across an image), and Enter+cap is a valid way to begin it. It leads
        // only at an untouched paragraph wrap.
        const opening = start === 0;
        const fresh = opening && !model.typed.length && !this.latestInput && !model.pendingRaw;
        const linked = sameDictionary &&
            (fresh || !current.seq || remembered || this.latestInput?.source === "steno" &&
                (this.latestInput.detail?.seq === current.seq || this.latestInput.detail?.format_state === current));
        // Enter adds no Book text, so the boundary is a newline the lookup may
        // follow but never edit.
        const before = opening ? "\n" : this.before(model, start);
        return { before, editable_start: helperCharacters(before).length,
            ...(fresh && this.isParagraphWrap() ? { paragraph_wrap: true } : {}),
            ...(preceding && sameDictionary ? { lookup_prefix: current.lookup_prefix } : {}),
            ...(preceding && linked ? { case_next: current.case_next, attach_next: current.attach_next, word_finished: current.word_finished, orthography: current.orthography, glue: current.glue,
                case_mode: current.case_mode, space_char: current.space_char, upper_carry: current.upper_carry } : {}) };
    }
    observedPrefix(context, events = this.helper.events) {
        const model = this.feedback();
        if (!model.linked || model.pendingRaw) return null;
        // A formatter rebase can consume a command that Ruby still retains for
        // this word. Only this lookup boundary's own physical journal may resume
        // its path; older commands must not be replayed a second time.
        const ids = new Set(events.filter(row => row.kind === "stroke").map(row => row.detail.strokeId));
        const rows = model.actualRows({ start: context.word_start }).filter(row => ids.has(row.id));
        return rows.length && rows.every(row => row.seq && row.text) ? rows.map(row => row.text).join("/") : "";
    }
    pendingStrokes(event) {
        const id = event?.detail?.strokeId;
        if (event?.kind !== "input" || event.source !== "steno" || !Number.isSafeInteger(id) || !this.helper.owns(this.helper.owner)) return [];
        return this.helper.events.filter(row => row.kind === "stroke" && row.detail.strokeId > id);
    }
    // A finished sentence inside a paragraph waits for the next one's first
    // stroke. Meanwhile the Helper looks up that sentence's first word, from the
    // state this one leaves: Book's word boundary keeps only the pending case.
    selectCarry(next, force = false) {
        const model = this.feedback(), helper = this.helper;
        const key = JSON.stringify([model.location.run_id, model.id, next.index, next.text]);
        if (!force && this.carry?.key === key && helper.context?.target_id === this.carry.model.id && helper.owns(helper.owner)) return;
        const hinted = this.carry?.key === key && this.carry.hinted;
        const preview = new BookFeedback();
        preview.select(next.text, `carry:${model.id}:${next.index}`, 0, { ...model.location, unit_index: next.index });
        preview.punctuationMode = model.punctuationMode;
        const word = preview.words.find(row => row.kind === "word" || row.kind === "symbol");
        if (!this.carry) this.remember();
        this.key = null; this.phraseWord = null; this.prefetch.cancel();
        if (!word) { this.carry = null; helper.retire(); return; }
        // Gap events keep only what follows the finished text, which is nothing
        // for a command and the stroke's own text for anything else.
        this.carry = { key, model: preview, text: next.text, finished: model.typed.length, hinted };
        const current = this.inputFormat(), snapshot = helper.getSnapshot();
        const linked = current && current.theory === helper.getTheory() && current.dictionary_generation === snapshot?.generation;
        const format = { before: "\n", editable_start: 1, ...(linked ? { case_next: current.case_next, case_mode: current.case_mode,
            space_char: current.space_char, upper_carry: current.upper_carry } : {}) };
        void helper.select(this.lookupContext(preview, word, 0, format));
    }
    // The wait ends: Book moved on, or Undo reopened the sentence. Strokes that
    // advanced the next sentence's outline (KPA before its word) are held for it.
    // The stroke that moved on is not: Book hands it over itself (carryWord).
    leaveCarry() {
        const carry = this.carry, helper = this.helper;
        if (!carry) return;
        this.carry = null; this.key = null;
        const own = helper.context?.target_id === carry.model.id && helper.owns(helper.owner);
        const input = own && helper.committedSteps.length ? helper.captureInput() : null;
        if (input) input.events = input.events.slice(0, input.events.findLastIndex(row => row.kind === "input") + 1);
        const run_id = this.feedback().location.run_id;
        this.carried = input?.events.length ? { run_id, text: carry.text, context: helper.context, input } : null;
        // A hint shown in the wait counts once, for the word it was for.
        this.carriedHint = carry.hinted ? { run_id, text: carry.text } : null;
        if (own) helper.retire();
    }
    carryEvent(event) {
        if (event.kind === "stroke") return event;
        const rest = text => helperCharacters(text || "").slice(this.carry.finished).join("").replace(/^\s+/u, "");
        return { ...event, event_id: event.event_id || `book:${++this.serial}`, before: rest(event.before), after: rest(event.after) };
    }
    select(event) {
        this.alignScope();
        // Hints decide what is shown, never whether a stroke is graded.
        const next = !this.closed && this.getCarryTarget();
        if (next) { this.selectCarry(next); return; }
        this.leaveCarry();
        const model = this.feedback(), word = this.word();
        if (!model.location.run_id || !model.id || this.closed) {
            if (this.key || this.helper.owner) this.clear();
            return;
        }
        // No word to guide inside a live sentence (a wrong word closed it, or a
        // skip waits): park the word's journal so an Undo back into it goes on
        // from its own strokes ("f" from TP*, then A*), not from an unseen prefix.
        if (!word || model.allowSkipWords && model.project(model.literal).skip_pending.length) {
            if (this.key || this.helper.owner) this.park();
            return;
        }
        let prefix = 0;
        while (prefix < model.typed.length && model.target[model.offset + prefix] === model.typed[prefix]) prefix++;
        let start = Math.max(model.offset, Math.min(word.start, model.offset + prefix));
        const key = `${model.location.run_id}:${model.id}:${word.start}:${model.offset}`;
        const active = this.helper.context, path = this.helper.candidates.find(row => row.outline === this.helper.selected);
        if (this.outlineHeld(this.caretWord())) return;
        let detached = null;
        // Keep a correlated multi-stroke phrase owner while its first word has
        // already translated. Record the actual empty-word boundary so a later
        // independent word path can detach with its formatter and raw journal.
        if (active?.target_id === model.id && this.helper.owns(this.helper.owner) && path?.phrase &&
            this.helper.steps.length && this.helper.steps.length <= path.steps.length && word.start > active.word_start && word.start < path.span.end) {
            if (this.phraseWord?.owner !== this.helper.owner || this.phraseWord.context.word_start !== word.start) {
                this.phraseWord = null;
                if (model.offset + model.typed.length <= word.start) {
                    const captured = this.latestInput?.source === "steno" && this.latestInput.detail?.format_state;
                    const snapshot = this.helper.getSnapshot();
                    const current = captured?.profile === "book" && captured.theory === this.helper.getTheory() &&
                        captured.dictionary_generation === snapshot?.generation ? captured : this.inputFormat();
                    const later = this.helper.events.findIndex(row => row.kind === "stroke" && row.detail.strokeId > this.latestInput?.detail?.strokeId);
                    this.phraseWord = { owner: this.helper.owner, eventOffset: later < 0 ? this.helper.events.length : later,
                        context: this.lookupContext(model, word, start, this.format(start, word, current)) };
                }
            }
            const following = this.helper.observedSteps.every((stroke, i) => path.steps[i] === stroke);
            if (following || !this.phraseWord) return;
            const checkpoint = this.phraseWord, input = this.helper.captureInput(), from = checkpoint.context.start - active.start;
            const local = text => helperCharacters(text || "").slice(from).join("");
            detached = { context: checkpoint.context, input: { ...input, events: input.events.slice(checkpoint.eventOffset).map(row =>
                row.kind === "stroke" ? row : { ...row, before: local(row.before), after: local(row.after) }) } };
        }
        // Accepting the separator before this word must not retire its raw
        // attempt just before that stroke's translated edit is correlated.
        if (!detached && this.key === key && start >= this.helper.context.start) return;
        const previous = this.helper.context;
        const pending = this.pendingStrokes(event);
        this.remember();
        const empty = model.offset + model.typed.length <= word.start;
        // Going back to an earlier word, or into one after a park (no owner),
        // continues that word's saved journal.
        let saved = detached || (!previous || word.start <= previous.word_start ? this.words.get(key) ||
            [...this.words.values()].findLast(row => row.span && row.span.start <= word.start && row.span.end >= word.end) : null);
        // Empty words use actual post-edit case, not their former starting
        // state. A phrase owner beginning earlier still owns its typed prefix.
        if (!detached && empty && saved?.context.word_start >= word.start) saved = null;
        // The sentence's first word goes on from the strokes taken while the one
        // before waited, looked up from the state that one left.
        const handoff = this.handoff; this.handoff = null;
        if (!detached && handoff && word.start === 0 && empty && !model.typed.length)
            saved = { context: { ...handoff.context, start: 0 }, input: handoff.input, span: null };
        if (saved) start = saved.context.start;
        else for (const [id, row] of this.words) if (row.context.word_start >= word.start) this.words.delete(id);
        this.key = key;
        const base = saved?.span ? { ...saved.context, preference: this.helper.settings.helper_preference,
            phrase_mode: this.helper.settings.helper_phrase_mode, capabilities: this.getCapabilities() } :
            this.lookupContext(model, word, start, saved?.context.format || this.format(start, word));
        const context = { ...base,
            ...(saved?.context.resume_formatting ? { resume_formatting: true,
                strokes: this.observedPrefix(saved.context, saved.input.events) || "" } : {}) };
        // select() installs its owner synchronously before yielding to indexes.
        void this.helper.select(context, { input: saved?.input });
        this.phraseWord = saved?.phraseWord ? { ...saved.phraseWord, owner: this.helper.owner } : null;
        const index = model.words.indexOf(word);
        this.prefetch.schedule(model.words.slice(index + 1, index + 21).map((next, i) => {
            const from = Math.max(model.offset, model.words[index + i].end), before = this.before(model, from);
            return this.lookupContext(model, next, from, { before, editable_start: helperCharacters(before).length });
        }), this.scope);
        const actual = model.typed.slice(Math.max(0, start - model.offset), context.lookahead_end === model.target.length ? undefined : context.lookahead_end - model.offset).join("");
        if (saved && !detached && event?.kind === "input") {
            if (event.detail?.strokeId && this.latestRaw?.detail?.strokeId === event.detail.strokeId)
                this.helper.observe(this.latestRaw, this.helper.owner);
            this.helper.observe(this.localEvent(event, context), this.helper.owner);
        } else if (actual !== this.helper.actual) this.helper.observe({ kind: "input", after: actual, source: model.source,
            unobserved_prefix: model.source === "steno" && /\S/u.test(actual) }, this.helper.owner);
        // select() retires the outgoing word's journal. Carry only unaccepted
        // physical events into the new owner; its edits will correlate later.
        for (const raw of pending) this.helper.observe(raw, this.helper.owner);
    }
    lookupContext(model, word, start, format) {
        const maxWords = this.helper.getTheory() === "lapwing" ? 7 : 4;
        this.prepareTarget(model);
        const phraseEnds = [], symbolEnds = [];
        let words = 0, attachedEnd = word.end;
        for (let i = model.words.indexOf(word) + 1; i < model.words.length; i++) {
            const row = model.words[i];
            if (row.end - start > 128) break;
            // Keep feedback owners separate while allowing one effective entry
            // to finish a word plus punctuation, or several attached symbols.
            if (row.kind === "symbol") {
                if (row.start === attachedEnd) {
                    phraseEnds.push(row.end); attachedEnd = row.end;
                    if (!words) symbolEnds.push(row.end);
                }
                continue;
            }
            if (words >= maxWords - 1) break;
            if (row.kind !== "word" || row.end <= word.end) continue;
            if (model.target.slice(start, row.end).join("").trim().split(/\s+/u).length > maxWords) break;
            words++; phraseEnds.push(row.end);
            attachedEnd = row.end;
        }
        return { ...model.location, run_id: model.location.run_id, target_id: model.id, word_id: `${model.id}:${word.start}`,
            word_start: word.start, word_end: word.end, text: this.targetText, start, end: word.end,
            phrase_ends: phraseEnds, symbol_ends: symbolEnds, lookahead_end: phraseEnds.at(-1) ?? word.end, phrase_mode: this.helper.settings.helper_phrase_mode,
            run_end: model.target.length, preference: this.helper.settings.helper_preference, format,
            capabilities: this.getCapabilities(), whitespace: "book", punctuation_mode: model.punctuationMode || "strict" };
    }
    observe(event) {
        if (this.closed) return;
        const model = this.feedback();
        // A valid prefix of the next word is not evidence against the omitted
        // word. Wait for its whole translation before selecting a new owner.
        if (model.allowSkipWords && model.project(model.literal).skip_pending.length) { this.park(); return; }
        event = this.feedback().projectEvent?.(event) || event;
        this.alignScope();
        if (event.kind === "stroke") this.latestRaw = event;
        else this.latestInput = event;
        if (this.carry) { this.observeCarry(event); return; }
        // Preserve the prior word's accepted edit before following its new caret.
        if (!this.key) this.select();
        // A clear during the wait (a dropped stroke) leaves no carry until this select.
        if (this.carry) { this.observeCarry(event); return; }
        const context = this.helper.state?.target;
        if (context && context.target_id === model.id) {
            this.helper.observe(this.localEvent(event, context), this.helper.owner);
        }
        // A misplaced Enter is graded a miss by this owner first. Then the word is
        // looked up again from the state it left, so the hint goes on from there
        // (the word alone under its capital, or HRO*ER to take the capital back).
        if (event.detail?.misplaced) this.render(this.helper.state);
        this.reconcileFormat(event);
        this.select(event);
        this.render(this.helper.state);
    }
    // A stroke while the finished sentence waits. A command (KPA before the next
    // word) is graded against the next sentence's outline. A stroke that reopens
    // the sentence (Undo, a fix) hands it back to its own word Helper, which
    // starts over from the text, as it did while closed for the wait.
    observeCarry(event) {
        const next = this.getCarryTarget();
        if (!next) { this.leaveCarry(); this.carried = null; this.select(); this.render(this.helper.state); return; }
        this.selectCarry(next);
        if (this.carry && this.helper.context?.target_id === this.carry.model.id) {
            this.helper.observe(this.carryEvent(event), this.helper.owner);
            // A command off the outline (HRO*ER before "The") still changes the case
            // the next word gets: look that word up again from the state it left.
            if (this.carryFormatChanged(event)) this.selectCarry(next, true);
        }
        this.render(this.helper.state);
    }
    carryFormatChanged(event) {
        const helper = this.helper, context = helper.context, current = this.inputFormat(), detail = event.detail;
        if (event.kind !== "input" || event.source !== "steno" || !detail?.seq || current?.profile !== "book" ||
            current.seq !== detail.seq && !detail.undo || !helper.owns(helper.owner)) return false;
        const expected = helper.steps.length ? helper.resolver?.evaluate(helper.steps.join("/"), context.format, context.capabilities).format : context.format;
        const defaults = { case_next: null, case_mode: null, space_char: " ", upper_carry: false };
        return !!expected && Object.entries(defaults).some(([key, value]) => (expected[key] ?? value) !== (current[key] ?? value));
    }
    reconcileFormat(event) {
        const helper = this.helper, context = helper.context, current = this.inputFormat(), detail = event.detail;
        if (event.kind !== "input" || event.source !== "steno" || !detail?.seq || current?.profile !== "book" ||
            current.seq !== detail.seq && !detail.undo || !context || !helper.owns(helper.owner)) return;
        const word = this.word();
        if (!word || word.start < context.word_start) return;
        // A wrong text stroke can also change glue/case. Keep its actual error
        // feedback until correction instead of treating it as an unseen command.
        const model = this.feedback(), empty = model.offset + model.typed.length <= word.start;
        if (helper.confirmedMismatch && !empty) return;
        if (helper.unobservedPrefix && !empty) return;
        const expected = helper.steps.length ? helper.resolver?.evaluate(helper.steps.join("/"), context.format, context.capabilities).format : context.format;
        const defaults = { case_next: null, attach_next: false, word_finished: true, orthography: true, glue: false, case_mode: null, space_char: " ", upper_carry: false };
        const changed = expected && Object.entries(defaults).some(([key, value]) => (expected[key] ?? value) !== (current[key] ?? value));
        const gap = detail.silent && helper.lastProgressStroke !== detail.strokeId;
        if (!gap && !changed && !helper.unobservedPrefix && !(detail.undo && context.resume_formatting)) return;
        if (empty) {
            // The current word is still empty, so resolve from the actual new
            // formatter state. A valid observed command path needs no rebase.
            this.remember();
            for (const [key, row] of this.words) if (row.context.word_start >= word.start) this.words.delete(key);
            const pending = this.pendingStrokes(event);
            this.key = null; helper.retire(); this.select();
            for (const raw of pending) helper.observe(raw, helper.owner);
        } else {
            // Feedback waits for the newest raw edit, but the Helper journal
            // can already prove an older accepted prefix ahead of queued raws.
            const accepted = !detail.undo && helper.lastDetail?.strokeId === detail.strokeId && helper.raw.has(detail.strokeId);
            const strokes = this.observedPrefix(context) || accepted && helper.committedObserved.join("/");
            const trial = strokes && helper.resolver?.evaluate(strokes, context.format, context.capabilities);
            const canonical = text => String(text).normalize("NFC").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\s+/gu, " ");
            const trialText = trial?.supported ? canonical(trial.text) : "";
            const sameActual = trial?.supported && (trialText === helper.actual ||
                model.punctuationMode === "auto" && comparePunctuation(helper.actual, trialText, "auto").complete);
            if (sameActual &&
                Object.entries(defaults).every(([key, value]) => (trial.format[key] ?? value) === (current[key] ?? value))) {
                // The renderer's accepted raw ledger already handles replacements
                // and Undo. Verify that exact physical prefix, then continue the
                // same canonical target from it, including the formatting action.
                const input = helper.captureInput();
                this.remember();
                void helper.select({ ...context, resume_formatting: true, strokes }, { input });
                return;
            }
            // A non-path command split a partially typed outline. The remaining
            // strokes cannot be verified against the old physical prefix.
            helper.observe({ kind: "input", after: helper.actual, source: "steno", unobserved_prefix: true }, helper.owner);
        }
    }
    configure(settings) {
        this.helper.configure(settings);
        this.select(); this.render(this.helper.state);
    }
    // `park`: Book only stands the Helper aside inside the live sentence (a skip
    // pending, the wait for Enter). The words keep their journals for an Undo.
    state(active, canInput, { park = false } = {}) {
        this.closed = !active;
        if (!active) { if (park) this.park(); else this.clear(); return; }
        this.helper.pause(!canInput); this.held = !canInput;
        this.select(); this.render(this.helper.state);
    }
    ownsWord(state, start, end) {
        const target = state.target;
        if (start == null || end == null) return false;
        if (target.word_start === start && target.word_end === end) return true;
        const path = state.candidates.find(row => row.outline === state.selected);
        // A verified phrase can retain its earlier owner while typing a later
        // word. It needs an actual matching prefix, not just a lookahead span.
        return !!(path?.phrase && path.span.start === target.start && target.word_start < start && end <= path.span.end &&
            state.step > 0 && state.step <= path.steps.length && this.helper.steps.length === state.step &&
            this.helper.steps.every((stroke, i) => path.steps[i] === stroke));
    }
    // The next sentence's hint while this one waits. Only the tape takes its
    // grades: the finished sentence's Ruby is done, and the next one isn't shown yet.
    renderCarry(state) {
        const owned = this.helper.owns(state.owner);
        const tape = owned ? this.tape(state, true) : null;
        const signature = JSON.stringify([{ tape }, this.held, this.closed]);
        if (tape && signature !== this.lastPresentation) { this.present({ tape }, state); this.lastPresentation = signature; }
        if (owned && state.reveal?.visible && this.carry) this.carry.hinted = true;
        this.presentState(state, { active: owned && !this.closed, valid: owned, paused: this.held, preview: true });
    }
    // The tape grade for the latest linked stroke, if the state grades it.
    tape(state, owned) {
        const model = this.feedback();
        const linked = owned && !this.closed && state.input?.association === "linked" && state.input.source === "steno" &&
            state.input.stroke_id === this.latestInput?.detail?.strokeId && state.input.translation_seq === this.latestInput?.detail?.seq &&
            model.linked && model.raw?.strokeId === state.input.stroke_id && state.input.outline && !this.latestInput?.detail?.undo;
        if (!linked || !(["partial", "accepted"].includes(state.phase) || state.phase === "error" && ["stroke", "format", "place"].includes(state.comparison?.kind))) return null;
        const comparison = state.phase === "error" ? state.comparison : null;
        const selected = state.candidates.find(row => row.outline === (comparison?.outline ?? state.selected));
        const actual = this.latestRaw?.detail?.strokeId === state.input.stroke_id ? this.latestRaw.detail.outline : state.input.outline;
        const translated = this.helper.resolver?.lookup(normalizeOutline(this.latestInput.detail.outline).split("/"), false)?.entry ||
            this.helper.resolver?.lookup(normalizeOutline(actual).split("/"), false)?.entry;
        const translatedText = translated?.text ?? translated?.ops?.filter(op => op.type === "text").map(op => op.text).join("");
        const letterEntry = entry => {
            const text = entry?.text ?? entry?.ops?.filter(op => op.type === "text").map(op => op.text).join("");
            return !!entry?.ops?.some(op => op.type === "text" && op.glue) && helperCharacters(text || "").length === 1 && /\p{L}/u.test(text);
        };
        const spelled = letterEntry(translated);
        // A fingerspelled word misses one letter at a time: the expected stroke is a letter.
        const missLetter = comparison?.kind === "stroke" && !!comparison.expected &&
            letterEntry(this.helper.resolver?.lookup(normalizeOutline(comparison.expected).split("/"), false)?.entry);
        const kind = translated?.supported ? !translatedText ? "command" :
            spelled ? "fingerspell" : /[\p{L}\p{N}]/u.test(translatedText) ? "word" : "symbol" : null;
        // Compare the actual accepted stroke, never the next hint. The tape
        // keeps this evidence after the helper follows the next word.
        return { stroke_id: state.input.stroke_id, seq: state.input.translation_seq,
            actual, expected: comparison?.kind === "stroke" ? comparison.expected : actual,
            // A misplaced command is a whole miss, never a partial one.
            // Which grade it was: only a wrong stroke ("stroke") reddens the
            // word at once; a case fix or a misplaced Enter does not.
            // A slip one retro stroke fixes (case or space, with that fix on the
            // board) is not a miss: the word goes on to its fix. It reads partial.
            isMiss: !!comparison && !comparison.fixable, ...(comparison && !comparison.fixable ? { miss_kind: comparison.kind } : {}),
            ...(missLetter ? { miss_letter: true } : {}), isPartial: comparison?.kind === "format" || !!comparison?.fixable || !!comparison && comparison.kind !== "place" && selected?.steps.length > 1,
            ...(kind ? { ruby_kind: kind } : {}) };
    }
    render(state) {
        if (!this.helper || !state) return;
        const model = this.feedback(), target = state.target;
        if (this.carry && target?.target_id === this.carry.model.id) return this.renderCarry(state);
        const current = target && target.target_id === model.id && target.run_id === model.location.run_id && this.helper.owns(state.owner);
        // Accepted Ruby can still belong to the completed word while the hint
        // already follows the next caret. Fence those two consumers separately.
        const word = model.context(), caret = this.word();
        const feedbackCurrent = current && this.ownsWord(state, word.word_start, word.word_end);
        const hintCurrent = current && caret && this.ownsWord(state, caret.start, caret.end);
        const detail = { ...word, clear: true, fill: true,
            colour: this.helper.settings.helper_ruby,
            grade_scope: this.scope || null,
            continuing: !!(feedbackCurrent && word.word_kind !== "symbol" && target.word_start === word.word_start && state.phase === "partial") };
        const tape = this.tape(state, feedbackCurrent);
        if (tape) detail.tape = tape;
        const signature = JSON.stringify([detail, this.held, this.closed]);
        if (signature !== this.lastPresentation) {
            this.present(detail, state); this.lastPresentation = signature;
        }
        this.presentState(state, { active: !!current && !this.closed, valid: !!hintCurrent, paused: this.held,
            ...(this.seenHint && hintCurrent && target.word_start === 0 ? { seen: true } : {}) });
    }
    // The Enter that closes a completed unit, while Book waits for it. `capital`
    // says whether the next text unit begins with a capital letter.
    enterHint(capital = true) {
        const resolver = this.helper.resolver, snapshot = this.helper.getSnapshot();
        if (this.helper.settings.helper_timing === "off" || !resolver || resolver.disposed ||
            resolver.theory !== this.helper.getTheory() || resolver.generation !== snapshot?.generation) { void this.helper.warm(); return null; }
        const [best] = resolver.enterPaths(this.getInputFormat() || {}, capital);
        return best ? { ...best, capital } : null;
    }
    retry() {
        if (this.closed || !this.helper.context) return;
        const context = this.helper.context;
        return this.helper.select({ ...context, ...(context.resume_formatting ? { strokes: this.observedPrefix(context) || "" } : {}) },
            { input: this.helper.captureInput() });
    }
    park() {
        if (this.carry) { this.leaveCarry(); return; }
        this.remember();
        // Only the journals stay: the next owner links to the live formatter
        // afresh, as after a clear (an Undo can bring back R*R's capital).
        this.key = null; this.phraseWord = null; this.latestRaw = this.latestInput = null;
        if (this.helper.owner) this.helper.retire();
    }
    clear({ release = false } = {}) {
        this.prefetch.cancel();
        this.targetArray = this.targetText = this.targetOffsets = null;
        this.helper.targetText.clear(); this.helper.resolver?.targetText?.clear();
        this.key = null; this.scope = this.scopeLocation = null; this.words.clear(); this.phraseWord = null; this.latestRaw = null; this.latestInput = null;
        // Held strokes outlive a clear between sentences (Book clears as it moves
        // on); the next sentence's scope takes or drops them.
        this.carry = null; if (release) this.carried = this.carriedHint = this.handoff = null;
        // Candidate cache keys/results contain Book text/format context. Keep
        // them inside the live run; a closed owner needs no retained preview.
        this.helper.resolver?.cache?.clear();
        this.helper.resolver?.templates?.clear();
        this.helper.resolver?.reverseCache?.clear();
        this.helper.retire({ release });
    }
    release() { this.closed = true; this.clear({ release: true }); }
    dispose() { this.closed = true; this.clear(); this.helper.dispose(); this.present = this.presentState = () => {}; }
    // DEBUG Helper dump: each word of these units looked up as the live Helper would
    // ask for it when the writer follows its hints. The book's own text comes before
    // it, and the format the previous word's hint leaves (a capital after ".")
    // carries on. The first unit starts with nothing pending, like a run.
    // Every candidate in the Helper's order, the board's word and command
    // choices, and every blocked outline with its reason.
    async debugLookup(units, punctuationMode = "strict") {
        const snapshot = this.helper.getSnapshot(), theory = this.helper.getTheory();
        if (!snapshot || snapshot.complete === false || snapshot.theory !== theory) return { available: false, reason: "dictionary not ready" };
        const resolver = await this.helper.prepareResolver(snapshot), signal = new AbortController().signal;
        const rows = [];
        let carried = {};
        for (const [index, unit] of units.entries()) {
            const model = new BookFeedback();
            model.select(unit.text, `helper-dump:${index}`, 0, { run_id: "helper-dump" });
            model.punctuationMode = punctuationMode;
            const words = [];
            // Like live typing, each lookup starts where the previous word ended,
            // so the separating space belongs to this word's own strokes.
            let from = 0;
            for (const word of model.words.filter(row => row.kind === "word" || row.kind === "symbol")) {
                const before = from === 0 ? "\n" : this.before(model, from);
                const context = this.lookupContext(model, word, from, { before, editable_start: helperCharacters(before).length, ...carried });
                from = word.end;
                const result = await resolver.resolve({ ...context, strokes: "" }, { signal });
                const span = path => model.target.slice(path.span.start, path.span.end).join("");
                const target = model.target, ordered = this.helper.order(result.candidates || []);
                // The hint for this word alone decides what the next word starts from.
                const hint = ordered.find(path => path.span.end === word.end), after = hint?.format_after;
                carried = after ? { case_next: after.case_next, attach_next: after.attach_next, word_finished: after.word_finished, orthography: after.orthography,
                    glue: after.glue, case_mode: after.case_mode, space_char: after.space_char, upper_carry: after.upper_carry } : {};
                const board = ordered[0] ? helperBoardChoices(ordered.slice(1).filter(path => path.span.start === ordered[0].span.start), ordered[0], ordered) : null;
                words.push({ text: target.slice(word.start, word.end).join(""), start: word.start, end: word.end, kind: word.kind,
                    marked: `${target.slice(0, word.start).join("")}|${target.slice(word.start, word.end).join("")}|${target.slice(word.end).join("")}`,
                    available: !!result.available, reason: result.reason || null, limited: !!result.limited,
                    pending: context.format.case_next || null,
                    board: board && { hint: ordered[0].outline, words: board.words.map(row => row.label), commands: board.commands.map(row => row.label),
                        endings: board.endings, fold: board.fold },
                    // As the board reads them: one ending's strokes together (EUPB/TKAEUT/-Z, -S).
                    outlines: helperOutlineLabels(ordered),
                    candidates: ordered.map(path => ({ outline: path.outline, text: path.text,
                        parts: (path.provenance || []).map(row => row.outline), ...(path.phrase ? { phrase: span(path) } : {}),
                        notes: path.steps.map((stroke, i) => path.step_notes?.[i] ? `${stroke}: ${path.step_notes[i]}` : null).filter(Boolean),
                        direct: !!path.direct, passing: !!path.passing,
                        ranks: { command: path.command_rank, composition: path.composition_rank, case: path.case_rank, guidance: path.guidance_rank,
                            formatting: path.formatting_rank, punctuation: path.punctuation_rank, fold: path.fold_rank } })),
                    blocked: (result.blocked || []).map(row => ({ outline: row.outline, reason: row.reason })) });
            }
            rows.push({ ...unit, words });
        }
        return { available: true, theory, units: rows };
    }
}
