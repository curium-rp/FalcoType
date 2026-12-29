// Central startup control. The saved mode and Practice activity (app.startup)
// are read once, before any mode mounts, so the app opens straight into Book or
// Practice. Every later mode switch is saved here, which makes it the mode of
// the next launch.
import { getZone, saveZone } from "./settings-zones.js";
import { startSidebarDocked } from "../shell/sidebar.js";
import { warmTextCursor } from "./text-cursor.js";

// Dynamic typing/caret/Ruby/tape classes first added when the user starts
// typing. Showing them briefly on a hidden node at startup lets the runtime
// stylesheet observer cache them before the first caret glide runs.
const TYPING_WARMUP_CLASSES = [
    "is-typing", "is-done", "is-current", "is-bad", "is-masked", "is-blurred", "is-unblurring",
    "is-correct", "is-expected", "is-wrong", "is-latest", "is-dim", "is-miss", "is-missed", "is-extra",
    "is-prior", "is-plain", "is-incomplete", "is-atomic-miss", "is-command", "progress", "mistake", "neutral",
    "practice-caret", "mt-line", "mt-word", "mt-letter",
    "ruby-feedback", "ruby-stroke", "ruby-stroke-sep", "ruby-key", "ruby-command-note",
    "paper-tape-line", "paper-tape-outline", "paper-tape-word", "paper-tape-expected", "paper-tape-caret", "tape-key",
    "book-input-tape-row", "is-pending", "is-skip", "is-skipped", "is-undo", "is-silent", "is-partial", "is-next",
].join(" ");

let startupWarmed = false;

/** Warms the caret animation loop, display refresh timing, and dynamic typing
 * classes as soon as the UI is ready, then runs `onDictReady` once the steno
 * dictionary is ready (and whenever the theory changes). */
export function warmTypingStartup({ isDictReady = () => false, onDictReady = null } = {}) {
    if (startupWarmed) return;
    startupWarmed = true;
    const warmNode = document.body ? document.createElement("div") : null;
    if (warmNode) {
        warmNode.hidden = true;
        warmNode.setAttribute("aria-hidden", "true");
        warmNode.className = TYPING_WARMUP_CLASSES;
        document.body.append(warmNode);
    }
    void warmTextCursor(window).finally(() => warmNode?.remove());
    if (typeof onDictReady === "function") {
        let warmed = false;
        const run = () => { warmed = true; onDictReady(); };
        if (isDictReady()) run();
        document.addEventListener("steno-dict-ready", () => { if (!warmed) run(); });
        document.addEventListener("steno-theory-changed", run);
    }
}

export const startupSettings = () => getZone("app.startup");

export function saveStartup(patch) {
    return saveZone("app.startup", patch);
}

// Runs after loadAllZones, so the saved values are already in the store.
// Whether the sidebar starts collapsed (the markup's state; startup docks it
// otherwise). Book has no use for it. Practice unpinned (auto) collapses it as
// a run opens, so it starts that way when one will: English always loads
// words, Drill reopens its saved pick. With no pick (a first launch) it
// starts open, to show what to pick.
function startsCollapsed(settings) {
    if (settings.mode === "book") return true;
    if (getZone("practice.display").sidebar === "show") return false;
    if (settings.activity === "english") return true;
    const pick = getZone("activity.drill");
    return !!(pick.document || (pick.group && pick.lesson));
}

export function loadStartup() {
    const book = startupSettings().mode === "book";
    const toggle = document.getElementById("bookPracticeMode");
    // Book's controller mounts the checked mode through its normal request path.
    if (toggle) toggle.checked = book;
    // Until Book mounts, Practice stays out of sight instead of flashing first.
    document.body.classList.toggle("boot-book", book);
    if (!startsCollapsed(startupSettings())) startSidebarDocked();
    document.body.classList.remove("app-booting");
    const settle = () => document.body.classList.remove("boot-book");
    document.addEventListener("book-practice-change", event => {
        settle();
        const mode = event.detail.active ? "book" : "practice";
        if (mode !== startupSettings().mode) saveStartup({ mode }).catch(error => console.warn("[Startup] Mode not saved.", error));
    });
    // Book could not open: fall back to showing Practice.
    document.addEventListener("book-practice-mode-request", event => {
        if (!event.detail.pending && event.detail.error) settle();
    });
    return startupSettings();
}
