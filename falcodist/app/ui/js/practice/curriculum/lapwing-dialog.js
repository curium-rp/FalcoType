// Centered modal popup for the Lapwing book / curriculum import system.
// Sits above #lapwingBookView and other drawers/modals, and uses role="dialog"
// + aria-modal="true" so core/overlays.js guards typing/shortcuts automatically.

let backdropEl = null;
let pendingResolve = null;
let keyHandler = null;
let lastFocus = null;
let inertBookView = null;
let prevBookInert = false;

function ensureDialog() {
  if (backdropEl) return backdropEl;
  const backdrop = document.createElement("div");
  backdrop.id = "lapwingDialogBackdrop";
  backdrop.className = "lapwing-dialog-backdrop";
  backdrop.hidden = true;
  backdrop.innerHTML = `
    <div class="lapwing-dialog-card" role="dialog" aria-modal="true" aria-labelledby="lapwingDialogTitle" aria-describedby="lapwingDialogBody">
      <div class="lapwing-dialog-head">
        <div class="lapwing-dialog-title-wrap">
          <span class="lapwing-dialog-badge" hidden></span>
          <h3 id="lapwingDialogTitle" class="lapwing-dialog-title"></h3>
        </div>
        <button type="button" class="lapwing-dialog-close" aria-label="Close" title="Close (Esc)">&times;</button>
      </div>
      <div id="lapwingDialogBody" class="lapwing-dialog-body"></div>
      <div class="lapwing-dialog-actions"></div>
    </div>
  `;
  backdrop.addEventListener("pointerdown", (event) => {
    if (event.target === backdrop) finishDialog(null);
  });
  backdrop.querySelector(".lapwing-dialog-close").addEventListener("click", () => finishDialog(null));
  document.body.appendChild(backdrop);
  backdropEl = backdrop;
  return backdrop;
}

function finishDialog(value) {
  if (keyHandler) {
    window.removeEventListener("keydown", keyHandler, true);
    keyHandler = null;
  }
  if (backdropEl) backdropEl.hidden = true;
  if (inertBookView) {
    inertBookView.inert = prevBookInert;
    inertBookView = null;
  }
  const resolve = pendingResolve;
  pendingResolve = null;
  const restore = lastFocus;
  lastFocus = null;
  if (restore && restore.isConnected && typeof restore.focus === "function") {
    try { restore.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
  resolve?.(value);
}

/**
 * Show a centered dialog and resolve with the chosen action id, or null if dismissed.
 * @param {{
 *   title: string,
 *   badge?: string,
 *   badgeTone?: string,
 *   highlight?: string,
 *   message: string,
 *   actions: Array<{ id: string, label: string, variant?: "primary" | "default" | "ghost" }>,
 * }} options
 * @returns {Promise<string | null>}
 */
export function showLapwingDialog({
  title,
  badge = "",
  badgeTone = "",
  highlight = "",
  message,
  actions = [],
}) {
  if (pendingResolve) finishDialog(null);
  const backdrop = ensureDialog();
  lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const badgeEl = backdrop.querySelector(".lapwing-dialog-badge");
  badgeEl.textContent = badge;
  badgeEl.className = `lapwing-dialog-badge${badgeTone ? ` is-${badgeTone}` : ""}`;
  badgeEl.hidden = !badge;

  backdrop.querySelector("#lapwingDialogTitle").textContent = title || "";

  const bodyEl = backdrop.querySelector("#lapwingDialogBody");
  bodyEl.textContent = "";
  if (highlight) {
    const hi = document.createElement("div");
    hi.className = "lapwing-dialog-highlight";
    hi.textContent = highlight;
    bodyEl.appendChild(hi);
  }
  const msg = document.createElement("p");
  msg.className = "lapwing-dialog-message";
  msg.textContent = message || "";
  bodyEl.appendChild(msg);

  const actionsEl = backdrop.querySelector(".lapwing-dialog-actions");
  actionsEl.textContent = "";
  let primaryButton = null;
  for (const action of actions) {
    const btn = document.createElement("button");
    btn.type = "button";
    const variantClass =
      action.variant === "primary"
        ? " lapwing-btn-primary"
        : action.variant === "ghost"
          ? " lapwing-btn-ghost"
          : "";
    btn.className = `lapwing-btn lapwing-dialog-btn${variantClass}`;
    btn.textContent = action.label;
    btn.addEventListener("click", () => finishDialog(action.id));
    actionsEl.appendChild(btn);
    if (!primaryButton && action.variant === "primary") primaryButton = btn;
  }

  backdrop.hidden = false;
  const bookView = document.getElementById("lapwingBookView");
  if (bookView && !bookView.hidden) {
    inertBookView = bookView;
    prevBookInert = !!bookView.inert;
    bookView.inert = true;
  }
  keyHandler = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      finishDialog(null);
      return;
    }
    if (event.key === "Tab") {
      const focusable = [...backdrop.querySelectorAll("button:not(:disabled)")];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const current = document.activeElement;
      if (event.shiftKey) {
        if (current === first || !backdrop.contains(current)) {
          event.preventDefault();
          last.focus();
        }
      } else if (current === last || !backdrop.contains(current)) {
        event.preventDefault();
        first.focus();
      }
    }
  };
  window.addEventListener("keydown", keyHandler, true);

  // Pull focus out of the Lapwing book iframe so Enter/Escape work immediately.
  try { window.focus(); } catch { /* ignore */ }
  const firstFocus = primaryButton || actionsEl.querySelector("button") || backdrop.querySelector(".lapwing-dialog-close");
  requestAnimationFrame(() => firstFocus?.focus?.());

  return new Promise((resolve) => {
    pendingResolve = resolve;
  });
}
