/**
 * customize.js - Steno board profiles and the key editor.
 *
 * Each theory (Lapwing, Plover) keeps its own board:
 * - Visibility: number bar, left/right star, labels on an idle board.
 * - Key settings: what every board position sends (click a key, pick a steno key).
 * The label view and the Short/Long outline preference are shared by both.
 *
 * With Plover as the input these settings only change what is drawn; with the
 * in-app engine (keyboard, Gemini PR, Plover HID) they also change what is typed.
 */

import { MASTER_KEYS } from "../steno/keyboard-layout.js";
import { IDLE_LABEL_MODES } from "../steno/key-highlights.js";
import { generateQwertyKeyboardSvg as renderQwertySvg } from "../steno/qwerty.js";
import { renderEditorBoard } from "../steno/diagram.js";
import { zoneDefaults, getZone, loadZone, saveZone } from "../core/settings-zones.js";

const THEORIES = ["lapwing", "plover"];
const THEORY_NAMES = { lapwing: "Lapwing", plover: "Plover" };
const zoneOf = theory => `app.keys_${theory}`;
// Every key the palette offers, in steno order.
export const STENO_KEYS = ["#", "S-", "T-", "K-", "P-", "W-", "H-", "R-", "A-", "O-", "*", "-E", "-U",
  "-F", "-R", "-P", "-B", "-L", "-G", "-T", "-S", "-D", "-Z"];
const POSITIONS = new Map(MASTER_KEYS.map(key => [key.id, key]));
const ownKey = key => key.id === "numberBar" ? "#" : key.steno;

// app.keys_<theory> as the renderers' board profile, and back.
const fromZone = data => ({
  hasNumberBar: data.number_bar, hideLeftStar: data.hide_left_star, hideRightStar: data.hide_right_star,
  idleLabels: data.idle_labels, keyMap: { ...data.keymap },
});
const toZone = profile => ({
  number_bar: !!profile.hasNumberBar, hide_left_star: !!profile.hideLeftStar,
  hide_right_star: !!profile.hideRightStar, idle_labels: profile.idleLabels, keymap: { ...profile.keyMap },
});
const profileDefaults = name => fromZone(zoneDefaults(zoneOf(name)));
const sharedDefaults = () => {
  const data = zoneDefaults("app.steno_layout");
  return { viewMode: data.view_mode === "both" ? "both" : "steno", outlinePreference: data.outline_preference };
};
const PROFILE_FIELDS = ["hasNumberBar", "hideLeftStar", "hideRightStar", "idleLabels", "keyMap"];
const SHARED_FIELDS = ["viewMode", "outlinePreference"];

let theory = "lapwing";
// With the in-app QWERTY keyboard as the input, every board is drawn as that
// keyboard with the steno keys laid over it. Other inputs keep the steno board.
let inputMode = "";
const boardView = () => inputMode === "keyboard" ? "qwerty" : shared.viewMode;
let profiles = Object.fromEntries(THEORIES.map(name => [name, profileDefaults(name)]));
let shared = sharedDefaults();
let acknowledged = { profiles: structuredClone(profiles), shared: { ...shared } };
let loaded = false, loading = null, editVersion = 0;

let containerElement = null, selectedKey = "", engineNote = () => "";
let changeListeners = [];

// The upper S sends # when the map says so; renderers read it as numberKeyAlt.
const withDerived = profile => ({ ...profile, keyMap: { ...profile.keyMap }, ...shared,
  numberKeyAlt: profile.keyMap.leftSUpper === "#" ? "s1" : "none" });
// The profile exactly as saved: what the editor shows and changes.
const editorConfig = () => withDerived(profiles[theory]);

// What the boards and the in-app engine use. The QWERTY keyboard has every key
// and ignores the visibility settings; the key map still applies.
export function getCustomLayoutConfig() {
  const config = { ...editorConfig(), viewMode: boardView() };
  return inputMode === "keyboard" ? { ...config, hasNumberBar: true, hideLeftStar: false, hideRightStar: false } : config;
}

export function onCustomLayoutChange(cb) {
  if (typeof cb === "function") changeListeners.push(cb);
}

// layout-settings.js says what the current input does with these settings.
export function setCustomizerEngineNote(read) {
  engineNote = typeof read === "function" ? read : () => "";
}

function notifyListeners() {
  const detail = getCustomLayoutConfig();
  if (typeof document !== "undefined" && document.body) document.body.dataset.stenoIdleLabels = detail.idleLabels;
  changeListeners.forEach((cb) => {
    try { cb(detail); } catch (e) { console.warn("[Customize] Listener error:", e); }
  });
  window.dispatchEvent(new CustomEvent("custom-steno-layout-changed", { detail }));
  document.dispatchEvent(new CustomEvent("custom-steno-layout-changed", { detail }));
}

export async function loadCustomLayout() {
  if (loaded) return getCustomLayoutConfig();
  if (!loading) {
    const version = editVersion;
    loading = Promise.all([loadZone("app.steno_layout"), loadZone("app.steno_theory"), loadZone("app.steno_input"), ...THEORIES.map(name => loadZone(zoneOf(name)))])
      .then(([layout, savedTheory, savedInput, ...boards]) => {
        if (!inputMode) inputMode = savedInput.input_mode || "";
        const next = {
          profiles: Object.fromEntries(THEORIES.map((name, index) => [name, fromZone(boards[index])])),
          shared: { viewMode: layout.view_mode === "both" ? "both" : "steno", outlinePreference: layout.outline_preference },
        };
        if (version === editVersion) { profiles = structuredClone(next.profiles); shared = { ...next.shared }; }
        theory = savedTheory.theory;
        acknowledged = next;
        loaded = true; notifyListeners();
      }).finally(() => { loading = null; });
    // The board follows the input: the QWERTY keyboard draws a QWERTY board.
    document.addEventListener("steno-engine-mode-changed", event => {
      const next = event.detail?.mode || "";
      if (next === inputMode) return;
      inputMode = next;
      notifyListeners(); renderCustomizer();
    });
    // The board follows the theory: switching theory switches the profile.
    document.addEventListener("steno-theory-changed", event => {
      const next = event.detail?.theory;
      if (!THEORIES.includes(next) || next === theory) return;
      theory = next; selectedKey = "";
      notifyListeners(); renderCustomizer();
    });
    // Stay in sync when another UI (e.g. Settings Search Palette) previews or saves app.steno_layout.
    document.addEventListener("settings-change", event => {
      if (event.detail?.zone !== "app.steno_layout") return;
      const data = getZone("app.steno_layout");
      const nextViewMode = data.view_mode === "both" ? "both" : "steno";
      const nextOutline = data.outline_preference;
      if (nextViewMode === shared.viewMode && nextOutline === shared.outlinePreference) return;
      shared = { viewMode: nextViewMode, outlinePreference: nextOutline };
      if (!event.detail?.preview) acknowledged = { ...acknowledged, shared: { ...shared } };
      notifyListeners(); renderCustomizer();
    });
  }
  await loading;
  return getCustomLayoutConfig();
}

export async function saveCustomLayout(updates = {}) {
  if (!loaded) await loadCustomLayout();
  const version = ++editVersion, name = theory;
  const profile = { ...profiles[name], keyMap: { ...profiles[name].keyMap } };
  for (const field of PROFILE_FIELDS) if (field in updates) profile[field] = field === "keyMap" ? { ...updates.keyMap } : updates[field];
  // Older callers still say "the upper S is the number key" this way.
  if (updates.numberKeyAlt === "s1") profile.keyMap.leftSUpper = "#";
  else if (updates.numberKeyAlt === "none") profile.keyMap.leftSUpper = "S-";
  const nextShared = { ...shared };
  for (const field of SHARED_FIELDS) if (field in updates) nextShared[field] = updates[field];
  nextShared.viewMode = nextShared.viewMode === "both" ? "both" : "steno";
  const boardChanged = JSON.stringify(profile) !== JSON.stringify(profiles[name]);
  const sharedChanged = JSON.stringify(nextShared) !== JSON.stringify(shared);
  profiles = { ...profiles, [name]: profile }; shared = nextShared;
  notifyListeners(); renderCustomizer();

  try {
    await Promise.all([
      boardChanged ? saveZone(zoneOf(name), toZone(profile)) : null,
      sharedChanged ? saveZone("app.steno_layout", { view_mode: nextShared.viewMode, outline_preference: nextShared.outlinePreference }) : null,
    ]);
    acknowledged = { profiles: { ...acknowledged.profiles, [name]: structuredClone(profile) }, shared: { ...nextShared } };
  } catch (err) {
    if (editVersion === version) {
      profiles = structuredClone(acknowledged.profiles); shared = { ...acknowledged.shared };
      notifyListeners(); renderCustomizer();
    }
    console.warn("[Customize] Could not persist to backend:", err);
  }
}

// Back to this theory's own default board; the shared label view is left alone.
export function resetCustomLayout() {
  selectedKey = "";
  saveCustomLayout({ ...profileDefaults(theory) });
}

export function toggleNumberBar() {
  saveCustomLayout({ hasNumberBar: !profiles[theory].hasNumberBar });
}

export function toggleLeftStar() {
  saveCustomLayout({ hideLeftStar: !profiles[theory].hideLeftStar });
}

export function toggleRightStar() {
  saveCustomLayout({ hideRightStar: !profiles[theory].hideRightStar });
}

export function setIdleLabels(mode) {
  if (IDLE_LABEL_MODES.includes(mode)) saveCustomLayout({ idleLabels: mode });
}

export function setViewMode(mode) {
  if (["steno", "both"].includes(mode)) saveCustomLayout({ viewMode: mode });
}

// Give a board position a steno key; its own key removes the entry, "" turns it off.
export function assignKey(position, key) {
  const master = POSITIONS.get(position);
  if (!master || (key !== "" && !STENO_KEYS.includes(key))) return;
  const keyMap = { ...profiles[theory].keyMap };
  // The upper S is spelled out either way: it is the one key whose default differs by theory.
  if (key === ownKey(master) && position !== "leftSUpper") delete keyMap[position];
  else keyMap[position] = key;
  saveCustomLayout({ keyMap });
}

export { MASTER_KEYS };

const isHiddenKey = (key, config) => key.id === "numberBar" ? !config.hasNumberBar :
  key.bundle === "leftStar" ? !!config.hideLeftStar : key.bundle === "rightStar" ? !!config.hideRightStar : false;
const sentKey = (key, config) => Object.hasOwn(config.keyMap || {}, key.id) ? config.keyMap[key.id] : ownKey(key);
const keyText = steno => steno === "" ? "–" : steno.replace("-", "");

/**
 * The board, drawn with the main screen's own key layout. Interactive: hidden
 * keys stay drawn (dimmed) so they can be found; otherwise they are left out.
 */
export function generateMasterSvg(config = editorConfig(), options = {}) {
  const isInteractive = !!options.interactive;
  const activeKeys = options.activeKeys || new Set();
  return renderEditorBoard(id => {
    const key = POSITIONS.get(id);
    const hidden = isHiddenKey(key, config);
    if (hidden && !isInteractive) return { hidden: true };
    const sent = sentKey(key, config), remapped = sent !== ownKey(key);
    let className = "custom-key-group";
    if (hidden || sent === "") className += " is-disabled";
    if (remapped) className += " is-remapped";
    if (isInteractive && options.selected === id) className += " is-selected";
    if (activeKeys.has(id) || (sent && activeKeys.has(sent))) className += " is-pressed";
    return {
      className,
      // The main board's own letter, unless this position sends something else.
      label: remapped ? keyText(sent) : undefined,
      title: isInteractive ? `${key.label} position: sends ${sent || "nothing"}${hidden ? " (hidden)" : ""}. Click to change.` : "",
    };
  }, shared.viewMode);
}

/**
 * Flash the keys of a chord on the editor's board (hardware, Plover or keyboard).
 */
export function flashCustomKeys(rawKeys = []) {
  if (!containerElement) return;
  const config = editorConfig();
  const keySet = new Set(rawKeys.map((k) => String(k).toUpperCase()));
  if ([...keySet].some((k) => /[0-9]/.test(k))) keySet.add("#");
  containerElement.querySelectorAll(".custom-key-group, .qwerty-key-group").forEach((g) => {
    const key = POSITIONS.get(g.dataset.keyId);
    if (!key) return;
    const sent = isHiddenKey(key, config) ? "" : sentKey(key, config);
    g.classList.toggle("is-pressed", !!sent && (keySet.has(sent) || keySet.has(sent.replace("-", ""))));
  });
}

// A lit chip is a shown part of the board; the dot and colour carry the state.
const chip = (id, label, on, title) =>
  `<button type="button" class="customize-chip ${on ? "is-active" : "is-inactive"}" id="${id}" aria-pressed="${on}" title="${title}">` +
    `<span class="chip-dot"></span>${label}</button>`;
const segment = (name, value, choices) => `<div class="view-toggle-seg">` + choices.map(([id, label]) =>
  `<button type="button" class="view-seg-btn ${value === id ? "is-active" : ""}" data-${name}="${id}">${label}</button>`).join("") + `</div>`;

/**
 * Render the editor: profile, visibility, the board, and the key palette.
 */
export function renderCustomizer() {
  if (!containerElement) return;
  const cfg = editorConfig();
  const selected = POSITIONS.get(selectedKey);
  const sent = selected ? sentKey(selected, cfg) : null;
  const note = engineNote();

  // The palette is always shown; it waits, disabled, until a position is picked.
  const paletteTitle = key => !selected ? "Click a key on the board first"
    : key === "" ? "This position sends nothing" : key === ownKey(selected) ? "This position's own key" : `Send ${key}`;
  const palette = [...STENO_KEYS, ""].map(key => {
    const state = selected ? `${key === sent ? " is-on" : ""}${key === ownKey(selected) ? " is-own" : ""}` : "";
    return `<button type="button" class="steno-palette-key${state}" data-palette-key="${key}" title="${paletteTitle(key)}"${selected ? "" : " disabled"}>`
      + `${key === "" ? "none" : key}</button>`;
  }).join("");

  // One toolbar line; the frame's corners name the board and its profile.
  containerElement.innerHTML = `
    <div class="customize-toolbar">
      <span class="customize-toolbar-label">Show</span>
      <div class="customize-chips">
        ${chip("btnToggleNumBar", "# Number bar", cfg.hasNumberBar, "Show or hide the number bar")}
        ${chip("btnToggleLeftStar", "Left star", !cfg.hideLeftStar, "Show or hide the left star keys (*1, *2)")}
        ${chip("btnToggleRightStar", "Right star", !cfg.hideRightStar, "Show or hide the right star keys (*3, *4)")}
      </div>
      <span class="customize-toolbar-divider" aria-hidden="true"></span>
      <span class="customize-toolbar-label" title="How the board and unlit key labels look when no hint is active. Hide all hides the board until a hint or mistake appears; lit keys always show their letters.">Idle</span>
      ${segment("idle", cfg.idleLabels, [["hide-all", "Hide all"], ["hide", "Hide keys"], ["dim", "Dim"], ["show", "Show"]])}
      <span class="customize-toolbar-label">Labels</span>
      ${segment("mode", shared.viewMode, [["steno", "Steno"], ["both", "Both"]])}
    </div>
    <div class="customize-svg-frame">
      <div class="customize-frame-head">
        <span class="customize-frame-title">Keys</span>
        <div class="customize-profile">
          <span class="customize-profile-name" title="Saved for ${THEORY_NAMES[theory]} only. Switch theory to edit the other board.${note ? ` ${note}` : ""}">${THEORY_NAMES[theory]} board</span>
          <button type="button" class="customize-reset-btn" id="btnResetCustomLayout" title="Restore the ${THEORY_NAMES[theory]} default board">↺ Reset</button>
        </div>
      </div>
      <div class="customize-svg-deck" id="customSvgDeck" data-view-mode="${shared.viewMode}">
        ${generateMasterSvg(cfg, { interactive: true, selected: selectedKey })}
      </div>
      <div class="customize-hint">
        <span>${selected
          ? `<strong>${selected.label}</strong> position sends <strong>${sent || "nothing"}</strong>. Pick the key it should send:`
          : "Click a key on the board, then pick the steno key it should send."}</span>
      </div>
      <div class="steno-palette${selected ? "" : " is-waiting"}" id="stenoPalette">${palette}</div>
    </div>
  `;

  const on = (id, action) => document.getElementById(id)?.addEventListener("click", action);
  on("btnToggleNumBar", toggleNumberBar);
  on("btnToggleLeftStar", toggleLeftStar);
  on("btnToggleRightStar", toggleRightStar);
  on("btnResetCustomLayout", resetCustomLayout);
  containerElement.querySelectorAll("[data-mode]").forEach(btn => btn.addEventListener("click", () => setViewMode(btn.dataset.mode)));
  containerElement.querySelectorAll("[data-idle]").forEach(btn => btn.addEventListener("click", () => setIdleLabels(btn.dataset.idle)));
  containerElement.querySelectorAll(".custom-key-group").forEach(group => group.addEventListener("click", event => {
    event.preventDefault(); event.stopPropagation();
    selectedKey = selectedKey === group.dataset.keyId ? "" : group.dataset.keyId;
    renderCustomizer();
  }));
  containerElement.querySelectorAll("[data-palette-key]").forEach(btn => btn.addEventListener("click", () => {
    if (selectedKey) assignKey(selectedKey, btn.dataset.paletteKey);
  }));
}

/**
 * Initialize the editor inside a DOM container
 */
export async function initCustomizer(mountEl) {
  containerElement = mountEl;
  await loadCustomLayout();
  renderCustomizer();
}

export function generateQwertyKeyboardSvg(config = getCustomLayoutConfig(), options = {}) {
  return renderQwertySvg(config, options);
}
