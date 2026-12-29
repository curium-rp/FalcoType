// What a run presents: building the word list from a lesson, English words
// or Learning, the bar's mode, and loading or restarting runs.
import { state } from "../../core/state.js";
import { fetchJSON } from "../../core/api.js";
import { showToast } from "../../core/ui.js";
import { stopPromptSpeech } from "../../reader/tts.js";
import { setPracticeTotalWords } from "../../settings/practice-settings.js";
import { ensureStenoDict, resetStrokeBuffer } from "../../steno-app/steno-dict.js";
import { englishBatchSize, englishEngine, englishPool, isEnglishActivity, nextEnglishWords } from "../english-run.js";
import { leaveEnglish } from "../activity-memory.js";
import { clearTape } from "../paper-tape.js";
import { setPracticeModePending } from "../practice-bars.js";
import { learningApplies } from "../learning/learning-switch.js";
import { createDrillRun, setLessonLength, snapWordCount } from "../learning/learning-drill.js";
import { ENGLISH_RESERVE, EnglishSpacing, createEnglishRun } from "../learning/learning-english.js";
import { isRepeatLike } from "../learning/scheduler.js";
import { closePracticeResult } from "../practice-result.js";
import { stopSaveMs } from "../../history/history-save-rules.js";
import { resetRecording } from "../practice-recording.js";
import { libraryNeighbor, stepLibraryLesson } from "../lesson-nav.js";
import { practice, learningWanted, learningSettings, englishText, englishLive, englishOutlines, wantEnglishOutlines, learnStopped, resetRunStats, runSettings, elapsedNow } from "./run-state.js";
import { forgetCandidates, resetStrokePath } from "./outlines.js";
import { clearUndo } from "./undo.js";
import { completeLesson } from "./finish.js";
import { mistakeDrill, restartMistakeDrill, dismissMistakeDrill } from "./mistake-drill.js";
import { renderMaterial, renderStats } from "./view.js";
import { stopTimer, syncVoiceLock, showPracticeStage, speakCurrent, showCustomLesson, collapseSidebarForLesson } from "./stage.js";

let lessonLoadRevision = 0;
export let pendingLessonLoad = 0;
export let practiceRunRevision = 0;

export let englishRunInput = "";

export let discardedAttempts = { count: 0, ms: 0 };

export function abortOrRestartLesson() {
    if (englishLive()) { if (!englishText.stop()) restartLesson(); return; }
    // A Drill Learning run restarts on reset; it never saves as stopped.
    if (mistakeDrill || practice.learn?.kind === "drill" || practice.done || practice.summaryOpen
        || elapsedNow() < stopSaveMs() || practice.correct < 1) { restartLesson(); return; }
    practice.stopped = true;
    completeLesson();
}

function phraseLen(phrase) {
    return [...String(phrase || "")].length;
}

function shuffleEntries(entries) {
    const next = entries.slice();
    for (let i = next.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [next[i], next[j]] = [next[j], next[i]];
    }
    for (let i = 1; i < next.length; i++) {
        if (next[i].phrase === next[i - 1].phrase) {
            const swapIdx = next.findIndex((e, idx) => idx > i && e.phrase !== next[i].phrase);
            if (swapIdx > 0) [next[i], next[swapIdx]] = [next[swapIdx], next[i]];
        }
    }
    return next;
}

function sortEntries(entries) {
    const { order } = runSettings();
    let next = lessonPool(entries).map((entry) => ({
        ...entry,
        phrase: entry.phrase,
        stroke: entry.stroke || "",
    }));
    if (order === "random") next = shuffleEntries(next);
    else if (order === "az") next.sort((a, b) => a.phrase.localeCompare(b.phrase, undefined, { sensitivity: "base" }) || a.phrase.localeCompare(b.phrase));
    else if (order === "za") next.sort((a, b) => b.phrase.localeCompare(a.phrase, undefined, { sensitivity: "base" }) || b.phrase.localeCompare(a.phrase));
    else if (order === "shortest") next.sort((a, b) => phraseLen(a.phrase) - phraseLen(b.phrase));
    else if (order === "longest") next.sort((a, b) => phraseLen(b.phrase) - phraseLen(a.phrase));
    return next;
}

export function cloneEntries(entries) {
    return (entries || []).map((entry) => ({
        phrase: entry.phrase,
        stroke: entry.stroke || "",
    }));
}

function copyBlock(block, copies, order) {
    const out = [];
    const n = Math.max(1, copies);
    const isRandom = order === "random";
    if (isRandom) {
        for (let i = 0; i < n; i++) {
            for (const entry of block) {
                out.push({ phrase: entry.phrase, stroke: entry.stroke || "" });
            }
        }
        return shuffleEntries(out);
    }
    for (const entry of block) {
        for (let i = 0; i < n; i++) {
            out.push({ phrase: entry.phrase, stroke: entry.stroke || "" });
        }
    }
    return out;
}


function wordsModeEntries(entries) {
    const run = runSettings();
    const set = sortEntries(entries).slice(0, run.words);
    practice.wordBlock = set;
    return copyBlock(set, run.repeat, run.order);
}

/**
 * Learning Mode curriculum: a shuffled single pass, word count snapped to the lesson.
 * The practice bar's sort, shuffle, repeat and time settings never apply here; adaptive
 * repeats are the only thing that grows the list. Every fresh run samples across the full
 * lesson, including ordinary lessons.
 */
function learningEntries(entries) {
    const pool = shuffleEntries(cloneEntries(lessonPool(entries)));
    const set = pool.slice(0, snapWordCount(runSettings().words, pool.length));
    practice.wordBlock = set;
    return cloneEntries(set);
}

function setPresentedEntries(entries) {
    // An unfinished attempt belongs to the next completed run, as Monkeytype's restarts do.
    const ms = elapsedNow();
    // A finished or stopped run is saved, so the tally starts over after it.
    if (practice.done) discardedAttempts = { count: 0, ms: 0 };
    else if (ms > 0) discardedAttempts = { count: discardedAttempts.count + 1, ms: discardedAttempts.ms + ms };
    if (practice.summaryOpen) closePracticeResult();
    practice.summaryOpen = false;
    practiceRunRevision++;
    stopPromptSpeech();
    practice.promptOwner = {};
    practice.phrases = entries.map((entry) => entry.phrase);
    practice.strokes = entries.map((entry) => entry.stroke || "");
    practice.skippedWords = {};
    practice.editing = null;
    practice.lineStart = 0;
    practice.actualText = "";
    practice.dirty = false;
    practice.showHintThisWord = false;
    practice.errorRevealed = false;
    practice.errorWords = new Set();
    practice.done = false;
    stopTimer();
    resetRunStats();
    practice.index = 0;
    const input = document.getElementById("practiceInput");
    if (input) { input.value = ""; input.disabled = false; }
    clearUndo();
    resetStrokeBuffer();
    practice.missOutput = { seq: 0, text: "" };
    practice.missSeqs = [];
    resetStrokePath();
    clearTape();
    practice.repeatMarks = entries.map(() => false);
    resetRecording();
    practice.learn = null;
    practice.attemptSeq = 0;
    if (learningWanted()) {
        practice.learn = newLearningRun(entries);
        syncLearningQueue();
    } else {
        practice.attemptIds = entries.map(() => ++practice.attemptSeq);
    }
    practice.resultSummary = null;
    practice.resultSaved = false;
    practice.resultRecordingState = null;
    if (learnStopped()) {
        practice.summaryOpen = false;
        completeLesson();
    }
    setPracticeTotalWords(practice.phrases.length);
    syncVoiceLock();
}

// Drill: the lesson's shuffled pass. English: the pool's words, spaced with new
// ones when a repeat finds no slot.
function newLearningRun(entries) {
    if (!practice.english) return createDrillRun(entries, learningSettings);
    const pool = practice.english;
    practice.englishSpacing ||= new EnglishSpacing({ more: count => nextEnglishWords(pool, count) });
    return createEnglishRun(entries, { settings: learningSettings, spacing: practice.englishSpacing });
}

function lessonPool(entries) {
    return (entries || []).filter((entry) => String(entry.phrase || "").trim());
}

function sortIsRandom() {
    return (practice.appliedMode || runSettings()).order === "random" || !!practice.english;
}

export function nextTimePass() {
    const block = practice.wordBlock || [];
    if (!block.length) return [];
    if (!practice.randomTimePass) return cloneEntries(block);
    const pass = shuffleEntries(cloneEntries(block));
    const tail = practice.phrases[practice.phrases.length - 1];
    if (pass.length > 1 && pass[0].phrase === tail) {
        const swap = pass.findIndex((entry) => entry.phrase !== tail);
        if (swap > 0) [pass[0], pass[swap]] = [pass[swap], pass[0]];
    }
    return pass;
}

function timeSeedEntries(entries) {
    const pass = sortEntries(entries);
    practice.randomTimePass = sortIsRandom();
    practice.wordBlock = cloneEntries(pass);
    return cloneEntries(pass);
}

function composePresented(entries) {
    const run = runSettings();
    applyRunModeSettings(run);
    setLessonLength(lessonPool(entries).length);
    if (learningWanted() && !practice.english) return learningEntries(entries);
    // English words come shuffled from the pool: no sort, no repeat.
    if (practice.english) {
        practice.randomTimePass = true;
        practice.wordBlock = cloneEntries(lessonPool(entries));
        return cloneEntries(practice.wordBlock);
    }
    return run.target === "time" ? timeSeedEntries(entries) : wordsModeEntries(entries);
}

function recomposePresentedMaterial() {
    if (!practice.sourceEntries.length) return false;
    setPresentedEntries(composePresented(practice.sourceEntries));
    return true;
}

function modeShapeKey(run = runSettings()) {
    if (learningApplies()) return ["learn", isEnglishActivity() ? englishPool() : "", run.words].join("|");
    if (isEnglishActivity()) return ["english", englishEngine(), englishPool(), run.target, run.time_seconds, run.words].join("|");
    return ["practice", run.target, run.time_seconds, run.words, run.repeat, run.order].join("|");
}

// The run as it is played: Learning counts words, once, in random order (a Drill
// and English on Steno alike), whatever the bar holds for plain runs.
function effectiveRun(run = runSettings()) {
    return learningApplies() ? { ...run, target: "words", repeat: 1, order: "random" } : run;
}

function applyRunModeSettings(run = runSettings()) {
    const applied = effectiveRun(run);
    practice.appliedMode = { ...applied };
    practice.appliedModeKey = modeShapeKey(run);
    const repeat = practice.english ? 1 : applied.repeat;
    practice.timeLimitMs = applied.target === "time" ? applied.time_seconds * repeat * 1000 : 0;
    setPracticeModePending(false);
}

/** `force` rebuilds even mid-run: used when switching Practice <-> Learning, which cannot be mixed. */
export function applyBarMode({ force = false } = {}) {
    if (mistakeDrill) return;
    const live = practice.startTime !== null || practice.elapsedMs > 0;
    const key = modeShapeKey();
    if (!force && (live || practice.done || practice.summaryOpen)) {
        setPracticeModePending(key !== practice.appliedModeKey);
        return;
    }
    if (force && practice.summaryOpen) closePracticeResult();
    setPracticeModePending(false);
    if (!force && key === practice.appliedModeKey) return;
    // An English run sizes its batch to the mode, so a change takes new words.
    if (isEnglishActivity()) {
        if (!practice.english) { applyRunModeSettings(); return; }
        void loadEnglishRun();
        return;
    }
    // Left English for another activity that keeps the shown words: leave its engine and lookups.
    if (practice.english) { englishText.leave(); englishOutlines.release(); practice.english = ""; }
    if (!practice.sourceEntries.length) {
        applyRunModeSettings();
        if (force && practice.phrases.length) restartLesson();
        return;
    }
    recomposePresentedMaterial();
    renderMaterial();
}

export function stepLesson(delta) {
    if (mistakeDrill || !libraryNeighbor(delta)) return;
    if (practice.summaryOpen) closePracticeResult();
    stepLibraryLesson(delta);
}

// Practice's word lists follow the Learning queue after every change to it.
export function syncLearningQueue() {
    const entries = practice.learn.queue;
    practice.phrases = entries.map(entry => entry.phrase);
    practice.strokes = entries.map(entry => entry.stroke || "");
    practice.repeatMarks = entries.map(isRepeatLike);
    practice.attemptIds = entries.map(entry => entry.attemptId);
    setPracticeTotalWords(entries.length);
}

export function appendEntries(entries, marked) {
    if (!entries.length) return;
    practice.phrases = practice.phrases.concat(entries.map((entry) => entry.phrase));
    practice.strokes = practice.strokes.concat(entries.map((entry) => entry.stroke || ""));
    practice.repeatMarks = practice.repeatMarks.concat(entries.map(() => marked));
    practice.attemptIds = practice.attemptIds.concat(entries.map(() => ++practice.attemptSeq));
    setPracticeTotalWords(practice.phrases.length);
}

export function canResetPractice() {
    if (state.bookPractice) return false;
    if (mistakeDrill) return true;
    if (sortIsRandom()) return true;
    const inputVal = document.getElementById("practiceInput")?.value;
    return practice.done || practice.index > 0 || practice.startTime !== null
        || practice.elapsedMs > 0 || practice.dirty || Boolean(practice.typedBuffer)
        || Boolean(inputVal);
}

export function restartLesson() {
    stopPromptSpeech();
    if (mistakeDrill) { restartMistakeDrill(); return; }
    if (isEnglishActivity()) { void loadEnglishRun(); return; }
    lessonLoadRevision++;
    pendingLessonLoad = 0;
    clearUndo();
    resetStrokeBuffer();
    resetStrokePath();
    clearTape();
    if (practice.summaryOpen) closePracticeResult();
    practiceRunRevision++;
    if (!practice.sourceEntries.length && !practice.phrases.length) return;
    if (practice.sourceEntries.length) {
        recomposePresentedMaterial();
    } else if (practice.learn) {
        setPresentedEntries(shuffleEntries(cloneEntries(practice.learn.originals())));
    } else {
        applyRunModeSettings();
        stopTimer();
        resetRunStats();
        practice.index = 0;
        practice.lineStart = 0;
        practice.actualText = "";
        practice.dirty = false;
        practice.done = false;
        practice.showHintThisWord = false;
        practice.errorRevealed = false;
        practice.errorWords = new Set();
        resetRecording();
        practice.learn = null;
        practice.attemptSeq = 0;
        practice.attemptIds = practice.phrases.map(() => ++practice.attemptSeq);
        practice.repeatMarks = practice.phrases.map(() => false);
        const input = document.getElementById("practiceInput");
        if (input) input.value = "";
    }
    const input = document.getElementById("practiceInput");
    if (input) {
        input.disabled = false;
        input.focus();
    }
    renderMaterial({ animate: false, snap: true });
    renderStats();
    speakCurrent(false);
}

function strokesToEntries(strokes) {
    if (!strokes || typeof strokes !== "object" || Array.isArray(strokes)) return [];
    return Object.entries(strokes).map(([phrase, stroke]) => ({
        phrase,
        stroke: String(stroke || ""),
    }));
}

function mountEnglishRun(pool, { resetState = null, reveal = false } = {}) {
    stopPromptSpeech();
    clearUndo();
    resetStrokeBuffer();
    resetStrokePath();
    clearTape();
    if (practice.summaryOpen) closePracticeResult();
    practiceRunRevision++;
    resetState?.();
    recomposePresentedMaterial();
    stopTimer();
    const run = runSettings();
    englishRunInput = englishEngine();
    // Steno: a drill on Practice's engine, outlines from reverse lookup. QWERTY and
    // simple steno (Plover with no link): Book's engine.
    if (englishRunInput === "steno") {
        englishText.leave();
        forgetCandidates();
        wantEnglishOutlines();
    } else {
        englishOutlines.release();
        englishText.begin({ words: practice.phrases, pool, mode: run.target === "time" ? "time" : "words", seconds: run.time_seconds, kind: englishRunInput });
    }
    if (reveal) {
        showCustomLesson(false);
        showPracticeStage(true);
    }
    renderMaterial({ animate: false, snap: true });
    renderStats();
    if (reveal) document.dispatchEvent(new CustomEvent("practice-lesson-change"));
    document.getElementById("practiceInput")?.focus();
}

// The English activity's run: the next words of the tier, no lesson. Every
// load (start, restart, mode or tier change) takes new words.
export async function loadEnglishRun() {
    if (mistakeDrill || state.bookPractice) return;
    const revision = ++lessonLoadRevision;
    pendingLessonLoad = revision;
    const pool = englishPool();
    // Learning plays Words, and holds pool words back to space repeats near the end.
    const size = englishBatchSize(effectiveRun()), reserve = learningWanted() ? ENGLISH_RESERVE : 0;
    let entries;
    try {
        entries = await nextEnglishWords(pool, size + reserve);
    } catch (err) {
        if (revision === lessonLoadRevision) showToast("Could not load English words", "error");
        console.warn("[English] Words not loaded:", err);
        return;
    } finally {
        if (pendingLessonLoad === revision) pendingLessonLoad = 0;
    }
    if (revision !== lessonLoadRevision || !isEnglishActivity()) return;
    mountEnglishRun(pool, {
        reveal: true,
        resetState() {
            practice.englishSpacing = reserve ? new EnglishSpacing({ words: entries.slice(size), more: count => nextEnglishWords(pool, count) }) : null;
            practice.sourceEntries = entries.slice(0, size);
            practice.english = pool;
            practice.historyIdentity = null;
            practice.lessonTitle = `English ${pool}`;
            state.practiceGroup = "";
            state.practiceLesson = "";
        },
    });
}

/** Rebind an unstarted English run to the current steno/text engine without re-rolling words. */
export function rebindEnglishEngine() {
    if (mistakeDrill || state.bookPractice || !isEnglishActivity() || !practice.english || !practice.sourceEntries.length) return;
    if (englishEngine() === englishRunInput) return;
    mountEnglishRun(practice.english);
}

export function startCustomLesson(entries, title, groupName, lessonName, historyIdentity = null) {
    lessonLoadRevision += 1;
    pendingLessonLoad = 0;
    dismissMistakeDrill();
    leaveEnglish();
    englishText?.leave();
    englishOutlines?.release();
    practice.english = "";
    practice.sourceEntries = entries.map((entry) => ({
        phrase: entry.phrase,
        stroke: entry.stroke || "",
    }));
    practice.historyIdentity = historyIdentity || { source_key: crypto.randomUUID() };
    practice.lessonTitle = title || lessonName || groupName || "Custom";
    state.practiceGroup = groupName || "";
    state.practiceLesson = lessonName || "";
    recomposePresentedMaterial();
    showCustomLesson(false);
    showPracticeStage(true);
    collapseSidebarForLesson();
    ensureStenoDict();
    renderMaterial({ animate: false, snap: true });
    renderStats();
    document.dispatchEvent(new CustomEvent("practice-lesson-change"));
    document.getElementById("practiceInput")?.focus();
}

export async function loadPracticeGroup(group, lesson) {
    const revision = ++lessonLoadRevision;
    pendingLessonLoad = revision;
    // A later selection cancels this response.
    const current = () => revision === lessonLoadRevision;
    let data;
    try {
        data = await fetchJSON(
            `/api/practice/groups/${encodeURIComponent(group)}/${encodeURIComponent(lesson)}`,
        );
    } catch (err) {
        if (!current()) return false;
        showToast("Could not load lesson", "error");
        throw err;
    } finally {
        if (pendingLessonLoad === revision) pendingLessonLoad = 0;
    }
    if (!current()) return false;
    const entries = strokesToEntries(data?.strokes);
    if (!entries.length) {
        showToast("This lesson has no words");
        return false;
    }
    startCustomLesson(entries, data?.lesson || lesson, data?.group || group, data?.lesson || lesson, data?.history_identity);
    return true;
}
