import { ensureStenoDict, isDictReady, resetStrokeBuffer, translateStroke, getStenoBufferEpoch, normalizeDictionaryProfile, profileTheory } from "./steno-dict.js";
import { fetchJSON } from "../core/api.js";
import { loadZone, saveZone } from "../core/settings-zones.js";
import { hasBlockingOverlay } from "../core/overlays.js";
import { getCustomLayoutConfig, loadCustomLayout } from "../settings/customize.js";
import { PloverHidReceiver } from "./plover-hid.js";
import { PloverLifeLink } from "./plover-life.js";
import { StenoLink } from "./steno-link.js";

// Standard Plover QWERTY layout mapping
const QWERTY_MAP = {
  // Left Hand Consonants
  KeyQ: "S-", KeyA: "S-",
  KeyW: "T-", KeyS: "K-",
  KeyE: "P-", KeyD: "W-",
  KeyR: "H-", KeyF: "R-",

  // Left Vowels
  KeyC: "A-", KeyV: "O-",

  // Asterisk Column
  KeyT: "*", KeyG: "*",
  KeyY: "*", KeyH: "*",

  // Right Vowels
  KeyN: "-E", KeyM: "-U",

  // Right Hand Consonants
  KeyU: "-F", KeyJ: "-R",
  KeyI: "-P", KeyK: "-B",
  KeyO: "-L", KeyL: "-G",
  KeyP: "-T", Semicolon: "-S",
  BracketLeft: "-D", Quote: "-Z",

  // Number Bar
  Digit1: "#", Digit2: "#", Digit3: "#", Digit4: "#", Digit5: "#",
  Digit6: "#", Digit7: "#", Digit8: "#", Digit9: "#", Digit0: "#",
  Minus: "#", Equal: "#", Backquote: "#",

  // Common fallbacks by key character
  q: "S-", a: "S-", w: "T-", s: "K-", e: "P-", d: "W-", r: "H-", f: "R-",
  c: "A-", v: "O-", t: "*", g: "*", y: "*", h: "*",
  n: "-E", m: "-U", u: "-F", j: "-R", i: "-P", k: "-B", o: "-L", l: "-G",
  p: "-T", ";": "-S", "[": "-D", "'": "-Z",
  "1": "#", "2": "#", "3": "#", "4": "#", "5": "#",
  "6": "#", "7": "#", "8": "#", "9": "#", "0": "#", "-": "#", "=": "#"
};

// Board position of each physical key (ui/js/steno/keyboard-layout.js). The
// theory's key map (settings/customize.js) can give a position another steno key.
const STENO_POSITION = {
  "T-": "leftT", "K-": "leftK", "P-": "leftP", "W-": "leftW", "H-": "leftH", "R-": "leftR",
  "A-": "leftA", "O-": "leftO", "-E": "rightE", "-U": "rightU",
  "-F": "rightF", "-R": "rightR", "-P": "rightP", "-B": "rightB", "-L": "rightL", "-G": "rightG",
  "-T": "rightT", "-S": "rightS", "-D": "rightD", "-Z": "rightZ", "#": "numberBar",
};
const SPLIT_POSITION = {
  KeyQ: "leftSUpper", q: "leftSUpper", KeyA: "leftSLower", a: "leftSLower",
  KeyT: "leftStarUpper", t: "leftStarUpper", KeyG: "leftStarLower", g: "leftStarLower",
  KeyY: "rightStarUpper", y: "rightStarUpper", KeyH: "rightStarLower", h: "rightStarLower",
};
// The key a position sends: its own, unless the map names another ("" = off).
function mappedKey(custom, position, own) {
  const map = custom.keyMap;
  return map && Object.hasOwn(map, position) ? map[position] : own;
}

const NOOP_KEYS = new Set([
  "KeyZ", "KeyX", "KeyB", "Comma", "Period", "Slash", "BracketRight", "Backslash",
  "z", "x", "b", ",", ".", "/", "]", "\\"
]);

const CANONICAL_ORDER = [
  "#",
  "S-", "T-", "K-", "P-", "W-", "H-", "R-",
  "A-", "O-",
  "*",
  "-E", "-U",
  "-F", "-R", "-P", "-B", "-L", "-G", "-T", "-S", "-D", "-Z"
];

const LEFT_KEYS = new Set(["S-", "T-", "K-", "P-", "W-", "H-", "R-"]);
const VOWELS_STAR = new Set(["A-", "O-", "*", "-E", "-U"]);
const RIGHT_KEYS = new Set(["-F", "-R", "-P", "-B", "-L", "-G", "-T", "-S", "-D", "-Z"]);

export function formatOutline(keysIterable) {
  const keys = new Set(keysIterable);
  if (!keys.size) return "";

  const parts = [];
  const hasNumber = keys.has("#");
  const hasVowelOrStar = [...keys].some((k) => VOWELS_STAR.has(k));
  const hasLeft = [...keys].some((k) => LEFT_KEYS.has(k));
  const hasRight = [...keys].some((k) => RIGHT_KEYS.has(k));

  if (hasNumber) parts.push("#");

  for (const k of CANONICAL_ORDER) {
    if (k === "#") continue;
    if (keys.has(k)) {
      parts.push(k.replace(/-/g, ""));
    } else if (k === "*" && !hasVowelOrStar && hasLeft && hasRight) {
      if (!parts.includes("-")) parts.push("-");
    }
  }

  const res = parts.join("");
  if (hasRight && !hasLeft && !hasVowelOrStar) {
    if (res.startsWith("#")) return "#-" + res.slice(1);
    return "-" + res;
  }
  return res;
}

// State
const ENGINE_MODES = ["plover", "keyboard", "gemini_pr", "plover_hid", "plover_life"];
// Modes whose strokes arrive as raw keys from FalcoType itself (not Plover's translation).
const RAW_ENGINE_MODES = ["keyboard", "gemini_pr", "plover_hid", "plover_life"];
let engineMode = "plover"; // one of ENGINE_MODES
// The theory drives the caret, number bar and Lapwing extras; the profile adds
// the dictionary source: "lapwing" | "lapwing_modify" | "plover" | "plover_modify".
let theory = "lapwing", dictionaryProfile = "lapwing";
// A Plover link that delivered a stroke is raw, whatever its status says yet.
// Cleared when the steno stream drops.
let ploverStrokes = false;
let hardwareStatus = { connected: false, port: null, baudrate: 9600, serial_available: false };
let ploverStatus = {
  connected: false,
  enabled: true,
  state: "disconnected",
  port: 8086,
  detail: "Disconnected / Retrying",
};
let pluginOn = true;
let savedPort = "";
let savedBaud = 9600;
let wantHardware = false;
let retryTimer = null;
let hardwareAttempts = 0;
const MAX_HARDWARE_ATTEMPTS = 2;
const HARDWARE_RETRY_DELAY = 15000;
let hardwareEpoch = 0, hardwareJob = null, hardwareChain = Promise.resolve(), hardwareStatusVersion = 0;

// Window Focus State (Drop background WebSocket chords from other apps)
// Asked fresh each time: a remembered flag stays false if a focus event is missed.
let debugFocusOverride = false;
export function isWindowActive() {
  if (debugFocusOverride) return true;
  try {
    if (typeof document !== "undefined" && typeof document.hasFocus === "function") return document.hasFocus();
  } catch (_) {}
  return true;
}

// Keyboard Chording State
const downKeys = new Set();
const strokeKeys = new Set();
let releaseDebounce = null;
let keyboardInputContext = null;
let resultInputOwner = null;
let bookTypingPolicy = null;
let practiceTypingPolicy = null;
let focusNoticeGate = null;
// Focus notice gate: while the typing surface is blurred out of focus,
// the first key or stroke restores focus without emitting any steno input.
export function registerFocusNoticeGate(gate) {
  focusNoticeGate = gate;
  return () => { if (focusNoticeGate === gate) focusNoticeGate = null; };
}
// Book owns its typing route; protocol configuration remains shared with Practice.
export function registerBookTypingPolicy(read) {
  bookTypingPolicy = read;
  return () => { if (bookTypingPolicy === read) bookTypingPolicy = null; };
}
// Practice types text in English: QWERTY keys, or Plover's own text in simple
// steno ("steno_text"); either way its input takes text and no strokes.
export function registerPracticeTypingPolicy(read) {
  practiceTypingPolicy = read;
  return () => { if (practiceTypingPolicy === read) practiceTypingPolicy = null; };
}
const practiceText = () => ["qwerty", "steno_text"].includes(practiceTypingPolicy?.());
const qwertyTyping = () => bookTypingPolicy?.() === "qwerty" || practiceText();
// A result owns routing on the existing stream, never another input device.
// The returned disposer cannot unregister a newer result's ownership.
export function registerStenoResultInput(context, canInput) {
  const owner = { context, canInput };
  resultInputOwner = owner;
  return () => { if (resultInputOwner === owner) resultInputOwner = null; };
}
function resultInputContext() { return resultInputOwner?.canInput() ? resultInputOwner.context : null; }
let initialization = null;

function shouldInterceptKeyboard(e) {
  if (engineMode !== "keyboard") return false;
  const active = document.activeElement;
  const chordTest = !!active?.classList?.contains?.("chord-test-input");
  const resultContext = resultInputContext();
  const bookCommand = !!resultContext;
  if (!resultContext && !chordTest && active?.id === "bookPracticeInput" && bookTypingPolicy?.() === "qwerty") return false;
  if (!resultContext && !chordTest && practiceText()) return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  // If target is an input/textarea in a modal (e.g. typing in search), don't intercept unless it's practice input or test pad
  if (document.body?.classList?.contains?.("book-practice-mode") &&
      !bookCommand && !chordTest && (active?.id !== "bookPracticeInput" || active.readOnly)) return false;
  if (!bookCommand && !chordTest && hasBlockingOverlay({ includeMenus: true })) return false;
  if (active?.closest?.("#settingsPalette, #paperTapeQuickSettings, #paperTape, #inAppTapeSettings, #dictionarySettings, #keyboardLayoutMenuTrigger, #keyboardLayoutMenuContent, .normal-keyboard-panel, .normal-keyboard-controls")) return false;
  if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
    const commandField = !!(active.dataset?.bookResultContext && active.dataset.bookResultContext === resultContext);
    const replayControl = bookCommand && active.matches?.("[data-book-progress], [data-book-speed]");
    if (!commandField && !replayControl && !["practiceInput", "bookPracticeInput"].includes(active.id) && !active.classList.contains("chord-test-input")) {
      return false;
    }
  }
  // Check if key is a steno key or no-op key
  return Boolean(QWERTY_MAP[e.code] || QWERTY_MAP[e.key] || NOOP_KEYS.has(e.code) || NOOP_KEYS.has(e.key));
}

function isS1NumberKey() {
  const custom = getCustomLayoutConfig();
  if (custom.numberKeyAlt === "s1") return true;
  if (custom.numberKeyAlt === "none" && custom.hasNumberBar) return false;
  return theory !== "plover";
}

function keyToSteno(e) {
  const custom = getCustomLayoutConfig();
  const lapwing = isS1NumberKey();
  if (e.code === "KeyQ" || e.key === "q") return mappedKey(custom, "leftSUpper", lapwing ? "#" : "S-");

  // Check if disabled by custom layout
  if (custom.hasNumberBar === false) {
    if (e.code?.startsWith("Digit") || (e.key >= "0" && e.key <= "9") || e.code === "Minus" || e.code === "Equal" || e.code === "Backquote") {
      return "";
    }
  }
  if (custom.hideLeftStar) {
    if (e.code === "KeyT" || e.key === "t" || e.code === "KeyG" || e.key === "g") {
      return "";
    }
  }
  if (custom.hideRightStar) {
    if (e.code === "KeyY" || e.key === "y" || e.code === "KeyH" || e.key === "h") {
      return "";
    }
  }

  const own = QWERTY_MAP[e.code] || QWERTY_MAP[e.key] || "";
  if (!own) return "";
  return mappedKey(custom, SPLIT_POSITION[e.code] || SPLIT_POSITION[e.key] || STENO_POSITION[own], own);
}

// A stroke's keys in steno order. A physical machine's own key names (Gemini PR,
// Plover HID: S1-, *3, #1...) go through the custom layout and the S1 number
// key; Plover and Plover-life send steno keys already, so those are only tidied.
function canonicalKeys(rawKeys, physical) {
  const held = new Set();
  if (!physical) {
    for (const raw of rawKeys || []) {
      const key = String(raw);
      if (CANONICAL_ORDER.includes(key)) held.add(key);
      else if (key.startsWith("#")) held.add("#");
      else if (key.startsWith("*")) held.add("*");
    }
    return orderedKeys(held);
  }
  const custom = getCustomLayoutConfig();
  const lapwing = isS1NumberKey();
  const put = (position, own) => { const mapped = mappedKey(custom, position, own); if (mapped) held.add(mapped); };
  for (const raw of rawKeys || []) {
    const key = String(raw);
    if (key === "Fn" || key === "pwr" || key === "res1" || key === "res2") continue;
    if (key === "S1-") put("leftSUpper", lapwing ? "#" : "S-");
    else if (key === "S2-") put("leftSLower", "S-");
    else if (key.startsWith("#")) {
      if (custom.hasNumberBar !== false) put("numberBar", "#");
    }
    else if (key.startsWith("*")) {
      if (key === "*1" || key === "*2") {
        if (!custom.hideLeftStar) put(key === "*1" ? "leftStarUpper" : "leftStarLower", "*");
      } else if (key === "*3" || key === "*4") {
        if (!custom.hideRightStar) put(key === "*3" ? "rightStarUpper" : "rightStarLower", "*");
      } else {
        held.add("*");
      }
    }
    else if (CANONICAL_ORDER.includes(key)) put(STENO_POSITION[key], key);
  }
  return orderedKeys(held);
}

function flushKeyboardStroke() {
  clearTimeout(releaseDebounce);
  releaseDebounce = null;
  if (downKeys.size > 0 || strokeKeys.size === 0) return;

  const rawKeys = orderedKeys(strokeKeys);
  const outline = formatOutline(rawKeys);
  strokeKeys.clear();
  if (outline) dispatchStrokeEvent(outline, rawKeys, "keyboard", keyboardInputContext);
  keyboardInputContext = null;
}

function handleKeyDown(e) {
  if (focusNoticeGate?.consumeKey?.(e)) return;
  if (!shouldInterceptKeyboard(e)) return;

  const stenoKey = keyToSteno(e);
  if (NOOP_KEYS.has(e.code) || NOOP_KEYS.has(e.key)) {
    e.preventDefault();
    return;
  }

  if (stenoKey) {
    e.preventDefault();
    if (!e.repeat) document.dispatchEvent(new CustomEvent("steno-key", { detail: { type: "keydown", code: e.code, key: stenoKey } }));
    if (downKeys.size === 0 && strokeKeys.size > 0) flushKeyboardStroke();
    if (!strokeKeys.size) keyboardInputContext = resultInputContext();
    downKeys.add(e.code);
    strokeKeys.add(stenoKey);

    document.dispatchEvent(new CustomEvent("steno-chord-preview", {
      detail: { keys: orderedKeys(strokeKeys) }
    }));
  }
}

function handleKeyUp(e) {
  if (engineMode !== "keyboard") return;
  if (!downKeys.has(e.code)) return;

  downKeys.delete(e.code);
  document.dispatchEvent(new CustomEvent("steno-key", { detail: { type: "keyup", code: e.code, key: keyToSteno(e) } }));

  // A new chord commits this fully released stroke before the delay expires.
  if (downKeys.size === 0 && strokeKeys.size > 0) {
    clearTimeout(releaseDebounce);
    releaseDebounce = setTimeout(flushKeyboardStroke, 28);
  }
}

function orderedKeys(keys) {
  const held = new Set(keys);
  return CANONICAL_ORDER.filter((key) => held.has(key));
}

let inputEpoch = 0, translationQueue = { tail: Promise.resolve(), pending: 0 };
const bufferEpoch = () => typeof getStenoBufferEpoch === "function" ? getStenoBufferEpoch() : 0;
function retireInput() {
  inputEpoch++; translationQueue = { tail: Promise.resolve(), pending: 0 };
  clearTimeout(releaseDebounce); releaseDebounce = null;
  downKeys.clear(); strokeKeys.clear(); keyboardInputContext = null;
  // The HID reader chords in the backend: it drops its open chord, and a stroke it
  // finished before this reached it comes back with the old epoch and is dropped.
  // Only a page using HID resets it: the reader (and its epoch) is shared by every page.
  if (hidActive()) sendPloverHid({ type: "reset", epoch: inputEpoch });
}

function publishStroke(outline, source, rawKeys, strokeId, inputContext) {
  if (!inputContext && qwertyTyping()) return;
  const currentContext = resultInputContext();
  if (inputContext !== currentContext && (inputContext || currentContext)) return;
  const result = translateStroke(outline);
  if (result.command) document.dispatchEvent(new CustomEvent("steno-command", {
    detail: { ...result.command, rawKeys, strokeId, inputContext, seq: result.seq, outline, source }
  }));
  if (result.undo) {
    document.dispatchEvent(new CustomEvent("steno-undo", {
      detail: {
        word: result.word,
        rawKeys, strokeId, inputContext,
        seq: result.seq,
        seqs: result.seqs || [],
        silent: result.silent,
        ...(result.format_state ? { format_state: result.format_state } : {}),
        outline,
        source,
        timestamp: Date.now(),
      }
    }));
    return;
  }
  if (!result.seq) return;
  // A repeat of several translations reports each one, oldest first.
  for (const part of [...(result.before || []), result]) document.dispatchEvent(new CustomEvent("steno-word", {
    detail: wordDetail(part, outline, rawKeys, strokeId, inputContext, source)
  }));
}

function wordDetail(result, outline, rawKeys, strokeId, inputContext, source) {
  return {
    word: result.word || "",
    rawKeys, strokeId, inputContext,
    outline: result.outline || outline,
    matched: !!result.matched,
    replaced: !!result.replaced,
    absorbed: result.absorbed || [],
    pending: !!result.pending,
    silent: !!result.silent,
    ...(result.format_state ? { format_state: result.format_state } : {}),
    ...(result.formatted ? { formatted: true, format_has_prefix: !!result.format_has_prefix } : {}),
    ...(result.command ? { command: result.command } : {}),
    // What the stroke's own entry writes and does, for the paper tape, and Ruby's
    // note for a command (Book's Enter check reads it too).
    ...(result.tape ? { tape: result.tape } : {}),
    ...(result.command_note ? { command_note: result.command_note } : {}),
    ...(result.enter ? { enter: true } : {}),
    ...(result.undo_from ? { undo_from: result.undo_from } : {}),
    source,
    seq: result.seq,
    timestamp: Date.now(),
  };
}

let strokeIdCounter = 0;
function dispatchStrokeEvent(outline, rawKeys = [], source = "keyboard", inputContext = resultInputContext()) {
  if (!inputContext && qwertyTyping()) return;
  const currentContext = resultInputContext();
  if (inputContext !== currentContext && (inputContext || currentContext)) return;
  const strokeId = ++strokeIdCounter;
  document.dispatchEvent(new CustomEvent("steno-stroke", {
    detail: { outline, rawKeys, source, strokeId, inputContext, timestamp: Date.now() }
  }));

  const queue = translationQueue, epoch = inputEpoch, buffer = bufferEpoch(), selectedProfile = dictionaryProfile;
  const current = () => epoch === inputEpoch && buffer === bufferEpoch() && selectedProfile === dictionaryProfile;
  if (isDictReady() && queue.pending === 0) {
    publishStroke(outline, source, rawKeys, strokeId, inputContext);
    return;
  }
  queue.pending++;
  queue.tail = queue.tail.then(async () => {
    if (!current()) return;
    await ensureStenoDict(selectedProfile);
    if (current() && isDictReady()) publishStroke(outline, source, rawKeys, strokeId, inputContext);
  }).catch((err) => {
    console.warn("[StenoEngine] Translation failed:", err);
  }).finally(() => { queue.pending--; });
}

// Debug autopilot only: the same route as a released physical chord.
export function injectDebugStroke(outline) {
  dispatchStrokeEvent(outline, [], "autopilot");
}
// Debug autopilot only: its controls live in their own window, so while a run is
// open this window counts as active even when that one has focus.
export function setDebugFocusOverride(value) {
  debugFocusOverride = !!value;
}

// --- Input sources over the page's one steno stream (steno-link.js) ---
const link = new StenoLink();

// One event for every source's status: `source` names it, `status` is its getter's copy.
function emitLinkStatus(source) {
  const status = { gemini_pr: getHardwareStatus, plover: getPloverStatus, plover_hid: getPloverHidStatus, plover_life: getPloverLifeStatus }[source]?.() ?? null;
  document.dispatchEvent(new CustomEvent("steno-link-status", { detail: { source, status } }));
}
const statusOf = ({ type, source, ...status }) => status;

// A physical machine's stroke (Gemini PR, Plover HID), from the picked source while this window is active.
function machineStroke(source, rawKeys) {
  if (engineMode !== source || !isWindowActive()) return;
  const keys = canonicalKeys(rawKeys, true);
  const outline = formatOutline(keys);
  if (!outline) return;
  if (focusNoticeGate?.consumeStroke?.(source)) return;
  dispatchStrokeEvent(outline, keys, source);
}

// --- Gemini PR (serial reader in the backend) ---
link.register("gemini_pr", {
  message: (data) => {
    if (data.type === "status") {
      const wasConnected = hardwareStatus.connected;
      hardwareStatusVersion++;
      hardwareStatus = { ...hardwareStatus, ...statusOf(data) };
      emitLinkStatus("gemini_pr");
      if (!hardwareStatus.connected && engineMode === "gemini_pr" && wantHardware) {
        if (wasConnected) hardwareAttempts = 0;
        scheduleHardwareRetry();
      }
    } else if (data.type === "stroke" && wantHardware) machineStroke("gemini_pr", data.raw_keys);
  },
});

// --- Plover HID (native reader and chording in the backend) ---
// The receiver is created on first use, so probes that never pick this mode never touch it.
let ploverHid = null;
let wantPloverHid = true;
let hidNeedsSync = false;
// Remembered devices ([{ key, name }]) from app.steno_input.hid_devices.
let rememberedHid = [];
let ploverHidStatus = { available: true, active: false, connected: false, devices: [], remembered: [], others: [], error: "" };
const hidActive = () => engineMode === "plover_hid" && wantPloverHid;

function syncPloverHid() {
  if (!hidActive()) return;
  const ok = sendPloverHid({ type: "use", keys: ploverHidReceiver().useKeys(), epoch: inputEpoch });
  hidNeedsSync = !ok;
}

function ploverHidReceiver() {
  return ploverHid ||= new PloverHidReceiver({
    remembered: rememberedHid,
    onRemember: (list) => {
      rememberedHid = list;
      saveZone("app.steno_input", { hid_devices: list.map(({ key, name }) => ({ key, name: name || "" })) }).catch((err) => {
        console.warn("[StenoEngine] Could not save Plover HID devices:", err);
      });
    },
    onUse: (keys) => {
      const ok = sendPloverHid({ type: "use", keys, epoch: inputEpoch });
      hidNeedsSync = !ok;
    },
    onStatus: (status) => {
      ploverHidStatus = status;
      emitLinkStatus("plover_hid");
    },
  });
}

link.register("plover_hid", {
  // The reader's status, its finished stroke (every key up) and the live keys of a held chord.
  message: (data) => {
    if (!hidActive()) return;
    if (data.type === "status") {
      ploverHidReceiver().update(statusOf(data));
      if (hidNeedsSync) syncPloverHid();
    }
    else if (data.type === "stroke") { if (data.epoch === inputEpoch) machineStroke("plover_hid", data.raw_keys); }
    else if (data.type === "keys") ploverHidKeys(data.raw_keys);
  },
  // The reader chords no device until it hears which ones count. A reopened
  // stream may mean a restarted backend, so the reader is started again.
  open: (reopened) => {
    if (!hidActive()) return;
    if (reopened) void startPloverHid();
    else syncPloverHid();
  },
  lost: () => {
    if (!hidActive()) return;
    hidNeedsSync = true;
    ploverHid?.offline("Lost the link to the Plover HID reader; retrying...");
  },
});

function ploverHidKeys(rawKeys) {
  if (!isWindowActive() || focusNoticeGate?.isBlocking?.()) return;
  const keys = canonicalKeys(rawKeys, true);
  if (keys.length) document.dispatchEvent(new CustomEvent("steno-chord-preview", { detail: { keys } }));
}
function sendPloverHid(message) {
  const sent = link.send("plover_hid", message);
  if (!sent) hidNeedsSync = true;
  return sent;
}

export function getPloverHidStatus() {
  const remembered = ploverHid ? ploverHidStatus.remembered : rememberedHid.map((row) => ({ ...row, connected: false }));
  return { ...ploverHidStatus, wanted: wantPloverHid, devices: [...ploverHidStatus.devices],
    remembered: remembered.map((row) => ({ ...row })), others: (ploverHidStatus.others || []).map((row) => ({ ...row })) };
}

// Starts the backend's 1 s device scan (or scans now when it runs) and tells it the devices.
async function startPloverHid() {
  if (!hidActive()) return getPloverHidStatus();
  const receiver = ploverHidReceiver();
  try {
    const res = await fetchJSON("/api/steno/plover_hid/start", { method: "POST" });
    if (hidActive() && res?.status) receiver.update(res.status);
  } catch (err) {
    receiver.offline(`Plover HID reader not reachable: ${err?.message || err}`);
  }
  link.open();
  if (hidActive()) syncPloverHid();
  return getPloverHidStatus();
}

async function stopPloverHid() {
  ploverHid?.offline();
  try { await fetchJSON("/api/steno/plover_hid/stop", { method: "POST" }); } catch (_) {}
}

export async function forgetPloverHidDevice(key) {
  if (ploverHid) return ploverHid.forget(key);
  rememberedHid = rememberedHid.filter((row) => row.key !== key);
  await saveZone("app.steno_input", { hid_devices: rememberedHid.map(({ key, name }) => ({ key, name: name || "" })) }).catch(() => {});
  emitLinkStatus("plover_hid");
}

export function usePloverHidDevice(key) {
  ploverHidReceiver().remember([key]);
}

// Connect / Scan now: picks the mode if needed and scans right away.
export async function connectPloverHid() {
  wantPloverHid = true;
  if (engineMode !== "plover_hid") { await setEngineMode("plover_hid", { persist: true }); return getPloverHidStatus(); }
  return startPloverHid();
}

export async function disconnectPloverHid() {
  wantPloverHid = false;
  await stopPloverHid();
}

// --- Plover-life (our engine over its local WebSocket; the backend holds the link) ---
// FalcoType translates its raw strokes; Plover-life is muted while this window has focus.
let ploverLife = null;
let wantPloverLife = true;
let ploverLifePort = 8765;

function ploverLifeLink() {
  return ploverLife ||= new PloverLifeLink({
    link,
    isActive: () => engineMode === "plover_life" && isWindowActive(),
    onStroke: (keys) => {
      if (engineMode !== "plover_life" || !isWindowActive()) return;
      const canonical = canonicalKeys(keys, false);
      const outline = formatOutline(canonical);
      if (!outline) return;
      if (focusNoticeGate?.consumeStroke?.("plover_life")) return;
      dispatchStrokeEvent(outline, canonical, "plover_life");
    },
    onStatus: () => emitLinkStatus("plover_life"),
  });
}

export function getPloverLifeStatus() {
  return { state: "off", detail: "Off", connected: false, paired: false, ...ploverLife?.status, wanted: wantPloverLife, port: ploverLifePort };
}

// Connect: picks the mode if needed, and retries now when it was waiting.
export async function connectPloverLife() {
  wantPloverLife = true;
  if (engineMode !== "plover_life") { await setEngineMode("plover_life", { persist: true }); return getPloverLifeStatus(); }
  await ploverLifeLink().start(ploverLifePort, { retry: true });
  return getPloverLifeStatus();
}

export async function disconnectPloverLife() {
  wantPloverLife = false;
  await ploverLife?.stop();
}

export async function pairPloverLife(code) {
  wantPloverLife = true;
  if (engineMode !== "plover_life") await setEngineMode("plover_life", { persist: true });
  await ploverLifeLink().pair(code);
  return getPloverLifeStatus();
}

export async function forgetPloverLife() {
  await ploverLifeLink().forget();
}

export async function setPloverLifePort(port) {
  const next = Math.round(Number(port));
  if (!(next >= 1024 && next <= 65535) || next === ploverLifePort) return;
  ploverLifePort = next;
  await saveZone("app.steno_input", { plover_life_port: next }).catch((err) => {
    console.warn("[StenoEngine] Could not save the Plover-life port:", err);
  });
  if (engineMode === "plover_life" && wantPloverLife) await ploverLifeLink().start(next);
}

// --- Plover's websocket plugin (the backend holds the link to Plover) ---
link.register("plover", {
  message: (data) => {
    if (data.type === "status") {
      ploverStatus = { ...ploverStatus, ...statusOf(data) };
      // The hub keeps order: no stroke of the old link follows this status.
      if (!ploverStatus.connected) ploverStrokes = false;
      emitLinkStatus("plover");
    } else if (data.type === "stroke" && pluginOn && engineMode === "plover" && isWindowActive()) {
      const keys = canonicalKeys(data.keys, false);
      const outline = data.outline || formatOutline(keys);
      // Marked raw before the stroke goes out: its listeners ask hasRawStenoStream().
      if (outline) {
        ploverStrokes = true;
        if (focusNoticeGate?.consumeStroke?.("plover")) return;
        dispatchStrokeEvent(outline, keys, "plover");
      }
    }
  },
  lost: () => forgetPloverStrokes(),
});

// The stream stays open for the page's life, so leaving the link (Disconnect,
// plugin off, another mode) is what ends its raw strokes.
function forgetPloverStrokes() {
  if (!ploverStrokes) return;
  ploverStrokes = false;
  emitLinkStatus("plover");
}

async function setBackendPlugin(on) {
  try {
    const res = await fetchJSON(on ? "/api/steno/plover/enable" : "/api/steno/plover/disable", {
      method: "POST",
    });
    if (res?.status) {
      ploverStatus = { ...ploverStatus, ...res.status };
      emitLinkStatus("plover");
    }
  } catch (err) {
    ploverStatus = {
      ...ploverStatus,
      connected: false,
      enabled: !!on,
      state: on ? "disconnected" : "disabled",
      detail: on ? "Disconnected (Plover server not detected)" : "Disabled",
    };
    emitLinkStatus("plover");
  }
}

export function getPloverStatus() {
  return { ...ploverStatus, enabled: pluginOn };
}

export async function connectPlover() {
  if (!pluginOn) {
    pluginOn = true;
    try {
      await saveZone("app.steno_input", { plover_plugin: true });
    } catch (_) {}
  }
  try {
    const res = await fetchJSON("/api/steno/plover/connect", {
      method: "POST",
    });
    if (res?.status) {
      ploverStatus = { ...ploverStatus, ...res.status };
      emitLinkStatus("plover");
    }
    link.open();
  } catch (err) {
    console.warn("[StenoEngine] Plover connect error:", err);
  }
}

export async function disconnectPlover() {
  forgetPloverStrokes();
  try {
    const res = await fetchJSON("/api/steno/plover/disable", {
      method: "POST",
    });
    if (res?.status) {
      ploverStatus = { ...ploverStatus, ...res.status };
      emitLinkStatus("plover");
    }
  } catch (err) {
    console.warn("[StenoEngine] Plover disconnect error:", err);
  }
}

export function isPloverPluginOn() {
  return pluginOn;
}

// Raw strokes reach FalcoType: its own keyboard or hardware reader, or a live
// link to Plover (plugin WebSocket) or Plover-life. Without the link Plover
// types its translations as text, which only Book and English accept (simple steno).
export function hasRawStenoStream() {
  if (practiceTypingPolicy?.() === "qwerty") return false;
  if (engineMode === "plover_life") return !!ploverLife?.status.connected;
  if (RAW_ENGINE_MODES.includes(engineMode)) return true;
  return engineMode === "plover" && pluginOn && (!!ploverStatus.connected || ploverStrokes);
}

export async function setPloverPlugin(on, options = {}) {
  pluginOn = !!on;
  if (options.persist !== false) {
    try {
      await saveZone("app.steno_input", { plover_plugin: pluginOn });
    } catch (err) {
      console.warn("[StenoEngine] Could not save plugin toggle:", err);
    }
  }
  if (!pluginOn) forgetPloverStrokes();
  await setBackendPlugin(pluginOn && engineMode === "plover");
  if (pluginOn && engineMode === "plover") link.open();
  emitLinkStatus("plover");
  document.dispatchEvent(new CustomEvent("steno-engine-mode-changed", { detail: { mode: engineMode } }));
}

// --- Public Hardware API ---
export async function listHardwarePorts() {
  try {
    const res = await fetchJSON("/api/steno/hardware/ports");
    return res.ports || [];
  } catch (err) {
    console.warn("[StenoEngine] Failed to list COM ports:", err);
    return [];
  }
}

function scheduleHardwareRetry(maxAttempts = MAX_HARDWARE_ATTEMPTS) {
  clearTimeout(retryTimer);
  if (engineMode !== "gemini_pr" || !wantHardware || !savedPort || hardwareAttempts >= maxAttempts) return;
  retryTimer = setTimeout(() => {
    ensureHardware(maxAttempts);
  }, HARDWARE_RETRY_DELAY);
}

async function saveInputMode(mode) {
  try {
    await saveZone("app.steno_input", { input_mode: mode });
  } catch (err) {
    console.warn("[StenoEngine] Could not save input mode:", err);
  }
}

async function saveHardwareSettings() {
  try {
    await saveZone("app.steno_input", { serial_port: savedPort, baud_rate: savedBaud });
  } catch (err) {
    console.warn("[StenoEngine] Could not save port settings:", err);
  }
}

export function getSavedHardware() {
  return { port: savedPort, baudrate: savedBaud };
}

export function rememberHardware(port, baudrate) {
  const nextPort = port ? String(port) : savedPort, nextBaud = Number(baudrate) || savedBaud || 9600;
  if (nextPort !== savedPort || nextBaud !== savedBaud) { hardwareEpoch++; hardwareJob = null; hardwareAttempts = 0; }
  savedPort = nextPort; savedBaud = nextBaud;
  saveHardwareSettings();
}

export function ensureHardware(maxAttempts = MAX_HARDWARE_ATTEMPTS) {
  if (engineMode !== "gemini_pr" || !wantHardware || !savedPort) return Promise.resolve(getHardwareStatus());
  if (hardwareJob) return hardwareJob;
  const epoch = hardwareEpoch;
  const current = () => epoch === hardwareEpoch && engineMode === "gemini_pr" && wantHardware;
  const job = (async () => {
    const status = await refreshHardwareStatus();
    if (!current()) return getHardwareStatus();
    if (status.connected && status.port === savedPort && Number(status.baudrate) === savedBaud) {
      hardwareAttempts = 0; link.open(); return status;
    }
    if (hardwareAttempts >= maxAttempts) return status;
    hardwareAttempts++;
    try {
      await connectHardwareMachine(savedPort, savedBaud, { epoch });
      return getHardwareStatus();
    } catch (err) {
      if (current()) {
        console.warn(`[StenoEngine] Gemini connect attempt ${hardwareAttempts}/${maxAttempts} failed:`, err);
        scheduleHardwareRetry(maxAttempts);
      }
      return getHardwareStatus();
    }
  })();
  const completion = job.finally(() => { if (hardwareJob === completion) hardwareJob = null; });
  hardwareJob = completion;
  return completion;
}

function hardwareRequest(url, options) {
  const job = hardwareChain.catch(() => {}).then(() => fetchJSON(url, options));
  hardwareChain = job;
  return job;
}
export async function connectHardwareMachine(port, baudrate = 9600, options = {}) {
  const epoch = options.epoch ?? ++hardwareEpoch;
  if (options.epoch == null) { hardwareJob = null; hardwareAttempts = 0; }
  wantHardware = true;
  try {
    const res = await hardwareRequest("/api/steno/hardware/connect", {
      method: "POST",
      body: JSON.stringify({ port, baudrate: Number(baudrate) || 9600 }),
    });
    if (epoch !== hardwareEpoch) return { ...res, ignored: true };
    hardwareStatusVersion++;
    savedPort = String(port || "");
    savedBaud = Number(baudrate) || 9600;
    wantHardware = true;
    hardwareAttempts = 0;
    clearTimeout(retryTimer);
    saveHardwareSettings();
    if (res.status) {
      hardwareStatus = { ...hardwareStatus, ...res.status };
      emitLinkStatus("gemini_pr");
    }
    link.open();
    return res;
  } catch (err) {
    console.error("[StenoEngine] Connect machine error:", err);
    throw err;
  }
}

export async function disconnectHardwareMachine() {
  const epoch = ++hardwareEpoch; hardwareJob = null;
  wantHardware = false;
  hardwareAttempts = 0;
  clearTimeout(retryTimer);
  try {
    const res = await hardwareRequest("/api/steno/hardware/disconnect", { method: "POST" });
    if (epoch !== hardwareEpoch) return { ...res, ignored: true };
    hardwareStatusVersion++;
    if (res.status) {
      hardwareStatus = { ...hardwareStatus, ...res.status };
      emitLinkStatus("gemini_pr");
    }
    return res;
  } catch (err) {
    console.error("[StenoEngine] Disconnect machine error:", err);
    throw err;
  }
}

export async function refreshHardwareStatus() {
  const epoch = hardwareEpoch, version = ++hardwareStatusVersion;
  try {
    const res = await fetchJSON("/api/steno/hardware/status");
    if (epoch !== hardwareEpoch || version !== hardwareStatusVersion) return getHardwareStatus();
    hardwareStatus = { ...hardwareStatus, ...res };
    emitLinkStatus("gemini_pr");
    return hardwareStatus;
  } catch (err) {
    return hardwareStatus;
  }
}

export function getHardwareStatus() {
  return { ...hardwareStatus };
}

export function getEngineMode() {
  return engineMode;
}

// Each input source: what picking it starts, and what leaving it stops. Leaving
// is safe to repeat; it frees a device or link for Plover or another app.
const SOURCES = {
  keyboard: { enter() {}, leave() {} },
  gemini_pr: {
    enter() {
      wantHardware = true;
      hardwareAttempts = 0;
      refreshHardwareStatus();
      ensureHardware(MAX_HARDWARE_ATTEMPTS);
    },
    leave() {
      const dropLink = wantHardware || hardwareStatus.connected;
      wantHardware = false;
      hardwareAttempts = 0;
      clearTimeout(retryTimer);
      if (dropLink) void disconnectHardwareMachine().catch(() => {});
    },
  },
  plover_hid: {
    enter() {
      if (wantPloverHid) void startPloverHid();
      else emitLinkStatus("plover_hid");
    },
    leave() {
      if (ploverHid) void stopPloverHid();
      wantPloverHid = true;
    },
  },
  plover_life: {
    enter() {
      if (wantPloverLife) void ploverLifeLink().start(ploverLifePort);
      else emitLinkStatus("plover_life");
    },
    // Dropping the link also ends any practice mute.
    leave() {
      if (ploverLife?.on) void ploverLife.stop();
      wantPloverLife = true;
    },
  },
  plover: {
    enter() {
      void setBackendPlugin(pluginOn);
      if (pluginOn) link.open();
    },
    leave() {
      forgetPloverStrokes();
      void setBackendPlugin(false);
    },
  },
};

export async function setEngineMode(mode, options = {}) {
  const target = ENGINE_MODES.includes(mode) ? mode : "plover";
  retireInput(); hardwareEpoch++; hardwareJob = null;
  engineMode = target;
  for (const [name, source] of Object.entries(SOURCES)) if (name !== target) source.leave();
  SOURCES[target].enter();
  if (options.persist) saveInputMode(engineMode);
  document.dispatchEvent(new CustomEvent("steno-engine-mode-changed", { detail: { mode: engineMode } }));
}

export async function restoreStenoInput() {
  try {
    const steno = await loadZone("app.steno_input");
    savedPort = steno.serial_port;
    savedBaud = steno.baud_rate;
    rememberedHid = steno.hid_devices;
    ploverLifePort = steno.plover_life_port;
    ploverHid?.setRemembered(rememberedHid);
    const baudSelect = document.getElementById("geminiBaudSelect");
    if (baudSelect) baudSelect.value = String(savedBaud);
    pluginOn = steno.plover_plugin;
    await setEngineMode(steno.input_mode);
  } catch (err) {
    console.warn("[StenoEngine] Could not restore input settings:", err);
  }
}

let profileEpoch = 0;

export async function setDictionaryProfile(profile, { persist = true } = {}) {
  retireInput();
  const loadEpoch = ++profileEpoch;
  dictionaryProfile = normalizeDictionaryProfile(profile);
  theory = profileTheory(dictionaryProfile);
  if (persist) {
    saveZone("app.steno_theory", { theory, dictionary: dictionaryProfile.endsWith("_modify") ? "modify" : "standard" }).catch((err) => {
      console.warn("[StenoEngine] Could not save theory:", err);
    });
  }
  resetStrokeBuffer();
  const loaded = await ensureStenoDict(dictionaryProfile);
  if (loadEpoch === profileEpoch) document.dispatchEvent(new CustomEvent("steno-theory-changed", { detail: { theory, profile: dictionaryProfile } }));
  return loaded;
}

export function getTheory() {
  return theory;
}

export function getDictionaryProfile() {
  return dictionaryProfile;
}

export function initStenoEngine() {
  return initialization ||= initializeStenoEngine();
}

async function initializeStenoEngine() {

  try {
    const saved = await loadZone("app.steno_theory");
    await setDictionaryProfile(saved.dictionary === "modify" ? `${saved.theory}_modify` : saved.theory, { persist: false });
  } catch (err) {
    console.warn("[StenoEngine] Could not restore theory:", err);
    await ensureStenoDict(dictionaryProfile);
  }
  link.open();
  await restoreStenoInput();
  await loadCustomLayout();
  // A layout edit retires held physical keys, while accepted canonical strokes
  // and pending formatter commands keep their translation history. The
  // Short/Long outline preference only orders hints, so changing it mid-word
  // must not drop the strokes already typed.
  const keyLayout = config => JSON.stringify({ ...config, outlinePreference: null });
  let layoutKey = keyLayout(getCustomLayoutConfig());
  document.addEventListener("custom-steno-layout-changed", () => {
    const next = keyLayout(getCustomLayoutConfig());
    if (next === layoutKey) return;
    layoutKey = next; retireInput();
  });
  document.addEventListener("book-practice-change", () => retireInput());
  document.addEventListener("book-input-policy-change", () => retireInput());
  document.addEventListener("settings-palette-open", () => retireInput());

  // Global polyphonic keyboard listeners
  window.addEventListener("keydown", handleKeyDown, { capture: true });
  window.addEventListener("keyup", handleKeyUp, { capture: true });

  // Blur resets held keys
  window.addEventListener("blur", retireInput);

  // Focus repairs a dead stream; it resets no source's countdown or attempt limit.
  window.addEventListener("focus", () => { if (link.dead) link.open(); });
}
