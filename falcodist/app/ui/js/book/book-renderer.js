import { decorateBookText, isBookSameParagraph } from "./book-text.js";
import { getBookDisplaySettings } from "../settings/book-profile.js";
import { BookFeedback, BookFeedbackView, BOOK_FEEDBACK_CSS } from "./feedback/book-feedback.js";
import { paintQwertyExtras, qwertyExtraCaret } from "../keyboard/qwerty/match.js";
import { TextCursor, textCursorCss, textCursorBox } from "../core/text-cursor.js";
import { BookCursorProgress } from "./book-cursor-progress.js";
import { BOOK_LETTER_CSS, paintBookLetters } from "./feedback/book-letter-highlight.js";
import { wordAligned } from "./feedback/book-word-match.js";
import { missRange } from "../caret/stroke-caret.js";
import { BLUR_CSS, BlurFade } from "../shared/blur-window.js";
import { BookScroller } from "./book-scroll.js";

// Small pictures inside running text (drop caps, symbols, icons) are drawn inline;
// typing already leaves them out. Same rule as the Reader's figure check (falcotype-sync.js).
export function isInlinePicture(picture, unit) {
    if (!unit || unit.dataset.bookKind !== "text") return false;
    const alt = (picture.getAttribute("alt") || "").trim();
    const size = Math.max(Number(picture.getAttribute("width")) || 0, Number(picture.getAttribute("height")) || 0);
    if (alt.length === 1 || (size > 0 && size < 100) || /drop|inline|initial|glyph|icon/i.test(picture.getAttribute("class") || "")) return true;
    const before = document.createRange();
    before.setStart(unit, 0); before.setEndBefore(picture);
    return !!before.toString().trim();
}

// Each word's letter range, split at spaces.
function wordRanges(chars) {
    const words = [];
    for (let start = 0; start < chars.length;) {
        if (/^\s+$/u.test(chars[start])) { start++; continue; }
        let end = start + 1;
        while (end < chars.length && !/^\s+$/u.test(chars[end])) end++;
        words.push({ start, end }); start = end;
    }
    return words;
}

export class BookRenderer {
    constructor(viewport) {
        this.viewport = viewport;
        this.listeners = []; this.disposed = false; this.positions = 0;
        this.listen = (target, type, handler, options) => {
            target?.addEventListener(type, handler, options);
            this.listeners.push(() => target?.removeEventListener(type, handler, options));
        };
        this.units = new Map(); this.spans = []; this.cursor = 0; this.visible = false;
        this.originalText = new WeakMap();
        this.blurFade = new BlurFade(); this.blurKey = null;
        const shadow = viewport.shadowRoot || viewport.attachShadow({ mode: "open" });
        const sheet = document.createElement("link");
        sheet.rel = "stylesheet"; sheet.href = "/css/localreader/reader-typography.css";
        const style = document.createElement("style");
        style.textContent = `:host{display:block} .frame{position:relative;isolation:isolate}
            .chapter-text{width:100%;max-width:none;padding:0!important;margin:0!important;
                line-height:calc(var(--reader-line-height) + var(--line-gap))}
            .chapter-text .sentence{cursor:text} .chapter-text [hidden]{display:none}
            .book-typing-char{display:inline}
            .book-active-unit{outline:none} a{pointer-events:none}`;
        // A scene break waiting its turn is marked in place; images use the stage view.
        // LocalReader animates `s` with `transition: all 0.4s`, which would keep shifting
        // later text after font-size reflow has already placed the caret.
        style.textContent += ` .chapter-text s{transition:none} [data-book-kind="scene"].book-active-unit{color:#60a5fa;font-weight:600;letter-spacing:.2em}`;
        // Inline images stay small beside the text; the next one grows as a preview
        // before the stage view takes over on its turn.
        style.textContent += ` .chapter-text img{display:block;width:auto;max-width:40%;max-height:6em;margin:.4em auto;opacity:.55;object-fit:contain}
            .chapter-text .book-next-media img,.chapter-text img.book-next-media{max-width:80%;max-height:40vh;opacity:.95}
            .chapter-text img.book-inline-image{display:inline;max-width:none;max-height:1.2em;margin:0 .1em;vertical-align:-.2em;opacity:.8}`;
        // Hiding media leaves small pictures inside running text (drop caps, glyphs) in place.
        style.textContent += ` .hide-media img:not(.book-inline-image),.hide-media svg:not(.book-inline-image),
            .hide-media [data-book-kind="image"],.hide-media [data-book-kind="scene"]{display:none!important}`;
        style.textContent += BOOK_LETTER_CSS;
        style.textContent += BOOK_FEEDBACK_CSS;
        style.textContent += BLUR_CSS;
        style.textContent += textCursorCss("caret");
        this.frame = document.createElement("div"); this.frame.className = "frame";
        this.content = document.createElement("article"); this.content.className = "chapter-text";
        this.caret = document.createElement("span"); this.caret.className = "caret"; this.caret.hidden = true;
        this.frame.append(this.content, this.caret); shadow.append(sheet, style, this.frame);
        this.textCursor = new TextCursor(this.caret);
        this.cursorProgress = new BookCursorProgress();
        this.feedback = new BookFeedback();
        this.scroller = new BookScroller(viewport);
        this.feedbackView = new BookFeedbackView(this.frame, this.content, viewport, this.feedback, this.scroller);
        const helper = event => {
            // Exact-revision actual-output decoration can change while paused.
            // applyHelper rejects new text, future hints and retired evidence.
            // A new grade can start or end a miss, so the letters are painted again.
            if (this.feedbackActive && this.feedback.applyHelper(event.detail)) {
                if (this.lastTyped) this.paint(this.lastTyped); else this.position(this.visible);
            }
        };
        this.listen(document, "book-helper-feedback", helper);
        // Scroll guide lines sit outside the shadow text, shown only while Crop is open.
        this.guides = document.createElement("div"); this.guides.className = "book-crop-guides";
        this.guides.hidden = !document.querySelector('.menubar-item[data-menu="crop"].open');
        this.guideTop = document.createElement("div"); this.guideBottom = document.createElement("div");
        this.guideTop.className = this.guideBottom.className = "book-crop-guide";
        this.guides.append(this.guideTop, this.guideBottom);
        viewport.parentElement.append(this.guides);
        this.listen(document, "book-crop-menu", event => { this.guides.hidden = !event.detail.open; });
        this.resize = new ResizeObserver(() => this.position(this.visible));
        this.resize.observe(viewport.parentElement);
        this.resize.observe(viewport);
        const reflow = event => {
            if (event.detail?.profile && event.detail.profile !== "book") return;
            if (!this.cursor) this.lockStart = true;
            // The text moved under a glide in flight; its target no longer means anything.
            this.scroller.stop();
            this.syncBlur();
            this.position(this.visible);
        };
        for (const name of ["reader-typography", "reader-geometry", "book-display-change"]) this.listen(document, name, reflow);
        // The caret scrolls with the text and keeps gliding. Only Ruby sits outside the scroller.
        this.listen(viewport, "scroll", () => { if (!this.feedbackView.ruby.hidden) this.position(false); }, { passive: true });
        for (const name of ["wheel", "touchmove"]) this.listen(viewport, name, event => {
            if (viewport.getClientRects().length) event.preventDefault();
        }, { passive: false });
        this.listen(sheet, "load", () => this.position(this.visible));
        this.listen(sheet, "error", () => {
            this.styleError = new Error("Reader chapter styles could not load. Restart FalcoType after updating Book mode.");
            document.dispatchEvent(new CustomEvent("book-render-error", { detail: { renderer: this, error: this.styleError } }));
        });
        this.listen(this.content, "load", () => this.position(this.visible), true);
        this.listen(document.fonts, "loadingdone", reflow);
        this.listen(window, "resize", reflow);
        this.listen(document, "fullscreenchange", reflow);
        this.windowState = new MutationObserver(() => this.position(this.visible));
        this.windowState.observe(document.documentElement, { attributes: true, attributeFilter: ["data-fullscreen", "data-maximized"] });
        this.listen(window, "pagehide", () => this.dispose(), { once: true });
    }
    load(source, index, offset = 0, location = {}) {
        if (this.disposed) throw new Error("Book renderer closed");
        if (this.styleError) throw this.styleError;
        // A new sentence or a reset repaints at once; only typing fades.
        this.content.classList.add("book-repaint");
        // The Ruby spacer stays until the new unit's line takes it, so the move is measured.
        this.feedbackView.clear({ keepSpace: true });
        const previous = this.source === source && this.pageToken === source.firstChild && this.runId === location.run_id ? this.current : null;
        for (const span of this.fullSpans || []) {
            span.textContent = this.originalText.get(span) ?? span.textContent;
            delete span.dataset.bookInput;
        }
        if (this.source !== source || this.pageToken !== source.firstChild) {
            this.clear(); this.source = source; this.pageToken = source.firstChild;
            const clone = source.cloneNode(true);
            for (const node of clone.querySelectorAll('[role="separator"]')) {
                const separator = document.createElement("s");
                for (const attribute of node.attributes) separator.setAttribute(attribute.name, attribute.value);
                separator.append(...node.childNodes); node.replaceWith(separator);
            }
            this.content.replaceChildren(...clone.childNodes);
            for (const picture of this.content.querySelectorAll("[data-falco-unit] img, [data-falco-unit] svg")) {
                if (isInlinePicture(picture, picture.closest("[data-falco-unit]"))) picture.classList.add("book-inline-image");
            }
        }
        if (this.runId !== location.run_id) {
            for (const { spans } of this.units.values()) for (const span of spans) {
                span.textContent = this.originalText.get(span) ?? span.textContent;
                delete span.dataset.bookHighlight;
                delete span.dataset.bookInput;
                delete span.dataset.bookMark;
            }
            this.runId = location.run_id;
        }
        this.current?.classList.remove("book-active-unit");
        const unit = this.content.querySelector(`[data-falco-unit="${index}"]`);
        if (!unit) throw new Error("Selected sentence is outside the loaded chapter.");
        this.current = unit; unit.classList.add("book-active-unit");
        // Text before the caret reads as finished, even if this run never decorated it.
        for (const other of this.content.querySelectorAll("[data-falco-unit]"))
            other.classList.toggle("book-passed-unit", Number(other.dataset.falcoUnit) < index);
        this.nextMedia?.classList.remove("book-next-media");
        const next = this.content.querySelector(`[data-falco-unit="${index + 1}"]`);
        this.nextMedia = next?.dataset.bookKind === "image" ? next : null;
        this.nextMedia?.classList.add("book-next-media");
        if (!this.units.has(index)) this.units.set(index, ["image", "scene"].includes(unit.dataset.bookKind)
            ? { spans: [], annotationOnly: false } : decorateBookText(unit));
        Object.assign(this, this.units.get(index));
        this.fullSpans = this.spans;
        for (const span of this.spans) if (!this.originalText.has(span)) this.originalText.set(span, span.textContent);
        this.spans = this.spans.slice(offset);
        this.cursorProgress.select(this.spans.map(span => span.textContent));
        this.unitSerial = (this.unitSerial || 0) + 1; this.letters = null;
        this.feedback.select(this.fullSpans.map(span => span.textContent).join(""), crypto.randomUUID(), offset, location);
        document.dispatchEvent(new CustomEvent("book-feedback-context", { detail: this.feedback.context() }));
        this.cursor = 0; this.pendingReveal = true; this.lockStart = !this.follows(previous, unit); this.paint([]);
        void this.content.offsetWidth;
        this.content.classList.remove("book-repaint");
        return this.spans.map(span => span.textContent).join("");
    }
    // A sentence right after the last one (or the same one again, or the one
    // before after an Undo) is followed like any caret move: the band decides.
    // A new page or run, shown media on either side, or a jump puts the new
    // unit at the band's top. Hidden media and blank units do not count as a gap.
    follows(previous, unit) {
        if (!previous?.isConnected) return false;
        const hideMedia = this.content.classList.contains("hide-media");
        const media = node => ["image", "scene"].includes(node.dataset.bookKind);
        if (!hideMedia && (media(previous) || media(unit))) return false;
        const [from, to] = [Number(previous.dataset.falcoUnit), Number(unit.dataset.falcoUnit)].sort((a, b) => a - b);
        for (let at = from + 1; at < to; at++) {
            const between = this.content.querySelector(`[data-falco-unit="${at}"]`);
            if (between && !(media(between) ? hideMedia : !between.textContent.trim())) return false;
        }
        return true;
    }
    // Runs on every key: touch only what changed, so a key costs one letter's
    // layout and color fade, not the whole sentence's.
    paint(typed) {
        this.lastTyped = typed;
        const comparison = this.feedback.project(typed);
        this.spans.forEach((span, index) => {
            const cell = comparison.cells[index], original = this.originalText?.get(span) ?? this.feedback.target[this.feedback.offset + index] ?? span.textContent;
            const text = cell && cell.state !== "wrong" ? cell.text : original;
            if (span.textContent !== text) span.textContent = text;
            // Temporary steno translations (make -> making) are not character
            // mistakes. Only correlated raw feedback may grade the actual Ruby.
            const input = cell?.state === "wrong" && this.feedback.source !== "steno" ? cell.text : undefined;
            if (span.dataset.bookInput === input) return;
            if (input === undefined) delete span.dataset.bookInput;
            else span.dataset.bookInput = input;
        });
        const extras = wordAligned(this.feedback.inputKind) ? comparison : {}, extrasKey = JSON.stringify([this.feedback.offset, extras.extras]);
        if (this.qwertyExtrasKey !== extrasKey) {
            this.qwertyExtrasKey = extrasKey;
            this.qwertyExtras = paintQwertyExtras(this.content, this.fullSpans || this.spans, extras, this.feedback.offset);
        }
        this.cursor = Math.min(comparison.projected.length, this.spans.length);
        this.cursorPosition = this.cursorProgress.locate(typed, comparison);
        const miss = this.missSpan();
        // On a miss the caret stays where the good strokes reached, at the red part's start.
        if (miss) this.cursorPosition = miss.caret;
        this.letters = paintBookLetters(this.fullSpans || this.spans, comparison, this.feedback.offset, { inputKind: this.feedback.inputKind, caret: this.cursorPosition,
            strokesOn: start => [...this.feedback.rows.values()].filter(row => row.active && row.word?.start === start).length, miss: miss?.span });
        this.comparison = comparison;
        this.syncBlur(comparison, miss);
        this.position(this.visible, { animate: !this.pendingReveal, snap: !!this.pendingReveal });
    }
    // Blur words (shared/blur-window.js). The run's part of this sentence starts
    // with one clear word; after it, a letter clears only once it is finished
    // (typed right: Book's green). A wrong stroke's output can match some
    // letters ("cat" for "car"), so while the open steno word holds wrong output
    // or a miss, it clears nothing new. The sentences after this one blur whole.
    // What was shown stays shown for the run, keyed by sentence, so going back
    // to one never blurs it again.
    syncBlur(comparison = this.comparison, miss = this.missSpan()) {
        const on = !!getBookDisplaySettings().blur_words && !!this.current;
        const index = on ? Number(this.current.dataset.falcoUnit) : NaN;
        const key = `${on}:${index}:${this.unitSerial}`, spans = this.fullSpans || [];
        if (this.blurScope?.on !== on || this.blurScope.run !== this.runId || this.blurScope.page !== this.pageToken) {
            this.blurScope = { on, run: this.runId, page: this.pageToken }; this.blurFade.reset();
        }
        if (this.blurKey !== key) {
            // Only one sentence holds letter blur: the one left behind clears.
            this.blurKey = key; this.blurFade.strip([...(this.blurSpans || []), ...spans]); this.blurSpans = spans;
            for (const unit of this.content.querySelectorAll("[data-falco-unit]"))
                unit.classList.toggle("is-blurred", on && Number(unit.dataset.falcoUnit) > index);
            this.blurWords = on ? wordRanges(spans.map(span => this.originalText.get(span) ?? span.textContent)) : [];
        }
        if (!on) return;
        const offset = this.feedback.offset, caret = offset + (this.cursorPosition?.index ?? 0);
        const first = this.blurWords.find(word => word.end > offset), open = this.blurWords.find(word => word.end > caret);
        const dirty = this.feedback.inputKind === "steno" && !!open && (!!miss ||
            comparison?.cells.slice(Math.max(0, open.start - offset), open.end - offset).some(cell => cell?.state === "wrong"));
        const finished = this.letters?.finished || [];
        const inside = (word, at) => !!word && at >= word.start && at < word.end;
        spans.forEach((span, at) => this.blurFade.paint(span, `${index}:${at}`,
            !inside(first, at) && !(finished[at] && !(dirty && inside(open, at))), true));
    }
    // The open word's part a wrong stroke left unwritten. Only raw strokes the
    // Helper graded as a wrong stroke count (the app engine, or Plover with its
    // socket); output alone never makes this red. Red starts where the caret was
    // before the first miss: TER then a miss on "terminal" leaves "minal". A
    // fingerspelled word misses one letter: only the letter the stroke was for.
    // A wrong punctuation stroke reddens the mark itself ("," for ".") and the
    // caret stays before it, never filling past the mark.
    missSpan() {
        const feedback = this.feedback, word = feedback.word;
        if (feedback.inputKind !== "steno" || feedback.source !== "steno" || !word || !["word", "symbol"].includes(word.kind)) return null;
        const row = [...feedback.rows.values()].find(item => item.active && item.word?.start === word.start &&
            item.grade?.state === "mistake" && item.grade.kind === "stroke");
        if (!row) return null;
        const offset = feedback.offset, start = word.start - offset, end = word.end - offset;
        if (end <= 0) return null;
        const before = this.cursorProgress.before(row.seq);
        const { from, to } = missRange({ start: Math.max(0, start), end, caret: before?.index ?? start,
            letter: !!row.grade.letter, symbol: word.kind === "symbol" });
        return { span: { start: offset + from, end: offset + to },
            caret: from > Math.max(0, start) ? { index: from, fill: true, start: Math.max(0, start) } : { index: Math.max(0, start) } };
    }
    feedbackState(active, canInput) {
        const changed = this.feedbackActive !== active || this.feedbackCanInput !== canInput;
        this.feedbackActive = active; this.feedbackCanInput = canInput;
        if (!active) this.feedbackView.clear({ keepSpace: true });
        if (changed) {
            document.dispatchEvent(new CustomEvent("book-feedback-state", { detail: { ...this.feedback.context(), active, can_input: canInput } }));
            this.position(this.visible);
        }
    }
    observeInput(event) {
        this.textCursor.activity();
        this.cursorProgress.observe(event);
        const context = this.feedback.observe(event);
        document.dispatchEvent(new CustomEvent("book-input-feedback", { detail: { ...context,
            kind: event.kind, before: event.before, after: event.after, input: event.detail && { ...event.detail } } }));
        // A stroke refreshes Ruby and a held miss, but its translation usually
        // follows in this same task and positions anyway: one layout pass per stroke.
        if (event.kind === "stroke") {
            const positions = this.positions;
            queueMicrotask(() => { if (this.positions === positions) this.position(this.visible); });
        }
        return context;
    }
    // What the paper tape reads: the unit's letters as last painted.
    tapeView() {
        if (!this.letters) return null;
        return { unit: this.unitSerial, target: (this.fullSpans || this.spans).map(span => this.originalText?.get(span) ?? span.textContent),
            offset: this.feedback.offset, caret: this.cursorPosition, finished: this.letters.finished, marks: this.letters.marks };
    }
    // The text units of the current unit's paragraph, as the book wrote them, for the Helper dump.
    paragraphUnits() {
        const units = [...this.content.querySelectorAll("[data-falco-unit]")], index = units.indexOf(this.current);
        if (index < 0) return [];
        let from = index, to = index + 1;
        while (from > 0 && isBookSameParagraph(this.content, from)) from--;
        while (to < units.length && isBookSameParagraph(this.content, to)) to++;
        const text = unit => {
            const spans = this.units.get(Number(unit.dataset.falcoUnit))?.spans;
            return spans?.length ? spans.map(span => this.originalText.get(span) ?? span.textContent).join("") : unit.textContent;
        };
        return units.slice(from, to).filter(unit => unit.dataset.bookKind === "text" || unit === this.current)
            .map(unit => ({ index: Number(unit.dataset.falcoUnit), text: text(unit), current: unit === this.current }));
    }
    setChunk(chunk) {
        const key = JSON.stringify(chunk);
        if (this.chunkKey === key) return;
        this.chunkKey = key;
        for (const unit of this.content.querySelectorAll("[data-falco-unit]")) {
            const index = Number(unit.dataset.falcoUnit);
            unit.classList.toggle("book-chunk-unit", !!chunk && index >= chunk.start && index < chunk.end);
        }
    }
    // A run starting mid-paragraph crosses out the paragraph's text before it,
    // so the start point is easy to find. Pass null when the start is on another page.
    setRunStart(start) {
        for (const node of this.content.querySelectorAll(".book-before-start")) node.classList.remove("book-before-start");
        if (!start) return;
        const index = start.sentence_index, units = this.content.querySelectorAll("[data-falco-unit]");
        for (let at = index; at > 0 && isBookSameParagraph(this.content, at); at--) units[at - 1].classList.add("book-before-start");
        for (const span of this.units.get(index)?.spans.slice(0, start.grapheme_offset) || []) span.classList.add("book-before-start");
    }
    setCaretVisible(visible) {
        const changed = this.visible !== visible;
        this.visible = visible;
        if (!visible || !this.spans.length) this.textCursor.hide();
        if (changed || this.pendingReveal) this.position(visible || this.pendingReveal);
    }
    setMediaVisible(visible) {
        const hidden = !visible;
        if (this.content.classList.contains("hide-media") === hidden) return;
        this.content.classList.toggle("hide-media", hidden);
        // Earlier media can move the active text without resizing the viewport.
        // Update its caret immediately; reveal only while typing is visible.
        this.position(this.visible);
    }
    position(reveal = false, { animate = false, snap = false } = {}) {
        if (this.disposed) return;
        this.positions++;
        if (!this.viewport.getClientRects().length) return;
        const s = getBookDisplaySettings();
        // All Book controls overlay the chapter; only explicit Display cuts trim it.
        const available = this.viewport.parentElement.clientHeight;
        if (!available) return;
        const topTrim = available * s.display_crop_top / 100;
        const bottomTrim = available * s.display_crop_bottom / 100;
        this.viewport.style.marginTop = `${topTrim}px`;
        this.viewport.style.height = `${Math.max(1, available - topTrim - bottomTrim)}px`;
        this.content.style.setProperty("--reader-paragraph-spacing", `${s.paragraph_spacing}em`);
        this.content.style.setProperty("--reader-text-align", s.text_align);
        this.content.style.setProperty("--reader-text-indent", `${s.text_indent_size}em`);
        for (const level of [1, 2, 3]) this.content.style.setProperty(`--reader-h${level}-align`, s[`h${level}_align`]);
        this.content.classList.toggle("indent-on", s.text_indent);
        this.content.classList.toggle("indent-all", s.indent_mode === "all");
        this.content.classList.toggle("indent-follow", s.indent_mode === "follow");
        this.content.classList.toggle("hyphens-on", s.hyphenation !== false);
        this.content.classList.toggle("book-fade-off", s.cursor_smooth === "off");
        const height = this.viewport.clientHeight;
        // Band mode scrolls when the caret leaves the band; line mode keeps it on
        // one line. Normal's text-position control does not participate in scrolling.
        const followLine = s.scroll_follow === "line";
        const bandTop = height * (followLine ? s.scroll_line_percent : s.scroll_crop_top) / 100;
        const bandBottom = followLine ? bandTop : height * (1 - s.scroll_crop_bottom / 100);
        const anchor = bandTop;
        this.guideTop.style.top = `${topTrim + bandTop}px`;
        this.guideBottom.style.top = `${topTrim + bandBottom}px`;
        this.guideBottom.hidden = followLine;
        const typography = getComputedStyle(this.content);
        // Geometry and text-flow changes move lines; dragging the band's bottom edge must not.
        const geometry = [this.viewport.clientWidth, height, topTrim, anchor,
            typography.fontFamily, typography.fontSize, typography.lineHeight,
            s.paragraph_spacing, s.text_align, s.text_indent, s.text_indent_size, s.indent_mode, s.hyphenation].join(":");
        const reflowed = this.geometry !== geometry;
        this.geometry = geometry;
        if (reflowed) this.lockStart = true;
        // Leave room for an initial sentence at the top of the Scroll band, even at
        // the start of a chapter. The viewport itself still uses its full height.
        this.frame.style.paddingTop = `${anchor}px`;
        // The last line needs scroll space too, so it can reach the same anchor.
        this.frame.style.paddingBottom = `${Math.max(0, height - anchor)}px`;
        this.feedbackView.ruby.style.fontFamily = typography.fontFamily;
        this.feedbackView.ruby.style.fontSize = `${parseFloat(typography.fontSize) * .85}px`;
        this.feedbackView.layout(this.fullSpans || [], this.feedbackActive && s.input_ruby, s.input_ruby, s.ruby_gap);
        const visual = this.cursorPosition || { index: this.cursor };
        // Only word-aligned input draws extra text; raw steno past the end keeps the caret on the text.
        const extraCaret = wordAligned(this.feedback.inputKind) ? qwertyExtraCaret(this.qwertyExtras?.get(this.feedback.offset + visual.index)) : null;
        const span = visual.index >= this.spans.length ? this.spans.findLast(item => item.textContent) || this.spans.at(-1) : this.spans[visual.index];
        if (!span && !this.current) return;
        const overflow = visual.index >= this.spans.length && extraCaret;
        const bounds = this.viewport.getBoundingClientRect();
        let rect = overflow || (span || this.current).getBoundingClientRect();
        if (visual.after && span?.firstChild?.nodeType === Node.TEXT_NODE && span.textContent) {
            const range = document.createRange(), text = span.firstChild;
            range.setStart(text, text.length - [...text.textContent].at(-1).length); range.setEnd(text, text.length);
            rect = range.getBoundingClientRect();
        }
        const left = overflow ? Math.min(bounds.right - 2, Math.max(bounds.left, rect.left)) :
            visual.index < this.spans.length && !visual.after ? rect.left : rect.right;
        const frame = this.frame.getBoundingClientRect();
        const fontSize = parseFloat(getComputedStyle(span || this.current).fontSize) || parseFloat(typography.fontSize);
        const cursorMetrics = { left: left - frame.left, top: rect.top - frame.top, inset: this.feedbackView.rubyInset,
            width: rect.width || fontSize / 3, height: rect.height, fontSize };
        this.textCursor.move(cursorMetrics, s,
            { visible: this.visible && !!this.spans.length, animate, snap: snap || reflowed });
        if (reveal || reflowed) {
            this.pendingReveal = false;
            const start = this.lockStart;
            // The 1.2em bar and underline can extend past the glyph box. Include
            // that visible shape when fitting tight lines to a crop edge.
            const box = this.visible && s.cursor_style !== "off" && textCursorBox(cursorMetrics, s.cursor_style);
            const focusTop = box ? Math.min(rect.top, frame.top + box.top) : rect.top;
            const focusBottom = box ? Math.max(rect.bottom, frame.top + box.top + box.height) : rect.bottom;
            // Ruby's room above the caret's line is reserved whether Ruby shows or
            // not, so following counts that room, never where Ruby is right now:
            // Ruby coming and going word by word, or staying on the word before
            // during a handoff, must not move the text.
            const rubyTop = Math.min(focusTop, rect.top - this.feedbackView.rubyLift);
            // Line mode, or a band too short for both, keeps the caret's own line.
            const top = focusBottom - rubyTop <= Math.max(focusBottom - focusTop, bandBottom - bandTop) ? rubyTop : focusTop;
            // Book owns its caret-following policy independently of Reader playback.
            const outsideBand = followLine || top < bounds.top + bandTop || focusBottom > bounds.top + bandBottom;
            const target = start ? Math.max(0, this.viewport.scrollTop + top - bounds.top - anchor) :
                outsideBand ? Math.max(0, this.viewport.scrollTop + top - bounds.top - bounds.height * anchor / height) : null;
            this.lockStart = false;
            // Inside the band a glide in flight still finishes: it was started to
            // put the caret at the anchor, and a spacer shift moved its target too.
            if (target !== null) this.scroller.to(target, { instant: start });
        }
    }
    clear() {
        this.qwertyExtras?.clear(); this.qwertyExtrasKey = null;
        this.feedbackView.clear(); this.feedback.select("", ""); this.fullSpans = [];
        this.feedbackView.ruby.replaceChildren();
        this.chunkKey = null;
        this.setChunk(null);
        this.content.replaceChildren(); this.units.clear(); this.spans = []; this.annotationOnly = false;
        this.cursorProgress.select([]); this.cursorPosition = { index: 0 };
        this.source = null; this.pageToken = null; this.current = null; this.textCursor.hide();
        this.runId = undefined;
        this.geometry = null;
        this.blurKey = null; this.blurSpans = null; this.blurScope = null; this.blurFade.reset();
        this.scroller.reset();
    }
    dispose() {
        if (this.disposed) return;
        this.disposed = true; this.resize.disconnect(); this.windowState.disconnect();
        this.textCursor.dispose();
        this.listeners.splice(0).forEach(remove => remove());
        this.clear(); this.feedbackView.layer.remove(); this.guides.remove(); this.viewport.shadowRoot.replaceChildren();
    }
}
