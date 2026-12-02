// The display row both float bars start with: input mode, diagram, tape and hint,
// for one profile's zones (`practice` or `book`): <profile>.feedback and <profile>.tape.
import { getZone } from "../core/settings-zones.js";
import { getDictionaryAvailability } from "../steno-app/steno-dict.js";
import { getEngineMode } from "../steno-app/steno-engine.js";
import { openLayoutModal } from "../settings/layout-settings.js";
import { saveTape } from "../practice/paper-tape.js";

// The hint choices, in order: [setting value, label].
export const HINT_CHOICES = [["off", "off"], ["instant", "on"], ["on-error", "on error"], ["only-error", "only error"], ["delay", "delay"]];
export const hintLabel = value => `hint: ${HINT_CHOICES.find(([v]) => v === value)?.[1] ?? value}`;

const ENGINE_LABELS = { gemini_pr: "gemini", plover_hid: "plover HID", plover_life: "plover-life", plover: "plover" };
export const engineLabel = () => `mode: ${ENGINE_LABELS[getEngineMode()] || "in-app"}`;

// One hint delay field per bar, kept across paints.
const delayFields = new WeakMap();

/**
 * Start `row` with the display row (it clears the row). profile: "practice" or "book".
 * modeLabel: the mode pill's text (Practice shows QWERTY for English typing).
 */
export function paintFeedbackRow(bar, row, profile, { modeLabel = engineLabel(), qwerty = false } = {}) {
    const zone = `${profile}.feedback`;
    const delay = delayFields.get(bar) || delayFields.set(bar, createDelayField({
        id: `${profile}HintDelay`,
        read: () => getZone(zone).hint_delay_ms,
        write: ms => bar.save(zone, { hint_delay_ms: ms }),
        onEnter: () => bar.close(),
    })).get(bar);
    // Read before the repaint detaches it.
    const delayFocus = delay.focused();
    const feedback = getZone(zone);
    const dict = getDictionaryAvailability();
    const isQwerty = qwerty || row.dataset.keyboardVisual === "qwerty";
    const dictMissing = !isQwerty && dict.missing;
    row.replaceChildren();
    const modeBtn = bar.button("strip-pill", modeLabel, () => openLayoutModal(dictMissing ? { tab: "protocol" } : undefined));
    if (dictMissing) {
        modeBtn.classList.add("is-dict-missing");
        const label = dict.theory === "plover" ? "Plover" : "Lapwing";
        modeBtn.title = dict.reason === "not_downloaded"
            ? `${label} dictionary is not downloaded yet — click to select or download a theory`
            : `${label} has no dictionary entries loaded — click to open Settings`;
    }
    row.append(modeBtn);
    row.append(bar.group("diagram", `diagram: ${feedback.diagram === "diagram" ? "on" : feedback.diagram}`,
        ["diagram", "text", "off"].map(value => ({ value, label: value })), feedback.diagram,
        value => bar.save(zone, { diagram: value })));
    const shown = getZone(`${profile}.tape`).shown;
    row.append(bar.group("tape", `tape: ${shown ? "on" : "off"}`,
        [{ value: true, label: "on" }, { value: false, label: "off" }], shown,
        value => saveTape(`${profile}.tape`, { shown: value })));
    const hint = bar.group("hint", hintLabel(feedback.hints), HINT_CHOICES.map(([value, label]) => ({ value, label })),
        feedback.hints, value => bar.save(zone, { hints: value }));
    if (bar.open === "hint" && feedback.hints === "delay") delay.attach(hint.querySelector(".strip-extend"), delayFocus);
    row.append(hint);
}

// The hint delay: one pill `− 1000 ms +` in the hint tray. The element lives across
// paints so a half-typed value and its focus survive an unrelated repaint.
const MIN = 0, MAX = 60000, STEP = 100, BIG_STEP = 1000;

const clamp = (ms) => Math.min(MAX, Math.max(MIN, Math.round(ms)));

// read(): the saved delay in ms. write(ms): save it. onEnter(): after Enter commits.
function createDelayField({ id, read, write, onEnter = () => {} }) {
    const root = document.createElement("span");
    root.className = "strip-delay";
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", "Hint delay");

    const input = document.createElement("input");
    // Plain text, not type=number: a number input paints native chrome (field
    // background, spin buttons) that fights the pill; digits are filtered below.
    input.type = "text";
    input.id = id;
    input.className = "strip-delay-input";
    input.inputMode = "numeric";
    input.maxLength = String(MAX).length;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("aria-label", "Hint delay in milliseconds");

    const unit = document.createElement("span");
    unit.className = "strip-delay-unit";
    unit.textContent = "ms";
    unit.setAttribute("aria-hidden", "true");

    const less = stepButton("−", "Shorter delay", -1);
    const more = stepButton("+", "Longer delay", 1);
    root.append(less, input, unit, more);
    root.addEventListener("click", (event) => event.stopPropagation());
    const rule = document.createElement("span");
    rule.className = "strip-rule";
    rule.setAttribute("aria-hidden", "true");

    function commit(ms) {
        if (Number.isNaN(ms)) { sync(); return; }
        const value = clamp(ms);
        input.value = String(value);
        syncButtons(value);
        if (value !== read()) write(value);
    }

    function stepButton(text, label, sign) {
        const el = document.createElement("button");
        el.type = "button";
        el.className = "strip-delay-step";
        el.textContent = text;
        el.title = `${label} (Shift: ${BIG_STEP} ms)`;
        el.setAttribute("aria-label", label);
        el.addEventListener("click", (event) => {
            event.preventDefault();
            commit(currentValue() + sign * (event.shiftKey ? BIG_STEP : STEP));
        });
        return el;
    }

    function currentValue() {
        return input.value === "" ? read() : Number(input.value);
    }

    function syncButtons(value) {
        less.disabled = value <= MIN;
        more.disabled = value >= MAX;
    }

    input.addEventListener("input", () => {
        const digits = input.value.replace(/\D/g, "");
        if (digits !== input.value) input.value = digits;
    });
    // A repaint detaching the input fires change too, then gives focus back:
    // wait a tick and commit only a real blur, so a draft is not saved mid-typing.
    input.addEventListener("change", () => setTimeout(() => {
        if (document.activeElement !== input) commit(input.value === "" ? NaN : Number(input.value));
    }));
    input.addEventListener("keydown", (event) => {
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            commit(currentValue() + (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? BIG_STEP : STEP));
        } else if (event.key === "Enter") {
            event.preventDefault();
            commit(input.value === "" ? NaN : Number(input.value));
            onEnter();
        } else if (event.key === "Escape") {
            sync();
        }
    });

    // typing: the user holds a draft in the input, so keep it.
    function sync(typing = false) {
        if (!typing) input.value = String(read());
        syncButtons(currentValue());
    }

    return {
        // The focused part of the control, read before a paint detaches it.
        focused: () => (root.contains(document.activeElement) ? document.activeElement : null),
        // Put the control in a tray and give focus back to what held it.
        attach(tray, focused = null) {
            sync(focused === input || document.activeElement === input);
            tray.append(rule, root);
            if (focused) queueMicrotask(() => { if (focused.isConnected) focused.focus({ preventScroll: true }); });
        },
    };
}
