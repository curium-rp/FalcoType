// The Lapwing for Beginners book over the content area, opened from the
// sidebar's Lapwing tab. The book is its own page (/lapwing-book/, served by
// routers/lapwing_book.py) in a frame, so its look and scripts stay its own.
// aria-modal keeps the lesson's out-of-focus notice away while it is open.
// The book's own bar has the Close button; it and drill links come here as
// messages. curriculum.js opens a drill, and a "Back to …" bar on that lesson
// returns to the same place.
import { state } from "../core/state.js";
import { focusTypingInput } from "../core/overlays.js";
import { getZone, saveZone, registerCloseFlush } from "../core/settings-zones.js";
import { attachWakeLockWindow } from "../core/wakelock.js";
import { isSidebarDocked, isSidebarPinned, setSidebarDocked } from "./sidebar.js";
import { getStenoDictionarySnapshot, isDictReady, lookupOutline, lookupPhrase, strokeTape } from "../steno-app/steno-dict.js";
import { EnglishOutlines } from "../practice/english-steno.js";
import { initAudioContext, speechKey, synthesizeSample } from "../reader/tts.js";

// The page last read, how far in, and reader preferences live in the
// app.lapwing_book settings zone (SQLite). FRESH_OPEN_KEY is a same-session
// flag passed to the iframe on fresh opens.
const FRESH_OPEN_KEY = "lapwing-book-fresh-open";
const THEME_BG = Object.freeze({
  light: "hsl(0, 0%, 100%)",
  rust: "hsl(60, 9%, 87%)",
  coal: "hsl(200, 7%, 8%)",
  navy: "hsl(226, 23%, 11%)",
  ayu: "hsl(210, 25%, 8%)",
});
let view = null;
let drillHandler = null;
let restoreSidebarOnClose = false;
let frameFlush = null;
let frameRestore = null;

const bookSettings = () => getZone("app.lapwing_book");
const saveBookSettings = (patch) =>
  saveZone("app.lapwing_book", patch).catch((err) => console.warn("[LapwingBook] Settings not saved:", err));
const flushBookPlace = () => {
  if (!isLapwingBookOpen()) return Promise.resolve();
  try { return frameFlush?.() || Promise.resolve(); }
  catch { return Promise.resolve(); }
};
registerCloseFlush(flushBookPlace);

// The book's demo (<steno-demo> in js/lapwing-book/diagrams.js) writes its text
// with the app's loaded dictionary through English-on-Steno Practice's reverse
// lookup (HelperResolver), which also builds words from their parts; Practice's
// own phrase lookup stands in where it finds nothing. null while no dictionary
// is loaded.
let englishOutlines = null;
const AHEAD = 20, LOOKUP_WAIT_MS = 20000;

async function demoOutlines(words) {
  if (!isDictReady() || !getStenoDictionarySnapshot()) return null;
  englishOutlines ||= new EnglishOutlines({ getTheory: () => getStenoDictionarySnapshot()?.theory || "" });
  const source = englishOutlines, unique = [...new Set(words)], until = Date.now() + LOOKUP_WAIT_MS;
  // EnglishOutlines looks up a word and the ones after it, AHEAD at a time.
  for (let i = 0; i < unique.length; i += AHEAD) {
    source.want(unique, i);
    while (Date.now() < until && !source.unavailable && unique.slice(i, i + AHEAD).some(word => source.outlines(word) === null))
      await new Promise(resolve => setTimeout(resolve, 50));
  }
  return Object.fromEntries(unique.map(word => {
    const list = source.outlines(word)?.list || [];
    if (list.length) return [word, list];
    const found = lookupPhrase(word);
    return [word, [found.best, ...found.alts].filter(Boolean)];
  }));
}

// ---- The book's voice ----
// <book-voice> and <steno-words> (js/lapwing-book/) speak words with the app's
// voice, as the Voice test's Words sample does: one clip per word from
// /api/voice-test (outside Practice's prompt cache), at speed 1.0 unless a word
// asks for its own ({ text, speed }: Chapter 15 says a word quickly, then
// slowly) — never the speed set under Voice & Audio: the book's words are there
// to hear a sound, not to set a pace. Clips are kept per word and speed while
// the other voice settings stay the same.
// One speaker at a time: a new speak() or stopSpeaking() ends the last, whose
// promise then gives false.
// Smooth starts: speak() waits for every clip and for the audio to be running,
// then schedules the words a little ahead, each faded in and out. While a part
// of the book holds the voice (holdVoice … releaseVoice: a loop is on), a
// near-silent sound keeps the audio output awake, so no word's start is lost to
// the output waking up.
const BOOK_VOICE = Object.freeze({ speed: 1 });
const LEAD_S = 0.12, FADE_S = 0.006, STOP_FADE_S = 0.03;
const NOT_READY = "The voice isn't ready yet. Set one up under Voice & Audio in Settings.";
const voice = { run: 0, key: "", clips: new Map(), playing: [], timers: [], finish: null, awake: null, held: false, lost: null };

// A word: "cat" or { text: "cat", speed: 0.85 }.
const wordVoice = (word) => (typeof word === "string" ? { text: word, speed: BOOK_VOICE.speed } : { speed: BOOK_VOICE.speed, ...word });

function voiceClip(word) {
  const key = speechKey(BOOK_VOICE);
  if (key !== voice.key) {
    voice.key = key;
    voice.clips.clear();
  }
  const { text, speed } = wordVoice(word);
  const name = `${speed} ${text}`;
  let clip = voice.clips.get(name);
  if (!clip) {
    clip = synthesizeSample(text, { ...BOOK_VOICE, speed });
    voice.clips.set(name, clip);
    clip.catch(() => voice.clips.get(name) === clip && voice.clips.delete(name));
  }
  return clip;
}

function voiceClips(words) {
  if (!window.isEngineReady) throw new Error(NOT_READY);
  initAudioContext();
  return Promise.all(words.map(voiceClip));
}

async function runningContext() {
  initAudioContext();
  const context = state.audioContext;
  if (context.state !== "running") await context.resume();
  return context;
}

// About -100 dB of noise: nothing to hear, but not the digital silence some
// outputs go to sleep on.
function wakeOutput(context) {
  if (voice.awake || !voice.held) return;
  const buffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * 1e-5;
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.connect(context.destination);
  source.start();
  voice.awake = source;
}

function sleepOutput() {
  try { voice.awake?.stop(); voice.awake?.disconnect(); } catch { /* already stopped */ }
  voice.awake = null;
}

// onLost: called when the app takes the voice back (the book closes).
function holdVoice(onLost) {
  voice.held = true;
  voice.lost = onLost || null;
  runningContext().then(wakeOutput, () => {});
}

function releaseVoice() {
  voice.held = false;
  voice.lost = null;
  stopSpeaking();
  sleepOutput();
}

function stopSpeaking() {
  voice.run++;
  const context = state.audioContext;
  for (const { source, gain } of voice.playing) {
    try {
      // A quick fade rather than a cut.
      const now = context.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0, now + STOP_FADE_S);
      source.stop(now + STOP_FADE_S);
    } catch { /* already ended */ }
  }
  voice.playing = [];
  voice.timers.forEach(clearTimeout);
  voice.timers = [];
  const finish = voice.finish;
  voice.finish = null;
  finish?.(false);
}

// Makes the clips ahead of time, so each word sounds the moment it is shown.
// Throws when the voice can't speak.
async function prepareSpeech(words) {
  await voiceClips(words);
  await runningContext();
}

// The words back to back. onWord(index, seconds) as each word starts, with how
// long it lasts. Resolves true once all were spoken, false when stopped; throws
// when the voice can't speak.
async function speak(words, onWord) {
  stopSpeaking();
  const run = voice.run;
  const buffers = await voiceClips(words);
  const context = await runningContext();
  if (run !== voice.run) return false;
  wakeOutput(context);
  const later = (at) => Math.max(0, (at - context.currentTime) * 1000);
  return new Promise((resolve) => {
    voice.finish = resolve;
    let at = context.currentTime + LEAD_S;
    buffers.forEach((buffer, index) => {
      const source = context.createBufferSource();
      const gain = context.createGain();
      const end = at + buffer.duration, fade = Math.min(FADE_S, buffer.duration / 4);
      source.buffer = buffer;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(1, at + fade);
      gain.gain.setValueAtTime(1, end - fade);
      gain.gain.linearRampToValueAtTime(0, end);
      source.connect(gain).connect(context.destination);
      source.onended = () => gain.disconnect();
      source.start(at);
      voice.playing.push({ source, gain });
      voice.timers.push(setTimeout(() => run === voice.run && onWord?.(index, buffer.duration), later(at)));
      at = end;
    });
    voice.timers.push(setTimeout(() => {
      if (run !== voice.run) return;
      voice.playing = [];
      voice.timers = [];
      voice.finish = null;
      resolve(true);
    }, later(at) + 50));
  });
}

// strokeText: a stroke's own dictionary text, which the demo's caret maps read.
// strokeTape: what the live paper tape shows for that stroke.
window.lapwingBookHost = Object.freeze({
  outlines: demoOutlines,
  strokeText: (stroke) => lookupOutline(stroke),
  strokeTape,
  speak,
  prepareSpeech,
  stopSpeaking,
  holdVoice,
  releaseVoice,
  settings: bookSettings,
  saveSettings: saveBookSettings,
  registerFlush: (fn) => { frameFlush = typeof fn === "function" ? fn : null; },
  registerRestore: (fn) => { frameRestore = typeof fn === "function" ? fn : null; },
  isOpen: () => isLapwingBookOpen(),
  close: () => closeLapwingBook(),
});

// curriculum.js: handler({ file, page, section, label }) opens the drill.
export function setLapwingDrillHandler(handler) {
  drillHandler = handler;
}

window.addEventListener("message", (event) => {
  if (event.origin !== location.origin || !view || event.source !== view.frame.contentWindow) return;
  const data = event.data;
  if (data?.type === "lapwing-book-close") {
    closeLapwingBook();
    return;
  }
  if (data?.type !== "lapwing-book-drill" || typeof data.file !== "string") return;
  drillHandler?.({
    file: data.file,
    page: String(data.page || ""),
    section: String(data.section || ""),
    label: String(data.label || "Lapwing for Beginners"),
  });
});

function build() {
  const area = document.querySelector(".content-area");
  if (!area) return null;
  const root = document.createElement("section");
  root.id = "lapwingBookView";
  root.className = "lapwing-book-view";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Lapwing for Beginners");
  root.hidden = true;
  root.innerHTML = `<iframe class="lapwing-book-frame" title="Lapwing for Beginners"></iframe>`;
  const frame = root.querySelector("iframe");
  frame.addEventListener("load", () => {
    try { attachWakeLockWindow(frame.contentWindow); } catch { /* cross-origin or detached */ }
  });
  area.appendChild(root);
  return { root, frame, area };
}

// The book's theme background (app.lapwing_book.theme) shows behind the frame
// while a page loads, so changing pages never flashes another colour.
function paintBackground() {
  if (!view) return;
  const theme = bookSettings().theme;
  const resolved = !theme || theme === "auto"
    ? (matchMedia("(prefers-color-scheme: dark)").matches ? "navy" : "light")
    : theme;
  view.root.style.background = THEME_BG[resolved] || THEME_BG.light;
}

// { page, label } of the place, or null before the book is first read.
export function lapwingBookPlace() {
  const { page, label } = bookSettings();
  return page ? { page, label: String(label || "") } : null;
}

export function isLapwingBookPinned() {
  return !!bookSettings().pinned;
}

export function setLapwingBookPinned(on) {
  saveBookSettings({ pinned: !!on });
}

const placeSig = () => {
  const { pinned, page, label } = bookSettings();
  return `${pinned ? 1 : 0}|${page || ""}|${label || ""}`;
};
let lastPlaceSig = placeSig();
document.addEventListener("settings-change", (event) => {
  if (event.detail?.zone !== "app.lapwing_book") return;
  paintBackground();
  const sig = placeSig();
  if (sig === lastPlaceSig) return;
  lastPlaceSig = sig;
  document.dispatchEvent(new CustomEvent("lapwing-book-place-change"));
});

// The book's page for a chapter of the curriculum: 7 is Chapter-07.html.
export function openLapwingChapter(chapterNum) {
  const num = Number(chapterNum);
  if (Number.isFinite(num)) openLapwingBook(`Chapter-${String(num).padStart(2, "0")}.html`);
}

// page: a book page name ("Chapter-09.html" or "Chapter-09.html#section");
// none reopens the place (the book's first page before any reading).
// An open frame stays where it is.
export function openLapwingBook(page) {
  view = view || build();
  if (!view) return;
  const wasOpen = !view.root.hidden;
  if (!wasOpen) restoreSidebarOnClose = isSidebarDocked();
  setSidebarDocked(false);
  let targetUrl = "";
  let samePageHash = "";
  if (page !== undefined && page !== null) {
    const [rawPath, ...hashParts] = String(page).split("#");
    const hash = hashParts.length ? `#${hashParts.join("#")}` : "";
    const pathUrl = `/lapwing-book/${rawPath}`;
    let shownPath = "";
    try { shownPath = view.frame.contentWindow?.location.pathname || ""; } catch { shownPath = ""; }
    if (!view.frame.getAttribute("src") || shownPath !== pathUrl) {
      targetUrl = `${pathUrl}${hash}`;
    } else if (hash) {
      samePageHash = hash;
    }
  } else {
    const savedPage = lapwingBookPlace()?.page || "";
    const expectedPath = `/lapwing-book/${savedPage}`;
    let shownPath = "";
    try { shownPath = view.frame.contentWindow?.location.pathname || ""; } catch { shownPath = ""; }
    if (!view.frame.getAttribute("src") || (savedPage && shownPath !== expectedPath)) {
      targetUrl = expectedPath;
    }
  }
  const navigated = !!targetUrl;
  if (!wasOpen && navigated) {
    try { sessionStorage.setItem(FRESH_OPEN_KEY, "1"); } catch { /* private mode */ }
  }
  if (targetUrl) view.frame.src = targetUrl;
  paintBackground();
  // Pinned over the visible part of the scrolling content area.
  view.root.style.top = `${view.area.scrollTop}px`;
  document.body.classList.add("lapwing-book-open");
  view.root.hidden = false;
  void view.root.offsetHeight;
  if (samePageHash) {
    try { view.frame.contentWindow?.postMessage({ type: "lapwing-book-jump", hash: samePageHash }, location.origin); } catch { /* cross-origin or not ready */ }
  } else if (!wasOpen && !navigated) {
    try { frameRestore?.(); } catch { /* ignore */ }
  }
  if (!wasOpen && !navigated) {
    try { view.frame.contentWindow?.postMessage({ type: "lapwing-book-shown" }, location.origin); } catch { /* cross-origin or not ready */ }
  }
  view.frame.focus({ preventScroll: true });
}

export function closeLapwingBook() {
  if (!view || view.root.hidden) return;
  // Flush any debounced scroll save before hiding the frame.
  flushBookPlace();
  // Pause animated diagrams inside the iframe before hiding it.
  try { view.frame.contentWindow?.postMessage({ type: "lapwing-book-hidden" }, location.origin); } catch { /* cross-origin or detached */ }
  // Any loop speaking turns off rather than waiting to start again on return.
  const lost = voice.lost;
  releaseVoice();
  lost?.();
  view.root.hidden = true;
  document.body.classList.remove("lapwing-book-open");
  const shouldRestore = restoreSidebarOnClose;
  restoreSidebarOnClose = false;
  if (shouldRestore && isSidebarPinned()) setSidebarDocked(true);
  try { window.focus(); } catch { /* ignore */ }
  focusTypingInput();
}

export function isLapwingBookOpen() {
  return !!view && !view.root.hidden;
}

// ---- Back to the book from a drill it opened ----

const EMPTY_RETURN = Object.freeze({
  return_group: "",
  return_lesson: "",
  return_page: "",
  return_section: "",
  return_label: "",
});

function savedBookReturn() {
  const saved = bookSettings();
  if (!saved.return_group || !saved.return_lesson || !saved.return_page) return null;
  return {
    group: String(saved.return_group),
    lesson: String(saved.return_lesson),
    page: String(saved.return_page),
    section: String(saved.return_section || ""),
    label: String(saved.return_label || "Lapwing for Beginners"),
  };
}

export function clearLapwingBookReturn() {
  if (!savedBookReturn()) return;
  saveBookSettings(EMPTY_RETURN);
  returnBar()?.classList.add("hidden");
}

function returnBar() {
  let bar = document.getElementById("practiceBookReturn");
  if (bar) return bar;
  const scores = document.getElementById("practiceScores");
  if (!scores) return null;
  bar = document.createElement("div");
  bar.id = "practiceBookReturn";
  bar.className = "practice-mistake-drill-bar practice-book-return hidden";
  bar.innerHTML = `<button type="button" class="practice-bar-btn" data-book-return>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z"/></svg>
      <span class="practice-book-return-label"></span>
    </button>`;
  bar.querySelector("[data-book-return]").addEventListener("click", () => {
    const ret = savedBookReturn();
    if (!ret) return;
    const { page, section } = ret;
    openLapwingBook(section ? `${page}#${section}` : page);
  });
  scores.after(bar);
  return bar;
}

function paintReturn() {
  const bar = returnBar();
  if (!bar) return;
  const ret = savedBookReturn();
  const on = !!ret && state.practiceGroup === ret.group && state.practiceLesson === ret.lesson;
  if (!on && ret && (state.practiceGroup || state.practiceLesson)) {
    saveBookSettings(EMPTY_RETURN);
  }
  bar.classList.toggle("hidden", !on);
  bar.classList.toggle("is-typing", !!document.getElementById("practiceBars")?.classList.contains("is-typing"));
  const btn = bar.querySelector("[data-book-return]");
  if (btn) btn.title = on ? `Back to ${ret.label}` : "";
  bar.querySelector(".practice-book-return-label").textContent = on ? ret.label : "";
}

// Call just before opening the drill: the bar shows once that lesson loads
// and stays while it is open (and across restarts); another lesson or a
// sidebar pick clears it.
export function showLapwingBookReturn(target) {
  saveBookSettings({
    return_group: String(target.group || ""),
    return_lesson: String(target.lesson || ""),
    return_page: String(target.page || ""),
    return_section: String(target.section || ""),
    return_label: String(target.label || "Lapwing for Beginners"),
  });
  returnBar()?.classList.add("hidden");
}

document.addEventListener("practice-lesson-change", paintReturn);
