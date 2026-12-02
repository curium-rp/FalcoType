// The app sidebar. Docked, it takes layout space; collapsed, it takes none.
// In Practice a collapsed sidebar can also peek: hovering the topbar toggle
// floats it over the page, so the text and its margins never move. Clicking
// the toggle while it peeks docks it. Book has no peek: its sidebar opens by
// click only (and already floats there).
// The pin is Practice's sidebar choice (practice.display.sidebar): pinned
// ("show") keeps it open; unpinned ("auto") hides it as a run opens.
import { state } from "../core/state.js";
import { getZone, saveZone } from "../core/settings-zones.js";
import { closeTypoMenu, applyReaderTypography } from "../settings/typography.js";
import { requestGeometrySync } from "../settings/reader-layout.js";

const PEEK_OPEN_MS = 150;   // hover intent, so passing over the icon does nothing
const PEEK_CLOSE_MS = 300;  // grace for the trip between the icon and the panel
const PEEK_OUT_MS = 240;    // fallback for the slide-out's animationend

// Where the pointer may be while the peek stays open: the panel, its toggle,
// and the boxes the panel opens outside itself.
const PEEK_ZONE = "#appSidebar, #topbarSidebarToggle, #typoFloatMenu, #studyModeDrawer, #settingHelpPopup, #curriculumLessonMenu, .sidebar-mini-popup";
// While one of these is open, the peek waits for it instead of closing.
const PEEK_LOCKS = "#typoFloatMenu.open, #studyModeDrawer:not(.hidden), #curriculumLessonMenu:not(.hidden), .sidebar-mini-popup:not(.hidden)";

let sidebar = null;
let openWidth = "320px";
let animTimer = null;

const root = () => document.documentElement;
const bookMode = () => document.body.classList.contains("book-practice-mode");
const lapwingBookOpen = () => document.body.classList.contains("lapwing-book-open");
const practiceMode = () => document.body.classList.contains("practice-mode");

export function isSidebarDocked() {
  return !!sidebar && !sidebar.classList.contains("collapsed");
}

export function isSidebarPeeking() {
  return !!sidebar?.classList.contains("peek");
}

export function closeSidebarMiniPopups() {
  document.getElementById("engineStatusPopup")?.classList.add("hidden");
  document.getElementById("kokoroDownloadPopup")?.classList.add("hidden");
}

export function toggleSidebarMiniPopup(popup) {
  if (!popup) return;
  const willOpen = popup.classList.contains("hidden");
  closeSidebarMiniPopups();
  if (willOpen) popup.classList.remove("hidden");
}

function focusTypingInput() {
  if (!practiceMode() || lapwingBookOpen()) return;
  document.getElementById(state.bookPractice ? "bookPracticeInput" : "practiceInput")?.focus({ preventScroll: true });
}

// A class change that must not run the width transition.
function withoutTransition(change) {
  sidebar.style.transition = "none";
  change();
  void sidebar.offsetWidth;
  sidebar.style.transition = "";
}

function finishAnim() {
  if (!sidebar.classList.contains("animating")) return;
  clearTimeout(animTimer);
  sidebar.classList.remove("animating");
  applyReaderTypography();
}

function settleLayout() {
  requestGeometrySync();
  applyReaderTypography();
}

// Docks (opens in the layout) or collapses the sidebar. A peeking sidebar
// docks in place, without the slide.
export function setSidebarDocked(docked) {
  if (!sidebar) return;
  if (docked && isSidebarPeeking()) { pinPeek(); return; }
  if (!docked && isSidebarPeeking()) { endPeek(true); return; }
  if (docked === isSidebarDocked()) return;
  endPeek(true);
  if (!docked && !sidebar.classList.contains("animating")) {
    openWidth = getComputedStyle(sidebar).width;
    root().style.setProperty("--sidebar-open-width", openWidth);
  }
  closeSidebarMiniPopups();
  sidebar.classList.add("animating");
  clearTimeout(animTimer);
  animTimer = setTimeout(finishAnim, 350);
  sidebar.classList.toggle("collapsed", !docked);
  sidebar.inert = !docked;
  root().style.setProperty("--sidebar-width", docked ? openWidth : "0px");
  requestGeometrySync();
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) finishAnim();
  if (!docked) closeTypoMenu();
  focusTypingInput();
}

// Boot only. The markup starts collapsed, so a launch that hides the sidebar
// never lays it out; this opens it at once while transitions are still off.
export function startSidebarDocked() {
  if (!sidebar) return;
  sidebar.classList.remove("collapsed");
  sidebar.inert = false;
  root().style.setProperty("--sidebar-width", openWidth);
  void sidebar.offsetWidth;
}

export function toggleSidebar() {
  setSidebarDocked(!isSidebarDocked());
}

// ---- Peek -----------------------------------------------------------------

let openTimer = null;
let closeTimer = null;
let outTimer = null;
// After a click on the toggle, hover does nothing until the pointer leaves it.
let hoverSuppressed = false;

function canPeek() {
  return !!sidebar
    && practiceMode()
    && !bookMode()
    && !lapwingBookOpen()
    && !isSidebarDocked()
    && !sidebar.classList.contains("animating")
    && !shown(".menubar-item.open, [id$=\"Modal\"], .voice-settings-drawer.open");
}

// Any match that is really up: laid out, visible, and taking the pointer
// (some closed modals stay laid out at opacity 0 with no pointer events).
function shown(selector) {
  return [...document.querySelectorAll(selector)].some(node => {
    if (!node.getClientRects().length) return false;
    const style = getComputedStyle(node);
    return style.visibility !== "hidden" && style.pointerEvents !== "none" && Number(style.opacity) > 0;
  });
}

const peekLocked = () => !!document.querySelector(PEEK_LOCKS);
const inPeekZone = target => !!target?.closest?.(PEEK_ZONE);

function cancelTimers() {
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  openTimer = closeTimer = null;
}

function startPeek() {
  openTimer = null;
  if (!canPeek() || isSidebarPeeking()) return;
  clearTimeout(outTimer);
  sidebar.classList.remove("peek-out", "peek-steady");
  sidebar.classList.add("peek");
  sidebar.inert = false;
}

// Closes the peek: with the slide-out, or at once.
function endPeek(instant = false) {
  cancelTimers();
  if (!sidebar) return;
  if (!isSidebarPeeking()) {
    if (instant && sidebar.classList.contains("peek-out")) withoutTransition(() => sidebar.classList.remove("peek-out"));
    return;
  }
  closeSidebarMiniPopups();
  closeTypoMenu();
  sidebar.inert = true;
  // Focus left inside the panel would sit in an inert, hidden subtree.
  if (sidebar.contains(document.activeElement)) focusTypingInput();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (instant || reduced) {
    withoutTransition(() => sidebar.classList.remove("peek", "peek-out", "peek-steady"));
    return;
  }
  sidebar.classList.remove("peek-steady");
  sidebar.classList.replace("peek", "peek-out");
  clearTimeout(outTimer);
  outTimer = setTimeout(finishPeekOut, PEEK_OUT_MS);
}

function finishPeekOut() {
  clearTimeout(outTimer);
  if (sidebar.classList.contains("peek-out")) withoutTransition(() => sidebar.classList.remove("peek-out"));
}

// The floating panel becomes the docked sidebar; the page moves once.
function pinPeek() {
  cancelTimers();
  withoutTransition(() => {
    sidebar.classList.remove("peek", "peek-out", "peek-steady", "collapsed");
    root().style.setProperty("--sidebar-width", openWidth);
  });
  sidebar.inert = false;
  settleLayout();
  focusTypingInput();
}

function scheduleClose() {
  if (closeTimer || !isSidebarPeeking()) return;
  closeTimer = setTimeout(() => {
    closeTimer = null;
    // A box opened from the panel keeps it; the next move outside retries.
    if (!peekLocked()) endPeek();
  }, PEEK_CLOSE_MS);
}

function wirePeek(toggle) {
  toggle.addEventListener("pointerenter", event => {
    if (event.pointerType !== "mouse" || hoverSuppressed || isSidebarPeeking()) return;
    clearTimeout(openTimer);
    if (canPeek()) openTimer = setTimeout(startPeek, PEEK_OPEN_MS);
  });
  toggle.addEventListener("pointerleave", event => {
    hoverSuppressed = false;
    clearTimeout(openTimer);
    openTimer = null;
    if (isSidebarPeeking() && !event.buttons && !inPeekZone(event.relatedTarget)) scheduleClose();
  });
  sidebar.addEventListener("pointerleave", event => {
    if (!isSidebarPeeking() || event.buttons) return;
    if (!inPeekZone(event.relatedTarget)) scheduleClose();
  });
  document.addEventListener("pointermove", event => {
    if (!isSidebarPeeking() || event.pointerType !== "mouse") return;
    // A press that began inside (a drag, a scrollbar) keeps the panel.
    if (event.buttons) return;
    if (inPeekZone(event.target)) {
      clearTimeout(closeTimer);
      closeTimer = null;
    } else scheduleClose();
  }, { passive: true });
  root().addEventListener("pointerleave", () => scheduleClose());
  window.addEventListener("blur", () => endPeek(true));
  // Esc closes the peek before Practice hears it; typing elsewhere closes it too.
  window.addEventListener("keydown", event => {
    if (!isSidebarPeeking()) return;
    if (event.key === "Escape") {
      if (peekLocked()) return;
      event.preventDefault();
      event.stopPropagation();
      endPeek();
      return;
    }
    if (!inPeekZone(event.target)) endPeek();
  }, true);
  sidebar.addEventListener("animationend", event => {
    if (event.target === sidebar && sidebar.classList.contains("peek-out")) finishPeekOut();
  });
  document.addEventListener("practice-lesson-change", () => endPeek());
  document.addEventListener("book-practice-change", () => { endPeek(true); hoverSuppressed = false; });
}

// The docked sidebar turns into a peek where it stands: the page takes the
// space back, and the panel hides once the pointer leaves it.
function dockedToPeek() {
  if (!isSidebarDocked()) return;
  openWidth = getComputedStyle(sidebar).width;
  root().style.setProperty("--sidebar-open-width", openWidth);
  withoutTransition(() => {
    sidebar.classList.add("collapsed", "peek", "peek-steady");
    root().style.setProperty("--sidebar-width", "0px");
  });
  settleLayout();
}

// ---- Pin ------------------------------------------------------------------

const pinned = () => getZone("practice.display").sidebar === "show";

export function isSidebarPinned() {
  return pinned();
}

function paintPin(btn) {
  const on = pinned();
  btn.setAttribute("aria-pressed", String(on));
  btn.title = on ? "Unpin: hide the sidebar while practicing" : "Pin: keep the sidebar open";
  btn.setAttribute("aria-label", btn.title);
}

function wirePin(btn) {
  paintPin(btn);
  document.addEventListener("settings-change", event => {
    if (event.detail.zone === "practice.display") paintPin(btn);
  });
  btn.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    btn.blur();
    const pin = !pinned();
    saveZone("practice.display", { sidebar: pin ? "show" : "auto" })
      .catch(error => console.warn("[Sidebar] Pin not saved.", error));
    paintPin(btn);
    // Pinning a peek docks it; unpinning a docked sidebar lets it go.
    if (pin && isSidebarPeeking()) pinPeek();
    else if (!pin && practiceMode() && !bookMode() && !lapwingBookOpen()) dockedToPeek();
    else focusTypingInput();
  });
}

// The topbar toggle: docks a peeking panel, otherwise toggles.
export function clickSidebarToggle() {
  hoverSuppressed = true;
  if (isSidebarPeeking()) pinPeek();
  else toggleSidebar();
}

export function initSidebar() {
  sidebar = document.getElementById("appSidebar");
  const collapseBtn = document.getElementById("sidebarCollapseBtn");
  if (!sidebar) return;
  openWidth = sidebar.classList.contains("collapsed")
    ? getComputedStyle(root()).getPropertyValue("--sidebar-open-width").trim() || "320px"
    : getComputedStyle(sidebar).width;
  root().style.setProperty("--sidebar-open-width", openWidth);
  sidebar.addEventListener("transitionend", event => {
    if (event.target === sidebar && event.propertyName === "width") finishAnim();
  });
  if (collapseBtn) {
    // Inside a peeking panel this closes the peek; docked, it collapses.
    collapseBtn.onclick = () => {
      collapseBtn.blur();
      if (isSidebarPeeking()) { endPeek(); focusTypingInput(); }
      else toggleSidebar();
    };
    collapseBtn.addEventListener("keydown", event => {
      if (event.key === " " || event.key === "Spacebar" || event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        collapseBtn.blur();
        focusTypingInput();
      }
    });
  }
  const toggle = document.getElementById("topbarSidebarToggle");
  if (toggle) wirePeek(toggle);
  const pin = document.getElementById("sidebarPinBtn");
  if (pin) wirePin(pin);
}
