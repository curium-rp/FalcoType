// Practice's float bar (float-bar.js), two rows. The top row is the shared display row
// (practice.feedback, practice.tape) plus sort; the second picks the run: English or a
// drill, the time/words target with its values pinned beside it, repeat and the lesson
// transport (practice.run).
import { getZone } from "../core/settings-zones.js";
import { createFloatBar, timeLabel } from "../float-bar/float-bar.js";
import { engineLabel, paintFeedbackRow } from "../float-bar/feedback-row.js";
import { lessonWordCount } from "./learning/learning-drill.js";
import { learningApplies } from "./learning/learning-switch.js";
import { ENGLISH_POOLS, englishInput, englishPool, isEnglishActivity } from "./english-run.js";
import { saveStartup } from "../core/startup.js";

const TIME_CHOICES = [30, 60, 120, 300, 900, 1200];
const WORD_CHOICES = [25, 50, 100, 200, 300, 500];
const REPEAT_CHOICES = [1, 2, 3, 4];
const ORDER_LABELS = { default: "default", random: "random", az: "a-z", za: "z-a", shortest: "shortest", longest: "longest" };
const BAR_ZONES = new Set(["practice.feedback", "practice.run", "practice.tape", "app.startup", "activity.english"]);

const run = () => getZone("practice.run");
const choices = (values, label = String) => values.map(value => ({ value, label: label(value) }));

let bar = null;
let modePending = false;
// The transport buttons move into the bar; kept here while English hides them.
const transportButtons = { prev: null, reset: null, next: null };

export function setPracticeModePending(pending) {
    modePending = !!pending;
    const notice = document.getElementById("practiceModePending");
    if (notice) notice.hidden = !modePending;
}

/** Esc: close the open group. True when one was open. */
export function closePracticeBars() {
    return bar?.close() ?? false;
}

// Learning (a Drill or English on Steno) sets its own order and repeats and always
// counts words. It only overrides them while on: the saved run stays the plain one's.
function canChangeRun(partial) {
    return !learningApplies() || Object.entries(partial).every(([key, value]) =>
        key === "words" || (key === "target" && value === "words"));
}

function saveRun(partial) {
    if (!canChangeRun(partial)) return;
    // Learning plays words without saving over the plain run's target.
    const { target, ...rest } = partial;
    const patch = learningApplies() ? rest : partial;
    if (Object.keys(patch).length) bar.save("practice.run", patch);
}

function paintSteno(row) {
    // English on QWERTY types text, whatever the steno engine is; on Steno it uses the engine.
    const qwerty = isEnglishActivity() && englishInput() === "qwerty";
    paintFeedbackRow(bar, row, "practice", { modeLabel: qwerty ? "mode: qwerty" : engineLabel(), qwerty });
    // Learning and English pick their own random order.
    const fixedOrder = learningApplies() || isEnglishActivity();
    const order = fixedOrder ? "random" : run().order;
    row.append(bar.group("sort", `sort: ${ORDER_LABELS[order]}`,
        Object.entries(ORDER_LABELS).map(([value, label]) => ({ value, label })), run().order,
        value => saveRun({ order: value }), { active: order !== "default", locked: fixedOrder }));
}

function startEnglish(pool) {
    bar.choose(() => {
        if (pool !== englishPool()) bar.save("activity.english", { pool });
        if (!isEnglishActivity()) saveStartup({ activity: "english" }).catch(err => console.warn("[Bars] English not saved:", err));
    });
}

// The 310k tier is its own list, not a larger frequency tier, so it is set apart.
function tierChips(row, current) {
    for (const pool of ENGLISH_POOLS) {
        if (pool === "310k") row.append(bar.rule());
        row.append(bar.button("strip-choice", pool, () => startEnglish(pool), pool === current));
    }
}

// English on: the label and the tiers inline, filling the space the drill controls
// leave. In a drill: a pill whose click starts English on the last tier, and whose
// tray picks another.
function englishSource(row) {
    if (isEnglishActivity()) {
        const label = document.createElement("span");
        label.className = "strip-pill is-on is-static";
        label.textContent = "english";
        const tiers = document.createElement("div");
        tiers.className = "strip-tiers";
        tiers.setAttribute("role", "group");
        tiers.setAttribute("aria-label", "English word pool");
        tierChips(tiers, englishPool());
        row.append(label, bar.rule(), tiers);
        return;
    }
    const wrap = document.createElement("div");
    wrap.className = "strip-group";
    wrap.setAttribute("data-group", "english");
    wrap.classList.toggle("is-open", bar.open === "english");
    wrap.append(bar.button("strip-pill", "english", () => startEnglish(englishPool())));
    const tray = document.createElement("div");
    tray.className = "strip-extend";
    tierChips(tray, "");
    wrap.append(tray);
    row.append(wrap);
}

function paintMode(row) {
    const prev = document.getElementById("practicePrevBtn") || transportButtons.prev;
    const reset = document.getElementById("practiceResetBtn") || transportButtons.reset;
    const next = document.getElementById("practiceNextBtn") || transportButtons.next;
    Object.assign(transportButtons, { prev, reset, next });
    const r = run(), learning = learningApplies(), english = isEnglishActivity();
    const target = learning ? "words" : r.target;
    row.replaceChildren();
    englishSource(row);
    row.append(bar.rule());

    // Time and words are the run targets, their active values pinned beside them.
    // English has no repeat: its time and words are what you set.
    const copies = english ? 1 : r.repeat;
    const words = learning && !english ? lessonWordCount(r.words) : r.words * copies;
    const total = { time: r.time_seconds * copies, words };
    const label = (name, chosen, shown) => total[name] === chosen ? name : `${name} (${shown})`;
    row.append(...bar.targets([
        { name: "time", label: label("time", r.time_seconds, timeLabel(total.time)), locked: learning,
            choices: choices(TIME_CHOICES, timeLabel), current: r.time_seconds,
            pick: value => saveRun({ target: "time", time_seconds: value }),
            custom: { max: 166, unit: "min", scale: 60, value: () => run().time_seconds, commit: value => saveRun({ target: "time", time_seconds: value }), label: timeLabel } },
        { name: "words", label: label("words", r.words, String(total.words)),
            choices: choices(WORD_CHOICES), current: r.words,
            pick: value => saveRun({ target: "words", words: value }),
            custom: { max: 10000, unit: "words", value: () => run().words, commit: value => saveRun({ target: "words", words: value }) } },
    ], target, name => { if (canChangeRun({ target: name })) bar.save("practice.run", { target: name }); }));

    // English is one random pass of new words: no repeat or lesson steps.
    // The transport buttons stay in the bar, hidden, so they keep their wiring.
    const drillOnly = [bar.rule()];
    drillOnly.push(bar.group("repeat", learning ? "repeat: auto" : `repeat: ${r.repeat}x`, choices(REPEAT_CHOICES, value => `${value}x`),
        r.repeat, value => saveRun({ repeat: value }), {
            locked: learning,
            custom: { max: 99, unit: "x", value: () => run().repeat, commit: value => saveRun({ repeat: value }) },
        }));
    const transport = document.createElement("div");
    transport.className = "strip-group";
    transport.append(...[prev, reset, next].filter(Boolean));
    if (transport.childElementCount) {
        drillOnly.push(bar.rule(), transport);
        document.getElementById("practiceTransport")?.classList.add("is-replaced");
    }
    for (const node of drillOnly) node.hidden = english;
    row.append(...drillOnly);
    const pending = document.createElement("span");
    pending.id = "practiceModePending";
    pending.className = "strip-pending";
    pending.textContent = "applies next run";
    pending.setAttribute("role", "status");
    pending.hidden = !modePending;
    row.append(pending);
}

function paint() {
    const stenoRow = document.getElementById("stenoSettingsBar");
    const modeRow = document.getElementById("practiceModeBar");
    if (stenoRow) paintSteno(stenoRow);
    if (modeRow) paintMode(modeRow);
}

export function initPracticeBars() {
    const host = document.getElementById("practiceBars");
    if (!host || bar) return;
    bar = createFloatBar({ host, input: document.getElementById("practiceInput"), paint });
    bar.paint();
    document.addEventListener("settings-change", event => { if (BAR_ZONES.has(event.detail.zone)) bar.paint(); });
    document.addEventListener("steno-engine-mode-changed", bar.paint);
    document.addEventListener("steno-dict-ready", bar.paint);
    document.addEventListener("steno-theory-changed", bar.paint);
    document.addEventListener("normal-keyboard-change", bar.paint);
    document.addEventListener("learning-length", bar.paint);
    document.addEventListener("learning-mode-change", () => {
        if (learningApplies() && ["repeat", "sort"].includes(bar.open)) bar.collapse();
        bar.paint();
    });
}
