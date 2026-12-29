// The Practice stage around the run: shown or hidden, the clock, the voice
// lock, prompt speech and the custom lesson page.
import { state } from "../../core/state.js";
import { typingOwnsInput } from "../../core/overlays.js";
import { setSidebarDocked } from "../../shell/sidebar.js";
import { speakPrompt, stopPromptSpeech, preCachePrompts, stopPromptPrecache } from "../../reader/tts.js";
import { getZone } from "../../core/settings-zones.js";
import { isWindowActive } from "../../steno-app/steno-engine.js";
import { closeLessonEditor } from "../lesson-editor.js";
import { paintTape } from "../paper-tape.js";
import { recordPracticeEvent } from "../practice-recording.js";
import { holdVoiceLock } from "../../core/voice-lock.js";
import { practiceClock, practice, englishText, englishLive, learnStopped, currentPhrase, prepareRecording, elapsedNow } from "./run-state.js";
import { completeLesson } from "./finish.js";
import { renderStats } from "./view.js";

export function activeWindow() {
    if (state.bookPractice || practice.historyOpen) return false;
    let windowActive = true;
    try {
        windowActive = typeof isWindowActive === "function" ? isWindowActive() : true;
    } catch (e) {
        windowActive = true;
    }
    return typingOwnsInput(document.getElementById("practiceInput"), windowActive);
}

let barsTyping = null;
export function setBarsTyping(typing) {
    const isTyping = !!typing;
    if (barsTyping !== isTyping) {
        barsTyping = isTyping;
        document.getElementById("practiceBars")?.classList.toggle("is-typing", isTyping);
        document.getElementById("practiceBookReturn")?.classList.toggle("is-typing", isTyping);
        document.getElementById("voiceSettingsBtn")?.classList.toggle("is-typing", isTyping);
        document.getElementById("practiceSettingsBtn")?.classList.toggle("is-typing", isTyping);
        document.querySelectorAll(".voice-settings-button").forEach((btn) => {
            btn.classList.toggle("is-typing", isTyping);
        });
    }
    syncVoiceLock();
}

// From the first keystroke to the end of a run, the voice it speaks with stays put.
export function syncVoiceLock() {
    const underway = englishLive() ? englishText.underway : practice.startTime !== null || practice.elapsedMs > 0;
    holdVoiceLock("practice", !state.bookPractice && !practice.done && !practice.summaryOpen && underway);
}

export function stopTimer() {
    setBarsTyping(false);
    if (practice.timerId) {
        clearInterval(practice.timerId);
        practice.timerId = null;
    }
    if (practice.startTime !== null) {
        const elapsed = elapsedNow();
        practice.elapsedMs = elapsed;
        practice.startTime = null;
        recordPracticeEvent("pause", {}, practice.elapsedMs);
    }
}

export function tickTimeLimit() {
    if (!practice.timeLimitMs || practice.done || practice.summaryOpen) return;
    if (practice.startTime === null && practice.elapsedMs <= 0) return;
    if (elapsedNow() < practice.timeLimitMs) return;
    completeLesson();
}

export function startTimer() {
    if (practice.startTime !== null) return;
    setBarsTyping(true);
    practice.startTime = practiceClock();
    if (!practice.startedAt) practice.startedAt = Date.now();
    prepareRecording();
    recordPracticeEvent("resume", {}, practice.elapsedMs);
    if (practice.timerId) clearInterval(practice.timerId);
    practice.timerId = setInterval(renderStats, 250);
}

export function showPracticeStage(show) {
    const stage = document.getElementById("practiceStage");
    const textContent = document.getElementById("textContent");
    const emptyState = document.getElementById("emptyState");
    const bar = document.getElementById("practiceBar");
    if (!show) stopPromptSpeech();
    if (stage) stage.classList.toggle("hidden", !show);
    if (bar) bar.classList.toggle("is-active", show);
    document.body.classList.toggle("practice-mode", show);
    if (show) {
        emptyState?.classList.add("hidden");
        textContent?.classList.add("practice-hidden");
        document.getElementById("controls")?.classList.add("hidden");
        requestAnimationFrame(() => document.getElementById("practiceInput")?.focus());
    } else {
        textContent?.classList.remove("practice-hidden");
    }
    syncVoiceLock();
    paintTape();
}

export function syncPromptPrecache() {
    const host = document.getElementById("practiceWords");
    const word = host?.querySelector(`.mt-word[data-index="${practice.index}"]`);
    if (state.bookPractice || !practice.speakOnAdvance || practice.done || practice.historyOpen || learnStopped()
        || !word || word.dataset.word !== currentPhrase() || !host.getClientRects().length
        || getComputedStyle(host).visibility === "hidden") {
        stopPromptPrecache();
        return false;
    }
    preCachePrompts(practice.phrases, practice.index, practice.promptOwner);
    return true;
}

export function speakCurrent(force) {
    if (state.bookPractice) return;
    if (learnStopped()) return;
    if (!force && !practice.speakOnAdvance) return;
    const phrase = currentPhrase();
    if (!phrase) return;
    if (practice.speakOnAdvance && !syncPromptPrecache()) return;
    speakPrompt(phrase);
}

export function showCustomLesson(show) {
    document.getElementById("customLessonPage")?.classList.toggle("hidden", !show);
    document.getElementById("practiceTransport")?.classList.toggle("is-hidden", show);
    document.getElementById("practiceBars")?.classList.toggle("hidden", show);
    document.getElementById("voiceSettingsBtn")?.classList.toggle("hidden", show);
    document.getElementById("practiceSettingsBtn")?.classList.toggle("hidden", show);
    document.querySelectorAll(".voice-settings-button").forEach((btn) => {
        btn.classList.toggle("hidden", show);
    });
    document.querySelector(".lesson-canvas")?.classList.toggle("hidden", show);
    document.querySelector(".lesson-footer")?.classList.toggle("hidden", show);
    document.querySelector(".lesson-fineprint")?.classList.toggle("hidden", show);
    if (show) {
        stopPromptSpeech();
        document.getElementById("practiceScores")?.classList.add("hidden");
        document.getElementById("paperTape")?.classList.add("hidden");
    } else {
        closeLessonEditor();
        renderStats();
        requestAnimationFrame(() => document.getElementById("practiceInput")?.focus());
    }
    paintTape();
    if (!show) syncPromptPrecache();
}

// Sidebar on auto: a lesson, document or English run opening collapses it.
// Restarts and next batches do not, so a sidebar opened during a run stays.
export function collapseSidebarForLesson() {
    if (getZone("practice.display").sidebar === "show") return;
    setSidebarDocked(false);
}
