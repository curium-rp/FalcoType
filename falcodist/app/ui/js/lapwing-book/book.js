// The Lapwing book page (ui/lapwing-book.html), served at /lapwing-book/ by
// routers/lapwing_book.py. It does what mdBook's build and book.js do on the
// published site: SUMMARY.md becomes the sidebar, the page's markdown becomes
// the content, and its headings the right-hand "On this page" list (the book's
// pagetoc theme, redone here). Steno boards and the other pictures are the
// app's own (diagrams.js), not the book's images.
import { renderMarkdown } from "./markdown.js";
import { defineBookDiagrams, diagramsReady } from "./diagrams.js";
import { drillFileFromAnchor, resolveDrillTarget } from "./drill-target.js";
import { SETTINGS } from "../core/settings-schema.js";

if ("scrollRestoration" in history) history.scrollRestoration = "manual";

const html = document.documentElement;
const THEMES = ["light", "rust", "coal", "navy", "ayu"];
const BOOK_DEFAULTS = SETTINGS["app.lapwing_book"].defaults;
const host = () => {
  try { return window.parent !== window ? window.parent.lapwingBookHost || null : null; }
  catch { return null; }
};
let bookState = { ...BOOK_DEFAULTS };

async function loadBookState() {
  const fromHost = host()?.settings?.();
  if (fromHost) {
    bookState = { ...BOOK_DEFAULTS, ...fromHost };
    return;
  }
  try {
    const response = await fetch("/api/settings");
    if (response.ok) {
      const all = await response.json();
      if (all?.["app.lapwing_book"]) bookState = { ...BOOK_DEFAULTS, ...all["app.lapwing_book"] };
    }
  } catch { /* defaults stand */ }
}

function saveBookState(patch) {
  bookState = { ...bookState, ...patch };
  const fromHost = host();
  if (fromHost?.saveSettings) return fromHost.saveSettings(patch);
  return fetch("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ "app.lapwing_book": patch }),
  }).catch(() => {});
}

function applyThemeClass(choice) {
  const next = !choice || choice === "auto"
    ? (matchMedia("(prefers-color-scheme: dark)").matches ? "navy" : "light")
    : choice;
  THEMES.forEach((theme) => html.classList.toggle(theme, theme === next));
}

// lapwing-book.html hides the page (book-loading) until the chapter is in.
function reveal() {
  html.classList.remove("book-loading");
}

const mdLink = (href) => href.replace(/^([^:#?]+)\.md(?=#|$)/, "$1.html");

function pageName() {
  const last = decodeURIComponent(location.pathname.split("/").pop() || "");
  return last === "" || last === "index.html" ? "" : last;
}

// mdBook's summary: one link per line, nesting by indent; "---" is a spacer.
function parseSummary(text) {
  const items = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(\s*)(?:[-*+]\s*)?\[([^\]]+)\]\(([^)]*)\)/);
    if (m) items.push({ depth: Math.floor(m[1].length / 2), title: m[2], md: m[3], page: m[3] ? mdLink(m[3]) : "" });
    else if (/^\s*-{3,}\s*$/.test(line)) items.push({ spacer: true });
  }
  return items;
}

function paintSidebar(items, current) {
  const list = document.querySelector("#mdbook-sidebar .chapter");
  list.textContent = "";
  for (const item of items) {
    const li = document.createElement("li");
    if (item.spacer) {
      li.className = "spacer";
      list.appendChild(li);
      continue;
    }
    li.className = "chapter-item expanded";
    if (item.depth) li.style.paddingInlineStart = `${item.depth * 20}px`;
    if (item.page) {
      const a = document.createElement("a");
      a.href = item.page;
      a.textContent = item.title;
      if (item === current) a.className = "active";
      li.appendChild(a);
    } else {
      li.textContent = item.title;
    }
    list.appendChild(li);
  }
  list.querySelector("a.active")?.scrollIntoView({ block: "center" });
}

// Previous / Next: the bar's pair stays in place, greyed at the book's ends;
// the pair under the chapter shows only where there is somewhere to go.
function paintNav(items, current) {
  const pages = items.filter((item) => item.page);
  const index = pages.indexOf(current);
  const prev = index > 0 ? pages[index - 1] : null;
  const next = index >= 0 && index < pages.length - 1 ? pages[index + 1] : null;
  for (const [rel, target, name] of [["prev", prev, "Previous"], ["next", next, "Next"]]) {
    document.querySelectorAll(`a[rel='${rel}']`).forEach((a) => {
      const inBar = a.classList.contains("lwb-bar-nav");
      if (target) {
        a.href = target.page;
        a.hidden = false;
        a.removeAttribute("aria-disabled");
        a.title = `${name}: ${target.title}${inBar ? ` (${rel === "prev" ? "Left" : "Right"})` : ""}`;
      } else if (inBar) {
        a.removeAttribute("href");
        a.setAttribute("aria-disabled", "true");
      } else {
        a.remove();
      }
    });
  }
  return { prev, next };
}

// ---- The side panels: chapters (left) and page contents (right) ----
// Both start hidden, so the page is the text alone. A hidden panel opens
// three ways, after the app's sidebar (js/shell/sidebar.js):
// - Peek: resting on its bar button (150ms) floats it in over the page (the
//   text never moves); 300ms after the pointer leaves both it slides away.
// - Held: a click on the button opens it the same way, and it stays out while
//   you pick from it (a chapter picked opens with the list still out) until a
//   press on the page, the button again, or Escape; then it is back to peeking.
// - Pinned: its 📌 docks it beside the text, kept across pages, until the pin
//   is clicked again (it stays as a peek until the pointer leaves).
const PEEK_OPEN_MS = 150, PEEK_CLOSE_MS = 300, PEEK_OUT_MS = 240;

// canPeek(): it may open (not while docked). onChange(): after it opens or
// closes. Gives { open({ held, steady }), end(instant), finishOut(), isOpen(), held() }.
function wirePeek({ button, panel, canPeek, onChange }) {
  let state = "closed"; // "closed" | "peek" | "held"
  let openTimer = 0, closeTimer = 0, outTimer = 0, hoverSuppressed = false;
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const cancelTimers = () => {
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    openTimer = closeTimer = 0;
  };
  // Also cuts a slide-out short (the panel docks).
  const finishOut = () => {
    clearTimeout(outTimer);
    panel.classList.remove("peek-out");
  };
  // held: stays until something closes it on purpose. steady: already on
  // screen (a docked panel let go), so no slide-in.
  const open = ({ held = false, steady = false } = {}) => {
    cancelTimers();
    if (!canPeek()) return;
    if (state !== "closed") {
      if (held) state = "held";
      onChange?.();
      return;
    }
    finishOut();
    panel.classList.toggle("peek-steady", steady);
    panel.classList.add("peek");
    state = held ? "held" : "peek";
    onChange?.();
    document.dispatchEvent(new CustomEvent("lwb-bar-lock-change"));
    panel.querySelector("a.active")?.scrollIntoView({ block: "nearest" });
  };
  const end = (instant = false) => {
    cancelTimers();
    if (state === "closed") return;
    state = "closed";
    if (panel.contains(document.activeElement)) document.activeElement.blur();
    panel.classList.remove("peek", "peek-steady");
    if (!instant && !reduced()) {
      panel.classList.add("peek-out");
      outTimer = setTimeout(finishOut, PEEK_OUT_MS);
    }
    onChange?.();
    document.dispatchEvent(new CustomEvent("lwb-bar-lock-change"));
  };
  const scheduleClose = () => {
    if (closeTimer || state !== "peek") return;
    closeTimer = setTimeout(() => { closeTimer = 0; if (state === "peek") end(); }, PEEK_CLOSE_MS);
  };
  const inZone = (target) => panel.contains(target) || button.contains(target);

  button.addEventListener("click", () => { hoverSuppressed = true; });
  button.addEventListener("pointerenter", (event) => {
    if (event.pointerType !== "mouse" || hoverSuppressed || state !== "closed" || !canPeek()) return;
    clearTimeout(openTimer);
    openTimer = setTimeout(() => open(), PEEK_OPEN_MS);
  });
  button.addEventListener("pointerleave", () => {
    hoverSuppressed = false;
    clearTimeout(openTimer);
    openTimer = 0;
  });
  document.addEventListener("pointermove", (event) => {
    if (state !== "peek" || event.pointerType !== "mouse" || event.buttons) return;
    if (inZone(event.target)) {
      clearTimeout(closeTimer);
      closeTimer = 0;
    } else scheduleClose();
  }, { passive: true });
  html.addEventListener("pointerleave", scheduleClose);
  document.addEventListener("pointerdown", (event) => {
    if (state !== "closed" && !inZone(event.target)) end();
  });
  window.addEventListener("blur", () => { if (state === "peek") end(true); });
  document.addEventListener("keydown", (event) => {
    if (state !== "closed" && event.key === "Escape") end();
  });
  panel.addEventListener("animationend", (event) => {
    if (event.target === panel && panel.classList.contains("peek-out")) finishOut();
  });
  return { open, end, finishOut, isOpen: () => state !== "closed", held: () => state === "held" };
}

// One side panel: its bar button, its pin, and where its pin is kept.
// room(): whether it can dock now. dock(on): lays the page out with it docked
// or not. Gives { docked(), toggle(), pin(on), refresh() }: toggle is the
// button's click (and its key), refresh() re-reads room().
function wireSidePanel({ button, panel, pinButton, settingKey, what, room = () => true, dock }) {
  let pinned = !!bookState[settingKey];
  const docked = () => pinned && room();
  const paint = () => {
    if (docked()) peek.finishOut();
    dock(docked());
    button.setAttribute("aria-expanded", String(docked() || peek.isOpen()));
    pinButton.setAttribute("aria-pressed", String(pinned));
    pinButton.title = pinned ? `Unpin: hide the ${what} until you need it` : `Pin: keep the ${what} open`;
    pinButton.setAttribute("aria-label", pinButton.title);
  };
  const peek = wirePeek({ button, panel, canPeek: () => !docked(), onChange: paint });
  const store = (on) => {
    pinned = !!on;
    saveBookState({ [settingKey]: pinned });
  };
  const pin = (on) => {
    store(on);
    if (docked()) peek.end(true);
    paint();
  };
  // Docked: hide it. Held: close it. Otherwise hold it open.
  const toggle = () => {
    if (docked()) pin(false);
    else if (peek.held()) peek.end();
    else peek.open({ held: true });
  };
  button.addEventListener("click", toggle);
  pinButton.addEventListener("click", () => {
    if (!pinned) {
      pin(true);
      return;
    }
    const wasDocked = docked();
    pin(false);
    if (wasDocked) peek.open({ steady: true });
  });
  panel.addEventListener("click", (event) => {
    if (!docked() && peek.isOpen() && event.target.closest("a[href]")) peek.end();
  });
  paint();
  return {
    docked,
    toggle,
    pin,
    refresh() {
      if (docked()) peek.end(true);
      paint();
    },
  };
}

// The chapters: docked, the page moves over for it (mdBook's sidebar-visible).
// The page's head reads the same setting before the first paint.
let chapters = null;

function wireChapters() {
  chapters = wireSidePanel({
    button: document.getElementById("mdbook-sidebar-toggle"),
    panel: document.getElementById("mdbook-sidebar"),
    pinButton: document.getElementById("lwb-sidebar-pin"),
    settingKey: "chapters_pinned",
    what: "chapters",
    dock: (on) => {
      html.classList.toggle("sidebar-visible", on);
      html.classList.toggle("sidebar-hidden", !on);
    },
  });
}

// ---- On this page (the right-hand list) ----
// One link per heading, indented by level; the heading being read is marked
// as the page scrolls. A page with one heading has no list. Docked, it has
// its own column near the right edge; a window without room for a 560px
// column beside it only peeks.
const TOC_ROOM = 860;

// The side panel, once the page has a list.
let pageToc = null;

function fillPageToc(toc, headers) {
  const links = headers.map((header) => {
    const link = document.createElement("a");
    link.textContent = header.textContent;
    link.href = header.hash;
    link.className = `pagetoc-${header.parentElement.tagName}`;
    toc.appendChild(link);
    return link;
  });
  let heldUntil = 0;
  const mark = (index) => {
    links.forEach((link, i) => link.classList.toggle("active", i === index));
    const link = links[index], box = toc.getBoundingClientRect(), at = link.getBoundingClientRect();
    if (at.top < box.top) toc.scrollTop += at.top - box.top;
    else if (at.bottom > box.bottom) toc.scrollTop += at.bottom - box.bottom;
  };
  // The first heading in the top third of the window, else the last one above it.
  const update = () => {
    if (performance.now() < heldUntil) return;
    const third = window.innerHeight / 3;
    let index = headers.findIndex((header) => header.getBoundingClientRect().top >= 0);
    if (index < 0) index = headers.length - 1;
    else if (headers[index].getBoundingClientRect().top >= third) index = Math.max(0, index - 1);
    mark(index);
  };
  let queued = false;
  window.addEventListener("scroll", () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; update(); });
  }, { passive: true });
  // A clicked link is the one marked, even when its heading can't reach the
  // top: the jump's own scroll doesn't move the mark.
  toc.addEventListener("click", (event) => {
    const index = links.indexOf(event.target.closest("a"));
    if (index < 0) return;
    mark(index);
    heldUntil = performance.now() + 300;
  });
  update();
}

function wirePageToc() {
  const wrap = document.getElementById("content-toc-wrap");
  const panel = document.getElementById("lwb-toc-panel");
  const button = document.getElementById("lwb-toc-toggle");
  const headers = [...document.querySelectorAll(".content-wrap a.header")];
  if (headers.length < 2) {
    wrap.classList.add("no-sidetoc");
    button.hidden = true;
    return;
  }
  fillPageToc(panel.querySelector(".pagetoc"), headers);

  let room = wrap.getBoundingClientRect().width >= TOC_ROOM;
  pageToc = wireSidePanel({
    button,
    panel,
    pinButton: document.getElementById("lwb-toc-pin"),
    settingKey: "toc_pinned",
    what: "list",
    room: () => room,
    dock: (on) => wrap.classList.toggle("toc-docked", on),
  });
  // Room for the column beside the list comes and goes with the window and
  // the chapters.
  new ResizeObserver(() => {
    const next = wrap.getBoundingClientRect().width >= TOC_ROOM;
    if (next === room) return;
    room = next;
    pageToc.refresh();
  }).observe(wrap);
  // The column slides when the list docks or goes, not as the page opens.
  requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.add("toc-ready")));
}

function openExternal(url) {
  let api = null;
  try { api = window.top?.pywebview?.api; } catch { api = null; }
  if (api?.open_external) api.open_external(url);
  else window.open(url, "_blank", "noopener");
}

// The app (js/shell/lapwing-book-view.js) owns the drills. It gets the file and
// where to come back to: this page, the lesson heading (not "Useful links" or
// "Section practice"), and a label.
function openDrill(file, link) {
  if (window.parent === window) return;
  const wrap = document.querySelector(".content-wrap");
  const { section, label } = resolveDrillTarget(wrap, file, link, {
    fallbackTitle: document.title,
    baseHref: location.href,
  });
  window.parent.postMessage({
    type: "lapwing-book-drill",
    file,
    page: pageName() || "",
    section,
    label,
  }, location.origin);
}

// ---- Zoom and width (the bar's Aa panel) ----
// Zoom scales the chapter itself (text, boards, charts and tables) as the
// browser's zoom would, which the app turns off; the bar and both contents
// lists keep their size. Width is the column's width on screen at any zoom; a
// small window narrows it. Both are kept across pages, and the page's head
// applies them before the first paint. After either changes, the line being
// read stays where it was on screen.
const ZOOMS = [50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200];
const WIDTHS = [560, 650, 750, 850, 960, 1080, 1200, 1400, "full"];
const READING = Object.freeze({
  zoom: { list: ZOOMS, normal: 100 },
  width: { list: WIDTHS, normal: 750 },
});
// One mouse-wheel notch; a touchpad's small deltas add up to it.
const WHEEL_STEP = 100, WHEEL_IDLE_MS = 250;

function storedChoice(name) {
  const { list, normal } = READING[name];
  const value = bookState[name];
  const found = list.find((choice) => choice === value || String(choice) === String(value));
  return found === undefined ? normal : found;
}

// Fixed reference line below the menu bar (independent of bar auto-hide/animation).
function anchorTop() {
  return parseFloat(getComputedStyle(html).getPropertyValue("--menu-bar-height")) || 50;
}

// The top-level block at the top of the reading area, and how far into it.
function readingAnchor() {
  if (window.scrollY <= 0) return null;
  const top = anchorTop();
  const block = [...document.querySelector(".content-wrap").children].find((el) => el.getBoundingClientRect().bottom > top);
  if (!block) return null;
  const rect = block.getBoundingClientRect();
  return { block, top, part: rect.height ? (top - rect.top) / rect.height : 0 };
}

function keepAnchor(anchor) {
  if (!anchor?.block.isConnected) return;
  const rect = anchor.block.getBoundingClientRect();
  window.scrollBy(0, rect.top + anchor.part * rect.height - anchor.top);
}

function wireReading() {
  const values = { zoom: document.getElementById("lwb-zoom-value"), width: document.getElementById("lwb-width-value") };
  const steps = [...document.querySelectorAll(".lwb-reading-step")];
  const now = { zoom: storedChoice("zoom"), width: storedChoice("width") };
  const show = () => {
    html.style.setProperty("--lwb-zoom", String(now.zoom / 100));
    html.style.setProperty("--lwb-column", now.width === "full" ? "100vw" : `${now.width}px`);
    values.zoom.textContent = `${now.zoom}%`;
    values.width.textContent = now.width === "full" ? "Full" : `${now.width} px`;
    for (const button of steps) {
      const { list } = READING[button.dataset.reading], at = list.indexOf(now[button.dataset.reading]);
      button.disabled = Number(button.dataset.by) < 0 ? at <= 0 : at >= list.length - 1;
    }
  };
  // changes: { zoom?, width? }.
  const apply = (changes) => {
    const names = Object.keys(changes).filter((name) => changes[name] !== now[name]);
    if (!names.length) return;
    const anchor = readingAnchor();
    const patch = {};
    for (const name of names) {
      now[name] = changes[name];
      patch[name] = now[name];
    }
    saveBookState(patch);
    show();
    keepAnchor(anchor);
  };
  const step = (name, by) => {
    const { list } = READING[name];
    apply({ [name]: list[Math.max(0, Math.min(list.length - 1, list.indexOf(now[name]) + by))] });
  };

  document.getElementById("lwb-reading").addEventListener("click", (event) => {
    const button = event.target.closest(".lwb-reading-step");
    if (button) step(button.dataset.reading, Number(button.dataset.by));
  });
  document.getElementById("lwb-reading-reset").addEventListener("click", () => {
    apply({ zoom: READING.zoom.normal, width: READING.width.normal });
  });
  document.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (event.key === "=" || event.key === "+") step("zoom", 1);
    else if (event.key === "-" || event.key === "_") step("zoom", -1);
    else if (event.key === "0") apply({ zoom: READING.zoom.normal });
    else return;
    event.preventDefault();
  });
  // Ctrl+wheel (and a touchpad pinch): one step per notch's worth of scroll.
  let wheel = 0, idle = 0;
  document.addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    clearTimeout(idle);
    idle = setTimeout(() => { wheel = 0; }, WHEEL_IDLE_MS);
    const delta = event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? window.innerHeight : 1);
    if (Math.sign(delta) !== Math.sign(wheel)) wheel = 0;
    wheel += delta;
    if (Math.abs(wheel) < WHEEL_STEP) return;
    step("zoom", wheel < 0 ? 1 : -1);
    wheel = 0;
  }, { passive: false });
  show();
}

const isFrameVisible = () => {
  const h = host();
  if (h?.isOpen && !h.isOpen()) return false;
  try {
    if (window.frameElement && !window.frameElement.getClientRects().length) return false;
  } catch { /* cross-origin */ }
  return window.innerHeight > 0 && document.documentElement.clientHeight > 0;
};

function scrollPercent() {
  const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  if (max <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((window.scrollY / max) * 10000) / 100));
}

function returnToPlace(place) {
  if (!isFrameVisible()) return;
  const percent = Math.max(0, Math.min(100, Number(place?.percent) || 0));
  if (percent <= 0) {
    window.scrollTo(0, 0);
    return;
  }
  const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  window.scrollTo(0, (percent / 100) * max);
}

function keepPlace(page, label) {
  let restoring = false;
  let restoreToken = 0;
  let lastSaved = {
    page: bookState.page,
    label: bookState.label,
    percent: bookState.percent,
  };
  const save = () => {
    if (!isFrameVisible() || restoring) return Promise.resolve();
    const percent = scrollPercent();
    if (
      lastSaved.page === page
      && lastSaved.label === label
      && lastSaved.percent === percent
    ) {
      return Promise.resolve();
    }
    lastSaved = { page, label, percent };
    return saveBookState({ page, label, percent });
  };
  let timer = 0;
  const flush = () => {
    clearTimeout(timer);
    timer = 0;
    return save();
  };
  const restore = () => {
    const latest = host()?.settings?.();
    if (latest) bookState = { ...BOOK_DEFAULTS, ...latest };
    clearTimeout(timer);
    timer = 0;
    if (bookState.page !== page) return;
    const token = ++restoreToken;
    restoring = true;
    const apply = () => {
      if (token !== restoreToken) return;
      returnToPlace(bookState);
    };
    apply();
    requestAnimationFrame(() => {
      apply();
      requestAnimationFrame(() => {
        if (token !== restoreToken) return;
        apply();
        lastSaved = { page, label, percent: scrollPercent() };
        restoring = false;
      });
    });
  };
  window.addEventListener("scroll", () => {
    if (!isFrameVisible() || restoring) {
      clearTimeout(timer);
      timer = 0;
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(() => { timer = 0; save(); }, 300);
  }, { passive: true });
  host()?.registerFlush?.(flush);
  host()?.registerRestore?.(restore);
  window.addEventListener("pagehide", () => {
    flush();
    host()?.registerFlush?.(null);
    host()?.registerRestore?.(null);
  });
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin || event.data?.type !== "lapwing-book-jump") return;
    const hash = String(event.data.hash || "");
    if (!hash.startsWith("#")) return;
    const id = decodeURIComponent(hash.slice(1));
    const target = document.getElementById(id);
    if (!target) return;
    if (location.hash !== hash) {
      try { history.replaceState(null, "", hash); } catch { /* ignore */ }
    }
    const token = ++restoreToken;
    restoring = true;
    target.scrollIntoView();
    requestAnimationFrame(() => {
      if (token !== restoreToken) return;
      target.scrollIntoView();
      restoring = false;
      flush();
    });
  });
  if (bookState.page !== page || bookState.label !== label || location.hash) save();
}

// A bar button's popup (themes, zoom and width): picks inside keep it open,
// so choices can be tried in turn; a click on the page, the button again, or
// Escape closes it. Gives the function that opens (true) or closes (false) it.
function popover(toggle, panel, onOpen) {
  const isOpen = () => panel.classList.contains("is-open");
  const open = (on) => {
    panel.classList.toggle("is-open", on);
    toggle.setAttribute("aria-expanded", String(on));
    if (on) onOpen?.();
    document.dispatchEvent(new CustomEvent("lwb-bar-lock-change"));
  };
  toggle.addEventListener("click", () => open(!isOpen()));
  document.addEventListener("click", (event) => {
    if (isOpen() && !panel.contains(event.target) && !toggle.contains(event.target)) open(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isOpen()) open(false);
  });
  return open;
}

// Menu bar auto-hide: spatial hysteresis (tight top-edge reveal strip when
// hidden, generous keep-open zone when visible), deliberate dwell to avoid
// accidental triggers, and a 5s grace delay before hiding again.
const BAR_INITIAL_MS = 5000;
const BAR_SHOW_MS = 260;
const BAR_HIDE_MS = 5000;
const REVEAL_ZONE_PX = 24;
const KEEP_ZONE_PX = 64;
const BAR_FRESH_KEY = "lapwing-book-fresh-open";
const BAR_KEEP_KEY = "lapwing-book-bar-keep";

function wireMenuBarAutoHide(menu) {
  if (!menu) return;
  let showTimer = 0;
  let hideTimer = 0;
  let pointerNear = false;
  const isHidden = () => menu.classList.contains("bar-hidden");
  const hasKeyboardFocus = () => {
    try { return !!menu.querySelector(":focus-visible"); }
    catch { return false; }
  };
  const barLocked = () => (
    !!document.querySelector("#mdbook-theme-list.is-open, #lwb-reading.is-open, #mdbook-sidebar.peek, #lwb-toc-panel.peek")
    || hasKeyboardFocus()
  );
  const takeFlag = (key) => {
    try {
      const on = sessionStorage.getItem(key) === "1";
      if (on) sessionStorage.removeItem(key);
      return on;
    } catch { return false; }
  };

  const showBar = () => {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    showTimer = hideTimer = 0;
    menu.classList.remove("bar-hidden");
  };

  const scheduleHide = (ms = BAR_HIDE_MS) => {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    showTimer = 0;
    hideTimer = setTimeout(() => {
      hideTimer = 0;
      if (!pointerNear && !barLocked()) menu.classList.add("bar-hidden");
    }, ms);
  };

  const scheduleShow = () => {
    if (!isHidden() || showTimer) return;
    showTimer = setTimeout(() => {
      showTimer = 0;
      if (pointerNear) showBar();
    }, BAR_SHOW_MS);
  };

  const syncLocks = () => {
    queueMicrotask(() => {
      if (barLocked()) showBar();
      else if (!pointerNear && !isHidden() && !hideTimer) scheduleHide(BAR_HIDE_MS);
    });
  };

  document.addEventListener("pointermove", (event) => {
    if (event.pointerType && event.pointerType !== "mouse") return;
    const hidden = isHidden();
    const near = hidden
      ? (!event.buttons && event.clientY <= REVEAL_ZONE_PX)
      : (event.clientY <= KEEP_ZONE_PX || menu.contains(event.target));
    pointerNear = near;
    if (near) {
      clearTimeout(hideTimer);
      hideTimer = 0;
      if (hidden) scheduleShow();
    } else {
      clearTimeout(showTimer);
      showTimer = 0;
      if (!hidden && !hideTimer && !barLocked()) scheduleHide(BAR_HIDE_MS);
    }
  }, { passive: true });

  html.addEventListener("pointerleave", () => {
    pointerNear = false;
    clearTimeout(showTimer);
    showTimer = 0;
    if (!isHidden() && !barLocked()) scheduleHide(BAR_HIDE_MS);
  });

  menu.addEventListener("focusin", () => {
    if (hasKeyboardFocus()) showBar();
  });
  menu.addEventListener("focusout", syncLocks);
  document.addEventListener("lwb-bar-lock-change", syncLocks);

  window.addEventListener("message", (event) => {
    if (event.origin === location.origin && event.data?.type === "lapwing-book-shown") {
      showBar();
      scheduleHide(BAR_INITIAL_MS);
    }
  });

  menu.addEventListener("click", (event) => {
    if (event.target.closest("a.lwb-bar-nav[href]")) {
      try { sessionStorage.setItem(BAR_KEEP_KEY, "1"); } catch { /* private mode */ }
    }
  });

  document.addEventListener("click", syncLocks);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" || event.key === "[" || event.key === "]") syncLocks();
  });

  const fresh = takeFlag(BAR_FRESH_KEY) || (window.parent === window && !document.referrer.includes("/lapwing-book/"));
  const keep = takeFlag(BAR_KEEP_KEY);
  if (fresh) {
    scheduleHide(BAR_INITIAL_MS);
  } else if (keep) {
    scheduleHide(BAR_HIDE_MS);
  } else {
    menu.classList.add("bar-hidden");
  }
}

// Close: call the same-origin host directly (reliable on Linux WebKitGTK,
// macOS WKWebView, and Windows WebView2), with postMessage as fallback.
function wireCloseButton() {
  const close = document.getElementById("lwb-close");
  if (!close) return;
  if (window.parent === window) {
    close.hidden = true;
    return;
  }
  close.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      if (typeof window.parent?.lapwingBookHost?.close === "function") {
        window.parent.lapwingBookHost.close();
        return;
      }
    } catch { /* cross-origin or unavailable; fall through to postMessage */ }
    try {
      window.parent.postMessage({ type: "lapwing-book-close" }, location.origin || "*");
    } catch {
      window.parent.postMessage({ type: "lapwing-book-close" }, "*");
    }
  });
}

function wireChrome(nav) {
  wireReading();
  popover(document.getElementById("lwb-reading-toggle"), document.getElementById("lwb-reading"));

  wireChapters();

  // Themes.
  const popup = document.getElementById("mdbook-theme-list");
  const markSelected = () => {
    const chosen = bookState.theme || "auto";
    popup.querySelectorAll(".theme").forEach((button) => {
      const id = button.id.replace("mdbook-theme-", "");
      const value = id === "default_theme" ? "auto" : id;
      button.classList.toggle("theme-selected", value === chosen);
    });
  };
  const setTheme = (name) => {
    const stored = name === "default_theme" ? "auto" : name;
    applyThemeClass(stored);
    saveBookState({ theme: stored });
    markSelected();
  };
  popover(document.getElementById("mdbook-theme-toggle"), popup, markSelected);
  popup.addEventListener("click", (event) => {
    const button = event.target.closest(".theme");
    if (button) setTheme(button.id.replace("mdbook-theme-", ""));
  });

  // Menu bar border once the page scrolls; the title goes back to the top.
  const menu = document.getElementById("mdbook-menu-bar");
  const border = () => menu.classList.toggle("bordered", window.scrollY > 0);
  window.addEventListener("scroll", border, { passive: true });
  border();
  wireMenuBarAutoHide(menu);
  document.querySelector(".menu-title").addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));

  // Arrow keys change chapter. [ and ] are the chapters' and the page
  // contents' buttons; \ pins both, or unpins both when either is pinned.
  document.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    if (event.key === "[") chapters?.toggle();
    else if (event.key === "]") pageToc?.toggle();
    else if (event.key === "\\") {
      const open = !!chapters?.docked() || !!pageToc?.docked();
      chapters?.pin(!open);
      pageToc?.pin(!open);
    }
    else if (event.key === "ArrowLeft" && nav.prev) location.href = nav.prev.page;
    else if (event.key === "ArrowRight" && nav.next) location.href = nav.next.page;
  });

  // Links leaving the book open in the system browser, never in this frame.
  // Drill links (practice/9-right-v.txt) open that drill in FalcoType instead.
  document.addEventListener("click", (event) => {
    const a = event.target.closest("a[href]");
    if (!a || event.defaultPrevented) return;
    const drillFile = drillFileFromAnchor(a);
    if (drillFile) {
      event.preventDefault();
      openDrill(drillFile, a);
      return;
    }
    const url = new URL(a.getAttribute("href"), location.href);
    if (url.origin !== location.origin && /^(https?|mailto):$/.test(url.protocol)) {
      event.preventDefault();
      openExternal(url.href);
    }
  });
}

function showError(message) {
  const wrap = document.querySelector(".content-wrap");
  wrap.innerHTML = `<h1>Page not found</h1><p></p>`;
  wrap.querySelector("p").textContent = message;
  reveal();
}

async function main() {
  wireCloseButton();
  let summary;
  try {
    const response = await fetch("SUMMARY.md");
    if (!response.ok) throw new Error(`SUMMARY.md: ${response.status}`);
    summary = parseSummary(await response.text());
  } catch (err) {
    showError(`The book's files could not be read (${err.message}).`);
    return;
  }

  await loadBookState();
  applyThemeClass(bookState.theme);
  const name = pageName();
  const current = name ? summary.find((item) => item.page === name) : summary.find((item) => item.page);
  const mdFile = current ? current.md : name.replace(/\.html$/, ".md");
  paintSidebar(summary, current);
  const nav = paintNav(summary, current);
  wireChrome(nav);

  let source;
  try {
    const response = await fetch(mdFile);
    if (!response.ok) throw new Error(`${mdFile}: ${response.status}`);
    source = await response.text();
  } catch (err) {
    showError(`This page could not be loaded (${err.message}).`);
    return;
  }

  const boardPromise = defineBookDiagrams();
  const { html: content, headings } = renderMarkdown(source, { link: mdLink });
  const wrap = document.querySelector(".content-wrap");
  wrap.innerHTML = content;
  // highlight.js marks every code element; the book's custom.css colors it.
  wrap.querySelectorAll("code").forEach((code) => code.classList.add("hljs"));
  const h1 = headings.find((h) => h.level === 1);
  document.title = h1 ? `${h1.text} - Lapwing for Beginners` : "Lapwing for Beginners";
  const page = current?.page || name;

  wirePageToc();
  // Still hidden (book-loading) but laid out: the page opens at its place.
  await Promise.all([document.fonts.ready, diagramsReady(wrap, boardPromise)]);
  if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  else if (bookState.page === page) returnToPlace(bookState);
  keepPlace(page, h1 ? h1.text.split(":")[0].trim() : "");
  reveal();
}

main();
