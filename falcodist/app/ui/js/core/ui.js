
import { state, applyDocumentUiLang } from './state.js';
import { fetchJSON } from './api.js';
import { focusTypingInput, hasBlockingOverlay, isElementVisible } from './overlays.js';

// --- Icon Management ---
export function renderIcons() {
    // Debounced icon rendering
    if (window.iconRenderTimeout) clearTimeout(window.iconRenderTimeout);
    window.iconRenderTimeout = setTimeout(() => {
        if (window.lucide) window.lucide.createIcons();
    }, 50);
}

// --- Text Helpers ---
export function stripHTML(text) {
    if (!text) return '';
    text = text.replace(/<[^>]*>/g, '');
    text = text.replace(/[\u{1F300}-\u{1F9FF}]|[\u{2600}-\u{26FF}]|[\u{2700}-\u{27BF}]|[\u{1F000}-\u{1F02F}]|[\u{1F0A0}-\u{1F0FF}]/gu, '');
    return text.trim();
}

// --- Toast ---
let toastTimer = null;
let toastAnimTimer = null;
let toastInitialized = false;

const TOAST_ICONS = {
    info: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#60a5fa" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
    error: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#f87171" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
    success: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#34d399" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`,
    warning: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#fbbf24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
};

export function initToast() {
    const toast = document.getElementById('toast');
    if (!toast || toastInitialized) return;
    toastInitialized = true;

    // Click anywhere on toast or close button to dismiss immediately
    toast.addEventListener('click', () => {
        hideToast();
    });

    // Pause timer on hover so user can read without rush
    toast.addEventListener('mouseenter', () => {
        if (toastTimer) {
            clearTimeout(toastTimer);
            toastTimer = null;
        }
    });

    // Resume dismiss countdown after mouse leaves
    toast.addEventListener('mouseleave', () => {
        if (toast.style.display !== 'none' && !toast.classList.contains('hidden') && !toast.classList.contains('toast-hiding')) {
            if (toastTimer) clearTimeout(toastTimer);
            toastTimer = setTimeout(() => {
                hideToast();
            }, 1500);
        }
    });
}

export function hideToast(immediate = false) {
    const toast = document.getElementById('toast');
    if (!toast) return;

    if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
    }
    if (toastAnimTimer) {
        clearTimeout(toastAnimTimer);
        toastAnimTimer = null;
    }

    if (immediate) {
        toast.style.display = 'none';
        toast.style.opacity = '0';
        toast.className = 'hidden';
        return;
    }

    // Trigger smooth fade out & slide up
    toast.classList.add('toast-hiding');
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(-8px)';
    toast.style.pointerEvents = 'none';

    toastAnimTimer = setTimeout(() => {
        toast.style.display = 'none';
        toast.className = 'hidden';
        toastAnimTimer = null;
    }, 200);
}

export function showToast(msg, type = "info", duration = 3000) {
    const toast = document.getElementById('toast');
    const toastMsg = document.getElementById('toastMsg');
    const toastIcon = document.getElementById('toastIcon');
    if (!toast || !toastMsg) return;

    // Defensive auto-init
    initToast();

    if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
    }
    if (toastAnimTimer) {
        clearTimeout(toastAnimTimer);
        toastAnimTimer = null;
    }

    // Auto-detect type if default 'info' was passed
    const lower = String(msg || "").toLowerCase();
    let resolvedType = type;
    if (resolvedType === "info") {
        if (lower.includes("error") || lower.includes("failed") || lower.includes("not found")) {
            resolvedType = "error";
        } else if (lower.includes("success") || lower.includes("added to library") || lower.includes("completed")) {
            resolvedType = "success";
        } else if (lower.includes("warn") || lower.includes("not ready") || lower.includes("missing")) {
            resolvedType = "warning";
        }
    }

    toastMsg.textContent = msg;

    // Apply semantic CSS class
    toast.className = `toast-visible toast-${resolvedType}`;
    if (toastIcon) {
        toastIcon.innerHTML = TOAST_ICONS[resolvedType] || TOAST_ICONS.info;
    }

    // Force inline display & transition to visible
    toast.style.display = 'flex';
    requestAnimationFrame(() => {
        toast.style.opacity = '1';
        toast.style.transform = 'translateY(0)';
        toast.style.pointerEvents = 'auto';
    });

    // Auto-dismiss after timeout
    const timeoutMs = resolvedType === "error" ? Math.max(duration, 4000) : duration;
    toastTimer = setTimeout(() => {
        hideToast();
    }, timeoutMs);
}

// --- Drawer Management ---
let drawerEscapeWired = false;

function syncDrawerA11y(drawer) {
    if (!drawer) return;
    const open = drawer.classList.contains("open");
    drawer.setAttribute("aria-hidden", String(!open));
    drawer.inert = !open;
}

function dismissDrawer(drawer) {
    if (!drawer) return;
    toggleSettingsDrawer(drawer, false);
    const opener = drawer.settingsOpener?.isConnected ? drawer.settingsOpener
        : document.getElementById(drawer.id === "voiceSettingsDrawer" ? "voiceSettingsBtn" : "practiceSettingsBtn");
    if (isElementVisible(opener) && !opener.disabled) opener.focus({ preventScroll: true });
    else focusTypingInput();
}

function wireDrawerEscape() {
    if (drawerEscapeWired || typeof document === "undefined") return;
    drawerEscapeWired = true;
    document.querySelectorAll(".voice-settings-drawer").forEach(syncDrawerA11y);
    document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        const drawer = document.querySelector(".voice-settings-drawer.open");
        if (!drawer || hasBlockingOverlay({ exclude: drawer, includeMenus: true, includeStageViews: false })) return;
        event.preventDefault();
        event.stopPropagation();
        dismissDrawer(drawer);
    });
}

export function toggleSettingsDrawer(drawerId, open) {
    wireDrawerEscape();
    const drawer = typeof drawerId === "string" ? document.getElementById(drawerId) : drawerId;
    const overlay = document.getElementById("drawerOverlay");
    if (open) {
        document.querySelectorAll(".voice-settings-drawer").forEach(d => {
            if (d !== drawer) {
                d.classList.remove("open");
                syncDrawerA11y(d);
            }
        });
        drawer?.classList.add("open");
        syncDrawerA11y(drawer);
        overlay?.classList.add("active");
        renderIcons();
        document.dispatchEvent(new CustomEvent("settings-drawer-change", { detail: { open: true } }));
    } else {
        drawer?.classList.remove("open");
        syncDrawerA11y(drawer);
        const anyOpen = Array.from(document.querySelectorAll(".voice-settings-drawer")).some(d => d.classList.contains("open"));
        if (!anyOpen) {
            overlay?.classList.remove("active");
            document.dispatchEvent(new CustomEvent("settings-drawer-change", { detail: { open: false } }));
        }
    }
}

export function closeAllDrawers() {
    wireDrawerEscape();
    document.querySelectorAll(".voice-settings-drawer").forEach(d => {
        d.classList.remove("open");
        syncDrawerA11y(d);
    });
    document.getElementById("drawerOverlay")?.classList.remove("active");
    document.dispatchEvent(new CustomEvent("settings-drawer-change", { detail: { open: false } }));
}

wireDrawerEscape();

// --- Translations ---
export async function updateTranslations(lang) {
    applyDocumentUiLang(lang);
    try {
        const translations = await fetchJSON(`/api/locale/${lang}`);
        state.translations = translations; // Store in global state
        document.querySelectorAll('[data-i18n]').forEach(el => {
            const key = el.dataset.i18n;
            const keys = key.split('.');
            let val = translations;
            for (const k of keys) {
                val = val ? val[k] : null;
            }
            if (val) el.textContent = val;
        });
        document.querySelectorAll('[data-i18n-title]').forEach(el => {
            const key = el.dataset.i18nTitle;
            const keys = key.split('.');
            let val = translations;
            for (const k of keys) {
                val = val ? val[k] : null;
            }
            if (val) el.title = val;
        });
    } catch (e) { console.error("Translation error", e); }
}
