// The Learning drawer ("Practice engine"), a floating box beside #studyModeBtn:
// the switch (app.startup.learning) and the practice.learning settings. A flip of
// the switch announces "learning-mode-change" ({ switched: true }), and Practice
// rebuilds its run; the other settings apply to the next repeat placed.
import { getZone, saveZone } from "../../core/settings-zones.js";
import { saveStartup } from "../../core/startup.js";
import { showToast } from "../../core/ui.js";
import { isEnglishActivity, englishInput } from "../english-run.js";
import { learningApplies, learningSwitch } from "./learning-switch.js";

const settings = () => getZone("practice.learning");
const el = id => document.getElementById(id);

function paintLabel() {
    const on = learningApplies();
    const label = el("studyModeLabel"), button = el("studyModeBtn"), toggle = el("learnModeToggle");
    if (label) label.textContent = on ? "Learning" : "Practice";
    button?.classList.toggle("is-on", on);
    button?.setAttribute("aria-pressed", String(on));
    // The switch shows what is saved; on QWERTY the note says why it does nothing.
    toggle?.classList.toggle("on", learningSwitch());
    toggle?.setAttribute("aria-checked", String(learningSwitch()));
}

function paintForm() {
    const on = learningSwitch(), s = settings();
    const qwerty = isEnglishActivity() && englishInput() === "qwerty";
    el("learnQwertyNote")?.classList.toggle("hidden", !on || !qwerty);
    el("learnWhenOn")?.classList.toggle("hidden", !on);
    el("learnCustomGapLine")?.classList.toggle("hidden", s.spacing !== "range");
    el("learnOverrideGapRow")?.classList.toggle("hidden", !s.override);
    const override = el("learnOverrideToggle");
    override?.classList.toggle("on", s.override);
    override?.setAttribute("aria-checked", String(s.override));
    const values = { learnRunawayLimit: s.runaway_limit, learnOverrideMin: s.override_gap_min,
        learnOverrideMax: s.override_gap_max, learnGapMin: s.gap_min, learnGapMax: s.gap_max };
    for (const [id, value] of Object.entries(values)) {
        const input = el(id);
        if (input) input.value = String(value);
    }
    const current = { max_repeats: String(s.max_repeats), spacing: s.spacing };
    document.querySelectorAll("[data-learn-field]").forEach((group) => {
        const value = current[group.dataset.learnField];
        group.querySelectorAll("button").forEach(button => button.classList.toggle("is-on", button.dataset.value === value));
    });
}

function paint() {
    paintLabel();
    paintForm();
}

// The store applies the patch at once and repaints through settings-change.
function save(patch) {
    saveZone("practice.learning", patch).catch((err) => {
        console.warn("[Learn] Save failed:", err);
        showToast("Learning settings could not be saved. Please try again.", "error");
    });
}

// A gap pair from two inputs: whole numbers 3-30, the maximum never below the minimum.
function readGapPair(minId, maxId) {
    const clamp = (value, low) => Math.min(30, Math.max(low, Math.round(Number(value)) || low));
    const min = clamp(el(minId)?.value, 3);
    return [min, clamp(el(maxId)?.value, min)];
}

function wireDrawer(button, drawer) {
    // A floating box beside the button, so the sidebar never shifts.
    const place = () => {
        const rect = button.getBoundingClientRect(), pad = 8;
        let left = rect.right + pad;
        if (left + drawer.offsetWidth > window.innerWidth - pad) left = rect.left;
        const top = left === rect.left ? rect.bottom + 4 : rect.top;
        drawer.style.left = `${Math.max(pad, Math.min(left, window.innerWidth - drawer.offsetWidth - pad))}px`;
        drawer.style.top = `${Math.max(pad, Math.min(top, window.innerHeight - drawer.offsetHeight - pad))}px`;
    };
    const outside = (event) => {
        if (!event.target.closest("#studyModeDrawer, #studyModeBtn, #settingHelpPopup")) setOpen(false);
    };
    const escape = (event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        setOpen(false);
        button.focus();
    };
    const setOpen = (open) => {
        drawer.classList.toggle("hidden", !open);
        button.setAttribute("aria-expanded", String(open));
        const listen = open ? "addEventListener" : "removeEventListener";
        document[listen]("click", outside);
        document[listen]("keydown", escape, true);
        window[listen]("resize", place);
        if (open) place();
    };
    button.addEventListener("click", () => setOpen(drawer.classList.contains("hidden")));
    document.addEventListener("settings-palette-open", () => setOpen(false));
    drawer.addEventListener("click", (event) => {
        const flip = (selector, action) => {
            if (!event.target.closest(selector)) return false;
            event.preventDefault();
            event.stopPropagation();
            action();
            return true;
        };
        if (flip("#learnOverrideToggle", () => save({ override: !settings().override }))) return;
        if (flip("#learnModeToggle", () => saveStartup({ learning: !learningSwitch() }).catch((err) => {
            console.warn("[Learn] Switch not saved:", err);
            showToast("Learning could not be switched. Please try again.", "error");
        }))) return;
        const choice = event.target.closest("[data-learn-field] button");
        const field = choice?.closest("[data-learn-field]")?.dataset.learnField;
        if (!field) return;
        save({ [field]: field === "max_repeats" ? Number(choice.dataset.value) : choice.dataset.value });
    });
    drawer.addEventListener("change", (event) => {
        const id = event.target?.id || "";
        if (id === "learnGapMin" || id === "learnGapMax") {
            const [gap_min, gap_max] = readGapPair("learnGapMin", "learnGapMax");
            save({ gap_min, gap_max });
        } else if (id === "learnOverrideMin" || id === "learnOverrideMax") {
            const [override_gap_min, override_gap_max] = readGapPair("learnOverrideMin", "learnOverrideMax");
            save({ override_gap_min, override_gap_max });
        } else if (id === "learnRunawayLimit") {
            const value = Number(event.target.value);
            if (event.target.value.trim() && Number.isSafeInteger(value) && value >= 0 && value <= 9999) save({ runaway_limit: value });
            else {
                paintForm();
                showToast("Enter a whole number of 0 or more for the runaway misstroke limit.", "info");
            }
        }
    });
}

export function initLearningDrawer() {
    let switched = learningSwitch();
    paint();
    document.addEventListener("settings-change", ({ detail: { zone } }) => {
        if (zone !== "practice.learning" && zone !== "app.startup" && zone !== "activity.english") return;
        paint();
        if (zone !== "app.startup" || learningSwitch() === switched) return;
        switched = learningSwitch();
        document.dispatchEvent(new CustomEvent("learning-mode-change", { detail: { switched: true } }));
    });
    const button = el("studyModeBtn"), drawer = el("studyModeDrawer");
    if (button && drawer && !button.dataset.learnWired) {
        button.dataset.learnWired = "1";
        wireDrawer(button, drawer);
    }
}
