// File drops: the native OLE drop (native_shell.dll, through platform_driver.py)
// and the browser's drag cover (#dropOverlay). A dropped EPUB or PDF opens in
// LocalReader; practice text is pasted, so other files only get a hint (from
// platform_driver.py). index.html queues native drops that arrive before the
// app loads; initNativeDrop() takes over its window hooks and runs that queue.
import { fetchJSON } from "../core/api.js";
import { showToast } from "../core/ui.js";
import { invalidatePromptCache } from "../reader/tts.js";

const READER_FILE = /\.(epub|pdf)$/i;

let dragCounter = 0;

function clearDropOverlay() {
  dragCounter = 0;
  document.getElementById("dropOverlay")?.classList.add("hidden");
}

async function openInReader(filePath) {
  clearDropOverlay();
  window.isEngineReady = false;
  invalidatePromptCache(false);
  try {
    await fetchJSON("/api/epub/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: filePath }),
    });
    showToast("Book sent to LocalReader", "success", 1200);
  } catch (error) {
    showToast("Could not open book in LocalReader: " + error.message, "error");
  } finally {
    clearDropOverlay();
  }
}

async function processPendingDrops() {
  if (!window.__lrPendingNativeDrops?.length) return;
  const queue = window.__lrPendingNativeDrops.splice(0, window.__lrPendingNativeDrops.length);
  for (const item of queue) {
    if (item.type === "reader" && item.filePath) await openInReader(item.filePath);
  }
}

function initDragCover() {
  const body = document.body, overlay = document.getElementById("dropOverlay");
  body.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragCounter++;
    overlay?.classList.remove("hidden");
  });
  body.addEventListener("dragleave", (e) => {
    e.preventDefault();
    dragCounter--;
    if (dragCounter <= 0) clearDropOverlay();
  });
  body.addEventListener("dragover", (e) => e.preventDefault());
  body.addEventListener("drop", (e) => {
    e.preventDefault();
    clearDropOverlay();
    const file = e.dataTransfer.files[0];
    if (!file) return;
    if (READER_FILE.test(file.name)) showToast("EPUB and PDF drops open in LocalReader.", "info", 1200);
    else showToast("Drop an EPUB or PDF to open it in LocalReader. Paste practice text into a lesson.");
  });
}

export function initNativeDrop() {
  window.__falcoClearDropOverlay = clearDropOverlay;
  window.__falcoOnNativeBookDrop = openInReader;
  window.__lrProcessPendingNativeDrops = processPendingDrops;
  initDragCover();
  // Drops queued by index.html before the app finished loading.
  return processPendingDrops();
}
