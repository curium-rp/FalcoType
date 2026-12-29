import { STENO_HEADER, renderTapeOutline, createTapeWord } from "../steno/render.js";

const ROW_HEIGHT = 32;
const OVERSCAN = 5;

export const tapeSeconds = ms => `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(2)}s`;
/** The # column fits the largest row number. */
export const tapeNumberWidth = count => `${Math.max(2, String(count).length) + 1}ch`;
export const resultTapeColumns = () => ["#", STENO_HEADER, "Output", "Caret"];

// One row for both result tapes, the columns of the Book debug log: # | raw | output | caret.
// Raw keeps the miss colours; output is the live tape's word cell (the stroke's own
// text, italic when it joins, short tags); caret is the word with "|" where it landed.
export function createResultTapeRow({ className, number, stroke, expected = "", isMiss = false, caret = "", ...row }) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    const index = document.createElement("span");
    index.className = "result-tape-number";
    index.textContent = String(number ?? "");
    const outline = stroke ? renderTapeOutline(stroke, expected, isMiss) : document.createElement("span");
    const text = createTapeWord(row) || Object.assign(document.createElement("span"), { className: "paper-tape-word" });
    const at = document.createElement("span");
    at.className = "result-tape-caret";
    at.textContent = caret;
    at.title = caret;
    button.append(index, outline, text, at);
    return button;
}

export const TAPE_IDLE_MS = 5000;
/** The result tapes' two states, Book and Practice alike. Idle: the whole run at full
 * brightness, nothing selected, no auto-follow. Timestamp: the tape follows a time and
 * rows after it dim. `wake()` on graph use, a row or word click, a seek or playback;
 * the tape settles back to idle after TAPE_IDLE_MS without one, unless `busy()`
 * (playback, a graph drag) still holds it. */
export class TapeIdle {
    constructor(onIdle, busy = () => false, delay = TAPE_IDLE_MS) {
        Object.assign(this, { onIdle, busy, delay, idle: true, timer: 0 });
    }
    wake() {
        clearTimeout(this.timer); this.idle = false;
        this.timer = setTimeout(() => this.settle(), this.delay);
    }
    settle() {
        this.timer = 0;
        if (this.busy()) { this.wake(); return; }
        this.idle = true; this.onIdle();
    }
    /** Back to idle now, without the callback (a result opening or closing). */
    rest() { this.dispose(); this.idle = true; }
    dispose() { clearTimeout(this.timer); this.timer = 0; }
}

// A disposable projection of the journal, not a second recording buffer.
export function replayTapeRows(recording, frames) {
    const rows = [];
    const byId = new Map();
    frames.forEach((frame, index) => {
        if (!["stroke", "input", "undo", "skip"].includes(frame.type)) return;
        const stroke = frame.type === "undo" ? "*" : frame.type === "stroke"
            ? frame.tapeStroke || String(frame.stroke || frame.actual || "").split("/").at(-1) || "" : "";
        const parts = String(frame.expected || "").split("/");
        const row = { frame, index, stroke, expected: frame.tapeExpected ?? parts[frame.step || 0] ?? "", undoneAt: null, joins: [] };
        // Like the live tape: strokes this one absorbed keep their own text and note the word.
        const into = String(frame.translation || "").trim();
        if (frame.type === "stroke" && into) for (const earlier of rows) {
            if (earlier.frame.seq && earlier.frame.seq !== frame.seq && frame.absorbed?.includes(earlier.frame.seq))
                earlier.joins.push({ at: frame.id, by: row, word: into });
        }
        rows.push(row);
        byId.set(frame.id, row);
    });
    let rewound = false;
    const pending = [];
    for (const event of recording?.events || frames) {
        if (event.type === "rewind") {
            while (pending.length && pending.at(-1).frame.id > event.head) pending.pop().undoneAt = event.id;
            rewound = true;
        } else if (event.type === "undo") {
            if (!rewound && !event.noop) {
                const index = event.seq ? pending.findLastIndex(row => row.frame.seq === event.seq) : pending.length - 1;
                if (index >= 0) {
                    // Translator undo can rewind multiple strokes to a known sequence.
                    while (pending.length > index) pending.pop().undoneAt = event.id;
                }
            }
            rewound = false;
        } else if (["stroke", "input"].includes(event.type)) {
            const row = byId.get(event.id);
            if (row) pending.push(row);
            rewound = false;
        }
    }
    return rows;
}

// A stroke's own entry from the run, as the live tape showed it; text input and
// skips keep their typed text. Partial and silent strokes wrote nothing yet.
function replayWord(frame) {
    if (frame.type === "input") return { word: frame.actual || "" };
    if (frame.type === "skip") return { word: frame.phrase || "" };
    if (frame.type !== "stroke") return { word: "" };
    if (frame.tape) return { word: frame.tape.text, tags: frame.tape.tags, title: frame.tape.title, attach: frame.tape.attach };
    if (["partial", "silent"].includes(frame.status)) return { word: "" };
    return { word: frame.translation && frame.translation !== frame.stroke ? frame.translation : frame.accurate !== false ? frame.phrase || "" : "" };
}

// The latest word that had absorbed this stroke by `id` and was not yet undone.
const joinedWord = (row, id) => row.joins.findLast(join => id >= join.at && !(join.by.undoneAt != null && id >= join.by.undoneAt))?.word || "";

function rowStatus(row, id) {
    if (row.undoneAt != null && id >= row.undoneAt) return "Undone";
    const frame = row.frame;
    if (frame.type === "undo") return "Undo";
    if (frame.type === "skip") return "Skipped";
    if (frame.accurate === false) return "Miss";
    if (frame.status === "partial") return "Prefix";
    if (frame.status === "silent") return "Silent";
    return frame.type === "input" ? "Typed" : "Correct";
}

export function mountReplayTape(host, rows, onSelect, { busy = () => false } = {}) {
    if (!host) return null;
    host.replaceChildren();
    host.style.setProperty("--result-tape-number", tapeNumberWidth(rows.length));
    const header = document.createElement("div");
    header.className = "result-tape-header";
    for (const label of resultTapeColumns()) {
        const cell = document.createElement("span");
        cell.textContent = label;
        header.append(cell);
    }
    const list = document.createElement("div");
    list.className = "result-tape-list";
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", "Recorded strokes");
    const top = document.createElement("div");
    const body = document.createElement("div");
    const bottom = document.createElement("div");
    top.setAttribute("aria-hidden", "true");
    bottom.setAttribute("aria-hidden", "true");
    list.append(top, body, bottom);
    host.append(header, list);
    if (!rows.length) {
        const empty = document.createElement("p");
        empty.className = "result-tape-empty";
        empty.textContent = "No recorded strokes or text input.";
        body.append(empty);
        return { select() {}, wake() {}, get idle() { return true; }, destroy() {} };
    }
    let selectedId = -1;
    let highlighted = -1;
    let selectedRow = -1;
    let start = -1;
    let end = -1;
    let paintedId = null;
    const focus = new TapeIdle(() => paint(), busy);
    let paintedHighlight = null;
    let padding = null;
    const paint = () => {
        const nextPadding = `${10 + list.offsetWidth - list.clientWidth}px`;
        if (padding !== nextPadding) header.style.paddingRight = padding = nextPadding;
        const first = Math.max(0, Math.floor(list.scrollTop / ROW_HEIGHT) - OVERSCAN);
        const last = Math.min(rows.length, first + Math.ceil((list.clientHeight || 200) / ROW_HEIGHT) + OVERSCAN * 2);
        // Idle reads the run as it ended: nothing selected, nothing dimmed.
        const at = focus.idle ? Infinity : selectedId, on = focus.idle ? -1 : highlighted;
        if (first === start && last === end && paintedId === at && paintedHighlight === on) return;
        if (first !== start || last !== end) {
            const focusedId = body.contains(document.activeElement) ? document.activeElement.dataset.tapeEvent : null;
            start = first;
            end = last;
            top.style.height = `${first * ROW_HEIGHT}px`;
            bottom.style.height = `${(rows.length - last) * ROW_HEIGHT}px`;
            body.replaceChildren();
            rows.slice(first, last).forEach((row, offset) => {
                const frame = row.frame;
                const button = createResultTapeRow({ className: "paper-tape-line result-tape-row", number: first + offset + 1, stroke: row.stroke,
                    expected: row.expected, isMiss: frame.accurate === false, caret: frame.caret || "", ...replayWord(frame) });
                button.dataset.tapeEvent = String(row.frame.id);
                button.dataset.tapeRow = String(first + offset);
                button.dataset.tapeTitle = `${tapeSeconds(frame.t)}${frame.phrase ? ` · ${frame.phrase}` : ""}${row.expected ? ` / Expected ${row.expected}` : ""}`;
                button.addEventListener("click", () => onSelect(row.index));
                body.append(button);
            });
            if (focusedId) body.querySelector(`[data-tape-event="${focusedId}"]`)?.focus({ preventScroll: true });
        }
        Array.from(body.children).forEach((button, offset) => {
            const row = rows[start + offset];
            const status = rowStatus(row, at);
            button.classList.toggle("is-on", row.frame.id === on);
            button.classList.toggle("is-future", row.frame.id > at);
            button.classList.toggle("is-miss", row.frame.accurate === false);
            button.classList.toggle("is-undo", row.frame.type === "undo");
            button.classList.toggle("is-undone", status === "Undone");
            // The word it joined, as of the selected moment: "→ word" on hover, dimmed.
            const joined = joinedWord(row, at), word = button.querySelector(".paper-tape-word");
            button.classList.toggle("is-joined", !!joined);
            word.dataset.ownTitle ??= word.title;
            word.title = [word.dataset.ownTitle, joined && `→ ${joined}`].filter(Boolean).join("\n");
            const current = String(row.frame.id === on);
            const label = `${(row.frame.t / 1000).toFixed(2)} seconds, ${row.stroke || row.frame.actual || row.frame.phrase || ""}, ${status}`;
            if (button.getAttribute("aria-current") !== current) button.setAttribute("aria-current", current);
            if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
            // No status column: the colours tell it; the hover and the label name it.
            const title = `${button.dataset.tapeTitle} · ${status}`;
            if (button.title !== title) button.title = title;
        });
        paintedId = at;
        paintedHighlight = on;
    };
    const onKey = event => {
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const current = Number(event.target.closest(".result-tape-row")?.dataset.tapeRow ?? selectedRow);
        const index = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
            : Math.max(0, Math.min(rows.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)));
        onSelect(rows[index].index);
        body.querySelector(`[data-tape-event="${rows[index].frame.id}"]`)?.focus({ preventScroll: true });
    };
    list.addEventListener("scroll", paint);
    list.addEventListener("keydown", onKey);
    paint();
    return {
        select(frame, follow = true) {
            selectedId = frame?.id ?? -1;
            let lo = 0, hi = rows.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (rows[mid].frame.id <= selectedId) lo = mid + 1;
                else hi = mid;
            }
            const index = lo - 1;
            selectedRow = index;
            highlighted = rows[index]?.frame.id ?? -1;
            if (focus.idle) follow = false;
            if (follow && index >= 0) {
                const y = index * ROW_HEIGHT;
                if (y < list.scrollTop || y + ROW_HEIGHT > list.scrollTop + list.clientHeight) {
                    list.scrollTop = Math.max(0, y - (list.clientHeight - ROW_HEIGHT) / 2);
                }
            } else if (follow && !frame) list.scrollTop = 0;
            paint();
        },
        /** Leave idle: follow the selected time until TAPE_IDLE_MS of no use. */
        wake() { focus.wake(); paint(); },
        get idle() { return focus.idle; },
        destroy() {
            focus.dispose();
            list.removeEventListener("scroll", paint);
            list.removeEventListener("keydown", onKey);
            host.replaceChildren();
        },
    };
}
