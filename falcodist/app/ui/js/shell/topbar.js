//Topbar for Ui/GUi near the topbar or used full screen in apps, add 32px in the top to avoid overlap

import { THEME_LIST, getCurrentThemeId, setTheme, previewTheme, endThemePreview } from "../core/themes.js";
import { fetchJSON } from "../core/api.js";
import { openTypoMenu, closeTypoMenu, setMarginEditingMode } from "../settings/typography.js";
import { openHistoryUI } from "../history/history.js";
import { toggleHistorySettings } from "../history/history-settings.js";
import { initPracticeModeSwitch } from "../practice/practice-mode-switch.js";
import { getZone, saveZone } from "../core/settings-zones.js";
import { focusTypingInput, hasBlockingOverlay } from "../core/overlays.js";
import { clickSidebarToggle } from "./sidebar.js";
import { ALTERNATIVE_STROKE_CHOICES } from "../steno-app/alt-strokes-menu.js";
import { CURRENT_STROKE_CHOICES } from "../steno-app/steno-board.js";
import { toggleSettingsPalette } from "../settings/command-palette.js";
import { openModelManagerModal } from "../reader/downloader.js";

function nativeApi() {
  return window.pywebview?.api || null;
}

let hoverSwitchTimer = null;

function scheduleMenuSwitch(fn, delay = 80) {
  cancelMenuSwitch();
  hoverSwitchTimer = setTimeout(() => {
    hoverSwitchTimer = null;
    fn();
  }, delay);
}

function cancelMenuSwitch() {
  if (hoverSwitchTimer) {
    clearTimeout(hoverSwitchTimer);
    hoverSwitchTimer = null;
  }
}

function closeTocDrawer() {
  const tocModal = document.getElementById("tocModal");
  if (tocModal && !tocModal.classList.contains("hidden")) {
    tocModal.classList.add("hidden");
  }
}

function isSettingsOpen() {
  const trigger = document.getElementById("settingsMenuTrigger");
  const typoMenu = document.getElementById("typoFloatMenu");
  return !!(trigger?.classList.contains("open") || typoMenu?.classList.contains("open"));
}

function closeAllMenus() {
  cancelMenuSwitch();
  stopThemePreview();
  closeFlyout();
  document.querySelectorAll(".menubar-item.open").forEach((el) => {
    el.classList.remove("open");
    el.querySelector('[aria-expanded]')?.setAttribute("aria-expanded", "false");
  });
  document.getElementById("settingsMenuTrigger")?.classList.remove("open");
  document.getElementById("progressMetric")?.classList.remove("open");
  closeTypoMenu();
}

function menubarIsOpen() {
  return !!document.querySelector(".menubar-item.open") || isSettingsOpen();
}

function openMenu(item) {
  if (item?.querySelector(".menubar-title")?.disabled) return;
  cancelMenuSwitch();
  closeAllMenus();
  closeTocDrawer();
  if (item) item.classList.add("open");
  item?.querySelector('[aria-expanded]')?.setAttribute("aria-expanded", "true");
  // Display opens on the margins of the sidebar state now on screen.
  if (item?.dataset.menu === "crop") setMarginEditingMode(null);
  if (["crop", "steno", "keyboardLayout"].includes(item?.dataset.menu)) positionFloatingMenu(item.dataset.menu);
}

function positionFloatingMenu(name) {
  const trigger = document.getElementById(`${name}MenuTrigger`);
  const menu = document.getElementById(`${name}MenuContent`);
  if (!trigger?.closest(".menubar-item.open") || !menu) return;
  const rect = trigger.getBoundingClientRect();
  const pad = 8;
  menu.style.left = `${Math.max(pad, Math.min(rect.left, window.innerWidth - menu.offsetWidth - pad))}px`;
  menu.style.top = `${Math.max(pad, Math.min(rect.bottom + 4, window.innerHeight - menu.offsetHeight - pad))}px`;
}

function openSettingsMenu() {
  cancelMenuSwitch();
  closeAllMenus();
  closeTocDrawer();
  const trigger = document.getElementById("settingsMenuTrigger");
  trigger?.classList.add("open");
  openTypoMenu();
}

function wireMenubar() {
  const menubar = document.getElementById("appMenubar");
  if (!menubar) return;

  menubar.querySelectorAll(".menubar-item").forEach((item) => {
    const title = item.querySelector(".menubar-title");
    const dropdown = item.querySelector(".menubar-dropdown");

    if (title) {
      title.addEventListener("click", (e) => {
        e.stopPropagation();
        if (title.disabled) return;
        cancelMenuSwitch();
        const wasOpen = item.classList.contains("open");
        if (wasOpen) closeAllMenus();
        else openMenu(item);
      });

      title.addEventListener("mouseenter", () => {
        if (title.disabled) return;
        if (!menubarIsOpen()) return;
        if (item.classList.contains("open")) {
          cancelMenuSwitch();
          return;
        }
        scheduleMenuSwitch(() => openMenu(item));
      });
    }

    if (dropdown) {
      dropdown.addEventListener("mouseenter", cancelMenuSwitch);
    }
  });

  const cropItem = menubar.querySelector('.menubar-item[data-menu="crop"]');
  if (cropItem) new MutationObserver(() => document.dispatchEvent(new CustomEvent("book-crop-menu", {
    detail: { open: cropItem.classList.contains("open") },
  }))).observe(cropItem, { attributes: true, attributeFilter: ["class"] });
  window.addEventListener("resize", () => {
    for (const name of ["crop", "steno", "keyboardLayout"]) positionFloatingMenu(name);
  });

  document.addEventListener("click", (e) => {
    if (
      e.target.closest(".menubar-item") ||
      e.target.closest("#settingsMenuTrigger") ||
      e.target.closest("#typoFloatMenu")
    ) {
      return;
    }
    closeAllMenus();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || !menubarIsOpen()) return;
    const openMenus = [
      ...document.querySelectorAll(".menubar-item.open"),
      document.getElementById("typoFloatMenu"),
      document.getElementById("settingsMenuTrigger"),
    ].filter(Boolean);
    if (hasBlockingOverlay({ exclude: openMenus, includeMenus: true, includeStageViews: false })) return;
    const stenoControl = document.activeElement?.closest?.("#stenoMenuContent");
    const layoutOpen = !!document.getElementById("keyboardLayoutMenuTrigger")?.closest(".menubar-item.open");
    e.preventDefault();
    e.stopImmediatePropagation();
    closeAllMenus();
    if (stenoControl) document.getElementById("stenoMenuTrigger")?.focus();
    else if (layoutOpen) focusTypingInput();
  }, true);
}

function wireFileMenu() {
  document.getElementById("topbarHistoryBtn")?.addEventListener("click", () => {
    closeAllMenus();
    openHistoryUI();
  });
  // Opens under the Lesson menu title, over History or the lesson.
  document.getElementById("topbarHistorySettingsBtn")?.addEventListener("click", () => {
    closeAllMenus();
    toggleHistorySettings(document.getElementById("lessonMenuTrigger"));
  });
  document.getElementById("topbarAddLessonBtn")?.addEventListener("click", () => {
    closeAllMenus();
    document.getElementById("practiceAddLessonBtn")?.click();
  });
  document.getElementById("topbarResourcesBtn")?.addEventListener("click", () => {
    closeAllMenus();
    void openModelManagerModal("updates");
  });
}

function wireSettingsMenu() {
  const trigger = document.getElementById("settingsMenuTrigger");
  const typoMenu = document.getElementById("typoFloatMenu");

  trigger?.addEventListener("click", (e) => {
    e.stopPropagation();
    cancelMenuSwitch();
    const wasOpen = isSettingsOpen();
    closeAllMenus();
    if (!wasOpen) {
      openSettingsMenu();
    }
  });

  trigger?.addEventListener("mouseenter", () => {
    if (!menubarIsOpen()) return;
    if (isSettingsOpen()) {
      cancelMenuSwitch();
      return;
    }
    scheduleMenuSwitch(() => openSettingsMenu());
  });

  if (typoMenu) {
    typoMenu.addEventListener("mouseenter", cancelMenuSwitch);
  }

}

// Resting on a theme for THEME_PREVIEW_MS shows it; a click keeps it, leaving the menu goes back.
const THEME_PREVIEW_MS = 250;
let themePreviewTimer = null;

function stopThemePreview() {
  clearTimeout(themePreviewTimer);
  themePreviewTimer = null;
  endThemePreview();
}

function syncThemeMenu() {
  const current = getCurrentThemeId();
  document.querySelectorAll("#themeMenuContent .theme-menu-btn").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.themeId === current);
  });
}

function buildThemeMenu() {
  const host = document.getElementById("themeMenuContent");
  if (!host) return;
  host.innerHTML = "";
  THEME_LIST.forEach((theme) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "menubar-item-btn theme-menu-btn";
    btn.dataset.themeId = theme.id;
    const swatch = document.createElement("span");
    swatch.className = "theme-swatch";
    swatch.style.background = theme.bg;
    swatch.style.color = theme.text;
    swatch.textContent = theme.icon;
    const label = document.createElement("span");
    label.textContent = theme.name;
    btn.append(swatch, label);
    btn.addEventListener("mouseenter", () => {
      clearTimeout(themePreviewTimer);
      themePreviewTimer = setTimeout(() => {
        themePreviewTimer = null;
        previewTheme(theme.id);
      }, THEME_PREVIEW_MS);
    });
    btn.addEventListener("click", async () => {
      clearTimeout(themePreviewTimer);
      themePreviewTimer = null;
      // setTheme shows the theme at once; only the save is awaited.
      const saving = setTheme(theme.id);
      closeAllMenus();
      await saving;
    });
    host.appendChild(btn);
  });
  host.addEventListener("mouseleave", stopThemePreview);
  syncThemeMenu();
}

// View menu: app.view, shared by both modes. An item with choices is a flyout.
const VIEW_MENU = [
  { group: "App", items: [{ key: "clock", label: "Show Clock" }] },
  { group: "Status", items: [
    { key: "live_scores", label: "Show Live WPM & Scores" },
    { key: "current_stroke", label: "Current Stroke", choices: CURRENT_STROKE_CHOICES },
    { key: "alternative_strokes", label: "Alternative Strokes", choices: ALTERNATIVE_STROKE_CHOICES },
  ] },
];

function syncViewAttributes() {
  document.documentElement.setAttribute("data-view-reader-clock", String(getZone("app.view").clock));
}

async function setViewSetting(key, value) {
  try {
    await saveZone("app.view", { [key]: value });
  } catch (err) {
    console.error("Failed to save view settings", err);
  }
}

function renderViewMenu() {
  const host = document.getElementById("viewMenuContent");
  if (!host) return;
  const keepOpen = openFlyoutKey;
  closeFlyout();
  host.innerHTML = "";
  const values = getZone("app.view");
  VIEW_MENU.forEach((section, idx) => {
    const label = document.createElement("div");
    label.className = "menubar-group-label";
    label.textContent = section.group;
    host.appendChild(label);
    section.items.forEach(({ key, label: itemLabel, choices }) => {
      if (choices) {
        host.appendChild(viewChoicesFlyout(key, itemLabel, choices, values[key]));
        return;
      }
      const checked = values[key];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "menubar-item-btn" + (checked ? " is-active" : "");
      btn.textContent = itemLabel;
      btn.setAttribute("role", "menuitemcheckbox");
      btn.setAttribute("aria-checked", String(checked));
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        setViewSetting(key, !checked);
      });
      host.appendChild(btn);
    });
    if (idx < VIEW_MENU.length - 1) {
      const divider = document.createElement("div");
      divider.className = "menubar-divider";
      host.appendChild(divider);
    }
  });
  if (keepOpen) openFlyout(host.querySelector(`.menubar-submenu[data-key="${keepOpen}"]`));
}

// "Alternative Strokes ›": the choices open beside the item, on hover or click.
// Opening waits FLYOUT_OPEN_MS so passing over the item does not flash it;
// leaving waits FLYOUT_CLOSE_MS so the pointer can cross to the box, even diagonally.
const FLYOUT_OPEN_MS = 80;
const FLYOUT_CLOSE_MS = 400;
let flyoutTimer = null;
let openFlyoutWrap = null;
let openFlyoutKey = null;

function openFlyout(wrap) {
  clearTimeout(flyoutTimer);
  flyoutTimer = null;
  if (openFlyoutWrap === wrap) return;
  closeFlyout();
  if (!wrap) return;
  openFlyoutWrap = wrap;
  openFlyoutKey = wrap.dataset.key;
  wrap.classList.add("is-open");
  wrap.querySelector(".menubar-submenu-trigger")?.setAttribute("aria-expanded", "true");
}

function closeFlyout() {
  clearTimeout(flyoutTimer);
  flyoutTimer = null;
  if (openFlyoutWrap) {
    openFlyoutWrap.classList.remove("is-open");
    openFlyoutWrap.querySelector(".menubar-submenu-trigger")?.setAttribute("aria-expanded", "false");
  }
  openFlyoutWrap = null;
  openFlyoutKey = null;
}

function scheduleFlyout(fn, delay) {
  clearTimeout(flyoutTimer);
  flyoutTimer = setTimeout(() => {
    flyoutTimer = null;
    fn();
  }, delay);
}

function viewChoicesFlyout(key, label, choices, current) {
  const wrap = document.createElement("div");
  wrap.className = "menubar-submenu";
  wrap.dataset.key = key;
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "menubar-item-btn menubar-submenu-trigger";
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  const text = document.createElement("span");
  text.className = "menubar-submenu-label";
  text.textContent = label;
  const value = document.createElement("span");
  value.className = "menubar-submenu-value";
  value.textContent = choices.find((choice) => choice.value === current)?.label || "";
  trigger.append(text, value);
  const flyout = document.createElement("div");
  flyout.className = "menubar-flyout";
  flyout.setAttribute("role", "menu");
  choices.forEach((choice) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "menubar-item-btn" + (choice.value === current ? " is-active" : "");
    btn.textContent = choice.label;
    btn.setAttribute("role", "menuitemradio");
    btn.setAttribute("aria-checked", String(choice.value === current));
    // The box stays open after a pick, so the choices can be compared.
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      setViewSetting(key, choice.value);
    });
    flyout.appendChild(btn);
  });
  trigger.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (openFlyoutWrap === wrap) closeFlyout();
    else openFlyout(wrap);
  });
  wrap.addEventListener("mouseenter", () => {
    if (openFlyoutWrap === wrap) {
      clearTimeout(flyoutTimer);
      flyoutTimer = null;
    } else {
      scheduleFlyout(() => openFlyout(wrap), FLYOUT_OPEN_MS);
    }
  });
  wrap.addEventListener("mouseleave", () => {
    if (openFlyoutWrap === wrap) scheduleFlyout(closeFlyout, FLYOUT_CLOSE_MS);
    else {
      clearTimeout(flyoutTimer);
      flyoutTimer = null;
    }
  });
  wrap.append(trigger, flyout);
  return wrap;
}

function initViewMenu() {
  document.addEventListener("settings-change", (event) => {
    if (event.detail.zone !== "app.view") return;
    syncViewAttributes();
    renderViewMenu();
  });
  syncViewAttributes();
  renderViewMenu();
}

function setMaximizedChrome(maximized) {
  const isMax = !!maximized;
  document.documentElement.dataset.maximized = isMax ? "true" : "false";
  if (isMax) {
    document.documentElement.dataset.fullscreen = "false";
  }
  if (document.documentElement.dataset.fullscreen === "true") {
    return;
  }
  const maxBtn = document.getElementById("winMaxBtn");
  const restoreBtn = document.getElementById("winRestoreBtn");
  maxBtn?.classList.remove("hover-native", "active-native");
  restoreBtn?.classList.remove("hover-native", "active-native");
  maxBtn?.classList.toggle("hidden", isMax);
  restoreBtn?.classList.toggle("hidden", !isMax);
  if (restoreBtn) restoreBtn.title = "Restore";
}

function setFullscreenChrome(fullscreen) {
  const isFs = !!fullscreen;
  document.documentElement.dataset.fullscreen = isFs ? "true" : "false";
  const maxBtn = document.getElementById("winMaxBtn");
  const restoreBtn = document.getElementById("winRestoreBtn");
  maxBtn?.classList.remove("hover-native", "active-native");
  restoreBtn?.classList.remove("hover-native", "active-native");
  if (isFs) {
    document.documentElement.dataset.maximized = "false";
    maxBtn?.classList.toggle("hidden", true);
    restoreBtn?.classList.toggle("hidden", false);
    if (restoreBtn) restoreBtn.title = "Exit Fullscreen (F11)";
  } else {
    const isMax = document.documentElement.dataset.maximized === "true";
    maxBtn?.classList.toggle("hidden", isMax);
    restoreBtn?.classList.toggle("hidden", !isMax);
    if (restoreBtn) restoreBtn.title = "Restore";
  }
}

function isNativeFrame() {
  return document.documentElement.dataset.nativeFrame === "true";
}

function setNativeFrameChrome(enabled) {
  const native = !!enabled;
  if (native) document.documentElement.dataset.nativeFrame = "true";
  else delete document.documentElement.dataset.nativeFrame;
  const controls = document.querySelector(".window-controls");
  if (controls) {
    controls.hidden = native;
    controls.setAttribute("aria-hidden", native ? "true" : "false");
    controls.querySelectorAll("button").forEach((btn) => {
      btn.disabled = native;
      btn.tabIndex = native ? -1 : 0;
    });
  }
  const dragEl = document.getElementById("titlebarDrag");
  if (dragEl) dragEl.hidden = native;
}

function applyWindowState(state) {
  if (!state || typeof state !== "object") return;
  if (typeof state.native_frame === "boolean") {
    setNativeFrameChrome(state.native_frame);
  }
  if (state.fullscreen) {
    setFullscreenChrome(true);
    return;
  }
  setFullscreenChrome(false);
  if (typeof state.maximized === "boolean") {
    setMaximizedChrome(state.maximized);
  }
}

function wireNoDragChrome() {
  const stop = (e) => e.stopPropagation();
  document.querySelectorAll(
    "#appMenubar, #topbarSettingsSearchBtn, #practiceModeSwitch, .window-controls, .win-btn, .topbar-icon-btn, #pageNav, #osClock",
  ).forEach((el) => {
    el.addEventListener("mousedown", stop);
    el.addEventListener("pointerdown", stop);
  });
}

function nativeCall(fn) {
  const api = nativeApi();
  if (!api) return Promise.resolve(undefined);
  const method = api[fn];
  if (typeof method !== "function") return Promise.resolve(undefined);
  try {
    return Promise.resolve(method());
  } catch (err) {
    console.error("nativeCall error:", fn, err);
    return Promise.resolve(undefined);
  }
}

async function toggleMaximize() {
  const maximized = await nativeCall("maximize_toggle");
  if (typeof maximized === "boolean") setMaximizedChrome(maximized);
  const state = await nativeCall("get_state");
  applyWindowState(state);
  window.dispatchEvent(new Event("resize"));
}

async function toggleFullscreen() {
  await nativeCall("fullscreen_toggle");
  const state = await nativeCall("get_state");
  applyWindowState(state);
  window.dispatchEvent(new Event("resize"));
}

function wireWindowControls() {
  setNativeFrameChrome(isNativeFrame());
  window.__lrSetMaximized = setMaximizedChrome;
  window.__lrSetFullscreen = setFullscreenChrome;
  window.__lrSetMaxHover = () => {
    document.getElementById("winMaxBtn")?.classList.remove("hover-native", "active-native");
    document.getElementById("winRestoreBtn")?.classList.remove("hover-native", "active-native");
  };

  window.__lrSetMaxActive = () => {
    document.getElementById("winMaxBtn")?.classList.remove("active-native");
    document.getElementById("winRestoreBtn")?.classList.remove("active-native");
  };

  document.getElementById("winMinBtn")?.addEventListener("click", () => {
    if (isNativeFrame()) return;
    nativeCall("minimize");
  });
  document.getElementById("winMaxBtn")?.addEventListener("click", (e) => {
    if (isNativeFrame()) return;
    e.preventDefault();
    e.stopPropagation();
    toggleMaximize();
  });
  document.getElementById("winRestoreBtn")?.addEventListener("click", (e) => {
    if (isNativeFrame()) return;
    e.preventDefault();
    e.stopPropagation();
    toggleMaximize();
  });
  document.getElementById("winCloseBtn")?.addEventListener("click", (e) => {
    if (isNativeFrame()) return;
    e.preventDefault();
    e.stopPropagation();
    nativeCall("close");
  });

  const bar = document.getElementById("appTopBar");
  bar?.addEventListener("dblclick", (e) => {
    if (isNativeFrame()) return;
    if (e.target.closest("button, input, select, .no-drag, .pywebview-no-drag")) return;
    toggleMaximize();
  });

  const syncFromNative = async () => {
    const state = await nativeCall("get_state");
    if (state && typeof state === "object") {
      applyWindowState(state);
      return;
    }
    const maximized = await nativeCall("is_maximized");
    if (typeof maximized === "boolean") setMaximizedChrome(maximized);
  };
  window.addEventListener("pywebviewready", syncFromNative);
  syncFromNative();

  window.addEventListener("keydown", (e) => {
    if (isNativeFrame()) return;
    if (e.key !== "F11") return;
    e.preventDefault();
    e.stopPropagation();
    toggleFullscreen();
  }, true);
}

function wireTitlebarDrag() {
  const dragRegion = document.getElementById("titlebarDrag");
  const topBar = document.getElementById("appTopBar");
  const targetEl = dragRegion || topBar;
  if (!targetEl) return;

  let isDown = false;
  let startScreenX = 0;
  let startScreenY = 0;
  let startClientX = 0;
  let startClientY = 0;
  let hasDragged = false;
  const DRAG_THRESHOLD = 5;

  const isDragTarget = (e) => !isNativeFrame() && e.button === 0 && !e.target.closest("button, input, select, .no-drag, .pywebview-no-drag");
  // Grabbing the bar must not take focus from the lesson input.
  targetEl.addEventListener("mousedown", (e) => {
    if (isDragTarget(e)) e.preventDefault();
  });

  targetEl.addEventListener("pointerdown", (e) => {
    if (!isDragTarget(e)) return;

    if (e.detail === 2) {
      return;
    }
    // The focus notice (ui/js/shared/focus-notice.js) stays down while the window moves.
    document.dispatchEvent(new CustomEvent("window-move-start"));

    const isMax = document.documentElement.dataset.maximized === "true";
    const isFs = document.documentElement.dataset.fullscreen === "true";
    if (!isMax && !isFs) {
      const api = nativeApi();
      if (api?.start_native_move) {
        api.start_native_move(Math.round(e.screenX || 0), Math.round(e.screenY || 0));
      }
      return;
    }

    isDown = true;
    hasDragged = false;
    startScreenX = Math.round(e.screenX || 0);
    startScreenY = Math.round(e.screenY || 0);
    startClientX = Math.round(e.clientX || 0);
    startClientY = Math.round(e.clientY || 0);
  });

  window.addEventListener("pointermove", (e) => {
    if (isNativeFrame() || !isDown || hasDragged) return;

    const currentScreenX = Math.round(e.screenX || 0);
    const currentScreenY = Math.round(e.screenY || 0);
    const dist = Math.hypot(currentScreenX - startScreenX, currentScreenY - startScreenY);

    if (dist >= DRAG_THRESHOLD) {
      hasDragged = true;
      isDown = false;

      setMaximizedChrome(false);
      setFullscreenChrome(false);

      const api = nativeApi();
      if (api?.start_titlebar_drag) {
        const winWidth = window.innerWidth;
        api.start_titlebar_drag(
          currentScreenX,
          currentScreenY,
          startClientX,
          startClientY,
          winWidth
        );
      }
    }
  });

  const reset = () => {
    isDown = false;
    hasDragged = false;
  };

  window.addEventListener("pointerup", reset);
  window.addEventListener("pointercancel", reset);
  window.addEventListener("blur", reset);
}

function wireSidebarToggle() {
  const btn = document.getElementById("topbarSidebarToggle");
  if (!btn) return;
  const sidebar = document.querySelector(".sidebar");
  // No title: in Practice a hover floats the sidebar, and a tooltip would sit on it.
  const paint = () => {
    const expanded = !!sidebar && !sidebar.classList.contains("collapsed");
    btn.setAttribute("aria-expanded", String(expanded));
    btn.setAttribute("aria-label", expanded ? "Hide sidebar" : "Show sidebar");
  };
  if (sidebar) {
    const observer = new MutationObserver(paint);
    observer.observe(sidebar, { attributes: true, attributeFilter: ["class"] });
    window.addEventListener("pagehide", () => observer.disconnect(), { once: true });
  }
  paint();
  btn.addEventListener("click", () => {
    btn.blur();
    clickSidebarToggle();
    focusTypingInput();
  });
}

function wireClock() {
  const el = document.getElementById("osClock");
  if (!el) return;

  const formatter = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

  let timeoutId = 0;
  let intervalId = 0;

  const tick = () => {
    el.textContent = formatter.format(new Date());
  };

  const arm = () => {
    tick();
    window.clearTimeout(timeoutId);
    window.clearInterval(intervalId);
    const now = new Date();
    const wait = (60 - now.getSeconds()) * 1000 - now.getMilliseconds();
    timeoutId = window.setTimeout(() => {
      tick();
      intervalId = window.setInterval(tick, 60000);
    }, Math.max(200, wait));
  };

  arm();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) arm();
  });
}

export function initTopBar() {
  document.addEventListener("practice-mode-switch-open", closeAllMenus);
  document.addEventListener("book-practice-change", closeAllMenus);
  document.addEventListener("settings-palette-open", closeAllMenus);
  document.getElementById("topbarSettingsSearchBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    closeAllMenus();
    toggleSettingsPalette();
  });
  initPracticeModeSwitch();
  wireMenubar();
  wireFileMenu();
  wireSettingsMenu();
  initViewMenu();
  buildThemeMenu();
  wireWindowControls();
  wireTitlebarDrag();
  wireSidebarToggle();
  wireClock();
  wireNoDragChrome();

  document.addEventListener("lr-theme-change", syncThemeMenu);
}
