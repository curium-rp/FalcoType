import { toggleSettingsDrawer, showToast } from "../core/ui.js";
import { fetchJSON } from "../core/api.js";
import { state } from "../core/state.js";
import { invalidatePromptCache } from "../reader/tts.js";
import { getZone, saveZone } from "../core/settings-zones.js";

export function initBookServerDrawer() {
  const drawer = document.getElementById("bookServerDrawer");
  const close = document.getElementById("closeBookServerBtn");
  if (!drawer || !close || drawer.dataset.bookWired) return;
  drawer.dataset.bookWired = "1";
  const launch = document.getElementById("bookServerLaunchBtn");
  const status = document.getElementById("bookServerStatus");
  let pending = false;
  let timer = null;
  let generation = 0;
  // Book mode's view of the link. The process alone can't say that sync is ready.
  let link = null;

  const renderStatus = result => {
    const starting = result.state === "starting" || (result.running && result.ready === false);
    if (launch) launch.disabled = pending || result.running || result.state === "starting";
    if (status) status.textContent = result.error || (starting ? "LocalReader starting..." :
      result.running ? (link && link.state !== "stopped" ? link.text : "LocalReader is running") :
      result.exit_code !== null ? "LocalReader process exited" : "Not running");
  };
  const refreshStatus = async () => {
    if (pending) return;
    const current = generation;
    try {
      const result = await fetchJSON("/api/epub/status");
      if (current === generation && !pending) renderStatus(result);
    } catch (error) {
      if (current === generation && status) status.textContent = error.message;
    }
  };
  const start = async () => {
    if (pending) return;
    pending = true;
    generation++;
    launch.disabled = true;
    status.textContent = "Launching LocalReader...";
    window.isEngineReady = false;
    invalidatePromptCache(false);
    try {
      const result = await fetchJSON("/api/epub/start", { method: "POST" });
      pending = false;
      renderStatus(result);
    } catch (error) {
      pending = false;
      launch.disabled = false;
      status.textContent = error.message;
      showToast(error.message, "error");
    }
  };
  launch?.addEventListener("click", start);
  // The link changes only when Book's state does, so this also keeps a closed drawer current.
  document.addEventListener("book-link-status", event => {
    link = event.detail.state === "off" ? null : event.detail;
    void refreshStatus();
  });

  // Opening Book mode (at start or on a later switch) launches LocalReader when
  // the option is on. A Reader that is running or starting is left alone, and
  // the server refuses a second launch as well.
  const auto = document.getElementById("bookServerAutoLaunch");
  if (auto) {
    auto.checked = getZone("book.drawer").launch_reader;
    auto.addEventListener("change", () => {
      saveZone("book.drawer", { launch_reader: auto.checked }).catch(error => {
        auto.checked = !auto.checked;
        showToast(error.message || "Could not save the launch option", "error");
      });
    });
  }
  document.addEventListener("book-practice-change", async event => {
    if (!event.detail.active || !getZone("book.drawer").launch_reader || pending) return;
    try {
      const reader = await fetchJSON("/api/epub/status");
      if (reader.running || reader.state === "starting" || reader.state === "closing") return;
    } catch { return; }
    if (state.bookPractice) await start();
  });

  const sync = () => {
    const open = drawer.classList.contains("open");
    drawer.setAttribute("aria-hidden", String(!open));
    drawer.inert = !open;
    if (open && timer === null) {
      refreshStatus();
      timer = setInterval(refreshStatus, 2000);
    } else if (!open && timer !== null) {
      clearInterval(timer);
      timer = null;
      generation++;
    }
  };
  const dismiss = () => {
    toggleSettingsDrawer(drawer, false);
    (drawer.settingsOpener?.isConnected ? drawer.settingsOpener : document.getElementById("practiceSettingsBtn"))?.focus();
  };
  close.addEventListener("click", dismiss);
  drawer.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  });
  document.addEventListener("settings-drawer-change", sync);
  sync();
}
