// The "frontcenter" settings catalog on top of settings-zones.js and settings-schema.js.
// Declares human labels, categories, search aliases, scope/visibility rules,
// formatting, live-preview hooks, and custom writers for side-effecting settings.
// Consumers (like command-palette.js) read/preview/write purely through this module.
import { state } from "../core/state.js";
import { SETTINGS } from "../core/settings-schema.js";
import {
  getZone,
  saveZone,
  saveZones,
  previewZone,
  cancelPreview,
  zoneDefaults,
  zoneLimits,
} from "../core/settings-zones.js";
import { THEME_LIST, getCurrentThemeId, setTheme, previewTheme, endThemePreview } from "../core/themes.js";
import { saveStartup } from "../core/startup.js";
import { toggleSettingsDrawer } from "../core/ui.js";
import { ENGLISH_POOLS, isEnglishActivity, englishPool, englishInput } from "../practice/english-run.js";
import { learningApplies, learningSwitch } from "../practice/learning/learning-switch.js";
import { saveTape } from "../practice/paper-tape.js";
import {
  detectSystemFonts,
  isSidebarCollapsed,
  fontStack,
  listCustomFonts,
  isCustomFont,
  customFontDisplayLabel,
} from "./typography.js";
import { openLayoutModal } from "./layout-settings.js";
import {
  keyboardVisual,
  keyboardRunLocked,
  saveKeyboardSettings,
  previewKeyboardSplit,
  cancelKeyboardPreview,
} from "../keyboard/profiles.js";
import { getEngineMode, setEngineMode, getDictionaryProfile, setDictionaryProfile } from "../steno-app/steno-engine.js";
import { ALTERNATIVE_STROKE_CHOICES } from "../steno-app/alt-strokes-menu.js";
import { CURRENT_STROKE_CHOICES } from "../steno-app/steno-board.js";
import { HINT_CHOICES } from "../float-bar/feedback-row.js";
import { openHistoryUI } from "../history/history.js";
import { toggleHistorySettings } from "../history/history-settings.js";
import { toggleCurriculumModal } from "../practice/curriculum.js";

const TIME_PRESETS = [30, 60, 120, 300, 900, 1200];
const WORD_PRESETS = [25, 50, 100, 200, 300, 500];
const REPEAT_PRESETS = [1, 2, 3, 4];

function choiceList(pairs) {
  return pairs.map(([value, label, extra]) => ({ value, label, ...(extra || {}) }));
}

function formatDuration(seconds) {
  if (seconds === null || seconds === undefined) return "Unlimited";
  const n = Number(seconds);
  if (!Number.isFinite(n)) return String(seconds);
  if (n < 60) return `${n}s`;
  const mins = Math.floor(n / 60);
  const rem = n % 60;
  return rem ? `${mins}m ${rem}s` : `${mins}m`;
}

export function parseDurationInput(raw, min = 1, max = 9999) {
  const text = String(raw || "").trim().toLowerCase();
  if (!text) return { ok: false, error: "Enter a duration (e.g. 45s, 2m, 1:30)" };

  let seconds = NaN;
  const colon = text.match(/^(\d+):(\d{1,2})$/);
  if (colon) {
    const mins = Number(colon[1]);
    const secs = Number(colon[2]);
    if (secs >= 60) return { ok: false, error: "Seconds after ':' must be under 60" };
    seconds = mins * 60 + secs;
  } else {
    const minSec = text.match(/^(?:(\d+(?:\.\d+)?)\s*m(?:in(?:s|utes?)?)?)?\s*(?:(\d+(?:\.\d+)?)\s*s(?:ec(?:s|onds?)?)?)?$/);
    if (minSec && (minSec[1] !== undefined || minSec[2] !== undefined)) {
      const m = minSec[1] !== undefined ? Number(minSec[1]) : 0;
      const s = minSec[2] !== undefined ? Number(minSec[2]) : 0;
      seconds = Math.round(m * 60 + s);
    } else if (/^\d+$/.test(text)) {
      seconds = Number(text);
    }
  }

  if (!Number.isFinite(seconds)) {
    return { ok: false, error: "Try seconds (45), minutes (2m), or mm:ss (1:30)" };
  }
  if (seconds < min || seconds > max) {
    return { ok: false, error: `Must be between ${formatDuration(min)} and ${formatDuration(max)}` };
  }
  return { ok: true, value: Math.round(seconds) };
}

export function parsePositiveIntInput(raw, min = 1, max = 10000, unitLabel = "value") {
  const text = String(raw || "").trim().toLowerCase().replace(/(words?|x|×)$/i, "").trim();
  if (!text) return { ok: false, error: `Enter a ${unitLabel} (${min}–${max})` };
  if (!/^\d+$/.test(text)) return { ok: false, error: `Enter a whole number (${min}–${max})` };
  const n = Number(text);
  if (!Number.isFinite(n) || n < min || n > max) {
    return { ok: false, error: `Must be between ${min} and ${max}` };
  }
  return { ok: true, value: n };
}

function makeTimeCustomSpec() {
  return {
    placeholder: "e.g. 45, 90s, 2m, 1:30",
    hint: "Accepts seconds (45), minutes (2m), or mm:ss (1:30)",
    parse: (raw, entry) => parseDurationInput(raw, entry.min, entry.max),
    format: formatDuration,
    toInput: value => (value == null ? "" : formatDuration(value)),
  };
}

function makeWordsCustomSpec() {
  return {
    placeholder: "Word count (1–10000)",
    hint: "Enter any word count from 1 to 10000",
    parse: (raw, entry) => parsePositiveIntInput(raw, entry.min, entry.max, "word count"),
    format: value => String(value),
    toInput: value => (value == null ? "" : String(value)),
  };
}

function makeRepeatCustomSpec() {
  return {
    placeholder: "Repeat count (1–99)",
    hint: "Enter repeat count from 1 to 99",
    parse: (raw, entry) => parsePositiveIntInput(raw, entry.min, entry.max, "repeat count"),
    format: value => `${value}×`,
    toInput: value => (value == null ? "" : String(value)),
  };
}

function marginSuffix(ctx) {
  return !ctx.isBook && ctx.isSidebarOpen ? "_open" : "";
}

function clampInt(raw, min, max, fallback = min) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)));
}

function readMarginBundle(ctx) {
  const zone = `${MODE_PREFIX(ctx)}.display`;
  const s = marginSuffix(ctx);
  const d = getZone(zone);
  return {
    left: Number(d[`margin_left${s}`]) || 0,
    right: Number(d[`margin_right${s}`]) || 0,
    linked: !!d[`margins_linked${s}`],
  };
}

function defaultMarginBundle(ctx) {
  const zone = `${MODE_PREFIX(ctx)}.display`;
  const s = marginSuffix(ctx);
  const d = zoneDefaults(zone);
  return {
    left: Number(d[`margin_left${s}`]) || 0,
    right: Number(d[`margin_right${s}`]) || 0,
    linked: !!d[`margins_linked${s}`],
  };
}

function marginPatch(val, ctx) {
  const s = marginSuffix(ctx);
  return {
    [`margin_left${s}`]: val.left,
    [`margin_right${s}`]: val.right,
    [`margins_linked${s}`]: !!val.linked,
  };
}

function marginKeys(ctx) {
  const s = marginSuffix(ctx);
  return [`margin_left${s}`, `margin_right${s}`, `margins_linked${s}`];
}

function normalizeCropPair(draft, changedKey) {
  const next = { ...draft };
  if (changedKey === "top") {
    const other = clampInt(next.bottom, 0, 99, 0);
    next.top = clampInt(next.top, 0, Math.max(0, 99 - other), 0);
  } else if (changedKey === "bottom") {
    const other = clampInt(next.top, 0, 99, 0);
    next.bottom = clampInt(next.bottom, 0, Math.max(0, 99 - other), 0);
  } else {
    next.top = clampInt(next.top, 0, 99, 0);
    next.bottom = clampInt(next.bottom, 0, Math.max(0, 99 - next.top), 0);
  }
  return next;
}

function activeProfile(ctx) {
  return ctx.isBook ? "book" : "normal";
}

function fontChoices() {
  const { detected, generics } = detectSystemFonts();
  const custom = listCustomFonts().map(font => ({
    value: font.id,
    label: `${font.label} (Custom)`,
    fontFamily: fontStack(font.id),
  }));
  const system = [...detected, ...generics].map(name => ({
    value: name,
    label: name,
    fontFamily: fontStack(name),
  }));
  const choices = [...custom, ...system];
  const current = getZone(state.bookPractice ? "book.text" : "practice.text").font_family;
  if (current && !choices.some(item => item.value === current)) {
    choices.unshift({
      value: current,
      label: isCustomFont(current) ? `${customFontDisplayLabel(current)} (Missing)` : current,
      fontFamily: fontStack(current),
    });
  }
  return choices;
}

function themeChoices() {
  return THEME_LIST.map(theme => ({
    value: theme.id,
    label: theme.name,
    swatchBg: theme.bg,
    swatchText: theme.text,
    swatchIcon: theme.icon,
  }));
}

const MODE_PREFIX = ctx => (ctx.isBook ? "book" : "practice");

/** Live snapshot of active mode/activity state used to filter & resolve entries. */
export function getActiveContext() {
  const isBook = !!state.bookPractice;
  const isPractice = !isBook;
  const isEnglish = isPractice && isEnglishActivity();
  const profile = isBook ? "book" : "normal";
  const isQwerty = keyboardVisual(profile) === "qwerty";
  const isLearning = isPractice && learningSwitch();
  const isSidebarOpen = isPractice && !isSidebarCollapsed();
  return {
    mode: isBook ? "book" : "practice",
    isBook,
    isPractice,
    isEnglish,
    isQwerty,
    isLearning,
    isSidebarOpen,
  };
}

// Declarative catalog of every user-facing setting & tool action.
// `scope`:
//   "mode"     -> resolves zone `${mode}.${surface}` (Practice or Book)
//   "practice" -> Practice only
//   "book"     -> Book only
//   "app"      -> Shared across both modes (shown with a subtle "Shared" tag)
const RAW_ENTRIES = [
  // ── Mode (Practice / Book) ───────────────────────────────────────────────
  {
    id: "practice.run.target",
    category: "Mode",
    label: "Mode",
    keywords: ["test", "goal", "limit", "session"],
    scope: "practice",
    zone: "practice.run",
    key: "target",
    kind: "choice",
    when: () => !learningApplies(),
    choices: choiceList([["time", "Time"], ["words", "Words"]]),
  },
  {
    id: "practice.run.time_seconds",
    category: "Mode",
    label: "Time",
    keywords: ["timer", "seconds", "minutes", "duration", "limit", "custom"],
    scope: "practice",
    zone: "practice.run",
    key: "time_seconds",
    kind: "choice",
    modeTarget: "time",
    choices: TIME_PRESETS.map(value => ({ value, label: formatDuration(value) })),
    custom: makeTimeCustomSpec(),
    format: formatDuration,
    when: () => !learningApplies(),
    write: value => saveZone("practice.run", { target: "time", time_seconds: value }),
  },
  {
    id: "practice.run.words",
    category: "Mode",
    label: "Words",
    keywords: ["word", "count", "length", "custom"],
    scope: "practice",
    zone: "practice.run",
    key: "words",
    kind: "choice",
    modeTarget: "words",
    choices: WORD_PRESETS.map(value => ({ value, label: String(value) })),
    custom: makeWordsCustomSpec(),
    format: value => String(value),
    write: value => {
      const patch = learningApplies() ? { words: value } : { target: "words", words: value };
      return saveZone("practice.run", patch);
    },
  },
  {
    id: "practice.run.order",
    category: "Mode",
    label: "Sort order",
    keywords: ["sort", "order", "shuffle", "alphabetical"],
    scope: "practice",
    zone: "practice.run",
    key: "order",
    kind: "choice",
    when: ctx => !learningApplies() && !ctx.isEnglish,
    choices: choiceList([
      ["default", "Default"],
      ["random", "Random"],
      ["az", "A–Z"],
      ["za", "Z–A"],
      ["shortest", "Shortest"],
      ["longest", "Longest"],
    ]),
  },
  {
    id: "practice.run.repeat",
    category: "Mode",
    label: "Repeat",
    keywords: ["repeat", "loop", "copies", "custom"],
    scope: "practice",
    zone: "practice.run",
    key: "repeat",
    kind: "choice",
    choices: REPEAT_PRESETS.map(value => ({ value, label: `${value}×` })),
    custom: makeRepeatCustomSpec(),
    format: value => `${value}×`,
    when: ctx => !learningApplies() && !ctx.isEnglish,
  },
  {
    id: "book.run.target",
    category: "Mode",
    label: "Mode",
    keywords: ["test", "goal", "limit", "session"],
    scope: "book",
    zone: "book.run",
    key: "target",
    kind: "choice",
    choices: choiceList([["time", "Time"], ["chunk", "Chunk"]]),
  },
  {
    id: "book.run.time_seconds",
    category: "Mode",
    label: "Time",
    keywords: ["timer", "seconds", "minutes", "duration", "limit", "custom"],
    scope: "book",
    zone: "book.run",
    key: "time_seconds",
    kind: "choice",
    modeTarget: "time",
    choices: [...TIME_PRESETS, null].map(value => ({
      value,
      label: formatDuration(value),
    })),
    custom: makeTimeCustomSpec(),
    format: formatDuration,
    write: value => saveZone("book.run", { target: "time", time_seconds: value }),
  },
  {
    id: "book.run.chunk",
    category: "Mode",
    label: "Chunk",
    keywords: ["size", "passage", "length"],
    scope: "book",
    zone: "book.run",
    key: "chunk",
    kind: "choice",
    modeTarget: "chunk",
    choices: choiceList([["short", "Short"], ["medium", "Medium"], ["long", "Long"], ["thicc", "Thicc"]]),
    write: value => saveZone("book.run", { target: "chunk", chunk: value }),
  },

  // ── Activity (Practice) ──────────────────────────────────────────────────
  {
    id: "activity.english.pool",
    category: "Activity",
    label: "English words",
    keywords: ["english", "pool", "tier", "wordlist", "dictionary", "random"],
    scope: "practice",
    zone: "activity.english",
    key: "pool",
    kind: "choice",
    choices: () => ENGLISH_POOLS.map(pool => ({ value: pool, label: pool })),
    read: ctx => (ctx.isEnglish ? englishPool() : ""),
    format: (value) => (value ? value : `drill (${englishPool()})`),
    write: async (value) => {
      if (value !== englishPool()) await saveZone("activity.english", { pool: value });
      if (!isEnglishActivity()) await saveStartup({ activity: "english" });
    },
  },
  {
    id: "activity.english.input",
    category: "Activity",
    label: "English input",
    keywords: ["english", "qwerty", "steno", "keyboard", "typing", "board"],
    scope: "practice",
    zone: "activity.english",
    key: "input",
    kind: "choice",
    when: ctx => ctx.isEnglish && !keyboardRunLocked("normal"),
    choices: choiceList([["steno", "Steno"], ["qwerty", "QWERTY"]]),
    write: value => saveKeyboardSettings("normal", { visual: value }),
  },
  {
    id: "practice.learning.enabled",
    category: "Learning",
    label: "Learning mode",
    keywords: ["learning", "study", "spaced", "repetition", "practice engine", "srs"],
    scope: "practice",
    zone: "app.startup",
    key: "learning",
    kind: "toggle",
    when: ctx => !(ctx.isEnglish && englishInput() === "qwerty"),
    write: value => saveStartup({ learning: !!value }),
  },

  // ── Feedback ─────────────────────────────────────────────────────────────
  {
    id: "feedback.hints",
    category: "Feedback",
    label: "Hint",
    keywords: ["hint", "hints", "timing", "helper", "show hint", "stroke hint", "delay", "error"],
    scope: "mode",
    surface: "feedback",
    key: "hints",
    kind: "choice",
    choices: choiceList(HINT_CHOICES),
  },
  {
    id: "feedback.hint_delay_ms",
    category: "Feedback",
    label: "Hint delay",
    keywords: ["hint", "delay", "timer", "wait", "ms", "milliseconds"],
    scope: "mode",
    surface: "feedback",
    key: "hint_delay_ms",
    kind: "range",
    step: 100,
    bigStep: 1000,
    sliderMin: 0,
    sliderMax: 15000,
    unit: "ms",
  },
  {
    id: "feedback.diagram",
    category: "Feedback",
    label: "Diagram",
    keywords: ["diagram", "board", "steno board", "text", "show diagram", "helper"],
    scope: "mode",
    surface: "feedback",
    key: "diagram",
    kind: "choice",
    liveVisual: true,
    choices: choiceList([["diagram", "on (diagram)"], ["text", "text"], ["off", "off"]]),
  },
  {
    id: "tape.shown",
    category: "Feedback",
    label: "Paper tape",
    keywords: ["tape", "paper tape", "strokes", "log"],
    scope: "mode",
    surface: "tape",
    key: "shown",
    kind: "toggle",
    liveVisual: true,
    write: (value, ctx) => saveTape(`${MODE_PREFIX(ctx)}.tape`, { shown: !!value }),
  },

  // ── Ruby ─────────────────────────────────────────────────────────────────
  {
    id: "ruby.input_ruby",
    category: "Ruby",
    label: "Show input Ruby",
    keywords: ["ruby", "furigana", "strokes above", "input ruby", "feedback"],
    scope: "mode",
    surface: "feedback",
    key: "input_ruby",
    kind: "toggle",
    liveVisual: true,
  },
  {
    id: "ruby.ruby_highlight",
    category: "Ruby",
    label: "Highlight wrong keys",
    keywords: ["ruby", "highlight", "wrong", "misstroke", "error", "red"],
    scope: "mode",
    surface: "feedback",
    key: "ruby_highlight",
    kind: "toggle",
    liveVisual: true,
  },
  {
    id: "ruby.ruby_gap",
    category: "Ruby",
    label: "Ruby space",
    keywords: ["ruby", "gap", "space", "height", "distance", "offset"],
    scope: "mode",
    surface: "feedback",
    key: "ruby_gap",
    kind: "range",
    step: 1,
    bigStep: 4,
    unit: "px",
    liveVisual: true,
  },
  {
    id: "ruby.blur_words",
    category: "Ruby",
    label: "Blur upcoming words",
    keywords: ["blur", "blind", "hide", "upcoming", "words", "focus", "memory"],
    scope: "mode",
    surface: "feedback",
    key: "blur_words",
    kind: "toggle",
    liveVisual: true,
  },

  // ── Text (Typography) ────────────────────────────────────────────────────
  {
    id: "text.font_family",
    category: "Text",
    label: "Font family",
    keywords: ["font", "typeface", "typography", "serif", "sans", "mono", "georgia"],
    scope: "mode",
    surface: "text",
    key: "font_family",
    kind: "choice",
    liveVisual: true,
    choices: fontChoices,
  },
  {
    id: "text.font_size",
    category: "Text",
    label: "Font size",
    keywords: ["font", "size", "text size", "bigger", "smaller", "zoom", "typography"],
    scope: "mode",
    surface: "text",
    key: "font_size",
    kind: "range",
    step: 1,
    bigStep: 2,
    unit: "px",
    liveVisual: true,
  },
  {
    id: "text.font_thickness",
    category: "Text",
    label: "Font thickness",
    keywords: ["font", "bold", "weight", "thickness", "stroke", "typography"],
    scope: "mode",
    surface: "text",
    key: "font_thickness",
    kind: "range",
    step: 1,
    bigStep: 2,
    liveVisual: true,
  },
  {
    id: "text.line_height",
    category: "Text",
    label: "Line spacing",
    keywords: ["line", "height", "spacing", "leading", "tight", "typography"],
    scope: "mode",
    surface: "text",
    key: "line_height",
    kind: "range",
    step: 0.05,
    bigStep: 0.1,
    precision: 2,
    liveVisual: true,
  },
  {
    id: "text.hyphenation",
    category: "Text",
    label: "Hyphenation",
    keywords: ["hyphen", "hyphenation", "wrap", "typography"],
    scope: "mode",
    surface: "text",
    key: "hyphenation",
    kind: "toggle",
    liveVisual: true,
  },

  // ── Display (Margins / Crop / Auto-scroll) ───────────────────────────────
  {
    id: "display.margins",
    category: "Display",
    label: "L/R Margins",
    keywords: ["margin", "margins", "left", "right", "lr", "l/r", "link", "equal", "symmetric", "width", "padding"],
    scope: "mode",
    surface: "display",
    kind: "bundle",
    liveVisual: true,
    read: readMarginBundle,
    defaultValue: defaultMarginBundle,
    format: val => (val.linked && val.left === val.right ? `${val.left}% · L=R` : `${val.left}% / ${val.right}%`),
    normalize: (draft, changedKey, ctx) => {
      const zone = `${MODE_PREFIX(ctx)}.display`;
      const max = zoneLimits(zone).margin_left?.max ?? 35;
      const next = {
        left: clampInt(draft.left, 0, max, 0),
        right: clampInt(draft.right, 0, max, 0),
        linked: !!draft.linked,
      };
      if (changedKey === "linked" && next.linked) {
        next.right = next.left;
      } else if (next.linked && changedKey === "left") {
        next.right = next.left;
      } else if (next.linked && changedKey === "right") {
        next.left = next.right;
      }
      return next;
    },
    controls: (draft, ctx) => {
      const zone = `${MODE_PREFIX(ctx)}.display`;
      const max = zoneLimits(zone).margin_left?.max ?? 35;
      return [
        { type: "slider", field: "left", label: "Left", min: 0, max, step: 1, bigStep: 5, unit: "%" },
        { type: "slider", field: "right", label: "Right", min: 0, max, step: 1, bigStep: 5, unit: "%" },
        { type: "toggle", field: "linked", label: "Link L = R" },
      ];
    },
    preview: (val, ctx) => previewZone(`${MODE_PREFIX(ctx)}.display`, marginPatch(val, ctx)),
    cancelPreview: ctx => cancelPreview(`${MODE_PREFIX(ctx)}.display`, marginKeys(ctx)),
    write: (val, ctx) => saveZone(`${MODE_PREFIX(ctx)}.display`, marginPatch(val, ctx)),
  },
  {
    id: "practice.display.text_y",
    category: "Display",
    label: "Text position",
    keywords: ["text", "position", "vertical", "height", "top", "y", "offset"],
    scope: "practice",
    zone: "practice.display",
    key: "text_y",
    kind: "range",
    step: 1,
    bigStep: 5,
    unit: "%",
    liveVisual: true,
  },
  {
    id: "practice.display.line_display",
    category: "Display",
    label: "Line display",
    keywords: ["lines", "single", "three", "hidden", "upcoming", "display"],
    scope: "practice",
    zone: "practice.display",
    key: "line_display",
    kind: "choice",
    liveVisual: true,
    choices: choiceList([["single", "Single"], ["three", "Three"], ["hidden", "Hidden"]]),
  },
  {
    id: "practice.display.sidebar",
    category: "Display",
    label: "Sidebar after open",
    keywords: ["sidebar", "collapse", "auto", "pin", "show"],
    scope: "practice",
    zone: "practice.display",
    key: "sidebar",
    kind: "choice",
    choices: choiceList([["auto", "Auto-hide"], ["show", "Keep open"]]),
  },
  {
    id: "book.display.crop",
    category: "Display",
    label: "Display crop",
    keywords: ["crop", "display", "top", "bottom", "book", "cut", "vertical"],
    scope: "book",
    zone: "book.display",
    kind: "bundle",
    liveVisual: true,
    showCropGuides: true,
    read: () => {
      const d = getZone("book.display");
      return {
        top: Math.round(Number(d.display_crop_top) || 0),
        bottom: Math.round(Number(d.display_crop_bottom) || 0),
      };
    },
    defaultValue: () => {
      const d = zoneDefaults("book.display");
      return {
        top: Math.round(Number(d.display_crop_top) || 0),
        bottom: Math.round(Number(d.display_crop_bottom) || 0),
      };
    },
    format: val => `${val.top}% · ${val.bottom}%`,
    normalize: (draft, changedKey) => normalizeCropPair(draft, changedKey),
    controls: () => [
      { type: "slider", field: "top", label: "Top", min: 0, max: 100, step: 1, bigStep: 5, unit: "%" },
      { type: "slider", field: "bottom", label: "Bottom", min: 0, max: 100, step: 1, bigStep: 5, unit: "%" },
    ],
    preview: val => previewZone("book.display", { display_crop_top: val.top, display_crop_bottom: val.bottom }),
    cancelPreview: () => cancelPreview("book.display", ["display_crop_top", "display_crop_bottom"]),
    write: val => saveZone("book.display", { display_crop_top: val.top, display_crop_bottom: val.bottom }),
  },
  {
    id: "book.display.auto_scroll",
    category: "Display",
    label: "Auto scroll",
    keywords: ["scroll", "auto", "auto-scroll", "follow", "behavior", "band", "line", "top", "bottom", "position", "percent", "crop"],
    scope: "book",
    zone: "book.display",
    kind: "bundle",
    liveVisual: true,
    showCropGuides: true,
    read: () => {
      const d = getZone("book.display");
      return {
        behavior: d.scroll_follow === "line" ? "line" : "band",
        top: Math.round(Number(d.scroll_crop_top) || 0),
        bottom: Math.round(Number(d.scroll_crop_bottom) || 0),
        line: Math.round(Number(d.scroll_line_percent) || 0),
      };
    },
    defaultValue: () => {
      const d = zoneDefaults("book.display");
      return {
        behavior: d.scroll_follow === "line" ? "line" : "band",
        top: Math.round(Number(d.scroll_crop_top) || 0),
        bottom: Math.round(Number(d.scroll_crop_bottom) || 0),
        line: Math.round(Number(d.scroll_line_percent) || 0),
      };
    },
    format: val => (val.behavior === "line" ? `Line · ${val.line}%` : `Band · ${val.top}% / ${val.bottom}%`),
    normalize: (draft, changedKey) => {
      const pair = normalizeCropPair({ top: draft.top, bottom: draft.bottom }, changedKey);
      return {
        behavior: draft.behavior === "line" ? "line" : "band",
        top: pair.top,
        bottom: pair.bottom,
        line: clampInt(draft.line, 0, 100, 50),
      };
    },
    controls: draft => [
      {
        type: "choice",
        field: "behavior",
        label: "Behavior",
        options: [
          { value: "band", label: "Band" },
          { value: "line", label: "Line" },
        ],
      },
      ...(draft.behavior === "line"
        ? [{ type: "slider", field: "line", label: "Line", min: 0, max: 100, step: 1, bigStep: 5, unit: "%" }]
        : [
            { type: "slider", field: "top", label: "Top", min: 0, max: 100, step: 1, bigStep: 5, unit: "%" },
            { type: "slider", field: "bottom", label: "Bottom", min: 0, max: 100, step: 1, bigStep: 5, unit: "%" },
          ]),
    ],
    preview: val => previewZone("book.display", {
      scroll_follow: val.behavior,
      scroll_crop_top: val.top,
      scroll_crop_bottom: val.bottom,
      scroll_line_percent: val.line,
    }),
    cancelPreview: () => cancelPreview("book.display", [
      "scroll_follow",
      "scroll_crop_top",
      "scroll_crop_bottom",
      "scroll_line_percent",
    ]),
    write: val => saveZone("book.display", {
      scroll_follow: val.behavior,
      scroll_crop_top: val.top,
      scroll_crop_bottom: val.bottom,
      scroll_line_percent: val.line,
    }),
  },

  // ── Layout (Steno / QWERTY Board) ────────────────────────────────────────
  {
    id: "book.board.keyboard",
    category: "Layout",
    label: "Keyboard board",
    keywords: ["board", "keyboard", "steno", "qwerty", "visual"],
    scope: "book",
    zone: "book.board",
    key: "keyboard",
    kind: "choice",
    liveVisual: true,
    when: () => !keyboardRunLocked("book"),
    choices: choiceList([["steno", "Steno"], ["qwerty", "QWERTY"]]),
    write: value => saveKeyboardSettings("book", { visual: value }),
  },
  {
    id: "board.board_y",
    category: "Layout",
    label: "Board position",
    keywords: ["board", "steno", "keyboard", "diagram", "position", "vertical", "y"],
    scope: "mode",
    surface: "board",
    key: "board_y",
    kind: "range",
    step: 1,
    bigStep: 5,
    unit: "%",
    liveVisual: true,
  },
  {
    id: "board.board_size",
    category: "Layout",
    label: "Board size",
    keywords: ["board", "steno", "keyboard", "diagram", "size", "scale"],
    scope: "mode",
    surface: "board",
    key: "board_size",
    kind: "range",
    step: 5,
    bigStep: 10,
    unit: "%",
    liveVisual: true,
  },
  {
    id: "board.split",
    category: "Layout",
    label: "Steno board layout",
    keywords: ["steno", "split", "static", "layout", "ergo", "board"],
    scope: "mode",
    surface: "board",
    key: "split",
    kind: "choice",
    liveVisual: true,
    when: ctx => !ctx.isQwerty,
    choices: choiceList([[false, "Static"], [true, "Split"]]),
  },
  {
    id: "board.split_distance",
    category: "Layout",
    label: "Steno split distance",
    keywords: ["steno", "split", "distance", "gap", "board"],
    scope: "mode",
    surface: "board",
    key: "split_distance",
    kind: "range",
    step: 1,
    bigStep: 5,
    unit: "%",
    liveVisual: true,
    when: ctx => !ctx.isQwerty && !!getZone(`${MODE_PREFIX(ctx)}.board`).split,
  },
  {
    id: "board.qwerty_mode",
    category: "Layout",
    label: "QWERTY display",
    keywords: ["qwerty", "mirror", "keyboard", "board", "off"],
    scope: "mode",
    surface: "board",
    key: "qwerty_mode",
    kind: "choice",
    liveVisual: true,
    when: ctx => ctx.isQwerty,
    choices: choiceList([["mirror", "Mirror"], ["off", "Off"]]),
    write: (value, ctx) => saveKeyboardSettings(activeProfile(ctx), { mode: value }),
  },
  {
    id: "board.qwerty_style",
    category: "Layout",
    label: "QWERTY shape",
    keywords: ["qwerty", "shape", "staggered", "split", "matrix", "ortho", "alice"],
    scope: "mode",
    surface: "board",
    key: "qwerty_style",
    kind: "choice",
    liveVisual: true,
    when: ctx => ctx.isQwerty,
    choices: choiceList([
      ["staggered", "Staggered"],
      ["split", "Split"],
      ["matrix", "Matrix"],
      ["split_matrix", "Split Matrix"],
      ["alice", "Alice"],
    ]),
    write: (value, ctx) => saveKeyboardSettings(activeProfile(ctx), { style: value }),
  },
  {
    id: "board.qwerty_layout",
    category: "Layout",
    label: "QWERTY layout",
    keywords: ["qwerty", "colemak", "dvorak", "graphite", "canary", "workman", "keymap"],
    scope: "mode",
    surface: "board",
    key: "qwerty_layout",
    kind: "choice",
    liveVisual: true,
    when: ctx => ctx.isQwerty,
    choices: choiceList([
      ["qwerty", "QWERTY"],
      ["colemak_dh", "Colemak-DH"],
      ["colemak", "Colemak"],
      ["dvorak", "Dvorak"],
      ["graphite", "Graphite"],
      ["canary", "Canary"],
      ["workman", "Workman"],
    ]),
    write: (value, ctx) => saveKeyboardSettings(activeProfile(ctx), { layout: value }),
  },
  {
    id: "board.qwerty_split_distance",
    category: "Layout",
    label: "QWERTY split distance",
    keywords: ["qwerty", "split", "distance", "gap"],
    scope: "mode",
    surface: "board",
    key: "qwerty_split_distance",
    kind: "range",
    step: 1,
    bigStep: 5,
    unit: "%",
    liveVisual: true,
    when: ctx => ctx.isQwerty && ["split", "split_matrix", "alice"].includes(getZone(`${MODE_PREFIX(ctx)}.board`).qwerty_style),
    preview: (value, ctx) => previewKeyboardSplit(activeProfile(ctx), Math.round(value)),
    cancelPreview: ctx => cancelKeyboardPreview(activeProfile(ctx)),
    write: (value, ctx) => saveKeyboardSettings(activeProfile(ctx), { split_distance: Math.round(value) }),
  },
  {
    id: "board.number_row",
    category: "Layout",
    label: "QWERTY number row",
    keywords: ["qwerty", "number", "row", "digits"],
    scope: "mode",
    surface: "board",
    key: "number_row",
    kind: "toggle",
    liveVisual: true,
    when: ctx => ctx.isQwerty,
    write: (value, ctx) => saveKeyboardSettings(activeProfile(ctx), { number_row: !!value }),
  },
  {
    id: "board.caps_notice",
    category: "Layout",
    label: "Caps Lock notice",
    keywords: ["caps", "capslock", "notice", "warning"],
    scope: "mode",
    surface: "board",
    key: "caps_notice",
    kind: "toggle",
    when: ctx => ctx.isQwerty,
    write: (value, ctx) => saveKeyboardSettings(activeProfile(ctx), { caps_notice: !!value }),
  },

  // ── Practice / Book Drawer Settings ──────────────────────────────────────
  {
    id: "drawer.speak",
    category: "Typing",
    label: "Kokoro TTS",
    keywords: ["tts", "voice", "speak", "audio", "kokoro", "read aloud"],
    scope: "mode",
    surface: "drawer",
    key: "speak",
    kind: "toggle",
  },
  {
    id: "drawer.delete_correct_words",
    category: "Typing",
    label: "Delete correct words",
    keywords: ["delete", "backspace", "undo", "correct", "words"],
    scope: "mode",
    surface: "drawer",
    key: "delete_correct_words",
    kind: "toggle",
  },
  {
    id: "drawer.skip_words",
    category: "Typing",
    label: "Skip words",
    keywords: ["skip", "jump", "next", "words"],
    scope: "mode",
    surface: "drawer",
    key: "skip_words",
    kind: "toggle",
  },
  {
    id: "drawer.cursor_style",
    category: "Typing",
    label: "Text cursor style",
    keywords: ["cursor", "caret", "bar", "block", "outline", "underline", "off"],
    scope: "mode",
    surface: "drawer",
    key: "cursor_style",
    kind: "choice",
    liveVisual: true,
    choices: choiceList([
      ["off", "Off"],
      ["default", "Line"],
      ["block", "Block"],
      ["outline", "Outline"],
      ["underline", "Underline"],
    ]),
  },
  {
    id: "drawer.cursor_smooth",
    category: "Typing",
    label: "Text cursor smooth",
    keywords: ["cursor", "caret", "smooth", "animation", "speed", "fast", "slow"],
    scope: "mode",
    surface: "drawer",
    key: "cursor_smooth",
    kind: "choice",
    choices: choiceList([["off", "Off"], ["fast", "Fast"], ["medium", "Medium"], ["slow", "Slow"]]),
  },
  {
    id: "drawer.cursor_blink",
    category: "Typing",
    label: "Text cursor blinking",
    keywords: ["cursor", "caret", "blink", "blinking", "solid", "smooth", "phase", "expand", "pulse", "animation"],
    scope: "mode",
    surface: "drawer",
    key: "cursor_blink",
    kind: "choice",
    liveVisual: true,
    choices: choiceList([
      ["solid", "Solid"],
      ["blink", "Blink"],
      ["smooth", "Smooth"],
      ["phase", "Phase"],
      ["expand", "Expand"],
    ]),
  },
  {
    id: "practice.drawer.case_sensitive",
    category: "Typing",
    label: "Case sensitive",
    keywords: ["case", "capital", "uppercase", "lowercase", "match"],
    scope: "practice",
    zone: "practice.drawer",
    key: "case_sensitive",
    kind: "toggle",
  },
  {
    id: "practice.drawer.space_match",
    category: "Typing",
    label: "Match spaces",
    keywords: ["space", "spaces", "whitespace", "before", "after", "exact"],
    scope: "practice",
    zone: "practice.drawer",
    key: "space_match",
    kind: "choice",
    choices: choiceList([["off", "Off"], ["before", "Before"], ["after", "After"], ["exact", "Exact"]]),
  },
  {
    id: "book.drawer.auto_enter",
    category: "Typing",
    label: "Auto-enter",
    keywords: ["enter", "auto", "advance", "sentence"],
    scope: "book",
    zone: "book.drawer",
    key: "auto_enter",
    kind: "toggle",
  },
  {
    id: "book.drawer.punctuation",
    category: "Typing",
    label: "Compromise punctuation",
    keywords: ["punctuation", "strict", "auto", "quotes", "dash"],
    scope: "book",
    zone: "book.drawer",
    key: "punctuation",
    kind: "choice",
    choices: choiceList([["strict", "Strict"], ["auto", "Auto"]]),
  },
  {
    id: "book.drawer.continue_from",
    category: "Typing",
    label: "Continue from",
    keywords: ["continue", "time", "word", "loop", "skip", "cut"],
    scope: "book",
    zone: "book.drawer",
    key: "continue_from",
    kind: "choice",
    choices: choiceList([["word", "Word"], ["loop", "Loop"], ["skip", "Skip"]]),
  },
  {
    id: "book.drawer.esc_goes_to",
    category: "Typing",
    label: "Esc goes to",
    keywords: ["esc", "escape", "reset", "restart", "next chunk", "run start"],
    scope: "book",
    zone: "book.drawer",
    key: "esc_goes_to",
    kind: "choice",
    choices: choiceList([["run_start", "Run start"], ["next_chunk", "Next chunk"]]),
  },
  {
    id: "book.drawer.media",
    category: "Typing",
    label: "Show images & scene breaks",
    keywords: ["media", "images", "pictures", "scene", "breaks", "figures"],
    scope: "book",
    zone: "book.drawer",
    key: "media",
    kind: "toggle",
  },
  {
    id: "book.drawer.phrase_briefs",
    category: "Typing",
    label: "Phrase briefs",
    keywords: ["phrase", "briefs", "helper", "multi-word", "prefer"],
    scope: "book",
    zone: "book.drawer",
    key: "phrase_briefs",
    kind: "choice",
    choices: choiceList([["auto", "Auto"], ["prefer", "Prefer phrase briefs"]]),
  },
  {
    id: "book.drawer.launch_reader",
    category: "Typing",
    label: "Launch Book server on start",
    keywords: ["launch", "reader", "server", "startup", "book"],
    scope: "book",
    zone: "book.drawer",
    key: "launch_reader",
    kind: "toggle",
  },

  // ── Learning details (Practice, when Learning is on) ─────────────────────
  {
    id: "practice.learning.max_repeats",
    category: "Learning",
    label: "Max repeats",
    keywords: ["learning", "repeats", "max", "times"],
    scope: "practice",
    zone: "practice.learning",
    key: "max_repeats",
    kind: "choice",
    when: ctx => ctx.isLearning && !(ctx.isEnglish && englishInput() === "qwerty"),
    choices: choiceList([[1, "1×"], [2, "2×"], [3, "3×"]]),
  },
  {
    id: "practice.learning.spacing",
    category: "Learning",
    label: "Repeat spacing",
    keywords: ["learning", "spacing", "range", "auto", "gap"],
    scope: "practice",
    zone: "practice.learning",
    key: "spacing",
    kind: "choice",
    when: ctx => ctx.isLearning && !(ctx.isEnglish && englishInput() === "qwerty"),
    choices: choiceList([["range", "Range"], ["auto", "Auto"]]),
  },
  {
    id: "practice.learning.gap_min",
    category: "Learning",
    label: "Min repeat gap",
    keywords: ["learning", "gap", "min", "spacing"],
    scope: "practice",
    zone: "practice.learning",
    key: "gap_min",
    kind: "range",
    step: 1,
    bigStep: 3,
    unit: "words",
    when: ctx => ctx.isLearning && !(ctx.isEnglish && englishInput() === "qwerty") && getZone("practice.learning").spacing === "range",
    write: value => {
      const cur = getZone("practice.learning");
      return saveZone("practice.learning", { gap_min: value, gap_max: Math.max(value, cur.gap_max) });
    },
  },
  {
    id: "practice.learning.gap_max",
    category: "Learning",
    label: "Max repeat gap",
    keywords: ["learning", "gap", "max", "spacing"],
    scope: "practice",
    zone: "practice.learning",
    key: "gap_max",
    kind: "range",
    step: 1,
    bigStep: 3,
    unit: "words",
    when: ctx => ctx.isLearning && !(ctx.isEnglish && englishInput() === "qwerty") && getZone("practice.learning").spacing === "range",
    write: value => {
      const cur = getZone("practice.learning");
      return saveZone("practice.learning", { gap_min: Math.min(cur.gap_min, value), gap_max: value });
    },
  },
  {
    id: "practice.learning.override",
    category: "Learning",
    label: "Override drill repeats",
    keywords: ["learning", "override", "drill", "repeats"],
    scope: "practice",
    zone: "practice.learning",
    key: "override",
    kind: "toggle",
    when: ctx => ctx.isLearning && !ctx.isEnglish,
  },
  {
    id: "practice.learning.runaway_limit",
    category: "Learning",
    label: "Runaway misstroke limit",
    keywords: ["learning", "runaway", "limit", "misstroke", "stop"],
    scope: "practice",
    zone: "practice.learning",
    key: "runaway_limit",
    kind: "range",
    step: 1,
    bigStep: 5,
    sliderMin: 0,
    sliderMax: 20,
    when: ctx => ctx.isLearning && !(ctx.isEnglish && englishInput() === "qwerty"),
  },

  // ── View (Shared) ────────────────────────────────────────────────────────
  {
    id: "app.view.clock",
    category: "View",
    label: "Show clock",
    keywords: ["clock", "time", "topbar", "view"],
    scope: "app",
    zone: "app.view",
    key: "clock",
    kind: "toggle",
  },
  {
    id: "app.view.live_scores",
    category: "View",
    label: "Show live WPM & scores",
    keywords: ["wpm", "scores", "accuracy", "live", "stats", "status", "view"],
    scope: "app",
    zone: "app.view",
    key: "live_scores",
    kind: "toggle",
    liveVisual: true,
  },
  {
    id: "app.view.current_stroke",
    category: "View",
    label: "Current stroke",
    keywords: ["current", "stroke", "label", "board", "top", "below", "off", "view"],
    scope: "app",
    zone: "app.view",
    key: "current_stroke",
    kind: "choice",
    liveVisual: true,
    choices: CURRENT_STROKE_CHOICES,
  },
  {
    id: "app.view.alternative_strokes",
    category: "View",
    label: "Alternative strokes",
    keywords: ["alternative", "alts", "strokes", "pills", "compact", "all", "view"],
    scope: "app",
    zone: "app.view",
    key: "alternative_strokes",
    kind: "choice",
    liveVisual: true,
    choices: ALTERNATIVE_STROKE_CHOICES,
  },

  // ── Theme (Shared) ───────────────────────────────────────────────────────
  {
    id: "app.theme.theme",
    category: "Theme",
    label: "Theme",
    keywords: ["color", "colors", "palette", "appearance"],
    scope: "app",
    zone: "app.theme",
    key: "theme",
    kind: "choice",
    liveVisual: true,
    choices: themeChoices,
    read: () => getCurrentThemeId(),
    preview: value => previewTheme(value),
    cancelPreview: () => endThemePreview(),
    write: value => setTheme(value),
  },

  // ── Paper Tape Appearance (Shared) ───────────────────────────────────────
  {
    id: "app.tape.show_word",
    category: "Paper Tape",
    label: "Tape show translation",
    keywords: ["tape", "paper tape", "word", "translation", "text"],
    scope: "app",
    zone: "app.tape",
    key: "show_word",
    kind: "toggle",
    liveVisual: true,
  },
  {
    id: "app.tape.size_percent",
    category: "Paper Tape",
    label: "Tape size",
    keywords: ["tape", "paper tape", "size", "scale", "zoom"],
    scope: "app",
    zone: "app.tape",
    key: "size_percent",
    kind: "range",
    step: 5,
    bigStep: 10,
    unit: "%",
    liveVisual: true,
  },
  {
    id: "app.tape.visible_lines",
    category: "Paper Tape",
    label: "Tape visible lines",
    keywords: ["tape", "paper tape", "lines", "rows", "height"],
    scope: "app",
    zone: "app.tape",
    key: "visible_lines",
    kind: "range",
    step: 1,
    bigStep: 3,
    unit: "lines",
    liveVisual: true,
  },

  // ── Steno Engine & Theory (Shared) ───────────────────────────────────────
  {
    id: "app.steno_input.input_mode",
    category: "Engine",
    label: "Steno input mode",
    keywords: ["protocol", "engine", "plover", "gemini", "hid", "plover-life", "in-app", "keyboard", "hardware", "machine"],
    scope: "app",
    zone: "app.steno_input",
    key: "input_mode",
    kind: "choice",
    choices: choiceList([
      ["plover", "Plover"],
      ["plover_life", "Plover-life"],
      ["gemini_pr", "Gemini PR"],
      ["plover_hid", "Plover HID"],
      ["keyboard", "In-app QWERTY"],
    ]),
    read: () => getEngineMode(),
    write: value => setEngineMode(value, { persist: true }),
  },
  {
    id: "app.steno_theory.theory",
    category: "Engine",
    label: "Theory",
    keywords: ["theory", "lapwing", "plover", "dictionary", "steno"],
    scope: "app",
    zone: "app.steno_theory",
    key: "theory",
    kind: "choice",
    choices: choiceList([["lapwing", "Lapwing"], ["plover", "Plover"]]),
    read: () => getZone("app.steno_theory").theory,
    write: value => {
      const suffix = getZone("app.steno_theory").dictionary === "modify" ? "_modify" : "";
      return setDictionaryProfile(`${value}${suffix}`);
    },
  },
  {
    id: "app.steno_layout.outline_preference",
    category: "Engine",
    label: "Outline preference",
    keywords: ["outline", "preference", "short", "long", "brief", "stroke", "multi-stroke"],
    scope: "app",
    zone: "app.steno_layout",
    key: "outline_preference",
    kind: "choice",
    choices: choiceList([["short", "Short"], ["long", "Long"]]),
  },
  {
    id: "app.steno_layout.view_mode",
    category: "Engine",
    label: "Steno key labels",
    keywords: ["steno", "keys", "labels", "both", "board", "view mode"],
    scope: "app",
    zone: "app.steno_layout",
    key: "view_mode",
    kind: "choice",
    liveVisual: true,
    choices: choiceList([["steno", "Steno"], ["both", "Both"]]),
  },

  // ── Actions & Complex Panels ─────────────────────────────────────────────
  {
    id: "action.switch_mode",
    category: "Actions",
    label: ctx => (ctx.isBook ? "Switch to Practice" : "Switch to Book"),
    keywords: ["switch", "practice", "book", "reader"],
    scope: "app",
    kind: "action",
    hint: ctx => (ctx.isBook ? "Practice" : "Book"),
    run: ctx => {
      const target = ctx.isBook ? "practice" : "book";
      document.querySelector(`#practiceModeChoices [data-practice-mode="${target}"]`)?.click();
    },
  },
  {
    id: "action.open_protocol",
    category: "Actions",
    label: "Steno Engine & Dictionaries",
    keywords: ["protocol", "hardware", "serial", "port", "hid", "dictionary", "dictionaries", "plover", "download"],
    scope: "app",
    kind: "action",
    hint: "Open modal",
    run: () => openLayoutModal({ tab: "protocol" }),
  },
  {
    id: "action.open_chord_test",
    category: "Actions",
    label: "Chord Test",
    keywords: ["chord", "test", "pad", "verify", "machine"],
    scope: "app",
    kind: "action",
    hint: "Open modal",
    run: () => openLayoutModal({ tab: "theory" }),
  },
  {
    id: "action.open_keymap",
    category: "Actions",
    label: "Board & Keys Customizer",
    keywords: ["board", "keys", "keymap", "customize", "number bar", "star", "remap"],
    scope: "app",
    kind: "action",
    hint: "Open modal",
    run: () => openLayoutModal({ tab: "keymap" }),
  },
  {
    id: "action.open_voice",
    category: "Actions",
    label: "Voice & Audio settings",
    keywords: ["voice", "audio", "kokoro", "tts", "speed", "pause", "blend", "model"],
    scope: "app",
    kind: "action",
    hint: "Open drawer",
    run: () => toggleSettingsDrawer("voiceSettingsDrawer", true),
  },
  {
    id: "action.open_mode_drawer",
    category: "Actions",
    label: ctx => (ctx.isBook ? "Book Settings drawer" : "Practice Settings drawer"),
    keywords: ["drawer", "practice settings", "book settings", "server"],
    scope: "mode",
    kind: "action",
    hint: "Open drawer",
    run: ctx => toggleSettingsDrawer(ctx.isBook ? "bookServerDrawer" : "practiceSettingsDrawer", true),
  },
  {
    id: "action.open_history",
    category: "Actions",
    label: "History",
    keywords: ["history", "stats", "sessions", "records", "graph", "trend"],
    scope: "app",
    kind: "action",
    hint: "Ctrl+Shift+H",
    run: () => openHistoryUI(),
  },
  {
    id: "action.open_history_settings",
    category: "Actions",
    label: "History settings",
    keywords: ["history", "retention", "recordings", "min wpm", "accuracy"],
    scope: "app",
    kind: "action",
    hint: "Open panel",
    run: () => toggleHistorySettings(document.getElementById("lessonMenuTrigger")),
  },
  {
    id: "action.open_curriculum",
    category: "Actions",
    label: "Curriculum Manager",
    keywords: ["curriculum", "lessons", "groups", "library", "manage", "add lesson"],
    scope: "practice",
    kind: "action",
    hint: "Ctrl+Shift+L",
    run: () => toggleCurriculumModal(),
  },
];

function resolveEntry(raw, ctx) {
  if (raw.scope === "practice" && !ctx.isPractice) return null;
  if (raw.scope === "book" && !ctx.isBook) return null;
  if (raw.when && !raw.when(ctx)) return null;

  const zone = raw.scope === "mode" && raw.surface ? `${MODE_PREFIX(ctx)}.${raw.surface}` : raw.zone || null;
  const schemaLimits = zone && raw.key && Object.hasOwn(SETTINGS, zone) ? zoneLimits(zone)[raw.key] || {} : {};
  const schemaDefault = zone && raw.key && Object.hasOwn(SETTINGS, zone) ? zoneDefaults(zone)[raw.key] : undefined;

  const label = typeof raw.label === "function" ? raw.label(ctx) : raw.label;
  const min = typeof raw.min === "function" ? raw.min(ctx) : (raw.min ?? schemaLimits.min ?? 0);
  const max = typeof raw.max === "function" ? raw.max(ctx) : (raw.max ?? schemaLimits.max ?? 100);
  const step = raw.step ?? schemaLimits.step ?? 1;
  const bigStep = raw.bigStep ?? step * 5;
  const sliderMin = raw.sliderMin ?? min;
  const sliderMax = Math.min(max, raw.sliderMax ?? max);
  const choices = typeof raw.choices === "function" ? raw.choices(ctx) : raw.choices || null;
  const defaultValue = typeof raw.defaultValue === "function" ? raw.defaultValue(ctx) : schemaDefault;
  const hint = typeof raw.hint === "function" ? raw.hint(ctx) : (raw.hint || "");

  return {
    ...raw,
    label,
    zone,
    isShared: raw.scope === "app",
    min,
    max,
    step,
    schemaStep: schemaLimits.step ?? null,
    bigStep,
    sliderMin,
    sliderMax,
    choices,
    defaultValue,
    hint,
    ctx,
  };
}

/** All settings/actions visible in the current mode & activity. */
export function getVisibleSettings(ctx = getActiveContext()) {
  const list = [];
  for (const raw of RAW_ENTRIES) {
    const resolved = resolveEntry(raw, ctx);
    if (resolved) list.push(resolved);
  }
  // Keep the active run mode's setting directly beneath Mode (e.g. Mode -> Time -> Words,
  // or Mode -> Words -> Time; Book: Mode -> Time -> Chunk or Mode -> Chunk -> Time).
  const activeTarget = ctx.isBook
    ? getZone("book.run").target
    : (learningApplies() ? "words" : getZone("practice.run").target);
  const modeIndices = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].modeTarget) {
      list[i].isInactiveMode = list[i].modeTarget !== activeTarget;
      modeIndices.push(i);
    }
  }
  if (modeIndices.length > 1) {
    const modeEntries = modeIndices.map(i => list[i]);
    modeEntries.sort((a, b) => Number(a.isInactiveMode) - Number(b.isInactiveMode));
    modeIndices.forEach((slot, idx) => { list[slot] = modeEntries[idx]; });
  }
  return list;
}

export function readSetting(entry) {
  if (entry.kind === "action") return null;
  if (entry.read) return entry.read(entry.ctx);
  if (!entry.zone || !entry.key) return null;
  return getZone(entry.zone)[entry.key];
}

export function formatSettingValue(entry, value = readSetting(entry)) {
  if (entry.kind === "action") return entry.hint || "Open";
  if (entry.format) return entry.format(value, entry.ctx);
  if (entry.kind === "toggle") return value ? "on" : "off";
  if (entry.kind === "choice" && entry.choices) {
    const hit = entry.choices.find(c => c.value === value);
    if (hit) return hit.label;
  }
  if (entry.kind === "range") {
    const num = Number(value);
    const text = Number.isFinite(num)
      ? (entry.precision ? num.toFixed(entry.precision) : String(num))
      : String(value ?? "");
    if (!entry.unit) return text;
    return entry.unit === "%" || entry.unit === "×" ? `${text}${entry.unit}` : `${text} ${entry.unit}`;
  }
  return String(value ?? "");
}

export function clampRangeValue(entry, rawValue) {
  const num = Number(rawValue);
  if (!Number.isFinite(num)) return readSetting(entry);
  let clamped = Math.min(entry.max, Math.max(entry.min, num));
  if (entry.schemaStep && entry.schemaStep > 0) {
    const snapped = entry.min + Math.round((clamped - entry.min) / entry.schemaStep) * entry.schemaStep;
    clamped = Math.min(entry.max, Math.max(entry.min, snapped));
  }
  if (entry.precision) return Number(clamped.toFixed(entry.precision));
  return Math.round(clamped);
}

export function previewSetting(entry, value) {
  if (entry.kind === "action") return;
  if (entry.preview) {
    entry.preview(value, entry.ctx);
    return;
  }
  if (!entry.zone || !entry.key) return;
  previewZone(entry.zone, { [entry.key]: value });
}

export function cancelSettingPreview(entry) {
  if (entry.kind === "action") return;
  if (entry.cancelPreview) {
    entry.cancelPreview(entry.ctx);
    return;
  }
  if (!entry.zone || !entry.key) return;
  cancelPreview(entry.zone, [entry.key]);
}

export async function writeSetting(entry, value) {
  if (entry.kind === "action") {
    entry.run?.(entry.ctx);
    return;
  }
  if (entry.write) return entry.write(value, entry.ctx);
  if (!entry.zone || !entry.key) return;
  return saveZone(entry.zone, { [entry.key]: value });
}

// ── Search & Grouping ──────────────────────────────────────────────────────
function normalize(text) {
  return String(text || "").toLowerCase().trim();
}

function tokenMatchScore(haystack, token, { allowFuzzy = false } = {}) {
  if (!haystack || !token) return 0;
  if (haystack === token) return 100;
  const words = haystack.split(/[\s/\-_]+/).filter(Boolean);
  if (words.includes(token)) return 88;
  if (haystack.startsWith(token)) return 80;
  if (words.some(w => w.startsWith(token))) return 68;
  if (haystack.includes(token)) return 36;
  if (!allowFuzzy || token.length < 3) return 0;
  // Ordered subsequence (light fuzzy fallback for labels only)
  let ti = 0;
  for (let i = 0; i < haystack.length && ti < token.length; i++) {
    if (haystack[i] === token[ti]) ti++;
  }
  return ti === token.length ? 12 : 0;
}

function scoreEntry(entry, tokens) {
  if (!tokens.length) return { score: 1, matchedChoices: [], directChoiceMatch: false, labelStrong: false };
  const label = normalize(entry.label);
  const category = normalize(entry.category);
  const keywords = (entry.keywords || []).map(normalize);
  const choices = entry.choices || [];

  let total = 0;
  let choiceHitCount = 0;
  let labelStrong = false;
  const matchedChoiceSet = new Set();

  for (const token of tokens) {
    const labelScore = tokenMatchScore(label, token, { allowFuzzy: true });
    if (labelScore >= 70) labelStrong = true;
    const catScore = tokenMatchScore(category, token);
    const kwScore = keywords.reduce((m, k) => Math.max(m, tokenMatchScore(k, token)), 0);

    let best = Math.max(labelScore * 1.4, catScore * 0.85, kwScore * 0.8);
    let bestChoice = 0;
    for (const c of choices) {
      const cScore = Math.max(
        tokenMatchScore(normalize(c.label), token),
        tokenMatchScore(normalize(String(c.value)), token),
      );
      if (cScore >= 30) {
        matchedChoiceSet.add(c);
        bestChoice = Math.max(bestChoice, cScore);
      }
    }
    // Count a strong choice match even when a keyword also mentions the term.
    if (bestChoice >= 55 && labelScore < 70) {
      choiceHitCount++;
    }
    if (bestChoice * 0.95 > best) {
      best = bestChoice * 0.95;
    }
    if (best <= 0) return null;
    total += best;
  }

  return {
    score: total,
    matchedChoices: choices.filter(c => matchedChoiceSet.has(c)),
    directChoiceMatch: choiceHitCount > 0,
    labelStrong,
  };
}

/**
 * Search visible settings and return grouped results preserving natural category order.
 * Also reports whether choice entries should auto-expand into the 2-column grouped view.
 */
export function searchSettings(query, ctx = getActiveContext()) {
  const visible = getVisibleSettings(ctx);
  const q = normalize(query);
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

  if (!tokens.length) {
    const groups = groupByCategory(visible.map(entry => ({
      entry,
      score: 1,
      matchedChoices: [],
      directChoiceMatch: false,
      labelStrong: false,
      autoExpand: false,
    })));
    return { groups, total: visible.length };
  }

  const hits = [];
  for (const entry of visible) {
    const hit = scoreEntry(entry, tokens);
    if (hit) hits.push({ entry, ...hit });
  }
  hits.sort((a, b) => b.score - a.score);

  const choiceHits = hits.filter(h => h.entry.kind === "choice");
  const fewChoices = choiceHits.length > 0 && choiceHits.length <= 2 && hits.length <= 5;
  hits.forEach((hit, index) => {
    if (hit.entry.kind === "choice") {
      // Auto-expand when:
      // - it's the top hit with an exact/prefix label match (e.g. "time", "mode", "words", "theme"),
      // - narrowing to 1–2 choice settings, or
      // - the user searched directly for a choice value (e.g. "sepia", "5k", "30s").
      const topLabelHit = index === 0 && hit.labelStrong;
      hit.autoExpand = topLabelHit || fewChoices || (hit.directChoiceMatch && hit.matchedChoices.length > 0);
    } else {
      hit.autoExpand = false;
    }
  });

  // Group matched items by category, ordered by each category's best hit score.
  const groups = groupByCategory(hits);
  return { groups, total: hits.length };
}

function groupByCategory(items) {
  const map = new Map();
  for (const item of items) {
    const cat = item.entry.category;
    if (!map.has(cat)) map.set(cat, { category: cat, shared: item.entry.isShared, items: [] });
    const group = map.get(cat);
    if (!item.entry.isShared) group.shared = false;
    group.items.push(item);
  }
  return Array.from(map.values());
}

export { saveZones };
