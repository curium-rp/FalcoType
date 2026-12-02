import { getZone, saveZone, previewZone, cancelPreview, hasPreview, registerCloseFlush } from "../core/settings-zones.js";
import { KEYBOARD_STYLES, KEYMAPS } from "./layouts.js";
import { englishInput, isEnglishActivity } from "../practice/english-run.js";

// Each mode keeps its own QWERTY board: Practice ("normal") in practice.board,
// Book in book.board. They are not shared, since the stages differ. Book has a
// manual Steno/QWERTY switch; Practice's board follows the activity: Steno in
// drills, and English's own switch (activity.english.input). The keyboard modules
// keep their own option names, mapped here: option → board key.
const ZONES = { normal: "practice.board", book: "book.board" };
const KEYS = { visual: "keyboard", mode: "qwerty_mode", style: "qwerty_style", layout: "qwerty_layout",
    number_row: "number_row", split_distance: "qwerty_split_distance", caps_notice: "caps_notice" };
// The split slider's preview key; the size and position sliders preview the same zone.
const SPLIT = KEYS.split_distance;
const sources = { book: "unknown" };
const runLocks = { book: false };
// A failed save drops out of the store; its patch waits here for Retry or app close.
const saving = { normal: { pending: 0, error: "", failed: null }, book: { pending: 0, error: "", failed: null } };
const zoneOf = profile => ZONES[profile === "book" ? "book" : "normal"];
const stateOf = profile => saving[profile === "book" ? "book" : "normal"];
export function keyboardRunLocked(profile) { return profile === "book" && runLocks.book; }
const notify = (profile, source = false) => document.dispatchEvent(new CustomEvent(source ? "normal-keyboard-source" : "normal-keyboard-change", { detail: { profile } }));
const options = board => Object.fromEntries(Object.entries(KEYS).map(([option, key]) => [option, board[key]]));

export function getKeyboardSettings(profile, { preview = true } = {}) {
    const settings = options(getZone(zoneOf(profile), { preview }));
    return profile === "book" ? settings : { ...settings, visual: keyboardVisual(profile) };
}
export function keyboardSaveState(profile) {
    const { error, pending } = stateOf(profile);
    return { ready: true, error, pending: !!pending, preview: hasPreview(zoneOf(profile), SPLIT) };
}
// Book input is a manual Steno/QWERTY switch (Auto is planned later; see handoff/manual-hunt.md).
export function keyboardVisual(profile) {
    if (profile !== "book") return isEnglishActivity() ? englishInput() : "steno";
    if (runLocks.book && sources.book !== "unknown") return sources.book;
    return getZone("book.board").keyboard;
}
export function reportKeyboardSource(profile, source, locked = false) {
    if (profile !== "book") return;
    if (!["unknown", "steno", "qwerty"].includes(source)) return;
    if (sources[profile] === source && runLocks[profile] === locked) return;
    sources[profile] = source; runLocks[profile] = locked; notify(profile, true);
}
export function validateKeyboardPatch(patch) {
    const choices = { visual: ["steno", "qwerty"], mode: ["mirror", "off"], style: Object.keys(KEYBOARD_STYLES), layout: Object.keys(KEYMAPS) };
    for (const [key, value] of Object.entries(patch)) {
        if (Object.hasOwn(choices, key) ? !choices[key].includes(value) :
            ["number_row", "caps_notice"].includes(key) ? typeof value !== "boolean" :
            key === "split_distance" ? !Number.isInteger(value) || value < 0 || value > 100 : true)
            throw new TypeError(`Invalid keyboard setting: ${key}`);
    }
    return patch;
}
const toBoard = patch => Object.fromEntries(Object.entries(patch).map(([option, value]) => [KEYS[option], value]));

export async function saveKeyboardSettings(profile, patch) {
    validateKeyboardPatch(patch);
    const zone = zoneOf(profile), saved = stateOf(profile);
    if ("visual" in patch && profile !== "book") {
        // Practice's switch is English's input; drills stay on Steno.
        if (!isEnglishActivity() || Object.keys(patch).length > 1) throw new Error("Drills use the Steno board");
        saved.pending++; saved.error = "";
        try { await saveZone("activity.english", { input: patch.visual }); }
        catch (failure) { saved.error = failure.message || "Input not saved"; throw failure; }
        finally { saved.pending--; notify("normal"); }
        return;
    }
    if ("visual" in patch && runLocks.book) throw new Error("Input mode is fixed until the next run");
    if ("visual" in patch) cancelPreview(zone, [SPLIT]);
    saved.pending++; saved.error = "";
    // The store shows the patch at once, so the input policy can follow before the reply.
    const write = saveZone(zone, toBoard(patch));
    if ("visual" in patch) document.dispatchEvent(new CustomEvent("book-input-policy-change"));
    try {
        await write;
        if (saved.failed) { for (const key of Object.keys(patch)) delete saved.failed[key]; if (!Object.keys(saved.failed).length) saved.failed = null; }
    } catch (failure) {
        saved.failed = { ...saved.failed, ...patch };
        saved.error = failure.message || "Keyboard settings not saved";
        throw failure;
    } finally { saved.pending--; notify(profile === "book" ? "book" : "normal"); }
}
// Saves what failed before, and a split preview still open.
export async function retryKeyboardSettings(profile) {
    const zone = zoneOf(profile), saved = stateOf(profile);
    const patch = { ...saved.failed, ...(hasPreview(zone, SPLIT) ? { split_distance: getKeyboardSettings(profile).split_distance } : {}) };
    saved.failed = null;
    if (Object.keys(patch).length) return saveKeyboardSettings(profile, patch);
}
registerCloseFlush(() => Promise.all(["normal", "book"].map(profile => stateOf(profile).failed ? retryKeyboardSettings(profile) : undefined)));

// Only the drag preview is transient: commit once on change/close, or cancel on Escape/blur.
export function previewKeyboardSplit(profile, value) {
    validateKeyboardPatch({ split_distance: value });
    previewZone(zoneOf(profile), { [SPLIT]: value });
}
export function cancelKeyboardPreview(profile) {
    cancelPreview(zoneOf(profile), [SPLIT]);
}

if (typeof document !== "undefined") document.addEventListener("settings-change", event => {
    if (event.detail.zone === "book.board") notify("book");
    if (["practice.board", "app.startup", "activity.english"].includes(event.detail.zone)) notify("normal");
});
