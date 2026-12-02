const W_MIN = 320;

let resizeTimer = null;
let hooksBound = false;
let renderSource = null;
let lastGeometryKey = "";

export function bindRenderState(getter) {
  renderSource = typeof getter === "function" ? getter : null;
}

function clampPct(value, fallback = 25) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(35, n));
}

export function syncReaderGeometry() {
  const render = renderSource ? renderSource() : null;

  const sidebar = document.querySelector(".sidebar");
  const isCollapsed = !sidebar || sidebar.classList.contains("collapsed");
  const isAnimating = sidebar?.classList.contains("animating");
  const isBookMode = document.body.classList.contains("book-practice-mode");
  const canvas = isBookMode
    ? document.getElementById("bookPracticeCanvas")
    : document.getElementById("practiceCanvas");
  const pane = document.getElementById("readerContent");
  // Measure the real available area, including sidebar transitions and resized windows.
  const W_avail = canvas?.clientWidth || pane?.clientWidth || window.innerWidth;

  // Blend both margin presets with the panel's actual position so toggling
  // changes no margins abruptly, including when a transition is reversed.
  // Book's sidebar floats over the text, so it never changes Book's margins.
  let openFraction = isCollapsed || isBookMode ? 0 : 1;
  if (isAnimating && !isBookMode) {
    const openWidth = parseFloat(getComputedStyle(document.documentElement)
      .getPropertyValue("--sidebar-open-width")) || 320;
    openFraction = Math.max(0, Math.min(1, sidebar.getBoundingClientRect().width / openWidth));
  }
  const closedLeft = clampPct(render?.margin_left, 25);
  const closedRight = clampPct(render?.margin_right, 25);
  const pct_L = closedLeft + (clampPct(render?.margin_left_open, 20) - closedLeft) * openFraction;
  const pct_R = closedRight + (clampPct(render?.margin_right_open, 20) - closedRight) * openFraction;

  let M_active_L = 0;
  let M_active_R = 0;
  let W_content = W_avail;

  if (pct_L === 0 && pct_R === 0) {
    M_active_L = 0;
    M_active_R = 0;
    W_content = W_avail;
  } else {
    let M_L = Math.round((pct_L / 100) * W_avail);
    let M_R = Math.round((pct_R / 100) * W_avail);
    const maxMargin = Math.max(0, W_avail - Math.min(W_MIN, W_avail));
    if (M_L + M_R > maxMargin && (M_L + M_R) > 0) {
      const scale = maxMargin / (M_L + M_R);
      M_L = Math.floor(M_L * scale);
      M_R = Math.floor(M_R * scale);
    }
    M_active_L = M_L;
    M_active_R = M_R;
    W_content = Math.max(0, W_avail - M_active_L - M_active_R);
  }

  if (W_content + M_active_L + M_active_R > W_avail) {
    W_content = Math.max(0, W_avail - M_active_L - M_active_R);
  }

  const root = isBookMode ? document.getElementById("bookPracticeStage") : document.documentElement;
  root.style.setProperty("--reader-content-width", `${Math.max(0, Math.round(W_content))}px`);
  root.style.setProperty("--reader-lr-margin", `${M_active_L}px`);
  root.style.setProperty("--reader-margin-left", `${M_active_L}px`);
  root.style.setProperty("--reader-margin-right", `${M_active_R}px`);
  // Keep positioning smooth without repacking and measuring every practice
  // word on every animation frame. Repack once the final width is available.
  const geometryKey = `${W_avail}:${W_content}:${M_active_L}:${M_active_R}`;
  if (!isAnimating && geometryKey !== lastGeometryKey) {
    lastGeometryKey = geometryKey;
    document.dispatchEvent(new CustomEvent("reader-geometry", { detail: { profile: isBookMode ? "book" : "normal" } }));
  }
}

export function requestGeometrySync() {
  if (resizeTimer) cancelAnimationFrame(resizeTimer);
  resizeTimer = requestAnimationFrame(() => {
    resizeTimer = null;
    syncReaderGeometry();
  });
}

export function initLayoutHooks() {
  if (hooksBound) return;
  hooksBound = true;
  window.addEventListener("resize", requestGeometrySync);
  document.addEventListener("fullscreenchange", requestGeometrySync);
  document.addEventListener("book-practice-change", requestGeometrySync);
  window.visualViewport?.addEventListener("resize", requestGeometrySync);
  const observer = new ResizeObserver(requestGeometrySync);
  for (const id of ["practiceCanvas", "bookPracticeCanvas", "readerContent"]) {
    const element = document.getElementById(id);
    if (element) observer.observe(element);
  }
  new MutationObserver(requestGeometrySync).observe(document.documentElement, {
    attributes: true, attributeFilter: ["data-maximized", "data-fullscreen"],
  });
  syncReaderGeometry();
}
