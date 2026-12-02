/**
 * Keyboard shortcuts.
 *
 * Explicit dependencies (received via initShortcuts, original names):
 *   closeSidebarMiniPopups
 */
import { closeAllDrawers } from "./core/ui.js";
import { closeModelManagerModal } from "./reader/downloader.js";
import { closeCurriculumModal, toggleCurriculumModal } from "./practice/curriculum.js";
import { restartCurrentLesson, canResetCurrentLesson } from "./practice/lesson-nav.js";
import { closePracticeBars } from "./practice/practice-bars.js";
import { isMistakeDrillActive, returnFromMistakeDrill } from "./practice/practice.js";

function overlayOpen(extra = "") {
  const overlays = document.querySelectorAll(`[role="dialog"]:not([aria-hidden="true"]), [role="menu"]:not([aria-hidden="true"]), .voice-settings-drawer.open, #curriculumModal, #tocModal, #customLessonPage, #modelManagerModal, #settingHelpPopup${extra}`);
  return Array.from(overlays).some(node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden");
}

// A finished Book result owns its own keys before this listener hears them.
export function handleBookShortcut(event) {
  if (!document.body.classList.contains("book-practice-mode")) return false;
  const ctrl = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
  const key = event.key.toLowerCase();
  const escape = event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
  const restart = ctrl && key === "r", pause = ctrl && key === "p", stop = ctrl && event.key === "Enter";
  if (!escape && !restart && !pause && !stop) return false;
  // Never reload the page under a running book, whoever owns the key.
  if (restart) event.preventDefault();
  if (escape && event.defaultPrevented) return false;
  if (escape && document.querySelector("#bookPracticeBars .strip-group.is-open")) {
    document.dispatchEvent(new CustomEvent("book-bars-close"));
    event.preventDefault();
    return true;
  }
  const target = event.target;
  if (target?.id !== "bookPracticeInput" && (target?.matches?.("input, textarea, select") || target?.isContentEditable)) return restart;
  // As Book's own input check, and mini popups keep Esc for closing themselves.
  if (overlayOpen(', [id$="Modal"], .study-mode-drawer, .sidebar-mini-popup')) return restart;
  const controller = document.getElementById("bookPracticeInput")?.bookTypingController;
  if (!controller) return restart;
  if (event.repeat) { event.preventDefault(); return true; }
  const handled = escape ? controller.resetRun() : restart ? controller.resetRun("run_start") : pause ? controller.togglePause() : controller.stopRun();
  if (handled || !escape) event.preventDefault();
  return handled || !escape;
}

export function handlePracticeResetShortcut(event) {
  if (document.body.classList.contains("book-practice-mode")) return false;
  const reset = event.key === "Escape" || ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "r");
  if (!reset || event.defaultPrevented || !document.body.classList.contains("practice-mode")) return false;
  const target = event.target;
  if (target?.id !== "practiceInput" && (target?.matches?.("input, textarea, select") || target?.isContentEditable)) return false;
  if (overlayOpen()) return false;

  if (event.key === "Escape") {
    if (typeof closePracticeBars === "function" && closePracticeBars()) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    if (typeof isMistakeDrillActive === "function" && isMistakeDrillActive()) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) returnFromMistakeDrill();
      return true;
    }
    if (!canResetCurrentLesson()) return false;
  }

  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) restartCurrentLesson();
  return true;
}

export function initShortcuts({ closeSidebarMiniPopups }) {
  // Suppress default webview mouse back (button 3) and forward (button 4) navigation
  const suppressMouseNav = (e) => {
    if (e.button === 3 || e.button === 4) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  window.addEventListener("pointerdown", suppressMouseNav, true);
  window.addEventListener("pointerup", suppressMouseNav, true);
  window.addEventListener("mousedown", suppressMouseNav, true);
  window.addEventListener("mouseup", suppressMouseNav, true);
  window.addEventListener("click", suppressMouseNav, true);
  window.addEventListener("auxclick", suppressMouseNav, true);

  // Suppress browser Ctrl + mousewheel zoom (preserve native font scaling instead)
  window.addEventListener("wheel", (e) => {
    if (e.ctrlKey) {
      e.preventDefault();
    }
  }, { passive: false });

  window.addEventListener("keydown", (e) => {
    if (handleBookShortcut(e) || handlePracticeResetShortcut(e)) return;
    // Suppress browser history back / forward shortcut keys
    if (
      e.key === "BrowserBack" ||
      e.key === "BrowserForward" ||
      (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight"))
    ) {
      e.preventDefault();
      return;
    }

    // Suppress browser default actions:
    // Ctrl+P: Print dialog
    // Ctrl+S: Save webpage as HTML
    // Ctrl+O: Browser open file dialog
    // Ctrl+U: View HTML source
    // Ctrl+G: Browser find next match
    // Ctrl+T: New browser tab
    // Ctrl+N: New browser window
    // Ctrl+D: Add browser bookmark
    // Ctrl+J: Browser downloads panel
    const blockedCtrlKeys = ["p", "s", "o", "u", "g", "t", "n", "d", "j"];
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && blockedCtrlKeys.includes(e.key.toLowerCase())) {
      e.preventDefault();
      return;
    }

    // Suppress browser viewport zoom (Ctrl +, Ctrl -, Ctrl 0) - app uses native typography controls
    if ((e.ctrlKey || e.metaKey) && ["+", "-", "=", "_", "0"].includes(e.key)) {
      e.preventDefault();
      return;
    }

    // Suppress unwanted browser/system function keys:
    // F1: Windows / Edge help webpage
    // F3: Browser search next
    // F7: "Turn on Caret Browsing?" modal
    if (["F1", "F3", "F7"].includes(e.key)) {
      e.preventDefault();
      return;
    }

    // Suppress Shift+F3 (Browser search prev) and Alt+Home (Browser homepage)
    if ((e.shiftKey && e.key === "F3") || (e.altKey && e.key === "Home")) {
      e.preventDefault();
      return;
    }

    // Ctrl+Shift+L: Toggle Curriculum Manager
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "l") {
      e.preventDefault();
      toggleCurriculumModal();
      return;
    }

    // Ctrl+Shift+H: Toggle History
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "h") {
      e.preventDefault();
      const histModal = document.getElementById("historyModal");
      if (histModal && !histModal.classList.contains("hidden")) {
        if (typeof window.closeHistoryUI === "function") window.closeHistoryUI();
      } else {
        if (typeof window.openHistoryUI === "function") window.openHistoryUI();
      }
      return;
    }

    // Ctrl+F / Cmd+F: Search History
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "f") {
      const histModal = document.getElementById("historyModal");
      if (histModal && !histModal.classList.contains("hidden")) {
        e.preventDefault();
        const histInput = document.getElementById("historySearchInput");
        if (histInput) {
          histInput.focus();
          histInput.select();
        }
        return;
      }
    }

    if (e.key !== "Escape") return;
    if (typeof closePracticeBars === "function" && closePracticeBars()) {
      e.preventDefault();
      return;
    }
    const curriculumModal = document.getElementById("curriculumModal");
    if (curriculumModal && !curriculumModal.classList.contains("hidden")) {
      e.preventDefault();
      closeCurriculumModal();
      return;
    }
    closeSidebarMiniPopups();
    closeModelManagerModal();
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.isContentEditable) return;
    e.preventDefault();
    document.getElementById("tocModal")?.classList.add("hidden");
    closeAllDrawers();
  });
}
