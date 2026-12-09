// Out-of-focus notice for Practice and Book, as Monkeytype: when typing cannot
// reach the lesson, its text blurs and one line says how to come back.
// While shown, the first wake-up key or steno stroke restores focus and is
// swallowed so it does not type into the lesson.
import { getEngineMode, hasRawStenoStream, isWindowActive, registerFocusNoticeGate } from "../steno-app/steno-engine.js";
import { getDictionaryAvailability } from "../steno-app/steno-dict.js";
import { openLayoutModal } from "../settings/layout-settings.js";

// A short visit to a bar or menu and straight back should not flash the text.
const AWAY_MS = 1000;
// Leaving the window is unambiguous, so it shows almost at once.
const WINDOW_MS = 150;

const visible = node => !!node && !node.hidden && node.getClientRects().length > 0;

// Topbar menus, the Settings float menu, the Settings Search palette and the settings
// drawers are used while watching the text, so it stays sharp while one is open.
const PANELS = ".menubar-item.open, #settingsMenuTrigger.open, #typoFloatMenu.open, .voice-settings-drawer.open, #studyModeDrawer, #paperTapeQuickSettings, #settingsPalette:not([hidden])";
const panelOpen = () => [...document.querySelectorAll(PANELS)].some(visible);

// The notice is about typing, so it only shows while a run can take text: a
// finished run (Practice disables its input; English and Book results, loading,
// countdown and pause make it read-only) or a modal on top (a result, History)
// has nothing to come back to.
const typable = input => !input.disabled && !input.readOnly &&
    ![...document.querySelectorAll('[aria-modal="true"]')].some(visible);
const MODES = [
    { input: "practiceInput", surface: "practiceWords", bar: "stenoSettingsBar",
        live: surface => document.body.classList.contains("practice-mode") && !document.body.classList.contains("book-practice-mode") &&
            !document.body.classList.contains("practice-result-open") && surface.childElementCount > 0 },
    { input: "bookPracticeInput", surface: "bookPracticeBookViewport", bar: "bookStenoSettingsBar",
        live: () => document.body.classList.contains("book-practice-mode") },
];

function dictNoticeText(dict) {
    const label = dict.theory === "plover" ? "Plover" : "Lapwing";
    if (dict.reason === "not_downloaded") return `Please select & download ${label} theory first`;
    if (dict.modify) return `${label} Modify has no dictionaries — click to open Settings`;
    if (dict.reason === "empty") return `${label} has no dictionary entries — click to open Settings`;
    return `Could not load ${label} dictionaries — click to open Settings`;
}

export function initFocusNotice() {
    const notice = document.createElement("div");
    notice.className = "focus-notice";
    notice.setAttribute("role", "status");
    notice.hidden = true;
    document.body.append(notice);
    let timer = 0, shown = null, shownDict = false, held = false, moving = false;

    const current = () => {
        for (const mode of MODES) {
            const input = document.getElementById(mode.input), surface = document.getElementById(mode.surface);
            if (input && visible(surface) && mode.live(surface) && typable(input)) return { input, surface, bar: mode.bar };
        }
        return null;
    };
    const isQwertyTarget = target => document.getElementById(target.bar)?.dataset.keyboardVisual === "qwerty";
    const missingDict = target => {
        if (isQwertyTarget(target)) return null;
        const dict = getDictionaryAvailability();
        return dict.missing ? dict : null;
    };
    const place = () => {
        if (!shown) return;
        const rect = shown.surface.getBoundingClientRect();
        // Stay inside the window when the text area is taller than it.
        const top = Math.max(rect.top, 0), bottom = Math.min(rect.bottom, window.innerHeight);
        notice.style.left = `${rect.left + rect.width / 2}px`;
        notice.style.top = `${(top + bottom) / 2}px`;
    };
    const hide = () => {
        clearTimeout(timer); timer = 0;
        if (!shown) return;
        shown.surface.classList.remove("is-unfocused");
        shown = null;
        shownDict = false;
        notice.classList.remove("is-dict-missing");
        notice.setAttribute("role", "status");
        notice.removeAttribute("tabindex");
        notice.hidden = true;
    };
    const WAKE_CHORD_MS = 300;
    const PLOVER_PAIR_MS = 100;
    const PLOVER_BURST_MS = 35;
    // Keys held from a wake-up press/chord so repeats and chorded siblings stay swallowed until release.
    const wakeKeys = new Set();
    let wakeChord = false, wakeChordAt = 0, wakeTarget = null;
    // Plover sends both OS keystrokes and (when linked) a WebSocket stroke for one chord.
    // Whichever reaches the page first wakes focus; the companion half is dropped inside this window.
    let ploverPendingStrokeUntil = 0, ploverKeyEchoUntil = 0, ploverBurstUntil = 0;
    const clearWake = () => {
        wakeKeys.clear();
        wakeChord = false;
        wakeChordAt = 0;
        wakeTarget = null;
        ploverPendingStrokeUntil = 0;
        ploverKeyEchoUntil = 0;
        ploverBurstUntil = 0;
    };
    const show = (target, dict = null) => {
        clearWake();
        if (shown && shown.surface !== target.surface) hide();
        shown = target;
        target.surface.classList.add("is-unfocused");
        if (dict) {
            shownDict = true;
            notice.classList.add("is-dict-missing");
            notice.setAttribute("role", "button");
            notice.tabIndex = 0;
            notice.textContent = dictNoticeText(dict);
        } else {
            shownDict = false;
            notice.classList.remove("is-dict-missing");
            notice.setAttribute("role", "status");
            notice.removeAttribute("tabindex");
            // A key cannot reach an inactive window; only a click brings it back.
            notice.textContent = isWindowActive() ? "Click here or press any key to focus" : "Click here to focus";
        }
        notice.hidden = false;
        place();
    };
    // After a panel closes, focus on the page, inside the closed panel (drawers only
    // slide off-screen) or on a button (its trigger, a close button) has nothing to
    // type into, so the lesson takes it back.
    // A modal opened from the panel keeps it (History, keyboard layout).
    const stranded = () => {
        if ([...document.querySelectorAll('[aria-modal="true"]')].some(visible)) return false;
        const focused = document.activeElement;
        return !focused || focused === document.body || !visible(focused) ||
            !!focused.closest('button, [role="button"], .voice-settings-drawer:not(.open)');
    };
    const update = () => {
        const target = current();
        const wasHeld = held;
        held = panelOpen();
        // Closing a panel hands typing back to the lesson unless focus went to another control.
        if (target && wasHeld && !held && isWindowActive() && stranded()) target.input.focus({ preventScroll: true });
        const dict = target ? missingDict(target) : null;
        if (dict) {
            clearTimeout(timer); timer = 0;
            if (moving || held) hide();
            else show(target, dict);
            return;
        }
        // A window drag takes focus from the page until it ends; a panel only holds focus inside the window.
        const lost = !!target && !moving && (!isWindowActive() || (!held && document.activeElement !== target.input));
        if (!lost) { hide(); return; }
        if (shown?.surface === target.surface) { show(target, null); return; }
        if (timer) return;
        timer = setTimeout(() => {
            timer = 0;
            const again = current();
            const againDict = again ? missingDict(again) : null;
            if (againDict && !moving && !panelOpen()) { show(again, againDict); return; }
            if (again && !moving && (!isWindowActive() || (!panelOpen() && document.activeElement !== again.input))) show(again, null); else hide();
        }, isWindowActive() ? AWAY_MS : WINDOW_MS);
    };

    const openDictSettings = event => {
        if (!shownDict) return;
        event.preventDefault();
        event.stopPropagation();
        void openLayoutModal({ tab: "protocol" });
    };
    notice.addEventListener("click", openDictSettings);
    notice.addEventListener("keydown", event => {
        if (!shownDict || (event.key !== "Enter" && event.key !== " ")) return;
        openDictSettings(event);
    });

    // focusout reports the old element; the new one is known a moment later.
    const later = () => queueMicrotask(update);
    window.addEventListener("focus", later);
    // Leaving the window replaces a pending in-window wait with the short one.
    window.addEventListener("blur", () => { clearWake(); clearTimeout(timer); timer = 0; later(); });
    document.addEventListener("focusin", later);
    document.addEventListener("focusout", later);
    document.addEventListener("visibilitychange", later);
    window.addEventListener("resize", place);
    for (const name of ["book-practice-change", "settings-drawer-change", "steno-dict-ready", "steno-theory-changed", "normal-keyboard-change"]) document.addEventListener(name, later);
    // Menus open and close on clicks and Escape, with no focus event.
    // Capture, and after every handler has run: some triggers stop the click.
    const settled = () => setTimeout(update);
    document.addEventListener("click", settled, true);
    document.addEventListener("keyup", settled, true);
    // The titlebar drag (ui/js/shell/topbar.js) runs in Windows' move loop; the first
    // pointer, key or focus event after it means the window has been let go.
    document.addEventListener("window-move-start", () => { moving = true; update(); });
    const moved = () => { if (moving) { moving = false; later(); } };
    window.addEventListener("focus", moved);
    for (const name of ["pointermove", "pointerdown", "keydown"]) document.addEventListener(name, event => {
        if (event.type !== "pointermove" || !event.buttons) moved();
    }, true);
    // A run can start, pause or finish with no focus event at all.
    setInterval(() => { if (!document.hidden) update(); }, 500);

    const inOtherControl = (allowed = null) => {
        const focused = document.activeElement;
        if (!focused || focused === document.body || focused === allowed) return false;
        return !!focused.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="menu"]');
    };
    const canReclaim = () => {
        if (!shown || shownDict || !isWindowActive() || panelOpen()) return false;
        const target = current();
        if (!target || target.input !== shown.input) return false;
        if (document.activeElement === shown.input) { hide(); return false; }
        // Leave keys alone while another control or dialog is in use.
        if (inOtherControl()) return false;
        return true;
    };
    const reclaimFocus = (target = shown) => {
        if (!target) return;
        wakeTarget = target.input;
        const focused = document.activeElement;
        if (focused && focused !== target.input && focused.tagName === "BUTTON") focused.blur();
        target.input.focus({ preventScroll: true });
        hide();
    };
    const isWakeKey = event => {
        if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || typeof event.key !== "string") return false;
        if (event.key === "Backspace" || event.key === "Enter") return true;
        return [...event.key].length === 1;
    };
    const consumeKey = event => {
        if (event.defaultPrevented) return false;
        const keyId = event.code || event.key;
        const now = performance.now();
        if (wakeKeys.has(keyId)) {
            if (event.repeat) {
                event.preventDefault();
                event.stopImmediatePropagation();
                return true;
            }
            // A non-repeat keydown for a key still in wakeKeys means its keyup was missed.
            wakeKeys.delete(keyId);
            if (!wakeKeys.size) wakeChord = false;
        } else if (wakeChord && wakeKeys.size > 0 && now - wakeChordAt < WAKE_CHORD_MS && !inOtherControl(wakeTarget) && isWakeKey(event)) {
            wakeKeys.add(keyId);
            event.preventDefault();
            event.stopImmediatePropagation();
            return true;
        }
        if (now <= ploverKeyEchoUntil && !inOtherControl(wakeTarget) && isWakeKey(event)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            return true;
        }
        if (now <= ploverBurstUntil && !inOtherControl(wakeTarget) && isWakeKey(event)) {
            ploverBurstUntil = now + PLOVER_BURST_MS;
            event.preventDefault();
            event.stopImmediatePropagation();
            return true;
        }
        if (!isWakeKey(event) || !canReclaim()) return false;
        if ((event.key === " " || event.key === "Enter") && document.activeElement?.closest?.("button, a[href]")) return false;
        const target = shown;
        const qwerty = isQwertyTarget(target);
        wakeKeys.add(keyId);
        wakeChord = !qwerty && getEngineMode() === "keyboard";
        wakeChordAt = now;
        if (!qwerty && getEngineMode() === "plover") {
            ploverBurstUntil = now + PLOVER_BURST_MS;
            if (hasRawStenoStream()) ploverPendingStrokeUntil = now + PLOVER_PAIR_MS;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        reclaimFocus(target);
        return true;
    };
    const consumeStroke = source => {
        const now = performance.now();
        if (source === "plover" && now <= ploverPendingStrokeUntil) {
            ploverPendingStrokeUntil = 0;
            return true;
        }
        if (!canReclaim()) return false;
        const target = shown;
        if (source === "plover") ploverKeyEchoUntil = now + PLOVER_PAIR_MS;
        reclaimFocus(target);
        return true;
    };
    registerFocusNoticeGate({ isBlocking: canReclaim, consumeKey, consumeStroke });

    // Any plain key brings focus back while the notice is up, and is swallowed
    // so it does not type into Practice or Book.
    window.addEventListener("keydown", consumeKey, true);
    window.addEventListener("keyup", event => {
        const keyId = event.code || event.key;
        if (!keyId || !wakeKeys.delete(keyId)) return;
        if (!wakeKeys.size) wakeChord = false;
        event.preventDefault();
    }, true);
    // The notice lets clicks through, so a click on the blurred text focuses as usual.
    update();
}
