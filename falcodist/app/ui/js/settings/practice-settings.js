import { toggleSettingsDrawer, renderIcons, showToast } from "../core/ui.js";
import { state } from "../core/state.js";
import { getZone, saveZone, zoneDefaults } from "../core/settings-zones.js";

// Controls marked data-setting="<zone>.<key>" read and write that setting: both
// mode drawers (practice.drawer, book.drawer) and the topbar Crop menu's word
// display (practice.display). Buttons carry data-setting-value; a boolean is "on"/"off".
// Selects save their value.
function target(el) {
  const path = el.dataset.setting;
  const dot = path.lastIndexOf(".");
  return [path.slice(0, dot), path.slice(dot + 1)];
}

function shown(value) {
  return typeof value === "boolean" ? (value ? "on" : "off") : String(value);
}

function syncSettingControls() {
  for (const el of document.querySelectorAll("[data-setting]")) {
    const [zone, key] = target(el);
    const value = getZone(zone)[key];
    if (el.tagName === "BUTTON") el.setAttribute("aria-pressed", String(el.dataset.settingValue === shown(value)));
    else el.value = String(value);
  }
  document.getElementById("lessonVoiceSettings")?.classList.toggle("hidden", !getZone("practice.drawer").speak);
}

function controlValue(el, zone, key) {
  if (el.tagName === "BUTTON") {
    return typeof zoneDefaults(zone)[key] === "boolean" ? el.dataset.settingValue === "on" : el.dataset.settingValue;
  }
  return el.value;
}

function onControl(el) {
  const [zone, key] = target(el);
  const value = controlValue(el, zone, key);
  if (value === undefined || getZone(zone)[key] === value) return;
  saveZone(zone, { [key]: value }).catch(error => {
    console.warn("[Settings] Save failed:", error);
    showToast(error.message || "Could not save the setting", "error");
  });
}

export function setPracticeTotalWords(count) {
  const totalEl = document.getElementById("lessonTotalWords");
  if (totalEl) totalEl.textContent = String(count);
}

function renderHideSettingsLabel() {
  const drawer = document.getElementById("practiceSettingsDrawer");
  const open = !!drawer?.classList.contains("open");
  if (drawer) { drawer.inert = !open; drawer.setAttribute("aria-hidden", String(!open)); }
  const btn = document.getElementById("practiceHideSettings");
  if (!btn) return;
  btn.textContent = open ? "Hide settings" : "Show settings";
  btn.setAttribute("aria-expanded", open ? "true" : "false");
}

export function initPracticeSettings() {
  syncSettingControls();
  if (!document.body.dataset.settingControlsWired) {
    document.body.dataset.settingControlsWired = "1";
    document.addEventListener("settings-change", syncSettingControls);
    document.addEventListener("click", (e) => {
      const button = e.target.closest?.("button[data-setting]");
      if (button && !button.disabled) onControl(button);
    });
    document.addEventListener("change", (e) => {
      const el = e.target.closest?.("select[data-setting]");
      if (el) onControl(el);
    });
  }

  const openBtn = document.getElementById("practiceSettingsBtn");
  const closeBtn = document.getElementById("closePracticeSettingsBtn");
  const practiceDrawer = document.getElementById("practiceSettingsDrawer");
  const hideBtn = document.getElementById("practiceHideSettings");
  if (openBtn && !openBtn.dataset.wired) {
    openBtn.dataset.wired = "1";
    openBtn.onclick = () => {
      const drawer = state.bookPractice ? document.getElementById("bookServerDrawer") : practiceDrawer;
      if (!drawer) return;
      drawer.settingsOpener = openBtn;
      toggleSettingsDrawer(drawer, true);
      document.getElementById(state.bookPractice ? "closeBookServerBtn" : "closePracticeSettingsBtn")?.focus();
    };
  }
  if (closeBtn && !closeBtn.dataset.wired) {
    closeBtn.dataset.wired = "1";
    closeBtn.onclick = () => {
      toggleSettingsDrawer("practiceSettingsDrawer", false);
      (practiceDrawer?.settingsOpener || openBtn)?.focus();
    };
    practiceDrawer?.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault(); event.stopPropagation(); closeBtn.click();
    });
  }
  if (hideBtn && !hideBtn.dataset.wired) {
    hideBtn.dataset.wired = "1";
    hideBtn.onclick = () => {
      const open = !document.getElementById("practiceSettingsDrawer")?.classList.contains("open");
      toggleSettingsDrawer("practiceSettingsDrawer", open);
    };
  }
  if (!document.body.dataset.hideSettingsWired) {
    document.body.dataset.hideSettingsWired = "1";
    document.addEventListener("settings-drawer-change", renderHideSettingsLabel);
  }
  renderHideSettingsLabel();

  const openVoice = document.getElementById("lessonOpenVoiceDrawer");
  if (openVoice && !openVoice.dataset.wired) {
    openVoice.dataset.wired = "1";
    openVoice.onclick = () => toggleSettingsDrawer("voiceSettingsDrawer", true);
  }

  renderIcons();
}
