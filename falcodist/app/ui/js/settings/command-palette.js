// Non-blocking Monkeytype-style Settings Search Palette on top of settings-registry.js.
// - Grouped, non-repeating layout (choices show setting name once on left, options on right).
// - Live previews visual settings and removes the backdrop dim during live adjustments.
// - Visual sliders collapse into a slim top strip so ~90% of the live stage stays visible.
import { state } from "../core/state.js";
import { showToast } from "../core/ui.js";
import {
  getActiveContext,
  readSetting,
  formatSettingValue,
  clampRangeValue,
  previewSetting,
  cancelSettingPreview,
  writeSetting,
  searchSettings,
} from "./settings-registry.js";

const ICONS = {
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
  back: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>`,
  toggle: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="10" rx="5"/><circle cx="15" cy="12" r="2.5" fill="currentColor" stroke="none"/></svg>`,
  choice: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h13M8 12h13M8 18h13"/><circle cx="4" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1" fill="currentColor" stroke="none"/></svg>`,
  range: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="12" x2="20" y2="12"/><circle cx="14" cy="12" r="3" fill="currentColor" stroke="none"/></svg>`,
  action: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>`,
  reset: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`,
};

let root = null;
let panel = null;
let header = null;
let searchIconEl = null;
let backBtn = null;
let crumbEl = null;
let inputEl = null;
let modeBadge = null;
let bodyEl = null;
let footerEl = null;

// Palette view state
let isOpen = false;
let paletteSession = 0;
let suppressSettingsChange = false;
let previousFocus = null;
let query = "";
let savedQuery = "";
let drillEntry = null;        // when drilled into a choice setting
let customInputState = null;  // { entry, returnToDrill } when typing a custom choice value
let sliderState = null;       // { entry, initialValue, currentValue, dirty }
let bundleState = null;       // { entry, initialValue, currentValue, dirty } for multi-control strips
let navItems = [];            // flat list of keyboard-selectable targets in current render
let activeIndex = 0;
let activePreview = null;     // { entry, value } currently live-previewing a choice
let suppressPointerHover = false;
let cropGuidesOwned = false;
let liveToggleFlash = false;
let customFeedbackEl = null;
let customSaveBtn = null;
let shakeTimer = 0;
let adjustIdleTimer = 0;
const ADJUST_IDLE_MS = 3500;

function clearAdjusting() {
  clearTimeout(adjustIdleTimer);
  adjustIdleTimer = 0;
  root?.classList.remove("is-adjusting");
}

function pulseAdjusting() {
  if (!root || (!sliderState && !bundleState)) return;
  root.classList.add("is-adjusting");
  clearTimeout(adjustIdleTimer);
  adjustIdleTimer = setTimeout(() => {
    adjustIdleTimer = 0;
    root?.classList.remove("is-adjusting");
  }, ADJUST_IDLE_MS);
}

function setCropGuides(open) {
  if (cropGuidesOwned === !!open) return;
  cropGuidesOwned = !!open;
  document.dispatchEvent(new CustomEvent("book-crop-menu", { detail: { open: cropGuidesOwned } }));
}

const OTHER_OVERLAYS = [
  '[role="dialog"]:not(#settingsPalette):not([aria-hidden="true"])',
  '.voice-settings-drawer.open',
  '#curriculumModal',
  '#tocModal',
  '#customLessonPage',
  '#modelManagerModal',
  '#historyModal',
  '#layoutSettingsModal',
  '#bookPracticeResult:not([hidden])',
  '#englishResult:not([hidden])',
].join(", ");

function hasBlockingOverlay() {
  if (document.body.classList.contains("lapwing-book-open")) return true;
  return Array.from(document.querySelectorAll(OTHER_OVERLAYS)).some(node =>
    !node.hidden && !node.classList?.contains?.("hidden") &&
    node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden"
  );
}

function focusTypingInput() {
  if (!document.body.classList.contains("practice-mode")) return;
  const id = state.bookPractice ? "bookPracticeInput" : "practiceInput";
  document.getElementById(id)?.focus({ preventScroll: true });
}

function restoreFocusAfterClose() {
  const prev = previousFocus;
  previousFocus = null;
  if (hasBlockingOverlay()) {
    if (prev && prev.isConnected && !root?.contains(prev) && typeof prev.focus === "function") {
      prev.focus({ preventScroll: true });
    }
    return;
  }
  focusTypingInput();
}

function safeCancelPreview(entry) {
  suppressSettingsChange = true;
  try {
    cancelSettingPreview(entry);
  } finally {
    suppressSettingsChange = false;
  }
}

function clearChoicePreview() {
  if (!activePreview) return;
  const prev = activePreview;
  activePreview = null;
  safeCancelPreview(prev.entry);
  updateLiveVisualClass();
}

function applyChoicePreview(entry, choiceValue) {
  if (!entry?.liveVisual) {
    clearChoicePreview();
    return;
  }
  if (activePreview && activePreview.entry.id === entry.id && activePreview.value === choiceValue) {
    updateLiveVisualClass();
    return;
  }
  if (activePreview && activePreview.entry.id !== entry.id) {
    safeCancelPreview(activePreview.entry);
  }
  activePreview = { entry, value: choiceValue };
  suppressSettingsChange = true;
  try {
    previewSetting(entry, choiceValue);
  } finally {
    suppressSettingsChange = false;
  }
  updateLiveVisualClass();
}

function updateLiveVisualClass() {
  if (!root) return;
  const sliderLive = !!(sliderState && sliderState.entry.liveVisual);
  const bundleLive = !!(bundleState && bundleState.entry.liveVisual);
  const choiceLive = !!(activePreview && activePreview.entry.liveVisual);
  const drillLive = !!(drillEntry && drillEntry.liveVisual);
  root.classList.toggle("is-live-adjust", sliderLive || bundleLive || choiceLive || drillLive || liveToggleFlash);
  root.classList.toggle("is-slider-strip", !!(sliderState || bundleState));
  if (!sliderState && !bundleState) root.classList.remove("is-dragging");
}

function ensureMounted() {
  if (root) return;
  root = document.createElement("div");
  root.id = "settingsPalette";
  root.className = "sp-backdrop";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", "Settings Search");
  root.hidden = true;

  panel = document.createElement("div");
  panel.className = "sp-panel";

  header = document.createElement("div");
  header.className = "sp-header";

  searchIconEl = document.createElement("span");
  searchIconEl.className = "sp-search-icon";
  searchIconEl.setAttribute("aria-hidden", "true");
  searchIconEl.innerHTML = ICONS.search;

  backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "sp-back-btn";
  backBtn.setAttribute("aria-label", "Back");
  backBtn.title = "Back (Esc)";
  backBtn.innerHTML = ICONS.back;
  backBtn.hidden = true;
  backBtn.addEventListener("click", () => stepBack({ commitSlider: true }));

  crumbEl = document.createElement("span");
  crumbEl.className = "sp-crumb";
  crumbEl.hidden = true;

  inputEl = document.createElement("input");
  inputEl.id = "settingsPaletteInput";
  inputEl.className = "sp-input";
  inputEl.type = "text";
  inputEl.autocomplete = "off";
  inputEl.spellcheck = false;
  inputEl.placeholder = "Search settings or values…";
  inputEl.setAttribute("role", "combobox");
  inputEl.setAttribute("aria-autocomplete", "list");
  inputEl.setAttribute("aria-controls", "settingsPaletteList");
  inputEl.setAttribute("aria-expanded", "true");
  inputEl.setAttribute("aria-label", "Search settings");

  modeBadge = document.createElement("span");
  modeBadge.className = "sp-mode-badge";

  header.append(searchIconEl, backBtn, crumbEl, inputEl, modeBadge);

  bodyEl = document.createElement("div");
  bodyEl.id = "settingsPaletteList";
  bodyEl.className = "sp-body custom-scrollbar";
  bodyEl.setAttribute("role", "listbox");

  footerEl = document.createElement("div");
  footerEl.className = "sp-footer";

  panel.append(header, bodyEl, footerEl);
  root.append(panel);
  document.body.append(root);

  // Clicking backdrop closes palette (committing an open slider if changed).
  root.addEventListener("mousedown", (e) => {
    if (e.target !== root) return;
    e.preventDefault();
    closeSettingsPalette({ commitSlider: true });
  });

  // Clicking non-interactive chrome inside the panel keeps keyboard focus on the input.
  panel.addEventListener("mousedown", (e) => {
    if (sliderState || bundleState) return;
    const interactive = e.target.closest?.("input, button, [role='option']");
    if (!interactive && document.activeElement !== inputEl) {
      e.preventDefault();
      inputEl.focus({ preventScroll: true });
    }
  });

  // Mouse movement re-enables hover selection after keyboard navigation.
  panel.addEventListener("mousemove", () => {
    suppressPointerHover = false;
  });

  inputEl.addEventListener("input", () => {
    if (customInputState) {
      updateCustomInputFeedback();
      return;
    }
    query = inputEl.value;
    activeIndex = 0;
    liveToggleFlash = false;
    clearChoicePreview();
    render();
  });

  window.addEventListener("keydown", onPaletteKeyDown, true);

  // Stay synced if settings or mode change while open.
  document.addEventListener("settings-change", () => {
    if (!isOpen || suppressSettingsChange || sliderState || bundleState || customInputState) return;
    if (!activePreview) render({ preserveIndex: true });
  });
  document.addEventListener("book-practice-change", () => {
    if (isOpen) closeSettingsPalette({ commitSlider: false, restoreFocus: false });
  });
}

function setFooterHints(mode, { visible = true } = {}) {
  if (!footerEl) return;
  footerEl.hidden = !visible;
  if (!visible) return;
  if (mode === "slider") {
    footerEl.innerHTML =
      `<span><kbd>←</kbd><kbd>→</kbd> / wheel adjust</span>` +
      `<span><kbd>Shift</kbd> fast</span>` +
      `<span><kbd>Alt</kbd><kbd>←</kbd> back</span>` +
      `<span><kbd>Enter</kbd> save</span>` +
      `<span><kbd>Esc</kbd> undo</span>`;
  } else if (mode === "bundle") {
    footerEl.innerHTML =
      `<span><kbd>↑</kbd><kbd>↓</kbd> select</span>` +
      `<span><kbd>←</kbd><kbd>→</kbd> adjust</span>` +
      `<span><kbd>Alt</kbd><kbd>←</kbd> back</span>` +
      `<span><kbd>Enter</kbd> save</span>` +
      `<span><kbd>Esc</kbd> undo</span>`;
  } else if (mode === "custom") {
    footerEl.innerHTML =
      `<span><kbd>Enter</kbd> save</span>` +
      `<span><kbd>Esc</kbd> back</span>`;
  } else if (mode === "empty") {
    footerEl.innerHTML =
      `<span><kbd>Backspace</kbd> edit search</span>` +
      `<span><kbd>Esc</kbd> ${drillEntry ? "back" : "close"}</span>`;
  } else if (mode === "drill") {
    footerEl.innerHTML =
      `<span><kbd>↑</kbd><kbd>↓</kbd> or <kbd>Tab</kbd> select</span>` +
      `<span><kbd>Enter</kbd> confirm</span>` +
      `<span><kbd>Alt</kbd><kbd>←</kbd> / <kbd>Esc</kbd> back</span>`;
  } else {
    footerEl.innerHTML =
      `<span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>` +
      `<span><kbd>Enter</kbd> select</span>` +
      `<span><kbd>Alt</kbd><kbd>←</kbd><kbd>→</kbd> cycle / open</span>` +
      `<span><kbd>Esc</kbd> close</span>`;
  }
}

function syncHeader(ctx) {
  modeBadge.textContent = ctx.isBook ? "Book" : "Practice";
  modeBadge.dataset.mode = ctx.mode;

  if (sliderState || bundleState) {
    header.hidden = true;
    return;
  }
  header.hidden = false;

  if (customInputState) {
    const { entry } = customInputState;
    searchIconEl.hidden = true;
    backBtn.hidden = false;
    crumbEl.hidden = false;
    crumbEl.textContent = `${entry.label} › Custom`;
    inputEl.placeholder = entry.custom?.placeholder || "Enter custom value…";
  } else if (drillEntry) {
    searchIconEl.hidden = true;
    backBtn.hidden = false;
    crumbEl.hidden = false;
    crumbEl.textContent = `${drillEntry.category} › ${drillEntry.label}`;
    inputEl.placeholder = "Filter options…";
  } else {
    searchIconEl.hidden = false;
    backBtn.hidden = true;
    crumbEl.hidden = true;
    inputEl.placeholder = `Search ${ctx.isBook ? "Book" : "Practice"} & shared settings…`;
  }
}

function renderChoiceRows(entry, choices, currentValue, { showLeftLabel = true, includeCustom = true } = {}) {
  const groupEl = document.createElement("div");
  groupEl.className = "sp-choice-group";

  const left = document.createElement("div");
  left.className = "sp-choice-left";
  if (showLeftLabel) {
    const icon = document.createElement("span");
    icon.className = "sp-kind-icon sp-kind-choice";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = ICONS.choice;

    const meta = document.createElement("div");
    meta.className = "sp-choice-meta";
    const nameEl = document.createElement("span");
    nameEl.className = "sp-item-label";
    nameEl.textContent = entry.label;
    meta.append(nameEl);
    if (entry.isShared) {
      const tag = document.createElement("span");
      tag.className = "sp-shared-tag";
      tag.textContent = "Shared";
      meta.append(tag);
    }
    left.append(icon, meta);
  }

  const right = document.createElement("div");
  right.className = "sp-choice-options";

  for (const choice of choices) {
    const isCurrent = choice.value === currentValue;
    const idx = navItems.length;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = `sp-opt-${idx}`;
    btn.className = "sp-choice-opt" + (isCurrent ? " is-current" : "");
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", "false");
    btn.dataset.navIndex = String(idx);

    const arrow = document.createElement("span");
    arrow.className = "sp-cursor-mark";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "▸";

    if (choice.swatchBg) {
      const swatch = document.createElement("span");
      swatch.className = "sp-theme-swatch";
      swatch.style.background = choice.swatchBg;
      swatch.style.color = choice.swatchText || "#fff";
      swatch.textContent = choice.swatchIcon || "";
      btn.append(arrow, swatch);
    } else {
      btn.append(arrow);
    }

    const text = document.createElement("span");
    text.className = "sp-choice-label";
    text.textContent = choice.label;
    if (choice.fontFamily) text.style.fontFamily = choice.fontFamily;
    btn.append(text);

    if (isCurrent) {
      const check = document.createElement("span");
      check.className = "sp-check-mark";
      check.setAttribute("aria-hidden", "true");
      check.innerHTML = ICONS.check;
      btn.append(check);
    }

    btn.addEventListener("mouseenter", () => {
      if (suppressPointerHover) return;
      setActiveIndex(idx, { scroll: false });
    });
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      commitChoice(entry, choice.value);
    });

    navItems.push({ type: "choice-option", entry, value: choice.value, el: btn });
    right.append(btn);
  }

  if (includeCustom && entry.custom) {
    const isCustomCurrent = currentValue != null && !(entry.choices || []).some(c => c.value === currentValue);
    const idx = navItems.length;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = `sp-opt-${idx}`;
    btn.className = "sp-choice-opt sp-choice-custom" + (isCustomCurrent ? " is-current" : "");
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", "false");
    btn.dataset.navIndex = String(idx);

    const arrow = document.createElement("span");
    arrow.className = "sp-cursor-mark";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "▸";

    const text = document.createElement("span");
    text.className = "sp-choice-label";
    const formatted = isCustomCurrent ? entry.custom.format(currentValue) : "";
    text.textContent = isCustomCurrent ? `Custom (${formatted})…` : "Custom…";
    btn.append(arrow, text);

    if (isCustomCurrent) {
      const check = document.createElement("span");
      check.className = "sp-check-mark";
      check.setAttribute("aria-hidden", "true");
      check.innerHTML = ICONS.check;
      btn.append(check);
    }

    btn.addEventListener("mouseenter", () => {
      if (suppressPointerHover) return;
      setActiveIndex(idx, { scroll: false });
    });
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      enterCustomInput(entry);
    });

    navItems.push({ type: "choice-custom", entry, el: btn });
    right.append(btn);
  }

  groupEl.append(left, right);
  return groupEl;
}

function renderCompactRow(entry) {
  const idx = navItems.length;
  const value = readSetting(entry);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = `sp-opt-${idx}`;
  btn.className = "sp-row" + (entry.isInactiveMode ? " is-inactive-mode" : "");
  btn.setAttribute("role", "option");
  btn.setAttribute("aria-selected", "false");
  btn.dataset.navIndex = String(idx);

  const arrow = document.createElement("span");
  arrow.className = "sp-cursor-mark";
  arrow.setAttribute("aria-hidden", "true");
  arrow.textContent = "▸";

  const icon = document.createElement("span");
  const iconKind = entry.kind === "bundle" ? "range" : entry.kind;
  icon.className = `sp-kind-icon sp-kind-${iconKind}`;
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = ICONS[iconKind] || ICONS.choice;

  const label = document.createElement("span");
  label.className = "sp-item-label";
  label.textContent = entry.label;

  const right = document.createElement("span");
  right.className = "sp-row-right";

  if (entry.kind === "toggle") {
    const pill = document.createElement("span");
    pill.className = "sp-toggle-pill" + (value ? " is-on" : "");
    pill.textContent = value ? "on" : "off";
    right.append(pill);
  } else if (entry.kind === "choice") {
    const val = document.createElement("span");
    val.className = "sp-row-value";
    val.textContent = formatSettingValue(entry, value);
    const chev = document.createElement("span");
    chev.className = "sp-row-chev";
    chev.setAttribute("aria-hidden", "true");
    chev.textContent = "›";
    right.append(val, chev);
  } else if (entry.kind === "bundle") {
    const val = document.createElement("span");
    val.className = "sp-row-value sp-mono";
    val.textContent = formatSettingValue(entry, value);
    const chev = document.createElement("span");
    chev.className = "sp-row-chev";
    chev.setAttribute("aria-hidden", "true");
    chev.textContent = "›";
    right.append(val, chev);
  } else if (entry.kind === "range") {
    const val = document.createElement("span");
    val.className = "sp-row-value sp-mono";
    val.textContent = formatSettingValue(entry, value);
    right.append(val);
  } else {
    const hint = document.createElement("span");
    hint.className = "sp-row-hint";
    hint.textContent = formatSettingValue(entry);
    right.append(hint);
  }

  btn.append(arrow, icon, label, right);

  btn.addEventListener("mouseenter", () => {
    if (suppressPointerHover) return;
    setActiveIndex(idx, { scroll: false });
  });
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    activateNavItem(navItems[idx]);
  });

  navItems.push({ type: "row", entry, el: btn });
  return btn;
}

function renderSliderStrip() {
  const { entry, currentValue } = sliderState;
  bodyEl.replaceChildren();
  navItems = [];

  const strip = document.createElement("div");
  strip.className = "sp-slider-strip";

  const top = document.createElement("div");
  top.className = "sp-slider-top";

  const back = document.createElement("button");
  back.type = "button";
  back.className = "sp-back-btn";
  back.title = "Back & save";
  back.setAttribute("aria-label", "Back and save");
  back.innerHTML = ICONS.back;
  back.addEventListener("click", () => stepBack({ commitSlider: true }));

  const title = document.createElement("span");
  title.className = "sp-slider-title";
  const cat = document.createElement("span");
  cat.className = "sp-slider-cat";
  cat.textContent = entry.category;
  const sep = document.createElement("span");
  sep.className = "sp-slider-sep";
  sep.textContent = "›";
  const name = document.createElement("span");
  name.className = "sp-slider-name";
  name.textContent = entry.label;
  title.append(cat, sep, name);
  if (entry.isShared) {
    const tag = document.createElement("span");
    tag.className = "sp-shared-tag";
    tag.textContent = "Shared";
    title.append(tag);
  }

  const actions = document.createElement("div");
  actions.className = "sp-slider-actions";

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "sp-strip-btn";
  resetBtn.title = `Reset to default (${formatSettingValue(entry, entry.defaultValue)})`;
  resetBtn.innerHTML = `${ICONS.reset}<span>Reset</span>`;

  const doneBtn = document.createElement("button");
  doneBtn.type = "button";
  doneBtn.className = "sp-strip-btn is-primary";
  doneBtn.textContent = "Done";
  doneBtn.addEventListener("click", () => closeSettingsPalette({ commitSlider: true }));

  actions.append(resetBtn, doneBtn);
  top.append(back, title, actions);

  const controls = document.createElement("div");
  controls.className = "sp-slider-controls";

  const stepDown = document.createElement("button");
  stepDown.type = "button";
  stepDown.className = "sp-step-btn";
  stepDown.textContent = "−";
  stepDown.title = `Decrease (Shift: -${entry.bigStep})`;
  stepDown.setAttribute("aria-label", `Decrease ${entry.label}`);

  const rangeWrap = document.createElement("div");
  rangeWrap.className = "sp-range-wrap";

  const range = document.createElement("input");
  range.type = "range";
  range.className = "sp-range";
  range.min = String(entry.sliderMin);
  range.max = String(entry.sliderMax);
  range.step = String(entry.step);
  range.value = String(Math.min(entry.sliderMax, Math.max(entry.sliderMin, currentValue)));
  range.setAttribute("aria-label", entry.label);

  const stepUp = document.createElement("button");
  stepUp.type = "button";
  stepUp.className = "sp-step-btn";
  stepUp.textContent = "+";
  stepUp.title = `Increase (Shift: +${entry.bigStep})`;
  stepUp.setAttribute("aria-label", `Increase ${entry.label}`);

  const numWrap = document.createElement("div");
  numWrap.className = "sp-num-wrap";

  const numInput = document.createElement("input");
  numInput.type = "text";
  numInput.inputMode = entry.precision ? "decimal" : "numeric";
  numInput.className = "sp-num-input";
  numInput.value = entry.precision ? Number(currentValue).toFixed(entry.precision) : String(currentValue);
  numInput.setAttribute("aria-label", `${entry.label} value`);

  numWrap.append(numInput);
  if (entry.unit) {
    const unit = document.createElement("span");
    unit.className = "sp-num-unit";
    unit.textContent = entry.unit;
    numWrap.append(unit);
  }

  let formattedHint = null;
  if (entry.format) {
    formattedHint = document.createElement("span");
    formattedHint.className = "sp-formatted-pill";
    formattedHint.textContent = formatSettingValue(entry, currentValue);
  }

  const syncTrackFill = (val) => {
    const span = entry.sliderMax - entry.sliderMin;
    const clamped = Math.min(entry.sliderMax, Math.max(entry.sliderMin, val));
    const pct = span > 0 ? ((clamped - entry.sliderMin) / span) * 100 : 0;
    range.style.setProperty("--sp-fill", `${pct.toFixed(2)}%`);
  };

  const applyValue = (raw, { fromInput = false } = {}) => {
    const next = clampRangeValue(entry, raw);
    sliderState.currentValue = next;
    sliderState.dirty = next !== sliderState.initialValue;
    range.value = String(Math.min(entry.sliderMax, Math.max(entry.sliderMin, next)));
    syncTrackFill(next);
    if (!fromInput) {
      numInput.value = entry.precision ? Number(next).toFixed(entry.precision) : String(next);
    }
    if (formattedHint) formattedHint.textContent = formatSettingValue(entry, next);
    stepDown.disabled = next <= entry.min;
    stepUp.disabled = next >= entry.max;
    resetBtn.disabled = entry.defaultValue === undefined || next === entry.defaultValue;
    // Only live-preview visual settings while adjusting so run/lesson settings don't rebuild mid-drag.
    if (entry.liveVisual) {
      previewSetting(entry, next);
      pulseAdjusting();
    }
  };

  syncTrackFill(currentValue);
  stepDown.disabled = currentValue <= entry.min;
  stepUp.disabled = currentValue >= entry.max;
  resetBtn.disabled = entry.defaultValue === undefined || currentValue === entry.defaultValue;

  stepDown.addEventListener("click", (e) => {
    applyValue(sliderState.currentValue - (e.shiftKey ? entry.bigStep : entry.step));
    range.focus();
  });
  stepUp.addEventListener("click", (e) => {
    applyValue(sliderState.currentValue + (e.shiftKey ? entry.bigStep : entry.step));
    range.focus();
  });

  resetBtn.addEventListener("click", () => {
    if (entry.defaultValue !== undefined) applyValue(entry.defaultValue);
    range.focus();
  });

  // Track active pointer drag so the strip stays extra unobtrusive while sliding.
  const endDrag = () => root?.classList.remove("is-dragging");
  range.addEventListener("pointerdown", () => {
    if (entry.liveVisual) root?.classList.add("is-dragging");
  });
  range.addEventListener("pointerup", endDrag);
  range.addEventListener("pointercancel", endDrag);
  range.addEventListener("blur", endDrag);

  range.addEventListener("input", () => applyValue(range.value));
  range.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      const delta = e.shiftKey ? entry.bigStep : entry.step;
      applyValue(sliderState.currentValue - delta);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      const delta = e.shiftKey ? entry.bigStep : entry.step;
      applyValue(sliderState.currentValue + delta);
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
    } else if (/^[0-9.-]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Typing digits jumps smoothly into the numeric input box.
      e.preventDefault();
      e.stopPropagation();
      numInput.focus();
      numInput.value = e.key;
      numInput.dispatchEvent(new Event("input"));
    } else if (e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      stepBack({ commitSlider: true });
    }
  });

  // Mouse wheel on the slider strip smoothly nudges the value.
  strip.addEventListener("wheel", (e) => {
    e.preventDefault();
    const dir = e.deltaY < 0 ? 1 : -1;
    const delta = e.shiftKey ? entry.bigStep : entry.step;
    applyValue(sliderState.currentValue + dir * delta);
  }, { passive: false });

  numInput.addEventListener("input", () => {
    const cleaned = numInput.value.replace(entry.precision ? /[^0-9.-]/g : /[^0-9-]/g, "");
    if (cleaned !== numInput.value) numInput.value = cleaned;
    if (cleaned !== "" && cleaned !== "-" && cleaned !== "." && Number.isFinite(Number(cleaned))) {
      applyValue(Number(cleaned), { fromInput: true });
    }
  });
  numInput.addEventListener("blur", () => {
    if (!sliderState) return;
    const val = sliderState.currentValue;
    numInput.value = entry.precision ? Number(val).toFixed(entry.precision) : String(val);
  });

  rangeWrap.append(range);
  controls.append(stepDown, rangeWrap, stepUp, numWrap);
  if (formattedHint) controls.append(formattedHint);
  strip.append(top, controls);
  bodyEl.append(strip);

  setFooterHints("slider", { visible: true });
  updateLiveVisualClass();

  range.focus({ preventScroll: true });
}

function shallowEqualObj(a, b) {
  if (!a || !b) return a === b;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(k => a[k] === b[k]);
}

function renderBundleStrip() {
  const { entry } = bundleState;
  bodyEl.replaceChildren();
  navItems = [];

  const strip = document.createElement("div");
  strip.className = "sp-slider-strip sp-bundle-strip";

  const top = document.createElement("div");
  top.className = "sp-slider-top";

  const back = document.createElement("button");
  back.type = "button";
  back.className = "sp-back-btn";
  back.title = "Back & save";
  back.setAttribute("aria-label", "Back and save");
  back.innerHTML = ICONS.back;
  back.addEventListener("click", () => stepBack({ commitSlider: true }));

  const title = document.createElement("span");
  title.className = "sp-slider-title";
  const cat = document.createElement("span");
  cat.className = "sp-slider-cat";
  cat.textContent = entry.category;
  const sep = document.createElement("span");
  sep.className = "sp-slider-sep";
  sep.textContent = "›";
  const name = document.createElement("span");
  name.className = "sp-slider-name";
  name.textContent = entry.label;
  title.append(cat, sep, name);

  const actions = document.createElement("div");
  actions.className = "sp-slider-actions";

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "sp-strip-btn";
  resetBtn.title = "Reset to defaults";
  resetBtn.innerHTML = `${ICONS.reset}<span>Reset</span>`;

  const doneBtn = document.createElement("button");
  doneBtn.type = "button";
  doneBtn.className = "sp-strip-btn is-primary";
  doneBtn.textContent = "Done";
  doneBtn.addEventListener("click", () => closeSettingsPalette({ commitSlider: true }));

  actions.append(resetBtn, doneBtn);
  top.append(back, title, actions);

  const rowsHost = document.createElement("div");
  rowsHost.className = "sp-bundle-rows";

  let sliderRefs = new Map();
  let toggleRefs = new Map();
  let choiceButtons = [];
  let activeBundleStep = 0;

  const isLinkedMargins = () => entry.id === "display.margins" && !!bundleState?.currentValue?.linked;

  const getFocusSteps = () => {
    const steps = [];
    const linkedPair = isLinkedMargins();
    for (const btn of choiceButtons) {
      steps.push({
        rowEls: [btn],
        focusEl: btn,
        kind: "choice",
        field: btn.dataset.bundleChoice?.split(":")[0] || "",
        matchTokens: [btn.textContent.trim().toLowerCase()],
        linkedPair: false,
      });
    }
    const leftRef = sliderRefs.get("left");
    const rightRef = sliderRefs.get("right");
    for (const [field, ref] of sliderRefs) {
      if (linkedPair && field === "left" && leftRef && rightRef) {
        steps.push({
          rowEls: [leftRef.row, rightRef.row],
          focusEl: leftRef.range,
          kind: "slider",
          field: "left",
          step: leftRef.step,
          bigStep: leftRef.bigStep,
          matchTokens: ["left", "right", "margin", "margins"],
          linkedPair: true,
        });
      } else if (linkedPair && field === "right" && leftRef && rightRef) {
        continue;
      } else {
        steps.push({
          rowEls: [ref.row],
          focusEl: ref.range,
          kind: "slider",
          field,
          step: ref.step,
          bigStep: ref.bigStep,
          matchTokens: [field.toLowerCase(), ref.label.toLowerCase()],
          linkedPair: false,
        });
      }
    }
    for (const [field, ref] of toggleRefs) {
      steps.push({
        rowEls: [ref.btn],
        focusEl: ref.btn,
        kind: "toggle",
        field,
        matchTokens: [field.toLowerCase(), "link", "l=r"],
        linkedPair: false,
      });
    }
    return steps;
  };

  const getActiveStep = () => {
    const steps = getFocusSteps();
    if (!steps.length) return null;
    const activeEl = document.activeElement;
    let idx = steps.findIndex(step =>
      step.focusEl === activeEl || step.rowEls.some(r => r === activeEl || r.contains(activeEl)),
    );
    if (idx < 0) idx = Math.max(0, Math.min(activeBundleStep, steps.length - 1));
    activeBundleStep = idx;
    return steps[idx];
  };

  const syncFocusHighlight = () => {
    const steps = getFocusSteps();
    rowsHost.classList.toggle("is-linked-pair", isLinkedMargins());
    rowsHost.querySelectorAll(".is-focused, .is-linked-focus").forEach(el => {
      el.classList.remove("is-focused", "is-linked-focus");
    });
    const step = getActiveStep();
    if (!step) return;
    for (const el of step.rowEls) {
      el.classList.add("is-focused");
      if (step.linkedPair) el.classList.add("is-linked-focus");
    }
  };

  const moveBundleFocus = (delta) => {
    const steps = getFocusSteps();
    if (!steps.length) return;
    const activeEl = document.activeElement;
    let idx = steps.findIndex(step =>
      step.focusEl === activeEl || step.rowEls.some(r => r === activeEl || r.contains(activeEl)),
    );
    if (idx < 0) idx = activeBundleStep;
    const nextIdx = ((idx + delta) % steps.length + steps.length) % steps.length;
    activeBundleStep = nextIdx;
    steps[nextIdx].focusEl.focus({ preventScroll: true });
    syncFocusHighlight();
  };

  const nudgeActiveSlider = (dir, fast = false) => {
    const step = getActiveStep();
    if (!step || step.kind !== "slider") return;
    const delta = dir * (fast ? step.bigStep : step.step);
    updateField(step.field, (Number(bundleState.currentValue[step.field]) || 0) + delta, { soloAdjust: true });
  };

  const setActiveToggle = (nextVal) => {
    const step = getActiveStep();
    if (!step || step.kind !== "toggle") return;
    if (!!bundleState.currentValue[step.field] === !!nextVal) return;
    updateField(step.field, !!nextVal);
    step.focusEl.focus({ preventScroll: true });
  };

  const cycleActiveChoice = (dir) => {
    const step = getActiveStep();
    if (!step || step.kind !== "choice" || !choiceButtons.length) return;
    const field = step.field;
    const values = choiceButtons.map(b => b.dataset.bundleChoice?.split(":")[1]).filter(Boolean);
    if (values.length < 2) return;
    const curIdx = values.indexOf(String(bundleState.currentValue[field]));
    const nextIdx = curIdx < 0 ? 0 : ((curIdx + dir) % values.length + values.length) % values.length;
    const nextVal = values[nextIdx];
    updateField(field, nextVal, {
      rebuild: true,
      focusSelector: `[data-bundle-choice="${field}:${nextVal}"]`,
    });
  };

  const syncReset = () => {
    resetBtn.disabled = entry.defaultValue === undefined || shallowEqualObj(bundleState.currentValue, entry.defaultValue);
  };

  const syncLiveControls = ({ skipInputField = null } = {}) => {
    const cur = bundleState.currentValue;
    for (const [field, ref] of sliderRefs) {
      const val = Number(cur[field]) || 0;
      const span = ref.max - ref.min;
      const pct = span > 0 ? ((Math.min(ref.max, Math.max(ref.min, val)) - ref.min) / span) * 100 : 0;
      ref.range.value = String(val);
      ref.range.style.setProperty("--sp-fill", `${pct.toFixed(2)}%`);
      if (skipInputField !== field) ref.numInput.value = String(val);
      ref.stepDown.disabled = val <= ref.min;
      const nextUp = entry.normalize ? entry.normalize({ ...cur, [field]: val + ref.step }, field, entry.ctx)[field] : Math.min(ref.max, val + ref.step);
      ref.stepUp.disabled = val >= ref.max || nextUp <= val;
    }
    for (const [field, ref] of toggleRefs) {
      const on = !!cur[field];
      ref.pill.classList.toggle("is-on", on);
      ref.pill.textContent = on ? "on" : "off";
      ref.btn.setAttribute("aria-pressed", String(on));
    }
    syncReset();
    syncFocusHighlight();
  };

  const updateField = (field, rawValue, { fromInput = false, rebuild = false, focusSelector = null, soloAdjust = false } = {}) => {
    const draft = { ...bundleState.currentValue, [field]: rawValue };
    const next = entry.normalize ? entry.normalize(draft, field, entry.ctx) : draft;
    bundleState.currentValue = next;
    bundleState.dirty = !shallowEqualObj(next, bundleState.initialValue);
    if (entry.liveVisual) {
      suppressSettingsChange = true;
      try {
        previewSetting(entry, next);
      } finally {
        suppressSettingsChange = false;
      }
      if (soloAdjust) pulseAdjusting();
    }
    if (rebuild) {
      buildRows();
      if (focusSelector) rowsHost.querySelector(focusSelector)?.focus({ preventScroll: true });
      syncFocusHighlight();
    } else {
      syncLiveControls({ skipInputField: fromInput ? field : null });
    }
  };

  const buildRows = () => {
    rowsHost.replaceChildren();
    sliderRefs = new Map();
    toggleRefs = new Map();
    choiceButtons = [];
    const controls = entry.controls(bundleState.currentValue, entry.ctx);

    for (const ctrl of controls) {
      if (ctrl.type === "choice") {
        const group = document.createElement("div");
        group.className = "sp-bundle-choice";

        const labelEl = document.createElement("span");
        labelEl.className = "sp-bundle-label";
        labelEl.textContent = ctrl.label;

        const opts = document.createElement("div");
        opts.className = "sp-bundle-choice-opts";
        opts.setAttribute("role", "radiogroup");
        opts.setAttribute("aria-label", ctrl.label);

        const activeVal = bundleState.currentValue[ctrl.field];
        for (const opt of ctrl.options) {
          const isCurrent = opt.value === activeVal;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "sp-choice-opt sp-bundle-choice-opt" + (isCurrent ? " is-current" : "");
          btn.dataset.bundleChoice = `${ctrl.field}:${opt.value}`;
          btn.setAttribute("role", "radio");
          btn.setAttribute("aria-checked", String(isCurrent));

          const text = document.createElement("span");
          text.className = "sp-choice-label";
          text.textContent = opt.label;
          btn.append(text);

          if (isCurrent) {
            const check = document.createElement("span");
            check.className = "sp-check-mark";
            check.setAttribute("aria-hidden", "true");
            check.innerHTML = ICONS.check;
            btn.append(check);
          }

          btn.addEventListener("click", () => {
            if (bundleState.currentValue[ctrl.field] === opt.value) return;
            updateField(ctrl.field, opt.value, {
              rebuild: true,
              focusSelector: `[data-bundle-choice="${ctrl.field}:${opt.value}"]`,
            });
          });
          choiceButtons.push(btn);
          opts.append(btn);
        }

        group.append(labelEl, opts);
        rowsHost.append(group);
        continue;
      }

      if (ctrl.type === "toggle") {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "sp-bundle-toggle";
        row.dataset.bundleField = ctrl.field;

        const labelEl = document.createElement("span");
        labelEl.className = "sp-bundle-label";
        labelEl.textContent = ctrl.label;

        const pill = document.createElement("span");
        pill.className = "sp-toggle-pill";
        row.append(labelEl, pill);

        row.addEventListener("click", () => {
          updateField(ctrl.field, !bundleState.currentValue[ctrl.field]);
          row.focus({ preventScroll: true });
        });

        toggleRefs.set(ctrl.field, { btn: row, pill });
        rowsHost.append(row);
        continue;
      }

      if (ctrl.type === "slider") {
        const row = document.createElement("div");
        row.className = "sp-bundle-slider-row";
        row.dataset.bundleField = ctrl.field;

        const labelEl = document.createElement("span");
        labelEl.className = "sp-bundle-label";
        labelEl.textContent = ctrl.label;

        const stepDown = document.createElement("button");
        stepDown.type = "button";
        stepDown.className = "sp-step-btn";
        stepDown.textContent = "−";
        stepDown.title = `Decrease ${ctrl.label} (Shift: -${ctrl.bigStep})`;
        stepDown.setAttribute("aria-label", `Decrease ${ctrl.label}`);

        const rangeWrap = document.createElement("div");
        rangeWrap.className = "sp-range-wrap";

        const range = document.createElement("input");
        range.type = "range";
        range.className = "sp-range";
        range.min = String(ctrl.min);
        range.max = String(ctrl.max);
        range.step = String(ctrl.step ?? 1);
        range.setAttribute("aria-label", ctrl.label);

        const stepUp = document.createElement("button");
        stepUp.type = "button";
        stepUp.className = "sp-step-btn";
        stepUp.textContent = "+";
        stepUp.title = `Increase ${ctrl.label} (Shift: +${ctrl.bigStep})`;
        stepUp.setAttribute("aria-label", `Increase ${ctrl.label}`);

        const numWrap = document.createElement("div");
        numWrap.className = "sp-num-wrap";

        const numInput = document.createElement("input");
        numInput.type = "text";
        numInput.inputMode = "numeric";
        numInput.className = "sp-num-input";
        numInput.setAttribute("aria-label", `${ctrl.label} value`);
        numWrap.append(numInput);

        if (ctrl.unit) {
          const unit = document.createElement("span");
          unit.className = "sp-num-unit";
          unit.textContent = ctrl.unit;
          numWrap.append(unit);
        }

        const step = ctrl.step ?? 1;
        const bigStep = ctrl.bigStep ?? step * 5;

        stepDown.addEventListener("click", (e) => {
          range.focus({ preventScroll: true });
          syncFocusHighlight();
          updateField(ctrl.field, (Number(bundleState.currentValue[ctrl.field]) || 0) - (e.shiftKey ? bigStep : step), { soloAdjust: true });
        });
        stepUp.addEventListener("click", (e) => {
          range.focus({ preventScroll: true });
          syncFocusHighlight();
          updateField(ctrl.field, (Number(bundleState.currentValue[ctrl.field]) || 0) + (e.shiftKey ? bigStep : step), { soloAdjust: true });
        });

        const endDrag = () => root?.classList.remove("is-dragging");
        range.addEventListener("pointerdown", () => {
          range.focus({ preventScroll: true });
          syncFocusHighlight();
          if (entry.liveVisual) {
            root?.classList.add("is-dragging");
            pulseAdjusting();
          }
        });
        range.addEventListener("pointerup", endDrag);
        range.addEventListener("pointercancel", endDrag);
        range.addEventListener("blur", endDrag);

        range.addEventListener("input", () => {
          if (document.activeElement !== range) range.focus({ preventScroll: true });
          syncFocusHighlight();
          updateField(ctrl.field, Number(range.value), { soloAdjust: true });
        });
        range.addEventListener("keydown", (e) => {
          if (/^[0-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            numInput.focus();
            numInput.value = e.key;
            numInput.dispatchEvent(new Event("input"));
          }
        });

        row.addEventListener("wheel", (e) => {
          e.preventDefault();
          range.focus({ preventScroll: true });
          syncFocusHighlight();
          const dir = e.deltaY < 0 ? 1 : -1;
          updateField(ctrl.field, (Number(bundleState.currentValue[ctrl.field]) || 0) + dir * (e.shiftKey ? bigStep : step), { soloAdjust: true });
        }, { passive: false });

        numInput.addEventListener("input", () => {
          const cleaned = numInput.value.replace(/[^0-9]/g, "");
          if (cleaned !== numInput.value) numInput.value = cleaned;
          if (cleaned !== "" && Number.isFinite(Number(cleaned))) {
            updateField(ctrl.field, Number(cleaned), { fromInput: true, soloAdjust: true });
          }
        });
        numInput.addEventListener("blur", () => {
          if (!bundleState) return;
          numInput.value = String(bundleState.currentValue[ctrl.field] ?? 0);
        });

        rangeWrap.append(range);
        row.append(labelEl, stepDown, rangeWrap, stepUp, numWrap);
        rowsHost.append(row);
        sliderRefs.set(ctrl.field, { row, range, numInput, stepDown, stepUp, min: ctrl.min, max: ctrl.max, step, bigStep, label: ctrl.label });
      }
    }

    syncLiveControls();
  };

  rowsHost.addEventListener("focusin", syncFocusHighlight);

  resetBtn.addEventListener("click", () => {
    if (!entry.defaultValue) return;
    const prevBehavior = bundleState.currentValue.behavior;
    bundleState.currentValue = { ...entry.defaultValue };
    bundleState.dirty = !shallowEqualObj(bundleState.currentValue, bundleState.initialValue);
    if (entry.liveVisual) {
      suppressSettingsChange = true;
      try {
        previewSetting(entry, bundleState.currentValue);
      } finally {
        suppressSettingsChange = false;
      }
    }
    if (prevBehavior !== bundleState.currentValue.behavior) buildRows();
    else syncLiveControls();
  });

  bundleState.moveFocus = moveBundleFocus;
  bundleState.syncFocus = syncFocusHighlight;
  bundleState.getActiveStep = getActiveStep;
  bundleState.nudgeActiveSlider = nudgeActiveSlider;
  bundleState.setActiveToggle = setActiveToggle;
  bundleState.cycleActiveChoice = cycleActiveChoice;

  buildRows();
  strip.append(top, rowsHost);
  bodyEl.append(strip);

  setFooterHints("bundle", { visible: true });
  updateLiveVisualClass();

  // Auto-select the sub-control matching the user's search query (e.g. "bottom", "link", "line").
  const steps = getFocusSteps();
  const qTokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let initialIdx = 0;
  if (qTokens.length) {
    const hitIdx = steps.findIndex(step =>
      qTokens.some(t => step.matchTokens?.some(m => m === t || m.startsWith(t))),
    );
    if (hitIdx >= 0) initialIdx = hitIdx;
  }
  activeBundleStep = initialIdx;
  steps[initialIdx]?.focusEl?.focus({ preventScroll: true });
  syncFocusHighlight();
}

function renderCustomInputBody() {
  const { entry } = customInputState;
  bodyEl.replaceChildren();
  navItems = [];

  const box = document.createElement("div");
  box.className = "sp-custom-panel";

  customFeedbackEl = document.createElement("div");
  customFeedbackEl.className = "sp-custom-feedback";

  customSaveBtn = document.createElement("button");
  customSaveBtn.type = "button";
  customSaveBtn.className = "sp-strip-btn is-primary";
  customSaveBtn.textContent = "Apply";
  customSaveBtn.addEventListener("click", () => void submitCustomInput());

  box.append(customFeedbackEl, customSaveBtn);
  bodyEl.append(box);

  updateCustomInputFeedback();
  setFooterHints("custom", { visible: true });
  updateLiveVisualClass();
}

function updateCustomInputFeedback() {
  if (!customInputState || !customFeedbackEl) return;
  const { entry } = customInputState;
  const raw = inputEl.value;
  if (!raw.trim()) {
    customFeedbackEl.className = "sp-custom-feedback";
    customFeedbackEl.textContent = entry.custom.hint || "";
    if (customSaveBtn) customSaveBtn.disabled = true;
    return;
  }
  const parsed = entry.custom.parse(raw, entry);
  if (parsed.ok) {
    customFeedbackEl.className = "sp-custom-feedback is-valid";
    customFeedbackEl.textContent = `Sets ${entry.label} to ${entry.custom.format(parsed.value)}`;
    if (customSaveBtn) customSaveBtn.disabled = false;
  } else {
    customFeedbackEl.className = "sp-custom-feedback is-error";
    customFeedbackEl.textContent = parsed.error;
    if (customSaveBtn) customSaveBtn.disabled = true;
  }
}

async function submitCustomInput() {
  if (!customInputState) return;
  const { entry } = customInputState;
  const parsed = entry.custom.parse(inputEl.value, entry);
  if (!parsed.ok) {
    updateCustomInputFeedback();
    panel?.classList.remove("is-shake");
    void panel?.offsetWidth;
    panel?.classList.add("is-shake");
    clearTimeout(shakeTimer);
    shakeTimer = setTimeout(() => panel?.classList.remove("is-shake"), 360);
    return;
  }
  customInputState = null;
  await commitChoice(entry, parsed.value);
}

function render({ preserveIndex = false } = {}) {
  const ctx = getActiveContext();
  syncHeader(ctx);

  if (sliderState) {
    renderSliderStrip();
    return;
  }

  if (bundleState) {
    renderBundleStrip();
    return;
  }

  if (customInputState) {
    renderCustomInputBody();
    return;
  }

  bodyEl.replaceChildren();
  navItems = [];
  const hasQuery = query.trim().length > 0;

  // Drilled into one choice setting: show setting name once on left, filtered choices on right.
  if (drillEntry) {
    const q = query.trim().toLowerCase();
    const allChoices = drillEntry.choices || [];
    const filtered = q
      ? allChoices.filter(c =>
          c.label.toLowerCase().includes(q) || String(c.value).toLowerCase().includes(q))
      : allChoices;
    const showCustom = !!drillEntry.custom && (!q || "custom".includes(q));
    const currentValue = readSetting(drillEntry);

    if (!filtered.length && !showCustom) {
      const empty = document.createElement("div");
      empty.className = "sp-empty";
      empty.textContent = "No matching options";
      bodyEl.append(empty);
      setFooterHints("empty", { visible: true });
    } else {
      bodyEl.append(renderChoiceRows(drillEntry, filtered, currentValue, {
        showLeftLabel: true,
        includeCustom: showCustom,
      }));
      setFooterHints("drill", { visible: !hasQuery });
    }

    if (!preserveIndex) {
      const curIdx = navItems.findIndex(item => item.type === "choice-option" && item.value === currentValue);
      const customIdx = curIdx < 0 && drillEntry.custom
        ? navItems.findIndex(item => item.type === "choice-custom")
        : -1;
      activeIndex = curIdx >= 0 ? curIdx : (customIdx >= 0 ? customIdx : 0);
    } else {
      activeIndex = Math.max(0, Math.min(activeIndex, navItems.length - 1));
    }
    applyActiveVisual({ scroll: true, preview: false });
    updateLiveVisualClass();
    return;
  }

  // Root browse / search
  const { groups, total } = searchSettings(query, ctx);
  if (!total) {
    const empty = document.createElement("div");
    empty.className = "sp-empty";
    empty.textContent = `No settings matching "${query.trim()}" in ${ctx.isBook ? "Book" : "Practice"} mode`;
    bodyEl.append(empty);
    setFooterHints("empty", { visible: true });
    inputEl?.removeAttribute("aria-activedescendant");
    updateLiveVisualClass();
    return;
  }

  let preferredIndex = -1;
  let isFirstItem = true;
  for (const group of groups) {
    const section = document.createElement("div");
    section.className = "sp-section";

    const heading = document.createElement("div");
    heading.className = "sp-section-head";
    const title = document.createElement("span");
    title.textContent = group.category;
    heading.append(title);
    if (group.shared) {
      const shared = document.createElement("span");
      shared.className = "sp-shared-tag";
      shared.textContent = "Shared";
      heading.append(shared);
    }
    section.append(heading);

    group.items.forEach((item, i) => {
      const { entry, autoExpand, matchedChoices, directChoiceMatch } = item;
      const topHit = isFirstItem;
      isFirstItem = false;
      if (entry.kind === "choice" && autoExpand && entry.choices?.length) {
        if (i > 0) {
          const divider = document.createElement("div");
          divider.className = "sp-group-divider";
          section.append(divider);
        }
        const currentValue = readSetting(entry);
        // When user searched a specific value (e.g. "sepia" or "5k"), narrow long lists to matches;
        // for short lists (<= 8), keep all options visible with the matching one pre-highlighted.
        const shownChoices = directChoiceMatch && matchedChoices.length && entry.choices.length > 8
          ? matchedChoices
          : entry.choices;
        const startIdx = navItems.length;
        section.append(renderChoiceRows(entry, shownChoices, currentValue, { showLeftLabel: true }));
        if (topHit && preferredIndex === -1) {
          if (directChoiceMatch && matchedChoices.length) {
            const mIdx = shownChoices.findIndex(c => c === matchedChoices[0]);
            if (mIdx >= 0) preferredIndex = startIdx + mIdx;
          } else {
            const cIdx = shownChoices.findIndex(c => c.value === currentValue);
            preferredIndex = cIdx >= 0 ? startIdx + cIdx : startIdx;
          }
        }
      } else {
        const startIdx = navItems.length;
        section.append(renderCompactRow(entry));
        if (topHit && preferredIndex === -1) preferredIndex = startIdx;
      }
    });

    bodyEl.append(section);
  }

  // Show shortcut guide when empty or no results; hide it while active search results are displayed.
  setFooterHints("root", { visible: !hasQuery });
  if (!preserveIndex) {
    activeIndex = preferredIndex >= 0 ? preferredIndex : 0;
  } else {
    activeIndex = Math.max(0, Math.min(activeIndex, navItems.length - 1));
  }
  applyActiveVisual({ scroll: true, preview: false });
  updateLiveVisualClass();
}

function scrollItemIntoView(el) {
  if (!bodyEl || !el) return;
  const containerRect = bodyEl.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  // If this is the first item in a section, include its section heading above it.
  const section = el.closest(".sp-section");
  const isFirstInSection = section && section.querySelector("[role='option']") === el;
  const topTargetRect = isFirstInSection
    ? (section.querySelector(".sp-section-head")?.getBoundingClientRect() || elRect)
    : elRect;

  const pad = 8;
  if (topTargetRect.top < containerRect.top + pad) {
    bodyEl.scrollTop += topTargetRect.top - containerRect.top - pad;
  } else if (elRect.bottom > containerRect.bottom - pad) {
    bodyEl.scrollTop += elRect.bottom - containerRect.bottom + pad;
  }
}

function setActiveIndex(nextIndex, { scroll = true, preview = true } = {}) {
  if (!navItems.length) return;
  const wrapped = ((nextIndex % navItems.length) + navItems.length) % navItems.length;
  activeIndex = wrapped;
  applyActiveVisual({ scroll, preview });
}

function applyActiveVisual({ scroll = true, preview = true } = {}) {
  navItems.forEach((item, i) => {
    const highlighted = i === activeIndex;
    item.el.classList.toggle("is-highlighted", highlighted);
    item.el.setAttribute("aria-selected", String(highlighted));
  });
  const active = navItems[activeIndex];
  if (!active) {
    inputEl?.removeAttribute("aria-activedescendant");
    clearChoicePreview();
    return;
  }
  if (active.el.id) inputEl?.setAttribute("aria-activedescendant", active.el.id);
  if (scroll) scrollItemIntoView(active.el);
  if (preview && active.type === "choice-option" && active.entry.liveVisual) {
    applyChoicePreview(active.entry, active.value);
  } else if (preview) {
    clearChoicePreview();
  }
}

async function commitChoice(entry, value) {
  const session = paletteSession;
  activePreview = null;
  try {
    await writeSetting(entry, value);
  } catch (err) {
    console.warn("[SettingsPalette] Save failed:", err);
    showToast(err?.message || "Could not save setting", "error");
    safeCancelPreview(entry);
    return;
  }
  if (!isOpen || session !== paletteSession) return;
  closeSettingsPalette({ commitSlider: false });
}

async function toggleEntry(entry) {
  const session = paletteSession;
  const next = !readSetting(entry);
  if (entry.liveVisual) {
    liveToggleFlash = true;
    updateLiveVisualClass();
  }
  try {
    await writeSetting(entry, next);
  } catch (err) {
    console.warn("[SettingsPalette] Toggle failed:", err);
    showToast(err?.message || "Could not save setting", "error");
    return;
  }
  if (!isOpen || session !== paletteSession) return;
  render({ preserveIndex: true });
}

async function cycleChoiceInline(entry, dir) {
  const choices = entry.choices || [];
  if (!choices.length) return;
  const session = paletteSession;
  clearChoicePreview();
  const current = readSetting(entry);
  const curIdx = choices.findIndex(c => c.value === current);
  const nextIdx = curIdx < 0
    ? (dir > 0 ? 0 : choices.length - 1)
    : ((curIdx + dir) % choices.length + choices.length) % choices.length;
  const nextValue = choices[nextIdx].value;
  if (entry.liveVisual) {
    liveToggleFlash = true;
    updateLiveVisualClass();
  }
  try {
    await writeSetting(entry, nextValue);
  } catch (err) {
    console.warn("[SettingsPalette] Cycle failed:", err);
    showToast(err?.message || "Could not save setting", "error");
    return;
  }
  if (!isOpen || session !== paletteSession) return;
  render({ preserveIndex: true });
}

function enterDrill(entry) {
  clearChoicePreview();
  savedQuery = query;
  drillEntry = entry;
  customInputState = null;
  query = "";
  inputEl.value = "";
  activeIndex = 0;
  render();
  inputEl.focus();
}

function enterCustomInput(entry) {
  clearChoicePreview();
  liveToggleFlash = false;
  const currentValue = readSetting(entry);
  customInputState = { entry, returnToDrill: !!drillEntry };
  const initial = entry.custom?.toInput ? entry.custom.toInput(currentValue) : String(currentValue ?? "");
  inputEl.value = initial;
  render();
  requestAnimationFrame(() => {
    inputEl.focus({ preventScroll: true });
    inputEl.select();
  });
}

function enterSlider(entry) {
  clearChoicePreview();
  liveToggleFlash = false;
  bundleState = null;
  const initialValue = Number(readSetting(entry));
  sliderState = {
    entry,
    initialValue: Number.isFinite(initialValue) ? initialValue : (entry.defaultValue ?? entry.min),
    currentValue: Number.isFinite(initialValue) ? initialValue : (entry.defaultValue ?? entry.min),
    dirty: false,
  };
  if (entry.showCropGuides) setCropGuides(true);
  render();
}

function enterBundle(entry) {
  clearChoicePreview();
  liveToggleFlash = false;
  sliderState = null;
  const initialValue = { ...(readSetting(entry) || {}) };
  bundleState = {
    entry,
    initialValue,
    currentValue: { ...initialValue },
    dirty: false,
  };
  if (entry.showCropGuides) setCropGuides(true);
  render();
}

async function finishSlider({ commit = true } = {}) {
  if (!sliderState) return;
  const { entry, currentValue, dirty } = sliderState;
  sliderState = null;
  if (cropGuidesOwned) setCropGuides(false);
  if (commit && dirty) {
    try {
      await writeSetting(entry, currentValue);
    } catch (err) {
      console.warn("[SettingsPalette] Slider save failed:", err);
      showToast(err?.message || "Could not save setting", "error");
      safeCancelPreview(entry);
    }
  } else {
    safeCancelPreview(entry);
  }
}

async function finishBundle({ commit = true } = {}) {
  if (!bundleState) return;
  const { entry, currentValue, dirty } = bundleState;
  bundleState = null;
  if (cropGuidesOwned) setCropGuides(false);
  if (commit && dirty) {
    try {
      await writeSetting(entry, currentValue);
    } catch (err) {
      console.warn("[SettingsPalette] Bundle save failed:", err);
      showToast(err?.message || "Could not save setting", "error");
      safeCancelPreview(entry);
    }
  } else {
    safeCancelPreview(entry);
  }
}

function activateNavItem(item) {
  if (!item) return;
  if (item.type === "choice-option") {
    void commitChoice(item.entry, item.value);
    return;
  }
  if (item.type === "choice-custom") {
    enterCustomInput(item.entry);
    return;
  }
  const { entry } = item;
  if (entry.kind === "toggle") {
    void toggleEntry(entry);
  } else if (entry.kind === "choice") {
    enterDrill(entry);
  } else if (entry.kind === "range") {
    enterSlider(entry);
  } else if (entry.kind === "bundle") {
    enterBundle(entry);
  } else if (entry.kind === "action") {
    closeSettingsPalette({ commitSlider: false, restoreFocus: false });
    void writeSetting(entry);
  }
}

async function stepBack({ commitSlider = false } = {}) {
  clearAdjusting();
  if (sliderState) {
    const session = paletteSession;
    await finishSlider({ commit: commitSlider });
    if (!isOpen || session !== paletteSession) return;
    render({ preserveIndex: true });
    inputEl.focus();
    return;
  }
  if (bundleState) {
    const session = paletteSession;
    await finishBundle({ commit: commitSlider });
    if (!isOpen || session !== paletteSession) return;
    render({ preserveIndex: true });
    inputEl.focus();
    return;
  }
  if (customInputState) {
    const returnToDrill = customInputState.returnToDrill;
    customInputState = null;
    if (!returnToDrill) drillEntry = null;
    inputEl.value = query;
    render({ preserveIndex: false });
    inputEl.focus();
    return;
  }
  if (drillEntry) {
    clearChoicePreview();
    drillEntry = null;
    query = savedQuery;
    inputEl.value = query;
    render({ preserveIndex: false });
    inputEl.focus();
    return;
  }
  closeSettingsPalette({ commitSlider: false });
}

function onPaletteKeyDown(e) {
  if (!isOpen) return;

  const keyLower = e.key.toLowerCase();

  if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && keyLower === "p") {
    e.preventDefault();
    e.stopImmediatePropagation();
    void closeSettingsPalette({ commitSlider: true });
    return;
  }

  if (e.key === "Escape") {
    e.preventDefault();
    e.stopImmediatePropagation();
    void stepBack({ commitSlider: false });
    return;
  }

  if (sliderState) {
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopImmediatePropagation();
      void stepBack({ commitSlider: true });
      return;
    }
    if (e.key === "Enter" && !e.target?.closest?.("button")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      void closeSettingsPalette({ commitSlider: true });
    }
    return;
  }

  if (bundleState) {
    const editingNum = document.activeElement?.classList?.contains?.("sp-num-input");
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopImmediatePropagation();
      void stepBack({ commitSlider: true });
      return;
    }
    if (e.key === "Backspace" && !editingNum) {
      e.preventDefault();
      e.stopImmediatePropagation();
      void stepBack({ commitSlider: true });
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopImmediatePropagation();
      clearAdjusting();
      bundleState.moveFocus?.(1);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopImmediatePropagation();
      clearAdjusting();
      bundleState.moveFocus?.(-1);
      return;
    }
    const activeStep = bundleState.getActiveStep?.();
    if (!e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !editingNum) {
      if (activeStep?.kind === "slider") {
        e.preventDefault();
        e.stopImmediatePropagation();
        bundleState.nudgeActiveSlider?.(e.key === "ArrowRight" ? 1 : -1, e.shiftKey);
        return;
      }
      if (activeStep?.kind === "toggle") {
        e.preventDefault();
        e.stopImmediatePropagation();
        clearAdjusting();
        bundleState.setActiveToggle?.(e.key === "ArrowRight");
        return;
      }
      if (activeStep?.kind === "choice") {
        e.preventDefault();
        e.stopImmediatePropagation();
        clearAdjusting();
        bundleState.cycleActiveChoice?.(e.key === "ArrowRight" ? 1 : -1);
        return;
      }
    }
    if (e.key === "Enter" || e.key === " ") {
      const headerBtn = e.target?.closest?.(".sp-slider-top button, .sp-step-btn");
      if (headerBtn) {
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopImmediatePropagation();
          headerBtn.click();
        }
        return;
      }
      if (activeStep?.kind === "toggle" || activeStep?.kind === "choice") {
        e.preventDefault();
        e.stopImmediatePropagation();
        clearAdjusting();
        activeStep.focusEl.click();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopImmediatePropagation();
        void closeSettingsPalette({ commitSlider: true });
      }
    }
    return;
  }

  if (customInputState) {
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopImmediatePropagation();
      void stepBack({ commitSlider: false });
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopImmediatePropagation();
      void submitCustomInput();
    }
    return;
  }

  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === "ArrowLeft" && drillEntry) {
      void stepBack({ commitSlider: false });
      return;
    }
    const active = navItems[activeIndex];
    if (!active) return;
    const dir = e.key === "ArrowRight" ? 1 : -1;
    if (active.type === "choice-option") {
      void cycleChoiceInline(active.entry, dir);
    } else if (active.type === "row") {
      if (active.entry.kind === "toggle") {
        void toggleEntry(active.entry);
      } else if (active.entry.kind === "choice") {
        void cycleChoiceInline(active.entry, dir);
      } else if (dir > 0 && (active.entry.kind === "range" || active.entry.kind === "bundle")) {
        activateNavItem(active);
      }
    }
    return;
  }

  const isNext = e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey) || (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && (keyLower === "j" || keyLower === "n"));
  if (isNext) {
    e.preventDefault();
    e.stopImmediatePropagation();
    suppressPointerHover = true;
    setActiveIndex(activeIndex + 1, { scroll: true, preview: true });
    return;
  }

  const isPrev = e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey) || (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && (keyLower === "k" || keyLower === "p"));
  if (isPrev) {
    e.preventDefault();
    e.stopImmediatePropagation();
    suppressPointerHover = true;
    setActiveIndex(activeIndex - 1, { scroll: true, preview: true });
    return;
  }

  if (e.key === "Enter") {
    e.preventDefault();
    e.stopImmediatePropagation();
    activateNavItem(navItems[activeIndex]);
    return;
  }

  if (e.key === "ArrowRight" && document.activeElement === inputEl && inputEl.selectionStart === inputEl.value.length) {
    const active = navItems[activeIndex];
    if (active?.type === "row" && ["choice", "range", "bundle"].includes(active.entry.kind)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      activateNavItem(active);
    }
    return;
  }

  if ((e.key === "Backspace" || e.key === "ArrowLeft") && drillEntry && inputEl.value === "") {
    e.preventDefault();
    e.stopImmediatePropagation();
    void stepBack({ commitSlider: false });
  }
}

export function isSettingsPaletteOpen() {
  return isOpen;
}

export function openSettingsPalette(initialQuery = "") {
  ensureMounted();
  paletteSession++;
  previousFocus = document.activeElement && !root?.contains(document.activeElement)
    ? document.activeElement
    : null;
  isOpen = true;
  drillEntry = null;
  customInputState = null;
  sliderState = null;
  bundleState = null;
  activePreview = null;
  liveToggleFlash = false;
  query = initialQuery;
  savedQuery = "";
  activeIndex = 0;
  suppressPointerHover = false;

  root.hidden = false;
  document.dispatchEvent(new CustomEvent("settings-palette-open"));
  inputEl.value = query;
  render();
  const session = paletteSession;
  requestAnimationFrame(() => {
    if (!isOpen || session !== paletteSession) return;
    inputEl.focus({ preventScroll: true });
    inputEl.select();
  });
}

export async function closeSettingsPalette({ commitSlider = true, restoreFocus = true } = {}) {
  if (!isOpen) return;
  paletteSession++;
  isOpen = false;
  clearAdjusting();
  clearChoicePreview();
  liveToggleFlash = false;
  drillEntry = null;
  customInputState = null;
  query = "";
  savedQuery = "";
  navItems = [];
  if (root) {
    root.hidden = true;
    root.classList.remove("is-live-adjust", "is-slider-strip", "is-dragging");
  }
  panel?.classList.remove("is-shake");
  const pendingSlider = sliderState ? finishSlider({ commit: commitSlider }) : null;
  const pendingBundle = bundleState ? finishBundle({ commit: commitSlider }) : null;
  if (cropGuidesOwned) setCropGuides(false);
  if (restoreFocus) restoreFocusAfterClose();
  else previousFocus = null;
  if (pendingSlider) await pendingSlider;
  if (pendingBundle) await pendingBundle;
}

export function toggleSettingsPalette() {
  if (isOpen) void closeSettingsPalette({ commitSlider: true });
  else openSettingsPalette();
}

export function initSettingsPalette() {
  ensureMounted();
}
