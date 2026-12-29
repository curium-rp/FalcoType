/**
 * Keyboard shortcuts.
 *
 * Explicit dependencies (received via initShortcuts, original names):
 *   closeSidebarMiniPopups
 */
import { closeAllDrawers } from "./core/ui.js";
import { hasBlockingOverlay, isElementVisible, isTextInputElement } from "./core/overlays.js";
import { closeModelManagerModal } from "./reader/downloader.js";
import { closeCurriculumModal, toggleCurriculumModal } from "./practice/curriculum.js";
import { restartCurrentLesson, canResetCurrentLesson } from "./practice/lesson-nav.js";
import { closePracticeBars } from "./practice/practice-bars.js";
import { isMistakeDrillActive, returnFromMistakeDrill } from "./practice/practice.js";
import { isSettingsPaletteOpen, openSettingsPalette, toggleSettingsPalette } from "./settings/command-palette.js";

function isTypingRunActive() {
  if (document.body.classList.contains("book-practice-mode")) {
    const barTyping = !!document.getElementById("bookPracticeBars")?.classList.contains("is-typing");
    const runTicking = !!document.getElementById("bookPracticeInput")?.bookTypingController?.runActive;
    return barTyping || runTicking;
  }
  return !!document.getElementById("practiceBars")?.classList.contains("is-typing");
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
  if (target?.id !== "bookPracticeInput" && isTextInputElement(target)) return restart;
  if (hasBlockingOverlay({ includeMenus: true })) return restart;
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
  if (target?.id !== "practiceInput" && isTextInputElement(target)) return false;
  if (hasBlockingOverlay({ includeMenus: true })) return false;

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

  document.addEventListener("settings-palette-open", () => {
    if (typeof closePracticeBars === "function") closePracticeBars();
    document.dispatchEvent(new CustomEvent("book-bars-close"));
    closeSidebarMiniPopups();
  });

  window.addEventListener("keydown", (e) => {
    // Ctrl+Shift+P / Cmd+Shift+P: Toggle Settings Search Palette anytime.
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "p") {
      e.preventDefault();
      e.stopPropagation();
      toggleSettingsPalette();
      return;
    }

    // Bare Tab on the typing stage opens Settings Search when idle/paused/finished.
    // While actively mid-run, Tab is swallowed on the typing input so pinky slips next to Q
    // (in-app QWERTY steno) neither interrupt the run nor tab focus away from typing.
    if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.defaultPrevented && !isSettingsPaletteOpen()) {
      const onStage = document.body.classList.contains("practice-mode");
      const target = e.target;
      const inOtherField = target && !["practiceInput", "bookPracticeInput"].includes(target.id) && isTextInputElement(target);
      if (onStage && !inOtherField && !hasBlockingOverlay({ includeMenus: true, includeResults: true })) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat && !isTypingRunActive()) openSettingsPalette();
        return;
      }
    }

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
        const histInput = document.getElementById("historyLesson");
        if (histInput) {
          histInput.focus();
          histInput.select();
        }
        return;
      }
    }

    if (e.key !== "Escape" || e.defaultPrevented) return;
    const enginePopup = document.getElementById("engineStatusPopup");
    const kokoroPopup = document.getElementById("kokoroDownloadPopup");
    const curriculumModal = document.getElementById("curriculumModal");
    const tocModal = document.getElementById("tocModal");
    const modelModal = document.getElementById("modelManagerModal");
    const openDrawers = [...document.querySelectorAll(".voice-settings-drawer.open")];
    const handled = [enginePopup, kokoroPopup, curriculumModal, tocModal, modelModal, ...openDrawers].filter(Boolean);
    if (hasBlockingOverlay({ exclude: handled, includeMenus: true, includeStageViews: false })) return;
    if ([enginePopup, kokoroPopup].some(isElementVisible)) {
      e.preventDefault();
      closeSidebarMiniPopups();
      return;
    }
    if (isElementVisible(curriculumModal)) {
      e.preventDefault();
      closeCurriculumModal();
      return;
    }
    if (isElementVisible(tocModal)) {
      e.preventDefault();
      tocModal.classList.add("hidden");
      return;
    }
    if (isElementVisible(modelModal)) {
      e.preventDefault();
      closeModelManagerModal();
      return;
    }
    if (openDrawers.some(isElementVisible)) {
      e.preventDefault();
      closeAllDrawers();
      return;
    }
    if (hasBlockingOverlay({ includeMenus: true })) return;
    if (typeof closePracticeBars === "function" && closePracticeBars()) {
      e.preventDefault();
    }
  });
}
