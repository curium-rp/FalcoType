// Undo, as Plover's `*`: one stroke or one word back, through snapshots taken
// before each stroke.
import { setPracticeTotalWords } from "../../settings/practice-settings.js";
import { resetStrokeBuffer } from "../../steno-app/steno-dict.js";
import { getEngineMode, hasRawStenoStream } from "../../steno-app/steno-engine.js";
import { addTapeLine } from "../paper-tape.js";
import { closePracticeResult } from "../practice-result.js";
import { wordLocked } from "../../shared/word-editing.js";
import { retainErrorRevealOnUndo } from "../../steno/key-highlights.js";
import { recordPracticeEvent, recordingHead, rememberRecordedMistake } from "../practice-recording.js";
import { practice, englishLive, learnStopped, feedback, currentPhrase, finalTextChars, addLetters, prepareRecording } from "./run-state.js";
import { expectedOutline, resetStrokePath } from "./outlines.js";
import { editing, drillLinkBlocked } from "./grading.js";
import { syncLearningQueue } from "./session.js";
import { armHintDelay, renderMaterial, renderStats } from "./view.js";
import { activeWindow, syncVoiceLock } from "./stage.js";

const stenoUndoStack = [];
const learningUndoPoints = [];
const UNDO_DEPTH = 500;

export function clearUndo() {
    stenoUndoStack.length = 0;
    learningUndoPoints.length = 0;
}

/** Parks both undo lists (a mistake drill starts on empty ones); the returned call puts them back. */
export function suspendUndo() {
    const undo = stenoUndoStack.splice(0), learning = learningUndoPoints.splice(0);
    return () => {
        stenoUndoStack.splice(0, stenoUndoStack.length, ...undo);
        learningUndoPoints.splice(0, learningUndoPoints.length, ...learning);
    };
}

// A Learning run may reorder its queue as a word finishes, so Undo past it
// restores the word as it stood before its first stroke.
export function pushLearningPoint() {
    const point = stenoUndoStack.find(item => item.snap.index === practice.index)?.snap || captureStenoUndo();
    learningUndoPoints.push({ ...point, typedBuffer: "", actualText: "", input: "", dirty: false,
        lastMiss: "", miss: null, missSeqs: [], partialStrokes: [], partialSeqs: [], partialCarets: [], partialOutput: "",
        skipCandidate: null, strokeStep: 0, activeOutline: "" });
    if (learningUndoPoints.length > UNDO_DEPTH) learningUndoPoints.shift();
}

export function pushUndoPoint(seq, snap) {
    stenoUndoStack.push({ seq: seq || 0, snap });
    if (stenoUndoStack.length > UNDO_DEPTH) stenoUndoStack.shift();
}

export function captureStenoUndo() {
    return {
        phrases: practice.phrases,
        strokes: practice.strokes,
        repeatMarks: practice.repeatMarks,
        attemptIds: practice.attemptIds,
        learning: practice.learn?.capture() || null,
        missSeqs: practice.missSeqs.slice(),
        index: practice.index,
        lineStart: practice.lineStart,
        typedBuffer: practice.typedBuffer,
        actualText: practice.actualText,
        dirty: practice.dirty,
        lastMiss: practice.lastMiss,
        miss: practice.miss,
        missOutput: practice.missOutput,
        partialCarets: practice.partialCarets.slice(),
        strokeStep: practice.strokeStep,
        partialStrokes: practice.partialStrokes.slice(),
        partialSeqs: practice.partialSeqs.slice(),
        partialOutput: practice.partialOutput,
        skipCandidate: practice.skipCandidate ? { ...practice.skipCandidate, strokes: [...practice.skipCandidate.strokes],
            seqs: [...practice.skipCandidate.seqs], eventIds: [...practice.skipCandidate.eventIds] } : null,
        activeOutline: practice.activeOutline,
        showHintThisWord: practice.showHintThisWord,
        hintCount: practice.hintCount,
        hintSeen: practice.hintSeen,
        correct: practice.correct,
        mistyped: practice.mistyped,
        matchedChars: practice.matchedChars,
        errorChars: practice.errorChars,
        looseChars: practice.looseChars,
        extraChars: practice.extraChars,
        missedChars: practice.missedChars,
        done: practice.done,
        summaryOpen: practice.summaryOpen,
        input: document.getElementById("practiceInput")?.value || "",
        journalHead: recordingHead(),
    };
}

function restoreStenoUndo(snap, { errorRevealed = false } = {}) {
    if (!snap) return;
    if (practice.summaryOpen && !snap.summaryOpen) closePracticeResult();
    if (snap.phrases) {
        practice.phrases = snap.phrases;
        practice.strokes = snap.strokes;
        practice.repeatMarks = snap.repeatMarks;
        practice.attemptIds = snap.attemptIds;
        setPracticeTotalWords(practice.phrases.length);
    }
    if (snap.learning && practice.learn) {
        practice.learn.restore(snap.learning);
        syncLearningQueue();
    }
    while (learningUndoPoints.length && learningUndoPoints[learningUndoPoints.length - 1].index >= snap.index) learningUndoPoints.pop();
    practice.missSeqs = (snap.missSeqs || []).slice();
    practice.index = snap.index;
    for (const index of Object.keys(practice.skippedWords)) if (Number(index) >= snap.index) delete practice.skippedWords[index];
    practice.lineStart = snap.lineStart;
    practice.typedBuffer = snap.typedBuffer || "";
    practice.actualText = snap.actualText ?? snap.typedBuffer ?? "";
    practice.dirty = !!snap.dirty;
    practice.lastMiss = snap.lastMiss || "";
    practice.miss = snap.miss || null;
    practice.missOutput = snap.missOutput || { seq: 0, text: "" };
    practice.partialCarets = (snap.partialCarets || []).slice();
    practice.strokeStep = snap.strokeStep || 0;
    practice.partialStrokes = (snap.partialStrokes || []).slice();
    practice.partialSeqs = (snap.partialSeqs || []).slice();
    practice.partialOutput = snap.partialOutput || "";
    practice.skipCandidate = snap.skipCandidate ? { ...snap.skipCandidate, strokes: [...snap.skipCandidate.strokes],
        seqs: [...snap.skipCandidate.seqs], eventIds: [...snap.skipCandidate.eventIds] } : null;
    practice.activeOutline = snap.activeOutline || "";
    practice.showHintThisWord = snap.showHintThisWord;
    const clearedReveal = !!practice.errorRevealed && !errorRevealed;
    practice.errorRevealed = !!errorRevealed;
    if (clearedReveal) armHintDelay();
    practice.hintCount = snap.hintCount || 0;
    practice.hintSeen = !!snap.hintSeen;
    practice.correct = snap.correct || 0;
    practice.mistyped = snap.mistyped || 0;
    practice.matchedChars = snap.matchedChars || 0;
    practice.errorChars = snap.errorChars || 0;
    practice.looseChars = snap.looseChars || 0;
    practice.extraChars = snap.extraChars || 0;
    practice.missedChars = snap.missedChars || 0;
    practice.done = !!snap.done;
    practice.summaryOpen = !!snap.summaryOpen;
    recordPracticeEvent("rewind", { head: snap.journalHead || 0, matchedChars: practice.matchedChars, finalChars: finalTextChars() });
    const input = document.getElementById("practiceInput");
    if (input) input.value = snap.input || "";
    renderMaterial();
    renderStats();
    syncVoiceLock();
}

function findUndoEntry(seq) {
    if (!seq) return -1;
    for (let i = stenoUndoStack.length - 1; i >= 0; i--) {
        if (stenoUndoStack[i].seq === seq) return i;
    }
    return -1;
}

function rewindTo(at, options) {
    const { snap } = stenoUndoStack[at];
    stenoUndoStack.splice(at);
    restoreStenoUndo(snap, options);
}

function currentWordHasContent() {
    const input = document.getElementById("practiceInput");
    if (practice.dirty || practice.lastMiss || practice.miss || practice.typedBuffer) return true;
    if (input && input.value) return true;
    const top = stenoUndoStack[stenoUndoStack.length - 1];
    return !!top && top.snap.index === practice.index && !practice.done;
}

function clearCurrentWord({ errorRevealed = false } = {}) {
    const input = document.getElementById("practiceInput");
    practice.dirty = false;
    practice.lastMiss = "";
    practice.missSeqs = [];
    practice.typedBuffer = "";
    practice.actualText = "";
    resetStrokePath();
    const clearedReveal = !!practice.errorRevealed && !errorRevealed;
    practice.errorRevealed = !!errorRevealed;
    if (clearedReveal) armHintDelay();
    if (input) input.value = "";
    renderMaterial();
    renderStats();
    syncVoiceLock();
}

/**
 * One undo = one step back, like Plover's `*`:
 * - a translator undo whose seq is on the stack rewinds exactly that stroke, so translator and
 *   practice stay in sync and a half-finished multi-stroke word resumes where it was;
 * - otherwise (Backspace, or translator history lost) the current word is wiped, or if it is
 *   already clean, the practice steps back to the previous word.
 */
export function executeStenoUndo(options = {}) {
    if (practice.historyOpen) return false;
    if (practice.done || practice.summaryOpen) return false;
    prepareRecording();
    const context = { attemptId: practice.attemptIds[practice.index], phrase: currentPhrase(), expected: expectedOutline(practice.index) };
    const undid = applyStenoUndo(options);
    recordPracticeEvent("undo", { ...context, seq: options.seq || 0, stroke: "*", accurate: true,
        ...(undid ? {} : { noop: true }),
        physical: hasRawStenoStream(),
        rawKeys: options.rawKeys || [], strokeId: options.strokeId || 0,
        source: options.source || "keyboard", input_mode: getEngineMode(),
        toIndex: practice.index, actual: practice.actualText, step: practice.strokeStep });
    return undid;
}

function canRewindToPreviousWord() {
    const lastCompleted = practice.playbackLog[practice.playbackLog.length - 1];
    return !wordLocked(editing(), lastCompleted?.accurate);
}

// A translator Undo rewinds to its stroke's snapshot, but never back into a
// finished word Practice keeps (a correct word without Delete Correct Words).
function undoKeepsWord(at) {
    const { snap } = stenoUndoStack[at];
    return snap.index < practice.index && !snap.autoSkip && !canRewindToPreviousWord();
}

// The translator asks before Undo steps back into a finished word: only when
// Practice rewinds into it too, or it would drop a suffix Practice still shows.
export function canReopenWord(seq) {
    const at = findUndoEntry(seq);
    return at >= 0 && !practice.done && !practice.summaryOpen && !learnStopped() && !undoKeepsWord(at);
}

function applyStenoUndo({ seq = 0 } = {}) {
    if (learnStopped()) return false;
    // Real errors stay with their original attempt, outside the undo snapshot.
    const hadError = !!(practice.lastMiss || practice.missSeqs.length || practice.dirty);
    const hadStandingError = !!(practice.miss || practice.dirty);
    const wasRevealed = !!practice.errorRevealed || hadStandingError;
    const prevIndex = practice.index;
    const timing = feedback().hints;
    const nextRevealFor = (targetIndex) => retainErrorRevealOnUndo({
        timing,
        revealed: wasRevealed,
        hadError: hadStandingError,
        sameWord: targetIndex === prevIndex,
    });
    const dismissRevealIfClean = () => {
        if (!practice.errorRevealed) return;
        if (retainErrorRevealOnUndo({ timing, revealed: true, hadError: hadStandingError, sameWord: true })) return;
        practice.errorRevealed = false;
        armHintDelay();
        renderMaterial();
    };
    const attemptId = practice.attemptIds[practice.index];
    const actual = practice.lastMiss || practice.typedBuffer || "corrected";
    const rememberCorrection = () => {
        if (hadError) rememberRecordedMistake(attemptId, actual);
    };
    const at = findUndoEntry(seq);
    if (at >= 0) {
        if (undoKeepsWord(at)) {
            dismissRevealIfClean();
            return false;
        }
        rewindTo(at, { errorRevealed: nextRevealFor(stenoUndoStack[at].snap.index) });
        rememberCorrection();
        return true;
    }
    resetStrokeBuffer();

    const latestUndo = stenoUndoStack.at(-1);
    if (!seq && latestUndo?.snap.autoSkip && latestUndo.snap.index < practice.index && !currentWordHasContent()) {
        rewindTo(stenoUndoStack.length - 1);
        rememberCorrection();
        return true;
    }

    if (currentWordHasContent()) {
        const keepReveal = nextRevealFor(prevIndex);
        let start = -1;
        for (let i = stenoUndoStack.length - 1; i >= 0 && stenoUndoStack[i].snap.index === practice.index; i--) start = i;
        if (start >= 0) rewindTo(start, { errorRevealed: keepReveal });
        rememberCorrection();
        clearCurrentWord({ errorRevealed: keepReveal });
        return true;
    }

    if (!canRewindToPreviousWord()) {
        dismissRevealIfClean();
        return false;
    }

    for (let i = stenoUndoStack.length - 1; i >= 0; i--) {
        if (stenoUndoStack[i].snap.index < practice.index) {
            rewindTo(i);
            rememberCorrection();
            return true;
        }
    }

    if (practice.learn) {
        const point = learningUndoPoints[learningUndoPoints.length - 1];
        if (point) { restoreStenoUndo(point); return true; }
        dismissRevealIfClean();
        return false;
    }
    if (practice.index > 0 && practice.playbackLog.length > 0) {
        const row = practice.playbackLog[practice.playbackLog.length - 1];
        practice.index -= 1;
        rememberCorrection();
        practice.done = false;
        // Take back everything the word added: a word completed after a mistake earned WPM too.
        if (row.accurate) practice.correct = Math.max(0, practice.correct - 1);
        else practice.mistyped = Math.max(0, practice.mistyped - 1);
        practice.matchedChars = Math.max(0, practice.matchedChars - (Number(row.credit) || 0));
        if (row.letters) addLetters(row.letters, -1);
        if (row.hinted) practice.hintCount = Math.max(0, practice.hintCount - 1);
        recordPracticeEvent("rewind", { head: row.id - 1, matchedChars: practice.matchedChars, finalChars: finalTextChars() });
        clearCurrentWord();
        return true;
    }
    dismissRevealIfClean();
    return false;
}

export function onStenoUndo(event) {
    if (englishLive() || !activeWindow()) return;
    if (practice.done || practice.summaryOpen || learnStopped() || !practice.phrases.length) return;
    if (document.activeElement && document.activeElement.tagName === "BUTTON") {
        document.activeElement.blur();
    }
    const practiceInputEl = document.getElementById("practiceInput");
    if (practiceInputEl && document.activeElement !== practiceInputEl) {
        practiceInputEl.focus();
    }
    if (drillLinkBlocked()) return;
    const seq = event.detail?.seq || 0;
    const undid = executeStenoUndo({ seq, source: event.detail?.source || "steno",
        rawKeys: event.detail?.rawKeys, strokeId: event.detail?.strokeId });
    addTapeLine({
        outline: "*",
        word: "*",
        isMiss: false,
        isUndo: true,
        noop: !undid,
        expected: "*",
        seq,
    });
}
