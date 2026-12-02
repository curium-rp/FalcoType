// The Practice run on screen: its state object, the settings it reads live,
// its English engines and the numbers every part of the run shares.
import { outlinePreference } from "../../steno/outline-preference.js";
import { getZone } from "../../core/settings-zones.js";
import { keyboardVisual } from "../../keyboard/profiles.js";
import { learningApplies } from "../learning/learning-switch.js";
import { accuracy } from "../../shared/run-metrics.js";
import { setRecordingContext, recordingCompletions, recordingMisses } from "../practice-recording.js";
import { expectedOutline } from "./outlines.js";
import { mistakeDrill } from "./mistake-drill.js";

export const practiceClock = () => globalThis.performance?.now?.() ?? Date.now();

export function createPracticeState() { return {
    phrases: [],
    index: 0,
    actualText: "",
    // The standing miss: { stroke, outline, step, expected, partial, letter, output, picked }.
    // Graded once: Ruby, the word, the board, the tape and the recording read this.
    // While a skipCandidate waits it is provisional, and no mistake yet.
    miss: null,
    // The last wrong output, which a retranslation may absorb (Raw counts only its new letters).
    missOutput: { seq: 0, text: "" },
    partialOutput: "",
    // Where each accepted stroke of the word left the caret.
    partialCarets: [],
    skippedWords: {},
    dirty: false,
    correct: 0,
    mistyped: 0,
    matchedChars: 0,
    elapsedMs: 0,
    startTime: null,
    timerId: null,
    lessonTitle: "",
    strokes: [],
    sourceEntries: [],
    repeatMarks: [],
    // One ID per attempt to type a word; the recording files events under it.
    attemptIds: [],
    attemptSeq: 0,
    // The run's Learning scheduler (learning/scheduler.js), or null.
    learn: null,
    // English Learning's held pool words for spacing (learning-english.js).
    englishSpacing: null,
    // The English tier this material came from; "" for a lesson.
    english: "",
    lineStart: 0,
    speakOnAdvance: false,
    promptOwner: {},
    done: false,
    showHintThisWord: false,
    errorRevealed: false,
    errorWords: new Set(),
    keystrokes: 0,
    errorChars: 0,
    extraChars: 0,
    missedChars: 0,
    hintCount: 0,
    hintSeen: false,
    noRawStroke: false,
    stopped: false,
    looseChars: 0,
    typedBuffer: "",
    lastMiss: "",
    missSeqs: [],
    get misstrokes() { return Object.fromEntries(recordingMisses().map(row => [row.word, row])); },
    get playbackLog() { return recordingCompletions(); },
    startedAt: 0,
    summaryOpen: false,
    historyOpen: false,
    resultSummary: null,
    resultSaved: false,
    resultRecordingState: null,
    strokeStep: 0,
    strokePhrase: "",
    partialStrokes: [],
    partialSeqs: [],
    skipCandidate: null,
    activeOutline: "",
    hintReady: true,
    timeLimitMs: 0,
    wordWeights: {},
    appliedModeKey: "",
    appliedMode: null,
    randomTimePass: false,
    wordBlock: [],
}; }

export let practice = createPracticeState();
/** Shows another run: a mistake drill swaps its own in, then the parent back. */
export function swapPractice(next) { practice = next; }

// Learning for the next run: the switch is on, the activity takes it, no mistake drill.
// A run in progress asks practice.learn instead.
export function learningWanted() { return !mistakeDrill && learningApplies(); }
export const learningSettings = () => getZone("practice.learning");
// English is typed on QWERTY or Steno (activity.english.input); drills on Steno.
export const qwertyTyping = () => keyboardVisual("normal") === "qwerty";
// English on QWERTY runs in Book's engine (english-qwerty.js). Practice draws its
// words in this stage, with its line and margin settings, and its live numbers.
export let englishText = null;
export const englishLive = () => !!englishText?.active;
// English on Steno is a drill whose outlines come from Book's reverse lookup
// (english-steno.js). englishRunInput: the input the shown English run was loaded for.
export let englishOutlines = null;
/** Practice's two English engines, made once at init. */
export function setEnglishEngines(text, outlines) { englishText = text; englishOutlines = outlines; }

export const englishSteno = () => !!practice.english && !englishLive();
/** Look up the current English word's outlines and the next ones. */
export function wantEnglishOutlines() {
    if (englishSteno()) englishOutlines.want(practice.phrases, practice.index);
}
export function learnStopped() { return !!practice.learn?.stopped; }

function clearDetail() {
    practice.keystrokes = 0;
    practice.errorChars = 0;
    practice.looseChars = 0;
    practice.extraChars = 0;
    practice.missedChars = 0;
    practice.hintCount = 0;
    practice.hintSeen = false;
    practice.noRawStroke = false;
    practice.stopped = false;
    practice.typedBuffer = "";
    practice.lastMiss = "";
    practice.missSeqs = [];
    practice.startedAt = 0;
}

export function resetRunStats() {
    practice.promptOwner = {};
    practice.resultSummary = null;
    practice.resultSaved = false;
    practice.resultRecordingState = null;
    practice.correct = 0;
    practice.skippedWords = {};
    practice.editing = null;
    practice.mistyped = 0;
    practice.matchedChars = 0;
    practice.elapsedMs = 0;
    practice.wordWeights = {};
    clearDetail();
}

// Practice reads its settings live from the store; settings-change repaints.
export const drawer = () => getZone("practice.drawer");
export const feedback = () => getZone("practice.feedback");
export const runSettings = () => getZone("practice.run");
export const lineDisplay = () => getZone("practice.display").line_display;

export function multiStrokePreference() {
    return outlinePreference(getZone("app.steno_layout").outline_preference);
}

// Raw without strokes, as Monkeytype's: the final text, right or wrong.
export function finalTextChars() {
    return practice.matchedChars + practice.looseChars + practice.errorChars + practice.extraChars;
}

// The space after word `index`; the last word has none, as Monkeytype's correctWord.
export function wordSpace(index) {
    return index < practice.phrases.length - 1 ? 1 : 0;
}

// Final-text letters a word left that WPM does not credit; sign -1 takes them back.
export function addLetters(letters, sign) {
    practice.looseChars = Math.max(0, practice.looseChars + sign * letters.loose);
    practice.errorChars = Math.max(0, practice.errorChars + sign * letters.wrong);
    practice.extraChars = Math.max(0, practice.extraChars + sign * letters.extra);
    practice.missedChars = Math.max(0, practice.missedChars + sign * letters.missed);
}

export function currentPhrase() {
    return practice.phrases[practice.index] || "";
}

export function wordErrorKey(index = practice.index) {
    const attemptId = practice.attemptIds[index];
    return attemptId != null ? `a:${attemptId}` : `${index}|${practice.phrases[index] || ""}`;
}

export function elapsedNow() {
    return practice.elapsedMs + (practice.startTime !== null ? practiceClock() - practice.startTime : 0);
}

export function accuracyPct() {
    return accuracy(practice.correct, practice.correct + practice.mistyped);
}

export function prepareRecording() {
    setRecordingContext({ attemptId: practice.attemptIds[practice.index], index: practice.index,
        phrase: currentPhrase(), expected: expectedOutline(practice.index), step: practice.partialStrokes.length }, elapsedNow);
}
