// Alternative Strokes: how the other outlines under the board are listed
// (app.view.alternative_strokes). The View menu's flyout and a right-click on
// the list itself offer the same choices, so it changes without leaving typing.
import { getZone, saveZone } from "../core/settings-zones.js";

export const ALTERNATIVE_STROKE_CHOICES = Object.freeze([
    { value: "off", label: "Off", hint: "None" },
    { value: "compact", label: "Compact", hint: "The part being typed" },
    { value: "all", label: "Show all", hint: "Every part left" },
]);

/** The list mode: "off", "compact" or "all". */
export const alternativeStrokesMode = () => getZone("app.view").alternative_strokes;

let menu = null, opener = null;
const attached = new WeakSet();

function closeMenu({ restoreFocus = true } = {}) {
    if (!menu || menu.classList.contains("hidden")) return;
    menu.classList.add("hidden");
    // Typing goes on where it was.
    if (restoreFocus && opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
}

function ensureMenu() {
    if (menu) return menu;
    menu = document.createElement("div");
    menu.className = "ctx-menu hidden";
    menu.id = "altStrokesMenu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Alternative strokes");
    document.body.appendChild(menu);
    menu.addEventListener("contextmenu", event => event.preventDefault());
    menu.addEventListener("mousedown", event => event.preventDefault());
    menu.addEventListener("click", event => {
        const item = event.target.closest("[data-alt-mode]");
        if (!item) return;
        const value = item.dataset.altMode;
        closeMenu();
        saveZone("app.view", { alternative_strokes: value }).catch(err => console.error("Failed to save view settings", err));
    });
    menu.addEventListener("keydown", event => {
        const items = [...menu.querySelectorAll("[data-alt-mode]")];
        const at = items.indexOf(document.activeElement);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
        } else if (event.key === "Tab") {
            event.preventDefault();
            closeMenu();
        }
    });
    document.addEventListener("pointerdown", event => { if (!menu.contains(event.target)) closeMenu({ restoreFocus: false }); }, true);
    document.addEventListener("keydown", event => {
        if (event.key !== "Escape" || event.defaultPrevented || menu.classList.contains("hidden")) return;
        event.preventDefault(); event.stopImmediatePropagation();
        closeMenu();
    }, true);
    window.addEventListener("blur", () => closeMenu({ restoreFocus: false }));
    window.addEventListener("resize", () => closeMenu({ restoreFocus: false }));
    return menu;
}

function openMenu(x, y) {
    ensureMenu();
    const current = alternativeStrokesMode();
    const heading = document.createElement("div");
    heading.className = "ctx-heading";
    heading.setAttribute("role", "presentation");
    heading.textContent = "Alternative strokes";
    menu.replaceChildren(heading, ...ALTERNATIVE_STROKE_CHOICES.map(choice => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "ctx-item";
        item.dataset.altMode = choice.value;
        item.setAttribute("role", "menuitemradio");
        item.setAttribute("aria-checked", String(choice.value === current));
        const check = document.createElement("span");
        check.className = "ctx-check"; check.setAttribute("aria-hidden", "true");
        check.textContent = choice.value === current ? "✓" : "";
        const label = document.createElement("span");
        label.className = "ctx-label"; label.textContent = choice.label;
        const hint = document.createElement("span");
        hint.className = "ctx-hint"; hint.textContent = choice.hint;
        item.append(check, label, hint);
        return item;
    }));
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    menu.classList.remove("hidden");
    // Inside the window, beside the pointer.
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - height - 4))}px`;
    menu.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
}

/** Right-click anywhere on an alternatives list (its outlines, its "or") opens the choices. */
export function attachAlternativesMenu(list) {
    if (!list || attached.has(list)) return;
    attached.add(list);
    list.addEventListener("contextmenu", event => {
        event.preventDefault();
        event.stopPropagation();
        const keyboard = event.clientX === 0 && event.clientY === 0;
        const rect = list.getBoundingClientRect();
        openMenu(keyboard ? rect.left : event.clientX, keyboard ? rect.bottom : event.clientY);
    });
}
