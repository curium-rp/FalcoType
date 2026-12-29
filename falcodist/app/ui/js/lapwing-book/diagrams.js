// The book's pictures, drawn by the app's own renderers instead of the book's
// images and steno-viz.js:
// - <steno-outline stroke="KOPL/PHREU/KAEUT" text="com/pli/cate">: the reader's
//   Lapwing board (app.keys_lapwing), one stroke after another. With text, the
//   word is written above it as each stroke lands; output="pie/python/pie/"
//   gives the whole text after each stroke instead (the asterisk taking back).
// - <qwerty-typing text="complicate" wpm="20">: a normal keyboard typing the
//   word one key at a time, at that speed.
// - <steno-fingers>: the board with each finger's zone and resting place.
// - <steno-qwerty>: the steno keys on a normal keyboard.
// - <steno-groups>: the board's initial consonants, vowels and ending
//   consonants, each boxed and named.
// - <steno-order>: an arrow from each key to the next in steno order.
// - <steno-terms>: chord, stroke separator, stroke and outline on one outline.
// - <steno-demo wpm="224">text</steno-demo>: the text written stroke by stroke
//   on the board and paper tape, strokes from the app's dictionary.
// - <steno-words words="day TKAEU, lay HRAEU">: the first word over the board
//   with its outline lit; its play button says each word in turn, the board
//   following. split: each word quickly, then slowly stroke by stroke.
// - <steno-priority chord="AEU" conflict="AE" ...>: which word of a conflict
//   takes the AE chord, as the book's flowchart.
// - <steno-sheet columns="5">a A*\nb PW*</steno-sheet>: a cheat sheet, a grid
//   of small boards each with its character (Chapters 18 and 20).
// - <steno-emily system="symbols">: Emily's symbols or modifiers (Chapter 25):
//   the board with each part of the stroke colored and named, then every
//   symbol group with what each variant writes, from the app's dictionaries.
// - <book-voice words="cat, hat">: the words spoken in the app's voice (voice.js).
// Loops run only while they are on screen.
import { KEY_LAYOUT, renderStrokeDiagrams, strokeParts } from "../steno/diagram.js";
import { generateQwertyKeyboardSvg, qwertyKeyCode } from "../steno/qwerty.js";
import { createTapeRow } from "../steno/tape.js";
import { SETTINGS } from "../core/settings-schema.js";
import { CaretMaps, wordCaret } from "../caret/caret-position.js";
import { TextCursor, textCursorCss } from "../core/text-cursor.js";
import { BookVoice, NO_HOST, VOICE_ICONS, VOICE_ROUNDS, bookHost, dropVoice, takeVoice } from "./voice.js";

const escape = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---- The reader's Lapwing board ----

const zoneValues = (all, name) => ({ ...SETTINGS[name].defaults, ...(all?.[name] || {}) });
let zones = { keys: zoneValues(null, "app.keys_lapwing"), layout: zoneValues(null, "app.steno_layout") };
let board = boardFrom(zones);
const boards = new Set();

// The same profile settings/customize.js gives the app's boards, except that
// the book always hides an idle key's label: a lit key reads at a glance.
function boardFrom({ keys, layout }) {
  const keyMap = { ...(keys.keymap || {}) };
  return {
    hasNumberBar: !!keys.number_bar, hideLeftStar: !!keys.hide_left_star, hideRightStar: !!keys.hide_right_star,
    idleLabels: "hide", keyMap, viewMode: layout.view_mode === "both" ? "both" : "steno",
    numberKeyAlt: keyMap.leftSUpper === "#" ? "s1" : "none",
  };
}

function applyBoard() {
  board = boardFrom(zones);
  document.documentElement.dataset.stenoIdleLabels = board.idleLabels;
  boards.forEach((element) => element.paint());
}

async function loadBoard() {
  try {
    const response = await fetch("/api/settings");
    if (response.ok) {
      const all = await response.json();
      zones = { keys: zoneValues(all, "app.keys_lapwing"), layout: zoneValues(all, "app.steno_layout") };
    }
  } catch { /* the defaults stand */ }
  applyBoard();
}

// Board changes made in the app while the book is open show at once.
function followApp() {
  let doc = null;
  try { doc = window.parent !== window ? window.parent.document : null; } catch { doc = null; }
  if (!doc) return;
  const onChange = (event) => {
    const { zone, values } = event.detail || {};
    if (zone === "app.keys_lapwing") zones = { ...zones, keys: { ...zones.keys, ...values } };
    else if (zone === "app.steno_layout") zones = { ...zones, layout: { ...zones.layout, ...values } };
    else return;
    applyBoard();
  };
  doc.addEventListener("settings-change", onChange);
  window.addEventListener("pagehide", () => doc.removeEventListener("settings-change", onChange), { once: true });
}

// ---- Shared parts: the word being written, the picture, the presses ----

const visibilityListeners = new Set();
let bookOpen = true;
let visibilityWired = false;

function isBookActive() {
  if (!bookOpen || document.hidden) return false;
  const host = bookHost();
  if (host?.isOpen && !host.isOpen()) return false;
  return true;
}

function wireBookVisibility() {
  if (visibilityWired) return;
  visibilityWired = true;
  const notify = () => visibilityListeners.forEach((fn) => fn());
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin) return;
    if (event.data?.type === "lapwing-book-hidden") {
      bookOpen = false;
      notify();
    } else if (event.data?.type === "lapwing-book-shown") {
      bookOpen = true;
      notify();
    }
  });
  document.addEventListener("visibilitychange", notify);
}

function onBookVisibility(fn) {
  wireBookVisibility();
  visibilityListeners.add(fn);
  return () => visibilityListeners.delete(fn);
}

// frames: [{ ms, ... }]; show(frame) paints one. Paused while off screen or hidden.
function play(host, frames, show) {
  let index = 0, timer = 0, intersecting = false, running = false;
  show(frames[0]);
  if (frames.length < 2) return () => {};
  const next = () => {
    if (!running || !isBookActive()) {
      running = false;
      return;
    }
    show(frames[index]);
    timer = setTimeout(() => { index = (index + 1) % frames.length; next(); }, frames[index].ms);
  };
  const sync = () => {
    const shouldRun = intersecting && isBookActive();
    if (shouldRun === running) return;
    running = shouldRun;
    clearTimeout(timer);
    timer = 0;
    if (running) next();
  };
  const observer = new IntersectionObserver(([entry]) => {
    intersecting = entry.isIntersecting;
    sync();
  });
  observer.observe(host);
  const stopVis = onBookVisibility(sync);
  return () => { observer.disconnect(); stopVis(); clearTimeout(timer); running = false; };
}

// The book's carets are the app's text cursor (core/text-cursor.js): the demo's
// is the default bar, a typed line's an underline under the next letter.
const DEMO_CURSOR = Object.freeze({ cursor_style: "default", cursor_smooth: "medium", cursor_blink: "smooth" });
const TYPED_CURSOR = Object.freeze({ cursor_style: "underline", cursor_smooth: "medium", cursor_blink: "smooth" });
let cursorStyled = false;

function bookCursor(element) {
  if (!cursorStyled) {
    const style = document.createElement("style");
    style.textContent = textCursorCss("lwb-text-cursor");
    document.head.append(style);
    cursorStyled = true;
  }
  return new TextCursor(element);
}

// A screen box in the container's own pixels: screen boxes carry the reader's
// zoom (book.js), the cursor sits in the container unzoomed.
function localBox(box, container) {
  const outer = container.getBoundingClientRect();
  const zoom = (container.offsetWidth && outer.width / container.offsetWidth) || 1;
  return { left: (box.left - outer.left) / zoom, top: (box.top - outer.top) / zoom, width: box.width / zoom, height: box.height / zoom };
}

// The typed line above a board, its caret an underline on the next letter (past
// the end, where the next one would go), gliding forward and snapping back when
// the loop restarts or the text changes.
function build(host, { label, typed, steps }) {
  host.setAttribute("role", "img");
  host.setAttribute("aria-label", label || "");
  host.innerHTML = (typed ? `<div class="lwb-typed" aria-hidden="true"><span class="lwb-typed-text"><span class="lwb-typed-done"></span><span class="lwb-typed-rest"></span></span><span class="lwb-text-cursor"></span></div>` : "")
    + `<div class="lwb-board"></div>`
    + (steps ? `<div class="lwb-steps" aria-hidden="true">${steps.map((step, i) => `${i ? `<span class="lwb-step-sep">/</span>` : ""}<span class="lwb-step">${escape(step)}</span>`).join("")}</div>` : "");
  const line = host.querySelector(".lwb-typed");
  const cursor = line && bookCursor(line.querySelector(".lwb-text-cursor"));
  let shownText = null, shownCount = 0;
  const placeCursor = (animate) => {
    if (!line || shownText === null) return;
    const text = line.querySelector(".lwb-typed-text"), done = line.querySelector(".lwb-typed-done");
    const chars = Array.from(shownText);
    const fontSize = parseFloat(getComputedStyle(line).fontSize) || 16;
    const span = localBox(text.getBoundingClientRect(), line), end = localBox(done.getBoundingClientRect(), line);
    // A monospaced line: every letter is as wide as the line over its length.
    const letter = chars.length ? span.width / chars.length : fontSize * 0.6;
    cursor.move({ left: end.left + end.width, top: span.top, width: letter, height: span.height, fontSize }, TYPED_CURSOR, { animate, snap: !animate });
  };
  const resize = line && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => placeCursor(false)) : null;
  resize?.observe(line);
  return {
    board: host.querySelector(".lwb-board"),
    typed(full, count) {
      if (!line) return;
      const done = line.querySelector(".lwb-typed-done");
      const chars = Array.from(full);
      done.textContent = chars.slice(0, count).join("");
      line.querySelector(".lwb-typed-rest").textContent = chars.slice(count).join("");
      const animate = full === shownText && count > shownCount;
      shownText = full; shownCount = count;
      placeCursor(animate);
    },
    steps(current, done) {
      host.querySelectorAll(".lwb-step").forEach((span, i) => {
        span.classList.toggle("is-done", i < done);
        span.classList.toggle("is-current", i === current);
      });
    },
    dispose() { resize?.disconnect(); cursor?.dispose(); },
  };
}

// ---- <steno-outline> ----

class StenoOutline extends HTMLElement {
  connectedCallback() {
    this.stop?.();
    boards.add(this);
    this.strokes = strokeParts(this.getAttribute("stroke"));
    const listed = (name) => {
      const value = this.getAttribute(name);
      const list = value === null ? [] : value.split("/");
      return list.length === this.strokes.length ? list : null;
    };
    // text: each stroke's part of one word. output: the whole text after each
    // stroke, for strokes that take text back (the asterisk).
    const words = listed("text")?.some(Boolean) ? listed("text") : null;
    const outputs = words ? null : listed("output");
    this.parts = build(this, {
      label: this.getAttribute("alt") || `steno stroke ${this.strokes.join("/")}`,
      typed: !!(words || outputs),
      steps: this.strokes.length > 1 ? this.strokes : null,
    });
    const delay = Number(this.getAttribute("delay")) || 1000;
    const frames = [];
    if (words || outputs) {
      // An empty board, each stroke writing, then the result held.
      const full = words ? words.join("") : "";
      let count = 0;
      const shown = (i) => (words ? { text: full, typed: (count += words[i].length) } : { text: outputs[i], typed: outputs[i].length });
      frames.push({ ms: delay, stroke: -1, text: full, typed: 0, current: -1, done: 0 });
      this.strokes.forEach((_, i) => frames.push({ ms: delay, stroke: i, ...shown(i), current: i, done: i }));
      const last = frames[frames.length - 1];
      frames.push({ ms: delay * 1.5, stroke: -1, text: last.text, typed: last.typed, current: -1, done: this.strokes.length });
    } else {
      this.strokes.forEach((_, i) => frames.push({ ms: delay, stroke: i, text: "", typed: 0, current: i, done: 0 }));
    }
    if (!frames.length) frames.push({ ms: delay, stroke: -1, text: "", typed: 0, current: -1, done: 0 });
    const stopPlay = play(this, frames, (frame) => { this.frame = frame; this.paint(); });
    const parts = this.parts;
    this.stop = () => { stopPlay(); parts.dispose(); };
  }

  disconnectedCallback() {
    boards.delete(this);
    this.stop?.();
    this.stop = null;
  }

  paint() {
    const frame = this.frame;
    if (!frame || !this.parts) return;
    // "-" lights no key: the board at rest.
    const stroke = frame.stroke >= 0 ? this.strokes[frame.stroke] : "-";
    this.parts.board.innerHTML = renderStrokeDiagrams(stroke, 1, { customLayout: board });
    this.parts.typed(frame.text, frame.typed);
    this.parts.steps(frame.current, frame.done);
  }
}

// ---- <qwerty-typing> ----

class QwertyTyping extends HTMLElement {
  connectedCallback() {
    this.stop?.();
    const text = this.getAttribute("text") || "";
    const chars = Array.from(text);
    const parts = build(this, {
      label: this.getAttribute("alt") || `typing "${text}" on a keyboard`,
      typed: true,
      steps: chars,
    });
    parts.board.innerHTML = generateQwertyKeyboardSvg(undefined, { plain: true });
    const keyOf = (code) => parts.board.querySelector(`[data-code="${code}"]`);
    // WPM counts five characters a word; a key is down for half its time.
    const perKey = 60000 / ((Number(this.getAttribute("wpm")) || 20) * 5);
    const frames = [{ ms: perKey * 1.5, keys: [], typed: 0, current: -1, done: 0 }];
    chars.forEach((char, i) => {
      const keys = [qwertyKeyCode(char)];
      if (/\p{Lu}/u.test(char)) keys.push("ShiftLeft");
      frames.push({ ms: perKey / 2, keys, typed: i + 1, current: i, done: i });
      frames.push({ ms: perKey / 2, keys: [], typed: i + 1, current: i, done: i });
    });
    frames.push({ ms: perKey * 2.5, keys: [], typed: chars.length, current: -1, done: chars.length });
    let down = [];
    const stopPlay = play(this, frames, (frame) => {
      down.forEach((key) => key?.classList.remove("is-pressed"));
      down = frame.keys.map(keyOf);
      down.forEach((key) => key?.classList.add("is-pressed"));
      parts.typed(text, frame.typed);
      parts.steps(frame.current, frame.done);
    });
    this.stop = () => { stopPlay(); parts.dispose(); };
  }

  disconnectedCallback() {
    this.stop?.();
    this.stop = null;
  }
}

// ---- <steno-fingers> ----

// The book's finger diagram, drawn around the reader's own board: each finger's
// keys sit in a named zone with a dot where the fingertip rests, on the edge
// between the two rows. Pointing at a zone or a key lights that finger's keys.
const FINGERS = [
  { name: ["left", "little", "finger"], keys: ["leftSUpper", "leftSLower"], rest: "leftSUpper" },
  { name: ["left", "third", "finger"], keys: ["leftT", "leftK"], rest: "leftT" },
  { name: ["left", "middle", "finger"], keys: ["leftP", "leftW"], rest: "leftP" },
  { name: ["left", "fore-", "finger"], keys: ["leftH", "leftR", "leftStar"], rest: "leftH" },
  { name: ["right", "fore-", "finger"], keys: ["rightStar", "rightF", "rightR"], rest: "rightF" },
  { name: ["right", "middle", "finger"], keys: ["rightP", "rightB"], rest: "rightP" },
  { name: ["right", "third", "finger"], keys: ["rightL", "rightG"], rest: "rightL" },
  { name: ["right", "little", "finger"], keys: ["rightT", "rightS", "rightD", "rightZ"], rest: "rightT" },
  { name: ["left", "thumb"], keys: ["leftA", "leftO"], thumb: true },
  { name: ["right", "thumb"], keys: ["rightE", "rightU"], thumb: true },
];
const KEY_BOX = new Map(KEY_LAYOUT.map((key) => [key.id, key]));
const keyShown = (id) => !(id === "leftStar" && board.hideLeftStar) && !(id === "rightStar" && board.hideRightStar);
const FINGER_OF = new Map(FINGERS.flatMap((finger, i) => finger.keys.map((id) => [id, i])));
const ZONE_PAD = 2, LINE = 6;

// The zones, labels and dots, in the board's own coordinates.
function fingerParts(svg) {
  const shown = keyShown;
  const labelOf = (id) => svg.querySelector(`[data-key-id="${id}"] .steno-key-label`)?.textContent || "";
  // The labels sit above the keys, and above the number bar when it shows.
  const top = (board.hasNumberBar ? 0 : 20) - 3 * LINE - 2;
  const zones = [], marks = [];
  let bottom = 0;
  FINGERS.forEach((finger, i) => {
    const boxes = finger.keys.filter(shown).map((id) => KEY_BOX.get(id));
    const left = Math.min(...boxes.map((key) => key.x)) - ZONE_PAD;
    const right = Math.max(...boxes.map((key) => key.x + key.w)) + ZONE_PAD;
    const middle = (left + right) / 2;
    const keysTop = Math.min(...boxes.map((key) => key.y)), keysBottom = Math.max(...boxes.map((key) => key.y + key.h));
    const y = finger.thumb ? keysTop - ZONE_PAD : top - 1;
    const height = finger.thumb ? keysBottom - keysTop + ZONE_PAD + finger.name.length * LINE + 2 : keysBottom + ZONE_PAD - y;
    const firstLine = finger.thumb ? keysBottom + LINE : top + LINE - 1.5;
    bottom = Math.max(bottom, y + height);
    const keys = [...new Set(finger.keys.filter(shown).map(labelOf).filter(Boolean))].join(", ");
    zones.push(`<g class="lwb-finger" data-finger="${i}"><title>${escape(`${finger.name.join(" ").replace("- ", "")}: ${keys}`)}</title>`
      + `<rect class="lwb-finger-zone" x="${left}" y="${y}" width="${right - left}" height="${height}" rx="3"/>`
      + finger.name.map((line, n) => `<text class="lwb-finger-name" x="${middle}" y="${firstLine + n * LINE}" text-anchor="middle">${escape(line)}</text>`).join("")
      + `</g>`);
    // The fingertip: on the edge between the rows, or between the two vowels.
    const [a, b] = finger.thumb ? boxes : [KEY_BOX.get(finger.rest)];
    const dot = finger.thumb ? { x: (a.x + a.w + b.x) / 2, y: a.y + 6 } : { x: a.x + a.w / 2, y: a.y + a.h + 1 };
    marks.push(`<circle class="lwb-finger-dot" data-finger="${i}" cx="${dot.x}" cy="${dot.y}" r="4.5"/>`);
  });
  return { zones: zones.join(""), marks: marks.join(""), top: top - 3, bottom: bottom + 2 };
}

class StenoFingers extends HTMLElement {
  connectedCallback() {
    boards.add(this);
    this.setAttribute("role", "img");
    this.setAttribute("aria-label", this.getAttribute("alt") || "which finger presses which steno keys");
    this.innerHTML = `<div class="lwb-finger-board"></div>`;
    this.host = this.firstElementChild;
    this.host.onpointerover = (event) => {
      const target = event.target.closest("[data-finger], [data-key-id]");
      const index = target?.dataset.finger ?? FINGER_OF.get(target?.dataset.keyId);
      this.light(index === undefined ? null : Number(index));
    };
    this.host.onpointerleave = () => this.light(null);
    this.paint();
  }

  disconnectedCallback() {
    boards.delete(this);
  }

  paint() {
    if (!this.host) return;
    this.host.innerHTML = renderStrokeDiagrams("-", 1, { customLayout: { ...board, viewMode: "steno" } });
    const svg = this.host.querySelector("svg");
    const layer = svg?.querySelector("g");
    if (!layer) return;
    const parts = fingerParts(svg);
    layer.insertAdjacentHTML("afterbegin", parts.zones);
    layer.insertAdjacentHTML("beforeend", parts.marks);
    svg.setAttribute("viewBox", `-3 ${parts.top} 221 ${parts.bottom - parts.top}`);
  }

  light(index) {
    const keys = index === null ? [] : FINGERS[index].keys;
    this.host.querySelectorAll(".lwb-finger").forEach((zone) => zone.classList.toggle("is-active", Number(zone.dataset.finger) === index));
    this.host.querySelectorAll(".steno-key-group").forEach((group) => {
      const on = keys.includes(group.dataset.keyId);
      group.querySelectorAll(".steno-key, .steno-key-label").forEach((part) => part.classList.toggle("is-on", on));
    });
  }
}

// ---- <steno-qwerty> ----

// The steno keys on a normal keyboard, from the reader's board; the keys steno
// doesn't use stay as faint landmarks.
class StenoQwerty extends HTMLElement {
  connectedCallback() {
    boards.add(this);
    this.setAttribute("role", "img");
    this.setAttribute("aria-label", this.getAttribute("alt") || "steno keys on a QWERTY keyboard");
    this.paint();
  }

  disconnectedCallback() {
    boards.delete(this);
  }

  paint() {
    this.innerHTML = generateQwertyKeyboardSvg(board);
    this.querySelector("svg")?.setAttribute("aria-hidden", "true");
  }
}

// ---- <steno-groups> and <steno-order> ----

// Pictures drawn over the reader's board with every key lit and labelled.
const ALL_KEYS = "#STKPWHRAO*EUFRPBLGTSDZ";

class LitBoard extends HTMLElement {
  connectedCallback() {
    boards.add(this);
    this.setAttribute("role", "img");
    this.setAttribute("aria-label", this.getAttribute("alt") || this.constructor.label);
    this.paint();
  }

  disconnectedCallback() {
    boards.delete(this);
  }

  paint() {
    this.innerHTML = renderStrokeDiagrams(ALL_KEYS, 1, { customLayout: { ...board, viewMode: "steno" } });
    const svg = this.querySelector("svg");
    const layer = svg?.querySelector("g");
    if (!layer) return;
    const { over, top, bottom } = this.draw();
    layer.insertAdjacentHTML("beforeend", over);
    svg.setAttribute("viewBox", `-4 ${top} 223 ${bottom - top}`);
  }
}

// The box around some keys, in the board's coordinates.
function keysBox(ids, pad) {
  const boxes = ids.filter(keyShown).map((id) => KEY_BOX.get(id));
  const left = Math.min(...boxes.map((key) => key.x)) - pad, top = Math.min(...boxes.map((key) => key.y)) - pad;
  return { left, top, right: Math.max(...boxes.map((key) => key.x + key.w)) + pad, bottom: Math.max(...boxes.map((key) => key.y + key.h)) + pad };
}

// The three parts of a stroke, each keys' group boxed and named.
const GROUPS = [
  { name: "Initial consonants", keys: ["leftSUpper", "leftSLower", "leftT", "leftK", "leftP", "leftW", "leftH", "leftR"] },
  { name: "Ending consonants", keys: ["rightF", "rightR", "rightP", "rightB", "rightL", "rightG", "rightT", "rightS", "rightD", "rightZ"] },
  { name: "Vowels", keys: ["leftA", "leftO", "rightE", "rightU"], below: true },
];
const GROUP_PAD = 1.5, GROUP_TEXT = 7;

class StenoGroups extends LitBoard {
  static label = "the steno layout in three groups: initial consonants, vowels and ending consonants";

  draw() {
    let top = Infinity, bottom = 0;
    const over = GROUPS.map((group) => {
      const box = keysBox(group.keys, GROUP_PAD);
      const y = group.below ? box.bottom + GROUP_TEXT : box.top - 2;
      top = Math.min(top, group.below ? box.top : y - GROUP_TEXT);
      bottom = Math.max(bottom, group.below ? y + 2 : box.bottom);
      return `<rect class="lwb-group-box" x="${box.left}" y="${box.top}" width="${box.right - box.left}" height="${box.bottom - box.top}" rx="2"/>`
        + `<text class="lwb-group-name" x="${(box.left + box.right) / 2}" y="${y}" text-anchor="middle">${escape(group.name)}</text>`;
    }).join("");
    // The number bar, when it shows, sits above the boxes.
    if (board.hasNumberBar) top = Math.min(top - GROUP_TEXT, -2);
    return { over, top: top - 1, bottom: bottom + 2 };
  }
}

// Steno order: an arrow from each key to the next, # first and Z last.
const ARROW_GAP = 5.5, HEAD = 3;
const centre = (id) => {
  const key = KEY_BOX.get(id);
  return { x: key.x + key.w / 2, y: key.y + key.h / 2 };
};

function orderKeys() {
  const start = board.numberKeyAlt === "s1" ? ["leftSUpper", "leftSLower"]
    : board.hasNumberBar ? ["numberBar", "leftSUpper"] : ["leftSUpper"];
  const star = ["leftStar", "rightStar"].find(keyShown);
  return [...start, "leftT", "leftK", "leftP", "leftW", "leftH", "leftR", "leftA", "leftO", ...(star ? [star] : []),
    "rightE", "rightU", "rightF", "rightR", "rightP", "rightB", "rightL", "rightG", "rightT", "rightS", "rightD", "rightZ"];
}

// A line (or, through bend, a curve) from a to b, trimmed at both ends, with a head at b.
function arrow(a, b, bend) {
  const trim = (from, to) => {
    const dx = to.x - from.x, dy = to.y - from.y, length = Math.hypot(dx, dy) || 1;
    return { x: from.x + (dx / length) * ARROW_GAP, y: from.y + (dy / length) * ARROW_GAP };
  };
  const start = trim(a, bend || b), end = trim(b, bend || a);
  const towards = bend || start, dx = end.x - towards.x, dy = end.y - towards.y, length = Math.hypot(dx, dy) || 1;
  const ux = dx / length, uy = dy / length;
  const head = [[end.x, end.y], [end.x - ux * HEAD - uy * HEAD * 0.55, end.y - uy * HEAD + ux * HEAD * 0.55], [end.x - ux * HEAD + uy * HEAD * 0.55, end.y - uy * HEAD - ux * HEAD * 0.55]];
  const line = bend ? `M${start.x} ${start.y}Q${bend.x} ${bend.y} ${end.x} ${end.y}` : `M${start.x} ${start.y}L${end.x} ${end.y}`;
  return `<path class="lwb-order-line" d="${line}"/><path class="lwb-order-head" d="M${head.map((p) => p.join(" ")).join("L")}Z"/>`;
}

class StenoOrder extends LitBoard {
  static label = "steno order: an arrow from each key to the next, from # to Z";

  draw() {
    const keys = orderKeys();
    const over = keys.slice(1).map((id, i) => {
      const from = keys[i];
      const a = from === "numberBar" ? { x: 8, y: 6 } : centre(from), b = centre(id);
      // From the last vowel back up to the right-hand keys: a curve past the star.
      const bend = from === "rightU" ? { x: a.x - 34, y: (a.y + b.y) / 2 - 4 } : null;
      return arrow(a, b, bend);
    }).join("");
    return { over, top: board.hasNumberBar ? -3 : 17, bottom: 114 };
  }
}

// ---- <steno-terms> ----

// Jen's terminology graphic, redrawn: STPHOG/TPEU with each term pointed at.
const TERM_OUTLINE = "STPHOG/TPEU";
const CHAR_X = (i) => 24.5 + 13 * i;
const termLine = (cls, d) => `<path class="lwb-term-line ${cls}" d="${d}"/>`;
const termText = (lines, y) => lines.map((line, i) => `<text class="lwb-term-note" x="190" y="${y + 19 + i * 16}">${line}</text>`).join("");
const termTitle = (cls, title, y) => `<text class="lwb-term-title ${cls}" x="190" y="${y}">${title}</text>`;

function termsSvg() {
  const colorOf = (i) => (i >= 1 && i <= 3 ? "lwb-term-chord" : i === 6 ? "lwb-term-sep" : i >= 7 ? "lwb-term-stroke" : "");
  const letters = Array.from(TERM_OUTLINE).map((char, i) =>
    `<text class="lwb-term-key ${colorOf(i)}" x="${CHAR_X(i)}" y="170" text-anchor="middle">${escape(char)}</text>`).join("");
  return `<svg viewBox="0 0 360 282" width="100%" aria-hidden="true">`
    // Chord: TPH, up to the top.
    + termLine("lwb-term-chord", `M ${CHAR_X(1) - 5} 150 H ${CHAR_X(3) + 5} M ${CHAR_X(2)} 150 V 24 H 182`)
    + termTitle("lwb-term-chord", "Chord", 29)
    + termText(["group of keys", "representing a sound", `(<tspan class="lwb-term-key-small lwb-term-chord">TPH</tspan> = initial N)`], 29)
    // Stroke separator: the slash.
    + termLine("lwb-term-sep", `M ${CHAR_X(6) - 5} 150 H ${CHAR_X(6) + 5} M ${CHAR_X(6)} 150 V 104 H 182`)
    + termTitle("lwb-term-sep", "Stroke Separator", 109)
    // Stroke: TPEU.
    + termLine("lwb-term-stroke", `M ${CHAR_X(7) - 5} 150 H ${CHAR_X(10) + 5} M ${CHAR_X(8.5)} 150 V 142 H 182`)
    + termTitle("lwb-term-stroke", "Stroke", 147)
    + termText(["group of keys", "pressed all at once"], 147)
    // Outline: the whole thing, from below.
    + termLine("lwb-term-outline", `M ${CHAR_X(0) - 5} 180 H ${CHAR_X(10) + 5} M ${CHAR_X(4)} 180 V 214 H 182`)
    + termTitle("lwb-term-outline", "Outline", 219)
    + termText(["stroke or group of", "strokes that translate", "to a word or phrase"], 219)
    + letters
    + `</svg>`;
}

class StenoTerms extends HTMLElement {
  connectedCallback() {
    this.setAttribute("role", "img");
    this.setAttribute("aria-label", this.getAttribute("alt") || "steno terminology: chord, stroke separator, stroke, outline");
    this.innerHTML = termsSvg();
  }
}

// ---- <steno-demo> ----

// Each word's strokes come from the app's loaded dictionary, through the reverse
// lookup English-on-Steno Practice uses (js/shell/lapwing-book-view.js lends it). The text
// sits in Practice's three lines with Practice's Lapwing caret (the outline's
// caret map, else the stroke-shape walk), gliding as the app's text cursor
// does. The board shows each stroke and the paper tape each stroke's own entry,
// as the live tape does. The scores are the ones the element is given;
// consistency shows once the text is finished.
const TAPE_ROWS = 7;

// A stenographer at speed takes the fewest strokes, then the fewest keys:
// KW-BG for a comma rather than the symbol system's SKWHAO*B.
const quickest = (outlines) => [...outlines].sort((x, y) =>
  strokeParts(x).length - strokeParts(y).length || x.replace(/[-/]/g, "").length - y.replace(/[-/]/g, "").length)[0] || "";

// Words with their punctuation split off: "diction," is "diction" then ",".
function demoTokens(text) {
  return text.split(/\s+/).filter(Boolean).map((raw) => {
    const [, lead, core, trail] = raw.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u);
    return { raw, parts: [...Array.from(lead), core, ...Array.from(trail)].filter(Boolean) };
  });
}

class StenoDemo extends HTMLElement {
  connectedCallback() {
    this.stop?.();
    boards.add(this);
    if (this.text === undefined) this.text = this.textContent.replace(/\s+/g, " ").trim();
    this.tokens = demoTokens(this.text);
    const wpm = Number(this.getAttribute("wpm")) || 224;
    this.perChar = 60000 / (wpm * 5);
    const score = (value, unit) => value ? `<span><strong>${escape(value)}</strong> ${unit}</span>` : "";
    const percent = (name) => this.getAttribute(name) ? `${this.getAttribute(name)}%` : "";
    const scores = [score(String(wpm), "wpm"), score(percent("accuracy"), "acc")].filter(Boolean);
    const consistency = score(percent("consistency"), "consistency");
    this.setAttribute("role", "img");
    this.setAttribute("aria-label", this.getAttribute("alt") || `writing with steno at ${wpm} WPM`);
    this.innerHTML = `<div class="lwb-demo-scores" aria-hidden="true">${scores.join(`<span class="lwb-demo-sep">·</span>`)}`
      + (consistency ? `<span class="lwb-demo-late" hidden><span class="lwb-demo-sep">·</span>${consistency}</span>` : "") + `</div>`
      + `<div class="lwb-demo-text" aria-hidden="true"><div class="lwb-demo-lines">${this.tokens.map((token) => `<span class="lwb-demo-word">${escape(token.raw)}</span>`).join(" ")}<span class="lwb-text-cursor"></span></div></div>`
      + `<div class="lwb-demo-stage" aria-hidden="true"><div class="lwb-board"></div><div class="lwb-demo-tape"></div></div>`
      + `<p class="lwb-demo-status" hidden></p>`;
    this.words = [...this.querySelectorAll(".lwb-demo-word")];
    this.lines = this.querySelector(".lwb-demo-lines");
    this.boardHost = this.querySelector(".lwb-board");
    this.tape = this.querySelector(".lwb-demo-tape");
    this.status = this.querySelector(".lwb-demo-status");
    this.late = this.querySelector(".lwb-demo-late");
    this.cursor?.dispose();
    this.cursor = bookCursor(this.querySelector(".lwb-text-cursor"));
    this.steps = null; this.index = 0; this.stroke = "-"; this.caretWord = -1;
    this.showWord(0, 0);
    this.paint();

    let timer = 0, intersecting = false, running = false;
    const tick = () => {
      if (!running || !isBookActive()) {
        running = false;
        return;
      }
      if (!this.steps) {
        this.planning ||= this.plan().finally(() => { this.planning = null; });
        timer = setTimeout(tick, 300);
        return;
      }
      if (this.index >= this.steps.length) {
        this.index = 0; this.tape.textContent = ""; this.stroke = "-"; this.showWord(0, 0, false); this.paint();
        this.finished(false);
        timer = setTimeout(tick, 1200);
        return;
      }
      const step = this.steps[this.index++];
      this.stroke = step.stroke;
      this.paint();
      const tape = step.tape;
      this.tape.append(createTapeRow({ outline: step.stroke, word: tape?.text || "", tags: tape?.tags || [], title: tape?.title || "", attach: tape?.attach || "" }));
      while (this.tape.childElementCount > TAPE_ROWS) this.tape.firstElementChild.remove();
      if (step.done) this.showWord(step.token + 1, 0);
      else this.showWord(step.token, step.caret);
      const end = this.index >= this.steps.length;
      if (end) this.finished(true);
      timer = setTimeout(tick, end ? 3500 : step.ms);
    };
    const sync = () => {
      const shouldRun = intersecting && isBookActive();
      if (shouldRun === running) return;
      running = shouldRun;
      clearTimeout(timer);
      timer = 0;
      if (running) tick();
    };
    const observer = new IntersectionObserver(([entry]) => {
      intersecting = entry.isIntersecting;
      sync();
    });
    observer.observe(this);
    const stopVis = onBookVisibility(sync);
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => this.syncCaret(false)) : null;
    if (this.lines) resizeObserver?.observe(this.lines);
    this.stop = () => { observer.disconnect(); stopVis(); resizeObserver?.disconnect(); clearTimeout(timer); running = false; this.cursor?.dispose(); this.cursor = null; };
  }

  disconnectedCallback() {
    boards.delete(this);
    this.stop?.();
    this.stop = null;
  }

  // Every stroke in order, timed so the text comes out at the element's WPM.
  async plan() {
    const host = bookHost();
    let outlines = null;
    try { outlines = host?.outlines ? await host.outlines(this.tokens.flatMap((token) => token.parts)) : null; } catch { outlines = null; }
    const found = outlines && this.tokens.map((token) => token.parts.map((part) => quickest(outlines[part] || [])));
    if (!found || found.some((parts) => parts.some((outline) => !outline))) {
      this.status.hidden = false;
      this.status.textContent = host ? "Waiting for the steno dictionary to load…" : "Open the book in FalcoType to play this demo.";
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return;
    }
    this.status.hidden = true;
    const steps = [], caretMaps = new CaretMaps();
    const textOf = host.strokeText ? (stroke) => host.strokeText(stroke) : null;
    this.tokens.forEach((token, t) => {
      let offset = 0;
      token.parts.forEach((part, p) => {
        const last = p === token.parts.length - 1, letters = Array.from(part);
        const strokes = strokeParts(found[t][p]);
        const ms = (letters.length + (last ? 1 : 0)) * this.perChar / strokes.length;
        // The caret as Practice places it: never back, short of the end until the last stroke.
        let maps = [];
        if (strokes.length > 1 && /^[\p{L}\p{N}]+$/u.test(part)) {
          caretMaps.offer("lapwing", 0, part, [{ steps: strokes }], textOf);
          maps = caretMaps.get("lapwing", 0, part);
        }
        let from = 0;
        strokes.forEach((stroke, s) => {
          const end = s === strokes.length - 1;
          if (!end) from = Math.min(letters.length - 1, Math.max(from, wordCaret({ letters, output: [], strokes: strokes.slice(0, s + 1), from, maps }).index));
          steps.push({ token: t, stroke, ms, done: last && end, caret: offset + (end ? letters.length : from), tape: host.strokeTape?.(stroke) || null });
        });
        offset += letters.length;
      });
    });
    this.steps = steps;
  }

  // Typed words, the current one with the caret at `at`, the rest; the
  // current line stays second. Past the last word, the caret ends the text.
  showWord(current, at, animate = true) {
    if (!this.words.length) return;
    if (current >= this.words.length) {
      current = this.words.length - 1;
      at = Array.from(this.tokens[current].raw).length;
    }
    this.words.forEach((word, i) => {
      word.classList.toggle("is-typed", i < current);
      word.classList.toggle("is-current", i === current);
    });
    if (this.caretWord >= 0 && this.caretWord !== current) this.words[this.caretWord].textContent = this.tokens[this.caretWord].raw;
    const word = this.words[current], chars = Array.from(this.tokens[current].raw);
    word.innerHTML = `${escape(chars.slice(0, at).join(""))}<span class="lwb-caret-mark"></span><span class="lwb-demo-rest">${escape(chars.slice(at).join(""))}</span>`;
    this.caretWord = current;
    this.syncCaret(animate);
  }

  syncCaret(animate) {
    const word = this.words?.[this.caretWord];
    const mark = word?.querySelector(".lwb-caret-mark");
    if (!word || !mark) return;
    this.moveCursor(mark, animate);
    const height = parseFloat(getComputedStyle(this.lines).lineHeight) || word.offsetHeight || 1;
    const line = Math.round(word.offsetTop / height);
    this.lines.style.transform = `translateY(${-Math.max(0, line - 1) * height}px)`;
  }

  // The app's text cursor glides to the mark; it rides the lines as they scroll.
  moveCursor(mark, animate) {
    if (!this.cursor || !mark) return;
    const box = localBox(mark.getBoundingClientRect(), this.lines);
    const fontSize = parseFloat(getComputedStyle(this.lines).fontSize) || 16;
    this.cursor.move({ left: box.left, top: box.top, width: 0, height: box.height, fontSize }, DEMO_CURSOR, { animate, snap: !animate });
  }

  // The end of the text: consistency shows; the cursor blinks once it rests.
  finished(on) {
    if (this.late) this.late.hidden = !on;
    this.classList.toggle("is-finished", on);
  }

  paint() {
    if (this.boardHost) this.boardHost.innerHTML = renderStrokeDiagrams(this.stroke, 1, { customLayout: board });
  }
}

// ---- <steno-words> ----

// <steno-words words="day TKAEU, lay HRAEU">: the book's pronunciation videos.
// At rest it shows the first word over the reader's board with its outline
// lit. The play button goes through the words with the app's voice, one every
// few seconds, each written over the board as it is said: VOICE_ROUNDS rounds
// with a short rest between, then back to the first word. Pressing it again
// stops it sooner (voice.js keeps one voice). The clips are made first, so
// each word sounds the moment it shows. A multistroke outline's strokes light
// in turn while the word is said, listed under the board.
// "el(e)phant EL/TPA*PBT": a letter in brackets is dropped in speech, so it is
// shown faded and the voice says "elphant" (Chapter 17).
// split (Chapter 15's multistroke words, "carry KAEUR/KWREU"): each word is
// said quickly over the board at rest, then slowly with its strokes lighting
// one after another, an even share of the slow saying each (near enough to the
// syllables); the strokes are listed under the board. syllables="a/lle/vi/ate"
// and ipa="/ə/ˈliː/vi/eɪt/" add lines under the word.
const WORDS_REST_MS = 1000, WORDS_EVERY_MS = 3000, SPLIT_HOLD_MS = 1000;
const FAST = 1.25, SLOW = 0.79;
const STANDBY = Object.freeze({ index: 0, stroke: 0 });
const RESTING = Object.freeze({ index: -1, stroke: -1 });

// "day TKAEU": the word, then its outline (the last word of the item).
// word: what is said; shown: the word as markup, dropped letters faded.
const wordItems = (value) => String(value || "").split(",")
  .map((item) => item.trim().match(/^(.+?)\s+(\S+)$/)).filter(Boolean)
  .map(([, written, outline]) => ({
    word: written.replace(/\([^)]*\)/g, ""),
    shown: escape(written).replace(/\(([^)]*)\)/g, `<span class="lwb-dropped">$1</span>`),
    outline,
    strokes: strokeParts(outline),
  }));
const outlineMarkup = ({ shown, outline }) => `${shown} <span class="lwb-outline">${escape(outline)}</span>`;

class StenoWords extends HTMLElement {
  connectedCallback() {
    boards.add(this);
    this.items = wordItems(this.getAttribute("words"));
    this.split = this.hasAttribute("split");
    const steps = this.split || this.items.some(({ strokes }) => strokes.length > 1);
    this.playing = false;
    this.run = 0;
    this.strokeTimers = [];
    this.frame = STANDBY;
    const label = this.getAttribute("alt") || this.items.map(({ word, outline }) => `${word}: ${outline}`).join(", ");
    const notes = ["syllables", "ipa"].map((name) => this.getAttribute(name)).filter(Boolean);
    this.innerHTML = `<div class="lwb-words-picture" role="img" aria-label="${escape(label)}">`
      + `<div class="lwb-typed" aria-hidden="true"></div>`
      + (notes.length ? `<div class="lwb-words-notes" aria-hidden="true">${notes.map((note) => `<span>${escape(note)}</span>`).join("")}</div>` : "")
      + `<div class="lwb-board"></div>`
      + (steps ? `<div class="lwb-steps" aria-hidden="true"></div>` : "")
      + `</div>`
      + `<div class="lwb-words-bar"><button type="button" class="lwb-voice-play"></button>`
      + `<span class="lwb-words-list" aria-hidden="true">${this.items.map((item) => `<span class="lwb-words-item">${outlineMarkup(item)}</span>`).join("")}</span>`
      + `<span class="lwb-voice-status"></span></div>`;
    this.typed = this.querySelector(".lwb-typed");
    this.boardHost = this.querySelector(".lwb-board");
    this.stepsHost = this.querySelector(".lwb-steps");
    this.list = this.querySelector(".lwb-words-list");
    this.button = this.querySelector("button");
    this.status = this.querySelector(".lwb-voice-status");
    this.button.addEventListener("click", () => (this.playing ? this.halt() : this.play()));
    this.paintButton();
    this.paint();
  }

  disconnectedCallback() {
    boards.delete(this);
    this.halt();
  }

  get item() {
    return this.items[this.frame.index] || null;
  }

  show(frame) {
    this.frame = frame;
    this.paint();
  }

  // frame.stroke: the stroke lit, -1 for the board at rest.
  paint() {
    if (!this.boardHost) return;
    const item = this.item, stroke = this.frame.stroke;
    this.boardHost.innerHTML = renderStrokeDiagrams(item && stroke >= 0 ? item.outline : "-", 1, { customLayout: board, strokeIndex: Math.max(0, stroke) });
    // A no-break space keeps a line's height while the board rests.
    this.typed.innerHTML = item ? item.shown : "&nbsp;";
    if (this.stepsHost) {
      this.stepsHost.innerHTML = item
        ? item.strokes.map((part, i) => `${i ? `<span class="lwb-step-sep">/</span>` : ""}<span class="lwb-step${i < stroke ? " is-done" : i === stroke ? " is-current" : ""}">${escape(part)}</span>`).join("")
        : "\u00a0";
    }
    [...this.list.children].forEach((span, i) => span.classList.toggle("is-current", i === this.frame.index));
  }

  paintButton() {
    const label = this.playing ? "Stop" : `Listen: ${this.items.map(({ word }) => word).join(", ")}`;
    this.button.innerHTML = this.loading ? VOICE_ICONS.loading : this.playing ? VOICE_ICONS.stop : VOICE_ICONS.play;
    this.button.title = label;
    this.button.setAttribute("aria-label", label);
    this.classList.toggle("is-playing", this.playing);
  }

  // What the voice says for one word.
  sayings({ word }) {
    return this.split ? [{ text: word, speed: FAST }, { text: word, speed: SLOW }] : [word];
  }

  async play() {
    const speaker = bookHost();
    if (!speaker) {
      this.status.textContent = NO_HOST;
      return;
    }
    takeVoice(this);
    const run = ++this.run;
    this.playing = this.loading = true;
    this.status.textContent = "";
    this.paintButton();
    try {
      await speaker.prepareSpeech(this.items.flatMap((item) => this.sayings(item)));
      if (run !== this.run) return;
      this.loading = false;
      this.paintButton();
      for (let round = 0; round < VOICE_ROUNDS; round++) {
        if (round) {
          this.show(RESTING);
          if (!(await this.wait(WORDS_REST_MS, run))) return;
        }
        for (const [index, item] of this.items.entries()) {
          if (!(await (this.split ? this.saySplit(speaker, index, item, run) : this.sayOne(speaker, index, item, run)))) return;
        }
      }
    } catch (error) {
      if (run === this.run) this.fail(error);
      return;
    }
    if (run === this.run) this.halt();
  }

  // One word every WORDS_EVERY_MS, the voice running alongside.
  async sayOne(speaker, index, item, run) {
    this.clearStrokes();
    this.show({ index, stroke: 0 });
    speaker.speak(this.sayings(item), (_, seconds) => this.stepStrokes(index, item, seconds, run))
      .catch((error) => run === this.run && this.fail(error));
    return this.wait(WORDS_EVERY_MS, run);
  }

  // Quickly at rest, then slowly stroke by stroke, then a short hold.
  async saySplit(speaker, index, item, run) {
    this.clearStrokes();
    this.show({ index, stroke: -1 });
    const done = await speaker.speak(this.sayings(item), (part, seconds) => part === 1 && this.stepStrokes(index, item, seconds, run));
    return done && run === this.run && this.wait(SPLIT_HOLD_MS, run);
  }

  // The word's strokes in turn across the seconds it is said, an even share each.
  stepStrokes(index, item, seconds, run) {
    if (run !== this.run) return;
    const share = (seconds * 1000) / item.strokes.length;
    item.strokes.forEach((_, stroke) => this.strokeTimers.push(
      setTimeout(() => run === this.run && this.show({ index, stroke }), stroke * share)));
  }

  // The last word's strokes still to light, cancelled: a word that ran long
  // must not flash over the next.
  clearStrokes() {
    this.strokeTimers.forEach(clearTimeout);
    this.strokeTimers = [];
  }

  // true after ms, false as soon as the loop ends.
  wait(ms, run) {
    return new Promise((resolve) => {
      this.wake = () => resolve(false);
      this.timer = setTimeout(() => {
        this.wake = null;
        resolve(run === this.run);
      }, ms);
    });
  }

  fail(error) {
    this.halt();
    this.status.textContent = error?.message || String(error);
  }

  // Back to the first word, the voice let go.
  end() {
    this.run++;
    clearTimeout(this.timer);
    this.clearStrokes();
    const wake = this.wake;
    this.wake = null;
    wake?.();
    this.playing = this.loading = false;
    this.frame = STANDBY;
    if (!this.button) return;
    this.status.textContent = "";
    this.paintButton();
    this.paint();
  }

  halt() {
    const was = this.playing;
    this.end();
    if (was) dropVoice(this);
  }

  // Another part of the page took the voice, or the book closed.
  voiceLost() {
    this.end();
  }
}

// ---- <steno-priority> ----

// <steno-priority chord="AEU" conflict="AE" sound="long a" spellings="ai, ei; a_e; ea">:
// Chapter 8's flowcharts, laid out as the book's pictures, left to right: the
// sound, "Conflict?"; No → use the chord; Yes → "Determine priority", each
// spelling to its priority and what that priority writes. Spellings run from
// highest priority to lowest (";" between ranks, "," within one). Box widths
// follow their text; the drawing scales to the page.
const CHART = Object.freeze({ pad: 10, char: 7.4, padX: 22, line: 18, boxH: 34, row: 64, wrap: 30 });
const PRIORITY_NAMES = Object.freeze({ 1: ["High"], 2: ["High", "Low"], 3: ["High", "Medium", "Low"] });
const n1 = (value) => Math.round(value * 10) / 10;

function wrapLine(text, max) {
  const lines = [];
  for (const word of text.split(" ")) {
    const last = lines[lines.length - 1];
    if (last !== undefined && `${last} ${word}`.length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

// A box's size from its text, centred on (cx, cy).
function chartBox(cx, cy, lines, round = false) {
  const w = Math.max(...lines.map((line) => line.length)) * CHART.char + CHART.padX;
  const h = CHART.boxH + (lines.length - 1) * CHART.line;
  return { cx, cy, w, h, lines, round };
}

const chartText = (cx, cy, lines) => `<text x="${n1(cx)}" y="${n1(cy - ((lines.length - 1) * CHART.line) / 2)}">`
  + lines.map((line, i) => `<tspan x="${n1(cx)}" dy="${i ? CHART.line : 0}">${escape(line)}</tspan>`).join("") + `</text>`;

const boxSvg = (b) => `<rect class="lwb-chart-node" x="${n1(b.cx - b.w / 2)}" y="${n1(b.cy - b.h / 2)}" width="${n1(b.w)}" height="${n1(b.h)}" rx="${b.round ? 6 : 0}"/>`
  + chartText(b.cx, b.cy, b.lines);

const diamondSvg = (d) => `<path class="lwb-chart-node" d="M${n1(d.cx)},${n1(d.cy - d.hh)}L${n1(d.cx + d.hw)},${n1(d.cy)}L${n1(d.cx)},${n1(d.cy + d.hh)}L${n1(d.cx - d.hw)},${n1(d.cy)}Z"/>`
  + chartText(d.cx, d.cy, d.lines);

// Where the line from a diamond's centre toward a point leaves its edge.
function diamondExit(d, to) {
  const vx = to.x - d.cx, vy = to.y - d.cy;
  const t = 1 / (Math.abs(vx) / d.hw + Math.abs(vy) / d.hh);
  return { x: d.cx + vx * t, y: d.cy + vy * t };
}

const leftOf = (b) => ({ x: b.cx - b.w / 2, y: b.cy });

// A curve that leaves and arrives level, an arrow head at the end, and an
// optional answer on a patch at its middle.
function edgeSvg(from, to, label = "") {
  const end = to.x - 8, dx = Math.max(12, (end - from.x) / 2);
  const c1 = { x: from.x + dx, y: from.y }, c2 = { x: end - dx, y: to.y };
  let svg = `<path class="lwb-chart-edge" d="M${n1(from.x)},${n1(from.y)}C${n1(c1.x)},${n1(c1.y)} ${n1(c2.x)},${n1(c2.y)} ${n1(end)},${n1(to.y)}"/>`
    + `<path class="lwb-chart-head" d="M${n1(to.x)},${n1(to.y)}L${n1(end - 1)},${n1(to.y - 4.5)}L${n1(end - 1)},${n1(to.y + 4.5)}Z"/>`;
  if (label) {
    const mx = (from.x + 3 * c1.x + 3 * c2.x + end) / 8, my = (from.y + 3 * c1.y + 3 * c2.y + to.y) / 8;
    const w = label.length * CHART.char + 4;
    svg += `<rect class="lwb-chart-label" x="${n1(mx - w / 2)}" y="${n1(my - 10)}" width="${n1(w)}" height="20"/>` + chartText(mx, my, [label]);
  }
  return svg;
}

class StenoPriority extends HTMLElement {
  connectedCallback() {
    const get = (name) => this.getAttribute(name) || "";
    const chord = get("chord"), conflict = get("conflict"), sound = get("sound");
    const ranks = get("spellings").split(";")
      .map((rank) => rank.split(",").map((spelling) => spelling.trim()).filter(Boolean))
      .filter((rank) => rank.length);
    const names = PRIORITY_NAMES[ranks.length] || ranks.map((_, i) => `Priority ${i + 1}`);
    const count = ranks.flat().length;
    const rowY = (i) => (i - (count - 1) / 2) * CHART.row;

    // The question marks, the start, and the "No" answer, Determine priority at y 0.
    const conflictY = 80;
    const begin = chartBox(0, conflictY, [`'${sound.charAt(0).toUpperCase()}${sound.slice(1)}'`], true);
    begin.cx = CHART.pad + begin.w / 2;
    const ask = { cx: begin.cx + begin.w / 2 + 50 + 58, cy: conflictY, hw: 58, hh: 50, lines: ["Conflict?"] };
    const decide = { cx: ask.cx + ask.hw + 80 + 68, cy: 0, hw: 68, hh: 68, lines: ["Determine", "priority"] };
    const free = chartBox(decide.cx, conflictY + 85, [`Use ${chord}`]);

    // Three columns: the spellings, their priority, what it writes.
    const column = (left, boxes) => {
      const width = Math.max(...boxes.map((b) => b.w));
      boxes.forEach((b) => { b.cx = left + width / 2; });
      return left + width;
    };
    let row = 0;
    const spelled = [], priority = [], result = [];
    ranks.forEach((rank, r) => {
      const ys = rank.map(() => rowY(row++));
      const y = ys.reduce((sum, value) => sum + value, 0) / ys.length;
      rank.forEach((spelling, i) => spelled.push({ rank: r, box: chartBox(0, ys[i], [`Spelled '${spelling}'`]) }));
      priority.push(chartBox(0, y, [`${names[r]} priority`]));
      const writes = r === 0 ? `Always use ${chord}`
        : `Use ${conflict} when a conflict of ${names.slice(0, r).map((name) => name.toLowerCase()).join(" or ")} priority exists`;
      result.push(chartBox(0, y, wrapLine(writes, CHART.wrap)));
    });
    const spelledRight = column(decide.cx + decide.hw + 60, spelled.map(({ box }) => box));
    const priorityRight = column(spelledRight + 50, priority);
    const width = column(priorityRight + 70, result) + CHART.pad;

    const all = [begin, free, ...spelled.map(({ box }) => box), ...priority, ...result];
    const top = Math.min(decide.cy - decide.hh, ...all.map((b) => b.cy - b.h / 2)) - CHART.pad;
    const bottom = Math.max(ask.cy + ask.hh, ...all.map((b) => b.cy + b.h / 2)) + CHART.pad;

    const edges = [
      edgeSvg({ x: begin.cx + begin.w / 2, y: begin.cy }, { x: ask.cx - ask.hw, y: ask.cy }),
      edgeSvg(diamondExit(ask, { x: decide.cx - decide.hw, y: decide.cy }), { x: decide.cx - decide.hw, y: decide.cy }, "Yes"),
      edgeSvg(diamondExit(ask, leftOf(free)), leftOf(free), "No"),
      ...spelled.map(({ box }) => edgeSvg(diamondExit(decide, leftOf(box)), leftOf(box))),
      ...spelled.map(({ rank, box }) => edgeSvg({ x: box.cx + box.w / 2, y: box.cy }, leftOf(priority[rank]))),
      ...priority.map((box, r) => edgeSvg({ x: box.cx + box.w / 2, y: box.cy }, leftOf(result[r]))),
    ];

    this.setAttribute("role", "img");
    this.setAttribute("aria-label", get("alt") || "flowchart");
    this.innerHTML = `<svg class="lwb-chart" viewBox="0 ${n1(top)} ${n1(width)} ${n1(bottom - top)}" aria-hidden="true">`
      + edges.join("") + boxSvg(begin) + diamondSvg(ask) + diamondSvg(decide) + boxSvg(free)
      + [...spelled.map(({ box }) => box), ...priority, ...result].map(boxSvg).join("")
      + `</svg>`;
  }
}

// ---- <steno-sheet> ----

// <steno-sheet columns="5">
// a A*
// b PW*
// </steno-sheet>: the book's printable graphics (fingerspelling, numbers,
// punctuation): a grid of small boards on the reader's profile, each with its
// character large at the lower right. One "label STROKE" per line; the label
// is any text before the stroke.
class StenoSheet extends HTMLElement {
  connectedCallback() {
    // Read once: painting replaces the lines.
    this.items ||= this.textContent.split("\n")
      .map((line) => line.trim().match(/^(.+?)\s+(\S+)$/)).filter(Boolean)
      .map(([, label, stroke]) => ({ label, stroke }));
    boards.add(this);
    this.setAttribute("role", "img");
    this.setAttribute("aria-label", this.getAttribute("alt") || this.items.map(({ label, stroke }) => `${label}: ${stroke}`).join(", "));
    this.style.setProperty("--lwb-sheet-columns", Number(this.getAttribute("columns")) || 5);
    this.paint();
  }

  disconnectedCallback() {
    boards.delete(this);
  }

  paint() {
    this.innerHTML = `<div class="lwb-sheet" aria-hidden="true">${this.items.map(({ label, stroke }) => `<div class="lwb-sheet-cell">`
      + `<div class="lwb-board">${renderStrokeDiagrams(stroke, 1, { customLayout: board })}</div>`
      + `<span class="lwb-sheet-label">${escape(label)}</span></div>`).join("")}</div>`;
  }
}

// ---- <steno-emily> ----

// <steno-emily system="symbols|modifiers">: Chapter 25's two infographics,
// matching the Steno Explainers visual layout while reading every symbol,
// key, and command cell live from FalcoType's loaded Lapwing dictionaries.
const EMILY = Object.freeze({
  symbols: {
    alt: "Emily's symbols chart",
    tableKey: "symbols",
    grid: ["F", "P", "L", "R", "B", "G"],
    variants: ["E", "U"],
    blank: "standard space",
  },
  modifiers: {
    alt: "Emily's modifiers chart",
    tableKey: "modifiers",
    grid: ["T", "P", "H", "K", "W", "R"],
    variants: ["A", "O"],
    blank: "",
  },
});

// Standard steno board geometry (218 × 96) for the poster infographics.
const EMILY_BOARD_KEYS = Object.freeze({
  S:   { x: 0,   y: 0,    w: 18, h: 56.5, shape: "round" },
  T:   { x: 21,  y: 0,    w: 18, h: 26,   shape: "rect" },
  K:   { x: 21,  y: 28.5, w: 18, h: 28,   shape: "round" },
  P:   { x: 42,  y: 0,    w: 18, h: 26,   shape: "rect" },
  W:   { x: 42,  y: 28.5, w: 18, h: 28,   shape: "round" },
  H:   { x: 63,  y: 0,    w: 18, h: 26,   shape: "rect" },
  R:   { x: 63,  y: 28.5, w: 18, h: 28,   shape: "round" },
  "*": { x: 87,  y: 0,    w: 22, h: 56.5, shape: "step-right" },
  F:   { x: 112, y: 0,    w: 18, h: 26,   shape: "rect" },
  R2:  { x: 112, y: 28.5, w: 18, h: 28,   shape: "round" },
  P2:  { x: 133, y: 0,    w: 18, h: 26,   shape: "rect" },
  B:   { x: 133, y: 28.5, w: 18, h: 28,   shape: "round" },
  L:   { x: 154, y: 0,    w: 18, h: 26,   shape: "rect" },
  G:   { x: 154, y: 28.5, w: 18, h: 28,   shape: "round" },
  T2:  { x: 175, y: 0,    w: 18, h: 26,   shape: "rect" },
  S2:  { x: 175, y: 28.5, w: 18, h: 28,   shape: "round" },
  D:   { x: 196, y: 0,    w: 22, h: 26,   shape: "rect" },
  Z:   { x: 196, y: 28.5, w: 22, h: 28,   shape: "step-right" },
  A:   { x: 50,  y: 68,   w: 18, h: 28,   shape: "round" },
  O:   { x: 71,  y: 68,   w: 18, h: 28,   shape: "round" },
  E:   { x: 105, y: 68,   w: 18, h: 28,   shape: "round" },
  U:   { x: 126, y: 68,   w: 18, h: 28,   shape: "round" },
});
const ALL_BOARD_KEYS = Object.keys(EMILY_BOARD_KEYS);

// Flat-top, rounded-bottom steno key silhouette ("step-right" adds the * / Z notch).
function emilyKeyPath(x, y, w, h, shape = "round") {
  const tr = 1.2;
  const r = shape === "step-right" ? Math.min(w * 0.41, h * 0.42) : Math.min(w / 2, h * 0.45);
  const foot = shape === "step-right" ? x + r * 2 : x + w;
  const sh = y + h - r;
  return `M${n1(x + tr)} ${n1(y)}H${n1(x + w - tr)}Q${n1(x + w)} ${n1(y)} ${n1(x + w)} ${n1(y + tr)}`
    + `V${n1(sh)}H${n1(foot)}A${n1(r)} ${n1(r)} 0 0 1 ${n1(foot - r)} ${n1(y + h)}`
    + `A${n1(r)} ${n1(r)} 0 0 1 ${n1(x)} ${n1(sh)}V${n1(y + tr)}Q${n1(x)} ${n1(y)} ${n1(x + tr)} ${n1(y)}Z`;
}

function emilyKeyShape(x, y, w, h, shape, tone = "", cls = "lwb-em-key") {
  const toneCls = tone ? ` is-${tone}` : "";
  if (shape === "rect") {
    return `<rect class="${cls}${toneCls}" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" rx="1.2"/>`;
  }
  return `<path class="${cls}${toneCls}" d="${emilyKeyPath(x, y, w, h, shape)}"/>`;
}

function emilyBoardSvg(ids, tones, { ox = 0, oy = 0, scale = 1, labels = null } = {}) {
  return ids.map((id) => {
    const k = EMILY_BOARD_KEYS[id];
    const x = ox + k.x * scale, y = oy + k.y * scale, w = k.w * scale, h = k.h * scale;
    const tone = tones[id] || "";
    const text = labels?.[id];
    const labelSvg = text
      ? `<text class="lwb-em-key-num${tone ? ` is-${tone}` : ""}" x="${n1(x + w / 2)}" y="${n1(y + h / 2)}">${escape(text)}</text>`
      : "";
    return emilyKeyShape(x, y, w, h, k.shape, tone) + labelSvg;
  }).join("");
}

function emilySymbolsHeaderSvg() {
  const tones = {
    S: "red", K: "red", W: "red", H: "red",
    "*": "blue",
    A: "amber", O: "amber",
    E: "green", U: "green",
    F: "purple", R2: "purple", P2: "purple", B: "purple", L: "purple", G: "purple",
    T2: "indigo", S2: "indigo",
  };
  const boardSvg = emilyBoardSvg(ALL_BOARD_KEYS, tones, { ox: 274, oy: 42, scale: 1 });

  // 4 mini spacing diagrams (AO pairs): none, A, O, AO.
  const spacingDemos = [
    { a: false, o: false, before: false, after: false },
    { a: true,  o: false, before: true,  after: false },
    { a: false, o: true,  before: false, after: true  },
    { a: true,  o: true,  before: true,  after: true  },
  ].map(({ a, o, before, after }, i) => {
    const x = 68 + i * 38;
    const cx = x + 12.2;
    const dot = `<tspan class="lwb-em-dot"${before ? ` dx="3.8"` : ""}>.</tspan>`;
    const right = `<tspan${after ? ` dx="3.8"` : ""}>x</tspan>`;
    return emilyKeyShape(x, 74, 11, 18, "round", a ? "amber" : "", "lwb-em-mini")
      + emilyKeyShape(x + 13.5, 74, 11, 18, "round", o ? "amber" : "", "lwb-em-mini")
      + `<text class="lwb-em-demo-text" x="${n1(cx)}" y="106" text-anchor="middle">x${dot}${right}</text>`;
  }).join("");

  // 4 mini repetition diagrams (TS stacks): none (:), S (::), T (:::), TS (::::).
  const repeatDemos = [
    { t: false, s: false, dots: ":" },
    { t: false, s: true,  dots: "::" },
    { t: true,  s: false, dots: ":::" },
    { t: true,  s: true,  dots: "::::" },
  ].map(({ t, s, dots }, i) => {
    const x = 588 + i * 22;
    return emilyKeyShape(x, 70, 11, 16, "rect", t ? "indigo" : "", "lwb-em-mini")
      + emilyKeyShape(x, 88, 11, 17, "round", s ? "indigo" : "", "lwb-em-mini")
      + `<text class="lwb-em-demo-text" x="${n1(x + 5.5)}" y="119" text-anchor="middle">${dots}</text>`;
  }).join("");

  return `<svg class="lwb-emily-graphic" viewBox="0 0 750 152" aria-hidden="true">`
    + boardSvg
    + spacingDemos
    + repeatDemos
    // Leader lines above inactive keys so Repetition crosses D cleanly.
    + `<path class="lwb-em-line is-blue" d="M372 20V42"/>`
    + `<path class="lwb-em-line is-amber" d="M324 124H174"/>`
    + `<path class="lwb-em-line is-indigo" d="M467 55H584"/>`
    // Annotations.
    + `<text class="lwb-em-label is-red" x="314.5" y="33" text-anchor="middle">Unique starter</text>`
    + `<text class="lwb-em-label is-blue" x="372" y="14" text-anchor="middle">Capitalize after</text>`
    + `<text class="lwb-em-label is-amber" x="168" y="128" text-anchor="end">Spacing</text>`
    + `<text class="lwb-em-label is-indigo" x="590" y="59" text-anchor="start">Repetition</text>`
    + `<text class="lwb-em-label is-purple" x="428" y="121" text-anchor="start">Symbol groups</text>`
    + `<text class="lwb-em-label is-green" x="428" y="138" text-anchor="start">+ Variants</text>`
    + `</svg>`;
}

function emilyModifiersHeaderSvg() {
  const s = 0.8;
  // Panel 1: Full overview board.
  const overviewTones = {
    S: "indigo", T: "indigo", K: "indigo", P: "indigo", W: "indigo", H: "indigo", R: "indigo",
    "*": "indigo", A: "indigo", O: "indigo", E: "indigo", U: "indigo",
    F: "green", R2: "green", P2: "green", B: "green",
    L: "red", G: "red", T2: "red", S2: "red",
  };
  const overviewBoard = emilyBoardSvg(ALL_BOARD_KEYS, overviewTones, { ox: 10, oy: 28, scale: s });

  // 2×2 modifier key callout (F=Ctrl, R=Shift, P=Super/Win/Cmd, B=Alt).
  const modCallout = emilyKeyShape(152, 112, 13, 19, "rect", "blue", "lwb-em-mini")
    + emilyKeyShape(152, 133, 13, 20, "round", "red", "lwb-em-mini")
    + emilyKeyShape(167.5, 112, 13, 19, "rect", "amber", "lwb-em-mini")
    + emilyKeyShape(167.5, 133, 13, 20, "round", "purple", "lwb-em-mini")
    + `<text class="lwb-em-sublabel is-blue" x="146" y="125.5" text-anchor="end">Ctrl</text>`
    + `<text class="lwb-em-sublabel is-red" x="146" y="146.5" text-anchor="end">Shift</text>`
    + `<text class="lwb-em-sublabel is-amber" x="186.5" y="125.5" text-anchor="start">Super/Win/Cmd</text>`
    + `<text class="lwb-em-sublabel is-purple" x="186.5" y="146.5" text-anchor="start">Alt</text>`;

  // Panel 2: Letters* mini-board.
  const letterKeys = ["S", "T", "K", "P", "W", "H", "R", "A", "O", "E", "U"];
  const lettersBoard = emilyBoardSvg(
    letterKeys,
    Object.fromEntries(letterKeys.map((k) => [k, "indigo"])),
    { ox: 294, oy: 28, scale: s }
  );

  // Panel 3: Numbers mini-board (binary 8, 4, 2, 1 + TP function keys + AO).
  const numberKeys = ["S", "T", "K", "P", "W", "H", "R", "A", "O"];
  const numbersBoard = emilyBoardSvg(
    numberKeys,
    { S: "red", K: "red", W: "red", R: "red", T: "green", P: "green", A: "blue", O: "blue" },
    { ox: 438, oy: 28, scale: s, labels: { S: "8", K: "4", W: "2", R: "1" } }
  );

  // Panel 4: Symbols mini-board (TKPWHR symbol groups + * + AO variants).
  const symbolKeys = ["S", "T", "K", "P", "W", "H", "R", "*", "A", "O"];
  const symbolsBoard = emilyBoardSvg(
    symbolKeys,
    { T: "purple", K: "purple", P: "purple", W: "purple", H: "purple", R: "purple", "*": "amber", A: "green", O: "green" },
    { ox: 648, oy: 28, scale: s }
  );

  return `<svg class="lwb-emily-graphic" viewBox="0 0 750 162" aria-hidden="true">`
    // Panel 1: Overview + Modifiers callout.
    + overviewBoard
    + `<path class="lwb-em-line is-green" d="M128 70.5L145 94H158"/>`
    + `<text class="lwb-em-title is-indigo" x="53.6" y="18" text-anchor="middle">Character keys</text>`
    + `<text class="lwb-em-title is-red" x="147" y="18" text-anchor="middle">Unique ender</text>`
    + `<text class="lwb-em-sublabel is-green" x="162" y="98" text-anchor="start">Modifiers</text>`
    + modCallout
    // Panel 2: Letters*.
    + lettersBoard
    + `<text class="lwb-em-title" x="351" y="18" text-anchor="middle"><tspan class="is-indigo">Letters</tspan>*</text>`
    + `<text class="lwb-em-footnote" x="294" y="136" text-anchor="start">* Magnum or Plover fingerspelling.</text>`
    // Panel 3: Numbers (leader line drawn after keys so it crosses faint H cleanly).
    + numbersBoard
    + `<path class="lwb-em-line is-green" d="M486 38.4H516"/>`
    + `<text class="lwb-em-title" x="470" y="18" text-anchor="middle">Numbers</text>`
    + `<text class="lwb-em-sublabel is-green" x="521" y="35" text-anchor="start">Function Keys</text>`
    + `<text class="lwb-em-sublabel is-green" x="521" y="49" text-anchor="start">(F1–F12)</text>`
    // Panel 4: Symbols.
    + symbolsBoard
    + `<text class="lwb-em-title" x="691.5" y="18" text-anchor="middle">Symbols</text>`
    + `<text class="lwb-em-sublabel is-purple" x="680" y="92" text-anchor="end">Symbol groups</text>`
    + `<text class="lwb-em-sublabel is-green" x="680" y="107" text-anchor="end">+ Variants</text>`
    + `</svg>`;
}

let emilyTablesPromise = null;
function loadEmilyTables() {
  if (!emilyTablesPromise) {
    emilyTablesPromise = fetch("/api/steno/dictionaries/source/lapwing/extras", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        const symbols = payload?.providers?.emilySymbols?.symbols?.SKWH || null;
        const modifiers = payload?.providers?.emilyModifiers?.symbols || null;
        if (!symbols && !modifiers) emilyTablesPromise = null;
        return { symbols, modifiers };
      })
      .catch(() => {
        emilyTablesPromise = null;
        return { symbols: null, modifiers: null };
      });
  }
  return emilyTablesPromise;
}

const KEY_NAMES = Object.freeze({
  tab: "Tab", backspace: "Backspace", delete: "Delete", escape: "Escape", up: "Up", left: "Left", right: "Right", down: "Down",
  page_up: "Page Up", home: "Home", end: "End", page_down: "Page Down", audioplay: "Play", audioprev: "Previous", audionext: "Next",
  audiostop: "Stop", audiomute: "Mute", audiolowervolume: "Volume down", audioraisevolume: "Volume up", eject: "Eject",
  space: "Space", return: "Return",
});
const KEYSYMS = Object.freeze({
  exclam: "!", quotedbl: "\"", numbersign: "#", dollar: "$", percent: "%", ampersand: "&", apostrophe: "'", parenleft: "(",
  parenright: ")", less: "<", greater: ">", bracketleft: "[", bracketright: "]", braceleft: "{", braceright: "}", asterisk: "*",
  multiply: "×", plus: "+", comma: ",", minus: "-", period: ".", slash: "/", division: "÷", colon: ":", semicolon: ";", equal: "=",
  question: "?", questiondown: "¿", at: "@", backslash: "\\", asciicircum: "^", guillemotleft: "«", guillemotright: "»",
  underscore: "_", mu: "µ", grave: "`", bar: "|", asciitilde: "~", notsign: "¬", exclamdown: "¡",
  copyright: "©", registered: "®", yen: "¥", EuroSign: "€", sterling: "£", section: "§", paragraph: "¶",
  plusminus: "±", degree: "°", brokenbar: "¦", periodcentered: "·",
});
const EMILY_COMMANDS = Object.freeze({
  "{*!}":  { macro: "{*!}",  text: "delete space" },
  "{*?}":  { macro: "{*?}",  text: "add space" },
  "{*-|}": { macro: "{*-|}", text: "cap last word" },
  "{*<}":  { macro: "{*<}",  text: "CAPS last word" },
  "{<}":   { macro: "{<}",   text: "CAPS next word" },
  "{*>}":  { macro: "{*>}",  text: "uncap last word" },
});

// What a table entry writes, and how it is shown: a key, a command or a symbol.
function emilyCell(value, blank) {
  if (value == null || value === "") return blank ? { kind: "muted", text: blank } : { kind: "", text: "" };
  if (EMILY_COMMANDS[value]) return { kind: "command", ...EMILY_COMMANDS[value] };
  const name = /^\{#(\w+)\}$/.exec(value)?.[1] ?? value;
  if (KEY_NAMES[name.toLowerCase()]) return { kind: "key", text: KEY_NAMES[name.toLowerCase()] };
  if (KEYSYMS[name]) return { kind: "symbol", text: KEYSYMS[name] };
  // A brace is escaped in the dictionary (\{); a lone backslash is itself.
  return { kind: "symbol", text: value.replace(/\\([{}])/gu, "$1") };
}

// Six keys as two rows of three (upper rects, lower rounded-bottom steno keys).
function miniKeys(pattern, grid) {
  const keys = grid.map((key, i) => {
    const x = (i % 3) * 12 + 0.6, y = i < 3 ? 0.6 : 14.6;
    const on = pattern.includes(key);
    return emilyKeyShape(x, y, 10, i < 3 ? 12 : 13, i < 3 ? "rect" : "round", on ? "purple" : "", "lwb-mini-key");
  });
  return `<svg class="lwb-mini" viewBox="0 0 36 29">${keys.join("")}</svg>`;
}

// Two rounded-bottom vowel keys, the variant's lit: none, left, right, both.
function miniVariant(index) {
  return `<svg class="lwb-mini lwb-mini-variant" viewBox="0 0 24 16">`
    + emilyKeyShape(0.6, 0.6, 10, 14.5, "round", index & 1 ? "green" : "", "lwb-mini-key")
    + emilyKeyShape(13, 0.6, 10, 14.5, "round", index & 2 ? "green" : "", "lwb-mini-key")
    + `</svg>`;
}

// Balance column count across bands to fit the available width cleanly.
function emilyColumnsFor(width, count) {
  const maxCols = Math.max(4, Math.min(18, Math.floor(((width || 750) - 34) / 56)));
  const bands = Math.max(1, Math.ceil(count / maxCols));
  return Math.ceil(count / bands);
}

function renderEmilyCellHtml(cell) {
  if (cell.kind === "command") {
    return `<span class="lwb-emily-cell is-command"><span class="lwb-emily-macro">${escape(cell.macro)}</span><span class="lwb-emily-desc">${escape(cell.text)}</span></span>`;
  }
  return `<span class="lwb-emily-cell${cell.kind ? ` is-${cell.kind}` : ""}">${escape(cell.text)}</span>`;
}

class StenoEmily extends HTMLElement {
  connectedCallback() {
    const key = this.getAttribute("system") === "modifiers" ? "modifiers" : "symbols";
    this.system = EMILY[key];
    this.setAttribute("role", "img");
    this.setAttribute("aria-label", this.getAttribute("alt") || this.system.alt);
    const header = key === "modifiers" ? emilyModifiersHeaderSvg() : emilySymbolsHeaderSvg();
    this.innerHTML = `<div class="lwb-emily-header" aria-hidden="true">${header}</div>`
      + `<div class="lwb-emily-table" aria-hidden="true"></div>`;

    const tableEl = this.querySelector(".lwb-emily-table");
    this.tableEl = tableEl;
    this.groups = null;
    this.renderedCols = 0;

    this.resize?.disconnect();
    this.resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => this.paintTable()) : null;
    this.resize?.observe(this);

    this.ready = loadEmilyTables().then((tables) => {
      if (!this.isConnected || !tableEl) return;
      const table = tables?.[this.system.tableKey];
      if (!table) {
        tableEl.innerHTML = `<p class="lwb-emily-fallback">Enable or download Lapwing dictionaries in Settings to view this chart.</p>`;
        return;
      }
      this.groups = Object.entries(table);
      this.paintTable();
    });
  }

  disconnectedCallback() {
    this.resize?.disconnect();
    this.resize = null;
  }

  paintTable() {
    if (!this.groups || !this.tableEl) return;
    const cols = emilyColumnsFor(this.clientWidth, this.groups.length);
    if (cols === this.renderedCols) return;
    this.renderedCols = cols;
    const { grid, variants, blank } = this.system;
    const variantNames = ["plain", variants[0], variants[1], variants.join("")];
    this.tableEl.style.setProperty("--lwb-emily-cols", String(cols));
    let cells = "";
    for (let start = 0; start < this.groups.length; start += cols) {
      const block = this.groups.slice(start, start + cols);
      const pad = "<span></span>".repeat(cols - block.length);
      if (start) cells += `<span class="lwb-emily-gap"></span>`;
      cells += `<span></span>`
        + block.map(([pattern]) => `<span class="lwb-emily-head" title="${escape(pattern || "no keys")}">${miniKeys(pattern, grid)}</span>`).join("")
        + pad;
      variantNames.forEach((variant, index) => {
        cells += `<span class="lwb-emily-row" title="${escape(variant)}">${miniVariant(index)}</span>`;
        cells += block.map(([, entry]) =>
          renderEmilyCellHtml(emilyCell(Array.isArray(entry) ? entry[index] : entry, blank))
        ).join("") + pad;
      });
    }
    this.tableEl.innerHTML = cells;
  }
}

export function defineBookDiagrams() {
  document.documentElement.dataset.stenoIdleLabels = board.idleLabels;
  if (!customElements.get("steno-outline")) customElements.define("steno-outline", StenoOutline);
  if (!customElements.get("qwerty-typing")) customElements.define("qwerty-typing", QwertyTyping);
  if (!customElements.get("steno-fingers")) customElements.define("steno-fingers", StenoFingers);
  if (!customElements.get("steno-qwerty")) customElements.define("steno-qwerty", StenoQwerty);
  if (!customElements.get("steno-groups")) customElements.define("steno-groups", StenoGroups);
  if (!customElements.get("steno-order")) customElements.define("steno-order", StenoOrder);
  if (!customElements.get("steno-terms")) customElements.define("steno-terms", StenoTerms);
  if (!customElements.get("steno-demo")) customElements.define("steno-demo", StenoDemo);
  if (!customElements.get("steno-words")) customElements.define("steno-words", StenoWords);
  if (!customElements.get("steno-priority")) customElements.define("steno-priority", StenoPriority);
  if (!customElements.get("steno-sheet")) customElements.define("steno-sheet", StenoSheet);
  if (!customElements.get("steno-emily")) customElements.define("steno-emily", StenoEmily);
  if (!customElements.get("book-voice")) customElements.define("book-voice", BookVoice);
  followApp();
  return loadBoard();
}

export async function diagramsReady(root, boardPromise) {
  await boardPromise;
  const emilies = [...(root?.querySelectorAll("steno-emily") || [])];
  await Promise.all(emilies.map((el) => el.ready).filter(Boolean));
}
