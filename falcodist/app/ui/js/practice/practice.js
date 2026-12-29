import { state } from "../core/state.js";
import { hasBlockingOverlay, isElementVisible } from "../core/overlays.js";
import { RUBY_CSS } from "../steno/ruby.js";
import { showToast } from "../core/ui.js";
import { stopPromptSpeech } from "../reader/tts.js";
import { saveZone } from "../core/settings-zones.js";
import { suspendStrokeBuffer } from "../steno-app/steno-dict.js";
import { getEngineMode, getTheory, hasRawStenoStream, initStenoEngine, registerPracticeTypingPolicy } from "../steno-app/steno-engine.js";
import { englishEngine, isEnglishActivity } from "./english-run.js";
import { EnglishTextRun } from "./english-qwerty.js";
import { EnglishOutlines } from "./english-steno.js";
import { initPracticeKeyboard } from "./practice-keyboard.js";
import { initLessonEditor, openLessonEditor } from "./lesson-editor.js";
import { suspendTape } from "./paper-tape.js";
import { closePracticeResult } from "./practice-result.js";
import { recordPracticeEvent } from "./practice-recording.js";
import { restartCurrentLesson, setLessonRestarter } from "./lesson-nav.js";
import { practice, englishText, englishLive, englishOutlines, setEnglishEngines, englishSteno, wantEnglishOutlines, drawer, feedback, multiStrokePreference, prepareRecording } from "./run/run-state.js";
import { forgetCandidates } from "./run/outlines.js";
import { drillLinkBlocked, onStenoStroke, onStenoWord } from "./run/grading.js";
import { executeStenoUndo, onStenoUndo } from "./run/undo.js";
import { englishRunInput, applyBarMode, abortOrRestartLesson, canResetPractice, stepLesson, loadEnglishRun, rebindEnglishEngine, startCustomLesson, loadPracticeGroup } from "./run/session.js";
import { mistakeDrill, returnFromMistakeDrill } from "./run/mistake-drill.js";
import { invalidatePracticeLayout, syncPracticeCaret, renderMaterial, renderTyped, triggerWordHint, armHintDelay, renderStrokeTip, renderStats, renderSpeakToggle } from "./run/view.js";
import { activeWindow, setBarsTyping, stopTimer, syncVoiceLock, showPracticeStage, syncPromptPrecache, speakCurrent, showCustomLesson, collapseSidebarForLesson } from "./run/stage.js";
export { startMistakeDrill, isMistakeDrillActive, returnFromMistakeDrill, dismissMistakeDrill } from "./run/mistake-drill.js";
export { loadPracticeGroup, canResetPractice } from "./run/session.js";

export function setHistoryOpen(open) {
    practice.historyOpen = !!open;
    if (open) stopTimer();
    syncPromptPrecache();
}

/** The shown run's Learning scheduler, or null. */
export function currentLearningRun() { return practice.learn; }

function wireControls() {
    const input = document.getElementById("practiceInput");
    if (input && !input.dataset.wired) {
        input.dataset.wired = "1";
        input.addEventListener("input", (e) => {
            if (englishLive()) { englishText.onInput(e); return; }
            // Raw strokes write this field themselves; with no link it is refused.
            drillLinkBlocked();
        });
        let lastBackspaceAt = 0;
        input.addEventListener("keydown", (e) => {
            if (practice.summaryOpen) {
                e.preventDefault();
                return;
            }
            if (e.key === "Enter") {
                e.preventDefault();
                if (e.shiftKey) speakCurrent(true);
                return;
            }
            // Book's engine owns English editing: Backspace stays inside the typed text.
            if (e.key === "Backspace" && !englishLive()) {
                const target = e.target;
                const now = e.timeStamp || performance.now();
                const burst = e.repeat || now - lastBackspaceAt < 80;
                lastBackspaceAt = now;
                // With the Plover stream connected, `*` arrives as a stroke; Plover's own
                // backspaces into this field must not undo a second time.
                // Without raw strokes a drill takes no input (see the input listener).
                if (getEngineMode() === "plover" || !hasRawStenoStream()) {
                    e.preventDefault();
                    return;
                }
                if (!target.value || (target.selectionStart === 0 && target.selectionEnd === 0)) {
                    e.preventDefault();
                    // Plover's `*` sends one backspace per character; only the first one that
                    // lands on an empty field may step back a word.
                    if (!burst) executeStenoUndo({ source: "keyboard" });
                }
            }
        });
    }
    const canvas = document.getElementById("practiceCanvas");
    if (canvas && !canvas.dataset.focusWired) {
        canvas.dataset.focusWired = "1";
        canvas.addEventListener("click", () => document.getElementById("practiceInput")?.focus());
    }

    const bind = (id, fn) => {
        const el = document.getElementById(id);
        if (el && !el.dataset.wired) {
            el.dataset.wired = "1";
            el.addEventListener("click", fn);
        }
    };

    const toggleSpeak = () => {
        practice.speakOnAdvance = !practice.speakOnAdvance;
        saveZone("practice.drawer", { speak: practice.speakOnAdvance }).catch((err) => console.warn("[Practice] Speak not saved:", err));
        renderSpeakToggle();
        if (practice.speakOnAdvance) speakCurrent(true);
        else stopPromptSpeech();
    };

    bind("practiceSpeakToggle", toggleSpeak);
    bind("practiceBarSpeak", toggleSpeak);
    bind("practiceSayBtn", () => speakCurrent(true));
    bind("practiceBarSay", () => speakCurrent(true));
    bind("practiceBarHint", triggerWordHint);
    bind("practiceHintBtn", triggerWordHint);
    bind("practiceRestartBtn", restartCurrentLesson);
    bind("practiceBarRestart", restartCurrentLesson);
    bind("practiceResetBtn", restartCurrentLesson);
    bind("practiceMistakeDrillReturn", returnFromMistakeDrill);
    bind("practicePrevBtn", () => stepLesson(-1));
    bind("practiceNextBtn", () => stepLesson(1));
    bind("practiceAddLessonBtn", () => openLessonEditor({ group: state.practiceGroup }));
    initLessonEditor({ show: showCustomLesson, start: startCustomLesson });
    document.addEventListener("practice-lesson-renamed", (e) => {
        if (!e.detail?.current) return;
        practice.lessonTitle = e.detail.to.lesson;
        renderStats();
    });
    document.addEventListener("practice-apply-lesson", (e) => {
        const group = e.detail?.group;
        const lesson = e.detail?.lesson;
        if (!group || !lesson) return;
        loadPracticeGroup(group, lesson).catch((err) => console.error(err));
    });
    setLessonRestarter(abortOrRestartLesson, canResetPractice);
    const say = document.getElementById("practiceSayBtn");
    if (say && !say.dataset.dbl) {
        say.dataset.dbl = "1";
        say.addEventListener("dblclick", () => document.getElementById("practiceInput")?.focus());
    }
    if (!window.__customLessonEscWired) {
        window.__customLessonEscWired = true;
        window.addEventListener("keydown", (e) => {
            if (e.key !== "Escape" || e.defaultPrevented) return;
            const customPage = document.getElementById("customLessonPage");
            if (!isElementVisible(customPage)) return;
            if (hasBlockingOverlay({ exclude: customPage, includeMenus: true })) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            showCustomLesson(false);
        }, true);
    }
}

export function initPractice() {
    let restoreTranslator = null;
    let restoreTape = null;
    const rubyStyle = document.createElement("style");
    rubyStyle.textContent = RUBY_CSS;
    document.head.append(rubyStyle);
    const hintSettings = () => {
        const { hints, hint_delay_ms } = feedback();
        return { timing: `${hints}:${hint_delay_ms}`, preference: multiStrokePreference() };
    };
    let seenSettings = hintSettings();
    let caretSyncFrame = 0;
    const refreshCaret = () => {
        invalidatePracticeLayout();
        syncPracticeCaret({});
        if (caretSyncFrame) cancelAnimationFrame(caretSyncFrame);
        caretSyncFrame = requestAnimationFrame(() => {
            caretSyncFrame = 0;
            syncPracticeCaret({});
        });
    };
    for (const name of ["reader-typography", "reader-geometry", "book-display-change"])
        document.addEventListener(name, () => syncPracticeCaret({}));
    const words = document.getElementById("practiceWords");
    const canvas = document.getElementById("practiceCanvas");
    if (typeof ResizeObserver !== "undefined" && (words || canvas)) {
        const resizeObserver = new ResizeObserver(refreshCaret);
        if (words) resizeObserver.observe(words);
        if (canvas) resizeObserver.observe(canvas);
    }
    window.addEventListener("resize", refreshCaret);
    window.visualViewport?.addEventListener("resize", refreshCaret);
    document.addEventListener("fullscreenchange", refreshCaret);
    document.fonts?.addEventListener?.("loadingdone", refreshCaret);
    if (typeof MutationObserver !== "undefined") {
        new MutationObserver(refreshCaret).observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-fullscreen", "data-maximized"],
        });
    }
    // The first load announces nothing, so a saved cursor style needs this sync.
    syncPracticeCaret({});
    document.addEventListener("book-practice-change", event => {
        if (event.detail.active) {
            englishText?.leave();
            englishOutlines?.release();
            stopTimer();
            stopPromptSpeech();
            closePracticeResult();
            if (!restoreTranslator) restoreTranslator = suspendStrokeBuffer();
            if (!restoreTape) restoreTape = suspendTape();
        } else {
            restoreTranslator?.();
            restoreTape?.();
            restoreTranslator = restoreTape = null;
            if (isEnglishActivity()) void loadEnglishRun();
            renderMaterial({ animate: false });
            renderStats();
        }
        syncVoiceLock();
    });
    document.addEventListener("steno-key", (event) => {
        if (practice.done || practice.summaryOpen || !practice.phrases.length || !activeWindow()) return;
        prepareRecording();
        recordPracticeEvent(event.detail.type, { code: event.detail.code, key: event.detail.key });
    });
    // Every setting Practice reads repaints from one listener, by zone.
    document.addEventListener("settings-change", ({ detail: { zone } }) => {
        if (zone === "practice.feedback" || zone === "app.steno_layout") {
            forgetCandidates();
            const next = hintSettings();
            // Ruby settings only repaint: a picked outline and a running delay stay.
            if (next.preference !== seenSettings.preference && !practice.partialStrokes.length) practice.activeOutline = "";
            if (next.timing !== seenSettings.timing) {
                practice.showHintThisWord = false;
                practice.errorRevealed = false;
                practice.errorWords.clear();
                armHintDelay();
            }
            seenSettings = next;
            renderMaterial({ animate: false });
            renderStrokeTip();
        } else if (zone === "activity.english" && isEnglishActivity() && practice.english && englishEngine() !== englishRunInput) {
            // Steno and QWERTY are different engines: the switch takes a new run at once.
            void loadEnglishRun();
        } else if (zone === "practice.run" || (zone === "activity.english" && isEnglishActivity())) {
            applyBarMode();
            renderStats();
        } else if (zone === "practice.drawer") {
            const { speak } = drawer();
            if (speak !== practice.speakOnAdvance) {
                practice.speakOnAdvance = speak;
                renderSpeakToggle();
                if (!speak) stopPromptSpeech();
            }
            renderMaterial({ animate: false });
            renderStats();
        } else if (zone === "practice.display" || zone === "app.view") {
            invalidatePracticeLayout();
            renderMaterial({ animate: false });
            renderStats();
        }
    });
    // Gap and cap changes apply to the next repeat placed. The Learning switch
    // rebuilds the run, since a Learning run and a plain one cannot be mixed; an
    // open mistake drill rebuilds its parent when it closes. English on QWERTY
    // runs without Learning, so the switch leaves it alone.
    document.addEventListener("learning-mode-change", () => {
        if (mistakeDrill || (isEnglishActivity() && englishEngine() !== "steno")) return;
        applyBarMode({ force: true });
        renderStats();
        renderMaterial({ animate: false });
    });
    // Only a live English text run in Practice types text (QWERTY, or Plover's own in
    // simple steno); Reader, Book and the chord tester keep steno.
    registerPracticeTypingPolicy(() => {
        const modal = document.getElementById("layoutSettingsModal");
        if (modal && !modal.classList.contains("hidden")) return null;
        return !state.bookPractice && englishLive() && document.body.classList.contains("practice-mode") ? englishText.kind : null;
    });
    initPracticeKeyboard();
    setEnglishEngines(new EnglishTextRun({ input: document.getElementById("practiceInput"), result: document.getElementById("englishResult"),
        continueButton: document.getElementById("englishResultContinue"),
        paint: () => renderTyped(), stats: () => renderStats(), next: () => { void loadEnglishRun(); }, typing: setBarsTyping,
        shown: (open, focus = true) => {
            if (open) { syncPracticeCaret({}); return; }
            renderMaterial(); renderStats();
            if (focus) document.getElementById("practiceInput")?.focus();
        } }), new EnglishOutlines({ getTheory, onReady: word => {
        if (englishSteno() && (word === null || practice.phrases[practice.index] === word)) renderStrokeTip();
    } }));
    document.addEventListener("practice-english-open", () => {
        collapseSidebarForLesson();
        void loadEnglishRun();
    });
    document.addEventListener("practice-activity-keep", () => {
        if (mistakeDrill) return;
        applyBarMode({ force: true });
        renderStats();
        renderMaterial({ animate: false });
    });

    document.addEventListener("custom-steno-layout-changed", () => {
        renderStrokeTip();
    });
    document.addEventListener("steno-engine-mode-changed", () => {
        renderMaterial({ animate: false });
        renderStats();
    });
    for (const name of ["steno-link-status", "steno-engine-mode-changed"]) document.addEventListener(name, event => {
        if (name === "steno-link-status" && !["plover", "plover_life"].includes(event.detail?.source)) return;
        if (!isEnglishActivity() || !practice.english || englishEngine() === englishRunInput) return;
        // English follows Plover's link: a drill with it, simple steno without it.
        // A run already typed keeps its kind; a simple run hears why its text stopped.
        const underway = englishLive() ? englishText.underway : practice.startTime !== null || practice.elapsedMs > 0;
        const finished = practice.done || practice.summaryOpen || englishText.resultOpen;
        if (!underway && !finished) rebindEnglishEngine();
        else if (underway && englishRunInput === "steno_text" && englishEngine() === "steno") showToast("Plover is linked now: start a new run to type with raw strokes", "warning");
    });
    document.addEventListener("steno-link-status", () => {
        renderMaterial({ animate: false });
        renderStats();
    });
    document.addEventListener("steno-stroke", onStenoStroke);
    document.addEventListener("steno-word", onStenoWord);
    document.addEventListener("steno-undo", onStenoUndo);
    practice.speakOnAdvance = drawer().speak;
    wireControls();
    showPracticeStage(true);
    applyBarMode();
    renderMaterial({ animate: false });
    renderStats();
    renderSpeakToggle();
    initStenoEngine().then(() => {
        forgetCandidates();
        wantEnglishOutlines();
        renderStrokeTip();
    });
    document.addEventListener("steno-dict-ready", () => {
        forgetCandidates();
        wantEnglishOutlines();
        renderStrokeTip();
    });
    document.addEventListener("practice-voice-change", syncPromptPrecache);
    document.addEventListener("reader-typography", event => {
        if (event.detail?.profile === "book") return;
        invalidatePracticeLayout();
        renderMaterial({});
    });
    document.addEventListener("reader-geometry", event => {
        if (event.detail?.profile !== "book") {
            invalidatePracticeLayout();
            renderMaterial({});
        }
    });
    document.addEventListener("settings-drawer-change", (e) => {
        if (e.detail?.open) {
            setBarsTyping(false);
        }
    });
}
