// The mistake drill: a run on a result's mistakes that parks its parent run
// and returns to it.
import { state } from "../../core/state.js";
import { renderIcons } from "../../core/ui.js";
import { stopPromptSpeech } from "../../reader/tts.js";
import { setPracticeTotalWords } from "../../settings/practice-settings.js";
import { resetStrokeBuffer, suspendStrokeBuffer } from "../../steno-app/steno-dict.js";
import { clearTape, suspendTape } from "../paper-tape.js";
import { closePracticeResult } from "../practice-result.js";
import { resetRecording, suspendRecording } from "../practice-recording.js";
import { createPracticeState, practice, swapPractice, learningWanted, resetRunStats, runSettings } from "./run-state.js";
import { forgetCandidates, resetStrokePath } from "./outlines.js";
import { clearUndo, suspendUndo } from "./undo.js";
import { cloneEntries, applyBarMode } from "./session.js";
import { renderMaterial, renderStats, renderSpeakToggle, renderLessonSteps } from "./view.js";
import { stopTimer, syncPracticeWakeLock, showPracticeStage, showCustomLesson } from "./stage.js";

export let mistakeDrill = null;

// origin: the result the mistakes came from, { id, reopen(hooks) }. The drill dims the
// words it gets right there (RAM only) and returns to it.
export function startMistakeDrill(rows, origin = null) {
    if (mistakeDrill || state.bookPractice) return false;
    const entries = [];
    const seen = new Set();
    (rows || []).forEach((row) => {
        const phrase = String(row.word || row.phrase || "").trim();
        if (!phrase) return;
        const stroke = String(row.expected || row.stroke || "");
        const key = `${phrase}\0${stroke}`;
        if (!seen.has(key)) entries.push({ phrase, stroke });
        seen.add(key);
    });
    if (!entries.length) return false;
    closePracticeResult();
    practice.summaryOpen = false;
    stopTimer();
    stopPromptSpeech();
    const input = document.getElementById("practiceInput");
    mistakeDrill = {
        parent: practice,
        origin,
        learning: !!practice.learn,
        input: input?.value || "",
        visible: !document.getElementById("practiceStage")?.classList.contains("hidden"),
        restoreUndo: suspendUndo(),
        restoreRecording: suspendRecording(),
        restoreTranslator: suspendStrokeBuffer(),
        restoreTape: suspendTape(),
    };
    swapPractice(createPracticeState());
    practice.sourceEntries = entries;
    practice.lessonTitle = "Practice mistakes";
    practice.speakOnAdvance = mistakeDrill.parent.speakOnAdvance;
    resetMistakeDrill();
    paintMistakeDrill();
    showCustomLesson(false);
    showPracticeStage(true);
    renderMaterial();
    renderStats();
    renderSpeakToggle();
    input?.focus();
    return true;
}

export function isMistakeDrillActive() { return !!mistakeDrill; }

function paintMistakeDrill() {
    document.body.classList.toggle("mistake-drill-active", !!mistakeDrill);
    document.getElementById("practiceMistakeDrillBar")?.classList.toggle("hidden", !mistakeDrill);
    const reset = document.getElementById("practiceResetBtn");
    if (reset) {
        reset.textContent = mistakeDrill ? "repeat" : "reset (esc)";
        reset.title = mistakeDrill ? "Repeat mistakes" : "Restart from word 1 (Esc)";
    }
    renderIcons();
}

function resetMistakeDrill() {
    stopPromptSpeech();
    stopTimer();
    resetRunStats();
    resetRecording();
    resetStrokeBuffer();
    clearTape();
    clearUndo();
    resetStrokePath();
    practice.phrases = practice.sourceEntries.map(entry => entry.phrase);
    practice.strokes = practice.sourceEntries.map(entry => entry.stroke);
    practice.attemptIds = practice.phrases.map((_, index) => index + 1);
    practice.repeatMarks = practice.phrases.map(() => false);
    practice.skippedWords = {};
    practice.editing = null;
    practice.index = 0;
    practice.lineStart = 0;
    practice.actualText = "";
    practice.dirty = false;
    practice.done = false;
    practice.showHintThisWord = false;
    practice.errorRevealed = false;
    practice.errorWords = new Set();
    practice.appliedMode = { ...runSettings(), target: "words", words: practice.phrases.length, repeat: 1, order: "default" };
    setPracticeTotalWords(practice.phrases.length);
    const input = document.getElementById("practiceInput");
    if (input) { input.value = ""; input.disabled = false; }
}

export function restartMistakeDrill() {
    if (!mistakeDrill) return;
    mistakeDrill.restarting = true;
    if (practice.summaryOpen) closePracticeResult();
    mistakeDrill.restarting = false;
    resetMistakeDrill();
    renderMaterial();
    renderStats();
    syncPracticeWakeLock();
    document.getElementById("practiceInput")?.focus();
}

/** Leaves the drill for the result its mistakes came from. */
export function returnFromMistakeDrill() { return dismissMistakeDrill({ reopen: true }); }

export function dismissMistakeDrill({ reopen = false } = {}) {
    const drill = mistakeDrill;
    if (!drill || drill.exiting) return false;
    drill.exiting = true;
    stopTimer();
    stopPromptSpeech();
    if (practice.summaryOpen) closePracticeResult();
    swapPractice(drill.parent);
    practice.summaryOpen = false;
    mistakeDrill = null;
    drill.restoreRecording();
    drill.restoreTranslator();
    drill.restoreTape();
    drill.restoreUndo();
    forgetCandidates();
    paintMistakeDrill();
    const modeChanged = drill.learning !== learningWanted();
    if (modeChanged) {
        // A settings save can roll back while the parent is parked. Rebuild under
        // the final mode before accepting input, just as a direct mode switch does.
        if (!practice.sourceEntries.length) {
            const entries = practice.learn
                ? practice.learn.originals()
                : practice.phrases.map((phrase, i) => ({ phrase, stroke: practice.strokes[i] || "" }));
            practice.sourceEntries = cloneEntries(entries);
        }
        applyBarMode({ force: true });
    }
    setPracticeTotalWords(practice.phrases.length);
    showPracticeStage(drill.visible);
    renderLessonSteps();
    renderMaterial();
    renderStats();
    renderSpeakToggle();
    const input = document.getElementById("practiceInput");
    if (input) {
        input.value = modeChanged ? practice.typedBuffer : drill.input;
        input.disabled = practice.done;
        if (drill.visible && !practice.done) input.focus();
        else input.blur();
    }
    if (drill.visible && practice.done) document.getElementById("practiceResetBtn")?.focus();
    if (reopen && drill.origin) {
        const owner = practice;
        owner.summaryOpen = true;
        if (!drill.origin.reopen({ closed() { owner.summaryOpen = false; } })) owner.summaryOpen = false;
    }
    return true;
}
