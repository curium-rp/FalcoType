// Central startup control. The saved mode and Practice activity (app.startup)
// are read once, before any mode mounts, so the app opens straight into Book or
// Practice. Every later mode switch is saved here, which makes it the mode of
// the next launch.
import { getZone, saveZone } from "./settings-zones.js";
import { startSidebarDocked } from "../shell/sidebar.js";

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
