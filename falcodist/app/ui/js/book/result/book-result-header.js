import { bookHistoryTitle, bookHistoryChapter } from "../../history/book-history-contract.js";
import { paintReached, paintResultCounts } from "../../practice/result-counts.js";
import { formatAccuracy, formatWpm } from "../../shared/run-metrics.js";

const decimal = value => String(Math.round((Number(value) || 0) * 10) / 10);
const clockText = ms => {
    const seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};
const text = value => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim() : "";

export const bookFinishLabel = reason => ({ time_limit: "Time limit", chunk_end: "Chunk complete", manual_stop: "Stopped", stopped_early: "Stopped early", book_end: "Book complete", words_end: "Words complete", abandoned: "Not saved", interrupted: "Interrupted" })[reason] || "Book practice";
export function bookModeInfo(row = {}) {
    return row.mode === "chunk" ? { name: "Chunk", detail: "", title: "Complete the selected chunk" } :
        row.mode === "words" ? { name: "Words", detail: row.target_words ? String(row.target_words) : "", title: "Configured word count" } :
        row.mode === "unlimited" ? { name: "Unlimited", detail: "", title: "No time limit" } :
        { name: "Time", detail: clockText(row.time_limit_ms ?? row.limit), title: "Configured time limit" };
}

// Display values are copied from this result's capture, never from the Reader's
// current selection. This also supplies labels while its final ACK is pending.
export function bookResultMetadata(summary = {}, context = null) {
    // A text run's detail block: Book's, or English's (QWERTY pool words in Book's engine).
    const identity = context?.identity, detail = summary.book ?? summary.english;
    const english = summary.source === "english" || !!summary.english;
    const first = identity?.chapter_start || {}, last = identity?.chapter_end || first;
    let chapter = "";
    if (identity && !english) {
        const start = bookHistoryChapter(first), end = bookHistoryChapter(last);
        const cross = identity.cross_chapter ?? (Number.isInteger(first.index) && Number.isInteger(last.index) ? first.index !== last.index : start !== end);
        chapter = cross ? `${start} → ${end}` : text(first.title) || text(last.title) || bookHistoryChapter(Number.isInteger(first.index) ? first : last);
    }
    const skippedWords = detail?.skipped_words ?? summary.skipped_words;
    return Object.freeze({
        id: text(summary.id),
        lessonTitle: text(summary.lessonTitle) || (identity ? bookHistoryTitle(identity) : text(summary.title)) || "Book practice",
        groupName: text(summary.groupName) || chapter,
        mode: ["unlimited", "chunk", "words"].includes(summary.mode) ? summary.mode : "time",
        source: english ? "english" : "book", pool: text(summary.pool),
        target_words: summary.english?.target_words ?? summary.target_words ?? null,
        time_limit_ms: summary.time_limit_ms ?? context?.time_limit_ms ?? summary.limit,
        elapsed_ms: summary.elapsed_ms,
        wpm: summary.wpm,
        accuracy: summary.accuracy,
        consistency: summary.consistency ?? context?.consistency ?? null,
        words_count: summary.words_count ?? summary.words ?? 0,
        ...(skippedWords ? { skipped_words: skippedWords } : {}),
        input_mode: text(summary.input_mode) || text(context?.input_mode),
        raw_flag: summary.raw_flag ?? context?.raw_flag ?? null, raw: summary.raw ?? null,
        correct_chars: detail?.correct_chars ?? summary.correct_chars ?? null,
        error_chars: summary.error_chars ?? null, extra_chars: summary.extra_chars ?? null, missed_chars: summary.missed_chars ?? null,
        stroke_count: summary.stroke_count ?? null, error_count: summary.error_count ?? null, undo_count: summary.undo_count ?? null,
        skip_count: summary.skip_count ?? (detail ? (skippedWords ?? ((summary.raw_flag ?? context?.raw_flag) ? null : 0)) : null),
        theory: text(summary.theory) || text(context?.theory),
        timestamp: summary.timestamp ?? context?.timestamp,
        book: Object.freeze({ finish_reason: text(detail?.finish_reason) || text(summary.reason) }),
    });
}

// Current and saved results share this exact metrics markup. Identity and mode
// belong to the topbar disclosure rather than a second heading above the book.
export function createBookSummary(root, { live = false } = {}) {
    const document = root.ownerDocument;
    const metrics = document.createElement("div");
    metrics.className = "result-metrics is-summary-only book-result-metrics";
    metrics.setAttribute("role", "group"); metrics.setAttribute("aria-label", "Book result summary");
    for (const [key, label, initial] of [["Wpm", "wpm", "0"], ["Accuracy", "accuracy", "100%"], ["Consistency", "consistency", "—"], ["Words", "words", "0"], ["Time", "time", "0:00"]]) {
        const item = document.createElement("div"), value = document.createElement("strong"), caption = document.createElement("span");
        value.dataset.bookMetric = key; value.textContent = initial;
        if (live) value.id = `bookPracticeResult${key}`;
        caption.textContent = label; item.append(value, caption); metrics.append(item);
        if (key === "Consistency") item.title = "Steadiness of chord spacing on Steno, of Raw per second on QWERTY; unavailable without enough timed input";
    }
    const counts = document.createElement("div"); counts.dataset.bookCounts = "";
    const noRaw = document.createElement("p"); noRaw.className = "result-no-raw"; noRaw.dataset.bookNoRaw = ""; noRaw.hidden = true;
    noRaw.textContent = "No raw strokes (Plover without its WebSocket): this run is text only, so stroke numbers stay empty.";
    root.append(metrics, counts, noRaw);
    return metrics;
}

export function paintBookSummary(root, summary) {
    const row = bookResultMetadata(summary), mode = bookModeInfo(row);
    const values = { Mode: `${mode.name}${mode.detail ? ` · ${mode.detail}` : ""}`, Reason: bookFinishLabel(row.book.finish_reason),
        Wpm: formatWpm(row.wpm, 1), Accuracy: formatAccuracy(row.accuracy, 1), Words: row.words_count,
        Consistency: row.consistency === null ? "—" : `${decimal(row.consistency)}%`,
        Time: clockText(row.elapsed_ms), Title: row.lessonTitle, Chapter: row.groupName };
    for (const [key, value] of Object.entries(values)) {
        const node = root.querySelector(`[data-book-metric="${key}"], #bookPracticeResult${key}`);
        if (node) node.textContent = String(value);
    }
    // Stopped before its target: the reached time or words in red, out of the target.
    if (row.book.finish_reason === "stopped_early") {
        if (row.mode === "time" && row.time_limit_ms) paintReached(root.querySelector('[data-book-metric="Time"], #bookPracticeResultTime'), clockText(row.elapsed_ms), clockText(row.time_limit_ms), true);
        if (row.mode === "words" && row.target_words) paintReached(root.querySelector('[data-book-metric="Words"], #bookPracticeResultWords'), String(row.words_count), String(row.target_words), true);
    }
    const noRaw = row.raw_flag === "NRS";
    for (const key of ["Wpm", "Accuracy"]) {
        const item = root.querySelector(`[data-book-metric="${key}"]`)?.parentElement;
        item?.classList.toggle("is-text-only", noRaw);
        if (item) item.title = noRaw ? "Text only: no raw strokes to compare" : "";
    }
    const notice = root.querySelector("[data-book-no-raw]");
    if (notice) notice.hidden = !noRaw;
    paintResultCounts(root.querySelector("[data-book-counts]"), row);
    const wordValue = root.querySelector('[data-book-metric="Words"], #bookPracticeResultWords');
    const caption = wordValue?.parentElement?.querySelector("span");
    if (caption) caption.textContent = row.skipped_words ? `words · ${row.skipped_words} skipped` : "words";
}

const titleOwners = new WeakMap();
function titleRegistry(header) {
    if (titleOwners.has(header)) return titleOwners.get(header);
    const document = header.ownerDocument, window = document.defaultView;
    const bar = header.parentElement, left = bar?.querySelector(".topbar-left"), right = bar?.querySelector(".topbar-right");
    const state = { owners: [], observer: null, listening: false };
    state.measure = () => {
        if (!state.owners.length || !bar) return;
        const bounds = bar.getBoundingClientRect();
        const start = Math.max(8, (left?.getBoundingClientRect().right ?? bounds.left) - bounds.left + 8);
        const end = Math.min(bounds.width - 8, (right?.getBoundingClientRect().left ?? bounds.right) - bounds.left - 8);
        const gap = Math.max(0, end - start), width = Math.min(560, gap);
        header.style.setProperty("--book-result-title-left", `${start + (gap - width) / 2}px`);
        header.style.setProperty("--book-result-title-width", `${width}px`);
        header.classList.toggle("is-book-result-title-crowded", gap < 120);
    };
    state.outside = event => {
        const active = state.owners.at(-1);
        if (active?.details.open && !active.details.contains(event.target)) active.details.open = false;
    };
    state.escape = event => {
        const active = state.owners.at(-1);
        if (event.key !== "Escape" || event.defaultPrevented || !active?.details.open) return;
        active.details.open = false; active.trigger.focus(); event.preventDefault(); event.stopImmediatePropagation();
    };
    state.sync = () => {
        const active = state.owners.at(-1);
        header.classList.toggle("has-book-result-title", !!active);
        for (const owner of state.owners) {
            owner.details.hidden = owner !== active;
            if (owner !== active) owner.details.open = false;
        }
        if (active && !state.listening) {
            document.addEventListener("pointerdown", state.outside);
            document.addEventListener("keydown", state.escape, true);
            window?.addEventListener("resize", state.measure);
            if (window?.ResizeObserver) {
                state.observer = new window.ResizeObserver(state.measure);
                for (const node of [bar, left, right]) if (node) state.observer.observe(node);
            }
            state.listening = true;
        } else if (!active && state.listening) {
            document.removeEventListener("pointerdown", state.outside);
            document.removeEventListener("keydown", state.escape, true);
            window?.removeEventListener("resize", state.measure);
            state.observer?.disconnect(); state.observer = null; state.listening = false;
            header.classList.remove("is-book-result-title-crowded");
            header.style.removeProperty("--book-result-title-left");
            header.style.removeProperty("--book-result-title-width");
        }
        if (active) state.measure();
    };
    titleOwners.set(header, state);
    return state;
}

// A saved-history dialog can temporarily own the same title as the current
// result. Updating or clearing the covered result cannot displace that owner.
export class BookResultTitle {
    constructor(header = globalThis.document?.querySelector(".topbar-center")) {
        this.header = header; this.disposed = false;
        if (!header) return;
        const document = header.ownerDocument;
        this.registry = titleRegistry(header);
        this.details = document.createElement("details"); this.details.className = "book-result-title pywebview-no-drag"; this.details.hidden = true;
        this.trigger = document.createElement("summary"); this.trigger.className = "book-result-title-trigger pywebview-no-drag";
        this.label = document.createElement("span"); this.label.className = "book-result-title-text";
        const chevron = document.createElement("span"); chevron.className = "book-result-title-chevron"; chevron.textContent = "▾"; chevron.setAttribute("aria-hidden", "true");
        this.trigger.append(this.label, chevron);
        this.menu = document.createElement("div"); this.menu.className = "book-result-title-menu pywebview-no-drag";
        this.details.append(this.trigger, this.menu); header.append(this.details);
    }
    show(summary) {
        if (this.disposed || !this.header) return;
        const row = bookResultMetadata(summary), mode = bookModeInfo(row);
        this.value = row;
        const name = row.groupName ? `${row.lessonTitle} · ${row.groupName}` : row.lessonTitle;
        this.label.textContent = name; this.trigger.title = name;
        this.trigger.setAttribute("aria-label", `${name}. Result details`);
        const document = this.header.ownerDocument, info = document.createElement("dl");
        const rows = [[row.source === "english" ? "Words" : "Book", row.lessonTitle], ["Chapter", row.groupName], ["Mode", `${mode.name}${mode.detail ? ` · ${mode.detail}` : ""}`],
            ["Result", bookFinishLabel(row.book.finish_reason)], ["Input", row.input_mode], ["Theory", row.theory]];
        if (Number.isFinite(row.timestamp)) rows.push(["Finished", new Date(row.timestamp).toLocaleString()]);
        for (const [label, value] of rows) {
            if (!value) continue;
            const term = document.createElement("dt"), description = document.createElement("dd");
            term.textContent = label; description.textContent = value; info.append(term, description);
            // A chunk run has no fraction to show: the chunk itself goes red.
            if (label === "Mode" && row.book.finish_reason === "stopped_early") { description.classList.add("result-short"); description.title = "Stopped early: the target was not reached"; }
        }
        this.menu.replaceChildren(info);
        if (!this.registry.owners.includes(this)) this.registry.owners.push(this);
        this.registry.sync();
    }
    hide() {
        if (!this.header) return;
        const index = this.registry.owners.indexOf(this);
        if (index !== -1) this.registry.owners.splice(index, 1);
        this.details.hidden = true; this.details.open = false;
        this.registry.sync();
    }
    destroy() {
        if (this.disposed) return;
        this.hide(); this.details?.remove(); this.value = null; this.disposed = true;
    }
}
