// Single source of truth for UI overlays, modal/menu stacking, stage focus,
// and typing input ownership across Practice, Book, Shell, Settings, Keyboard,
// History, Steno Engine, and Shortcuts. Zero external imports so every layer
// can share the exact same predicates without circular dependencies.

export const TEXT_INPUT_SELECTOR =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

// Floating modals, drawers, dialogs, and popups that sit above both the typing
// stage and stage-replacing views (#customLessonPage, #lapwingBookView). Keep
// selectors compatible with test/fixtures/fake-dom.mjs (no >, +, ~ combinators).
export const BLOCKING_OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[aria-modal="true"]',
  '[id$="Modal"]',
  '.voice-settings-drawer.open',
  '.study-mode-drawer:not(.hidden)',
  '#settingHelpPopup',
  '.sidebar-mini-popup',
  '#kokoroDownloadPopup',
  '#paperTapeQuickSettings',
  '#settingsPalette',
  '#dictionaryArrangePanel',
].join(", ");

// Full-stage views inside the content area that replace typing but sit below
// floating modals, drawers, and topbar menus.
export const STAGE_VIEW_SELECTOR = "#customLessonPage, #lapwingBookView";

// Dropdown menus and popovers that dismiss on Escape before underlying layers.
export const MENU_OVERLAY_SELECTOR = [
  '[role="menu"]',
  '.menubar-item.open',
  '#typoFloatMenu.open',
  '#settingsMenuTrigger.open',
  '.book-result-title:not([hidden])[open]',
].join(", ");

// Stage-level result panels (Book and English text runs).
export const RESULT_OVERLAY_SELECTOR =
  '#bookPracticeResult:not([hidden]), #englishResult:not([hidden])';

// Panels used while watching the lesson text: the out-of-focus blur notice
// stays down while one of these is open so the text remains sharp.
export const WATCH_PANEL_SELECTOR = [
  '.menubar-item.open',
  '#settingsMenuTrigger.open',
  '#typoFloatMenu.open',
  '.voice-settings-drawer.open',
  '#studyModeDrawer',
  '#paperTapeQuickSettings',
  '#settingsPalette:not([hidden])',
].join(", ");

// Covering overlays that hide or replace the typing stage so the out-of-focus
// notice never appears behind them.
export const STAGE_COVER_SELECTOR = [
  '[aria-modal="true"]',
  '#curriculumModal',
  '#tocModal',
  '#customLessonPage',
  '#lapwingBookView',
].join(", ");

// Containers whose buttons must always keep native Space/Enter activation.
const OVERLAY_CONTAINER_SELECTOR = [
  '[role="dialog"]',
  '[role="menu"]',
  '[aria-modal="true"]',
  '[id$="Modal"]',
  '.voice-settings-drawer',
  '.study-mode-drawer',
  '#customLessonPage',
  '#settingHelpPopup',
  '.sidebar-mini-popup',
  '#kokoroDownloadPopup',
  '#paperTapeQuickSettings',
  '#settingsPalette',
  '#dictionaryArrangePanel',
  '#lapwingBookView',
  '.menubar-item.open',
  '#typoFloatMenu',
  '#bookPracticeResult',
  '#englishResult',
  '.book-result-title',
  '.strip-group.is-open',
].join(", ");

function isOwnElementHidden(node) {
  if (!node || node.hidden || node.inert) return true;
  if (node.classList?.contains?.("hidden")) return true;
  if (node.getAttribute?.("aria-hidden") === "true") return true;
  if (node.style?.display === "none" || node.style?.visibility === "hidden") return true;
  if (node.classList?.contains?.("menubar-dropdown")) {
    const item = node.closest?.(".menubar-item");
    if (item && !item.classList?.contains?.("open")) return true;
  } else if (node.classList?.contains?.("typo-float-menu")) {
    if (!node.classList.contains("open")) return true;
  }
  if (node.classList?.contains?.("voice-settings-drawer") && !node.classList.contains("open")) {
    return true;
  }
  if (node.classList?.contains?.("strip-group") && !node.classList.contains("is-open")) {
    return true;
  }
  return false;
}

export function isElementVisible(node) {
  if (!node) return false;
  for (let cur = node; cur && (cur.nodeType == null || cur.nodeType === 1); cur = cur.parentElement) {
    if (isOwnElementHidden(cur)) return false;
  }
  if (typeof node.getClientRects === "function" && node.getClientRects().length === 0) return false;
  if (typeof globalThis.getComputedStyle === "function") {
    const style = globalThis.getComputedStyle(node);
    if (style?.display === "none" || style?.visibility === "hidden") return false;
  }
  return true;
}

export function isTextInputElement(node) {
  if (!node) return false;
  const el = node.nodeType === 1 ? node : node.parentElement;
  if (!el) return false;
  if (el.isContentEditable) return true;
  return typeof el.closest === "function" ? !!el.closest(TEXT_INPUT_SELECTOR) : false;
}

function isExcluded(node, exclude) {
  if (!exclude) return false;
  if (Array.isArray(exclude)) return exclude.some((item) => item && (node === item || item.contains?.(node)));
  return node === exclude || !!exclude.contains?.(node);
}

/**
 * True when any blocking modal, drawer, popup (and optionally open menu or
 * Book/English result panel) is currently visible on screen.
 */
export function hasBlockingOverlay({ exclude = null, includeMenus = false, includeResults = false, includeStageViews = true } = {}) {
  if (typeof document === "undefined" || !document) return false;
  if (includeStageViews) {
    const lapwing = typeof document.getElementById === "function" ? document.getElementById("lapwingBookView") : null;
    if (document.body?.classList?.contains?.("lapwing-book-open") && (!lapwing || !isExcluded(lapwing, exclude))) {
      return true;
    }
  }
  const practiceResult = typeof document.getElementById === "function" ? document.getElementById("practiceResultModal") : null;
  if (document.body?.classList?.contains?.("practice-result-open") && (!practiceResult || !isExcluded(practiceResult, exclude))) {
    return true;
  }
  if (typeof document.querySelectorAll !== "function") return false;
  const selectors = [BLOCKING_OVERLAY_SELECTOR];
  if (includeStageViews) selectors.push(STAGE_VIEW_SELECTOR);
  if (includeMenus) selectors.push(MENU_OVERLAY_SELECTOR);
  if (includeResults) selectors.push(RESULT_OVERLAY_SELECTOR);
  for (const node of document.querySelectorAll(selectors.join(", "))) {
    if (isExcluded(node, exclude)) continue;
    if (isElementVisible(node)) return true;
  }
  return false;
}

/** True when a watch-friendly panel (topbar menu, settings drawer, palette) is visible. */
export function hasWatchPanelOpen() {
  if (typeof document?.querySelectorAll !== "function") return false;
  for (const node of document.querySelectorAll(WATCH_PANEL_SELECTOR)) {
    if (isElementVisible(node)) return true;
  }
  return false;
}

/** True when a full covering modal/view is hiding the typing stage. */
export function hasStageCoverOpen() {
  if (typeof document === "undefined" || !document) return false;
  if (document.body?.classList?.contains?.("lapwing-book-open")) return true;
  if (document.body?.classList?.contains?.("practice-result-open")) return true;
  if (typeof document.querySelectorAll !== "function") return false;
  for (const node of document.querySelectorAll(STAGE_COVER_SELECTOR)) {
    if (isElementVisible(node)) return true;
  }
  return false;
}

/**
 * True when the given typing textarea (Practice or Book) currently owns live
 * keyboard/hardware/Plover input: window is active, focus is not in another
 * text editor, and no overlay or menu is open above the stage.
 */
export function typingOwnsInput(inputEl, windowActive = true) {
  if (!windowActive) return false;
  const focused = document.activeElement;
  if (focused && focused !== inputEl && isTextInputElement(focused)) return false;
  return !hasBlockingOverlay({ includeMenus: true });
}

/**
 * Focus the active Practice or Book typing textarea if the typing stage is live
 * and unobstructed (never steals focus behind modals, menus, results, or
 * Lapwing Book).
 */
export function focusTypingInput({ force = false } = {}) {
  if (!document.body?.classList?.contains?.("practice-mode")) return false;
  if (!force && hasBlockingOverlay({ includeMenus: true, includeResults: true })) return false;
  const id = document.body.classList.contains("book-practice-mode") ? "bookPracticeInput" : "practiceInput";
  const input = document.getElementById(id);
  if (!input || input.disabled || input.readOnly) return false;
  input.focus({ preventScroll: true });
  return true;
}

/**
 * True only when Space/Enter on a focused bare stage-chrome <button> (such as
 * a sidebar/topbar/transport button left focused after a mouse click) should
 * redirect back to the live typing input instead of clicking the button.
 * Buttons inside any modal, drawer, menu, palette, or result stay keyboard-activatable.
 */
export function shouldGuardStageButtonKey(event) {
  if (!document.body?.classList?.contains?.("practice-mode")) return false;
  if (event.key !== " " && event.key !== "Spacebar" && event.key !== "Enter") return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  const active = document.activeElement;
  if (!active || active.tagName !== "BUTTON") return false;
  if (active.closest?.(OVERLAY_CONTAINER_SELECTOR)) return false;
  if (hasBlockingOverlay({ includeMenus: true, includeResults: true })) return false;
  const id = document.body.classList.contains("book-practice-mode") ? "bookPracticeInput" : "practiceInput";
  const input = document.getElementById(id);
  return !!input && !input.disabled && !input.readOnly;
}
