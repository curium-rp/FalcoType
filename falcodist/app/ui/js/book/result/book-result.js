import { BookReplayProjector, renderBookReplayContent } from "./book-replay.js";
import { BookResultGraph } from "./book-result-graph.js";
import { buildBookResultGraph } from "./book-result-graph-data.js";
import { createResultTapeRow, tapeSeconds, tapeNumberWidth, resultTapeColumns, TapeIdle } from "../../practice/practice-result-tape.js";
import { renderReplayBoard } from "../../steno-app/steno-board.js";
import { markWordBoundary } from "../../steno-app/steno-dict.js";
import { isWindowActive, registerStenoResultInput } from "../../steno-app/steno-engine.js";
import { BookResultTitle, bookResultMetadata, createBookSummary, paintBookSummary } from "./book-result-header.js";
import { renderIcons } from "../../core/ui.js";

export { bookFinishLabel, bookModeInfo, paintBookSummary } from "./book-result-header.js";

const TAPE_ROW_HEIGHT = 30;
const seconds = ms => `${(Math.max(0, ms || 0) / 1000).toFixed(2)}s`;
const clockText = ms => `${Math.floor(Math.round((ms || 0) / 1000) / 60)}:${String(Math.round((ms || 0) / 1000) % 60).padStart(2, "0")}`;
// A single monotonic replay clock. Seeking, changing speed and pausing all
// sample the same position; no Reader, practice clock or audio is involved.
export class BookReplayClock {
    constructor(duration = 0) { this.duration = Math.max(0, duration); this.position = 0; this.speed = 1; this.playing = false; this.anchor = 0; }
    sample(now) {
        if (this.playing) {
            this.position = Math.min(this.duration, this.position + Math.max(0, now - this.anchor) * this.speed);
            this.anchor = Math.max(this.anchor, now);
            if (this.position >= this.duration) this.playing = false;
        }
        return this.position;
    }
    pause(now) { this.sample(now); this.playing = false; }
    play(now) { if (this.position >= this.duration) this.position = 0; this.anchor = now; this.playing = this.duration > 0; }
    seek(time) { this.playing = false; this.position = Math.max(0, Math.min(this.duration, Number(time) || 0)); return this.position; }
    rate(speed, now) { this.sample(now); if ([0.5, 1, 1.5, 2, 3].includes(Number(speed))) this.speed = Number(speed); }
}

export function bookResultAlias(detail) {
    if (detail?.pending || detail?.silent || detail?.undo) return null;
    const word = String(detail?.word || "").trim().toLowerCase();
    return word === "next" ? "continue" : word === "loop" ? "restart" : null;
}
export function bookMiniOutline(row) {
    const outline = row?.outline;
    return typeof outline === "string" && /[A-Z0-9#*]/.test(outline) && /^[#0-9STKPWHRAO*EUFRPBLGTSDZ\/-]+$/.test(outline) ? outline : null;
}

// Observe the existing stream, fence it at result entry, and consume each
// translation once. Engine events carry their context from stroke receipt,
// including asynchronous dictionary loading. External text-only events need
// a fresh timestamp/sequence instead of guessing that a delayed word is new.
export class BookResultCommandGate {
    constructor() { this.lastStroke = 0; this.lastSeq = 0; this.close(); }
    open(context, timestamp) { this.context = context; this.timestamp = timestamp; this.strokeFloor = this.lastStroke; this.seqFloor = this.lastSeq; this.seen = new Set(); }
    close() { this.context = null; this.seen = new Set(); }
    observe(detail) {
        if (Number.isSafeInteger(detail.strokeId) && detail.strokeId > 0) this.lastStroke = Math.max(this.lastStroke, detail.strokeId);
        if (Number.isSafeInteger(detail.seq) && detail.seq > 0) this.lastSeq = Math.max(this.lastSeq, detail.seq);
    }
    accept(detail) {
        const action = bookResultAlias(detail);
        this.observe(detail);
        if (!this.context || !action) return null;
        if (detail.strokeId && (!Number.isSafeInteger(detail.strokeId) || detail.strokeId <= this.strokeFloor) ||
            detail.seq && (!Number.isSafeInteger(detail.seq) || detail.seq <= this.seqFloor)) return null;
        if (Object.hasOwn(detail, "inputContext")) {
            if (detail.inputContext !== this.context) return null;
        } else if (!Number.isFinite(detail.timestamp) || detail.timestamp < this.timestamp ||
            !detail.strokeId && !detail.seq && detail.timestamp === this.timestamp ||
            detail.strokeId && detail.strokeId <= this.strokeFloor || detail.seq && detail.seq <= this.seqFloor) return null;
        const key = detail.strokeId ? `stroke:${detail.strokeId}` : detail.seq ? `seq:${detail.seq}` : `text:${detail.timestamp}:${detail.word}`;
        if (this.seen.has(key)) return null;
        this.seen.add(key);
        return action;
    }
}

function visible(node) { return !!node && !node.hidden && !node.classList.contains("hidden") && !node.inert && node.getClientRects().length > 0; }
function resultOwnsInput(root, target) {
    if (!visible(root) || !isWindowActive()) return false;
    // Escape closes an open title disclosure before it can continue a run.
    if (document.querySelector(".book-result-title:not([hidden])[open]")) return false;
    if (document.body.classList.contains("practice-result-open")) return false;
    if (visible(document.getElementById("historyModal"))) return false;
    for (const dialog of document.querySelectorAll('[role="dialog"], [id$="Modal"], .voice-settings-drawer.open, .study-mode-drawer:not(.hidden)')) {
        if (dialog === root || root.contains(dialog)) continue;
        if (visible(dialog) && dialog.getAttribute("aria-hidden") !== "true") return false;
    }
    const editor = target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
    return !editor || editor === root.querySelector("[data-book-result-command]") ||
        root.contains(editor) && editor.matches("[data-book-progress], [data-book-speed]");
}

export class BookResultView {
    constructor(root, { action = () => {}, release = () => {} } = {}) {
        this.root = root; this.action = action; this.release = release; this.escapeAction = "continue";
        this.listeners = []; this.commandGate = new BookResultCommandGate(); this.clock = new BookReplayClock();
        this.tapeFocus = new TapeIdle(() => { if (this.projection && this.preview && !this.preview.released) this.renderTape(); }, () => this.clock.playing);
        this.originalChildren = [...root.childNodes];
        this.originalTabIndex = root.getAttribute("tabindex"); root.tabIndex = -1;
        this.title = new BookResultTitle();
        root.classList.add("book-hybrid-result");
        this.header = document.createElement("div"); this.header.className = "book-result-header";
        this.summary = document.createElement("div"); this.summary.className = "book-result-summary";
        createBookSummary(this.summary, { live: true });
        this.actions = document.createElement("div"); this.actions.className = "book-result-actions";
        const actionButtons = document.createElement("div"); actionButtons.className = "book-result-action-buttons";
        actionButtons.append(...this.originalChildren);
        this.actions.append(actionButtons); this.header.append(this.summary, this.actions);
        this.stage = document.createElement("div"); this.stage.className = "book-result-stage";
        this.content = document.createElement("div"); this.content.className = "book-result-content";
        this.content.tabIndex = 0;
        this.content.setAttribute("aria-label", "Temporary Book replay");
        this.graph = document.createElement("div"); this.graph.className = "book-result-graph"; this.graph.hidden = true;
        this.graphView = new BookResultGraph(this.graph, {
            inspect: item => this.inspectGraph(item), restore: () => this.restoreInspection(),
            seek: (time, id, error, info) => info?.scrub ? this.scrub(time) : this.seek(time, id, error), play: () => this.togglePlay(),
        });
        this.canvas = this.graphView.canvas;
        this.tape = document.createElement("aside"); this.tape.className = "book-result-tape"; this.tape.hidden = true;
        this.tape.setAttribute("aria-label", "Captured strokes");
        this.tape.innerHTML = `<div class="book-result-input-head"><span>Captured input</span>
            <div class="book-result-view-switch" role="group" aria-label="Captured input view">
            <button type="button" data-book-input-view="tape" aria-pressed="true"><i data-lucide="list" aria-hidden="true"></i><span>Tape</span></button>
            <button type="button" data-book-input-view="keyboard" aria-pressed="false"><i data-lucide="keyboard" aria-hidden="true"></i><span>Keyboard</span></button></div>
            <div class="book-result-stroke book-result-tape-head" data-book-tape-head aria-hidden="true"></div></div>
            <div data-book-tape-rows></div><div class="book-result-keyboard" data-book-input-board hidden></div>
            <p class="book-result-input-caption" data-book-input-caption hidden></p>`;
        this.tape.querySelector("[data-book-tape-head]").append(...resultTapeColumns().map(label => Object.assign(document.createElement("span"), { textContent: label })));
        this.toolbar = document.createElement("div"); this.toolbar.className = "book-result-toolbar";
        this.toolbar.innerHTML = `<div class="book-result-replay-controls" data-book-replay-controls><button type="button" data-book-play><i data-lucide="play" aria-hidden="true"></i><span>Replay</span></button>
            <label>Speed <select name="book-replay-speed" data-book-speed aria-label="Replay speed"><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="1.5">1.5×</option><option value="2">2×</option><option value="3">3×</option></select></label>
            <input name="book-replay-position" data-book-progress type="range" min="0" max="1" step="1" value="0" aria-label="Replay position">
            <output data-book-playback-position>0:00</output><button type="button" data-book-preview aria-expanded="false"><i data-lucide="chart-no-axes-combined" aria-hidden="true"></i><span>Graph</span></button>
            <button type="button" data-book-tape-toggle aria-expanded="false" hidden><i data-lucide="keyboard" aria-hidden="true"></i><span>Input</span></button></div>
            <button type="button" data-book-history><i data-lucide="history" aria-hidden="true"></i><span>History</span></button>
            <button type="button" class="book-result-mini" data-book-release><i data-lucide="x" aria-hidden="true"></i></button>`;
        this.notice = document.createElement("p"); this.notice.className = "book-result-notice"; this.notice.setAttribute("role", "status");
        this.footer = document.createElement("div"); this.footer.className = "book-result-footer";
        this.footer.append(this.toolbar, this.notice);
        // Keep the existing save/retry owner and IDs; while a result is open
        // its symbol joins the toolbar instead of floating over the snapshot.
        const save = document.getElementById("bookPracticeSave");
        if (save) {
            this.saveHome = { node: save, parent: save.parentNode, next: save.nextSibling };
        }
        this.stage.append(this.content, this.tape);
        root.append(this.header, this.stage, this.graph, this.footer);
        const find = name => root.querySelector(`[data-book-${name}]`); this.find = find;
        for (const [key, label] of [["preview", "Show session graph"],
            ["tape-toggle", "Show captured input"], ["history", "Open history"], ["release", "Close temporary preview"]]) {
            find(key).setAttribute("aria-label", label); find(key).title = label;
        }
        this.command = document.createElement("input"); this.command.dataset.bookResultCommand = "";
        this.command.className = "book-result-command"; this.command.autocomplete = "off"; this.command.spellcheck = false;
        this.command.name = "book-result-command";
        this.command.setAttribute("aria-label", "Result command: next or loop, then Enter");
        this.command.placeholder = "next / loop ↵";
        this.commandPanel = document.createElement("div"); this.commandPanel.className = "book-result-command-panel"; this.commandPanel.hidden = true;
        this.commandPanel.id = `book-result-commands-${crypto.randomUUID()}`;
        const commandHint = document.createElement("p"); commandHint.textContent = "Type next or loop, then Enter";
        this.commandPanel.append(commandHint, this.command); this.actions.append(this.commandPanel);
        this.commandToggle = document.createElement("button"); this.commandToggle.type = "button"; this.commandToggle.dataset.bookCommands = "";
        this.commandToggle.innerHTML = '<i data-lucide="terminal" aria-hidden="true"></i><span>Commands</span>';
        this.commandToggle.setAttribute("aria-controls", this.commandPanel.id); this.commandToggle.setAttribute("aria-expanded", "false");
        actionButtons.append(this.commandToggle);
        this.listen(this.commandToggle, "click", () => this.showCommands(this.commandPanel.hidden));
        this.listen(document, "pointerdown", event => {
            if (!this.commandPanel.hidden && !this.commandPanel.contains(event.target) && !this.commandToggle.contains(event.target)) this.showCommands(false, false);
        });
        this.listen(find("play"), "click", () => this.togglePlay());
        this.listen(find("progress"), "input", event => this.seek(Number(event.target.value)));
        this.listen(find("speed"), "change", event => { this.clock.rate(event.target.value, performance.now()); this.paint(); });
        this.listen(find("preview"), "click", () => { this.pause(); this.showGraph(this.graph.hidden); });
        this.listen(this.graph.querySelector("[data-graph-close]"), "click", () => this.showGraph(false));
        this.listen(find("tape-toggle"), "click", () => { this.tapeOpen = !this.tapeOpen; this.syncTape(); });
        // User scroll intent stops following; Replay, a seek or a graph pick
        // resumes it. Programmatic reveal/resize scrolls must not disable it,
        // and playback cannot replace a manually read page.
        for (const type of ["wheel", "touchstart", "pointerdown"]) this.listen(this.content, type, () => this.setFollow(false), { passive: true });
        this.listen(this.content, "keydown", event => {
            if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) this.setFollow(false);
        });
        this.listen(find("history"), "click", () => { this.pause(); document.dispatchEvent(new CustomEvent("book-history-request", { detail: { kind: this.summaryValue?.input_mode === "qwerty" ? "qwerty" : "steno" } })); });
        this.listen(find("release"), "click", () => this.release());
        this.listen(this.tape, "scroll", () => this.paintTapeRows());
        for (const button of this.graph.querySelectorAll("[data-graph-error]")) this.listen(button, "click", () => this.error(Number(button.dataset.graphError)));
        for (const button of this.tape.querySelectorAll("[data-book-input-view]"))
            this.listen(button, "click", () => this.setInputView(button.dataset.bookInputView));
        this.resizeObserver = new ResizeObserver(() => {
            this.root.classList.toggle("is-compact", this.root.clientWidth < 700);
            this.stage.style.setProperty("--book-result-scroll-edge", `${this.stage.clientHeight * .25}px`);
            this.root.style.setProperty("--book-result-footer-height", `${this.footer.offsetHeight + 12}px`);
            this.syncTape();
            if (this.preview) { this.rendered?.layout?.(); this.graphView.resize(); if (this.follow) this.reveal(); }
        });
        this.resizeObserver.observe(this.stage);
        this.resizeObserver.observe(this.footer);
        this.listen(this.content, "scroll", () => this.rendered?.layout?.(), { passive: true });
        this.listen(document.fonts, "loadingdone", () => this.rendered?.layout?.());
        this.listen(document, "visibilitychange", () => { if (document.hidden) this.pause(); });
        this.listen(window, "blur", () => { this.pause(); this.showCommands(false, false); });
        this.listen(document, "book-result-covered", () => { this.pause(); this.showCommands(false, false); });
        this.listen(document, "book-history-deleted", event => {
            if (!visible(root) || event.detail?.id !== this.summaryValue?.id) return;
            this.release();
            this.notice.textContent = "Saved summary deleted; current run totals retained";
        });
        this.listen(document, "steno-stroke", event => this.commandGate.observe(event.detail || {}), true);
        for (const name of ["steno-word", "steno-undo"]) this.listen(document, name, event => {
            const detail = event.detail || {};
            const owns = this.commandGate.context && resultOwnsInput(root, document.activeElement);
            if (!owns) { this.commandGate.observe(detail); return; }
            const action = name === "steno-word" ? this.commandGate.accept(detail) : null;
            event.stopImmediatePropagation();
            if (action) { markWordBoundary(); this.command.value = ""; this.showCommands(false); this.action(action); }
            else if (!detail.pending && !detail.silent) markWordBoundary();
        }, true);
        this.listen(document, "keydown", event => {
            if (event.defaultPrevented || event.isComposing || !resultOwnsInput(root, event.target)) return;
            const reset = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "r";
            const escape = event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
            const enter = event.target === this.command && event.key === "Enter";
            if (!reset && !escape && !enter) return;
            event.preventDefault(); event.stopImmediatePropagation();
            if (event.repeat) return;
            if (escape && !this.commandPanel.hidden) { this.showCommands(false); return; }
            if (escape && !this.graph.hidden) {
                if (this.graphView.inspection) { this.graphView.clearInspection(); this.canvas.focus({ preventScroll: true }); }
                else this.showGraph(false);
                return;
            }
            const action = enter ? bookResultAlias({ word: this.command.value }) : reset ? "restart" : this.escapeAction;
            if (action) { this.command.value = ""; markWordBoundary(); this.showCommands(false); this.action(action); }
        }, true);
        this.clear();
        renderIcons();
    }
    listen(target, type, fn, options) { target?.addEventListener(type, fn, options); this.listeners.push(() => target?.removeEventListener(type, fn, options)); }
    setSummary(summary, context = null) {
        if (!summary) return;
        this.summaryValue = bookResultMetadata(summary, context);
        paintBookSummary(this.summary, this.summaryValue);
        this.title.show(this.summaryValue);
    }
    open(review, outcome) {
        if (this.disposed) return;
        this.clear(); this.setSummary(review?.summary || outcome, review?.context);
        this.qwertyResult = review?.context?.input_mode === "qwerty" ||
            !!review?.preview?.events.some(event => event.type === "edit" && event.input_kind === "qwerty");
        // The save symbol sits in the toolbar, just before History.
        if (this.saveHome) this.toolbar.insertBefore(this.saveHome.node, this.find("history"));
        // A stopped run was a reset: Esc on its result keeps resetting, not continuing.
        this.escapeAction = outcome?.reason === "stopped_early" ? "reset" : "continue";
        this.armCommands(outcome);
        const preview = review?.preview;
        if (!preview || preview.released || !preview.targets.length) { this.notice.textContent = "Temporary replay unavailable; summary retained"; return; }
        this.preview = preview;
        this.stopRelease = preview.onRelease?.(() => this.clear(true));
        this.projector = new BookReplayProjector(preview);
        this.full = this.projector.project(Infinity);
        this.clock = new BookReplayClock(this.full.through_ms);
        this.graphModel = buildBookResultGraph(preview, this.projector, review?.context?.raw_flag === "NRS");
        this.errors = this.graphModel.errors; this.points = this.graphModel.points;
        this.graphView.load(this.graphModel);
        this.find("progress").max = String(this.clock.duration);
        for (const key of ["play", "speed", "progress", "preview", "release"]) this.find(key).disabled = false;
        this.find("replay-controls").hidden = false; this.find("release").hidden = false;
        this.stage.hidden = false; this.summary.hidden = false;
        this.notice.textContent = preview.partial ? `Temporary replay limited to ${seconds(this.full.through_ms)}; summary covers the full run` : "Temporary replay · kept only for this result";
        this.notice.dataset.previewState = preview.partial ? "partial" : "ready";
        this.seek(this.clock.duration);
        // A result opens on the whole run, nothing selected.
        this.tapeFocus.rest(); this.renderTape();
    }
    armCommands(outcome) {
        if (this.disposed || !outcome) return;
        const context = `${outcome.id}:${crypto.randomUUID()}`;
        this.commandGate.open(context, Date.now()); this.command.dataset.bookResultContext = context;
        this.releaseInputContext?.();
        this.releaseInputContext = registerStenoResultInput(context, () => !this.qwertyResult && resultOwnsInput(this.root, document.activeElement));
        this.command.value = ""; markWordBoundary();
        if (resultOwnsInput(this.root, this.root)) this.root.focus({ preventScroll: true });
    }
    showCommands(show, focus = true) {
        const restore = this.commandPanel.contains(document.activeElement);
        this.commandPanel.hidden = !show; this.commandToggle.setAttribute("aria-expanded", String(show));
        if (show && focus) this.command.focus({ preventScroll: true });
        else if (!show && restore && focus) this.commandToggle.focus({ preventScroll: true });
    }
    playLabel(playing) {
        const button = this.find("play");
        if (button.dataset.playing === String(playing)) return;
        button.dataset.playing = String(playing);
        button.innerHTML = `<i data-lucide="${playing ? "pause" : "play"}" aria-hidden="true"></i><span>${playing ? "Pause" : "Replay"}</span>`;
        this.find("play").setAttribute("aria-label", playing ? "Pause replay" : "Play replay");
        this.find("play").title = playing ? "Pause replay" : "Play replay";
        renderIcons();
    }
    pause(sync = true) {
        // The tape stays on the paused time, then settles back to idle.
        if (this.clock.playing) this.tapeFocus.wake();
        this.clock.pause(performance.now()); cancelAnimationFrame(this.raf || 0); this.raf = 0; this.playLabel(false);
        if (sync && this.preview && !this.preview.released) this.paint();
    }
    togglePlay() {
        if (!this.preview || this.preview.released) return this.clear();
        if (this.clock.playing) { this.pause(); this.paint(); return; }
        this.clock.play(performance.now()); this.eventId = Infinity; this.errorSelection = null; this.tapeFocus.wake();
        this.setFollow(true); this.showGraph(false); this.playLabel(true);
        const tick = now => {
            this.raf = 0;
            if (this.preview?.released) { this.clear(true); return; }
            if (!this.preview || !visible(this.root)) { this.pause(); return; }
            this.clock.sample(now); this.paint();
            // Playback that ran to the end stays on its last time, then settles back to idle.
            if (this.clock.playing) this.raf = requestAnimationFrame(tick); else { this.playLabel(false); this.tapeFocus.wake(); }
        };
        this.paint(true); this.raf = requestAnimationFrame(tick);
    }
    seek(time, id = Infinity, error = null) {
        this.tapeFocus.wake();
        this.graphView.clearInspection(false); this.inspectionScroll = null; this.inspectionKey = null;
        this.pause(false); this.clock.seek(time); this.eventId = id; this.errorSelection = error;
        this.setFollow(true); this.showGraph(false); this.tapeOpen = false; this.paint(true);
    }
    // A drag along the graph moves the replay under it and keeps the graph open.
    scrub(time) {
        this.tapeFocus.wake(); this.inspectionScroll = null; this.inspectionKey = null;
        this.pause(false); this.clock.seek(time); this.eventId = Infinity; this.errorSelection = null;
        this.setFollow(true); this.paint(true);
    }
    setFollow(value) { this.follow = value; }
    showGraph(show) {
        if (show) this.showCommands(false, false);
        if (!show) this.graphView.hide();
        const restoreFocus = !show && this.graph.contains(document.activeElement);
        this.graph.hidden = !show; this.find("preview").setAttribute("aria-expanded", String(show));
        this.root.classList.toggle("is-graph-open", show);
        if (show) { this.paintGraph(); this.canvas.focus({ preventScroll: true }); }
        else if (restoreFocus) this.find("preview").focus({ preventScroll: true });
    }
    syncTape() {
        // The tape lists the whole run, so it shows from the start, not from the first stroke shown.
        const available = this.projection?.input_mode === "steno" && !!this.projector?.rows.size, compact = this.root.classList.contains("is-compact");
        this.find("tape-toggle").hidden = !available || !compact;
        this.tape.hidden = !available || compact && !this.tapeOpen;
        this.root.classList.toggle("has-result-input", available);
        this.find("tape-toggle").setAttribute("aria-expanded", String(!this.tape.hidden));
    }
    error(direction) {
        if (this.graphView.stepInspection(direction)) return;
        const selected = this.errors?.indexOf(this.errorSelection);
        if (selected >= 0) {
            const next = this.errors[selected + direction];
            if (next) this.seek(next.t, next.id, next);
            return;
        }
        const current = [this.clock.position, this.projection?.event_id ?? 0];
        const compare = error => error.t - current[0] || error.id - current[1];
        const error = direction > 0 ? this.errors?.find(error => compare(error) > 0) : this.errors?.findLast(error => compare(error) < 0);
        if (error) this.seek(error.t, error.id, error);
    }
    paint(force = false) {
        if (this.preview?.released) { this.clear(true); return; }
        if (!this.preview) return;
        const eventId = this.projector.eventAt(this.clock.position, this.eventId ?? Infinity);
        if (force || this.projection?.event_id !== eventId) {
            this.paintProjection(this.projector.project(this.clock.position, this.eventId ?? Infinity), this.errorSelection, force);
        }
        const format = this.clock.duration < 10000 ? seconds : clockText;
        this.find("progress").value = String(this.clock.position); this.find("playback-position").textContent = `${format(this.clock.position)} / ${format(this.clock.duration)}`;
        this.graphView.setPosition(this.clock.position);
    }
    paintProjection(projection, error = null, force = false) {
        this.projection = projection;
        if (error && projection.current?.target.id === error.target_id) {
            projection.current.word_start = error.word_start; projection.current.word_end = error.word_end;
            projection.selected_stroke_id = error.stroke_ids.at(-1) ?? null;
        }
        if (this.follow || force) {
            const scrollTop = this.content.scrollTop;
            this.rendered = renderBookReplayContent(this.content, projection); this.content.scrollTop = scrollTop;
            const index = projection.current?.word_start;
            this.rendered.spans.forEach((span, i) => span.classList.toggle("book-replay-selected", index != null && i >= index && i < projection.current?.word_end));
            this.reveal(force);
        }
        this.renderTape();
    }
    inspectGraph(item) {
        if (!this.preview || this.preview.released) return;
        const id = this.projector.eventAt(item.time, item.id), key = `${id}:${item.error?.word_start ?? ""}`;
        // Any movement over the graph is use: it keeps the tape on the hovered time.
        const wasIdle = this.tapeFocus.idle; this.tapeFocus.wake();
        if (this.inspectionKey === key) { if (wasIdle) this.renderTape(); return; }
        this.inspectionScroll ??= this.content.scrollTop; this.inspectionKey = key;
        this.paintProjection(this.projector.project(item.time, item.id), item.error, true);
    }
    restoreInspection() {
        if (this.inspectionScroll == null) return;
        const scroll = this.inspectionScroll; this.inspectionScroll = null; this.inspectionKey = null;
        if (this.preview && !this.preview.released) { this.paint(true); this.content.scrollTop = scroll; this.rendered?.layout?.(); }
    }
    paintGraph() {
        if (!this.graph.hidden && this.preview) {
            this.graphView.show(this.clock.position);
            for (const button of this.graph.querySelectorAll("[data-graph-error]")) button.disabled = !this.errors.length;
        }
    }
    renderTape() {
        const p = this.projection, selected = p.selected_stroke_id ?? p.current?.edit?.stroke_ids?.at(-1);
        this.selectedStroke = p.tape.find(row => row.id === selected) || null;
        this.syncTape();
        // The whole run, as on the Practice tape. Idle: as it ended, nothing selected.
        // Timestamp: as of the shown time, strokes still ahead dimmed.
        const idle = this.tapeFocus.idle;
        this.tapeRows = this.projector?.runTape(idle ? Infinity : p.event_id) || []; this.tapeSelected = idle ? null : selected;
        const host = this.find("tape-rows"); this.tape.style.setProperty("--result-tape-number", tapeNumberWidth(this.tapeRows.length));
        this.paintTapeRows();
        if (idle) { this.renderInputView(); return; }
        // Keep the selected stroke, or the newest one shown, in view.
        const shown = this.tapeRows.findLastIndex(row => !row.future), index = this.tapeRows.findIndex(row => row.id === selected);
        const top = host.offsetTop + (index >= 0 ? index : Math.max(0, shown)) * TAPE_ROW_HEIGHT;
        if (this.tape.clientHeight && (top < this.tape.scrollTop + host.offsetTop || top + TAPE_ROW_HEIGHT > this.tape.scrollTop + this.tape.clientHeight)) {
            this.tape.scrollTop = Math.max(0, top - (this.tape.clientHeight - TAPE_ROW_HEIGHT) / 2);
            this.paintTapeRows();
        }
        this.renderInputView();
    }
    // Only the rows near the view exist, so a long run's replay stays cheap.
    paintTapeRows() {
        const host = this.find("tape-rows"), rows = this.tapeRows || [];
        const first = Math.max(0, Math.floor((this.tape.scrollTop - host.offsetTop) / TAPE_ROW_HEIGHT) - 5);
        const last = Math.min(rows.length, first + Math.ceil((this.tape.clientHeight || 200) / TAPE_ROW_HEIGHT) + 10);
        const focused = host.contains(document.activeElement) ? document.activeElement.dataset.bookStroke : null;
        host.style.paddingTop = `${first * TAPE_ROW_HEIGHT}px`; host.style.paddingBottom = `${Math.max(0, rows.length - last) * TAPE_ROW_HEIGHT}px`;
        host.replaceChildren(...rows.slice(first, last).map((row, offset) => {
            const status = row.state === "corrected" ? "Corrected" : row.state === "mistake" || row.isMiss ? "Miss" : "";
            const button = createResultTapeRow({ number: first + offset + 1, stroke: row.outline, expected: row.expected, isMiss: !!row.isMiss,
                caret: row.caret, word: row.word, tags: row.tags, title: row.title, attach: row.attach, joined: row.joined,
                className: `book-result-stroke${row.id === this.tapeSelected ? " is-on" : ""}${row.state === "mistake" ? " is-mistake" : row.state === "corrected" ? " is-corrected" : ""}${row.isPartial ? " is-partial-miss" : ""}${row.isUndo ? " is-undo" : ""}${row.isUndone ? " is-undone" : ""}${row.joined ? " is-joined" : ""}${row.future ? " is-future" : ""}` });
            button.dataset.bookStroke = String(row.id);
            button.title = [tapeSeconds(row.t), row.outline, status].filter(Boolean).join(" · ");
            button.addEventListener("click", () => this.seek(row.settle_t ?? row.t, row.settle_id ?? row.id));
            return button;
        }));
        if (focused) host.querySelector(`[data-book-stroke="${focused}"]`)?.focus({ preventScroll: true });
    }
    setInputView(view) { this.inputView = view === "keyboard" ? "keyboard" : "tape"; this.renderInputView(); }
    renderInputView() {
        const keyboard = this.inputView === "keyboard", outline = bookMiniOutline(this.selectedStroke);
        for (const button of this.tape.querySelectorAll("[data-book-input-view]")) {
            button.setAttribute("aria-pressed", String(button.dataset.bookInputView === this.inputView));
            button.disabled = button.dataset.bookInputView === "keyboard" && !(this.tapeRows || []).some(row => bookMiniOutline(row));
        }
        this.find("tape-rows").hidden = keyboard; this.find("tape-head").hidden = keyboard; this.find("input-board").hidden = !keyboard;
        const grade = this.selectedStroke;
        const boardHost = this.find("input-board");
        if (keyboard && outline) {
            renderReplayBoard(boardHost, {
                actual: outline,
                expected: bookMiniOutline({ outline: grade.expected }) || "",
                accurate: !grade.isMiss,
                isPartial: !!grade.isPartial,
                type: grade.isUndo ? "undo" : "stroke",
            }, 0, { display: { diagram_size: 50, split_layout: false, split_distance: 0 } });
        } else {
            boardHost.replaceChildren();
        }
        this.find("input-caption").hidden = !keyboard;
        this.find("input-caption").textContent = outline ? `${outline}${this.selectedStroke.word ? ` · ${this.selectedStroke.word}` : ""}` : "No captured stroke at this position";
    }
    reveal(force = false) {
        if (!this.rendered?.unit || !visible(this.root)) return;
        const span = this.rendered.spans[this.projection.current.word_start ?? this.projection.current.target.offset] || this.rendered.spans.at(-1) || this.rendered.unit;
        const box = this.content.getBoundingClientRect(), word = span.getBoundingClientRect();
        // The open graph covers the bottom of the text.
        const bottom = this.graph.hidden ? box.bottom : Math.min(box.bottom, this.graph.getBoundingClientRect().top);
        // Follow only when the word leaves the visible band, never lock a line.
        if (force || word.top < box.top + 12 || word.bottom > bottom - 12)
            this.content.scrollTop += word.top - box.top - Math.max(12, (bottom - box.top - word.height) / 2);
    }
    clear(keepCommands = false) {
        this.stopRelease?.(); this.stopRelease = null;
        this.pause(false);
        this.graphView.clear(); this.graphModel = null; this.inspectionScroll = null; this.inspectionKey = null;
        this.showCommands(false, false);
        if (!keepCommands) {
            this.title.hide(); this.summaryValue = null;
            this.escapeAction = "continue";
            this.restoreSaveStatus();
            this.commandGate.close();
            this.releaseInputContext?.(); this.releaseInputContext = null;
            if (this.command) { this.command.value = ""; delete this.command.dataset.bookResultContext; }
        }
        this.rendered?.dispose?.();
        this.projector?.release(); this.projector = null;
        this.preview = null; this.full = null; this.projection = null; this.rendered = null; this.selectedStroke = null; this.errorSelection = null; this.errors = []; this.points = [];
        this.tapeFocus.rest(); this.tapeRows = []; this.paintTapeRows(); this.inputView = "tape"; this.renderInputView();
        this.clock = new BookReplayClock(); this.content.replaceChildren();
        this.graph.hidden = true; this.tape.hidden = true; this.summary.hidden = false;
        this.root.classList.remove("is-graph-open", "has-result-input");
        this.stage.hidden = true; this.find("replay-controls").hidden = true; this.find("release").hidden = true;
        this.tapeOpen = false; this.setFollow(true); this.find("preview").setAttribute("aria-expanded", "false");
        for (const key of ["play", "speed", "progress", "preview", "release"]) this.find(key).disabled = true;
        this.find("speed").value = "1"; this.find("progress").value = "0"; this.find("playback-position").textContent = "0:00";
        this.notice.textContent = "Temporary replay unavailable; summary retained";
        this.notice.dataset.previewState = "unavailable";
    }
    restoreSaveStatus() {
        if (!this.saveHome?.parent) return;
        const { node, parent, next } = this.saveHome;
        parent.insertBefore(node, next?.parentNode === parent ? next : null);
    }
    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.resizeObserver.disconnect();
        this.clear(); this.tapeFocus.dispose(); this.listeners.splice(0).forEach(remove => remove());
        this.graphView.dispose();
        this.title.destroy();
        this.saveHome = null;
        this.summaryValue = null; this.command.remove();
        this.root.replaceChildren(...this.originalChildren); this.originalChildren = [];
        this.root.classList.remove("book-hybrid-result", "is-compact");
        this.root.style.removeProperty("--book-result-footer-height");
        if (this.originalTabIndex === null) this.root.removeAttribute("tabindex"); else this.root.setAttribute("tabindex", this.originalTabIndex);
    }
}

