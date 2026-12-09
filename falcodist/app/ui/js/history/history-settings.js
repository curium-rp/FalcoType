// History settings: one float panel, the same 280px float as the topbar's
// settings menus. It opens from the History header and from Lesson > History
// settings…, over History or the lesson. Everything here is the app.history
// zone: the save rules (English and Book), the stopped-run cut-off (every
// activity), Drill visibility and Drill details.
import { fetchJSON } from "../core/api.js";
import { renderIcons, showToast } from "../core/ui.js";
import { getZone, loadZone, previewZone, saveZone, zoneLimits } from "../core/settings-zones.js";

const ZONE = "app.history";
const el = id => document.getElementById(id);
let anchor = null;

// Only a trigger that owns this panel (the History header button) tracks
// aria-expanded; the Lesson menu title only places it.
const expand = (trigger, open) => { if (trigger?.getAttribute("aria-controls") === "historySettingsMenu") trigger.setAttribute("aria-expanded", String(open)); };
const offText = (value, unit) => Number(value) > 0 ? `${value}${unit}` : "Off";

function panelHTML() {
    const limits = zoneLimits(ZONE);
    return `
      <div class="typo-float-header"><span class="typo-label mb-0">History settings</span></div>
      <div class="typo-float-body custom-scrollbar space-y-2.5">
        <div class="history-settings-section">
          <span class="typo-label">Save rules · English &amp; Book</span>
          <p class="history-settings-note">A run under a rule shows its result but is not saved. Drill runs always save.</p>
        </div>
        <div class="typo-row">
          <label class="typo-label" for="historyMinWpm"><span>Minimum WPM</span><span class="history-settings-value" id="historyMinWpmVal"></span></label>
          <input type="range" id="historyMinWpm" min="${limits.min_wpm?.min ?? 0}" max="${limits.min_wpm?.max ?? 150}" step="1" data-history-rule="min_wpm" data-unit=" WPM"
            class="w-full h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-blue-600">
        </div>
        <div class="typo-row">
          <label class="typo-label" for="historyMinAccuracy"><span>Minimum accuracy</span><span class="history-settings-value" id="historyMinAccuracyVal"></span></label>
          <input type="range" id="historyMinAccuracy" min="${limits.min_accuracy?.min ?? 0}" max="${limits.min_accuracy?.max ?? 100}" step="1" data-history-rule="min_accuracy" data-unit="%"
            class="w-full h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-blue-600">
        </div>
        <div class="history-settings-section history-settings-divided">
          <span class="typo-label history-settings-heading">Stopped runs
            <button type="button" id="historyStopHelp" class="history-settings-help" aria-expanded="false" aria-controls="historyStopNote"
              aria-label="What does this do?" title="What does this do?">?</button></span>
          <p class="history-settings-note" id="historyStopNote" hidden>Esc or Ctrl+R before a run reaches its target (and Book's
            Ctrl+Enter on a time or chunk target) stops it. A run stopped after this much active time saves by itself, and History
            shows its unreached target in red. A shorter one is not saved and counts as an unfinished attempt.</p>
        </div>
        <div class="typo-row">
          <label class="typo-label" for="historyStopSave"><span>Save stopped runs after</span><span class="history-settings-value" id="historyStopSaveVal"></span></label>
          <input type="range" id="historyStopSave" min="${limits.stop_save_minutes?.min ?? 2}" max="${limits.stop_save_minutes?.max ?? 20}" step="1" data-history-rule="stop_save_minutes" data-unit=" min"
            class="w-full h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-blue-600">
        </div>
        <div class="history-settings-section history-settings-divided"><span class="typo-label">Drill</span></div>
        <div class="typo-switch-row">
          <span class="typo-label" id="historyShowDrillLabel">Show Drill runs in History</span>
          <button type="button" id="historyShowDrill" class="typo-switch" role="switch" aria-checked="true" aria-labelledby="historyShowDrillLabel"></button>
        </div>
        <div class="typo-switch-row" title="Drill runs only: the graph, mistake details and replay. English and Book save summaries only. The summary stays when details expire.">
          <span class="typo-label" id="historySaveRecordingsLabel">Save graph and replay</span>
          <button type="button" id="historySaveRecordings" class="typo-switch" role="switch" aria-checked="false" aria-labelledby="historySaveRecordingsLabel"></button>
        </div>
        <div class="typo-switch-row">
          <label class="typo-label" for="historyRetention">Keep details for</label>
          <select id="historyRetention" class="history-settings-select">
            <option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option>
          </select>
        </div>
        <div class="history-settings-storage">
          <span id="historyStorage">--</span>
          <button id="historyClearRecordings" class="practice-bar-btn" type="button"><i data-lucide="trash-2"></i> Clear details</button>
        </div>
      </div>`;
}

function mount() {
    if (el("historySettingsMenu")) return el("historySettingsMenu");
    const menu = document.createElement("div");
    menu.id = "historySettingsMenu";
    menu.className = "typo-float-menu history-settings-menu";
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "History settings");
    menu.setAttribute("aria-hidden", "true");
    menu.innerHTML = panelHTML();
    document.body.append(menu);
    for (const slider of menu.querySelectorAll("[data-history-rule]")) {
        const key = slider.dataset.historyRule;
        // Preview while dragging, save on release.
        slider.addEventListener("input", () => { previewZone(ZONE, { [key]: Number(slider.value) }); paintValues(); });
        slider.addEventListener("change", () => save({ [key]: Number(slider.value) }));
    }
    el("historyStopHelp").addEventListener("click", () => {
        const note = el("historyStopNote"), open = note.hidden;
        note.hidden = !open; el("historyStopHelp").setAttribute("aria-expanded", String(open));
    });
    el("historyShowDrill").addEventListener("click", () => save({ show_drill: !getZone(ZONE).show_drill }));
    el("historySaveRecordings").addEventListener("click", () => save({ save_recordings: !getZone(ZONE).save_recordings }));
    el("historyRetention").addEventListener("change", event => save({ retention_days: Number(event.target.value) }));
    el("historyClearRecordings").addEventListener("click", async () => {
        if (!window.confirm("Delete all saved graphs, mistake details and replays? Session summaries will remain.")) return;
        try {
            await fetchJSON("/api/practice/history/recordings", { method: "DELETE" });
            document.dispatchEvent(new CustomEvent("history-recordings-cleared"));
            await paintStorage();
        } catch (err) { showToast(err.message || "Could not clear details", "error"); }
    });
    // Esc closes this panel before anything under it (History closes on Esc too).
    document.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !isHistorySettingsOpen()) return;
        event.preventDefault(); event.stopImmediatePropagation();
        closeHistorySettings(true);
    }, true);
    document.addEventListener("pointerdown", event => {
        if (!isHistorySettingsOpen() || menu.contains(event.target) || anchor?.contains(event.target)) return;
        closeHistorySettings();
    }, true);
    document.addEventListener("settings-change", event => { if (event.detail?.zone === ZONE && isHistorySettingsOpen()) paint(); });
    window.addEventListener("resize", () => { if (isHistorySettingsOpen()) position(); });
    document.addEventListener("settings-palette-open", () => closeHistorySettings());
    renderIcons();
    return menu;
}

async function save(patch) {
    try { await saveZone(ZONE, patch); }
    catch (err) { showToast(err.message || "Could not save History settings", "error"); }
    finally { paint(); }
}

function paintValues() {
    for (const slider of el("historySettingsMenu").querySelectorAll("[data-history-rule]")) {
        el(`${slider.id}Val`).textContent = offText(slider.value, slider.dataset.unit);
    }
}

function paint() {
    const values = getZone(ZONE);
    el("historyMinWpm").value = String(values.min_wpm);
    el("historyMinAccuracy").value = String(values.min_accuracy);
    el("historyStopSave").value = String(values.stop_save_minutes);
    paintValues();
    for (const [id, on] of [["historyShowDrill", values.show_drill], ["historySaveRecordings", values.save_recordings]]) {
        el(id).classList.toggle("on", !!on); el(id).setAttribute("aria-checked", String(!!on));
    }
    el("historyRetention").value = String(values.retention_days);
    el("historyRetention").disabled = !values.save_recordings;
}

// Only Steno history keeps Drill details.
async function paintStorage() {
    try {
        const storage = await fetchJSON("/api/practice/history/storage?kind=steno");
        el("historyStorage").textContent = `${storage.recordings} ${storage.recordings === 1 ? "replay" : "replays"} · ${(storage.recording_bytes / 1048576).toFixed(2)} MiB`;
    } catch { el("historyStorage").textContent = "Storage unavailable"; }
}

function position() {
    const menu = el("historySettingsMenu"), rect = anchor?.getBoundingClientRect();
    if (!menu || !rect) return;
    const pad = 8;
    // Start at the trigger's left edge; a trigger near the right edge ends the panel at its right edge.
    const width = menu.offsetWidth, left = rect.left + width > window.innerWidth - pad ? rect.right - width : rect.left;
    menu.style.left = `${Math.max(pad, Math.min(left, window.innerWidth - width - pad))}px`;
    menu.style.top = `${Math.max(pad, Math.min(rect.bottom + 4, window.innerHeight - menu.offsetHeight - pad))}px`;
}

export function isHistorySettingsOpen() { return !!el("historySettingsMenu")?.classList.contains("open"); }

/** Open under a trigger; the same trigger again closes it. */
export async function toggleHistorySettings(trigger) {
    if (isHistorySettingsOpen() && anchor === trigger) { closeHistorySettings(); return; }
    const menu = mount();
    expand(anchor, false);
    anchor = trigger;
    expand(anchor, true);
    await loadZone(ZONE).catch(() => null);
    paint();
    menu.classList.add("open");
    menu.setAttribute("aria-hidden", "false");
    position();
    el("historyMinWpm").focus({ preventScroll: true });
    paintStorage();
}

export function closeHistorySettings(restoreFocus = false) {
    const menu = el("historySettingsMenu");
    if (!menu?.classList.contains("open")) return;
    menu.classList.remove("open");
    menu.setAttribute("aria-hidden", "true");
    expand(anchor, false);
    if (restoreFocus && anchor?.isConnected && anchor.offsetParent) anchor.focus({ preventScroll: true });
    anchor = null;
}
