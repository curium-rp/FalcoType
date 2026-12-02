import { state } from "../core/state.js";
import { showToast, toggleSettingsDrawer } from "../core/ui.js";

// Presentation only: the existing Book controller accepts/rejects mode requests.
export function initPracticeModeSwitch() {
    const root = document.getElementById("practiceModeSwitch");
    const toggle = document.getElementById("bookPracticeMode");
    const choices = document.getElementById("practiceModeChoices");
    const status = document.getElementById("practiceModeStatus");
    if (!root || !toggle || !choices || root.dataset.wired) return;
    root.dataset.wired = "1";
    const buttons = [...choices.querySelectorAll("[data-practice-mode]")];
    // The drawer headers reuse these controls without the topbar's collapse.
    const headers = [...document.querySelectorAll("[data-drawer-mode-switch]")];
    for (const header of headers) {
        const copy = choices.cloneNode(true);
        copy.removeAttribute("id");
        header.replaceChildren(copy);
    }
    const allButtons = [...buttons, ...headers.flatMap(header => [...header.querySelectorAll("[data-practice-mode]")])];
    const settingsButton = document.getElementById("practiceSettingsBtn");
    const drawers = ["practiceSettingsDrawer", "bookServerDrawer"].map(id => document.getElementById(id)).filter(Boolean);
    // A Book start counts as Book before its controller has mounted.
    const bookMode = () => !!state.bookPractice || document.body.classList.contains("boot-book");
    const activeDrawer = () => document.getElementById(bookMode() ? "bookServerDrawer" : "practiceSettingsDrawer");
    const events = new AbortController();
    const listen = (el, type, fn) => el.addEventListener(type, fn, { signal: events.signal });
    let intro = true, hovered = false, dismissed = false;
    let leaveTimer, focusAfterSwitch = null, entryPoint = null, focusDrawerAfterSwitch = false;
    const focusDrawerMode = () => {
        drawers.find(drawer => drawer.classList.contains("open"))?.querySelector(
            `[data-drawer-mode-switch] [data-practice-mode="${state.bookPractice ? "book" : "practice"}"]`,
        )?.focus({ preventScroll: true });
    };
    const showModeDrawer = () => {
        const previous = drawers.find(drawer => drawer.classList.contains("open"));
        const next = activeDrawer();
        if (!next) return;
        if (previous !== next) next.settingsOpener = previous?.settingsOpener || settingsButton;
        toggleSettingsDrawer(next, true);
    };
    const syncSettingsButton = () => {
        if (!settingsButton) return;
        const mode = bookMode() ? "book" : "practice";
        const title = bookMode() ? "Book settings" : "Practice settings";
        if (settingsButton.dataset.mode !== mode) {
            const icon = buttons.find(button => button.dataset.practiceMode === mode)?.querySelector("svg")?.cloneNode(true);
            if (icon) {
                icon.setAttribute("class", "w-4 h-4");
                for (const [key, value] of Object.entries({ fill: "none", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round", "stroke-linejoin": "round" })) icon.setAttribute(key, value);
                settingsButton.replaceChildren(icon);
            }
            settingsButton.dataset.mode = mode;
        }
        settingsButton.title = title;
        settingsButton.setAttribute("aria-label", title);
        settingsButton.setAttribute("aria-controls", activeDrawer()?.id || "");
        settingsButton.setAttribute("aria-expanded", String(!!activeDrawer()?.classList.contains("open")));
    };
    const paint = () => {
        const expanded = !dismissed && (intro || hovered || root.contains(document.activeElement));
        const wasExpanded = root.dataset.expanded === "true";
        root.dataset.expanded = String(expanded);
        for (const button of buttons) button.hidden = !expanded && button.getAttribute("aria-pressed") !== "true";
        if (expanded && !wasExpanded) document.dispatchEvent(new CustomEvent("practice-mode-switch-open"));
    };
    const dismiss = () => {
        intro = false; dismissed = true;
        paint();
    };
    const sync = () => {
        const book = bookMode();
        const pending = toggle.dataset.modePending === "1";
        root.dataset.mode = book ? "book" : "practice";
        root.setAttribute("aria-busy", String(pending));
        for (const header of headers) { header.dataset.mode = root.dataset.mode; header.setAttribute("aria-busy", String(pending)); }
        for (const button of allButtons) {
            button.setAttribute("aria-pressed", String((button.dataset.practiceMode === "book") === book));
            button.disabled = !toggle.dataset.bookWired || pending;
        }
        // Preserve editor-specific .hidden classes and each mode's saved values.
        for (const [id, hidden] of [["practiceBars", book], ["bookPracticeBars", !book]]) {
            const bars = document.getElementById(id);
            if (bars) { bars.hidden = hidden; bars.inert = hidden; }
        }
        syncSettingsButton();
        paint();
    };
    listen(root, "pointerenter", event => {
        // Expansion grows left. A click at the old icon position must not select
        // a newly revealed, different mode without the pointer moving to it.
        if (root.dataset.expanded === "false") entryPoint = { x: event.clientX, y: event.clientY };
        clearTimeout(leaveTimer); hovered = true; dismissed = false; paint();
    });
    listen(root, "pointermove", event => {
        if (entryPoint && Math.hypot(event.clientX - entryPoint.x, event.clientY - entryPoint.y) > 4) entryPoint = null;
    });
    listen(root, "pointerleave", () => {
        entryPoint = null;
        leaveTimer = setTimeout(() => { hovered = false; paint(); }, 150);
    });
    listen(root, "focusin", event => {
        if (!root.contains(event.relatedTarget)) dismissed = false;
        paint();
    });
    listen(root, "focusout", () => queueMicrotask(paint));
    listen(root, "keydown", event => {
        if (event.key !== "Escape" || root.dataset.expanded !== "true") return;
        event.preventDefault(); event.stopPropagation();
        buttons.find(button => button.getAttribute("aria-pressed") === "true")?.focus({ preventScroll: true });
        dismiss();
    });
    for (const button of allButtons) listen(button, "click", event => {
        if (button.disabled) return;
        const book = button.dataset.practiceMode === "book";
        const header = !!button.closest("[data-drawer-mode-switch]");
        if (book === !!state.bookPractice) {
            if (header) { showModeDrawer(); focusDrawerMode(); }
            return;
        }
        if (!header && event.detail && entryPoint) return;
        intro = false;
        focusAfterSwitch = header ? null : book;
        focusDrawerAfterSwitch = header;
        toggle.checked = book;
        toggle.dispatchEvent(new Event("change", { bubbles: true }));
    });
    listen(document, "pointerdown", event => {
        if (!root.contains(event.target)) dismiss();
    });
    listen(document, "settings-drawer-change", syncSettingsButton);
    listen(document, "book-practice-change", () => {
        if (drawers.some(drawer => drawer.classList.contains("open"))) showModeDrawer();
        sync();
    });
    listen(document, "book-practice-mode-request", event => {
        sync();
        const { pending, error = "" } = event.detail;
        if (status) status.textContent = error;
        if (pending) return;
        if (error) showToast(error, "error");
        if (focusDrawerAfterSwitch) focusDrawerMode();
        else if (!document.querySelector(".voice-settings-drawer.open") && focusAfterSwitch === !!state.bookPractice && root.contains(document.activeElement)) {
            const input = document.getElementById(state.bookPractice ? "bookPracticeInput" : "practiceInput");
            if (input && !input.disabled && !input.readOnly) input.focus({ preventScroll: true });
        }
        focusAfterSwitch = null;
        focusDrawerAfterSwitch = false;
    });
    const introTimer = setTimeout(() => { intro = false; paint(); }, 10000);
    window.addEventListener("pagehide", () => {
        clearTimeout(introTimer); clearTimeout(leaveTimer); events.abort();
    }, { once: true });
    sync();
}
