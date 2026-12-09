// The float bar above the typing box, shared by Practice (two rows) and Book (one row):
// pills whose choices open beside them, one group at a time, plus inline choices that
// stay in the bar. The bar owns which group is open, the custom number field, and when
// a group closes: Esc (closeBar), a click
// outside, typing, a Book/Practice switch, or standby after the pointer leaves.
// Each mode paints its own rows with the builders here; feedback-row.js paints the
// display row both modes share.
import { saveZone } from "../core/settings-zones.js";
import { showToast } from "../core/ui.js";

const HOVER_MS = 180;
const IDLE_MS = 7000;
const REVEAL_MOVE_PX = 4;
const HIDE_SETTLE_MS = 220;
const NOT_TYPING = new Set(["Escape", "Shift", "Control", "Alt", "Meta", "Tab", "CapsLock"]);

/** Whether a keydown/input event is typing (Esc and bare modifiers are not). */
export const isTyping = event => !NOT_TYPING.has(event?.key);

export function timeLabel(seconds) {
    return seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60}m` : String(seconds);
}

/**
 * host: the bar element (all its rows). input: the typing box, given focus back after
 * a choice. paintRows(): repaints every row from the settings store; a mode calls
 * bar.paint, which keeps the custom field's focus across the repaint.
 */
export function createFloatBar({ host, input, paint: paintRows }) {
    let open = "", custom = null, hovered = "";
    let hoverTimer = 0, idleTimer = 0, inside = false;
    let lastPointer = null, revealAnchor = null, suppressedAt = 0;
    // Read before the rows are cleared: a detached field no longer holds focus.
    function paint() {
        if (custom?.input && document.activeElement === custom.input) custom.focus = true;
        paintRows();
    }
    // A focused field in the bar (custom number, hint delay) pins its group open.
    const pinned = () => document.activeElement?.tagName === "INPUT" && host.contains(document.activeElement);

    const stopIdle = () => { clearTimeout(idleTimer); idleTimer = 0; };
    function startIdle() {
        stopIdle();
        if (!open || inside) return;
        idleTimer = setTimeout(() => {
            idleTimer = 0;
            if (pinned()) startIdle(); else if (!inside && open) collapse();
        }, IDLE_MS);
    }

    function focusInput() {
        if (!custom) input?.focus({ preventScroll: true });
    }

    function openOnly(name) {
        open = name;
        if (custom && custom.name !== name) custom = null;
        paint();
        startIdle();
    }

    // Close the open group without moving focus: typing, standby, a click outside.
    function collapse() {
        if (!open && !custom) return false;
        open = ""; custom = null;
        paint();
        return true;
    }

    const bar = {
        get open() { return open; },
        paint,
        openOnly,
        collapse,
        /** Esc: close the open group and give the typing box focus. True when one was open. */
        close() {
            if (!collapse()) return false;
            focusInput();
            return true;
        },
        /** Save a partial; a rejected save rolls the store back and says so. */
        save(zone, partial) {
            saveZone(zone, partial).catch(error => showToast(error.message || "Could not save the setting", "error"));
        },
        /** A choice: run it, close any custom field, and give the typing box focus. */
        choose(action) {
            const hadField = !!custom;
            custom = null;
            action();
            // The choice may save nothing; the field must still go.
            if (hadField) paint();
            focusInput();
        },

        button(className, text, onClick, pressed = false) {
            const el = document.createElement("button");
            el.type = "button";
            el.className = className;
            el.textContent = text;
            el.classList.toggle("is-on", pressed);
            el.setAttribute("aria-pressed", String(pressed));
            el.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                if (!el.disabled) onClick(event);
            });
            return el;
        },

        rule() {
            const rule = document.createElement("span");
            rule.className = "strip-rule";
            rule.setAttribute("aria-hidden", "true");
            return rule;
        },

        /**
         * A pill and its choices. choices: [{ value, label }]; pick(value) saves one.
         * active: the pill is lit. locked: every control disabled.
         * activate(): for a run target (time, words, chunk) — switch to it and answer
         * true when that changed it; its choices then open instead of toggling shut.
         * custom: { max, value(), commit(number), unit, scale } adds a "custom" number field.
         */
        group(name, label, choices, current, pick, { active = false, activate = null, locked = false, custom: spec = null } = {}) {
            const wrap = document.createElement("div");
            wrap.className = "strip-group";
            wrap.setAttribute("data-group", name);
            const isOpen = open === name;
            wrap.classList.toggle("is-open", isOpen);
            const toggle = bar.button("strip-pill", label, () => {
                const activated = !!activate?.();
                const byHover = hovered === name;
                hovered = "";
                // A click on a pill that hover just opened is choosing it, not closing it.
                if (open === name && (activated || byHover)) return;
                openOnly(activated || open !== name ? name : "");
            }, active);
            toggle.setAttribute("aria-expanded", String(isOpen));
            wrap.append(toggle);
            const tray = document.createElement("div");
            tray.className = "strip-extend";
            tray.inert = !isOpen;
            tray.setAttribute("aria-hidden", String(!isOpen));
            const all = spec ? [...choices, { value: "custom", label: "custom" }] : choices;
            for (const choice of all) {
                const pressed = choice.value === current;
                const option = bar.button("strip-choice", choice.label, () => {
                    if (choice.value !== "custom") { bar.choose(() => pick(choice.value)); return; }
                    custom = { name, input: null, focus: true };
                    openOnly(name);
                }, pressed);
                tray.append(option);
            }
            if (spec && isOpen && custom?.name === name) tray.append(customField(spec));
            wrap.append(tray);
            if (locked) {
                wrap.classList.add("is-locked");
                wrap.querySelectorAll("button, input").forEach(control => { control.disabled = true; });
            }
            return wrap;
        },

        /**
         * Choices that stay in the bar instead of opening in a tray: the run target's
         * values. Same arguments as group(); custom adds a chip that becomes the number
         * field in place, and shows a custom value as its own chosen chip.
         * custom.label(value) names that value. A choice with `soon: "why"` shows dimmed,
         * not yet usable, with that reason as its tooltip.
         */
        inline(name, choices, current, pick, { locked = false, custom: spec = null } = {}) {
            const wrap = document.createElement("div");
            wrap.className = "strip-inline";
            wrap.setAttribute("role", "group");
            wrap.setAttribute("aria-label", name);
            for (const choice of choices) {
                const chip = bar.button("strip-choice", choice.label, () => bar.choose(() => pick(choice.value)), choice.value === current);
                if (choice.soon) { chip.disabled = true; chip.title = choice.soon; }
                wrap.append(chip);
            }
            if (spec && custom?.name === name) wrap.append(customField(spec));
            else if (spec) {
                const own = !choices.some(choice => choice.value === current);
                const chip = bar.button("strip-choice", own ? (spec.label || String)(current) : "custom", () => {
                    open = "";
                    custom = { name, input: null, focus: true };
                    paint();
                }, own);
                chip.title = `Custom ${name}`;
                wrap.append(chip);
            }
            if (locked) wrap.querySelectorAll("button, input").forEach(control => { control.disabled = true; });
            return wrap;
        },

        /**
         * The run targets with the active one's values pinned beside them: returns the
         * pills and the slot. targets: [{ name, label, choices, current, pick, custom,
         * locked }]; active: the target's name; select(name): make it the target.
         * Every target's values share one grid cell, the others hidden but holding
         * their width, so a switch never moves the controls after the slot.
         */
        targets(targets, active, select) {
            const pills = document.createElement("div");
            pills.className = "strip-targets";
            const slot = document.createElement("div");
            slot.className = "strip-pinned";
            for (const target of targets) {
                const pill = bar.button("strip-pill", target.label || target.name, () => {
                    if (target.name !== active) select(target.name);
                }, target.name === active);
                pill.disabled = !!target.locked;
                pills.append(pill);
                const set = bar.inline(target.name, target.choices, target.current, target.pick,
                    { locked: target.locked, custom: target.custom });
                const off = target.name !== active;
                set.classList.toggle("is-standby", off);
                set.inert = off;
                set.setAttribute("aria-hidden", String(off));
                slot.append(set);
            }
            return [pills, slot];
        },
    };

    // The custom field is the hint delay's pill, `− value unit +`, in the spec's own unit
    // (spec.scale stored units per shown unit: 60 shows seconds as minutes). It lives
    // across paints, so a half-typed value and its focus survive an unrelated repaint.
    // The steppers and arrows change the draft; Enter or leaving the field saves it.
    function customField(spec) {
        const state = custom;
        const restore = state.focus;
        state.focus = false;
        if (!state.input) {
            const scale = spec.scale || 1;
            const shown = () => Math.min(spec.max, Math.max(1, Math.round(spec.value() / scale)));
            const root = state.root = document.createElement("span");
            root.className = "strip-delay";
            root.setAttribute("role", "group");
            root.setAttribute("aria-label", `Custom ${state.name}`);
            root.addEventListener("click", event => event.stopPropagation());

            // Plain text, not type=number: a number input paints native chrome that
            // fights the pill; digits are filtered below.
            const el = state.input = document.createElement("input");
            el.type = "text";
            el.className = "strip-delay-input";
            el.inputMode = "numeric";
            el.maxLength = String(spec.max).length;
            el.autocomplete = "off";
            el.spellcheck = false;
            el.value = String(shown());
            el.setAttribute("aria-label", `Custom ${state.name}${spec.unit ? ` in ${spec.unit}` : ""}`);

            const draft = () => Number(el.value) || 0;
            const step = (sign, big) => {
                const next = Math.min(spec.max, Math.max(1, draft() + sign * (big ? 10 : 1)));
                el.value = String(next);
                syncButtons();
            };
            const stepButton = (text, label, sign) => {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "strip-delay-step";
                button.textContent = text;
                button.title = `${label} (Shift: 10)`;
                button.setAttribute("aria-label", label);
                // Keep focus in the field, so a step is not a blur that saves.
                button.addEventListener("pointerdown", event => event.preventDefault());
                button.addEventListener("click", event => { event.preventDefault(); step(sign, event.shiftKey); });
                return button;
            };
            const less = stepButton("−", "Less", -1);
            const more = stepButton("+", "More", 1);
            const syncButtons = () => {
                less.disabled = draft() <= 1;
                more.disabled = draft() >= spec.max;
            };
            const parts = [less, el];
            if (spec.unit) {
                const unit = document.createElement("span");
                unit.className = "strip-delay-unit";
                unit.textContent = spec.unit;
                unit.setAttribute("aria-hidden", "true");
                parts.push(unit);
            }
            root.append(...parts, more);
            syncButtons();

            // Enter saves and returns to typing. Leaving the field saves an edited value
            // and leaves focus where the user put it.
            const commit = enter => {
                if (custom !== state) return;
                const number = Math.min(spec.max, Math.round(Number(el.value)));
                if (!el.value || !Number.isFinite(number) || number < 1) return;
                custom = null;
                const value = number * scale;
                if (enter || value !== spec.value()) spec.commit(value); else paint();
                if (enter) focusInput();
            };
            el.addEventListener("input", () => {
                const digits = el.value.replace(/\D/g, "");
                if (digits !== el.value) el.value = digits;
                syncButtons();
            });
            el.addEventListener("keydown", event => {
                if (event.key === "Enter") { event.preventDefault(); commit(true); }
                else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault();
                    step(event.key === "ArrowUp" ? 1 : -1, event.shiftKey);
                }
            });
            // A repaint that moves the field blurs it and then gives focus back:
            // wait a tick and save only a real blur.
            el.addEventListener("blur", () => setTimeout(() => {
                if (document.activeElement !== el) commit(false);
            }));
        }
        if (restore) queueMicrotask(() => { if (state.input.isConnected && !state.input.disabled) state.input.focus({ preventScroll: true }); });
        return state.root;
    }

    const isHidden = () => host.classList.contains("is-typing") && !host.classList.contains("is-revealed");

    function reveal() {
        revealAnchor = null;
        if (host.classList.contains("is-typing")) host.classList.add("is-revealed");
    }

    // Hide the bar even if the pointer is resting on top of it, until it moves again.
    function hideForTyping() {
        host.classList.remove("is-revealed");
        clearTimeout(hoverTimer);
        stopIdle();
        revealAnchor = inside && lastPointer ? { ...lastPointer } : null;
        suppressedAt = performance.now();
    }

    // Resting the pointer on a pill opens its group; standby closes it once the
    // pointer has left. While typing, the bar stays hidden until the pointer moves
    // onto or across it, so a cursor parked on a pill before typing still hides it.
    host.addEventListener("pointerenter", event => {
        inside = true;
        lastPointer = { x: event.clientX, y: event.clientY };
        stopIdle();
        if (!host.classList.contains("is-typing")) return;
        // Ignore a synthetic pointerenter caused by the bar sliding up under a still cursor.
        if (performance.now() - suppressedAt < HIDE_SETTLE_MS) {
            revealAnchor ||= { ...lastPointer };
            return;
        }
        reveal();
    });
    host.addEventListener("pointermove", event => {
        inside = true;
        lastPointer = { x: event.clientX, y: event.clientY };
        if (!isHidden()) return;
        if (!revealAnchor) {
            revealAnchor = { ...lastPointer };
            return;
        }
        if (Math.hypot(event.clientX - revealAnchor.x, event.clientY - revealAnchor.y) >= REVEAL_MOVE_PX) reveal();
    });
    host.addEventListener("pointerleave", () => {
        inside = false;
        clearTimeout(hoverTimer);
        host.classList.remove("is-revealed");
        if (host.classList.contains("is-typing")) revealAnchor = null;
        startIdle();
    });
    host.addEventListener("pointerover", event => {
        const pill = event.target.closest?.(".strip-pill");
        const group = pill?.closest(".strip-group");
        const name = group?.getAttribute("data-group") || "";
        clearTimeout(hoverTimer);
        if (!name || pill.disabled || group.classList.contains("is-locked") || name === open || pinned() || isHidden()) return;
        // Long enough that crossing a pill on the way to a tray opens nothing.
        hoverTimer = setTimeout(() => {
            if (name === open || pinned() || isHidden()) return;
            hovered = name;
            openOnly(name);
        }, HOVER_MS);
    });
    // Typing closes the open group and re-hides a hovered bar. Esc is the bar's own close; a modifier is not typing.
    const typed = event => {
        if (!isTyping(event)) return;
        clearTimeout(hoverTimer); stopIdle();
        if (host.classList.contains("is-typing") && !pinned()) hideForTyping();
        collapse();
    };
    input?.addEventListener("keydown", typed);
    input?.addEventListener("input", typed);
    // Hardware/Plover steno strokes arrive on document rather than the textarea.
    document.addEventListener("steno-stroke", () => {
        if (host.hidden || host.inert || host.classList.contains("hidden") || !host.classList.contains("is-typing") || pinned()) return;
        hideForTyping();
        collapse();
    });
    // A mode marks the bar as typing on input from any device (steno strokes too);
    // the moment it starts hides the bar and closes the open group.
    let typing = host.classList.contains("is-typing");
    new MutationObserver(() => {
        const now = host.classList.contains("is-typing");
        if (now && !typing) {
            hideForTyping();
            collapse();
        } else if (!now && typing) {
            host.classList.remove("is-revealed");
            revealAnchor = null;
        }
        typing = now;
    }).observe(host, { attributes: true, attributeFilter: ["class"] });
    document.addEventListener("click", event => {
        if (open && !host.contains(event.target)) collapse();
    });
    document.addEventListener("book-practice-change", collapse);
    return bar;
}
