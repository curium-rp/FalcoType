// Shared drawer rows go in before anything wires help buttons or setting controls.
import "./settings/editing-rows.js";
import { state, applyDocumentUiLang } from "./core/state.js";
import { fetchJSON } from "./core/api.js";
import { loadStartup, warmTypingStartup } from "./core/startup.js";
import { loadAllZones, reloadZones, getZone, saveZone } from "./core/settings-zones.js";
import {
  renderIcons,
  showToast,
  initToast,
  updateTranslations,
  toggleSettingsDrawer,
  closeAllDrawers,
} from "./core/ui.js";
import { focusTypingInput, isElementVisible, shouldGuardStageButtonKey } from "./core/overlays.js";
import { updateEngineStatusUI, openModelManagerModal } from "./reader/downloader.js";
import "./reader/language-packs.js";
import { renderPracticeLibrary } from "./practice/curriculum.js";
import { loadVoices, invalidatePromptCache, hasVoiceList, syncVoiceSelect } from "./reader/tts.js";
import { initThemeSystem } from "./core/themes.js";
import { initTopBar } from "./shell/topbar.js";
import { initSidebar, closeSidebarMiniPopups, toggleSidebarMiniPopup } from "./shell/sidebar.js";
import { showUpdateNotice } from "./shell/update-notice.js";
import { initBookServerDrawer } from "./book/book-server.js";
import { initNativeDrop } from "./shell/native-drop.js";
import { initBookPractice } from "./book/book-practice.js";
import { initBookPracticeBars } from "./book/book-practice-bars.js";
import { initResizeBorders } from "./core/resize.js";
import { initTypography } from "./settings/typography.js";
import { initLayoutHooks } from "./settings/reader-layout.js";
import { mountHistoryUI } from "./history/history.js";
import { initShortcuts } from "./shortcuts.js";
import { initVoiceBlending } from "./localreader/blending.js";
import { initPractice } from "./practice/practice.js";
import { warmPracticeCaretMaps } from "./practice/run/outlines.js";
import { initStenoEngine } from "./steno-app/steno-engine.js";
import { isDictReady } from "./steno-app/steno-dict.js";
import { initPracticeBars } from "./practice/practice-bars.js";
import { initFocusNotice } from "./shared/focus-notice.js";
import { initWakeLock } from "./core/wakelock.js";
import { initLearningDrawer } from "./practice/learning/learning-drawer.js";
import { initActivityMemory, openActivityPick } from "./practice/activity-memory.js";
import { initPracticeSettings } from "./settings/practice-settings.js";
import { initSettingsPalette } from "./settings/command-palette.js";
import { initVoiceTest } from "./settings/voice-test.js";
import { initLayoutModal } from "./settings/layout-settings.js";
import { loadCustomLayout } from "./settings/customize.js";
import { initPaperTape } from "./practice/paper-tape.js";
import { initNormalKeyboard } from "./keyboard/keyboard.js";
import { flushHistoryWrites, initBookHistorySaving } from "./practice/practice-result.js";


window.state = state;
// Kokoro pause sliders, saved as app.voice pause_<key>.
const PAUSE_KEYS = ["comma", "period", "spam", "question", "exclamation", "colon", "semicolon"];
document.addEventListener("settings-close-failed", () => {
  showToast("Could not finish saving. The app is still open; please try again.", "error");
});

async function init() {
  // Every setting arrives in one request, before anything mounts.
  try { await loadAllZones(); }
  catch (error) { console.warn("[Settings] Saved settings unavailable; using defaults.", error); }
  await loadCustomLayout();
  await initThemeSystem();
  const startup = loadStartup();
  // Start restoring the saved theory & dictionary right after settings arrive,
  // before Practice or Book mounts, so the right dictionary loads once.
  void initStenoEngine();
  try {
    const settings = getZone("app.voice");
    // Rules/Ignore UI removed; keep empty arrays so TTS payloads stay defined.
    state.rules = [];
    state.ignoreList = [];
    state.engineMode = settings.engine;
    state.pauseSettings = Object.fromEntries(PAUSE_KEYS.map(key => [key, settings[`pause_${key}`]]));
    state.behaviorSettings = { N: settings.behavior_n };
    const inputN = document.getElementById("behaviorN");
    const valN = document.getElementById("behaviorNVal");
    if (inputN && valN) {
        inputN.value = state.behaviorSettings.N;
        valN.textContent = state.behaviorSettings.N;
    }
    // English is the only interface language.
    state.uiLanguage = "en";
    applyDocumentUiLang(state.uiLanguage);

    const speedRange = document.getElementById("speedRange");
    if (speedRange && settings.speed) {
      speedRange.value = settings.speed;
      const sv = document.getElementById("speedVal");
      if (sv) sv.textContent = parseFloat(settings.speed).toFixed(2);
    }
    await initTypography();
    const engineSelect = document.getElementById("engineMode");
    if (engineSelect) engineSelect.value = state.engineMode;

    PAUSE_KEYS.forEach((key) => {
      const input = document.getElementById(
        `pause${key.charAt(0).toUpperCase() + key.slice(1)}`,
      );
      const val = document.getElementById(
        `pause${key.charAt(0).toUpperCase() + key.slice(1)}Val`,
      );
      if (input && val && state.pauseSettings[key] !== undefined) {
        input.value = state.pauseSettings[key];
        val.textContent = state.pauseSettings[key];
      }
    });

    await updateTranslations(state.uiLanguage);

    const voiceSelect = document.getElementById("voiceSelect");
    if (settings.voice) {
      if (voiceSelect) {
        const opt = document.createElement("option");
        opt.value = settings.voice;
        opt.textContent = "Loading...";
        voiceSelect.appendChild(opt);
        voiceSelect.value = settings.voice;
      }
    }
  } catch (e) {
    console.error("Settings load error", e);
  }

  initLayoutHooks();

  renderIcons();
  initTopBar();
  initBookServerDrawer();
  initResizeBorders();
  mountHistoryUI();
  initBookHistorySaving();
  try { await flushHistoryWrites(); }
  catch (error) { showToast(error.message || "Could not recover unsaved summaries", "error"); }
  initVoiceBlending();
  initPracticeSettings();
  initSettingsPalette();
  initVoiceTest();
  initPracticeBars();
  initLearningDrawer();
  initPractice();
  initActivityMemory();
  await initBookPracticeBars();
  initBookPractice();
  initLayoutModal();
  initPaperTape();
  await initNormalKeyboard();
  initFocusNotice();
  initWakeLock();

  window.loadVoices = loadVoices;
  const voicesReady = loadVoices().catch((e) => console.error(e));
  try {
    await renderPracticeLibrary();
    // The activity's last pick; with none saved, nothing opens.
    const openPracticeLesson = () => openActivityPick();
    if (startup.mode !== "book" || !document.body.classList.contains("boot-book")) await openPracticeLesson();
    else {
      // Book start: Book mounts first. Practice's lesson loads behind it, so it
      // is ready before any switch (or shown if Book could not open).
      const names = ["book-practice-change", "book-practice-mode-request"];
      const afterBook = () => {
        if (document.body.classList.contains("boot-book")) return;
        for (const name of names) document.removeEventListener(name, afterBook);
        openPracticeLesson().catch(e => console.error(e));
      };
      for (const name of names) document.addEventListener(name, afterBook);
    }
  } catch (e) { console.error(e); }

  warmTypingStartup({ isDictReady, onDictReady: () => warmPracticeCaretMaps() });
  await voicesReady;

  startStatusPolling();
  initToast();
  void showUpdateNotice();
  void mountDebugTools();
}

// DEBUG in app/config.py only; the module is never fetched otherwise.
async function mountDebugTools() {
  try {
    const config = await fetchJSON("/api/debug/config");
    if (!config.enabled) return;
    (await import("./book/book-trace.js")).enableBookTrace();
    await import("./steno-app/steno-test-bot.js");
    const { mountAutopilot } = await import("./debug/autopilot.js");
    mountAutopilot({ runsDir: config.runs_dir, plover: config.plover });
  } catch (e) {
    console.warn("[Debug] Autopilot unavailable:", e);
  }
}

document.addEventListener("DOMContentLoaded", init);

initShortcuts({ closeSidebarMiniPopups });

initNativeDrop();

async function saveSettings() {
  try {
    await saveZone("app.voice", {
      speed: parseFloat(document.getElementById("speedRange").value),
      engine: state.engineMode,
      ...Object.fromEntries(PAUSE_KEYS.map(key => [`pause_${key}`, state.pauseSettings[key]])),
      behavior_n: state.behaviorSettings.N,
    });
  } catch (e) {
    console.error(e);
  }
}

const speedRange = document.getElementById("speedRange");
const speedVal = document.getElementById("speedVal");
const speedInput = document.getElementById("speedInput");
const speedValBtn = document.getElementById("speedValBtn");
const speedStepUp = document.getElementById("speedStepUp");
const speedStepDown = document.getElementById("speedStepDown");
const speedStepperBox = document.getElementById("speedStepperBox");

const updateSpeedDisplay = (val) => {
  const str = Number(val).toFixed(2);
  if (speedRange) speedRange.value = str;
  if (speedVal) speedVal.textContent = str;
  if (speedInput) speedInput.value = str;
};

if (speedRange) {
  speedRange.step = "any";
  speedRange.oninput = (e) => {
    const stepped = (Math.round(parseFloat(e.target.value) / 0.05) * 0.05).toFixed(2);
    if (speedVal) speedVal.textContent = stepped;
    if (speedInput) speedInput.value = stepped;
  };
  speedRange.onchange = (e) => {
    const stepped = (Math.round(parseFloat(e.target.value) / 0.05) * 0.05).toFixed(2);
    e.target.value = stepped;
    updateSpeedDisplay(stepped);
    invalidatePromptCache();
    saveSettings();
  };
}

const adjustSpeed = (delta) => {
  let current = parseFloat(speedRange?.value || speedVal?.textContent || 1.0);
  if (isNaN(current)) current = 1.0;
  let next = Math.round((current + delta) * 100) / 100;
  if (next < 0.5) next = 0.5;
  if (next > 3.0) next = 3.0;
  updateSpeedDisplay(next);
};

if ((speedValBtn || speedVal) && speedInput && speedRange) {
  const valDisplayTrigger = speedValBtn || speedVal;
  valDisplayTrigger.onclick = () => {
    speedInput.value = parseFloat(speedRange.value || 1.0).toFixed(2);
    valDisplayTrigger.classList.add("hidden");
    speedInput.classList.remove("hidden");
    speedInput.focus();
    speedInput.select();
  };

  const commitSpeedInput = () => {
    if (speedInput.classList.contains("hidden")) return;
    let val = parseFloat(speedInput.value);
    // Protect: lower than 0.5 or more than 3.0 snaps to 1.00
    if (isNaN(val) || val < 0.5 || val > 3.0) {
      val = 1.0;
    }
    val = Math.round(val * 100) / 100;
    updateSpeedDisplay(val);
    speedInput.classList.add("hidden");
    valDisplayTrigger.classList.remove("hidden");
    invalidatePromptCache();
    saveSettings();
  };

  speedInput.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitSpeedInput();
    } else if (e.key === "Escape") {
      e.preventDefault();
      speedInput.classList.add("hidden");
      valDisplayTrigger.classList.remove("hidden");
    }
  };

  speedInput.onblur = commitSpeedInput;
}

// Stepper controls: click, hold-to-repeat, and wheel support
let speedStepTimeout = null;
let speedStepInterval = null;

const startStepping = (delta) => {
  adjustSpeed(delta);
  speedStepTimeout = setTimeout(() => {
    speedStepInterval = setInterval(() => {
      adjustSpeed(delta);
    }, 60);
  }, 350);
};

const stopStepping = () => {
  const wasActive = speedStepTimeout || speedStepInterval;
  if (speedStepTimeout) {
    clearTimeout(speedStepTimeout);
    speedStepTimeout = null;
  }
  if (speedStepInterval) {
    clearInterval(speedStepInterval);
    speedStepInterval = null;
  }
  if (wasActive) {
    invalidatePromptCache();
    saveSettings();
  }
};

if (speedStepUp) {
  speedStepUp.addEventListener("mousedown", (e) => {
    e.preventDefault();
    startStepping(e.shiftKey ? 0.05 : 0.01);
  });
  speedStepUp.addEventListener("mouseup", stopStepping);
  speedStepUp.addEventListener("mouseleave", stopStepping);
}

if (speedStepDown) {
  speedStepDown.addEventListener("mousedown", (e) => {
    e.preventDefault();
    startStepping(e.shiftKey ? -0.05 : -0.01);
  });
  speedStepDown.addEventListener("mouseup", stopStepping);
  speedStepDown.addEventListener("mouseleave", stopStepping);
}

// Scroll wheel support on speed number box and stepper container
let speedWheelDebounce = null;
const handleSpeedWheel = (e) => {
  e.preventDefault();
  const step = e.shiftKey ? 0.05 : 0.01;
  adjustSpeed(e.deltaY < 0 ? step : -step);
  clearTimeout(speedWheelDebounce);
  speedWheelDebounce = setTimeout(() => {
    invalidatePromptCache();
    saveSettings();
  }, 300);
};

if (speedValBtn) {
  speedValBtn.addEventListener("wheel", handleSpeedWheel, { passive: false });
}
if (speedStepperBox) {
  speedStepperBox.addEventListener("wheel", handleSpeedWheel, { passive: false });
}
// A pick is saved as the profile's voice; the list then follows app.voice,
// which also puts it back if the save fails.
document.getElementById("voiceSelect").onchange = (e) => {
  const saving = saveZone("app.voice", { voice: e.target.value });
  invalidatePromptCache();
  saving.catch(err => showToast(err.message || "Could not save the voice", "error"));
};
document.addEventListener("settings-change", (e) => {
  if (e.detail?.zone === "app.voice") syncVoiceSelect();
});
const engineModeEl = document.getElementById("engineMode");
if (engineModeEl) {
  engineModeEl.onchange = async (e) => {
    const val = e.target.value;
    state.engineMode = val;
    window.isEngineReady = false;
    invalidatePromptCache(false);
    await saveSettings();
    try {
      showToast(`Switching engine to ${val.toUpperCase()}...`);
      const res = await fetchJSON('/api/system/models/select', {
        method: 'POST',
        body: JSON.stringify({ model_id: val }),
      });
      setTimeout(async () => {
        await loadVoices();
      }, 600);
    } catch (err) {
      console.error("Failed to switch engine:", err);
      showToast(err.message || "Failed to switch engine");
    }
  };
}
const setupBtn = document.getElementById("setupBtn");
if (setupBtn) {
  setupBtn.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeSidebarMiniPopups();
    openModelManagerModal();
  };
}
const modelManagerBtn = document.getElementById("modelManagerBtn");
if (modelManagerBtn) {
  modelManagerBtn.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    openModelManagerModal();
  };
}

const voiceSettingsBtn = document.getElementById("voiceSettingsBtn");
if (voiceSettingsBtn) {
  voiceSettingsBtn.onclick = () => {
    const drawer = document.getElementById("voiceSettingsDrawer");
    if (drawer) drawer.settingsOpener = voiceSettingsBtn;
    toggleSettingsDrawer("voiceSettingsDrawer", true);
  };
}
document.getElementById("closeDrawerBtn").onclick = () => toggleSettingsDrawer("voiceSettingsDrawer", false);

document.getElementById("drawerOverlay").onclick = () => closeAllDrawers();

initSidebar();

// Global guard: on the bare typing stage (no overlay, menu, or result open),
// pressing Space/Enter while a stage-chrome <button> kept focus must not click it.
window.addEventListener("keydown", (e) => {
  if (!shouldGuardStageButtonKey(e)) return;
  e.preventDefault();
  e.stopPropagation();
  document.activeElement?.blur?.();
  focusTypingInput();
}, true);

const engineStatusBtn = document.getElementById("engineStatusBtn");
const engineStatusPopup = document.getElementById("engineStatusPopup");
if (engineStatusBtn && engineStatusPopup) {
  engineStatusBtn.onclick = (e) => {
    e.stopPropagation();
    toggleSidebarMiniPopup(engineStatusPopup);
  };
}

document.addEventListener("click", (e) => {
  if (e.target.closest(".sidebar-tray-wrap, #setupArea, #engineStatusPopup, #kokoroDownloadPopup")) return;
  closeSidebarMiniPopups();
});

document.getElementById("libraryPanel").addEventListener("click", async (e) => {
  const delLesson = e.target.closest('[data-action="delete-lesson"]');
  const delGroup = e.target.closest('[data-action="delete-group"]');
  const dt = delLesson || delGroup;
  if (dt) {
    if (dt.disabled) return;
    const removingGroup = dt.dataset.action === "delete-group";
    const label = removingGroup ? dt.dataset.group : dt.dataset.lesson;
    if (!confirm(`Delete ${label}?`)) return;
    dt.disabled = true;
    dt.classList.add("opacity-50", "pointer-events-none");
    try {
      const url = removingGroup
        ? `/api/practice/groups/${encodeURIComponent(dt.dataset.group)}`
        : `/api/practice/groups/${encodeURIComponent(dt.dataset.group)}/${encodeURIComponent(dt.dataset.lesson)}`;
      await fetchJSON(url, { method: "DELETE" });
      if (
        state.practiceGroup === dt.dataset.group &&
        (removingGroup || state.practiceLesson === dt.dataset.lesson)
      ) {
        state.practiceGroup = "";
        state.practiceLesson = "";
      }
      document.dispatchEvent(new CustomEvent("practice-groups-change"));
    } catch (err) {
      console.error("Deletion failed:", err);
      dt.disabled = false;
      dt.classList.remove("opacity-50", "pointer-events-none");
    }
    return;
  }

  const lessonRow = e.target.closest('[data-action="apply-lesson"]');
  if (lessonRow) {
    document.dispatchEvent(
      new CustomEvent("practice-apply-lesson", {
        detail: { group: lessonRow.dataset.group, lesson: lessonRow.dataset.lesson },
      }),
    );
  }
});

["Comma", "Period", "Spam", "Question", "Exclamation", "Colon", "Semicolon"].forEach(
  (k) => {
    const el = document.getElementById(`pause${k}`);
    if (el) {
      el.oninput = (e) => {
        if (!state.pauseSettings) state.pauseSettings = {};
        state.pauseSettings[k.toLowerCase()] = parseInt(e.target.value);
        const valEl = document.getElementById(`pause${k}Val`);
        if (valEl) valEl.textContent = e.target.value;
      };
      el.onchange = () => {
          invalidatePromptCache();
          saveSettings();
      };
    }
  },
);

const behaviorNEl = document.getElementById("behaviorN");
if (behaviorNEl) {
    behaviorNEl.oninput = (e) => {
        if (!state.behaviorSettings) state.behaviorSettings = {};
        state.behaviorSettings.N = parseInt(e.target.value);
        const valEl = document.getElementById("behaviorNVal");
        if (valEl) valEl.textContent = e.target.value;
    };
    behaviorNEl.onchange = () => {
        invalidatePromptCache();
        saveSettings();
    };
}


// --- Setting Help Popover ---
const settingHelpPopup = document.getElementById("settingHelpPopup");
const settingHelpPopupText = document.getElementById("settingHelpPopupText");
const closeSettingHelpPopupBtn = document.getElementById("closeSettingHelpPopupBtn");

function closeSettingHelp() {
  if (settingHelpPopup) {
    settingHelpPopup.classList.add("hidden");
    delete settingHelpPopup.dataset.activeBtn;
  }
}

if (closeSettingHelpPopupBtn) {
  closeSettingHelpPopupBtn.onclick = (e) => {
    e.stopPropagation();
    closeSettingHelp();
  };
}

document.querySelectorAll(".setting-help-btn").forEach((btn) => {
  btn.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const key = btn.dataset.helpKey;
    if (!key || !settingHelpPopup || !settingHelpPopupText) return;

    let text = "";
    if (state.translations) {
      const parts = key.split(".");
      let curr = state.translations;
      for (const p of parts) {
        if (curr && typeof curr === "object") curr = curr[p];
        else { curr = null; break; }
      }
      if (typeof curr === "string") text = curr;
    }

    // Every help text lives in locales/en.json.
    if (!text) text = "No description available.";

    if (!settingHelpPopup.classList.contains("hidden") && settingHelpPopup.dataset.activeBtn === key) {
      closeSettingHelp();
      return;
    }

    settingHelpPopupText.textContent = text;
    settingHelpPopup.dataset.activeBtn = key;
    settingHelpPopup.classList.remove("hidden");

    if (window.lucide && typeof window.lucide.createIcons === "function") {
      window.lucide.createIcons();
    }

    const rect = btn.getBoundingClientRect();
    const popupWidth = settingHelpPopup.offsetWidth || 260;
    const popupHeight = settingHelpPopup.offsetHeight || 80;

    let left = rect.right - popupWidth;
    if (left < 12) left = 12;
    if (left + popupWidth > window.innerWidth - 12) left = window.innerWidth - popupWidth - 12;

    let top = rect.bottom + 6;
    if (top + popupHeight > window.innerHeight - 12) {
      top = rect.top - popupHeight - 6;
    }

    settingHelpPopup.style.left = `${left}px`;
    settingHelpPopup.style.top = `${top}px`;
  };
});

document.addEventListener("click", (e) => {
  if (settingHelpPopup && !settingHelpPopup.classList.contains("hidden")) {
    if (!settingHelpPopup.contains(e.target) && !e.target.closest(".setting-help-btn")) {
      closeSettingHelp();
    }
  }
});

window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !isElementVisible(settingHelpPopup)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  closeSettingHelp();
}, true);

document.addEventListener("settings-drawer-change", (e) => {
  if (!e.detail?.open) closeSettingHelp();
});
document.addEventListener("settings-palette-open", closeSettingHelp);

let lastSysState = null;
let _wasSysDownloading = false;
let _lastSysReportedError = null;

async function startStatusPolling() {
  const poll = async () => {
    try {
      const status = await fetchJSON(`/api/system/status?t=${Date.now()}`);
      const engineWasReady = window.isEngineReady;
      // Speech can play: FalcoType's own engine, or LocalReader's while the Book
      // server owns Kokoro (the server borrows it). Prompts wait while it starts.
      window.isEngineReady = !!status.speech_ready;

      if (status.selected_model) {
        state.selectedModel = status.selected_model;
      }
      if (status.active_model) {
        state.activeModel = status.active_model;
      }
      if (status.engine_mode) {
        state.engineMode = status.engine_mode.toLowerCase();
      }
      if (status.active_hardware) {
        state.activeHardware = status.active_hardware.toLowerCase();
      }

      const engineSelectEl = document.getElementById("engineMode");
      if (engineSelectEl && document.activeElement !== engineSelectEl) {
        let activeVal = status.active_model || status.selected_model || state.engineMode;
        if (activeVal === "kokoro-v1.0") activeVal = "gpu";
        else if (activeVal === "kokoro-v1.0-int8") activeVal = "cpu";
        if (engineSelectEl.value !== activeVal && Array.from(engineSelectEl.options).some(o => o.value === activeVal)) {
          engineSelectEl.value = activeVal;
        }
      }

      // Alert user if a background download terminates with an error
      if (_wasSysDownloading && !status.is_downloading && status.last_error && status.last_error !== _lastSysReportedError) {
        _lastSysReportedError = status.last_error;
        showToast(status.last_error);
      } else if (status.is_downloading) {
        _lastSysReportedError = null;
      }
      _wasSysDownloading = Boolean(status.is_downloading);

      const curState = `${status.engine_owner}-${status.speech_ready}-${status.is_downloading}-${status.is_loading}-${status.model_loaded}-${status.active_model}-${status.active_hardware}-${JSON.stringify(status.available_models)}-${status.last_error || ''}`;
      if (curState !== lastSysState) {
        lastSysState = curState;
        updateEngineStatusUI(status, true);
        document.dispatchEvent(new CustomEvent("engine-status", { detail: status }));
        if (status.model_loaded) {
          invalidatePromptCache(false);
          // Loading a model can reset the saved voice on the server.
          await reloadZones(["app.voice"]).catch(err => console.warn("[Voice] Settings not reloaded:", err));
          await loadVoices();
          document.dispatchEvent(new CustomEvent("practice-voice-change"));
          if (typeof window.refreshBlendingVoices === 'function') {
            window.refreshBlendingVoices();
          }
        }
      }
      // LocalReader owns Kokoro: the voice list is borrowed from it, once it answers.
      if (status.engine_owner === "localreader" && !hasVoiceList()) await loadVoices();
      if (engineWasReady !== window.isEngineReady) {
        if (window.isEngineReady) document.dispatchEvent(new CustomEvent("practice-voice-change"));
        else invalidatePromptCache(false);
      }
    } catch (e) {}
    setTimeout(poll, 2000);
  };
  poll();
}

const closeTocBtn = document.getElementById("closeTocBtn");
if (closeTocBtn) {
    closeTocBtn.onclick = () => {
        const modal = document.getElementById("tocModal");
        if (modal) modal.classList.add("hidden");
    };
}

const tocModalElement = document.getElementById("tocModal");
if (tocModalElement) {
    tocModalElement.onclick = (e) => {
        if (e.target === e.currentTarget) {
            tocModalElement.classList.add("hidden");
        }
    };
}

