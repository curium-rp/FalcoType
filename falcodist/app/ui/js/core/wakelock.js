// App-wide screen wake lock: keeps the display awake while the window is
// visible, focused, and receiving user input (Practice, Book, and embedded
// same-origin frames such as Lapwing Book; QWERTY and steno). Uses the Web
// Wake Lock API when available and falls back to the local Python OS wake lock
// endpoint on webviews that lack it.
import { isWindowActive } from "../steno-app/steno-engine.js";

const IDLE_TIMEOUT_MS = 120_000;
const BACKEND_RENEW_MS = 45_000;
const ACTIVITY_EVENTS = ["keydown", "input", "pointerdown", "wheel"];

let initialized = false;
let active = false;
let lastInputAt = 0;
let idleTimer = 0;
let blurTimer = 0;

let sentinel = null;
let requesting = false;

let backendHeld = false;
let backendRenewTimer = 0;
let backendChain = Promise.resolve();

const attachedWindows = new WeakSet();

function isAppFocused() {
    if (document.visibilityState !== "visible") return false;
    try {
        return typeof isWindowActive === "function" ? isWindowActive() : document.hasFocus();
    } catch {
        return document.hasFocus();
    }
}

function shouldHold() {
    return isAppFocused() && lastInputAt > 0 && (Date.now() - lastInputAt) < IDLE_TIMEOUT_MS;
}

function sendBackend(on, keepalive = false) {
    return fetch("/api/system/wakelock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ on: !!on }),
        keepalive,
    }).catch(() => {});
}

// Serialize normal backend POSTs so a fast activity -> blur transition cannot
// apply `{ on: true }` after `{ on: false }`. `pagehide` sends immediately with
// `keepalive: true` so the unload does not drop it.
function postBackend(on, keepalive = false) {
    if (keepalive) {
        void sendBackend(on, true);
        return;
    }
    backendChain = backendChain.then(() => sendBackend(on, false));
}

function startBackend() {
    if (backendHeld || !active || !shouldHold()) return;
    backendHeld = true;
    postBackend(true);
    backendRenewTimer = window.setInterval(() => {
        if (active && shouldHold() && backendHeld) {
            postBackend(true);
        } else {
            stopBackend();
        }
    }, BACKEND_RENEW_MS);
}

function stopBackend({ keepalive = false } = {}) {
    if (backendRenewTimer) {
        clearInterval(backendRenewTimer);
        backendRenewTimer = 0;
    }
    if (backendHeld) {
        backendHeld = false;
        postBackend(false, keepalive);
    }
}

async function acquire() {
    active = true;
    if (sentinel || backendHeld || requesting) return;

    if (typeof navigator !== "undefined" && navigator.wakeLock?.request) {
        requesting = true;
        try {
            const next = await navigator.wakeLock.request("screen");
            if (!active || !shouldHold()) {
                next.release().catch(() => {});
                return;
            }
            sentinel = next;
            next.addEventListener("release", () => {
                if (sentinel === next) sentinel = null;
            });
            stopBackend();
            return;
        } catch {
            // Embedded webview rejected or disabled Wake Lock: fall back to OS helper.
        } finally {
            requesting = false;
        }
    }

    if (active && shouldHold()) startBackend();
}

function clearBlurCheck() {
    if (blurTimer) {
        clearTimeout(blurTimer);
        blurTimer = 0;
    }
}

function release({ keepalive = false } = {}) {
    active = false;
    clearBlurCheck();
    if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = 0;
    }
    if (sentinel) {
        const current = sentinel;
        sentinel = null;
        current.release().catch(() => {});
    }
    stopBackend({ keepalive });
}

function scheduleIdleCheck(delayMs = IDLE_TIMEOUT_MS) {
    if (idleTimer) return;
    idleTimer = window.setTimeout(() => {
        idleTimer = 0;
        if (!isAppFocused() || !lastInputAt) {
            release();
            return;
        }
        const remaining = IDLE_TIMEOUT_MS - (Date.now() - lastInputAt);
        if (remaining > 50) {
            scheduleIdleCheck(remaining);
        } else {
            release();
        }
    }, Math.max(50, delayMs));
}

function onActivity() {
    if (!isAppFocused()) {
        if (active) release();
        return;
    }
    clearBlurCheck();
    lastInputAt = Date.now();
    scheduleIdleCheck(IDLE_TIMEOUT_MS);
    if (!active || (!sentinel && !backendHeld && !requesting)) {
        void acquire();
    }
}

function onFocusOrVisible() {
    clearBlurCheck();
    if (shouldHold()) {
        scheduleIdleCheck(IDLE_TIMEOUT_MS - (Date.now() - lastInputAt));
        void acquire();
    } else if (active) {
        release();
    }
}

function onWindowBlur(fromChildFrame = false) {
    // Moving focus between the main window and a same-origin child iframe
    // (Lapwing Book) fires blur on the old window while the app stays focused.
    if (fromChildFrame || isAppFocused() || document.activeElement?.tagName === "IFRAME") {
        clearBlurCheck();
        blurTimer = window.setTimeout(() => {
            blurTimer = 0;
            if (!isAppFocused()) release();
        }, 0);
        return;
    }
    release();
}

/** Attach a same-origin child iframe's window (e.g. Lapwing Book) to the app wake lock. */
export function attachWakeLockWindow(win) {
    if (!win || typeof win.addEventListener !== "function" || attachedWindows.has(win)) return;
    attachedWindows.add(win);
    const passiveCapture = { capture: true, passive: true };
    for (const type of ACTIVITY_EVENTS) {
        win.addEventListener(type, onActivity, passiveCapture);
    }
    win.addEventListener("focus", onFocusOrVisible);
    win.addEventListener("blur", () => onWindowBlur(true));
}

export function initWakeLock() {
    if (initialized) return;
    initialized = true;

    const passiveCapture = { capture: true, passive: true };
    for (const type of ACTIVITY_EVENTS) {
        window.addEventListener(type, onActivity, passiveCapture);
    }
    for (const type of ["steno-key", "steno-stroke", "steno-chord-preview"]) {
        document.addEventListener(type, onActivity);
    }

    window.addEventListener("focus", onFocusOrVisible);
    window.addEventListener("blur", () => onWindowBlur(false));
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") onFocusOrVisible();
        else release();
    });
    window.addEventListener("pagehide", () => release({ keepalive: true }));
}
