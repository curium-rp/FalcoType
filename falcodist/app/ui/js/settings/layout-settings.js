import {
  getEngineMode,
  setEngineMode,
  getDictionaryProfile,
  setDictionaryProfile,
  getSavedHardware,
  rememberHardware,
  ensureHardware,
  listHardwarePorts,
  connectHardwareMachine,
  disconnectHardwareMachine,
  refreshHardwareStatus,
  getHardwareStatus,
  initStenoEngine,
  getPloverStatus,
  isPloverPluginOn,
  setPloverPlugin,
  connectPlover,
  disconnectPlover,
  getPloverHidStatus,
  connectPloverHid,
  disconnectPloverHid,
  forgetPloverHidDevice,
  usePloverHidDevice,
  getPloverLifeStatus,
  connectPloverLife,
  disconnectPloverLife,
  pairPloverLife,
  forgetPloverLife,
  setPloverLifePort,
} from "../steno-app/steno-engine.js";
import { closeTapeQuickSettings } from "../practice/paper-tape.js";
import { HidPresence } from "../steno-app/plover-hid.js";
import { initDisplaySettings } from "./display-settings.js";
import { getZone } from "../core/settings-zones.js";
import { isElementVisible } from "../core/overlays.js";
import { showToast } from "../core/ui.js";
import { state } from "../core/state.js";
import { initDictionaryControls } from "./dictionary-controls.js";
import { initChordTest, resetChordTest, syncChordTest } from "./chord-test.js";
import {
  initCustomizer,
  flashCustomKeys,
  renderCustomizer,
  setCustomizerEngineNote,
  saveCustomLayout,
} from "./customize.js";

let isWired = false;
let ploverCountdownTimer = null;

function switchLayoutTab(tab) {
  const tabBtnProtocol = document.getElementById("tabBtnProtocol");
  const tabBtnTheory = document.getElementById("tabBtnTheory");
  const tabBtnKeymap = document.getElementById("tabBtnKeymap");
  const viewProtocol = document.getElementById("layoutTabViewProtocol");
  const viewTheory = document.getElementById("layoutTabViewTheory");
  const viewKeymap = document.getElementById("layoutTabViewKeymap");

  tabBtnProtocol?.classList.toggle("is-active", tab === "protocol");
  tabBtnTheory?.classList.toggle("is-active", tab === "theory");
  tabBtnKeymap?.classList.toggle("is-active", tab === "keymap");

  if (viewProtocol) {
    viewProtocol.classList.toggle("hidden", tab !== "protocol");
    viewProtocol.classList.toggle("is-active", tab === "protocol");
  }
  if (viewTheory) {
    viewTheory.classList.toggle("hidden", tab !== "theory");
    viewTheory.classList.toggle("is-active", tab === "theory");
    if (tab === "theory") {
      syncChordTest();
      if (!document.getElementById("layoutSettingsModal")?.classList.contains("hidden")) {
        document.getElementById("chordTestInput")?.focus();
      }
    }
  }
  if (viewKeymap) {
    viewKeymap.classList.toggle("hidden", tab !== "keymap");
    viewKeymap.classList.toggle("is-active", tab === "keymap");
    if (tab === "keymap") renderCustomizer();
  }
}

export async function openLayoutModal(options = {}) {
  const modal = document.getElementById("layoutSettingsModal");
  if (!modal) return;
  closeTapeQuickSettings();
  modal.classList.remove("hidden");
  modal.classList.add("flex");
  if (["protocol", "theory", "keymap"].includes(options?.tab)) switchLayoutTab(options.tab);
  else if (!document.getElementById("layoutTabViewTheory")?.classList.contains("hidden")) {
    document.getElementById("chordTestInput")?.focus();
  }
  syncChordTest();

  // Sync state into UI
  syncModalState();
  writeTapeForm();
  await refreshPortsList();
  await refreshHardwareStatus();

  // Initialize smart visual customizer
  const mount = document.getElementById("customizeDeckContainer");
  if (mount) {
    await initCustomizer(mount);
  }
}

export function closeLayoutModal() {
  const modal = document.getElementById("layoutSettingsModal");
  if (!modal) return;
  modal.classList.add("hidden");
  modal.classList.remove("flex");
  resetChordTest();
  document.getElementById(state.bookPractice ? "bookPracticeInput" : "practiceInput")?.focus({ preventScroll: true });
}

function syncModalState() {
  const currentEngine = getEngineMode();

  // Radio cards
  const rKeyboard = document.getElementById("protoInputKeyboard");
  const rGemini = document.getElementById("protoInputGemini");
  const rPlover = document.getElementById("protoInputPlover");
  const rPloverHid = document.getElementById("protoInputPloverHid");
  const rPloverLife = document.getElementById("protoInputPloverLife");

  if (rKeyboard) rKeyboard.checked = currentEngine === "keyboard";
  if (rGemini) rGemini.checked = currentEngine === "gemini_pr";
  if (rPloverHid) rPloverHid.checked = currentEngine === "plover_hid";
  if (rPloverLife) rPloverLife.checked = currentEngine === "plover_life";
  if (rPlover) {
    rPlover.disabled = false;
    rPlover.checked = currentEngine === "plover";
  }

  const pluginToggle = document.getElementById("ploverPluginToggle");
  if (pluginToggle) pluginToggle.checked = isPloverPluginOn();

  updateProtocolCardStyles(currentEngine);
  updatePloverUI(getPloverStatus());
  updatePloverLifeUI(getPloverLifeStatus());

  // Active theory select
  const theorySelect = document.getElementById("activeTheorySelect");
  if (theorySelect) theorySelect.value = getDictionaryProfile();

  // Hardware status
  updateHardwareUI(getHardwareStatus());
  updatePloverHidUI(getPloverHidStatus());
}

function updateProtocolCardStyles(activeMode) {
  document.querySelectorAll(".protocol-card").forEach((card) => {
    card.classList.remove("is-selected");
  });
  if (activeMode === "keyboard") document.getElementById("protoCardKeyboard")?.classList.add("is-selected");
  if (activeMode === "gemini_pr") document.getElementById("protoCardGemini")?.classList.add("is-selected");
  if (activeMode === "plover_hid") document.getElementById("protoCardPloverHid")?.classList.add("is-selected");
  if (activeMode === "plover") document.getElementById("protoCardPlover")?.classList.add("is-selected");
  if (activeMode === "plover_life") document.getElementById("protoCardPloverLife")?.classList.add("is-selected");
  document.getElementById("protoCardPlover")?.classList.remove("is-disabled");
  document.getElementById("inAppTapeSettings")?.classList.remove("hidden");
}

// Paper tape rows (app.tape look; on/off per mode) and the outline preference
// (app.steno_layout). paper-tape.js saves the tape rows.
function writeTapeForm() {
  const look = getZone("app.tape");
  const tape = document.getElementById("paperTapeToggle");
  const word = document.getElementById("tapeShowWordToggle");
  if (tape) tape.checked = getZone(state.bookPractice ? "book.tape" : "practice.tape").shown;
  if (word) word.checked = look.show_word;
  const visualPref = document.getElementById("visualPrefStrokeSelect");
  if (visualPref) visualPref.value = getZone("app.steno_layout").outline_preference;
  for (const [id, key] of [["paperTapeSizePercent", "size_percent"], ["paperTapeVisibleLines", "visible_lines"]]) {
    const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = String(look[key]);
  }
}

async function saveOutlinePreference(value) {
  try {
    await saveCustomLayout({ outlinePreference: value === "long" ? "long" : "short" });
  } catch (err) {
    showToast(err.message || "Could not save outline preference", "error");
  }
  writeTapeForm();
}
function updateHardwareUI(status) {
  const badge = document.getElementById("geminiConnectionBadge");
  const connectBtn = document.getElementById("geminiConnectBtn");
  const disconnectBtn = document.getElementById("geminiDisconnectBtn");
  const portSelect = document.getElementById("geminiPortSelect");

  if (status.connected) {
    if (badge) {
      badge.textContent = `● Connected (${status.port || "COM"})`;
      badge.className = "protocol-status-badge is-connected";
    }
    if (connectBtn) connectBtn.classList.add("hidden");
    if (disconnectBtn) disconnectBtn.classList.remove("hidden");
    if (portSelect && status.port) portSelect.value = status.port;
  } else {
    if (badge) {
      badge.textContent = status.serial_available ? "● Disconnected" : "● Serial Unavailable";
      badge.className = "protocol-status-badge is-disconnected";
    }
    if (connectBtn) connectBtn.classList.remove("hidden");
    if (disconnectBtn) disconnectBtn.classList.add("hidden");
  }
}

// A steno keyboard that drops off USB (Windows error 1167) sends nothing until
// the reader opens it again, which reads as a frozen drill: say when it goes and
// when it is back (plover-hid.js HidPresence decides). Wait briefly before
// alerting so momentary USB hiccups recover silently.
const HID_LOST_GRACE_MS = 1500;
let hidPresence = null;
const hidLostTimers = new Map();
const hidToastShown = new Set();
function clearHidNotices() {
  for (const timer of hidLostTimers.values()) clearTimeout(timer);
  hidLostTimers.clear();
  hidToastShown.clear();
}
function noteHidConnection(status) {
  const counts = getEngineMode() === "plover_hid" && status.active && status.wanted;
  hidPresence ||= new HidPresence();
  if (!counts) clearHidNotices();
  for (const { kind, name, part } of hidPresence.update(counts ? status : null)) {
    if (kind === "lost") {
      if (hidLostTimers.has(name)) continue;
      hidLostTimers.set(name, setTimeout(() => {
        hidLostTimers.delete(name);
        hidToastShown.add(name);
        showToast(`${part ? "Part of " : ""}${name} disconnected: strokes are not received until it is back`, "error", 6000);
      }, HID_LOST_GRACE_MS));
    } else {
      const pending = hidLostTimers.get(name);
      if (pending) {
        clearTimeout(pending);
        hidLostTimers.delete(name);
      } else if (hidToastShown.delete(name)) {
        showToast(`${name} reconnected`, "success", 2000);
      }
    }
  }
}

function updatePloverHidUI(status) {
  const badge = document.getElementById("ploverHidConnectionBadge");
  const copy = document.getElementById("ploverHidStatusCopy");
  const connectBtn = document.getElementById("ploverHidConnectBtn");
  const disconnectBtn = document.getElementById("ploverHidDisconnectBtn");
  const inMode = getEngineMode() === "plover_hid";
  const reading = inMode && status.wanted !== false && status.active;
  let badgeText = "● Disconnected", badgeClass = "is-disconnected";
  let detail = status.error || (inMode && status.wanted === false
    ? "Stopped."
    : "Connects by itself in this mode.");
  if (!status.available) {
    badgeText = "● Reader Unavailable"; badgeClass = "is-disabled";
    detail = status.error || "Native HID reader failed to load.";
  } else if (status.connected) {
    badgeText = `● Connected (${status.devices.length})`; badgeClass = "is-connected";
    detail = `Reading ${status.devices.join(", ")}.`;
  } else if (reading && !status.error) {
    badgeText = status.others?.length ? "● Standby" : "● Searching";
    badgeClass = "is-retrying";
    detail = status.others?.length > 1
      ? "Multiple keyboards found. Click Connect on one."
      : status.others?.length === 1
        ? "Keyboard found. Click Connect."
        : "Plug in the keyboard.";
  }
  renderPloverHidDevices(status);
  if (badge) { badge.textContent = badgeText; badge.className = `protocol-status-badge ${badgeClass}`; }
  if (copy) copy.textContent = `Status: ${detail}`;
  if (connectBtn) {
    connectBtn.disabled = !status.available;
    connectBtn.textContent = reading ? "Scan Now" : "Connect";
  }
  disconnectBtn?.classList.toggle("hidden", !reading);
}

const PLOVER_LIFE_BADGE = {
  off: ["● Off", "is-disconnected"],
  pair: ["● Not paired", "is-disconnected"],
  connecting: ["● Connecting", "is-retrying"],
  approving: ["● Waiting for approval", "is-retrying"],
  connected: ["● Connected", "is-connected"],
  waiting: ["● Retrying", "is-retrying"],
  stopped: ["● Stopped", "is-disabled"],
};

function updatePloverLifeUI(status) {
  const inMode = getEngineMode() === "plover_life";
  const state = inMode ? status.state : "off";
  const [badgeText, badgeClass] = PLOVER_LIFE_BADGE[state] || PLOVER_LIFE_BADGE.off;
  const badge = document.getElementById("ploverLifeConnectionBadge");
  if (badge) { badge.textContent = badgeText; badge.className = `protocol-status-badge ${badgeClass}`; }
  let detail = inMode ? status.detail : "Off";
  if (state === "connected") {
    if (status.machine) detail = `Connected. Machine: ${status.machine}${status.machine_connection && status.machine_connection !== "connected" ? ` (${status.machine_connection})` : ""}.`;
    if (!status.can_mute) detail += " Practice mute is off in Plover-life, so it types here too.";
    else if (status.muted && status.muted_by && status.muted_by !== "FalcoType") detail += ` Muted by ${status.muted_by}.`;
    if (status.strokes_allowed === false) detail += " Raw strokes are off in Plover-life.";
  }
  const copy = document.getElementById("ploverLifeStatusCopy");
  if (copy) copy.textContent = `Status: ${detail}`;
  document.getElementById("ploverLifePairRow")?.classList.toggle("hidden", !!status.paired && state !== "pair");
  const port = document.getElementById("ploverLifePort");
  if (port && document.activeElement !== port) port.value = String(status.port || 8765);
  const linked = inMode && state !== "off";
  const connectBtn = document.getElementById("ploverLifeConnectBtn");
  if (connectBtn) {
    connectBtn.classList.toggle("hidden", state === "connected" || state === "approving" || (!status.paired && state === "pair"));
    connectBtn.textContent = state === "waiting" ? "Retry now" : "Connect";
  }
  document.getElementById("ploverLifeDisconnectBtn")?.classList.toggle("hidden", !linked);
  document.getElementById("ploverLifeForgetBtn")?.classList.toggle("hidden", !status.paired);
}

function hidDeviceRow(row, remembered) {
  const item = document.createElement("div");
  item.className = "hid-device-row";
  const name = document.createElement("span");
  name.className = "hid-device-name";
  name.textContent = row.name;
  name.title = `USB ${row.key.split(":").slice(0, 2).map((id) => Number(id).toString(16).padStart(4, "0")).join(":")}`;
  const state = document.createElement("span");
  state.className = `protocol-status-badge ${row.connected ? "is-connected" : "is-disconnected"}`;
  state.textContent = !remembered ? "Available" : row.connected ? "Connected" : "Not found";
  const action = document.createElement("button");
  action.type = "button";
  action.className = "layout-small-btn";
  if (remembered) {
    action.dataset.hidForget = row.key;
    action.textContent = "Forget";
    action.title = "Disconnect and forget this keyboard";
  } else {
    action.dataset.hidUse = row.key;
    action.textContent = "Connect";
    action.title = "Connect to this keyboard";
  }
  item.append(name, state, action);
  return item;
}

// Remembered keyboards (connected by themselves when found) and found ones that aren't used.
function renderPloverHidDevices(status) {
  const host = document.getElementById("ploverHidDeviceList");
  if (!host) return;
  const remembered = (status.available && status.remembered) || [];
  const others = (status.available && status.others) || [];
  host.replaceChildren(...remembered.map((row) => hidDeviceRow(row, true)), ...others.map((row) => hidDeviceRow(row, false)));
}

function ploverBadgeText(status) {
  if (!status.enabled) return "Disabled";
  if (status.connected) return `Connected (Port ${status.port || 8086})`;
  if (status.state === "connecting") {
    if (status.retry_at_ms) {
      const seconds = Math.max(0, Math.ceil((status.retry_at_ms - Date.now()) / 1000));
      const action = status.attempt > 1 ? "Retrying" : "Connecting";
      return `${action} in ${seconds}s (${status.attempt}/${status.max_attempts})...`;
    }
    return "Connecting...";
  }
  return "Disconnected";
}

function updatePloverUI(status) {
  clearTimeout(ploverCountdownTimer);
  ploverCountdownTimer = null;
  const badge = document.getElementById("ploverConnectionBadge");
  const copy = document.getElementById("ploverPluginStatus");
  const toggle = document.getElementById("ploverPluginToggle");
  const connectBtn = document.getElementById("ploverConnectBtn");
  const disconnectBtn = document.getElementById("ploverDisconnectBtn");
  const pluginEnabled = isPloverPluginOn();
  const inPlover = getEngineMode() === "plover";

  if (toggle) toggle.checked = pluginEnabled;
  // Without the plugin Plover still types text; everything that needs raw
  // strokes (Helper board, Ruby, stroke stats, replay keys) stays off.
  const kind = document.getElementById("ploverInputKind");
  if (kind) {
    const raw = pluginEnabled && inPlover && !!status.connected;
    kind.hidden = !inPlover;
    kind.classList.toggle("is-raw", raw);
    kind.textContent = raw ? "Raw strokes: Helper board, Ruby, stats and replay on."
      : "Text only: stroke features off until the plugin connects.";
  }

  if (!pluginEnabled) {
    if (badge) {
      badge.textContent = "Disabled";
      badge.className = "protocol-status-badge is-disabled";
    }
    if (copy) copy.textContent = "Status: Disabled";
    if (connectBtn) {
      connectBtn.classList.remove("hidden");
      connectBtn.textContent = "Connect Plover";
    }
    if (disconnectBtn) disconnectBtn.classList.add("hidden");
    return;
  }

  if (!inPlover) {
    if (badge) {
      badge.textContent = "On";
      badge.className = "protocol-status-badge is-connected";
    }
    if (copy) copy.textContent = "Status: Connects in Plover mode";
    if (connectBtn) {
      connectBtn.classList.remove("hidden");
      connectBtn.textContent = "Connect Plover";
    }
    if (disconnectBtn) disconnectBtn.classList.add("hidden");
    return;
  }

  if (status.connected) {
    if (badge) {
      badge.textContent = `Connected (Port ${status.port || 8086})`;
      badge.className = "protocol-status-badge is-connected";
    }
    if (copy) copy.textContent = `Status: Connected (Port ${status.port || 8086})`;
    if (connectBtn) connectBtn.classList.add("hidden");
    if (disconnectBtn) disconnectBtn.classList.remove("hidden");
    return;
  }

  // Not connected
  if (status.state === "connecting") {
    const badgeText = ploverBadgeText({ ...status, enabled: true });
    if (badge) {
      badge.textContent = badgeText;
      badge.className = "protocol-status-badge is-retrying";
    }
    if (copy) copy.textContent = `Status: ${status.detail || "Connecting to Plover…"}${status.retry_at_ms ? ` — ${badgeText}` : ""}`;
    if ((badge || copy) && status.retry_at_ms > Date.now()) {
      ploverCountdownTimer = setTimeout(() => updatePloverUI(getPloverStatus()), 1000);
    }
    if (connectBtn) {
      connectBtn.classList.remove("hidden");
      connectBtn.textContent = "Connecting...";
    }
    if (disconnectBtn) disconnectBtn.classList.add("hidden");
  } else {
    if (badge) {
      badge.textContent = "Disconnected";
      badge.className = "protocol-status-badge is-disconnected";
    }
    if (copy) copy.textContent = `Status: ${status.detail || "Disconnected"}`;
    if (connectBtn) {
      connectBtn.classList.remove("hidden");
      connectBtn.textContent = "Connect Plover";
    }
    if (disconnectBtn) disconnectBtn.classList.add("hidden");
  }
}

async function refreshPortsList() {
  const select = document.getElementById("geminiPortSelect");
  if (!select) return;
  const saved = getSavedHardware();
  const prevVal = select.value || saved.port || "";
  select.innerHTML = '<option value="">Scanning...</option>';

  const ports = await listHardwarePorts();
  select.innerHTML = "";

  if (!ports.length && !prevVal) {
    select.innerHTML = '<option value="">No COM ports detected</option>';
    return;
  }

  ports.forEach((p) => {
    const opt = document.createElement("option");
    opt.value = p.device;
    opt.textContent = p.description ? `${p.device} (${p.description})` : p.device;
    if (p.device === prevVal) opt.selected = true;
    select.appendChild(opt);
  });
  if (prevVal && ![...select.options].some((opt) => opt.value === prevVal)) {
    const opt = document.createElement("option");
    opt.value = prevVal;
    opt.textContent = prevVal;
    opt.selected = true;
    select.appendChild(opt);
  }
}

function flashPreviewKeys(keys) {
  const keyEls = document.querySelectorAll(".steno-key-preview");
  keyEls.forEach((el) => el.classList.remove("is-pressed"));

  const keySet = new Set(keys);
  keyEls.forEach((el) => {
    const k = el.dataset.stenoKey;
    if (k && keySet.has(k)) {
      el.classList.add("is-pressed");
    }
  });
}

export function initLayoutModal() {
  if (isWired) return;
  isWired = true;

  // Plover translates on its own, so there the board settings are display only.
  setCustomizerEngineNote(() => getEngineMode() === "plover"
    ? "Plover is the input now: this changes what is drawn, not what Plover types."
    : getEngineMode() === "keyboard"
      ? "The QWERTY keyboard is the input now: it shows and uses every key, so Visibility applies to the steno board only. Keys still applies."
      : "The in-app engine is the input now: this changes what is drawn and what each key types.");
  document.addEventListener("steno-engine-mode-changed", () => renderCustomizer());

  // Initialize unified engine
  initStenoEngine();
  initDictionaryControls();
  initDisplaySettings();
  writeTapeForm();
  document.getElementById("visualPrefStrokeSelect")?.addEventListener("change", (event) => saveOutlinePreference(event.target.value));
  document.addEventListener("settings-change", (event) => {
    if (["app.tape", "practice.tape", "book.tape", "app.steno_layout"].includes(event.detail.zone)) writeTapeForm();
  });
  for (const name of ["book-practice-change", "steno-theory-changed", "custom-steno-layout-changed"])
    document.addEventListener(name, () => { writeTapeForm(); syncModalState(); });

  const modal = document.getElementById("layoutSettingsModal");
  const closeBtn = document.getElementById("layoutModalClose");

  closeBtn?.addEventListener("click", closeLayoutModal);

  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (isElementVisible(document.getElementById("settingHelpPopup"))) return;
    const arrange = document.getElementById("dictionaryArrangePanel");
    if (arrange && !arrange.hidden) return;
    const open = document.getElementById("layoutSettingsModal");
    if (!open || open.classList.contains("hidden")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    closeLayoutModal();
  }, true);

  // Close when clicking modal backdrop outside card
  modal?.addEventListener("click", (e) => {
    if (e.target === modal) closeLayoutModal();
  });

  // Modal tab switching (3 tabs: protocol, theory, keymap)
  const tabBtnProtocol = document.getElementById("tabBtnProtocol");
  const tabBtnTheory = document.getElementById("tabBtnTheory");
  const tabBtnKeymap = document.getElementById("tabBtnKeymap");

  tabBtnProtocol?.addEventListener("click", () => switchLayoutTab("protocol"));
  tabBtnTheory?.addEventListener("click", () => switchLayoutTab("theory"));
  tabBtnKeymap?.addEventListener("click", () => switchLayoutTab("keymap"));
  document.addEventListener("paper-tape-open-settings", () => {
    switchLayoutTab("protocol");
    openLayoutModal().catch((err) => console.warn("[Layout] Hardware refresh failed:", err));
    document.getElementById("inAppTapeSettings")?.scrollIntoView({ block: "nearest" });
    document.getElementById("paperTapeSizePercent")?.focus({ preventScroll: true });
  });

  // Protocol radios
  document.querySelectorAll('input[name="stenoInputProtocol"]').forEach((radio) => {
    radio.addEventListener("change", (e) => {
      const mode = e.target.value;
      setEngineMode(mode, { persist: true });
      updateProtocolCardStyles(mode);
      updatePloverUI(getPloverStatus());
    });
  });

  document.getElementById("ploverPluginToggle")?.addEventListener("click", (e) => {
    e.stopPropagation();
  });
  document.querySelector("#ploverControlsArea .plover-help-btn")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  document.getElementById("ploverPluginToggle")?.addEventListener("change", (e) => {
    e.stopPropagation();
    setPloverPlugin(!!e.target.checked);
  });

  const ploverConnectBtn = document.getElementById("ploverConnectBtn");
  const ploverDisconnectBtn = document.getElementById("ploverDisconnectBtn");
  const ploverBadge = document.getElementById("ploverConnectionBadge");

  ploverConnectBtn?.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    ploverConnectBtn.textContent = "Connecting...";
    await connectPlover();
  });

  ploverDisconnectBtn?.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    await disconnectPlover();
  });

  ploverBadge?.addEventListener("click", async (e) => {
    const st = getPloverStatus();
    if (!st.connected) {
      e.preventDefault();
      e.stopPropagation();
      await connectPlover();
    }
  });

  // Theory select
  const theorySelect = document.getElementById("activeTheorySelect");
  theorySelect?.addEventListener("change", (e) => {
    const th = e.target.value;
    setDictionaryProfile(th);
  });

  // Ports refresh
  const refreshBtn = document.getElementById("geminiRefreshPortsBtn");
  refreshBtn?.addEventListener("click", () => refreshPortsList());

  // Connect / Disconnect buttons
  const connectBtn = document.getElementById("geminiConnectBtn");
  const disconnectBtn = document.getElementById("geminiDisconnectBtn");
  const portSelect = document.getElementById("geminiPortSelect");
  const baudSelect = document.getElementById("geminiBaudSelect");
  portSelect?.addEventListener("change", () => {
    rememberHardware(portSelect.value, Number(baudSelect?.value) || getSavedHardware().baudrate);
  });
  baudSelect?.addEventListener("change", () => {
    const baud = Number(baudSelect.value) || 9600;
    const port = portSelect?.value || getSavedHardware().port;
    rememberHardware(port, baud);
    if (getEngineMode() === "gemini_pr" && port) ensureHardware();
  });

  connectBtn?.addEventListener("click", async () => {
    const port = portSelect?.value;
    const baud = baudSelect?.value || 9600;
    if (!port) {
      alert("Please select a COM port first.");
      return;
    }
    connectBtn.textContent = "Connecting...";
    try {
      const connection = await connectHardwareMachine(port, baud);
      if (connection?.ignored) return;
      setEngineMode("gemini_pr", { persist: true });
      syncModalState();
    } catch (err) {
      alert(`Could not connect to ${port}: ${err.message || err}`);
    } finally {
      connectBtn.textContent = "Connect Machine";
    }
  });

  disconnectBtn?.addEventListener("click", async () => {
    try {
      await disconnectHardwareMachine();
      syncModalState();
    } catch (err) {
      console.warn("Disconnect error:", err);
    }
  });

  const hidConnectBtn = document.getElementById("ploverHidConnectBtn");
  hidConnectBtn?.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    updateProtocolCardStyles("plover_hid");
    hidConnectBtn.textContent = "Scanning...";
    try {
      await connectPloverHid();
    } finally {
      updatePloverHidUI(getPloverHidStatus());
    }
  });
  document.getElementById("ploverHidDisconnectBtn")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    void disconnectPloverHid();
  });
  document.getElementById("ploverHidDeviceList")?.addEventListener("click", (e) => {
    const button = e.target instanceof Element ? e.target.closest("[data-hid-forget], [data-hid-use]") : null;
    if (!(button instanceof HTMLElement)) return;
    e.preventDefault();
    e.stopPropagation();
    if (button.dataset.hidUse) usePloverHidDevice(button.dataset.hidUse);
    else void forgetPloverHidDevice(button.dataset.hidForget || "");
  });

  // Plover-life: buttons inside the card's label must not toggle the radio.
  const ploverLifeClick = (id, run) => document.getElementById(id)?.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    updateProtocolCardStyles("plover_life");
    await run();
    updatePloverLifeUI(getPloverLifeStatus());
  });
  const ploverLifeCode = document.getElementById("ploverLifeCode");
  const pairPloverLifeCode = async () => {
    const code = ploverLifeCode?.value.trim() || "";
    if (!code) { ploverLifeCode?.focus(); return; }
    await pairPloverLife(code);
    if (ploverLifeCode) ploverLifeCode.value = "";
  };
  ploverLifeClick("ploverLifePairBtn", pairPloverLifeCode);
  ploverLifeClick("ploverLifeConnectBtn", connectPloverLife);
  ploverLifeClick("ploverLifeDisconnectBtn", disconnectPloverLife);
  ploverLifeClick("ploverLifeForgetBtn", forgetPloverLife);
  ploverLifeCode?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    void pairPloverLifeCode().then(() => updatePloverLifeUI(getPloverLifeStatus()));
  });
  document.getElementById("ploverLifePort")?.addEventListener("change", (e) => {
    void setPloverLifePort(e.target.value).then(() => updatePloverLifeUI(getPloverLifeStatus()));
  });

  // Every input source's status, one event: each card paints its own source.
  document.addEventListener("steno-link-status", (e) => {
    const { source, status } = e.detail || {};
    if (source === "gemini_pr") updateHardwareUI(status || {});
    else if (source === "plover") updatePloverUI(getPloverStatus());
    else if (source === "plover_life") updatePloverLifeUI(status || getPloverLifeStatus());
    else if (source === "plover_hid") {
      const hid = status || getPloverHidStatus();
      updatePloverHidUI(hid);
      noteHidConnection(hid);
    }
  });
  document.addEventListener("steno-engine-mode-changed", () => {
    if (document.getElementById("layoutSettingsModal")?.classList.contains("hidden")) return;
    syncModalState();
  });

  // Live chord test pad and visual keymap flash
  document.addEventListener("steno-chord-preview", (e) => {
    if (document.getElementById("layoutSettingsModal")?.classList.contains("hidden")) return;
    const keys = e.detail?.keys || [];
    flashPreviewKeys(keys);
    flashCustomKeys(keys);
  });

  document.addEventListener("steno-stroke", (e) => {
    if (document.getElementById("layoutSettingsModal")?.classList.contains("hidden")) return;
    const rawKeys = e.detail?.rawKeys || [];

    flashPreviewKeys(rawKeys);
    flashCustomKeys(rawKeys);
    setTimeout(() => {
      flashPreviewKeys([]);
      flashCustomKeys([]);
    }, 180);

  });
  initChordTest();
}
