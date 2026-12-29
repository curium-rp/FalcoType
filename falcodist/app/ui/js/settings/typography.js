import { renderIcons, showToast } from "../core/ui.js";
import { bindRenderState, syncReaderGeometry } from "./reader-layout.js";
import { state } from "../core/state.js";
import { getBookDisplaySettings } from "./book-profile.js";
import { getZone, saveZones, previewZone, zoneDefaults } from "../core/settings-zones.js";
import { keyboardVisual } from "../keyboard/profiles.js";
import {
  createFontPickerController,
  customFontFallbackLabel,
  customFontStack,
  ensureCustomFontLoaded,
  getCustomFonts,
  isCustomFontValue,
  refreshCustomFonts,
} from "../localreader/custom-fonts.js";

// The Settings, Crop and Layout menus edit the active mode's text, display and
// board zones (practice.* or book.*). Sliders preview while dragged and save on
// release; settings-change repaints.
const SURFACES = ["text", "display", "board"];
const PRACTICE_ZONES = new Set(SURFACES.map(surface => `practice.${surface}`));
const SHARED_FONTS = [
  "Georgia",
  "Times New Roman",
  "Times",
  "Palatino",
  "Garamond",
  "Arial",
  "Helvetica",
  "Verdana",
  "Trebuchet MS",
  "Tahoma",
  "Courier New",
  "Courier",
];

const OS_FONTS = {
  windows: [
    "Segoe UI",
    "Calibri",
    "Cambria",
    "Candara",
    "Consolas",
    "Constantia",
    "Corbel",
    "Sitka Text",
    "Bahnschrift",
    "Cascadia Code",
    "Palatino Linotype",
    "Lucida Console",
    "Lucida Sans Unicode",
    "Comic Sans MS",
    "Impact",
    "Microsoft YaHei",
    "Malgun Gothic",
  ],
  macos: [
    "Helvetica Neue",
    "Avenir",
    "Avenir Next",
    "Menlo",
    "Monaco",
    "New York",
    "Charter",
    "Iowan Old Style",
    "Lucida Grande",
    "Hoefler Text",
    "Optima",
    "Futura",
    "Gill Sans",
    "Apple Garamond",
    "Seravek",
    "Athelas",
  ],
  linux: [
    "Ubuntu",
    "Ubuntu Mono",
    "Cantarell",
    "DejaVu Sans",
    "DejaVu Serif",
    "DejaVu Sans Mono",
    "Liberation Serif",
    "Liberation Sans",
    "Liberation Mono",
    "Noto Serif",
    "Noto Sans",
    "Noto Sans Mono",
    "FreeSerif",
    "FreeSans",
    "FreeMono",
    "Nimbus Roman",
    "Nimbus Sans",
    "Source Serif 4",
    "Source Sans 3",
    "IBM Plex Serif",
    "IBM Plex Sans",
    "Fira Sans",
    "Fira Code",
    "Roboto",
    "Roboto Serif",
  ],
};

const SERIF_HINTS = new Set([
  "georgia",
  "times new roman",
  "times",
  "palatino",
  "palatino linotype",
  "garamond",
  "cambria",
  "constantia",
  "sitka text",
  "charter",
  "iowan old style",
  "hoefler text",
  "new york",
  "liberation serif",
  "dejavu serif",
  "noto serif",
  "freeserif",
  "nimbus roman",
  "source serif 4",
  "ibm plex serif",
  "roboto serif",
  "apple garamond",
  "athelas",
]);

const MONO_HINTS = new Set([
  "courier new",
  "courier",
  "consolas",
  "cascadia code",
  "lucida console",
  "menlo",
  "monaco",
  "ubuntu mono",
  "dejavu sans mono",
  "liberation mono",
  "noto sans mono",
  "freemono",
  "fira code",
]);

let bookDisplayActive = false;
const profile = () => bookDisplayActive ? "book" : "practice";
// Same source as the Layout menu's Steno/QWERTY switch; Practice shows QWERTY in English.
const qwertyVisualActive = () => keyboardVisual(bookDisplayActive ? "book" : "normal") === "qwerty";
let fontsCache = null;
let fontPicker = null;

// Practice text is always justified; Book's alignment follows LocalReader.
function practiceView() {
  return { ...getZone("practice.text"), ...getZone("practice.display"), ...getZone("practice.board"), text_align: "justify" };
}

const view = () => bookDisplayActive ? getBookDisplaySettings() : practiceView();

// "normal" is Practice; "book" is Book; no name is the mode on screen.
export function getRenderState(name) {
  if (name === "normal") return practiceView();
  if (name === "book") return getBookDisplaySettings();
  return view();
}

bindRenderState(getRenderState);
function detectOS() {
  const ua = navigator.userAgent || "";
  const platform = navigator.userAgentData?.platform || navigator.platform || "";
  const blob = `${platform} ${ua}`.toLowerCase();
  if (blob.includes("mac") || blob.includes("iphone") || blob.includes("ipad")) return "macos";
  if (blob.includes("win")) return "windows";
  return "linux";
}

function isFontAvailable(fontName) {
  if (!fontName) return false;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  const sample = "mmmmmmmmmmlliWw@123";
  const size = "72px";
  ctx.font = `${size} monospace`;
  const baseline = ctx.measureText(sample).width;
  ctx.font = `${size} "${fontName}", monospace`;
  const mixed = ctx.measureText(sample).width;
  ctx.font = `${size} "${fontName}", serif`;
  const mixedSerif = ctx.measureText(sample).width;
  ctx.font = `${size} serif`;
  const serifWidth = ctx.measureText(sample).width;
  return mixed !== baseline || mixedSerif !== serifWidth;
}

function uniqueFonts(list) {
  const seen = new Set();
  const out = [];
  for (const name of list) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

export function detectSystemFonts() {
  if (fontsCache) return fontsCache;
  const os = detectOS();
  const candidates = uniqueFonts([...(OS_FONTS[os] || []), ...SHARED_FONTS]);
  const detected = candidates.filter((name) => isFontAvailable(name));
  fontsCache = {
    os,
    detected,
    generics: ["serif", "sans-serif", "monospace"],
  };
  return fontsCache;
}

function fallbackFor(fontName) {
  const key = String(fontName || "").toLowerCase();
  if (key === "serif" || key === "sans-serif" || key === "monospace") return "";
  if (MONO_HINTS.has(key) || key.includes("mono") || key.includes("console")) return "monospace";
  if (SERIF_HINTS.has(key) || key.includes("serif")) return "serif";
  return "sans-serif";
}

export function fontStack(fontName) {
  const name = fontName || "Georgia";
  if (isCustomFontValue(name)) return customFontStack(name);
  if (name === "serif" || name === "sans-serif" || name === "monospace") return name;
  const fallback = fallbackFor(name);
  return `"${name}", ${fallback}`;
}

export function listCustomFonts() {
  return getCustomFonts();
}

export function isCustomFont(fontName) {
  return isCustomFontValue(fontName);
}

export function customFontDisplayLabel(fontName) {
  return customFontFallbackLabel(fontName);
}

export function refreshCustomFontCatalog() {
  return refreshCustomFonts();
}

let marginEditingMode = null;

export function isSidebarCollapsed() {
  const sidebar = document.querySelector(".sidebar");
  return !sidebar || sidebar.classList.contains("collapsed");
}

// Book's sidebar floats over the text, so Book has only the collapsed pair.
export function getActiveMarginMode() {
  if (bookDisplayActive) return "collapsed";
  if (marginEditingMode === "open" || marginEditingMode === "collapsed") return marginEditingMode;
  return isSidebarCollapsed() ? "collapsed" : "open";
}

export function setMarginEditingMode(mode) {
  marginEditingMode = mode === "open" || mode === "collapsed" ? mode : null;
  syncControlUi();
}

function marginsFor(mode) {
  const s = view(), suffix = mode === "collapsed" ? "" : "_open";
  return { left: s[`margin_left${suffix}`], right: s[`margin_right${suffix}`], linked: s[`margins_linked${suffix}`], mode };
}

export function getReadingMargins() {
  return marginsFor(bookDisplayActive || isSidebarCollapsed() ? "collapsed" : "open");
}

export function getActiveControlMargins() {
  return marginsFor(getActiveMarginMode());
}

export function applyReaderTypography() {
  const s = view();
  if (isCustomFontValue(s.font_family)) {
    void ensureCustomFontLoaded(s.font_family).catch(() => {});
  }
  const root = bookDisplayActive ? document.getElementById("bookPracticeStage") : document.documentElement;
  root.style.setProperty("--reader-font-family", fontStack(s.font_family));
  root.style.setProperty("--reader-font-size", `${s.font_size}px`);
  root.style.setProperty("--reader-font-weight", "400");
  root.style.setProperty("--reader-font-thickness", String(s.font_thickness));
  // Resolve this derived property in the active profile, rather than inheriting
  // Practice's already-computed stroke width into the Book shadow renderer.
  root.style.setProperty("--reader-font-stroke", "calc(var(--reader-font-thickness, 0) * 0.0025em)");
  root.style.setProperty("--reader-line-height", String(s.line_height));
  (bookDisplayActive ? root : document.body).classList.toggle("tight-lines", s.line_height < 1.45);
  root.style.setProperty("--reader-text-align", s.text_align);
  root.style.setProperty("--practice-line-align", {
    left: "flex-start", center: "center", right: "flex-end", justify: "space-between",
  }[s.text_align] || "space-between");
  root.style.setProperty("--practice-last-line-align", {
    left: "flex-start", center: "center", right: "flex-end", justify: "flex-start",
  }[s.text_align] || "flex-start");
  const readingMargins = getReadingMargins();
  root.style.setProperty("--reader-margin-left", `${readingMargins.left}%`);
  root.style.setProperty("--reader-margin-right", `${readingMargins.right}%`);
  if (bookDisplayActive) root.style.removeProperty("--practice-text-y");
  else root.style.setProperty("--practice-text-y", String(s.text_y));
  root.style.setProperty("--practice-diagram-y", String(s.board_y));
  syncReaderGeometry();
  document.dispatchEvent(new CustomEvent("reader-typography", { detail: { profile: bookDisplayActive ? "book" : "normal" } }));

  const textContent = bookDisplayActive ? null : document.getElementById("textContent");
  if (textContent) {
    textContent.style.fontSize = "";
    textContent.style.lineHeight = "";
    textContent.classList.toggle("hyphens-on", s.hyphenation);
    applyContentLang(textContent);
  }

  syncControlUi();
}

function applyContentLang(textContent) {
  if (!textContent) return;
  const bookLang = state.bookLanguage;
  const pageLang = state.pageLanguage;
  const fallback = document.documentElement.lang || "en";
  textContent.lang = pageLang || bookLang || fallback;
}

function setSlider(id, value, text = String(value)) {
  const slider = document.getElementById(id);
  if (slider && document.activeElement !== slider) slider.value = String(value);
  const label = document.getElementById(`${id.replace(/Slider$/, "")}Val`);
  if (label) label.textContent = text;
}

function syncControlUi() {
  const s = view();
  const menu = document.getElementById("typoFloatMenu");
  if (menu) menu.dataset.profile = bookDisplayActive ? "book" : "normal";
  const profileBadge = document.getElementById("displayProfileBadge");
  if (profileBadge) profileBadge.textContent = bookDisplayActive ? "Book" : "Normal";
  const displayBadge = document.getElementById("cropProfileBadge");
  if (displayBadge) displayBadge.textContent = bookDisplayActive ? "Book" : "Practice";
  fontPicker?.sync();
  setSlider("fontSizeSlider", s.font_size);
  const textSizeVal = document.getElementById("textSizeVal");
  if (textSizeVal) textSizeVal.textContent = String(s.font_size);
  const textSizeBadge = document.getElementById("textSizeBadge");
  if (textSizeBadge) textSizeBadge.textContent = String(s.font_size);
  setSlider("fontThicknessSlider", s.font_thickness);
  const linePct = Math.round(s.line_height * 100);
  const lineSlider = document.getElementById("lineHeightSlider");
  if (lineSlider && document.activeElement !== lineSlider) lineSlider.value = String(linePct);
  const lineVal = document.getElementById("lineHeightVal");
  if (lineVal) lineVal.textContent = `${linePct}%`;

  const margins = getActiveControlMargins();
  for (const side of ["left", "right"]) {
    const title = side === "left" ? "Left" : "Right";
    setSlider(`margin${title}Slider`, margins[side], `${margins[side]}%`);
  }
  const badge = document.getElementById("marginsStateBadge");
  if (badge) {
    badge.textContent = margins.mode === "collapsed" ? "Collapsed" : "Open";
    badge.title = `Editing margins for ${margins.mode} sidebar (click to switch)`;
  }
  document.getElementById("marginsLinkBtn")?.classList.toggle("active", margins.linked);

  for (const [id, key] of [["diagramSize", "board_size"], ["splitDistance", "split_distance"]]) {
    const slider = document.getElementById(id);
    if (slider && document.activeElement !== slider) slider.value = String(s[key]);
    const label = document.getElementById(id + "Val");
    if (label) label.textContent = `${s[key]}%`;
  }
  // Layout menu board rows: position and size serve whichever board is shown;
  // Static/Split belongs to the steno board (QWERTY has its own shape in the same menu).
  const qwerty = qwertyVisualActive();
  const board = qwerty ? "Keyboard" : "Steno";
  const positionLabel = document.getElementById("practiceDiagramYLabel");
  if (positionLabel) positionLabel.textContent = `${board} position`;
  const sizeLabel = document.getElementById("diagramSizeLabel");
  if (sizeLabel) sizeLabel.textContent = `${board} size`;
  const splitRow = document.getElementById("stenoSplitLayoutRow");
  if (splitRow) splitRow.hidden = qwerty;
  const distanceRow = document.getElementById("splitDistanceRow");
  if (distanceRow) distanceRow.hidden = qwerty || !s.split;
  for (const [id, active] of [["diagramStaticBtn", !s.split], ["diagramSplitBtn", s.split]]) {
    const button = document.getElementById(id);
    button?.classList.toggle("is-on", active);
    button?.setAttribute("aria-pressed", String(active));
  }

  const textY = getZone("practice.display").text_y;
  document.getElementById("practiceTextYRow")?.classList.toggle("hidden", bookDisplayActive);
  const textYSlider = document.getElementById("practiceTextYSlider");
  if (textYSlider) {
    textYSlider.disabled = bookDisplayActive;
    textYSlider.title = "Position the practice text within the canvas";
  }
  setSlider("practiceTextYSlider", textY, `${textY}%`);
  setSlider("practiceDiagramYSlider", s.board_y, `${s.board_y}%`);

  const hyphenationToggle = document.getElementById("hyphenationToggle");
  if (hyphenationToggle) {
    hyphenationToggle.classList.toggle("on", s.hyphenation);
    hyphenationToggle.setAttribute("aria-checked", String(s.hyphenation));
  }
}

// The zone that owns a key in the active mode.
function zoneOf(key) {
  return SURFACES.map(surface => `${profile()}.${surface}`).find(zone => key in zoneDefaults(zone)) || "";
}

// Saves (or, while a slider is dragged, previews) values in their zones.
function changeRender(values, immediate = false) {
  const patches = {};
  for (const [key, value] of Object.entries(values)) {
    const zone = zoneOf(key);
    if (zone) (patches[zone] ||= {})[key] = value;
  }
  if (!immediate) {
    for (const [zone, patch] of Object.entries(patches)) previewZone(zone, patch);
    return;
  }
  if (Object.keys(patches).length) saveZones(patches)
    .catch(error => showToast(error.message || `Could not save ${bookDisplayActive ? "Book" : "Practice"} display settings`, "error"));
}
function isTypoMenuOpen() {
  return document.getElementById("typoFloatMenu")?.classList.contains("open");
}

// The topbar settings trigger (shell/topbar.js) is the menu's only opener.
function positionTypoMenu() {
  const trigger = document.getElementById("settingsMenuTrigger");
  const menu = document.getElementById("typoFloatMenu");
  if (!trigger || !menu || !menu.classList.contains("open")) return;
  const rect = trigger.getBoundingClientRect();
  const pad = 8;
  const menuW = menu.offsetWidth || 280;
  const menuH = menu.offsetHeight || 420;
  const left = Math.max(pad, Math.min(rect.left, window.innerWidth - menuW - pad));
  let top = Math.max(pad, rect.bottom + 4);
  if (top + menuH > window.innerHeight - pad) top = Math.max(pad, window.innerHeight - menuH - pad);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

export function closeTypoMenu() {
  const menu = document.getElementById("typoFloatMenu");
  if (menu) {
    menu.classList.remove("open");
    menu.setAttribute("aria-hidden", "true");
  }
  document.getElementById("settingsMenuTrigger")?.classList.remove("open");
}

export function openTypoMenu() {
  marginEditingMode = null;
  const menu = document.getElementById("typoFloatMenu");
  if (!menu) return;
  menu.classList.add("open");
  menu.setAttribute("aria-hidden", "false");
  fontPicker?.sync({ snap: true });
  syncControlUi();
  positionTypoMenu();
  requestAnimationFrame(positionTypoMenu);
  renderIcons();
  void fontPicker?.refresh();
}

function wireFloatMenu() {
  const menu = document.getElementById("typoFloatMenu");
  if (menu) {
    menu.addEventListener("click", (e) => e.stopPropagation());
    menu.addEventListener("contextmenu", (e) => e.stopPropagation());
  }
  window.addEventListener("resize", () => {
    if (isTypoMenuOpen()) positionTypoMenu();
  });
}

function wireControls() {
  const bindSlider = (id, key, parse = Number) => {
    const slider = document.getElementById(id);
    if (!slider) return;
    const change = immediate => {
      if (key === "split_distance" && qwertyVisualActive()) { syncControlUi(); return; }
      if (key === "text_y" && bookDisplayActive) return;
      changeRender({ [key]: parse(slider.value) }, immediate);
    };
    slider.oninput = () => change(false);
    slider.onchange = () => change(true);
  };
  bindSlider("fontSizeSlider", "font_size");
  bindSlider("fontThicknessSlider", "font_thickness");
  bindSlider("lineHeightSlider", "line_height", value => Number(value) / 100);
  bindSlider("practiceTextYSlider", "text_y");
  bindSlider("practiceDiagramYSlider", "board_y");
  bindSlider("diagramSize", "board_size");
  bindSlider("splitDistance", "split_distance");

  // Linked margins move together.
  const setMargin = (side, raw, immediate) => {
    const margins = getActiveControlMargins();
    const suffix = margins.mode === "collapsed" ? "" : "_open";
    const value = Math.max(0, Math.min(35, parseInt(raw, 10) || 0));
    changeRender(margins.linked
      ? { [`margin_left${suffix}`]: value, [`margin_right${suffix}`]: value }
      : { [`margin_${side}${suffix}`]: value }, immediate);
  };
  for (const side of ["left", "right"]) {
    const slider = document.getElementById(`margin${side === "left" ? "Left" : "Right"}Slider`);
    if (!slider) continue;
    slider.oninput = () => setMargin(side, slider.value, false);
    slider.onchange = () => setMargin(side, slider.value, true);
  }

  const marginsLinkBtn = document.getElementById("marginsLinkBtn");
  if (marginsLinkBtn) {
    marginsLinkBtn.onclick = (e) => {
      e.stopPropagation();
      const margins = getActiveControlMargins();
      const suffix = margins.mode === "collapsed" ? "" : "_open";
      changeRender({ [`margins_linked${suffix}`]: !margins.linked,
        ...(margins.linked ? {} : { [`margin_right${suffix}`]: margins.left }) }, true);
    };
  }

  const marginsStateBadge = document.getElementById("marginsStateBadge");
  if (marginsStateBadge) {
    marginsStateBadge.onclick = (e) => {
      e.stopPropagation();
      if (bookDisplayActive) return;
      setMarginEditingMode(getActiveMarginMode() === "open" ? "collapsed" : "open");
    };
  }

  for (const [id, split] of [["diagramStaticBtn", false], ["diagramSplitBtn", true]]) {
    const button = document.getElementById(id);
    if (button) button.onclick = () => {
      if (qwertyVisualActive()) return;
      changeRender({ split }, true);
    };
  }

  const hyphenationToggle = document.getElementById("hyphenationToggle");
  if (hyphenationToggle) {
    hyphenationToggle.onclick = (e) => {
      e.stopPropagation();
      changeRender({ hyphenation: !view().hyphenation }, true);
    };
  }

  document.addEventListener("click", (e) => {
    const menu = document.getElementById("typoFloatMenu");
    if (menu?.contains(e.target) || e.target.closest("#settingsMenuTrigger")) return;
    closeTypoMenu();
  });
}

export async function initTypography() {
  window.__lrResolveFontStack = (name) => {
    if (isCustomFontValue(name)) void ensureCustomFontLoaded(name).catch(() => {});
    return fontStack(name);
  };
  await refreshCustomFonts();
  const bootZone = getZone("app.startup").mode === "book" ? "book.text" : "practice.text";
  const initialFont = getZone(bootZone).font_family;
  if (isCustomFontValue(initialFont)) {
    // Load asynchronously so large CJK fonts never stall startup; custom-font-loaded repaints when ready.
    void ensureCustomFontLoaded(initialFont).catch(() => {});
  }
  fontPicker = createFontPickerController({
    getFont: () => view().font_family,
    getContext: () => profile(),
    setFont: (value, targetProfile) => {
      const target = targetProfile || profile();
      saveZones({ [`${target}.text`]: { font_family: value } })
        .catch(error => showToast(error.message || `Could not save ${target === "book" ? "Book" : "Practice"} display settings`, "error"));
    },
    detectSystemFonts,
    fontStack,
    onFontsChanged: () => applyReaderTypography(),
  });
  for (const name of ["keyboard-visual-change", "normal-keyboard-change", "normal-keyboard-source"])
    document.addEventListener(name, syncControlUi);
  document.addEventListener("custom-font-loaded", () => applyReaderTypography());
  document.addEventListener("book-practice-change", event => {
    bookDisplayActive = event.detail.active;
    marginEditingMode = null;
    fontPicker?.snapSourceToActive();
    applyReaderTypography();
  });
  document.addEventListener("book-display-change", () => { if (bookDisplayActive) applyReaderTypography(); });
  document.addEventListener("settings-change", event => {
    if (!PRACTICE_ZONES.has(event.detail.zone)) return;
    if (!bookDisplayActive) applyReaderTypography();
  });
  fontPicker.wire();
  fontPicker.sync({ snap: true });
  wireControls();
  wireFloatMenu();
  const sidebar = document.querySelector(".sidebar");
  let lastSidebarCollapsed = isSidebarCollapsed();
  if (sidebar) new MutationObserver(() => {
    const collapsed = isSidebarCollapsed();
    if (collapsed === lastSidebarCollapsed) return;
    lastSidebarCollapsed = collapsed;
    marginEditingMode = null;
    if (sidebar.classList.contains("animating")) return;
    applyReaderTypography();
  }).observe(sidebar, { attributes: true, attributeFilter: ["class"] });
  applyReaderTypography();
  renderIcons();
}