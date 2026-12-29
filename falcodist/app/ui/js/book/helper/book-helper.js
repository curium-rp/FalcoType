import { getStenoDictionarySnapshot } from "../../steno-app/steno-dict.js";
import { attemptedOutline, followsOutline, strokeOverlap } from "../../steno/outline-preference.js";
import { HelperResolver, HelperTextCache, helperCharacters, orderHelperPaths, normalizeOutline, parseStrokeKeys, retainErrorRevealOnUndo, shouldRevealHint } from "../../steno/index.js";
import { punctuationKey, punctuationPrefix } from "../../steno/punctuation.js";
import { helperSettings } from "../../settings/helper-settings.js";

const sameText = (a, b) => helperCharacters(a).join("") === helperCharacters(b).join("");
const freeze = value => { if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
// Typed strokes pick the outline they follow (outline-preference.js).
const pathFollows = (steps, path) => followsOutline(steps, path.steps);
const token = detail => detail?.strokeId ? `stroke:${detail.strokeId}` : detail?.seq ? `seq:${detail.seq}` : null;

/** Book-owned observer. It never changes accepted input or sends a practice,
 * clock, translator or Reader command. Timers only publish presentation state. */
export class BookHelper {
    constructor({ getTheory, getSnapshot = getStenoDictionarySnapshot, createResolver = (snapshot, options) => HelperResolver.create(snapshot, options), onState = () => {},
        settings = {}, now = () => performance.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id) } = {}) {
        if (typeof getTheory !== "function") throw new TypeError("Book helper requires Layout's theory provider");
        Object.assign(this, { getTheory, getSnapshot, createResolver, onState, now, setTimer, clearTimer });
        this.settings = helperSettings(settings); this.paused = false;
        this.targetText = new HelperTextCache();
        // The symbol system in use. It outlives the word, like the writer's habit.
        this.symbolSystem = "lesson";
        this.errorWords = new Set(); this.errorRunId = null;
        this.generation = 0; this.dictionaryEpoch = 0; this.listeners = []; this.retire();
        void this.warm();
    }
    get state() { return this.value; }
    get owner() { return this.ownerValue; }
    wordErrorKey(context = this.context) {
        if (!context) return "";
        return `${context.run_id}:${context.word_id || context.target_id}`;
    }
    sameText(a, b) { return sameText(punctuationKey(a, this.context?.punctuation_mode), punctuationKey(b, this.context?.punctuation_mode)); }
    // Whether `prefix` cleanly starts `text` (I've starts I’ve), punctuation as the book grades it.
    startsWith(text, prefix) { return punctuationPrefix(text, prefix, this.context?.punctuation_mode); }
    // The writer's strokes pick the symbol system: a mark with a starter chord
    // switches hints to it, and a mark without one switches back. Only a stroke that
    // fits this symbol counts, not one inside a word's outline (PREPB in A/PREPB/TEUS)
    // or a misstroke. A starter stroke nothing else could write for the same span
    // (” in a strict book, one stroke for "!!!!") was no choice, so it doesn't count.
    noteSymbolSystem(outline) {
        const system = this.resolver?.symbolSystemOf(outline);
        const stroke = system && this.candidates.find(path => path.outline === outline && path.symbol_only && path.steps.length === 1);
        if (!stroke) return;
        if (system !== "lesson") {
            const strokes = this.candidates.filter(path => path.symbol_only && path.steps.length === 1 && path.span.end === stroke.span.end);
            const best = Math.min(...strokes.map(path => path.next_rank || 0));
            if (!strokes.some(path => !path.emily && (path.next_rank || 0) === best)) return;
        }
        this.symbolSystem = system;
    }
    order(paths, selected = "") { return orderHelperPaths(paths, this.context?.preference || this.settings.helper_preference, selected, this.settings.helper_phrase_mode, this.symbolSystem); }
    publish(phase, extra = {}) {
        if (this.disposed) return this.value;
        const current = this.context;
        if (phase === "error") {
            this.errorRevealed = true;
            const key = this.wordErrorKey(current);
            if (key) this.errorWords.add(key);
        } else if (phase === "accepted") {
            const key = this.wordErrorKey(current);
            if (key) this.errorWords.delete(key);
        }
        // On a route that types the word and then fixes it (KAT, then KPA*D), the
        // fix is shown when it is due, as an error would show it: the writer
        // needs it, though nothing was wrong.
        const route = phase === "partial" && this.candidates?.find(path => path.outline === this.selected);
        const due = route?.repair_rank ? route.step_operations?.[this.steps?.length || 0] || [] : [];
        if (due.includes("retro-case") || due.includes("retro-space")) this.errorRevealed = true;
        this.presentation = { phase, extra };
        const loading = phase === "loading" || !!this.resolveResult?.loading;
        const settling = !!this.resolveResult?.loading && phase !== "error";
        const eligible = !!current && !!extra.expected && !settling && !["loading", "accepted", "unavailable"].includes(phase);
        if (!eligible || this.settings.helper_timing !== "delay") this.stopDelay();
        else if (this.remaining === null) this.remaining = this.settings.helper_delay_ms;
        const mode = this.settings.helper_timing;
        const visible = eligible && shouldRevealHint({
            timing: mode,
            errorRevealed: this.errorRevealed,
            delayReady: this.remaining <= 0,
        });
        this.value = freeze({ phase, loading, owner: this.ownerValue, target: current, candidates: this.candidates || [], blocked: this.resolveResult?.blocked || [],
            selected: this.selected || null, step: this.steps?.length || 0, expected: null, actual: null,
            input: { source: this.source || "unknown", stroke_id: this.lastStroke || null, translation_seq: this.lastDetail?.seq ?? null,
                outline: this.raw?.get(this.lastStroke)?.outline || null,
                association: this.raw?.has(this.lastStroke) && this.lastDetail?.strokeId === this.lastStroke ? "linked" : "unknown" },
            comparison: null, ...extra, reveal: { eligible, visible,
                reason: mode === "off" ? "off" : visible ? this.errorRevealed ? "error" : mode : this.paused ? "paused" : mode,
                remaining_ms: this.remaining } });
        if (eligible && mode === "delay" && !visible && !this.paused && this.timer == null) {
            const owner = this.ownerValue, timerEpoch = this.timerEpoch; this.due = this.now() + this.remaining;
            this.timer = this.setTimer(() => {
                if (timerEpoch !== this.timerEpoch) return;
                this.timer = null;
                if (!this.owns(owner) || this.paused) return;
                this.remaining = 0; this.redraw();
            }, this.remaining);
        }
        try { this.onState(this.value); } catch (error) { this.observerError = String(error.message || error); }
        return this.value;
    }
    stopDelay() { if (this.timer != null) this.clearTimer(this.timer); this.timer = null; this.due = null; this.timerEpoch = (this.timerEpoch || 0) + 1; }
    redraw() { if (this.presentation) this.publish(this.presentation.phase, this.presentation.extra); }
    configure(values) {
        const next = helperSettings({ ...this.settings, ...values });
        if (JSON.stringify(next) === JSON.stringify(this.settings)) return;
        const timingChanged = next.helper_timing !== this.settings.helper_timing || next.helper_delay_ms !== this.settings.helper_delay_ms;
        const preferenceChanged = next.helper_preference !== this.settings.helper_preference || next.helper_phrase_mode !== this.settings.helper_phrase_mode;
        this.settings = next;
        if (next.helper_timing !== "off") void this.warm();
        if (preferenceChanged && this.context) {
            this.context = freeze({ ...this.context, preference: next.helper_preference, phrase_mode: next.helper_phrase_mode });
            this.candidates = this.order(this.candidates);
            const valid = this.candidates.filter(path => pathFollows(this.steps, path));
            this.selected = this.order(valid, this.userSelected || this.context.selected)[0]?.outline || this.selected;
        }
        if (!timingChanged) { this.classify(); return; }
        this.stopDelay(); this.remaining = null; this.errorRevealed = false; this.errorWords.clear(); this.classify();
    }
    pause(value) {
        if (this.paused === !!value) return;
        if (value && this.timer != null) this.remaining = Math.max(0, this.due - this.now());
        this.stopDelay(); this.paused = !!value; this.redraw();
    }
    progress(id) {
        if (this.replaying) { if (id) this.replayedProgress.add(id); return; }
        if (id && this.progressSeen.has(id)) return;
        if (id) this.progressSeen.add(id);
        this.stopDelay(); this.remaining = null;
    }
    retire({ release = false } = {}) {
        this.pendingFix = null;
        this.lookup?.abort(); this.lookup = null; this.generation++;
        this.cancelObserved(); this.observedCandidates = new Map(); this.checkedPrefixes = new Set(); this.observedFailure = null;
        if (release) { this.releaseIndex(); this.errorWords.clear(); this.errorRunId = null; }
        this.stopDelay(); this.remaining = null; this.errorRevealed = false; this.progressSeen = new Set();
        this.context = null; this.ownerValue = null; this.candidates = []; this.selected = null; this.userSelected = null;
        this.events = []; this.inputLimited = false; this.resetInput();
        this.resolveResult = null;
        this.publish("unavailable", { reason: "no_target" });
    }
    resetInput() {
        this.steps = []; this.actual = ""; this.source = "unknown"; this.seen = new Set(); this.raw = new Map(); this.history = [];
        this.observedSteps = []; this.committedObserved = []; this.ledger = [];
        this.lastStroke = 0; this.committedSteps = []; this.lastDetail = null; this.confirmedMismatch = false;
        this.lastProgressStroke = 0;
        this.mistake = this.restoredComparison = this.restoredProof = null;
        this.unobservedPrefix = false; this.misplaced = null;
    }
    changeSource(source) {
        if (this.source === source) return;
        // Accepted mixed-source text remains authoritative. Its old physical
        // associations cannot grade a later edit or be revived by Undo.
        this.raw.clear(); this.history = []; this.steps = []; this.committedSteps = []; this.lastDetail = null;
        this.observedSteps = []; this.committedObserved = []; this.ledger = [];
        this.mistake = this.restoredComparison = this.restoredProof = null;
        const keepWordReveal = this.settings.helper_timing === "on-error" && this.errorWords.has(this.wordErrorKey());
        if (!this.replaying) { this.cancelObserved(); this.stopDelay(); this.remaining = null; this.errorRevealed = keepWordReveal; }
        this.source = source;
    }
    captureInput() {
        return { theory: this.ownerValue?.theory, dictionary_generation: this.ownerValue?.dictionary_generation,
            inputLimited: this.inputLimited, events: structuredClone(this.events) };
    }
    releaseIndex() {
        this.indexBuild?.controller.abort(); this.indexBuild = null;
        this.resolver?.dispose(); this.resolver = null;
        this.targetText.clear();
    }
    prepareResolver(snapshot) {
        if (this.resolver?.theory === snapshot.theory && this.resolver.generation === snapshot.generation && !this.resolver.disposed)
            return Promise.resolve(this.resolver);
        if (this.indexBuild?.theory === snapshot.theory && this.indexBuild.generation === snapshot.generation) return this.indexBuild.promise;
        this.releaseIndex();
        const slot = { theory: snapshot.theory, generation: snapshot.generation, controller: new AbortController() };
        this.indexBuild = slot;
        // Indexes belong to the dictionary generation, not the current word.
        // Fast target changes share this build instead of continually aborting
        // and restarting it. Closing Book or changing dictionaries cancels it.
        slot.promise = Promise.resolve().then(() => this.createResolver(snapshot, { signal: slot.controller.signal })).then(resolver => {
            if (this.disposed || this.indexBuild !== slot || slot.controller.signal.aborted ||
                this.getTheory() !== slot.theory || this.getSnapshot()?.generation !== slot.generation) {
                resolver.dispose(); throw new DOMException("Helper dictionary index retired", "AbortError");
            }
            if (resolver.theory !== slot.theory || resolver.generation !== slot.generation) {
                resolver.dispose(); throw new Error("Helper dictionary generation mismatch");
            }
            this.resolver = resolver; return resolver;
        }).finally(() => { if (this.indexBuild === slot) this.indexBuild = null; });
        return slot.promise;
    }
    // With hints off nothing is built ahead: Book's first lookup builds the index
    // to grade with, and prefetch then shares it.
    async warm() {
        if (this.disposed || this.settings.helper_timing === "off" && !this.resolver && !this.indexBuild) return null;
        const snapshot = this.getSnapshot();
        if (!snapshot || snapshot.complete === false || snapshot.installed === false || snapshot.theory !== this.getTheory()) return null;
        try { return await this.prepareResolver(snapshot); }
        catch (error) { if (error.name !== "AbortError") this.observerError = String(error.message || error); return null; }
    }
    replayInput() {
        if (!this.events.length) return;
        // Replay the bounded observations with the current candidates. This
        // retains silent/untranslated prefixes, replacements and Undo without
        // inferring strokes from text or restarting a reveal timer.
        this.resetInput(); this.replaying = true; this.replayedProgress = new Set();
        try { for (const event of this.events) this.observe(event, this.ownerValue); }
        finally { this.replaying = false; }
        // Newly discovered valid partials count once. Replaying an already
        // known raw/edit pair cannot postpone the same step's existing wait.
        for (const id of this.replayedProgress) this.progress(id);
        this.replayedProgress = null;
    }
    applyCandidates(result) {
        const merged = new Map([...result.candidates, ...this.observedCandidates.values()].map(path => [path.outline, path]));
        const changed = merged.size !== this.candidates.length || this.candidates.some(path => merged.get(path.outline) !== path);
        this.candidates = this.order([...merged.values()]); this.resolveResult = result;
        this.selected = this.order(this.candidates, this.userSelected || this.context.selected)[0]?.outline || null;
        if (changed) this.replayInput();
    }
    cancelObserved() { this.observedJob?.controller.abort(); this.observedJob = null; }
    verifyObserved() {
        // A reverse lookup's recommendation list is bounded. A linked, actually
        // entered alternate prefix gets its own forward-verified continuation;
        // it is never graded against that list while verification is pending.
        if (this.replaying || !this.resolver || !this.context || this.source !== "steno" || this.unobservedPrefix || this.inputLimited) return;
        const stroke = this.raw.get(this.lastDetail?.strokeId);
        if (!stroke || stroke.id !== this.lastStroke || this.lastDetail.undo || !this.observedSteps.length ||
            this.candidates.some(path => pathFollows(this.observedSteps, path))) return;
        const outline = this.observedSteps.join("/");
        if (this.checkedPrefixes.has(outline) || this.observedJob?.outline === outline) return;
        const result = this.resolver.evaluate(outline, this.context.format, this.context.capabilities);
        if (!result.supported || !this.actual || !this.sameText(result.text.trim(), this.actual.trim())) return;
        const goal = this.targetText.characters(this.context.text).slice(this.context.start ?? 0, this.context.end).join("").trim();
        const output = result.text.trim();
        if (this.sameText(output, goal)) return;
        let shared = 0; while (shared < output.length && output[shared] === goal[shared]) shared++;
        // Text prefixes and productive suffix rewrites need composition
        // search. Exact dictionary continuations below can also replace other
        // temporary text; unrelated wrong words/case still get immediate feedback.
        // Orthography can replace the tail of the current word, not erase a
        // separator and a later word (end up -> ended). Such input still gets
        // the exact dictionary-continuation check below, if one exists.
        // The suffix must really write the rest: make + ing reaches making, while
        // cat + ity is not city, so that wrong word is graded at once.
        const suffix = shared > 0 && !/\s/u.test(output.slice(shared)) && output.length - shared <= 3 && [...Array(Math.min(3, goal.length - shared)).keys()]
            .some(i => (this.resolver.lexemes.get(goal.slice(shared + i).toLowerCase()) || []).some(row => {
                if (!row.entry.ops.some(op => op.suffix)) return false;
                const trial = this.resolver.evaluate(`${outline}/${row.outline}`, this.context.format, this.context.capabilities);
                return trial.supported && this.sameText(trial.text.trim(), goal);
            }));
        // Exact dictionary continuations may replace a whole temporary word
        // (depersonalizing -> depersonalising). Check those physical paths
        // before the text-prefix heuristic can turn the valid press into an error.
        const characters = this.targetText.characters(this.context.text);
        const dictionaryContinuation = !this.startsWith(goal, output) && !suffix && [this.context.end, ...(this.context.phrase_ends || [])].some(end => {
            const target = characters.slice(this.context.start ?? 0, end).join("").trim();
            let checked = 0;
            for (const steps of this.resolver.directContinuations(target, this.observedSteps, this.context.punctuation_mode)) {
                // A repeated wrong word may share a physical tail with a real
                // outline but leave extra text in front of it. Prove that the
                // continuation can finish this target before deferring grading.
                // Larger alias sets remain neutral for the bounded async check.
                if (checked++ >= this.resolver.limits.alternatives) return true;
                const trial = this.resolver.evaluate(steps.join("/"), this.context.format, this.context.capabilities);
                if (trial.supported && this.sameText(trial.text.trim(), target)) return true;
            }
            return false;
        });
        if (!this.startsWith(goal, output) && !suffix && !dictionaryContinuation) return;
        this.cancelObserved();
        const owner = this.ownerValue, job = { outline, stroke: stroke.id, controller: new AbortController() };
        this.observedJob = job;
        const current = () => this.observedJob === job && this.owns(owner) && !job.controller.signal.aborted;
        const merge = partial => {
            if (!current()) return;
            for (const path of partial.candidates) this.observedCandidates.set(path.outline, path);
            this.applyCandidates(this.resolveResult || { candidates: [], loading: true }); this.classify();
        };
        void this.resolver.resolve({ ...this.context, strokes: outline, observed: true }, { signal: job.controller.signal, onCandidates: merge })
            .then(result => { if (current()) {
                merge(result); this.checkedPrefixes.add(outline);
                if (!result.available) this.observedFailure = { stroke: job.stroke, reason: result.limited ? "search_limit" : "input_context" };
            } })
            .catch(error => { if (current() && error.name !== "AbortError") {
                this.observerError = String(error.message || error);
                this.observedFailure = { stroke: job.stroke, reason: "lookup_failed" };
            } })
            .finally(() => { if (current()) { this.observedJob = null; this.classify(); } });
    }
    async select(context, { input } = {}) {
        if (this.disposed) return;
        this.retire();
        if (!context?.run_id || !context?.target_id || typeof context.text !== "string") throw new TypeError("Helper target needs canonical run/target identity and text");
        const snapshot = this.getSnapshot(), theory = this.getTheory();
        if (this.indexBuild && (this.indexBuild.theory !== theory || this.indexBuild.generation !== snapshot?.generation) ||
            this.resolver && (this.resolver.theory !== theory || this.resolver.generation !== snapshot?.generation)) this.releaseIndex();
        this.context = freeze(structuredClone({ ...context, theory, dictionary_generation: snapshot?.generation ?? null }));
        if (this.errorRunId !== context.run_id) {
            this.errorRunId = context.run_id;
            this.errorWords.clear();
        }
        if (this.settings.helper_timing === "on-error") {
            const key = this.wordErrorKey(context);
            if (key && this.errorWords.has(key)) this.errorRevealed = true;
        }
        this.ownerValue = freeze({ run_id: context.run_id, target_id: context.target_id, generation: this.generation,
            theory, dictionary_generation: snapshot?.generation ?? null });
        if (snapshot && snapshot.theory === theory && (snapshot.load_error || snapshot.complete === false)) {
            this.publish("unavailable", { reason: "lookup_failed" }); return this.value;
        }
        if (!snapshot || snapshot.installed === false || snapshot.theory !== theory) { this.publish("unavailable", { reason: "dictionary_loading" }); return this.value; }
        const owner = this.ownerValue, job = new AbortController(); this.lookup = job;
        if (input?.theory === theory && input.dictionary_generation === snapshot.generation && Array.isArray(input.events)) {
            this.inputLimited = !!input.inputLimited || input.events.length > 512;
            this.events = structuredClone(input.events.slice(0, 512)); this.replayInput();
        }
        this.publish("loading");
        try {
            const resolver = await this.prepareResolver(snapshot);
            if (!this.owns(owner)) return this.value;
            let result = await resolver.resolve({ ...context, preference: this.context.preference, strokes: context.strokes || "" }, { signal: job.signal, onCandidates: partial => {
                if (!this.owns(owner)) return;
                this.applyCandidates(partial);
                this.verifyObserved();
                this.classify();
            } });
            if (!this.owns(owner)) return this.value;
            if (context.resume_formatting && !result.available) result = { ...result, reason: "input_context" };
            this.applyCandidates(result); this.verifyObserved();
            return this.classify();
        } catch (error) {
            if (this.owns(owner) && error.name !== "AbortError") this.publish("unavailable", { reason: "lookup_failed" });
            return this.value;
        }
    }
    // A slip one retro stroke fixes is "needs a fix", not a miss. Once that fix
    // is on the board, another stroke that leaves the same slip (KA*PD where
    // SP-LS was shown) is a miss against the fix.
    // The fix itself pressed with no effect (a wasted stroke sits between it and
    // the word) leaves only Undo: null, and grading goes on to the Undo hint.
    // The answer is kept per stroke: classifying the same stroke again (a lookup
    // finishing, a settings change) gives the same grade. classify() forgets the
    // slip once the text leaves it, so after Undo the same slip shows its fix again.
    fixMistake(stroke, guidance, mistake = this.mistake) {
        const id = this.lastDetail?.strokeId ?? null, fix = guidance.steps[guidance.step];
        const pending = this.pendingFix;
        if (pending && id !== null && pending.stroke === id) return pending.result;
        const same = pending && pending.actual === this.actual;
        const result = same && stroke === pending.fix ? null :
            same ? { kind: "stroke", actual: stroke, expected: pending.fix } : { ...mistake, fixable: true };
        this.pendingFix = { actual: this.actual, fix: same ? pending.fix : fix, stroke: id, result };
        return result;
    }
    // Only Undo helps: the board shows it, not a stroke that adds more text.
    undoError(target) {
        this.mistake = { kind: "text", actual: this.actual, expected: target };
        const undo = this.resolver.undoStroke();
        return this.publish("error", { actual: this.actual, expected: undo, comparison: this.mistake,
            guidance: { outline: undo, steps: [undo], step: 0, required_operations: [], step_operations: [[]], case_command: null } });
    }
    owns(owner) {
        return !this.disposed && owner === this.ownerValue && owner?.theory === this.getTheory() &&
            owner.dictionary_generation === this.getSnapshot()?.generation;
    }
    choose(outline, owner = this.ownerValue) {
        if (!this.owns(owner) || !this.candidates.some(path => path.outline === outline && pathFollows(this.steps, path))) return false;
        this.selected = outline; this.userSelected = outline; this.classify(); return true;
    }
    nextStroke() {
        const valid = this.candidates.filter(path => pathFollows(this.steps, path));
        const continuing = this.steps.length && valid.filter(path => path.steps.length > this.steps.length);
        // A retro-fix route (KAT, then KPA*D) is kept only while the word is on it:
        // with nothing typed, the hint goes back to the forward route (KPA*).
        const current = this.candidates.find(path => path.outline === this.selected);
        const keep = this.userSelected || (current?.repair_rank && !this.steps.length ? "" : this.selected);
        const preferred = this.order(continuing?.length ? continuing : valid, keep)[0];
        const expected = preferred ? preferred.steps[this.steps.length] || null : this.candidates.find(path => path.outline === this.selected)?.steps[0] || null;
        return { preferred, expected };
    }
    // A wrong chord is graded against the outline it most likely aimed at, not
    // only the preferred one. The hint order itself stays the user's setting.
    // A leading command (KPA*) is skipped when the chord is closer to the word
    // stroke after it: KA-D is a typo of KAT, not a bad KPA*.
    attempt(outline) {
        // Never teach a symbol stroke whose capital is wrong for the next word.
        const following = this.candidates.filter(path => pathFollows(this.steps, path));
        const fit = Math.min(...following.map(path => path.next_rank || 0));
        const valid = this.order(following.filter(path => (path.next_rank || 0) === fit), this.userSelected || this.selected);
        const best = attemptedOutline(outline, valid.map(path => path.outline), this.steps), at = this.steps.length;
        const path = best && valid.find(row => row.outline === best);
        let aim = path ? { path, step: at } : null, score = path ? strokeOverlap(outline, path.steps[at]) : 0;
        for (const row of valid) {
            let step = at;
            while (step < row.steps.length && row.step_operations?.[step] && !row.step_operations[step].includes("text")) step++;
            if (step === at || step >= row.steps.length) continue;
            const overlap = strokeOverlap(outline, row.steps[step]);
            if (overlap > score) { aim = { path: row, step }; score = overlap; }
        }
        return aim;
    }
    // A pending chord only starts some longer entry. It stays neutral while that
    // entry can still give this target or a stem of it; otherwise it is a miss.
    pendingCanReach() {
        if (!this.resolver || !this.resolveResult || this.resolveResult.loading && !this.candidates.length) return true;
        if (this.candidates.some(path => pathFollows(this.observedSteps, path))) return true;
        const characters = this.targetText.characters(this.context.text), start = this.context.start ?? 0;
        const end = Math.max(this.context.end, ...(this.context.phrase_ends || []));
        for (let to = start + 1; to <= end; to++) {
            const text = characters.slice(start, to).join("").trim();
            if (text && !this.resolver.directContinuations(text, this.observedSteps, this.context.punctuation_mode).next().done) return true;
        }
        return false;
    }
    classify(detail = this.lastDetail || {}) {
        if (!this.context) return this.publish("unavailable", { reason: "no_target" });
        if (!this.owns(this.ownerValue)) return this.publish("unavailable", { reason: "dictionary_loading" });
        // A remembered slip ends once the text leaves it (Undo, or the fix).
        if (this.pendingFix && this.pendingFix.actual !== this.actual) this.pendingFix = null;
        if (this.inputLimited) return this.publish("unavailable", { reason: "input_limit" });
        const { preferred, expected } = this.nextStroke();
        const target = this.targetText.characters(this.context.text).slice(this.context.start ?? 0, preferred?.span.end ?? this.context.end).join("");
        if (preferred) this.selected = preferred.outline;
        // A command where it doesn't belong is wrong even when the text is right:
        // the chord was pressed as meant, in the wrong place.
        if (this.misplaced && this.misplaced === this.lastDetail?.strokeId) {
            const stroke = this.raw.get(this.misplaced);
            this.mistake = { kind: "place", actual: stroke?.outline || normalizeOutline(this.lastDetail.outline || ""), expected: expected || "" };
            return this.publish("error", { actual: this.actual, expected, comparison: this.mistake });
        }
        // Accepted output is authoritative, including valid input omitted by a
        // bounded reverse search or an entirely different user dictionary path.
        if (this.sameText(this.actual, target)) return this.publish("accepted", { actual: this.actual, expected: null });
        // Starting observation midway through an outline cannot turn a complete
        // dictionary path into a verified next stroke. Keep this boundary in the
        // input journal so lookup replay, retries and earlier-word Undo agree.
        if (this.unobservedPrefix) return this.publish("unavailable", { reason: "input_context", actual: this.actual });
        if (this.context.resume_formatting && this.resolveResult && !this.resolveResult.loading && !this.candidates.length)
            return this.publish("unavailable", { reason: "input_context", actual: this.actual });
        // An outline's early strokes can show as raw text and other words until its
        // last stroke replaces them all ("PHE cha" in PHE/KHA/TPHEU/KAL). That is
        // what the live translator shows, so compare with it, raw strokes included.
        const output = this.steps.length && this.resolver?.evaluate(this.steps.join("/"), this.context.format, this.context.capabilities, { allowUntranslated: true });
        const verifiedPrefix = preferred && this.steps.length && this.steps.length < preferred.steps.length &&
            (!this.actual || output?.supported && this.sameText(output.text.trim(), this.actual.trim()));
        if (verifiedPrefix || !this.confirmedMismatch && (detail.pending || detail.silent || detail.undo)) return this.publish("partial", { expected, actual: this.actual });
        // Matching letters alone do not make the old whole-word outline a
        // continuation of an entered prefix. Wait for its actual physical path,
        // and retire that hint when verification fails or finds no continuation.
        if (this.observedJob && this.observedJob.stroke === this.lastDetail?.strokeId)
            return this.publish("pending", { expected: null, actual: this.actual });
        if (this.observedFailure && this.observedFailure.stroke === this.lastDetail?.strokeId)
            return this.publish("unavailable", { reason: this.observedFailure.reason, actual: this.actual });
        if (this.actual && this.startsWith(target, this.actual)) return this.publish("partial", { expected, actual: this.actual });
        if (this.confirmedMismatch) {
            // A later composed alternative can make an apparent text mismatch
            // a valid prefix (make -> making). Do not latch On error while its
            // observed continuation is still being verified. A ready hint can
            // already grade an unrelated wrong chord while other aliases load.
            if (!this.resolveResult || !this.candidates.length && this.resolveResult.loading || this.observedJob && this.observedJob.stroke === this.lastDetail?.strokeId)
                return this.publish("pending", { expected, actual: this.actual });
            const stroke = this.lastDetail?.strokeId && this.raw.get(this.lastDetail.strokeId);
            const targetPrefix = helperCharacters(target).slice(0, helperCharacters(this.actual).length).join("");
            const proof = stroke && stroke.id === this.lastStroke ? { stroke: stroke.outline, outline: this.lastDetail.outline || stroke.outline } :
                detail.undo ? this.restoredProof : null;
            if (proof && parseStrokeKeys(proof.stroke) && this.actual && !this.sameText(this.actual, targetPrefix) &&
                this.sameText(this.actual.toLowerCase(), targetPrefix.toLowerCase())) {
                const observed = proof.outline;
                this.mistake = { kind: "format", operation: "case", actual: this.actual, expected: targetPrefix,
                    stroke: proof.stroke, observed_outline: observed };
                const guidance = this.resolver.caseRecovery(observed, this.actual,
                    targetPrefix, this.context.format, this.context.capabilities);
                const fixed = guidance && this.fixMistake(proof.stroke, guidance);
                if (guidance && !fixed) return this.undoError(target);
                if (fixed) this.mistake = fixed;
                return this.publish("error", { actual: this.actual, expected: guidance?.steps[guidance.step] || expected,
                    comparison: this.mistake, guidance });
            }
            // A space slip a retro command fixes (" Cat" for "was.Cat": SP-LS),
            // instead of Undo. Only spacing differs, never a letter.
            const spaced = proof && parseStrokeKeys(proof.stroke) && this.actual && (this.context.start ?? 0) > 0 &&
                this.resolver.spaceRecovery(proof.outline, this.actual, target);
            const spacedMistake = spaced && this.fixMistake(proof.stroke, spaced, { kind: "format", operation: "space", actual: this.actual, expected: target,
                stroke: proof.stroke, observed_outline: proof.outline });
            if (spaced && !spacedMistake) return this.undoError(target);
            if (spacedMistake) {
                this.mistake = spacedMistake;
                return this.publish("error", { actual: this.actual, expected: spaced.steps[spaced.step], comparison: this.mistake, guidance: spaced });
            }
            const expectedStroke = stroke?.expected || expected;
            const knownKeys = stroke && this.lastDetail?.strokeId === stroke.id && stroke.id === this.lastStroke && parseStrokeKeys(stroke.outline) && expectedStroke &&
                stroke.outline !== expectedStroke && parseStrokeKeys(expectedStroke);
            if (knownKeys) {
                this.mistake = { kind: "stroke", actual: stroke.outline, expected: expectedStroke, ...stroke.graded };
                return this.publish("error", { actual: this.actual, expected: expectedStroke || expected, comparison: this.mistake });
            }
            if (stroke && stroke.id === this.lastStroke && stroke.expected === stroke.outline) {
                // The prompted (or compatible alternate) chord was pressed.
                // Earlier wrong output still needs correction, but cannot make
                // this chord a key error against the next hint's physical keys.
                // Only Undo helps here, so the board shows it, not a stroke that
                // would add more text after the wrong output.
                return this.undoError(target);
            }
            if (detail.undo && this.restoredComparison) {
                // Undoing a case repair restores the earlier word and its
                // observed proof. Re-verify recovery without grading Undo as
                // a wrong physical attempt or inventing a fresh raw association.
                const previous = this.restoredComparison;
                const guidance = previous.kind === "format" && previous.operation === "case" && previous.observed_outline ?
                    this.resolver.caseRecovery(previous.observed_outline, this.actual, targetPrefix, this.context.format, this.context.capabilities) : null;
                return this.publish("error", { actual: this.actual, expected: guidance?.steps[guidance.step] || expected,
                    comparison: previous, guidance });
            }
            // Literal text is usable input, but without a linked raw stroke it
            // cannot diagnose a press or reveal an On-error hint.
            return this.publish("pending", { actual: this.actual, expected });
        }
        if (!this.candidates.length) return this.publish("unavailable", { reason: this.resolveResult?.reason || "no_verified_path", actual: this.actual });
        return this.publish(this.steps.length ? "pending" : "ready", { expected, actual: this.actual });
    }
    /** `owner` is captured by the existing caller at receipt, not reconstructed
     * from the current DOM. Raw and translated deliveries have separate IDs. */
    observe(event, owner) {
        if (!this.owns(owner)) return false;
        const detail = event.detail || {}, raw = event.kind === "stroke", id = token(detail);
        if (raw && (!Number.isSafeInteger(detail.strokeId) || detail.strokeId <= this.lastStroke || !detail.outline)) return false;
        if (!raw && typeof event.after !== "string") return false;
        const eventKey = id ? `${raw ? "raw" : detail.undo ? "undo" : "edit"}:${id}:${detail.seq ?? ""}` : event.event_id ? `event:${event.event_id}` : null;
        if (eventKey && this.seen.has(eventKey)) return false;
        if (this.seen.size >= 512 || !this.replaying && this.events.length >= 512) {
            this.inputLimited = true; this.publish("unavailable", { reason: "input_limit" }); return false;
        }
        if (eventKey) this.seen.add(eventKey);
        if (!this.replaying) this.events.push({ kind: event.kind, event_id: event.event_id,
            before: event.before, after: event.after, source: event.source,
            unobserved_prefix: event.unobserved_prefix === true,
            detail: { strokeId: detail.strokeId, seq: detail.seq, seqs: detail.seqs?.slice(), outline: detail.outline,
                absorbed: detail.absorbed?.slice(), undo: detail.undo, pending: detail.pending, silent: detail.silent, misplaced: detail.misplaced } });
        if (!this.replaying && !raw && this.raw.has(detail.strokeId) && detail.strokeId < this.lastStroke) {
            // Dictionary startup can deliver several raw strokes before their
            // ordered translations. Commit this edit before later raw attempts
            // so its Undo checkpoint cannot contain those future strokes.
            const at = this.events.findIndex(row => row.kind === "stroke" && row.detail.strokeId > detail.strokeId);
            if (at >= 0) {
                const accepted = this.events.pop(); this.events.splice(at, 0, accepted);
                this.replayInput(); this.verifyObserved(); this.classify(); return true;
            }
        }
        if (event.unobserved_prefix === true) this.unobservedPrefix = true;
        if (raw) {
            this.lastStroke = detail.strokeId;
            this.changeSource("steno");
            const outline = normalizeOutline(detail.outline);
            if (!this.replaying) this.noteSymbolSystem(outline);
            if (outline !== "*") this.observedSteps.push(...partsFor(outline));
            const proposed = [...this.steps, ...partsFor(outline)];
            const follows = outline !== "*" && this.candidates.some(path => pathFollows(proposed, path));
            const attempted = follows || outline === "*" ? null : this.attempt(outline);
            this.raw.set(detail.strokeId, { id: detail.strokeId, outline,
                expected: follows ? outline : attempted?.path.steps[attempted.step] || this.nextStroke().expected,
                graded: attempted ? { outline: attempted.path.outline, step: attempted.step } : null });
            // A wrong physical attempt does not consume the required step.
            // Silent and replaceable prefixes remain neutral until translation.
            if (follows) {
                this.steps = proposed; this.lastProgressStroke = detail.strokeId; this.progress(id);
            }
        } else {
            const before = this.actual;
            this.changeSource(event.source || "unknown");
            const oldSteps = [...this.committedSteps];
            const oldObserved = [...this.committedObserved];
            let restoredMismatch;
            if (detail.undo) {
                if (!this.replaying) {
                    const hadError = !!(this.confirmedMismatch || this.mistake || this.presentation?.phase === "error");
                    const nextRevealed = retainErrorRevealOnUndo({ timing: this.settings.helper_timing, revealed: this.errorRevealed, hadError, sameWord: true });
                    if (this.errorRevealed && !nextRevealed) { this.stopDelay(); this.remaining = null; }
                    this.errorRevealed = nextRevealed;
                    this.cancelObserved();
                }
                const index = this.history.findLastIndex(row => detail.seqs?.includes(row.seq) || row.seq === detail.seq);
                const previous = index >= 0 ? this.history.splice(index)[0] : this.history.pop();
                this.steps = previous?.steps || [];
                this.observedSteps = previous?.observed || [];
                this.ledger = previous?.ledger || [];
                this.restoredComparison = previous?.before === event.after ? previous.comparison : null;
                this.restoredProof = previous?.before === event.after ? previous.beforeProof : null;
                this.mistake = this.restoredComparison;
                if (previous?.before === event.after) restoredMismatch = previous.beforeMismatch;
                // Undone physical strokes are retained as evidence, but must
                // not reconstitute the old path during a later async lookup.
                this.raw.clear();
            } else {
                const earlier = this.lastDetail?.strokeId && !this.lastDetail.undo && this.raw.get(this.lastDetail.strokeId);
                this.history.push({ steps: oldSteps, observed: oldObserved, ledger: this.ledger, seq: detail.seq, before, beforeMismatch: this.confirmedMismatch, comparison: this.mistake,
                    beforeProof: earlier ? { stroke: earlier.outline, outline: this.lastDetail.outline || earlier.outline } : null });
                this.mistake = this.restoredComparison = this.restoredProof = null;
                if (this.history.length > 100) this.history.shift();
                if (event.source === "steno" && detail.outline) {
                    const own = partsFor(detail.outline);
                    if (detail.seq) this.recordTranslation(detail.seq, own, detail.absorbed);
                    if (!detail.strokeId || detail.strokeId >= this.lastStroke) {
                        const proposed = detail.seq ? this.ledgerProgress(own.length) : this.candidates.some(path => pathFollows(own, path)) && own;
                        if (proposed) this.steps = proposed;
                    }
                }
                else if (event.source !== "steno") { this.steps = []; this.ledger = []; }
            }
            this.committedSteps = [...this.steps]; this.committedObserved = [...this.observedSteps];
            // Book says where a command may go: Enter here, inside a paragraph, is
            // a miss of place. Only this edit carries it; the next one clears it.
            this.misplaced = !detail.undo && detail.misplaced && Number.isSafeInteger(detail.strokeId) ? detail.strokeId : null;
            this.actual = event.after; this.source = event.source || "unknown"; this.lastDetail = { ...detail };
            const prefix = this.startsWith(this.targetText.characters(this.context.text).slice(this.context.start ?? 0, this.context.end), this.actual);
            this.confirmedMismatch = prefix ? false : detail.undo ? restoredMismatch ?? (event.after === before && this.confirmedMismatch) :
                detail.silent || detail.pending && this.pendingCanReach() ? this.confirmedMismatch : true;
            if (!this.confirmedMismatch && before !== this.actual) this.progress(id);
            if (!this.replaying) this.verifyObserved();
        }
        if (!this.replaying) this.classify({ ...detail, raw });
        return true;
    }
    // The word's accepted translations, oldest first. An edit's outline covers
    // only the translations whose text it changed, and names the earlier ones
    // it replaces (absorbed): PHA then PHA/SHEUPB replaces PHA, while a glued
    // letter (the second A*P in ARCHIBALD) is one more independent entry.
    // Entries are immutable, so Undo snapshots can share them.
    recordTranslation(seq, steps, absorbed = []) {
        const gone = new Set(absorbed);
        this.ledger = [...this.ledger.filter(row => row.seq !== seq && !gone.has(row.seq)), freeze({ seq, steps })];
    }
    // Progress after an accepted edit: the longest run of the word's latest
    // translated strokes that a candidate path begins with. It always includes
    // the newest translation; earlier entries count only while the path agrees.
    ledgerProgress(newest) {
        const strokes = this.ledger.flatMap(row => row.steps);
        for (let from = 0; from <= strokes.length - newest; from++) {
            const steps = strokes.slice(from);
            if (this.candidates.some(path => pathFollows(steps, path))) return steps;
        }
        return null;
    }
    attachDictionaryEvents(target) {
        if (this.disposed || this.dictionaryTarget === target) return this;
        this.listeners.splice(0).forEach(remove => remove()); this.dictionaryTarget = target;
        const refresh = event => {
            const context = this.context, actual = this.actual, source = this.source, mismatch = this.confirmedMismatch;
            if (!context) { void this.warm(); return; }
            const unobserved = this.unobservedPrefix || source === "steno" && /\S/u.test(actual);
            this.dictionaryEpoch++;
            const snapshot = this.getSnapshot(), theory = this.getTheory();
            let next = { ...context, strokes: "", resume_formatting: false };
            if (event.type === "steno-theory-changed" || context.theory !== theory) {
                // setDictionaryProfile resets the real buffer, including a same-profile
                // reset. Dictionary repair alone preserves it. Keep only the
                // canonical text boundary, never the retired formatter's tail.
                const before = context.format?.before ?? context.format?.text ?? helperCharacters(context.text).slice(0, context.start ?? 0).join("");
                next = { ...next, format: { before, editable_start: context.format?.editable_start ?? helperCharacters(before).length } };
            }
            void this.select(next, { input: { theory, dictionary_generation: snapshot?.generation,
                events: [{ kind: "input", after: actual, source, unobserved_prefix: unobserved,
                    detail: { pending: !mismatch } }] } });
            // There may be a theory-changed event before the new snapshot is
            // ready. Preserve accepted text across both events, with no old raw
            // key association or timer carried into the new dictionary owner.
            this.actual = actual; this.source = source; this.confirmedMismatch = mismatch;
        };
        for (const name of ["steno-theory-changed", "steno-dict-ready"]) {
            target.addEventListener(name, refresh); this.listeners.push(() => target.removeEventListener(name, refresh));
        }
        return this;
    }
    dispose() {
        if (this.disposed) return;
        this.retire({ release: true });
        this.listeners.splice(0).forEach(remove => remove()); this.disposed = true; this.onState = () => {};
    }
}

const partsFor = outline => normalizeOutline(outline).split("/").filter(Boolean);
