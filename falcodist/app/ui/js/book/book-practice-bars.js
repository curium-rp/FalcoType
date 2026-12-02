// Book's float bar (float-bar.js), two rows as in Practice: the shared display row
// (book.feedback, book.tape) on top, its trays opening upward, and below it the two
// run targets, time and chunk (book.run), with the active one's values pinned. It
// also paints the stroke diagram those settings drive.
import { getZone } from "../core/settings-zones.js";
import { syncDiagramSvg } from "../steno/board.js";
import { shouldShowIdleBoard } from "../steno/key-highlights.js";
import { getCustomLayoutConfig } from "../settings/customize.js";
import { positionBookDiagram } from "./book-diagram-position.js";
import { createFloatBar, isTyping, timeLabel } from "../float-bar/float-bar.js";
import { paintFeedbackRow } from "../float-bar/feedback-row.js";
import { keyboardVisual } from "../keyboard/profiles.js";
import { initBookCropControls } from "./book-crop-controls.js";

const BAR_ZONES = new Set(["book.feedback", "book.tape", "book.run", "book.board"]);
const TIME_CHOICES = [30, 60, 120, 300, 900, 1200, null];
const CHUNK_CHOICES = ["short", "medium", "long", "thicc"];
// Planned: type a range picked from the ToC (handoff/enhance.md). Shown, not usable yet.
const TOC_RANGE = { value: "toc", label: " Table of contents range", soon: "Coming later: pick a range from the table of contents" };
const timeText = seconds => seconds === null ? "unlimited" : timeLabel(seconds);

let bar = null, typingTimer = 0;

function paintDiagram() {
    const host = document.getElementById("bookPracticeDiagram");
    if (!host) return;
    if (host.dataset.bookOverlayOwned) {
        document.dispatchEvent(new CustomEvent("book-overlay-refresh")); return;
    }
    const customLayout = getCustomLayoutConfig();
    host.hidden = !shouldShowIdleBoard(getZone("book.feedback").diagram, customLayout);
    if (host.hidden) { host.replaceChildren(); return; }
    const board = getZone("book.board");
    syncDiagramSvg(host, "-", board.board_size / 50, {
        split: board.split, distance: board.split_distance * 280 / 100, customLayout,
    });
    positionBookDiagram(host, board.board_y);
}

function paint() {
    const display = document.getElementById("bookStenoSettingsBar");
    if (display) paintFeedbackRow(bar, display, "book", { qwerty: keyboardVisual("book") === "qwerty" });
    const row = document.getElementById("bookRunBar");
    if (row) {
        // Time and chunk are the two run targets, as time and words are in Practice:
        // the lit pill is the limit that ends the run.
        const run = getZone("book.run");
        const save = partial => bar.save("book.run", partial);
        row.replaceChildren(...bar.targets([
            { name: "time", choices: TIME_CHOICES.map(value => ({ value, label: timeText(value) })), current: run.time_seconds,
                pick: value => save({ target: "time", time_seconds: value }),
                custom: { max: 166, unit: "min", scale: 60, value: () => getZone("book.run").time_seconds ?? 60,
                    commit: value => save({ target: "time", time_seconds: value }), label: timeText } },
            { name: "chunk", choices: [...CHUNK_CHOICES.map(value => ({ value, label: value })), TOC_RANGE], current: run.chunk,
                pick: value => save({ target: "chunk", chunk: value }) },
        ], run.target, target => save({ target })));
    }
    paintDiagram();
}

export function initBookPracticeBars() {
    const host = document.getElementById("bookPracticeBars"), input = document.getElementById("bookPracticeInput");
    if (bar || !host) return;
    bar = createFloatBar({ host, input, paint });
    initBookCropControls();
    document.addEventListener("settings-change", event => { if (BAR_ZONES.has(event.detail.zone)) bar.paint(); });
    document.addEventListener("steno-engine-mode-changed", bar.paint);
    document.addEventListener("steno-dict-ready", bar.paint);
    document.addEventListener("steno-theory-changed", bar.paint);
    document.addEventListener("normal-keyboard-change", bar.paint);
    document.addEventListener("reader-typography", event => {
        if (event.detail?.profile !== "normal") paintDiagram();
    });
    document.addEventListener("custom-steno-layout-changed", paintDiagram);
    document.addEventListener("book-bars-close", () => bar.close());
    // The bar dims while text is being typed and returns after a pause or on hover.
    const typing = event => {
        if (!isTyping(event)) return;
        host.classList.add("is-typing");
        clearTimeout(typingTimer);
        typingTimer = setTimeout(() => host.classList.remove("is-typing"), 2500);
    };
    for (const type of ["keydown", "input"]) input?.addEventListener(type, typing);
    bar.paint();
}
