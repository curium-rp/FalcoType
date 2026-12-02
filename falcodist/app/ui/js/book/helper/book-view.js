import { renderStenoBoardInto, boardDisplay } from "../../steno-app/steno-board.js";
import { resolveBoardHighlight } from "../../steno/key-highlights.js";
import { positionBookDiagram } from "../book-diagram-position.js";
import { getCustomLayoutConfig } from "../../settings/customize.js";
import { getZone } from "../../core/settings-zones.js";
import { HelperTextCache } from "../../steno/text.js";
import { sameHelperPathTier, compareHelperPathTiers, distinctStarterPaths, helperBoardChoices, alternativeParts, isPhraseBrief } from "../../steno/ranking.js";
import { alternativeStrokesMode, attachAlternativesMenu } from "../../steno-app/alt-strokes-menu.js";
import { emilyStrokeNote } from "../../steno/lesson-outlines.js";

const operations = { attachment: "attachment", attach: "attach next", glue: "glue", suffix: "suffix",
    case: "next-text case", "sentence-case": "sentence case", newline: "newline", "carry-case": "carry case",
    "retro-case": "retro case", "retro-space": "retro spacing", undo: "Undo" };
const caseInstructions = {
    next: { cap: "Capitalize the next first letter.", lower: "Lowercase the next first letter.", upper: "Uppercase the next word." },
    previous: { cap: "Capitalize the previous first letter.", lower: "Lowercase the previous first letter.", upper: "Uppercase the previous word." },
};

/** Same receiver as a Normal drill board; candidates come from verified live
 * lookup instead of a lesson row. This view never observes input or advances it. */
export class BookHelperView {
    constructor(host, { getSettings, choose, retry = () => {}, focusInput = () => {} }) {
        Object.assign(this, { host, getSettings, choose, retry, focusInput }); this.listeners = [];
        this.targetText = new HelperTextCache();
        if (!host) return;
        host.replaceChildren();
        this.title = document.createElement("p"); this.title.className = "book-helper-title";
        this.tip = document.createElement("div"); this.tip.className = "practice-stroke-tip";
        this.tip.id = "bookHelperStrokeTip";
        // The keyboard takes the mouse only for its hover; a press must not take
        // focus from Book's input.
        this.tip.addEventListener("mousedown", event => event.preventDefault());
        this.alts = document.createElement("div"); this.alts.className = "practice-stroke-alts";
        this.alts.id = "bookHelperStrokeAlts"; this.alts.setAttribute("aria-label", "Other Book outlines");
        attachAlternativesMenu(this.alts);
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
            catch (error) { if (!this.disposed) this.detail.textContent = error.message || "Could not load the selected dictionary."; }
            finally { if (!this.disposed) this.retryButton.disabled = false; }
        });
        host.append(this.title, this.tip, this.alts, this.detail, this.retryButton);
        this.resizeObserver = new ResizeObserver(() => {
            if (!this.disposed && !host.hidden && this.state)
                this.position(this.getSettings(), !host.dataset.expected);
        });
        this.resizeObserver.observe(host); this.resizeObserver.observe(host.parentElement);
        this.listeners.push(() => clearTimeout(this.enterTimer));
        // book-display-change covers Book's zones; app.view holds the alternatives switch.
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
            if (this.entering) { this.entering = null; this.host.hidden = true; this.tip.replaceChildren(); delete this.host.dataset.expected; }
            return;
        }
        const signature = JSON.stringify([hint, settings]);
        this.host.hidden = false;
        if (this.entering === signature) return;
        this.entering = signature; this.signature = this.boardSignature = null;
        this.retryButton.hidden = true; this.alts.replaceChildren(); this.alts.hidden = true;
        this.host.dataset.phase = "enter"; this.host.dataset.expected = hint.outline;
        this.title.textContent = "Enter";
        renderStenoBoardInto(this.tip, this.alts, { outline: hint.outline, step: 0, presentation: settings.helper_presentation,
            tone: "theme", compare: "", alts: [], onPickAlt: () => {} },
            { display: boardDisplay("book.board"), customLayout: getCustomLayoutConfig(), showAlternatives: false, updateBoard: true });
        this.numberBarWord("Enter"); this.hover("");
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
        this.host.hidden = !visible;
        if (!visible || unavailable) {
            this.tip.replaceChildren(); this.alts.replaceChildren(); this.signature = this.boardSignature = null;
            this.title.textContent = ""; this.title.hidden = true; delete this.host.dataset.expected; this.hover("");
            this.detail.textContent = state.phase === "loading" || state.loading || state.reason === "dictionary_loading" ? "Loading verified outlines…" :
                state.reason === "lookup_failed" ? "Could not look up this text." : ["input_limit", "input_context"].includes(state.reason) ? "Guidance paused until the next word." : "No verified outline for this text.";
            this.detail.hidden = false;
            this.retryButton.hidden = !visible || !["lookup_failed", "dictionary_loading"].includes(state.reason);
            if (visible) this.position(settings, true);
            if (!context.active) { this.state = this.context = null; this.progress = null; this.targetText.clear(); }
            return;
        }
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
        const sameUnit = path => path.span.end === state.target.end || state.target.symbol_ends?.includes(path.span.end);
        const sameTier = path => sameHelperPathTier(path, selected) ||
            state.target.punctuation_mode === "auto" && path.symbol_only && selected.symbol_only &&
            sameHelperPathTier({ ...path, punctuation_rank: 0 }, { ...selected, punctuation_rank: 0 });
        // A one-stroke symbol shows the strokes that fit here: the same written
        // mark, or the exact one, with the right capital for the next word. Every
        // other stroke is still accepted, and still graded if it is typed.
        const fitting = path => path.steps.length === 1 && (path.next_rank || 0) === (selected.next_rank || 0) &&
            (!path.punctuation_rank || path.text.trim() === selected.text.trim());
        const oneStrokeSymbol = selected.symbol_only && selected.steps.length === 1;
        // Over other words than the hint: an attached ending to the unit's end, or
        // a phrase brief from this word (TOB "to be" under TO, TO under TOB), as
        // clean as the hint. Unrelated later-word spans stay out of this list.
        const briefSpan = path => isPhraseBrief(path) || isPhraseBrief(selected);
        const otherSpan = path => (sameUnit(path) && sameUnit(selected) || briefSpan(path)) && compareHelperPathTiers(path, selected) <= 0 &&
            (!oneStrokeSymbol || !selected.spam && fitting(path));
        // An attached ending leads so a long alias list can't bury it; a phrase
        // brief keeps the candidates' order (the Phrase briefs mode's).
        const leads = path => path.span.end !== selected.span.end && !briefSpan(path);
        const alternatives = state.guidance ? [] : distinctStarterPaths(state.candidates.filter(path => path.outline !== selected.outline &&
            path.span.start === selected.span.start && (path.span.end === selected.span.end ? oneStrokeSymbol ? fitting(path) : path.direct || sameTier(path) : otherSpan(path)) &&
            selected.steps.slice(0, state.step).every((stroke, index) => path.steps[index] === stroke)), selected)
            .sort((a, b) => Number(leads(b)) - Number(leads(a)) || (leads(a) && leads(b) ? b.span.end - a.span.end : 0));
        // Compact's slots follow Short/Long and the Phrase briefs mode (ranking.js compactAlternatives).
        const listOptions = { preference: context.preference || settings.helper_preference, phraseMode: context.phrase_mode || settings.helper_phrase_mode };
        const altMode = alternativeStrokesMode(), showAlternatives = altMode !== "off" && settings.helper_timing === "instant";
        const word = this.targetText.characters(state.target.text).slice(state.target.start, selected.span.end).join("").trim();
        this.host.dataset.phase = state.phase;
        // Phrase briefs in the list: dimmed under Auto, bolder under Prefer (CSS).
        this.alts.dataset.phraseMode = listOptions.phraseMode === "prefer" ? "prefer" : "auto";
        // A leading command is its own step. While the board shows it, the list
        // is empty (a command has no alternative strokes; another command that
        // works goes in the hover), and on the word's step it holds words.
        // Outlines that can't type the word here aren't shown; the debug dump
        // lists them with their reasons.
        const choices = state.guidance ? { words: [], commands: [], repairs: [], endings: [], fold: null } : oneStrokeSymbol ?
            { words: alternativeParts(alternatives.map(path => ({ outline: path.outline, steps: path.steps, pieces: null })),
                { outline: selected.outline, steps: selected.steps, pieces: null }, step, altMode, listOptions), commands: [], repairs: [], endings: [], fold: null } :
            helperBoardChoices(alternatives, selected, state.candidates, step, altMode, listOptions);
        const commandStep = step < (selected.leading_steps || 0);
        const pills = commandStep ? [] : choices.words;
        // The board's label names what the current stroke is for: the command's
        // full name on its own step ("Capitalize, remove space"), a punctuation
        // stroke's name and the capital it leaves ("Full stop & Cap next": the tape
        // and Ruby already show the symbol), else the word.
        // Ruby above the words keeps the short note ("Cap next").
        const mark = !commandStep && selected.step_marks?.[step];
        const label = commandStep ? selected.step_names?.[step] || selected.step_notes?.[step] || "Command" : mark ? mark.label : word;
        const signature = JSON.stringify([state.owner, selected.outline, step, label, actual, pills, choices.commands, choices.repairs, choices.endings, choices.fold, selected.step_operations, selected.step_notes, selected.step_names, selected.required_operations, selected.case_command, settings, showAlternatives, state.phase === "error" ? state.comparison : null, context.paused]);
        if (signature === this.signature) return;
        this.signature = signature;
        this.host.dataset.expected = selected.steps[step];
        this.title.textContent = label;
        const owner = state.owner;
        this.alts.hidden = !showAlternatives;
        // Chapter 25 colors only for a mark's own starter stroke; guidance redraws plain.
        const keyGroups = !!selected.emily && !state.guidance;
        const partial = !!actual && selected.steps.length > 1;
        const highlight = resolveBoardHighlight({ outline: selected.outline, step, compare: actual, partial, keyGroups });
        const boardSignature = JSON.stringify([owner, highlight, label, settings]);
        const updateBoard = this.boardSignature !== boardSignature;
        renderStenoBoardInto(this.tip, this.alts, {
            ...highlight,
            presentation: settings.helper_presentation,
            alts: pills,
            onPickAlt: outline => {
                if (!this.disposed && this.state?.owner === owner && this.choose(outline, owner)) this.focusInput();
            },
        }, { display: boardDisplay("book.board"), customLayout: getCustomLayoutConfig(), showAlternatives, updateBoard });
        this.boardSignature = boardSignature;
        if (updateBoard) this.numberBarWord(label);
        const command = selected.case_command;
        const currentCommand = command && step >= command.step && step < command.step + command.length;
        // What the stroke does goes in the hover over the keyboard and the word
        // title (steno/command-notes.js); the line under the board is for errors.
        const stepNote = selected.step_notes?.[step];
        const stepName = selected.step_names?.[step] || stepNote;
        const info = stepNote ? [`${selected.steps[step]}: ${stepName}`] : mark ? [`${selected.steps[step]}: ${mark.full}`] : (selected.step_operations?.[step] || selected.required_operations || []).filter(op => op !== "text" &&
            !(command && ["case", "retro-case"].includes(op))).map(op => operations[op] || op);
        if (currentCommand) {
            if (!stepNote) info.push(`${selected.steps[step]}: ${caseInstructions[command.kind][command.mode]}`);
            if (command.kind === "next" && command.mode === "lower" && command.pending === "cap") info.push("Replaces pending capitalization.");
        }
        // Other commands that work with the same word, on the command's step only.
        if (commandStep && choices.commands.length)
            info.push(`Also works: ${choices.commands.map(row => row.note ? `${row.label} (${row.note})` : row.label).join(", ")}`);
        // An ending's other strokes on its own step (-S for -Z). Where the lesson
        // keeps the ending separate, the folded outline goes on the stroke it
        // replaces, the root's last (TKAEUT, or EUPB/TKAEUTZ in one).
        const endingLength = selected.ending ? selected.ending.outline.split("/").length : 0;
        const endingStart = selected.ending ? selected.steps.length - (selected.ending.tail ? selected.ending.tail.split("/").length : 0) - endingLength : -1;
        if (selected.ending && step >= endingStart && step < endingStart + endingLength && choices.endings?.length) info.push(`Also works: ${choices.endings.join(", ")}`);
        if (step === endingStart - 1 && choices.fold) info.push(`Also works folded: ${choices.fold}`);
        // Typing the word and fixing it after also works (SP-S, KAT, then KA*PD).
        if ((commandStep || step === 0) && choices.repairs?.length)
            info.push(`Or fix it after: ${choices.repairs.map(row => row.label).join("; ")}`);
        // On a retro fix, the forward way: one stroke before the word does it (KPA*).
        const stepOps = selected.step_operations?.[step] || [];
        const retroStep = stepOps.includes("retro-space") || stepOps.includes("retro-case") || selected.case_command?.kind === "previous" && step >= selected.case_command.step;
        if (retroStep || selected.repair_rank && step === selected.steps.length - 1) {
            const forward = state.candidates.find(path => !path.repair_rank && path.span.end === selected.span.end && path.leading_steps);
            if (forward) info.push(`Next time, ${forward.steps.slice(0, forward.leading_steps).join("/")} before the word does it in one stroke.`);
        }
        if (selected.emily && !state.guidance) info.push(emilyStrokeNote(selected.steps[step]));
        if (selected.phrasing && !state.guidance && !commandStep) info.push("Phrasing brief");
        this.hover(info.join(" · "));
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
    // What the current stroke does, shown on hover over the keyboard and the word
    // title. The diagram is an SVG, so it gets its own <title> as well.
    hover(text) {
        for (const element of [this.tip, this.title]) {
            if (text) element.title = text; else element.removeAttribute("title");
        }
        const svg = this.tip.querySelector("svg");
        if (!svg) return;
        let tooltip = svg.querySelector(":scope > title.book-helper-hover");
        if (!text) { tooltip?.remove(); return; }
        if (!tooltip) {
            tooltip = document.createElementNS("http://www.w3.org/2000/svg", "title");
            tooltip.classList.add("book-helper-hover"); svg.prepend(tooltip);
        }
        tooltip.textContent = text;
    }
    numberBarWord(word) {
        const svg = this.tip.querySelector("svg");
        const isStenoSvg = !!svg?.classList.contains("steno-diagram-svg");
        this.title.hidden = isStenoSvg;
        if (!isStenoSvg) return; // Text and QWERTY-steno presentations keep the word title above the board.
        const bars = [...svg.querySelectorAll('[data-key-id="numberBar"]')];
        const boxes = bars.map(bar => bar.querySelector("rect").getBBox());
        // Steno keeps the number-bar row even with the bar disabled. Place the
        // word in that same empty row, rather than hiding or raising the label.
        const reserved = svg.getAttribute("data-number-bar-row")?.split(" ").map(Number);
        const row = boxes[0] || reserved && { y: reserved[0], height: reserved[1] };
        if (!row) return;
        const left = boxes.length ? Math.min(...boxes.map(box => box.x)) : 0;
        const right = boxes.length ? Math.max(...boxes.map(box => box.x + box.width)) : svg.viewBox.baseVal.width - 2;
        for (const bar of bars) for (const label of bar.querySelectorAll("text")) label.setAttribute("visibility", "hidden");
        for (const old of svg.querySelectorAll(".book-helper-word")) old.remove();
        const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
        label.classList.add("book-helper-word"); label.textContent = word;
        label.setAttribute("x", String((left + right) / 2));
        label.setAttribute("y", String(row.y + row.height / 2));
        label.setAttribute("text-anchor", "middle"); label.setAttribute("dominant-baseline", "central");
        label.setAttribute("fill", "var(--text-content)"); label.style.fontSize = `${row.height * .65}px`;
        (bars[0]?.parentElement || svg.firstElementChild).append(label);
        if (label.getComputedTextLength() > right - left - 8) {
            label.setAttribute("textLength", String(right - left - 8)); label.setAttribute("lengthAdjust", "spacingAndGlyphs");
        }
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
