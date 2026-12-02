import { renderIcons } from "./ui.js";
import { getZone, saveZone } from "./settings-zones.js";

export const THEME_LIST = [
  { id: "dark", name: "Dark Default", bg: "#09090b", text: "#ffffff", icon: "D" },
  { id: "dark-soft", name: "Dark Soft", bg: "#121212", text: "#8b8b8b", icon: "S" },
  { id: "soft-white", name: "Soft White", bg: "#f9fafb", text: "#4b5563", icon: "W" },
  { id: "sepia-contrast", name: "Sepia Contrast", bg: "#fdf6e3", text: "#2c2116", icon: "C" },
  { id: "sepia-soft", name: "Sepia Soft", bg: "#f4e8d1", text: "#6b543a", icon: "S" },
  { id: "twilight", name: "Twilight (Gray)", bg: "#292d3e", text: "#a6accd", icon: "T" },
  { id: "vscode-red", name: "Crimson Red", bg: "#16080f", text: "#f43f5e", icon: "R" },
  { id: "rose-pine", name: "Rosé Pine", bg: "#232136", text: "#eb6f92", icon: "P" },
  { id: "purple-night", name: "Tokyo Purple", bg: "#161224", text: "#c084fc", icon: "V" }
];

let currentThemeId = "dark";
let shownThemeId = null;

export function getCurrentThemeId() {
  return currentThemeId;
}

function knownTheme(themeId) {
  return THEME_LIST.some(theme => theme.id === themeId) ? themeId : "dark";
}

// Paints a theme on screen; listeners repaint on lr-theme-change.
function showTheme(themeId) {
  if (shownThemeId === themeId) return;
  shownThemeId = themeId;
  document.documentElement.dataset.theme = themeId;
  document.documentElement.classList.add("dark");
  renderIcons();
  document.dispatchEvent(new CustomEvent("lr-theme-change", { detail: themeId }));
}

export async function setTheme(themeId, saveToBackend = true) {
  currentThemeId = knownTheme(themeId);
  showTheme(currentThemeId);
  if (saveToBackend) await saveZone("app.theme", { theme: currentThemeId }).catch(error => console.warn("[Theme] Not saved:", error));
}

// A preview shows a theme without saving it; endThemePreview goes back to the chosen one.
export function previewTheme(themeId) {
  showTheme(knownTheme(themeId));
}

export function endThemePreview() {
  showTheme(currentThemeId);
}

// Runs right after the settings load, while the app is still hidden.
export async function initThemeSystem() {
  await setTheme(getZone("app.theme").theme, false);
}
