// English on QWERTY: random pool words typed in Book's engine (BookTypingRun),
// drawn in Practice's word area, ending in Book's result view and saved as
// Book's text-run summary with an English block.
//
// Space commits each word, as Monkeytype: nothing is filled in or spaced for
// the typist. A wrong word may be skipped with Space; a correct word stays
// locked. The last word finishes the run once it is right.
//
// Simple steno (kind "steno_text": English on Steno while Plover has no link)
// runs here too: Plover's own text, words graded once they settle
// (book/feedback/steno-text-match.js), nothing locked or refused, no hints.
import { BookTypingRun, characters } from "../book/book-typing-run.js";
import { BookRunCapture } from "../book/result/book-run-recording.js";
import { BookResultView } from "../book/result/book-result.js";
import { buildEnglishHistorySummary } from "../history/book-history-contract.js";
import { stopSaveMs } from "../history/history-save-rules.js";
import { QwertyInput } from "../keyboard/qwerty/input.js";
import { getZone } from "../core/settings-zones.js";
import { getTheory } from "../steno-app/steno-engine.js";
import { editingPolicy, wordLocked } from "../shared/word-editing.js";
import { formatAccuracy, formatWpm } from "../shared/run-metrics.js";

// Practice's space-match setting does not apply. Skip words and Delete correct
// words come from Practice's drawer when a run begins and hold for that run.
const TICK_MS = 200;

const clock = () => performance.now();
const clockText = ms => {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

// Word spans over the run's canonical characters.
function wordSpans(target) {
    const spans = [];
    for (let at = 0; at < target.length;) {
        while (at < target.length && /\s/u.test(target[at])) at++;
        const start = at;
        while (at < target.length && !/\s/u.test(target[at])) at++;
        if (at > start) spans.push({ start, end: at });
    }
    return spans;
}

export class EnglishTextRun {
    /**
     * input: Practice's textarea. result: the result section, its buttons the
     * view's actions. Hooks: paint() redraws the words, stats() the live
     * numbers, next() loads new words, shown(open) follows the result view,
     * typing(on) fades Practice's bars while the run's clock runs.
     */
    constructor({ input, result, continueButton, paint, stats, next, shown, typing }) {
        this.input = input; this.result = result;
        this.hooks = { paint, stats, next, shown, typing };
        this.active = false; this.run = null; this.capture = null; this.terminal = null; this.review = null; this.kind = "qwerty";
        this.words = []; this.spans = []; this.timer = 0;
        // Abandoned attempts with work, carried into the next saved run.
        this.discarded = { count: 0, ms: 0 };
        this.qwerty = new QwertyInput(input, () => this.live && this.kind === "qwerty");
        this.view = new BookResultView(result, {
            action: action => this.action(action),
            release: () => this.review?.preview?.release(),
        });
        // Composition (IME, dead keys) settles first, then counts as one edit, as in Book.
        input.addEventListener("compositionend", () => this.onInput({ inputType: "insertCompositionText", isComposing: false, isTrusted: true }));
        continueButton?.addEventListener("click", () => this.action("continue"));
    }

    /** Typing is open: a run is set and its result is not showing. */
    get live() { return this.active && !!this.run && !this.terminal; }
    get resultOpen() { return this.active && !this.result.hidden; }
    /** Typing has begun and the result is not out yet. */
    get underway() { return this.live && this.run.started !== null; }

    /** kind: "qwerty", or "steno_text" for simple steno. */
    begin({ words, pool, mode, seconds, kind = "qwerty" }) {
        this.abandon();
        this.closeResult();
        this.active = true;
        this.kind = kind === "steno_text" ? "steno_text" : "qwerty";
        this.setup = { words: [...words], pool, mode: mode === "time" ? "time" : "words", seconds };
        // Unfinished attempts count only toward a run of the same pool and mode.
        const shape = [pool, this.setup.mode, this.setup.mode === "time" ? seconds : words.length].join("|");
        if (shape !== this.shape) { this.discarded = { count: 0, ms: 0 }; this.shape = shape; }
        const text = words.join(" ");
        const editing = editingPolicy(getZone("practice.drawer"));
        // History keeps the English block's own keys.
        const settings = { punctuation_mode: "strict", allow_skip_words: editing.skipWords };
        this.run = new BookTypingRun({ mode: this.setup.mode === "time" ? "time" : "unlimited", duration: seconds * 1000,
            ...settings, allow_delete_correct_words: editing.deleteCorrectWords });
        this.run.setInputKind(this.kind);
        this.run.select(text);
        this.spans = wordSpans(this.run.target);
        this.words = this.spans.map(({ start, end }) => this.run.target.slice(start, end).join(""));
        this.terminal = null;
        this.id = crypto.randomUUID();
        this.capture = new BookRunCapture(this.id);
        const theory = this.kind === "qwerty" ? "" : getTheory();
        this.capture.setup({ ...settings }, theory);
        const now = clock();
        this.capture.select({ id: `${this.id}-words`, text: this.run.target.join(""), offset: 0, kind: "text", location: null,
            identity: { title: `English ${pool}`, filename: "", chapter_id: "english", chapter: { title: "" } },
            settings: { ...settings }, theory, view: "reached" }, null, this.run, now, Date.now());
        this.input.value = "";
        this.input.readOnly = false;
    }

    /** Leave English: stop timing and close any result. */
    leave() {
        this.abandon();
        this.closeResult(false);
        this.active = false; this.run = null; this.capture?.release(); this.capture = null;
        this.input.readOnly = false;
        this.discarded = { count: 0, ms: 0 }; this.shape = null;
    }

    // An unfinished attempt with typing counts toward the next saved run.
    abandon() {
        this.stopTimer();
        const run = this.run;
        if (run && !this.terminal && run.started !== null && run.attempts > 0) {
            this.discarded = { count: this.discarded.count + 1, ms: this.discarded.ms + run.elapsed(clock()) };
        }
        if (!this.terminal) this.capture?.release();
    }

    onInput(event) {
        if (!this.live || event.isComposing) return;
        const run = this.run, now = clock();
        const before = run.typed.join(""), value = this.input.value;
        const after = characters(value.replace(/[\r\n]/g, " ")).join("");
        const receipt = this.qwerty.take(event, before, after);
        if (run.expired(now)) { this.input.value = before; this.finish("time_limit"); return; }
        // A correct word stays locked with its Space, as Monkeytype, unless Delete correct
        // words is on; a rejected edit leaves the text as it was.
        if (after !== before && (this.violatesLock(before, after) || (run.input(value, now), run.typed.join("") !== after))) {
            this.input.value = before;
            this.hooks.paint();
            return;
        }
        if (this.input.value !== after) this.input.value = after;
        if (after !== before) {
            const source = this.kind === "steno_text" ? "steno" : receipt && !event.isComposing ? "qwerty" : "unknown";
            this.capture.observe({ kind: "input", before, after, inputType: event.inputType, composition: !!event.isComposing,
                key_receipt: receipt, input_kind: this.kind, inputSource: source, source }, run, now, Date.now());
        }
        if (run.started !== null) this.startTimer();
        if (run.complete) { this.finish("words_end"); return; }
        this.hooks.paint();
        this.hooks.stats();
    }

    // Typed length through the Space after the last committed correct word. The
    // word being typed stays editable until its Space, and a skipped word reopens.
    lockedLength() {
        const run = this.run, { cells } = run.comparison;
        if (this.kind === "steno_text" || !wordLocked(run.editing, true)) return 0;
        for (const end of [...run.correctWordEnds].reverse()) {
            if (run.target[end] === " " && cells[end]?.state === "correct") return cells[end].input_end;
        }
        return 0;
    }

    violatesLock(before, after) {
        const locked = this.lockedLength();
        if (!locked) return false;
        const prev = characters(before), next = characters(after);
        if (next.length < locked) return true;
        for (let i = 0; i < locked; i++) if (next[i] !== prev[i]) return true;
        return false;
    }

    // ---- What Practice draws ----

    /** Index of the word being typed: the last word whose start the input reached. */
    get currentIndex() {
        if (!this.run) return 0;
        const prefix = this.run.comparison.prefix;
        let index = 0;
        this.spans.forEach((span, i) => { if (span.start <= prefix) index = i; });
        return index;
    }
    /** Practice letters for one word: done, wrong (missed letters too) or waiting, extras after. */
    letters(index) {
        const span = this.spans[index];
        if (!span || !this.run) return [];
        const { cells } = this.run.comparison, letters = [];
        for (let at = span.start; at < span.end; at++) {
            const state = cells[at]?.state;
            // A skipped word's untyped letters are missed, dimmer than wrong ones. A
            // simple steno word still pending shows only its right letters.
            letters.push({ char: this.run.target[at], state: state === "correct" ? "done" : !state || cells[at].pending ? "waiting" : state === "skipped" ? "missed" : "wrong" });
        }
        const extra = cells[span.end - 1]?.extra;
        if (extra) for (const char of characters(extra)) letters.push({ char, state: "wrong", extra: true });
        return letters;
    }
    stats() {
        const run = this.run;
        if (!run) return { wpm: "--", accuracy: "100%", count: "" };
        const now = clock(), summary = run.summary(now);
        const count = this.setup.mode === "time" ? clockText(run.limit - run.elapsed(now)) : `${this.currentIndex} / ${this.words.length}`;
        return { wpm: run.started === null ? "--" : formatWpm(summary.wpm),
            accuracy: formatAccuracy(summary.accuracy), count };
    }

    // ---- End of a run ----

    /** Esc while typing: past the History cut-off, a run with a finished word stops early, saves and shows its result. */
    stop() {
        const run = this.run;
        if (!this.live || run.started === null || run.elapsed(clock()) < stopSaveMs() || run.words < 1) return false;
        this.finish("stopped_early");
        return true;
    }

    finish(reason) {
        const run = this.run, now = clock();
        if (!this.live) return;
        this.stopTimer();
        if (run.mode === "time" && run.started !== null && run.elapsed(now) >= run.limit) {
            run.expired(now);
            if (reason === "stopped_early") reason = "time_limit";
        }
        run.finish(now);
        const summary = run.summary(now);
        this.terminal = Object.freeze({ ...summary, source: "english", pool: this.setup.pool, mode: this.setup.mode, id: this.id, reason,
            time_limit_ms: this.setup.mode === "time" ? run.limit : null,
            has_work: run.started !== null && run.attempts > 0, acknowledged: false });
        this.capture.discarded = this.discarded;
        const captured = this.capture.freeze(this.terminal, run, now, Date.now());
        this.review = { ...captured, summary: null }; this.summaryError = "";
        // Stopped early past the cut-off saves as any finished run, marked stopped.
        this.acknowledge();
        this.openResult();
    }

    acknowledge() {
        const terminal = this.terminal = Object.freeze({ ...this.terminal, acknowledged: true });
        if (!terminal.has_work || !this.review?.context) return;
        this.discarded = { count: 0, ms: 0 };
        try {
            const summary = buildEnglishHistorySummary(terminal, this.review.context,
                { pool: this.setup.pool, target_words: this.setup.mode === "words" ? this.words.length : null });
            if (!summary) return;
            this.review.summary = summary;
            this.view.setSummary(summary, this.review.context);
            document.dispatchEvent(new CustomEvent("book-summary-ready", { detail: summary }));
        } catch (error) {
            console.warn("[English] Summary not built:", error);
            this.summaryError = "Could not prepare this run's summary; it was not saved";
            if (this.resultOpen) this.view.notice.textContent = this.summaryError;
        }
    }

    openResult() {
        this.input.readOnly = true;
        this.input.blur();
        this.result.hidden = false;
        this.hooks.shown(true);
        this.view.open(this.review, this.terminal);
        if (this.summaryError) this.view.notice.textContent = this.summaryError;
    }
    closeResult(focus = true) {
        this.review?.preview?.release();
        this.review = null;
        if (this.result.hidden) return;
        this.view.clear();
        this.result.hidden = true;
        this.input.readOnly = false;
        this.hooks.shown(false, focus);
    }

    // Every run is random words: Continue, Esc, Ctrl+R and "loop" all take new
    // words. The Loop button stays dimmed.
    action() {
        if (this.resultOpen) this.hooks.next();
    }

    startTimer() {
        if (this.timer) return;
        this.hooks.typing?.(true);
        this.timer = setInterval(() => {
            if (!this.live) { this.stopTimer(); return; }
            const now = clock();
            if (this.run.expired(now)) { this.finish("time_limit"); return; }
            this.capture.clock(this.run, now, Date.now());
            this.hooks.stats();
        }, TICK_MS);
    }
    stopTimer() {
        if (this.timer) this.hooks.typing?.(false);
        clearInterval(this.timer); this.timer = 0;
    }
}
