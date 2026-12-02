import { state } from "../core/state.js";
import { showToast } from "../core/ui.js";
import { KEYBOARD_STYLES, KEYMAPS } from "./layouts.js";
import { isEnglishActivity } from "../practice/english-run.js";
import { getKeyboardSettings, keyboardSaveState, keyboardVisual,
    saveKeyboardSettings, retryKeyboardSettings, previewKeyboardSplit, cancelKeyboardPreview, keyboardRunLocked } from "./profiles.js";

let disposeCurrent = null;

// App adapter only: existing input elements/events are observed, never replaced.
export async function initNormalKeyboard() {
    if (disposeCurrent) return disposeCurrent;
    const listeners = [], widgets = new Map(), observers = [];
    let capsLock = false, disposed = false;
    const listen = (target, name, fn, options) => {
        target?.addEventListener(name, fn, options);
        listeners.push(() => target?.removeEventListener(name, fn, options));
    };
    const practiceHost = document.getElementById("stenoBoardHost");
    const caps = document.createElement("div"); caps.id = "normalKeyboardCapsNotice";
    caps.className = "normal-keyboard-caps"; caps.textContent = "Caps Lock";
    caps.setAttribute("role", "status"); caps.hidden = true; document.body.append(caps);
    const activeProfile = () => state.bookPractice ? "book" : "normal";
    const layoutMenu = document.getElementById("keyboardLayoutMenuTrigger")?.closest(".menubar-item");
    const live = () => document.body.classList.contains("practice-mode");
    const focusInput = profile => document.getElementById(profile === "book" ? "bookPracticeInput" : "practiceInput")?.focus({ preventScroll: true });
    const notice = () => {
        const profile = activeProfile(), settings = getKeyboardSettings(profile);
        caps.hidden = !live() || !capsLock || !settings.caps_notice || settings.mode === "off" || keyboardVisual(profile) !== "qwerty";
    };
    const renderPractice = () => {
        if (disposed) return;
        if (practiceHost) practiceHost.dataset.keyboardVisual = keyboardVisual("normal");
        notice();
    };
    const closePanels = () => {
        cancelKeyboardPreview("book"); cancelKeyboardPreview("normal");
        layoutMenu?.classList.remove("open");
        document.getElementById("keyboardLayoutMenuTrigger")?.setAttribute("aria-expanded", "false");
    };
    const button = (label, action) => {
        const node = document.createElement("button"); node.type = "button"; node.className = "strip-choice"; node.textContent = label;
        node.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); if (!node.disabled) action(); }); return node;
    };
    // Layout menu, top to bottom: Steno/QWERTY switch (per mode), the board rows
    // typography.js owns (position, size, steno split), then this mode's QWERTY
    // section, shown only while QWERTY is the board. Practice's switch is English's
    // input; drills are locked to Steno. Its QWERTY settings are its own.
    const paintWidget = widget => {
        const { profile } = widget, settings = getKeyboardSettings(profile), status = keyboardSaveState(profile);
        const visual = keyboardVisual(profile);
        const locked = profile === "normal" && !isEnglishActivity();
        const active = profile === activeProfile();
        widget.bar.dataset.keyboardVisual = visual;
        widget.root.hidden = !active;
        widget.panel.hidden = !active;
        for (const node of widget.root.querySelectorAll("[data-visual]")) {
            const on = node.dataset.visual === visual;
            node.setAttribute("aria-pressed", String(on)); node.classList.toggle("is-on", on);
            node.disabled = (locked && !on) || keyboardRunLocked(profile) || !status.ready;
        }
        widget.qwerty.hidden = visual !== "qwerty";
        for (const node of widget.qwerty.querySelectorAll("[data-keyboard-option]")) {
            const key = node.dataset.keyboardOption; node.disabled = !status.ready;
            if (node.tagName === "BUTTON") {
                const value = node.dataset.value === "true" ? true : node.dataset.value === "false" ? false : node.dataset.value;
                const selected = settings[key] === value;
                node.setAttribute("aria-pressed", String(selected)); node.classList.toggle("is-on", selected);
            } else if (document.activeElement !== node || node.type === "range") node.value = String(settings[key]);
        }
        widget.distance.hidden = !["split", "split_matrix", "alice"].includes(settings.style);
        widget.output.value = `${settings.split_distance}%`;
        widget.status.textContent = status.error || (status.pending ? "Saving…" : status.preview ? "Release to save split distance." :
            locked ? "Drills use the Steno board; English can use either." : "");
        widget.status.hidden = !widget.status.textContent;
        widget.retry.hidden = !status.error;
    };
    const createWidget = (bar, profile) => {
        const name = profile === "book" ? "Book" : "Practice";
        const root = document.createElement("div"); root.className = "normal-keyboard-controls"; root.hidden = true;
        root.dataset.keyboardProfile = profile; root.setAttribute("role", "group"); root.setAttribute("aria-label", `${name} board`);
        const panel = document.createElement("div"); panel.className = "normal-keyboard-section"; panel.hidden = true;
        panel.id = `${profile}KeyboardPanel`; panel.setAttribute("role", "group"); panel.setAttribute("aria-label", `${name} QWERTY keyboard`);
        const qwerty = document.createElement("div"); qwerty.className = "normal-keyboard-section"; panel.append(qwerty);
        const save = patch => { void saveKeyboardSettings(profile, patch).catch(error => showToast(error.message || "Keyboard settings not saved", "error")); };
        for (const visual of ["steno", "qwerty"]) {
            const node = button(visual === "steno" ? "Steno" : "QWERTY", () => { if (keyboardVisual(profile) !== visual) save({ visual }); });
            node.dataset.visual = visual; root.append(node);
        }
        const field = (title, control) => {
            const label = document.createElement("label"); label.className = "normal-keyboard-field";
            label.append(document.createTextNode(title), control); qwerty.append(label); return label;
        };
        const choices = (title, key, values) => {
            const group = document.createElement("fieldset"), legend = document.createElement("legend"); legend.textContent = title; group.append(legend);
            for (const [value, label] of values) {
                const node = button(label, () => save({ [key]: value })); node.dataset.keyboardOption = key; node.dataset.value = String(value); group.append(node);
            }
            qwerty.append(group);
        };
        const select = (key, label, catalogue) => {
            const control = document.createElement("select"); control.id = `${profile}Keyboard${key}`; control.dataset.keyboardOption = key;
            for (const [value, entry] of Object.entries(catalogue)) { const option = document.createElement("option"); option.value = value; option.textContent = typeof entry === "string" ? entry : entry.label; control.append(option); }
            control.addEventListener("change", () => { if (!control.disabled) save({ [key]: control.value }); }); field(label, control);
        };
        choices("Display", "mode", [["mirror", "Mirror"], ["off", "Off"]]);
        select("style", "Shape", KEYBOARD_STYLES);
        const slider = document.createElement("input"); slider.type = "range"; slider.min = "0"; slider.max = "100"; slider.step = "1";
        slider.id = `${profile}KeyboardSplitDistance`; slider.dataset.keyboardOption = "split_distance";
        const distance = field("Keyboard split distance", slider), output = document.createElement("output"); output.setAttribute("for", slider.id); distance.append(output);
        slider.addEventListener("input", () => {
            if (slider.disabled) return;
            previewKeyboardSplit(profile, Number(slider.value));
        });
        slider.addEventListener("change", () => { if (!slider.disabled) save({ split_distance: Number(slider.value) }); });
        select("layout", "Character layout", KEYMAPS);
        choices("Number row", "number_row", [[true, "On"], [false, "Off"]]);
        choices("Caps Lock notice", "caps_notice", [[true, "On"], [false, "Off"]]);
        const status = document.createElement("p"); status.className = "normal-keyboard-save-status"; status.setAttribute("role", "status"); panel.append(status);
        const retry = button("Retry", () => { void retryKeyboardSettings(profile).catch(() => {}); }); panel.append(retry);
        document.getElementById("keyboardLayoutVisual")?.append(root);
        document.getElementById("keyboardLayoutMenuBody")?.append(panel);
        const widget = { profile, bar, root, panel, qwerty, distance, output, status, retry };
        widgets.set(profile, widget); return widget;
    };
    for (const [profile, id] of [["normal", "stenoSettingsBar"], ["book", "bookStenoSettingsBar"]]) {
        const bar = document.getElementById(id); if (!bar) continue;
        const widget = createWidget(bar, profile);
        const mount = () => {
            if (disposed) return;
            for (const child of bar.children)
                child.classList.toggle("keyboard-steno-only", /^(?:diagram:|hints?:)/.test(child.querySelector(".strip-pill")?.textContent || child.textContent));
            paintWidget(widget);
        };
        const observer = new MutationObserver(mount); observer.observe(bar, { childList: true }); observers.push(observer); mount();
    }
    const updateWidgets = () => {
        for (const widget of widgets.values()) paintWidget(widget);
        const badge = document.getElementById("keyboardLayoutProfileBadge");
        if (badge) badge.textContent = activeProfile() === "book" ? "Book" : "Practice";
        notice();
    };
    listen(document, "normal-keyboard-change", () => { updateWidgets(); renderPractice(); });
    listen(document, "normal-keyboard-source", () => {
        if (keyboardVisual("book") !== "qwerty") cancelKeyboardPreview("book");
        updateWidgets(); renderPractice();
    });
    listen(document, "steno-engine-mode-changed", () => { updateWidgets(); renderPractice(); });
    listen(document, "steno-link-status", () => { updateWidgets(); renderPractice(); });
    listen(document, "visibilitychange", () => { if (document.hidden) { capsLock = false; closePanels(); notice(); } });
    for (const id of ["bookPracticeInput", "practiceInput"])
        listen(document.getElementById(id), "keydown", event => { capsLock = event.getModifierState?.("CapsLock") || false; notice(); });
    listen(window, "blur", () => { capsLock = false; closePanels(); notice(); });
    listen(document, "book-practice-change", () => { capsLock = false; closePanels(); updateWidgets(); renderPractice(); });
    if (layoutMenu) {
        const observer = new MutationObserver(() => { if (!layoutMenu.classList.contains("open")) { cancelKeyboardPreview("book"); cancelKeyboardPreview("normal"); } });
        observer.observe(layoutMenu, { attributes: true, attributeFilter: ["class"] }); observers.push(observer);
    }
    listen(document, "keydown", event => {
        if (event.key === "Escape" && layoutMenu?.classList.contains("open")) {
            event.preventDefault(); event.stopImmediatePropagation(); closePanels(); focusInput(activeProfile());
        }
    }, true);
    disposeCurrent = () => {
        closePanels();
        disposed = true; listeners.forEach(remove => remove()); observers.forEach(observer => observer.disconnect());
        for (const widget of widgets.values()) {
            widget.panel.remove(); widget.root.remove(); delete widget.bar.dataset.keyboardVisual;
            widget.bar.querySelectorAll(".keyboard-steno-only").forEach(node => node.classList.remove("keyboard-steno-only"));
        }
        caps.remove(); if (practiceHost) delete practiceHost.dataset.keyboardVisual;
        disposeCurrent = null;
    };
    listen(window, "pagehide", () => disposeCurrent?.(), { once: true });
    if (!disposed) { updateWidgets(); renderPractice(); }
    return disposeCurrent;
}
