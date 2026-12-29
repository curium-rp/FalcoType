import * as stenoViews from "../steno/tape.js";
import { STENO_HEADER, LEFT_COLS, VOWEL_COLS, RIGHT_COLS, handParts, strokeColIndices } from "../steno/stroke.js";
export { STENO_HEADER, LEFT_COLS, VOWEL_COLS, RIGHT_COLS, handParts, strokeColIndices } from "../steno/stroke.js";
import { getZone, saveZone } from "../core/settings-zones.js";
import { hasRawStenoStream } from "../steno-app/steno-engine.js";
import { state } from "../core/state.js";

// The tape's look is app.tape (both modes); Practice's on/off and position are
// practice.tape. Book draws its own tape (book-overlays.js) with the same look.
const MAX_ENTRIES = 40;

let lines = [];
let initialized = false;
let drag = null;
let popupInvoker = null;
// Book anchors the shared popup to its own tape, which has its own Clear and focus target.
let popupOwner = null;
let lastWheelTime = -Infinity;
// Rejected saves per zone ({zone: patch}), for the Retry buttons.
let failed = null;

const look = () => getZone("app.tape");
const place = () => getZone("practice.tape");

/** Save tape settings: zone "app.tape" (look) or "practice.tape" (on/off, position). */
export function saveTape(zone, patch) {
    return saveZone(zone, patch).then(() => {
        if (failed?.[zone]) {
            for (const key of Object.keys(patch)) delete failed[zone][key];
            if (!Object.keys(failed[zone]).length) delete failed[zone];
            if (!Object.keys(failed).length) failed = null;
        }
        setSaveFailure(!!failed);
        return true;
    }).catch((err) => {
        failed = { ...failed, [zone]: { ...failed?.[zone], ...patch } };
        setSaveFailure(true);
        console.warn("[PaperTape] Settings save failed:", err);
        return false;
    });
}

function setSaveFailure(isFailed) {
    for (const id of ["paperTapeSaveError", "paperTapeQuickSaveError", "paperTapeFloatingSaveError"]) {
        document.getElementById(id)?.classList.toggle("hidden", !isFailed);
    }
    if (!drag) loadPosition();
    positionQuickSettings();
}
function inAppMode() {
    const stage = document.getElementById("practiceStage");
    if (!stage || stage.classList.contains("hidden")) return false;
    const custom = document.getElementById("customLessonPage");
    if (custom && !custom.classList.contains("hidden")) return false;
    return hasRawStenoStream();
}

export function addTapeLine({ outline, word = "", isMiss = false, isPartial = false, isUndo = false, noop = false, seq = 0, expected = "",
    tape = null, absorbed = [], joined = "" }) {
    const stroke = String(outline || "").trim();
    if (!stroke) return;

    if (isUndo) {
        if (!noop) {
            // Strike-through the undone line on the paper tape instead of deleting it.
            // Prefer matching the translator's sequence when known so locked words are untouched.
            let target = -1;
            if (seq) {
                for (let i = lines.length - 1; i >= 0; i--) {
                    if (!lines[i].isUndo && !lines[i].isUndone && lines[i].seq === seq) { target = i; break; }
                }
            }
            if (target < 0) {
                for (let i = lines.length - 1; i >= 0; i--) {
                    if (!lines[i].isUndo && !lines[i].isUndone) { target = i; break; }
                }
            }
            if (target >= 0) lines[target].isUndone = true;
            // Lines the undone translation had absorbed stand on their own again.
            if (seq) {
                for (const line of lines) if (line.joinedSeq === seq) { delete line.joined; delete line.joinedSeq; }
                // So do strokes the undone one had handed to the next word: misses of their own word.
                for (const line of lines) if (line.missed?.by === seq) {
                    const { by, ...grade } = line.missed;
                    Object.assign(line, grade); delete line.missed;
                }
            }
        }
        lines.push({
            seq,
            outline: "*",
            word: "*",
            isMiss: false,
            isUndo: true,
            isUndone: false,
            expected: "*",
        });
    } else {
        // Each stroke shows its own entry: what it wrote, then what it did ("no sp · cap").
        const into = String(joined || word || "").trim();
        for (const line of lines) if (seq && into && absorbed.includes(line.seq) && line.seq !== seq) { line.joined = into; line.joinedSeq = seq; }
        lines.push({
            seq,
            outline: stroke,
            word: tape ? tape.text : String(word || "").trim(),
            tags: tape?.tags || [],
            title: tape?.title || "",
            attach: tape?.attach || "",
            isMiss: Boolean(isMiss),
            isPartial: Boolean(isMiss && isPartial),
            isUndo: false,
            isUndone: false,
            expected: String(expected || "").trim(),
        });
    }

    if (lines.length > MAX_ENTRIES) {
        lines = lines.slice(-MAX_ENTRIES);
    }
    paintTape();
}

/** Strokes first graded a miss of one word that the next word took (Skip words): they
 * take its grade, until the stroke `by` that took them is undone. */
export function reassignTapeLines(seqs, parts, by) {
    let step = 0;
    for (const line of lines) {
        if (line.isUndo || line.isUndone || !seqs.has(line.seq)) continue;
        Object.assign(line, { missed: { by, expected: line.expected, isMiss: line.isMiss, isPartial: line.isPartial },
            expected: parts[step++] || "", isMiss: false, isPartial: false });
    }
}

export function clearTape() {
    lines = [];
    paintTape();
}

export function suspendTape() {
    const saved = lines;
    clearTape();
    return () => { lines = saved; paintTape(); };
}

export function paintTape() {
    const panel = document.getElementById("paperTape");
    const list = document.getElementById("paperTapeLines");
    const title = document.getElementById("paperTapeHead");
    if (!panel || !list) return;
    const settings = look();
    const show = inAppMode() && place().shown;
    panel.classList.toggle("hidden", !show);
    if (!show && !popupOwner) closeTapeQuickSettings();
    panel.classList.toggle("has-words", settings.show_word);
    panel.style.setProperty("--tape-scale", String(settings.size_percent / 100));
    if (title) title.textContent = STENO_HEADER;
    list.replaceChildren();
    const rows = lines.flatMap((line) => {
        const strokes = String(line.outline || "").split("/").filter(Boolean);
        const expectedStrokes = String(line.expected || "").split("/").filter(Boolean);
        return strokes.map((stroke, index) => ({
            line, stroke,
            expectedPart: expectedStrokes[index] || expectedStrokes[0] || "",
            showWord: index === strokes.length - 1,
        }));
    });
    rows.slice(-settings.visible_lines).forEach(({ line, stroke, expectedPart, showWord }) => {
        const row = stenoViews.createTapeRow({ ...line, outline: stroke, expected: expectedPart },
            { document, showWord: settings.show_word && showWord });
        list.append(row);
    });
    if (show && title) {
        panel.style.setProperty("--tape-word-space", `${Math.max(0, window.innerWidth - title.getBoundingClientRect().width - 74)}px`);
    }
    if (!drag) loadPosition();
    list.scrollTop = list.scrollHeight;
    positionQuickSettings();
}

function loadPosition() {
    const panel = document.getElementById("paperTape");
    if (!panel) return;
    const settings = place();
    panel.style.left = Number.isFinite(settings.x) ? `${settings.x}px` : "";
    panel.style.right = Number.isFinite(settings.x) ? "auto" : "";
    panel.style.top = Number.isFinite(settings.y) ? `${settings.y}px` : "";
    clampTapePosition();
}

/** Rightmost left edge for a tape: it may slide off the right side of the window,
 * but its header stays on screen up to the -Z key, so the word column can hide
 * while the keys never do. @param {HTMLElement} panel @param {HTMLElement | null} head */
export function maxTapeLeft(panel, head) {
    const box = panel.getBoundingClientRect();
    let keep = box.width;
    if (head?.textContent) {
        const range = document.createRange();
        range.selectNodeContents(head);
        keep = Math.min(keep, range.getBoundingClientRect().right - box.left);
    }
    return window.innerWidth - keep - 8;
}

function clampTapePosition(x, y) {
    const panel = document.getElementById("paperTape");
    if (!panel || panel.classList.contains("hidden")) return;
    const box = panel.getBoundingClientRect();
    const left = Math.max(8, Math.min(x ?? box.left, maxTapeLeft(panel, document.getElementById("paperTapeHead"))));
    const top = Math.max(8, Math.min(y ?? box.top, window.innerHeight - box.height - 8));
    if (x != null || left !== box.left) {
        panel.style.left = `${left}px`;
        panel.style.right = "auto";
    }
    if (y != null || top !== box.top) panel.style.top = `${top}px`;
}

function wireDrag() {
    const panel = document.getElementById("paperTape");
    const handle = document.getElementById("paperTapeHead");
    if (!panel || !handle || handle.dataset.wired) return;
    handle.dataset.wired = "1";
    handle.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        closeTapeQuickSettings();
        const box = panel.getBoundingClientRect();
        drag = { dx: event.clientX - box.left, dy: event.clientY - box.top, pointerId: event.pointerId };
        handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointermove", (event) => {
        if (!drag || event.pointerId !== drag.pointerId) return;
        clampTapePosition(event.clientX - drag.dx, event.clientY - drag.dy);
    });
    const finishDrag = (event) => {
        if (!drag || event.pointerId !== drag.pointerId) return;
        drag = null;
        if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
        const box = panel.getBoundingClientRect();
        saveTape("practice.tape", { x: box.left, y: box.top });
    };
    handle.addEventListener("pointerup", finishDrag);
    handle.addEventListener("pointercancel", finishDrag);
    handle.addEventListener("lostpointercapture", finishDrag);
}

function quickSettingsOpen() {
    const popup = document.getElementById("paperTapeQuickSettings");
    return !!popup && !popup.classList.contains("hidden");
}

export function closeTapeQuickSettings(restoreFocus = false) {
    const wasOpen = quickSettingsOpen();
    document.getElementById("paperTapeQuickSettings")?.classList.add("hidden");
    popupInvoker?.setAttribute("aria-expanded", "false");
    const focusTarget = popupOwner?.returnFocus || popupInvoker;
    if (wasOpen && restoreFocus && focusTarget?.isConnected) focusTarget.focus({ preventScroll: true });
    popupInvoker = null;
    popupOwner = null;
}

export function positionQuickSettings() {
    if (!quickSettingsOpen()) return;
    const popup = document.getElementById("paperTapeQuickSettings");
    const panel = popupOwner?.anchor || document.getElementById("paperTape");
    if (!panel || panel.hidden || panel.classList.contains("hidden")) return closeTapeQuickSettings();
    const tapeBox = panel.getBoundingClientRect();
    const box = popup.getBoundingClientRect();
    let left = tapeBox.right + 8;
    if (left + box.width > window.innerWidth - 8) left = tapeBox.left - box.width - 8;
    popup.style.left = `${Math.max(8, Math.min(left, window.innerWidth - box.width - 8))}px`;
    popup.style.top = `${Math.max(8, Math.min(tapeBox.top, window.innerHeight - box.height - 8))}px`;
}

function openQuickSettings(invoker, owner = null) {
    const popup = document.getElementById("paperTapeQuickSettings");
    if (!popup || !owner && document.getElementById("paperTape")?.classList.contains("hidden")) return;
    popupInvoker = invoker || document.getElementById("paperTapeSettingsButton");
    popupOwner = owner;
    popup.classList.remove("hidden");
    popupInvoker?.setAttribute("aria-expanded", "true");
    syncQuickSettings();
    positionQuickSettings();
    document.getElementById("paperTapeQuickSize")?.focus({ preventScroll: true });
}

/** @param {HTMLElement} invoker @param {{anchor: HTMLElement, returnFocus?: HTMLElement, clear: () => void}} owner */
export function toggleTapeQuickSettings(invoker, owner) {
    if (quickSettingsOpen()) closeTapeQuickSettings(true);
    else openQuickSettings(invoker, owner);
}

function syncQuickSettings() {
    const settings = look();
    for (const [id, key] of [["paperTapeSizePercent", "size_percent"], ["paperTapeVisibleLines", "visible_lines"]]) {
        const input = document.getElementById(id);
        if (input) { input.value = String(settings[key]); input.removeAttribute("aria-invalid"); }
    }
    for (const id of ["tapeShowWordToggle", "paperTapeQuickShowWord"]) {
        const input = document.getElementById(id);
        if (input) input.checked = settings.show_word;
    }
    const toggle = document.getElementById("paperTapeToggle");
    if (toggle) toggle.checked = state.bookPractice ? getZone("book.tape").shown : place().shown;
    const size = document.getElementById("paperTapeQuickSize");
    size?.setAttribute("aria-valuenow", String(settings.size_percent));
    size?.setAttribute("aria-valuetext", `${settings.size_percent}%`);
    const value = document.getElementById("paperTapeQuickSizeValue");
    if (value) value.textContent = `${settings.size_percent}%`;
    const lineValue = document.getElementById("paperTapeQuickLineValue");
    if (lineValue) lineValue.textContent = `${settings.visible_lines}${[3, 5, 10, 30].includes(settings.visible_lines) ? "" : " (custom)"}`;
    document.querySelectorAll("[data-tape-lines]").forEach((button) => {
        button.setAttribute("aria-pressed", String(Number(button.dataset.tapeLines) === settings.visible_lines));
    });
}

function adjustSize(direction) {
    const current = look().size_percent;
    const value = Math.max(75, Math.min(200, current + direction * 5));
    if (value !== current) saveTape("app.tape", { size_percent: value });
}

function onSizeWheel(event) {
    if (event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY) || drag) return;
    event.preventDefault();
    event.stopPropagation();
    const now = performance.now();
    if (now - lastWheelTime < 50) return;
    lastWheelTime = now;
    adjustSize(event.deltaY < 0 ? 1 : -1);
}

function wireTapeControls() {
    for (const [id, key] of [["paperTapeSizePercent", "size_percent"], ["paperTapeVisibleLines", "visible_lines"]]) {
        const input = document.getElementById(id);
        if (!input) continue;
        const valid = () => input.value.trim() !== "" && input.validity.valid && Number.isInteger(input.valueAsNumber);
        const commit = () => {
            if (!valid()) { input.setAttribute("aria-invalid", "true"); return; }
            input.removeAttribute("aria-invalid");
            if (input.valueAsNumber !== look()[key]) saveTape("app.tape", { [key]: input.valueAsNumber });
        };
        input.addEventListener("change", commit);
        input.addEventListener("keydown", (event) => {
            if (event.key === "Enter") {
                event.preventDefault(); event.stopPropagation();
                commit();
            }
        });
        input.addEventListener("blur", () => {
            if (!valid()) { input.value = String(look()[key]); input.removeAttribute("aria-invalid"); }
        });
    }
    // On/off and position are per mode (practice.tape, book.tape); the look is shared.
    const modeTape = () => state.bookPractice ? "book.tape" : "practice.tape";
    document.getElementById("paperTapeToggle")?.addEventListener("change", (event) => saveTape(modeTape(), { shown: event.target.checked }));
    for (const id of ["tapeShowWordToggle", "paperTapeQuickShowWord"]) {
        document.getElementById(id)?.addEventListener("change", (event) => saveTape("app.tape", { show_word: event.target.checked }));
    }
    document.getElementById("paperTapeReset")?.addEventListener("click", () => {
        saveTape("app.tape", { size_percent: 100 });
        saveTape(modeTape(), { x: null, y: null });
    });
    document.getElementById("paperTapeQuickReset")?.addEventListener("click", () => saveTape("app.tape", { size_percent: 100 }));
    document.getElementById("paperTapeQuickClear")?.addEventListener("click", () => { if (popupOwner) popupOwner.clear(); else clearTape(); });
    for (const id of ["paperTapeRetry", "paperTapeQuickRetry", "paperTapeFloatingRetry"]) {
        document.getElementById(id)?.addEventListener("click", () => {
            const all = failed;
            failed = null;
            for (const [zone, patch] of Object.entries(all || {})) saveTape(zone, patch);
        });
    }
    document.querySelectorAll("[data-tape-lines]").forEach((button) => {
        button.addEventListener("click", () => saveTape("app.tape", { visible_lines: Number(button.dataset.tapeLines) }));
    });
    const button = document.getElementById("paperTapeSettingsButton");
    button?.addEventListener("click", () => quickSettingsOpen() ? closeTapeQuickSettings(true) : openQuickSettings(button));
    document.getElementById("paperTape")?.addEventListener("contextmenu", (event) => {
        event.preventDefault(); event.stopPropagation(); openQuickSettings(button);
    });
    document.getElementById("paperTapeQuickClose")?.addEventListener("click", () => closeTapeQuickSettings(true));
    document.getElementById("paperTapeMoreSettings")?.addEventListener("click", () => {
        closeTapeQuickSettings();
        document.dispatchEvent(new CustomEvent("paper-tape-open-settings"));
    });
    for (const id of ["paperTapeHead", "paperTapeQuickSize"]) {
        document.getElementById(id)?.addEventListener("wheel", onSizeWheel, { passive: false });
    }
    document.getElementById("paperTapeQuickSize")?.addEventListener("keydown", (event) => {
        if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        adjustSize(["ArrowUp", "ArrowRight"].includes(event.key) ? 1 : -1);
    });
    document.addEventListener("pointerdown", (event) => {
        if (quickSettingsOpen() && !event.target.closest("#paperTapeQuickSettings, #paperTapeSettingsButton, #bookTapeSettingsButton")) closeTapeQuickSettings();
    });
    window.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || !quickSettingsOpen()) return;
        event.preventDefault(); event.stopImmediatePropagation(); closeTapeQuickSettings(true);
    }, true);
    window.addEventListener("resize", () => { paintTape(); });
    document.addEventListener("settings-palette-open", () => closeTapeQuickSettings());
    // Some practice routes hide the tape directly rather than calling paintTape().
    const panel = document.getElementById("paperTape");
    if (panel) new MutationObserver(() => {
        if (panel.classList.contains("hidden") && !popupOwner) closeTapeQuickSettings();
    }).observe(panel, { attributes: true, attributeFilter: ["class"] });
}

export function initPaperTape() {
    if (initialized) return;
    initialized = true;
    wireDrag();
    wireTapeControls();
    document.addEventListener("settings-change", (event) => {
        if (!["app.tape", "practice.tape", "book.tape"].includes(event.detail.zone)) return;
        paintTape();
        syncQuickSettings();
    });
    document.addEventListener("book-practice-change", syncQuickSettings);
    document.addEventListener("steno-engine-mode-changed", () => {
        paintTape();
        document.getElementById("inAppTapeSettings")?.classList.remove("hidden");
    });
    document.addEventListener("steno-link-status", () => {
        paintTape();
    });
    loadPosition();
    syncQuickSettings();
    paintTape();
}