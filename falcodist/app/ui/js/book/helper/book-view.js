import { renderStenoBoardInto, boardDisplay, currentStrokePosition, describeHelperBoardStep } from "../../steno-app/steno-board.js";
import { syncBoardHover } from "../../steno/board.js";
import { resolveBoardHighlight } from "../../steno/key-highlights.js";
import { positionBookDiagram } from "../book-diagram-position.js";
import { getCustomLayoutConfig } from "../../settings/customize.js";
import { HelperTextCache } from "../../steno/text.js";
import { helperBoardAlternatives } from "../../steno/ranking.js";
import { alternativeStrokesMode, attachAlternativesMenu } from "../../steno-app/alt-strokes-menu.js";

const LOADING_STATUS_DELAY_MS = 200;

/** Same receiver as a Normal drill board; candidates come from verified live
 * lookup instead of a lesson row. This view never observes input or advances it. */
export class BookHelperView {
    constructor(host, { getSettings, choose, retry = () => {}, focusInput = () => {} }) {
        Object.assign(this, { host, getSettings, choose, retry, focusInput }); this.listeners = [];
        this.loadingTimer = 0; this.loadingShown = false;
        this.targetText = new HelperTextCache();
        if (!host) return;
        host.replaceChildren();
        this.title = document.createElement("p"); this.title.className = "book-helper-title steno-board-label is-top";
        this.title.hidden = true;
        this.tip = document.createElement("div"); this.tip.className = "practice-stroke-tip";
        this.tip.id = "bookHelperStrokeTip";
        this.alts = document.createElement("div"); this.alts.className = "practice-stroke-alts";
        this.alts.id = "bookHelperStrokeAlts"; this.alts.setAttribute("aria-label", "Other Book outlines");
        attachAlternativesMenu(this.alts);
        this.belowLabel = document.createElement("p"); this.belowLabel.className = "book-helper-below-label steno-board-label is-below";
        this.belowLabel.hidden = true;
        // The keyboard and labels take the mouse only for hover; a press must not
        // take focus from Book's input.
        for (const el of [this.title, this.tip, this.belowLabel]) {
            el.addEventListener("mousedown", event => {
                if (!event.target.closest("button")) event.preventDefault();
            });
        }
        this.detail = document.createElement("p"); this.detail.className = "book-helper-detail";
        this.detail.id = "bookHelperDetail";
        this.retryButton = document.createElement("button"); this.retryButton.type = "button";
        this.retryButton.className = "steno-alt-pill"; this.retryButton.id = "bookHelperLookupRetry";
        this.retryButton.textContent = "Retry lookup"; this.retryButton.hidden = true;
        this.retryButton.addEventListener("click", async () => {
            if (this.disposed || !this.state) return;
            const target = this.state.target;
            this.retryButton.disabled = true;
            try {
                await this.retry();
                if (!this.disposed && this.context?.active && ["run_id", "target_id", "word_id"].every(key => this.state?.target?.[key] === target?.[key])) this.focusInput();
            }
            catch (error) { if (!this.disposed) { this.detail.textContent = error.message || "Could not load the selected dictionary."; this.detail.hidden = false; } }
            finally { if (!this.disposed) this.retryButton.disabled = false; }
        });
        host.append(this.title, this.tip, this.alts, this.belowLabel, this.detail, this.retryButton);
        this.resizeObserver = new ResizeObserver(() => {
            if (!this.disposed && !host.hidden && this.state)
                this.position(this.getSettings(), !host.dataset.expected && !host.dataset.board);
        });
        this.resizeObserver.observe(host); this.resizeObserver.observe(host.parentElement);
        this.listeners.push(() => { clearTimeout(this.enterTimer); clearTimeout(this.loadingTimer); });
        // book-display-change covers Book's zones; app.view holds current_stroke and alternative_strokes.
        for (const name of ["book-display-change", "reader-typography", "custom-steno-layout-changed", "settings-change"]) {
            const refresh = event => {
                if (name === "settings-change" && event.detail?.zone !== "app.view") return;
                this.signature = this.boardSignature = null;
                if (this.entering) { const hint = this.enterHint; this.entering = null; this.enter(hint); return; }
                if (this.state) this.update(this.state, this.context);
            };
            document.addEventListener(name, refresh); this.listeners.push(() => document.removeEventListener(name, refresh));
        }
    }
    // Book waits for Enter after a completed unit. The word Helper is inactive
    // then; this board shows the Enter stroke until Book continues. `now` skips
    // the delay, once a word was stroked where only Enter can continue.
    enter(hint, { now = false } = {}) {
        if (this.disposed || !this.host) return;
        const settings = this.getSettings();
        const timed = ["instant", "delay"].includes(settings.helper_timing) && settings.helper_presentation !== "off";
        // Delay timing holds the board for its delay, counted from when Book starts waiting.
        if (!hint || !timed) this.enterSince = null;
        else if (settings.helper_timing === "delay") this.enterSince ??= performance.now();
        const wait = !hint || !timed || now || settings.helper_timing !== "delay" ? 0 : this.enterSince + settings.helper_delay_ms - performance.now();
        clearTimeout(this.enterTimer);
        if (wait > 0) this.enterTimer = setTimeout(() => this.enter(hint), wait);
        const show = !!hint && timed && wait <= 0;
        this.enterHint = show ? hint : null;
        if (!show) {
            if (this.entering) {
                this.entering = null; this.host.hidden = true; this.tip.replaceChildren();
                this.title.textContent = ""; this.title.hidden = true;
                this.belowLabel.textContent = ""; this.belowLabel.hidden = true;
                delete this.host.dataset.expected;
            }
            return;
        }
        const labelPosition = currentStrokePosition();
        const signature = JSON.stringify([hint, settings, labelPosition]);
        clearTimeout(this.loadingTimer); this.loadingTimer = 0; this.loadingShown = false;
        this.host.hidden = false;
        if (this.entering === signature) return;
        this.entering = signature; this.signature = this.boardSignature = null;
        this.retryButton.hidden = true; this.alts.replaceChildren(); this.alts.hidden = true;
        delete this.host.dataset.board;
        this.host.dataset.phase = "enter"; this.host.dataset.expected = hint.outline;
        renderStenoBoardInto(this.tip, this.alts, {
            outline: hint.outline, step: 0, presentation: settings.helper_presentation,
            tone: "theme", compare: "", label: "Enter", hover: "", alts: [], onPickAlt: () => {},
        }, {
            display: boardDisplay("book.board"), customLayout: getCustomLayoutConfig(),
            showAlternatives: false, updateBoard: true,
            topLabelEl: this.title, belowLabelEl: this.belowLabel, labelPosition,
        });
        this.detail.textContent = hint.capital && hint.case_next === "cap" ? `${hint.outline}: Enter, then capitalize the next sentence.` : `${hint.outline}: Enter.`;
        this.detail.hidden = false;
        this.position(settings);
    }
    update(state, context) {
        if (this.disposed || !this.host) return;
        // An inactive word Helper must not hide the waiting Enter board.
        if (this.entering && !context.active) { this.state = this.context = null; return; }
        this.entering = this.enterHint = null;
        this.state = state; this.context = context;
        const settings = this.getSettings();
        const unavailable = state.phase === "unavailable" || state.phase === "loading" || (!!state.loading && state.phase !== "error");
        const hardError = ["lookup_failed", "dictionary_loading"].includes(state.reason);
        const transient = state.reason === "no_target" || state.phase === "loading" || !!state.loading;
        const showUnavailable = unavailable && (hardError || (!transient && (settings.helper_timing === "instant" || state.reveal.visible)) || (state.phase === "loading" && settings.helper_timing === "instant"));
        const visible = context.active && context.valid && settings.helper_timing !== "off" && settings.helper_presentation !== "off" &&
            (showUnavailable || (!unavailable && state.reveal.visible));
        const isLoading = state.phase === "loading" || !!state.loading || state.reason === "dictionary_loading";
        if (!visible || !isLoading) {
            clearTimeout(this.loadingTimer);
            this.loadingTimer = 0;
            this.loadingShown = false;
        } else if (!this.loadingShown && !this.loadingTimer) {
            this.loadingTimer = setTimeout(() => {
                this.loadingTimer = 0;
                if (this.disposed || !this.state) return;
                this.loadingShown = true;
                this.update(this.state, this.context);
            }, LOADING_STATUS_DELAY_MS);
        }
        this.host.hidden = !visible;
        if (!visible || unavailable) {
            this.signature = this.boardSignature = null;
            delete this.host.dataset.expected;
            if (!visible) {
                delete this.host.dataset.board;
                this.tip.replaceChildren(); this.alts.replaceChildren();
                this.title.textContent = ""; this.title.hidden = true;
                this.belowLabel.textContent = ""; this.belowLabel.hidden = true;
                syncBoardHover(this.tip, [this.title, this.belowLabel], "");
                this.detail.textContent = ""; this.detail.hidden = true;
                this.retryButton.hidden = true;
                if (!context.active) { this.state = this.context = null; this.progress = null; this.targetText.clear(); }
                return;
            }
            const status = isLoading
                ? (this.loadingShown ? "Loading verified outlines…" : "")
                : state.reason === "lookup_failed" ? "Could not look up this text."
                : ["input_limit", "input_context"].includes(state.reason) ? "Guidance paused until the next word."
                : "No verified outline for this text.";
            this.host.dataset.board = "1";
            this.alts.hidden = true;
            renderStenoBoardInto(this.tip, this.alts, {
                blank: true,
                presentation: settings.helper_presentation,
                status,
            }, {
                display: boardDisplay("book.board"), customLayout: getCustomLayoutConfig(),
                showAlternatives: false, updateBoard: true,
                topLabelEl: this.title, belowLabelEl: this.belowLabel,
            });
            this.detail.textContent = "";
            this.detail.hidden = true;
            this.retryButton.hidden = state.reason === "lookup_failed" ? false : !(state.reason === "dictionary_loading" && this.loadingShown);
            this.position(settings);
            return;
        }
        delete this.host.dataset.board;
        this.retryButton.hidden = true;
        // A stroke error draws the outline it was graded on, so the board and the
        // tape show the same comparison. Undo returns to the preferred hint.
        const strokeError = state.phase === "error" && state.comparison?.kind === "stroke";
        const graded = strokeError && state.comparison.outline ? state.candidates.find(path => path.outline === state.comparison.outline) : null;
        const path = graded || state.candidates.find(path => path.outline === state.selected) ||
            state.guidance && { span: { start: state.target.start, end: state.target.end } };
        if (!path) { this.host.hidden = true; delete this.host.dataset.expected; return; }
        const selected = state.guidance ? { ...path, ...state.guidance } : path;
        const step = Math.min(state.guidance?.step ?? (graded ? state.comparison.step : state.step), selected.steps.length - 1);
        const actual = strokeError && selected.steps[step] === state.comparison.expected ? state.comparison.actual : "";
        // Compact's slots follow Short/Long and the Phrase briefs mode (ranking.js compactAlternatives).
        const listOptions = { preference: context.preference || settings.helper_preference, phraseMode: context.phrase_mode || settings.helper_phrase_mode };
        const altMode = alternativeStrokesMode(), showAlternatives = altMode !== "off" && settings.helper_timing === "instant";
        const labelPosition = currentStrokePosition();
        const word = this.targetText.characters(state.target.text).slice(state.target.start, selected.span.end).join("").trim();
        this.host.dataset.phase = state.phase;
        // Phrase briefs in the list: dimmed under Auto, bolder under Prefer (CSS).
        this.alts.dataset.phraseMode = listOptions.phraseMode === "prefer" ? "prefer" : "auto";
        // A leading command is its own step. While the board shows it, the list
        // is empty (a command has no alternative strokes; another command that
        // works goes in the hover), and on the word's step it holds words.
        // Outlines that can't type the word here aren't shown; the debug dump
        // lists them with their reasons.
        const choices = state.guidance ? { words: [], commands: [], repairs: [], endings: [], fold: null } :
            helperBoardAlternatives(state.candidates, selected, {
                step,
                typed: selected.steps.slice(0, state.step),
                mode: altMode,
                preference: listOptions.preference,
                phraseMode: listOptions.phraseMode,
                targetEnd: state.target.end,
                symbolEnds: state.target.symbol_ends,
                punctuationMode: state.target.punctuation_mode,
            });
        const pills = choices.words;
        const { label, hover } = describeHelperBoardStep(selected, {
            step, word, choices, candidates: state.candidates, guidance: !!state.guidance,
        });
        const signature = JSON.stringify([state.owner, selected.outline, step, label, hover, labelPosition, actual, pills, choices.commands, choices.repairs, choices.endings, choices.fold, selected.step_operations, selected.step_notes, selected.step_names, selected.required_operations, selected.case_command, settings, showAlternatives, state.phase === "error" ? state.comparison : null, context.paused]);
        if (signature === this.signature) return;
        this.signature = signature;
        this.host.dataset.expected = selected.steps[step];
        const owner = state.owner;
        this.alts.hidden = !showAlternatives;
        // Chapter 25 colors only for a mark's own starter stroke; guidance redraws plain.
        const keyGroups = !!selected.emily && !state.guidance;
        const partial = !!actual && selected.steps.length > 1;
        const highlight = resolveBoardHighlight({ outline: selected.outline, step, compare: actual, partial, keyGroups });
        const boardSignature = JSON.stringify([owner, highlight, label, labelPosition, settings]);
        const updateBoard = this.boardSignature !== boardSignature;
        renderStenoBoardInto(this.tip, this.alts, {
            ...highlight,
            presentation: settings.helper_presentation,
            label,
            hover,
            alts: pills,
            onPickAlt: outline => {
                if (!this.disposed && this.state?.owner === owner && this.choose(outline, owner)) this.focusInput();
            },
        }, {
            display: boardDisplay("book.board"), customLayout: getCustomLayoutConfig(),
            showAlternatives, updateBoard,
            topLabelEl: this.title, belowLabelEl: this.belowLabel, labelPosition,
        });
        this.boardSignature = boardSignature;
        const notes = [];
        if (state.phase === "error" && state.comparison?.kind === "format") {
            if (!state.guidance) notes.push("No verified retro correction for this text. Undo the word if needed, then correct the active case command using the hint.");
        }
        if (state.phase === "error" && state.comparison?.kind === "place")
            notes.push(`${state.comparison.actual}: Enter belongs only at the end of a paragraph. Undo it if it changed the next word.`);
        if (state.phase === "error" && state.comparison?.kind === "text") {
            const diff = state.comparison;
            notes.push("Undo the incorrect input before continuing.");
            notes.push(`Expected ${JSON.stringify(diff.expected) || "text"}; entered ${JSON.stringify(diff.actual) || "text"}`);
        }
        this.detail.textContent = notes.join(" · "); this.detail.hidden = !notes.length;
        this.position(settings);
    }
    position(settings, message = false) {
        positionBookDiagram(this.host, settings.board_y ?? 50, { message, anchor: message ? null : this.tip });
    }
    dispose() {
        if (this.disposed) return;
        this.disposed = true; this.listeners.splice(0).forEach(remove => remove());
        this.resizeObserver?.disconnect();
        this.targetText.clear();
        if (this.host) { this.host.hidden = true; this.host.replaceChildren(); }
        this.state = this.context = null;
    }
}
