import { RubyFeedback, renderRubyAnnotation, RUBY_CSS } from "../../steno/ruby.js";
import { punctuationTokenSize } from "../../steno/punctuation.js";
import { emptyOverText, emptyUnderText, fitRuby } from "../../core/ruby-fit.js";
import { compareBookText, projectBookInput, wordAligned } from "./book-word-match.js";
import { BookScroller } from "../book-scroll.js";

// Book owns Reader positioning and Helper packets; Ruby state is standalone.
export class BookFeedback extends RubyFeedback {
    select(...args) {
        super.select(...args); this.literal = "";
        this.projections = new Map();
        this.allowSkipWords = false; this.neutralStrokes = new Set();
        this.sourceWords = this.words;
        this.inputKind = "steno";
        this.punctuationMode = "strict";
    }
    get punctuationMode() { return this.punctuationPolicy || "strict"; }
    set punctuationMode(value) {
        this.punctuationPolicy = value === "auto" ? "auto" : "strict";
        const words = this.sourceWords || this.words || [];
        this.words = [];
        for (let i = 0; i < words.length; i++) {
            const word = words[i], size = this.punctuationPolicy === "auto" && word.kind === "symbol" ? punctuationTokenSize(this.target, word.start) : 1;
            if (size > 1) {
                const end = word.start + size;
                this.words.push({ ...word, end });
                while (i + 1 < words.length && words[i + 1].start < end) i++;
            } else this.words.push(word);
        }
    }
    project(text) {
        const input = Array.isArray(text) ? text.join("") : text || "";
        const key = `${this.inputKind}:${this.punctuationMode}:${!!this.allowSkipWords}:${input}`;
        if (this.projections.has(key)) return this.projections.get(key);
        const value = compareBookText(this.target.slice(this.offset), input, this.punctuationMode, this.allowSkipWords, this.inputKind);
        if (this.projections.size >= 2) this.projections.delete(this.projections.keys().next().value);
        this.projections.set(key, value); return value;
    }
    projectEvent(event) {
        if (event.kind === "stroke") return event;
        const after = this.project(event.after), previous = this.project(event.before);
        const before = this.inputKind === "steno" && this.allowSkipWords && JSON.stringify(previous.skipped) !== JSON.stringify(after.skipped)
            ? projectBookInput(after.target, previous.input, this.punctuationMode, after.skipped) : previous;
        let prefix = 0, suffix = 0;
        while (prefix < before.input.length && prefix < after.input.length && before.input[prefix] === after.input[prefix]) prefix++;
        while (suffix < before.input.length - prefix && suffix < after.input.length - prefix && before.input.at(-1 - suffix) === after.input.at(-1 - suffix)) suffix++;
        return { ...event, before: before.projected.join(""), after: after.projected.join(""),
            // Paste/IME stay unobserved, but their neutral Ruby still belongs
            // to literal insertion, never to the source comparison projection.
            ...(event.source !== "steno" ? { data: event.data || after.input.slice(prefix, after.input.length - suffix).join("") } : {}) };
    }
    literalBefore(start) {
        const local = Math.max(0, start - this.offset), match = this.project(this.literal);
        const end = match.sourceToInput[local];
        return this.target.slice(0, this.offset).join("") + (end === undefined ?
            this.literal + this.target.slice(this.offset + match.prefix, start).join("") : match.input.slice(0, end).join(""));
    }
    observe(event) {
        if (event.kind === "stroke") this.inputKind = "steno";
        else if (["qwerty", "steno_text"].includes(event.input_kind)) this.inputKind = event.input_kind;
        else if (event.source === "steno") this.inputKind = "steno";
        const changed = event.kind !== "stroke" && (JSON.stringify(this.project(event.before).skipped) !== JSON.stringify(this.project(event.after).skipped) || this.project(event.after).skip_pending.length > 0);
        if (event.kind !== "stroke") this.literal = event.after || "";
        super.observe(this.projectEvent(event));
        // Neutral marks share their row's lifetime. Earlier replay versions
        // already retain the clear; repeating evicted IDs only grows snapshots.
        for (const id of this.neutralStrokes) if (!this.rows.has(id)) this.neutralStrokes.delete(id);
        if (changed && event.source === "steno") {
            const detail = event.detail || {}, sequences = new Set([detail.seq, ...(detail.absorbed || [])]);
            for (const row of this.rows.values()) if (row.id === detail.strokeId || sequences.has(row.seq)) {
                this.neutralizeStroke(row.id);
            }
            this.feedback = null; this.gradeScope = null;
        }
        return this.context();
    }
    neutralizeStroke(id) {
        const row = this.rows.get(id);
        if (row) { row.grade = null; this.neutralStrokes.add(id); }
    }
    applyFeedback(detail) {
        const row = this.rows.get(detail?.tape?.stroke_id), previous = row?.grade;
        const accepted = super.applyFeedback(detail);
        // A newly accepted physical grade supersedes its old neutral mark.
        // Later snapshots must not erase it merely because it was once cleared.
        if (accepted && row?.grade && row.grade !== previous) this.neutralStrokes.delete(row.id);
        return accepted;
    }
    applyHelper(detail) { return this.applyFeedback(detail); }
}

export const BOOK_FEEDBACK_CSS = `
    ${RUBY_CSS}
    /* A skipped word's untyped letters: the same missed shade as Practice and the live view. */
    .book-typing-char.is-skipped{color:color-mix(in srgb,var(--mt-error,#f87171) 55%,transparent)}
    .book-typing-char.is-skip-wrong{color:var(--mt-error,#f87171)}
    /* Like Monkeytype: a wrong key keeps the book's letter and turns it red. */
    .book-typing-char[data-book-input]{color:var(--mt-error,#f87171)}
    .book-input-ruby{position:absolute;pointer-events:none;white-space:pre;line-height:1.2}
    .book-input-ruby{transform:translateX(-50%);font-size:.85em;color:var(--mt-word-current,var(--text-content))}
    .book-input-ruby[hidden]{display:none}
    /* A command rises above the word's strokes while it waits, and drops out when the next stroke replaces it.
       It rises only into the room left under the line above (--command-room). */
    .book-input-ruby{--command-lift:min(.55em,var(--command-room,.55em))}
    .book-input-ruby.is-command{transform:translate(-50%,calc(-1 * var(--command-lift)));transition:transform 160ms ease-out}
    .book-input-ruby.is-dropping{animation:book-ruby-drop 220ms ease-in forwards}
    @keyframes book-ruby-drop{from{transform:translate(-50%,calc(-1 * var(--command-lift)));opacity:1}to{transform:translate(-50%,.35em);opacity:0}}
    @media (prefers-reduced-motion:reduce){.book-input-ruby.is-command{transition:none}.book-input-ruby.is-dropping{display:none}}
    .book-qwerty-extra{color:var(--mt-error,#f87171);overflow-wrap:anywhere;white-space:normal}
    .book-ruby-space{display:inline;font-size:0;line-height:0;vertical-align:baseline;pointer-events:none}
    .book-ruby-space::after{content:"\\2060"}
`;

// One empty CSS spacer follows the typing line and stays in place between
// annotations, without expanding a sentence. Ruby always sits on its word; the
// spacer is the room above it: what clears the line above, plus Ruby space.
// Below zero, Ruby space takes that room back and settles Ruby onto the letters,
// as far as their ink allows (core/ruby-fit.js). rubyLift is how far Ruby's
// reserved place reaches above its line, shown or not, for caret following.
// Moving the spacer shifts the text; the scroller takes that shift up.
export class BookFeedbackView {
    constructor(frame, content, viewport, model, scroller = new BookScroller(viewport)) {
        Object.assign(this, { frame, content, viewport, model, scroller });
        this.ruby = document.createElement("span"); this.ruby.className = "book-input-ruby ruby-feedback";
        // Steno output past the text never goes on the page: it is not QWERTY, and
        // the tape and Ruby already show the stroke. The text keeps its own lines.
        this.ruby.dataset.bookFeedback = ""; this.ruby.dataset.bookAnnotation = "";
        this.ruby.setAttribute("aria-hidden", "true"); this.ruby.hidden = true;
        // A separate, vertically clipped layer lets ruby cross the text margins
        // while the chapter keeps its managed (non-user-scrollable) viewport.
        this.layer = document.createElement("div"); this.layer.className = "book-feedback-layer";
        this.layer.style.cssText = "position:absolute;pointer-events:none;clip-path:inset(0 -100vw);z-index:2";
        const shadow = this.layer.attachShadow({ mode: "open" }), style = document.createElement("style");
        style.textContent = BOOK_FEEDBACK_CSS; shadow.append(style, this.ruby);
        viewport.parentElement.append(this.layer);
    }
    clearSpace() {
        this.space?.remove();
        this.space = null; this.spaceAnchor = null; this.spaceSpans = null; this.spaceStamp = null; this.rubyLift = 0;
    }
    clear({ keepSpace = false } = {}) {
        if (!keepSpace) this.clearSpace();
        this.ruby.hidden = true; this.key = null;
    }
    reserveLine(spans, enabled) {
        const annotation = this.model.annotation, word = annotation?.word;
        const point = word ? Math.max(word.start, Math.min(annotation.anchor, word.end - 1)) : this.model.offset + this.model.typed.length;
        const node = spans[Math.max(0, Math.min(point, spans.length - 1))];
        // QWERTY never reserves: with no spacer left there is nothing to keep in place.
        if (!node?.isConnected || !enabled && !this.space) { this.clearSpace(); return; }
        // Ruby can briefly belong to the preceding word during a raw/edit
        // handoff. Preserve the typing cursor's screen position through that.
        const tracked = spans[Math.min(this.model.offset + this.model.typed.length, spans.length - 1)];
        const before = tracked.getBoundingClientRect().top;
        if (!enabled) {
            this.clearSpace(); this.scroller.shift(tracked.getBoundingClientRect().top - before);
            return;
        }
        const typography = getComputedStyle(node), article = getComputedStyle(this.content);
        const rubyStyle = getComputedStyle(this.ruby);
        const stamp = () => {
            const rect = (this.spaceAnchor || node).getBoundingClientRect(), frame = this.frame.getBoundingClientRect();
            return [this.viewport.clientWidth, this.frame.style.paddingTop, typography.font, typography.lineHeight,
                article.font, article.lineHeight, article.textAlign, article.letterSpacing, article.wordSpacing,
                article.getPropertyValue("--reader-text-indent"), article.getPropertyValue("--reader-paragraph-spacing"),
                this.content.className, rubyStyle.font, rubyStyle.lineHeight, this.rubyGap,
                rect.width, rect.height, rect.top - frame.top, rect.left - frame.left].join(":");
        };
        const sameLine = this.spaceAnchor?.isConnected && Math.abs(this.spaceAnchor.getBoundingClientRect().top - node.getBoundingClientRect().top) < 2;
        if (this.spaceSpans === spans && sameLine && this.spaceStamp === stamp()) return;
        this.clearSpace();
        const rect = node.getBoundingClientRect();
        let index = spans.indexOf(node);
        while (index > 0 && Math.abs(spans[index - 1].getBoundingClientRect().top - rect.top) < 2) index--;
        const first = spans[index], originalRuby = first.closest("ruby");
        let top = rect.top, previousBottom = -Infinity, previousInk = -Infinity, overWord = Infinity;
        // Source EPUB Ruby may occur later on this line. Reserve for it before
        // the cursor reaches that word, so entering it cannot reopen the gap.
        const nativeRubies = new Set(), tight = this.rubyGap < 0;
        for (let i = index; i < spans.length; i++) {
            const box = spans[i].getBoundingClientRect();
            if (Math.abs(box.top - rect.top) >= 2) break;
            const ruby = spans[i].closest("ruby"); if (ruby) nativeRubies.add(ruby);
            if (tight && spans[i].textContent.trim())
                overWord = Math.min(overWord, box.top - rect.top + emptyOverText(getComputedStyle(spans[i]), spans[i].textContent));
        }
        for (const ruby of nativeRubies) for (const rt of ruby.querySelectorAll("rt")) top = Math.min(top, rt.getBoundingClientRect().top);
        // Predict the fixed Ruby height while hidden, so first input does not
        // open/close the gap. Normal line spacing already supplies part of it.
        const rubyHeight = parseFloat(rubyStyle.lineHeight) || parseFloat(rubyStyle.fontSize) * 1.2;
        const neededTop = top - rubyHeight;
        const lineHeight = parseFloat(typography.lineHeight) || rect.height;
        const lookback = neededTop - 2 * Math.max(rect.height, lineHeight);
        const range = document.createRange();
        const walker = document.createTreeWalker(this.content, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
            acceptNode: item => item.nodeType === Node.ELEMENT_NODE ?
                item.matches("img") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP :
                item.parentElement.closest("rp,[data-book-feedback]") || !item.textContent.trim() ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
        });
        walker.currentNode = first.firstChild;
        while (walker.previousNode()) {
            const item = walker.currentNode;
            range.selectNodeContents(item);
            const boxes = item.nodeType === Node.ELEMENT_NODE ? [item.getBoundingClientRect()] : range.getClientRects();
            const bookRuby = item.parentElement?.closest("rt")?.closest("ruby");
            const sameRubyLine = bookRuby && Math.abs(bookRuby.getBoundingClientRect().top - rect.top) < 2;
            let underText = null;
            for (const box of boxes) if (!sameRubyLine && box.height && box.top < rect.top - 2 && box.bottom < rect.bottom - 2) {
                previousBottom = Math.max(previousBottom, box.bottom);
                if (!tight) continue;
                // A picture is ink to its edge.
                underText ??= item.nodeType === Node.ELEMENT_NODE ? 0 : emptyUnderText(getComputedStyle(item.parentElement), item.textContent);
                previousInk = Math.max(previousInk, box.bottom - underText);
            }
            if (boxes.length && [...boxes].every(box => box.height && box.bottom < lookback)) break;
        }
        const below = Number.isFinite(previousBottom);
        const ceiling = below ? previousBottom : this.frame.getBoundingClientRect().top;
        const clear = below ? 3 : 0;
        // The book's own Ruby already fills the band over the letters.
        const fit = fitRuby({ space: nativeRubies.size ? 0 : Math.min(0, this.rubyGap),
            size: parseFloat(rubyStyle.fontSize), family: rubyStyle.fontFamily, clear,
            above: below ? previousBottom - previousInk : 0, word: Number.isFinite(overWord) ? overWord : 0 });
        this.rubyDrop = fit.drop; this.rubyInset = fit.inset;
        // Measured on this line before the spacer moves it; the reach stays the same after.
        const lift = Math.max(0, rect.top - top + rubyHeight - fit.drop);
        const room = Math.max(0, ceiling + clear - neededTop - fit.tighten) + Math.max(0, this.rubyGap);
        this.ruby.style.setProperty("--command-room", `${Math.max(0, neededTop + fit.drop + room - ceiling)}px`);
        if (room > .5) {
            const strut = document.createElement("span"); strut.className = "book-ruby-space";
            strut.dataset.bookFeedback = ""; strut.dataset.bookAnnotation = ""; strut.setAttribute("aria-hidden", "true");
            let reserve = Math.max(rect.height, lineHeight) + room;
            strut.style.verticalAlign = `${reserve}px`;
            (originalRuby || first).before(strut); this.space = strut;
            for (let pass = 0; pass < 3; pass++) {
                const delta = room - (node.getBoundingClientRect().top - rect.top);
                if (Math.abs(delta) < .25) break;
                reserve = Math.max(0, reserve + delta); strut.style.verticalAlign = `${reserve}px`;
            }
        }
        this.spaceAnchor = first; this.spaceSpans = spans; this.rubyLift = lift;
        this.scroller.shift(tracked.getBoundingClientRect().top - before);
        this.spaceStamp = stamp();
    }
    layout(spans, visible, reserve = true, gap = 0) {
        if (wordAligned(this.model.inputKind)) { visible = false; reserve = false; }
        this.rubyGap = gap;
        if (!reserve) this.rubyDrop = this.rubyInset = this.rubyLift = 0;
        this.reserveLine(spans, reserve);
        const annotation = visible && this.model.annotation;
        const word = annotation?.word;
        const node = word && spans[Math.max(word.start, Math.min(annotation.anchor, word.end - 1))];
        Object.assign(this.layer.style, { left: `${this.viewport.offsetLeft}px`, top: `${this.viewport.offsetTop}px`,
            width: `${this.viewport.clientWidth}px`, height: `${this.viewport.clientHeight}px` });
        if (!annotation?.command) this.dropCommand();
        this.ruby.hidden = !node;
        if (node) {
            const key = JSON.stringify([annotation.strokes, annotation.continuing, annotation.command, this.model.mode]);
            if (key !== this.key) {
                this.key = key;
                renderRubyAnnotation(this.ruby, annotation, { mode: this.model.mode, document });
            }
            const rubyHeight = this.ruby.getBoundingClientRect().height;
            const originalRuby = node.closest("ruby");
            const rect = node.getBoundingClientRect();
            // Find the whole visual word fragment, including split inline styles.
            const fragment = spans.slice(word.start, word.end).filter(span => Math.abs(span.getBoundingClientRect().top - rect.top) < 2);
            const first = fragment[0] || node, last = fragment.at(-1) || node;
            const bounds = this.layer.getBoundingClientRect(), a = first.getBoundingClientRect(), b = last.getBoundingClientRect();
            let rubyTop = a.top;
            for (const rt of originalRuby?.querySelectorAll("rt") || []) rubyTop = Math.min(rubyTop, rt.getBoundingClientRect().top);
            this.ruby.style.left = `${(a.left + b.right) / 2 - bounds.left}px`;
            this.ruby.style.top = `${rubyTop - bounds.top - rubyHeight + (this.rubyDrop || 0)}px`;
        }
    }
    // The raised command leaves where it stood while the next stroke takes its place.
    dropCommand() {
        if (this.ruby.hidden || !this.ruby.classList.contains("is-command")) return;
        const ghost = this.ruby.cloneNode(true);
        ghost.classList.remove("is-command"); ghost.classList.add("is-dropping");
        const remove = () => ghost.remove();
        ghost.addEventListener("animationend", remove, { once: true });
        setTimeout(remove, 400);
        this.ruby.after(ghost);
        this.ruby.classList.remove("is-command"); this.key = null;
    }
}
