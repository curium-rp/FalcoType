import { BookInputDisplay } from "../book-typing-run.js";
import { BookRunInputSource, bookEventSource } from "../book-input-source.js";
import { positionBookDiagram } from "../book-diagram-position.js";
import { getBookDisplaySettings } from "../../settings/book-profile.js";
import { getZone, saveZone } from "../../core/settings-zones.js";
import { closeTapeQuickSettings, maxTapeLeft, positionQuickSettings, saveTape, toggleTapeQuickSettings } from "../../practice/paper-tape.js";
import { getCustomLayoutConfig } from "../../settings/customize.js";
import { getKeyboardSettings, keyboardVisual, reportKeyboardSource } from "../../keyboard/profiles.js";
import { renderNormalKeyboard, normalKeyboardEventCode } from "../../keyboard/layouts.js";
import { createTapeRow, STENO_HEADER, shouldShowIdleBoard, syncDiagramSvg } from "../../steno/render.js";
import { formatOutline, hasRawStenoStream, registerBookTypingPolicy } from "../../steno-app/steno-engine.js";
import { showToast } from "../../core/ui.js";
import { QwertyInput } from "../../keyboard/qwerty/input.js";

// One observer per Book controller. It consumes existing events, never input devices.
export class BookOverlays {
    constructor(input, canInput, observe = () => {}) {
        this.input = input; this.canInput = canInput; this.observe = observe; this.model = new BookInputDisplay();
        this.runSource = new BookRunInputSource();
        this.qwerty = new QwertyInput(input, () => this.active && this.canInput() && this.mode() === "qwerty");
        this.releaseRouting = registerBookTypingPolicy(() => {
            this.runSource.configure(getKeyboardSettings("book").visual);
            const focused = document.activeElement;
            if (focused !== input && focused?.closest('input,textarea,select,[contenteditable="true"]')) return null;
            return this.active ? this.runSource.mode : null;
        });
        this.active = false; this.keys = new Set(); this.listeners = [];
        this.saveAttempts = new Map(); this.failedPatch = {};
        this.diagram = document.getElementById("bookPracticeDiagram");
        if (this.diagram) this.diagram.dataset.bookOverlayOwned = "true";
        this.panel = document.createElement("aside");
        this.panel.id = "bookPaperTape"; this.panel.className = "paper-tape book-input-tape";
        this.panel.setAttribute("aria-label", "Book paper tape"); this.panel.hidden = true;
        this.panel.innerHTML = `<div class="paper-tape-header"><div class="paper-tape-head" id="bookTapeHandle" title="Drag to move · Scroll to resize"></div>
            <button type="button" class="paper-tape-settings-button" id="bookTapeSettingsButton" aria-label="Paper tape settings" aria-haspopup="dialog" aria-controls="paperTapeQuickSettings" aria-expanded="false" title="Paper tape settings">⋯</button></div>
            <div class="paper-tape-lines" id="bookTapeLines"></div>
            <div id="bookTapeError" class="tape-save-error" hidden>Could not save tape settings. <button id="bookTapeRetry" type="button">Retry</button></div>`;
        document.body.append(this.panel);
        this.el = id => this.panel.querySelector(`#${id}`);
        this.el("bookTapeHandle").textContent = STENO_HEADER;
        this.listen = (target, type, handler, options) => {
            target.addEventListener(type, handler, options); this.listeners.push(() => target.removeEventListener(type, handler, options));
        };
        this.listen(document, "steno-stroke", event => {
            const detail = event.detail || {};
            if (Number.isSafeInteger(detail.strokeId)) this.lastStrokeId = Math.max(this.lastStrokeId || 0, detail.strokeId);
            if (!this.canInput() || !this.runSource.accepts("steno") || detail.strokeId && detail.strokeId <= (this.retiredStrokeId || 0)) return;
            if (this.simpleSteno()) { this.linkNotice("connected"); return; }
            const stroke = { ...detail, outline: detail.outline || formatOutline(detail.rawKeys || []) };
            if (this.model.stroke(stroke)) {
                this.runSource.accept("steno");
                this.stenoLink(); this.linkHeld = true;
                this.lastStroke = { ...stroke, outline: this.model.outline };
                observe({ kind: "stroke", detail: this.lastStroke });
            }
            this.render();
        });
        this.listen(document, "steno-chord-preview", event => {
            if (!this.canInput() || !this.runSource.accepts("steno") || !event.detail?.keys?.length || this.simpleSteno()) return;
            this.model.source = "steno";
            // The committed stroke supplies its outline; held keys only preview it.
            this.previewKeys = event.detail.keys; this.render();
        });
        this.listen(input, "keydown", event => {
            if (!this.canInput() || event.isComposing) return;
            const code = this.keyName(event);
            if (code) this.keys.add(code);
            this.render();
        });
        this.listen(input, "keyup", event => { this.keys.delete(this.keyName(event)); this.render(); });
        const releaseKeys = () => { this.keys.clear(); this.previewKeys = null; this.render(); };
        this.listen(input, "blur", releaseKeys);
        this.listen(window, "blur", releaseKeys);
        for (const name of ["book-display-change", "book-overlay-refresh", "custom-steno-layout-changed", "normal-keyboard-change"])
            this.listen(document, name, () => this.render());
        this.listen(document, "steno-engine-mode-changed", () => { this.syncInputMode(true); this.render(); });
        this.listen(document, "steno-link-status", () => { this.syncInputMode(); this.render(); });
        this.listen(document, "book-input-policy-change", () => { this.qwerty.clear(); this.syncInputMode(true); this.render(); });
        this.listen(document, "book-helper-feedback", event => {
            if (this.active && this.model.grade(event.detail?.tape)) this.render();
        });
        // The tape switch and position (book.tape), its look (app.tape) and the QWERTY board (book.board).
        this.listen(document, "settings-change", event => {
            if (["book.tape", "app.tape", "book.board"].includes(event.detail.zone)) this.render();
        });
        this.listen(window, "resize", () => this.render());
        this.listen(this.panel, "click", event => event.stopPropagation());
        const settingsButton = this.el("bookTapeSettingsButton");
        const toggleSettings = () => toggleTapeQuickSettings(settingsButton, { anchor: this.panel, returnFocus: input,
            clear: () => { this.model.rows = []; this.render(); } });
        settingsButton.addEventListener("click", toggleSettings);
        this.panel.addEventListener("contextmenu", event => { event.preventDefault(); event.stopPropagation(); toggleSettings(); });
        this.el("bookTapeRetry").addEventListener("click", () => this.save(this.failedPatch || {}));
        const handle = this.el("bookTapeHandle");
        handle.addEventListener("pointerdown", event => {
            if (event.button !== 0) return;
            const box = this.panel.getBoundingClientRect(); this.drag = { id: event.pointerId, x: event.clientX - box.left, y: event.clientY - box.top };
            handle.setPointerCapture(event.pointerId);
        });
        handle.addEventListener("pointermove", event => {
            if (this.drag?.id === event.pointerId) this.position(event.clientX - this.drag.x, event.clientY - this.drag.y);
        });
        const finish = event => {
            if (this.drag?.id !== event.pointerId) return;
            const box = this.panel.getBoundingClientRect(); this.drag = null;
            if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
            this.save({ x: box.left, y: box.top });
        };
        for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) handle.addEventListener(event, finish);
        handle.addEventListener("wheel", event => {
            event.preventDefault();
            if (performance.now() - (this.lastWheel ?? -Infinity) < 90) return;
            this.lastWheel = performance.now();
            saveTape("app.tape", { size_percent: Math.max(75, Math.min(200, getZone("app.tape").size_percent + (event.deltaY < 0 ? 5 : -5))) });
        }, { passive: false });
        this.listen(window, "pagehide", () => this.dispose(), { once: true });
        this.syncInputMode(); this.render();
    }
    mode() { this.runSource.configure(getKeyboardSettings("book").visual); return this.runSource.mode; }
    // Steno comes raw (strokes from FalcoType's engine or a live Plover link) or
    // as text: Plover with no link types its own translations (simple steno).
    // The link is read live until the run's first input, then holds for the run,
    // so one run never mixes the two: a raw run that loses its link waits for it,
    // and a simple run that gains one stays simple until the next run.
    stenoLink() {
        if (!this.linkHeld) this.link = hasRawStenoStream() ? "raw" : "text";
        return this.link;
    }
    usesRawInput() { return this.mode() === "steno" && this.stenoLink() === "raw"; }
    simpleSteno() { return this.mode() === "steno" && this.stenoLink() === "text"; }
    inputPath() { return this.mode() === "qwerty" ? "qwerty" : this.simpleSteno() ? "steno_text" : "steno"; }
    inputKindFor(event) { return event.bookSteno ? "steno" : event.bookStenoText ? "steno_text" : "qwerty"; }
    // Why typing does nothing: the raw link dropped mid-run, or came up during a simple run.
    linkNotice(kind) {
        const now = performance.now();
        if (now - (this.noticeAt ?? -Infinity) < 4000) return;
        this.noticeAt = now;
        showToast(kind === "lost" ? "Plover's link dropped: typing resumes when it reconnects" :
            "Plover is linked now: start a new run to type with raw strokes", "warning");
    }
    // Native text in a raw run is Plover's echo; with the link down it is all there is.
    rejectNative() { if (!hasRawStenoStream()) this.linkNotice("lost"); }
    paintSimple() { document.getElementById("bookPracticeNoRaw")?.toggleAttribute("hidden", !this.simpleSteno()); }
    syncInputMode(reset = false) {
        this.stenoLink();
        this.paintSimple();
        if (this.runSource.locked && !reset) return;
        this.model.source = this.runSource.value !== "unknown" ? this.runSource.value : this.mode();
        this.keys.clear(); this.previewKeys = null;
    }
    state(active, canType, text = "") {
        this.active = active;
        this.model.text = text;
        if (!canType) { this.keys.clear(); this.previewKeys = null; this.qwerty.clear(); }
        this.render();
    }
    keyName(event) {
        return normalKeyboardEventCode(getKeyboardSettings("book"), event);
    }
    selection() { this.retiredStrokeId = this.lastStrokeId || 0; this.qwerty.clear(); }
    // The stroke that opened this unit was seen by the one before it: it belongs here.
    carry(strokeId) {
        if (!strokeId || this.lastStroke?.strokeId !== strokeId) return;
        this.retiredStrokeId = Math.min(this.retiredStrokeId || 0, strokeId - 1);
        this.observe({ kind: "stroke", detail: this.lastStroke });
    }
    acceptsTranslation(detail) {
        if (!this.runSource.accepts("steno") || this.simpleSteno()) return false;
        if (!Number.isSafeInteger(detail.strokeId) || !detail.strokeId) return true;
        return detail.strokeId > (this.retiredStrokeId || 0) &&
            (detail.strokeId > (this.lastStrokeId || 0) || this.model.seen.has(`stroke:${detail.strokeId}`));
    }
    // A control stroke made while input is closed: the stroke event was not
    // observed, so only the source and the current target's fence apply.
    acceptsControl(detail) {
        return this.runSource.accepts("steno") && !this.simpleSteno() && !(detail.strokeId <= (this.retiredStrokeId || 0));
    }
    reset() {
        this.linkHeld = false;
        this.runSource.reset(getKeyboardSettings("book").visual); this.model.reset(); this.qwerty.clear(); this.selection();
        this.syncInputMode(true); this.render();
    }
    prepareInput(event, before, after) {
        if (event.bookSteno) return;
        if (this.simpleSteno()) event.bookStenoText = true;
        else event.bookQwerty = this.qwerty.take(event, before, after);
    }
    stenoEvent(event) { return !!(event.bookSteno || event.bookStenoText); }
    sourceFor(event) {
        return bookEventSource({ bookSteno: event.bookSteno, bookComposition: event.bookComposition,
            inputType: event.inputType, source: this.stenoEvent(event) ? "steno" : event.bookQwerty ? "qwerty" : "unknown" });
    }
    acceptsInput(event) { return this.runSource.accepts(this.sourceFor(event)); }
    accept(before, after, event) {
        this.previewKeys = null;
        const source = this.sourceFor(event);
        if (before !== after) {
            this.runSource.accept(source);
            this.runSource.lock(this.stenoEvent(event) ? "steno" : "qwerty");
            this.stenoLink(); this.linkHeld = true;
        }
        this.model.accept(before, after, { steno: event.bookSteno, inputType: event.inputType, data: event.data, composition: event.bookComposition });
        this.observe({ kind: "input", before, after, detail: event.bookSteno, data: event.data,
            inputType: event.inputType, composition: event.bookComposition, key_receipt: event.bookQwerty,
            input_kind: this.inputKindFor(event),
            inputSource: source, source });
        this.render();
    }
    annotate(view, strokeId = null, options = {}) {
        if (view && this.model.annotate(view, strokeId, options)) this.render();
    }
    /** The caret word the tape stamped for a stroke ("through|out"), or "". */
    strokeCaret(strokeId) { return this.model.rows.find(row => row.id === `stroke:${strokeId}`)?.caret || ""; }
    // The word the strokes were for is done: the diagram stops showing its last
    // stroke, which would read as that word's hint while the next one waits (Delay).
    // Keys still held keep drawing; the tape keeps every row.
    wordDone() {
        if (!this.model.outline) return;
        this.model.outline = ""; this.render();
    }
    neutralizeTranslation(detail) {
        const ids = new Set([`stroke:${detail.strokeId}`]), seqs = new Set([detail.seq, ...(detail.absorbed || [])]);
        for (const row of this.model.rows) if (ids.has(row.id) || row.seq && seqs.has(row.seq)) {
            delete row.expected; delete row.isMiss; delete row.isPartial;
        }
        this.render();
    }
    async save(patch) {
        if (this.disposed) return;
        const current = getZone("book.tape");
        patch = Object.fromEntries(Object.entries(patch).filter(([key, value]) => current[key] !== value));
        const entries = Object.entries(patch);
        if (!entries.length) return;
        // Only a newer attempt for the same field supersedes its failure/Retry.
        for (const [key] of entries) { this.saveAttempts.set(key, patch); delete this.failedPatch[key]; }
        this.el("bookTapeError").hidden = !Object.keys(this.failedPatch).length;
        let failed = false;
        try { await saveZone("book.tape", patch); } catch { failed = true; }
        if (this.disposed) return;
        for (const [key, value] of entries) if (this.saveAttempts.get(key) === patch) {
            this.saveAttempts.delete(key);
            if (failed) this.failedPatch[key] = value;
        }
        this.el("bookTapeError").hidden = !Object.keys(this.failedPatch).length;
        this.render();
    }
    position(x, y) {
        if (this.panel.hidden) return;
        const s = getZone("book.tape"), box = this.panel.getBoundingClientRect();
        const left = x ?? s.x ?? window.innerWidth - box.width - 12, top = y ?? s.y ?? 96;
        this.panel.style.left = `${Math.max(8, Math.min(left, maxTapeLeft(this.panel, this.el("bookTapeHandle"))))}px`;
        this.panel.style.top = `${Math.max(8, Math.min(top, window.innerHeight - box.height - 8))}px`;
        this.panel.style.right = "auto";
    }
    render() {
        if (this.disposed) return;
        const s = getBookDisplaySettings();
        const source = this.runSource.value !== "unknown" ? this.runSource.value : this.mode();
        reportKeyboardSource("book", source, this.active && this.runSource.locked);
        const visual = keyboardVisual("book");
        const keyboard = getKeyboardSettings("book");
        if (this.diagram?.parentElement && this.diagram.parentElement.dataset.keyboardVisual !== visual) {
            this.diagram.parentElement.dataset.keyboardVisual = visual;
            document.dispatchEvent(new CustomEvent("keyboard-visual-change", { detail: { profile: "book", visual } }));
        }
        if (this.diagram) {
            this.diagram.dataset.inputSource = source;
            const customLayout = getCustomLayoutConfig();
            const hideIdle = s.diagram === "diagram" && !this.previewKeys && !this.model.outline && !shouldShowIdleBoard(s.diagram, customLayout);
            // Simple steno has no keys to show: Plover's text carries none.
            this.diagram.hidden = !this.active || (visual === "qwerty" ? keyboard.mode === "off" : s.diagram === "off" || this.simpleSteno() || hideIdle);
            if (!this.diagram.hidden) {
                if (visual === "qwerty") {
                    this.diagram.innerHTML = renderNormalKeyboard(keyboard, this.keys, s.board_size);
                } else if (s.diagram === "text") {
                    const text = document.createElement("div"); text.className = "book-emulator-text";
                    text.textContent = this.model.text || this.model.outline;
                    this.diagram.replaceChildren(text);
                } else {
                    const options = { split: s.split, distance: s.split_distance * 280 / 100, tone: "theme", customLayout };
                    const outline = this.previewKeys ? formatOutline(this.previewKeys) : (this.model.outline || "-");
                    syncDiagramSvg(this.diagram, outline, s.board_size / 50, options);
                }
                positionBookDiagram(this.diagram, s.board_y);
            }
        }
        const tape = getZone("app.tape");
        this.panel.hidden = !this.active || !getZone("book.tape").shown || source !== "steno" || this.simpleSteno();
        this.panel.classList.toggle("has-words", tape.show_word);
        this.panel.style.setProperty("--tape-scale", String(tape.size_percent / 100));
        const list = this.el("bookTapeLines"); list.replaceChildren();
        for (const row of this.model.rows.slice(-tape.visible_lines)) {
            const line = createTapeRow(row, { document, showWord: tape.show_word }); line.dataset.strokeId = row.id;
            list.append(line);
        }
        list.scrollTop = list.scrollHeight;
        if (!this.drag) this.position();
        positionQuickSettings();
    }
    dispose() {
        if (this.disposed) return;
        closeTapeQuickSettings();
        this.disposed = true; for (const remove of this.listeners) remove(); this.listeners = [];
        this.releaseRouting(); this.qwerty.dispose(); reportKeyboardSource("book", "unknown");
        this.model.reset(); this.keys.clear(); this.previewKeys = null; this.drag = null; this.saveAttempts.clear();
        this.panel.replaceChildren(); this.panel.remove();
        if (this.diagram) { this.diagram.replaceChildren(); this.diagram.hidden = true; delete this.diagram.dataset.bookOverlayOwned; }
        if (this.diagram?.parentElement) delete this.diagram.parentElement.dataset.keyboardVisual;
    }
}
