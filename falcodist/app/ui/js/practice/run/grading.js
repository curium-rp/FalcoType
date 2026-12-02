// Typed text and strokes against the current word: matching, skips, misses
// and moving on to the next word.
import { state } from "../../core/state.js";
import { helperCharacters } from "../../steno/text.js";
import { caretWord } from "../../caret/stroke-caret.js";
import { showToast } from "../../core/ui.js";
import { markWordBoundary, normalizeOutline } from "../../steno-app/steno-dict.js";
import { getEngineMode, hasRawStenoStream } from "../../steno-app/steno-engine.js";
import { addTapeLine, reassignTapeLines } from "../paper-tape.js";
import { markMistakeCleared } from "../practice-result.js";
import { insertedCharacters } from "../practice-metrics.js";
import { letterOutcome } from "../../shared/run-metrics.js";
import { decideSkip, editingPolicy } from "../../shared/word-editing.js";
import { setRecordingContext, recordPracticeEvent, recordedStrokeIds, recordedAttemptMistake, rememberRecordedMistake } from "../practice-recording.js";
import { practiceLetters, skippedLetters } from "../practice-letters.js";
import { practice, englishLive, wantEnglishOutlines, learnStopped, drawer, currentPhrase, wordErrorKey, wordSpace, finalTextChars, addLetters, prepareRecording, elapsedNow } from "./run-state.js";
import { outlineParts, followsPath, candidateOutlines, livePaths, activeOutline, expectedOutline, resetStrokePath, writtenSoFar, strokeCaret, drawnCaret, gradeMiss } from "./outlines.js";
import { pushLearningPoint, pushUndoPoint, captureStenoUndo, canReopenWord } from "./undo.js";
import { nextTimePass, syncLearningQueue, appendEntries, restartLesson } from "./session.js";
import { completeLesson } from "./finish.js";
import { mistakeDrill } from "./mistake-drill.js";
import { caretActivity, renderMaterial, renderTyped, renderStats } from "./view.js";
import { activeWindow, startTimer, tickTimeLimit, speakCurrent } from "./stage.js";

function expectedForMatch(phrase, settings) {
    if (!phrase) return "";
    if (settings.space_match === "before") {
        if (practice.index === 0 && practice.actualText && !practice.actualText.startsWith(" ")) {
            return phrase;
        }
        return " " + phrase;
    }
    if (settings.space_match === "after") return phrase + " ";
    return phrase;
}

function charsEqual(a, b, caseSensitive) {
    if (caseSensitive) return a === b;
    return a.toUpperCase() === b.toUpperCase();
}

/** matchSplitText: space_match before/after pads expected; off ignores spaces. */
function matchSplit(expected, actual, settings) {
    const caseSensitive = !!settings.case_sensitive;
    const spaceOff = settings.space_match === "off";
    const exp = expected.split("");
    const act = String(actual || "").split("");
    let i = 0;
    let j = 0;
    while (i < exp.length && j < act.length) {
        if (spaceOff) {
            while (i < exp.length && exp[i] === " ") i += 1;
            while (j < act.length && act[j] === " ") j += 1;
            if (i >= exp.length || j >= act.length) break;
        }
        if (!charsEqual(exp[i], act[j], caseSensitive)) break;
        i += 1;
        j += 1;
    }
    if (spaceOff) {
        while (i < exp.length && exp[i] === " ") i += 1;
        while (j < act.length && act[j] === " ") j += 1;
    }
    return {
        matchedExpected: expected.slice(0, i),
        unmatchedExpected: expected.slice(i),
        matchedActual: act.slice(0, j).join(""),
        unmatchedActual: act.slice(j).join(""),
    };
}

export function currentSplit() {
    const settings = drawer();
    const expected = expectedForMatch(currentPhrase(), settings);
    return matchSplit(expected, practice.actualText, settings);
}

export function currentLetters(split) {
    return practiceLetters(currentPhrase(), split, letterOptions());
}

function letterOptions() {
    const caseSensitive = !!drawer().case_sensitive;
    return { equal: (a, b) => charsEqual(a, b, caseSensitive), written: writtenSoFar(), miss: practice.miss };
}

// Drills (Learning too, English with Learning included) grade raw strokes: the
// Helper follows each stroke of a multi-stroke word, and misses and repeats come
// from them. Plover with no link only types text, so any steno into a drill is
// refused: a toast says why and the run goes back to its start, as Esc.
let linkNoticeAt = -Infinity;
export function drillLinkBlocked() {
    if (englishLive() || hasRawStenoStream()) return false;
    const input = document.getElementById("practiceInput");
    if (input) input.value = "";
    if (practice.done || practice.summaryOpen || practice.historyOpen || state.bookPractice || !practice.phrases.length) return true;
    if (performance.now() - linkNoticeAt >= 2000) {
        linkNoticeAt = performance.now();
        showToast(getEngineMode() === "plover_life" ? "Drills need raw strokes: connect Plover-life, then type" :
            "Drills need raw strokes: turn on Plover's WebSocket link, then type", "warning");
    }
    if (practice.startTime !== null || practice.elapsedMs > 0 || practice.index > 0 || practice.typedBuffer) restartLesson();
    return true;
}

function outlineGrew(previous, next) {
    const older = String(previous || "").trim();
    const newer = String(next || "").trim();
    if (!older || !newer) return false;
    const parts = newer.split("/");
    for (let start = 0; start < parts.length; start += 1) {
        for (let end = start + 1; end <= parts.length; end += 1) {
            if (parts.slice(start, end).join("/") === older) return true;
        }
    }
    return false;
}

/**
 * A miss is forgiven only when the finishing outline absorbed the strokes that caused it
 * (suffix attached to the stem, translator re-reading them as one outline); an unrelated miss stays.
 */
function forgiveMisses(absorbed, stroked) {
    recordPracticeEvent("forgive", { seqs: absorbed });
    if (practice.missSeqs.length) {
        practice.missSeqs = practice.missSeqs.filter((item) => !absorbed.includes(item));
        if (!practice.missSeqs.length) {
            practice.dirty = false;
            practice.lastMiss = "";
        }
    } else if (outlineGrew(practice.lastMiss, stroked)) {
        recordPracticeEvent("forgive", { seqs: [] });
        practice.dirty = false;
        practice.lastMiss = "";
    }
}

function advancePhrase(accurate, matchedLen, { skipped = false } = {}) {
    if (learnStopped()) return;
    if (practice.learn) pushLearningPoint();
    if (practice.startTime === null) startTimer();
    const phrase = currentPhrase();
    const expected = expectedOutline(practice.index);
    const attemptId = practice.attemptIds[practice.index];
    prepareRecording();
    // A Learning miss stays with its attempt, so Undo cannot turn it into a clean one.
    if (!accurate && practice.learn && attemptId) rememberRecordedMistake(attemptId, String(practice.lastMiss || "skipped"));
    const remembered = recordedAttemptMistake(attemptId);
    accurate = accurate && !remembered;
    if (mistakeDrill?.origin && practice.sourceEntries[practice.index]) {
        markMistakeCleared(mistakeDrill.origin.id, practice.sourceEntries[practice.index], accurate && !skipped);
    }
    const actual = practice.lastMiss || (skipped ? "" : remembered) || "";
    const elapsed = elapsedNow();
    // A word earns its letters and its space; Raw counts the space after a skipped word too.
    const space = wordSpace(practice.index);
    // Letters by their final state, as Monkeytype. A word only finishes right or
    // skipped, so a corrected letter is not wrong; only a skip leaves wrong letters.
    // A skipped word's correct letters and its space stay in the final text (Raw), not WPM.
    let letters = null;
    if (skipped) {
        practice.skippedWords[practice.index] = skippedLetters(phrase, { ...letterOptions(), typed: practice.typedBuffer.trim() });
        const outcome = letterOutcome(phrase, practice.lastMiss || practice.typedBuffer, drawer().case_sensitive);
        letters = { loose: outcome.correct + space, wrong: outcome.wrong, extra: outcome.extra, missed: outcome.missed };
        addLetters(letters, 1);
    }
    const credit = matchedLen ? matchedLen + space : 0;
    // The space between words is not typed text in every spacing mode, so Raw credits it here.
    const spaceChars = matchedLen || skipped ? space : 0;
    practice.keystrokes += spaceChars;
    // credit, letters and hinted let a rewind take this word back exactly.
    recordPracticeEvent("complete", {
        matchedChars: practice.matchedChars + credit,
        finalChars: finalTextChars() + credit,
        chars: spaceChars,
        credit,
        ...(letters ? { letters } : {}),
        ...(practice.hintSeen ? { hinted: true } : {}),
        phrase,
        stroke: accurate ? expected : (actual || (skipped ? "" : "skipped")),
        expected,
        accurate: !!accurate,
        ...(skipped ? { skipped: true } : {}),
    }, elapsed);
    if (!accurate) {
        if (!practice.learn && !skipped) recordPracticeEvent("mistake", { actual: actual || "skipped", accurate: false });
    }
    if (practice.hintSeen) practice.hintCount++;
    practice.hintSeen = false;
    practice.lastMiss = "";
    practice.missSeqs = [];
    practice.typedBuffer = "";
    practice.matchedChars += credit;
    resetStrokePath();
    markWordBoundary({ reopen: canReopenWord });
    if (accurate) practice.correct += 1;
    else practice.mistyped += 1;
    if (practice.learn) {
        practice.learn.finish(practice.index, accurate);
        syncLearningQueue();
    }
    practice.errorWords.delete(wordErrorKey());
    if (!learnStopped()) practice.index += 1;
    practice.actualText = "";
    practice.dirty = false;
    practice.showHintThisWord = false;
    practice.errorRevealed = false;
    const input = document.getElementById("practiceInput");
    if (input) input.value = "";
    if (learnStopped()) {
        completeLesson();
        return;
    }
    if (practice.timeLimitMs && (practice.wordBlock || []).length) {
        const remain = practice.phrases.length - practice.index;
        const edge = Math.min(12, practice.wordBlock.length);
        if (remain <= edge) appendEntries(nextTimePass(), false);
    } else {
        if (practice.index >= practice.phrases.length) {
            completeLesson();
            return;
        }
    }
    wantEnglishOutlines();
    renderMaterial();
    renderStats();
    speakCurrent(false);
}

// Delete correct words and Skip words for the current word: taken from the
// drawer while the word has no input, then kept until the next word.
export function editing() {
    const untouched = !practice.typedBuffer && !practice.partialStrokes.length && !practice.skipCandidate &&
        !practice.lastMiss && !practice.dirty;
    if (!practice.editing || practice.editing.index !== practice.index || untouched)
        practice.editing = { index: practice.index, ...editingPolicy(drawer()) };
    return practice.editing;
}

// A typed word against a phrase, by Practice's case and space settings.
function wordMatch(phrase, typed, settings) {
    const split = matchSplit(phrase, typed, settings);
    return { complete: !split.unmatchedExpected && !split.unmatchedActual, prefix: !split.unmatchedActual };
}

// Text typed past the current word, by the lookahead Book uses too
// (shared/word-editing.js). Returns what was typed for the skipped word and
// the next word, or null.
function textSkip(value, settings) {
    const phrase = currentPhrase(), nextPhrase = practice.phrases[practice.index + 1];
    const typed = value.trim();
    if (!nextPhrase || !typed) return null;
    const word = typed.split(/\s+/).at(-1), head = typed.slice(0, -word.length).trimEnd();
    const attempt = head || word;
    const decision = decideSkip({ current: phrase, attempt, closed: !!head || value !== value.trimEnd(),
        own: wordMatch(phrase, attempt, settings), same: wordMatch(nextPhrase, attempt, settings),
        after: head ? wordMatch(nextPhrase, word, settings) : null });
    if (decision?.skip === "with") return { attempt: head, word };
    // The next word typed alone: nothing was typed for the skipped one.
    if (decision?.skip === "before" && !head) return { attempt: "", word };
    return null;
}

// A stroke's translation is the next word itself, not a slip on the current one.
function translationSkips(spoken, settings) {
    const phrase = currentPhrase(), nextPhrase = practice.phrases[practice.index + 1];
    if (!nextPhrase || !spoken) return false;
    return decideSkip({ current: phrase, attempt: spoken, closed: true, own: wordMatch(phrase, spoken, settings),
        same: wordMatch(nextPhrase, spoken, settings) })?.skip === "before";
}

function skipCurrentWord(recordNext = null) {
    prepareRecording();
    const actual = practice.lastMiss || practice.partialStrokes.join("/") || practice.typedBuffer;
    recordPracticeEvent("skip", { actual, accurate: false });
    practice.lastMiss = actual;
    recordNext?.();
    advancePhrase(false, 0, { skipped: true });
}

function abandonSkipCandidate() {
    const pending = practice.skipCandidate;
    if (!pending) return;
    practice.dirty = true;
    practice.lastMiss = pending.strokes.join("/");
    practice.missSeqs.push(...pending.seqs.filter(Boolean));
    practice.skipCandidate = null;
}

function onTyped(value, fromStroke = false) {
    if (state.bookPractice || practice.historyOpen) return;
    if (practice.done || practice.summaryOpen || !practice.phrases.length) return;
    const next = value || "";
    prepareRecording();
    // Spaces around a word are credited when it completes.
    const chars = insertedCharacters(practice.typedBuffer.trim(), next.trim());
    // Deleted text after a miss proves the mistake (drills always have raw strokes).
    if ((practice.dirty || practice.lastMiss) && (next.length < practice.typedBuffer.length || !next)) {
        rememberRecordedMistake(practice.attemptIds[practice.index], practice.lastMiss || practice.typedBuffer);
    }
    if (!next) {
        if (!fromStroke) recordPracticeEvent("input", { actual: next, accurate: true, chars: 0 });
        practice.typedBuffer = "";
        practice.actualText = "";
        practice.dirty = false;
        practice.lastMiss = "";
        practice.missSeqs = [];
        resetStrokePath();
        practice.errorRevealed = false;
        renderTyped();
        return;
    }
    if (practice.startTime === null && next) startTimer();
    const settings = drawer(), policy = editing();
    const nextIndex = practice.index + 1;
    const nextPhrase = practice.phrases[nextIndex];
    const current = matchSplit(currentPhrase(), next, settings);
    const skip = !fromStroke && policy.skipWords && current.unmatchedActual ? textSkip(next, settings) : null;
    if (skip) {
        const undoPoint = captureStenoUndo();
        const attemptId = practice.attemptIds[nextIndex];
        // The space before the next word is credited when the skipped word completes,
        // so only letters count here, and only the ones this input added: letters of
        // the next word typed one by one were counted as they came.
        const letters = text => text.replace(/\s/gu, "");
        const chars = insertedCharacters(letters(practice.typedBuffer), letters(next));
        practice.keystrokes += chars;
        pushUndoPoint(0, { ...undoPoint, autoSkip: true });
        // The skipped word keeps only what was typed for it: its letters, the
        // recorded skip and Learning's miss all read this, not the whole input.
        practice.typedBuffer = practice.actualText = practice.lastMiss = skip.attempt;
        skipCurrentWord(() => {
            setRecordingContext({ attemptId, index: nextIndex, phrase: nextPhrase, expected: expectedOutline(nextIndex), step: 0 }, elapsedNow);
            recordPracticeEvent("input", { actual: skip.word, accurate: true, chars });
        });
        if (!practice.done && practice.attemptIds[practice.index] === attemptId) advancePhrase(true, nextPhrase.length);
        return;
    }
    // Like Monkeytype and Book, Space commits a word with mistakes and jumps to
    // the next. An empty word ignores it; a phrase's own inner space still matches.
    const spaceEndsWord = settings.space_match === "exact" || settings.space_match === "after";
    if (!fromStroke && policy.skipWords && spaceEndsWord && nextPhrase && next.endsWith(" ") && next.trim() &&
        (current.unmatchedExpected ? current.unmatchedActual : current.unmatchedActual.trim())) {
        const undoPoint = captureStenoUndo();
        practice.keystrokes += chars;
        practice.typedBuffer = practice.actualText = practice.lastMiss = next.trim();
        pushUndoPoint(0, { ...undoPoint, autoSkip: true });
        skipCurrentWord();
        return;
    }
    practice.keystrokes += chars;
    practice.typedBuffer = next;
    practice.actualText = next;
    const phrase = currentPhrase();
    const isFirstWord = practice.index === 0;
    const isLastWord = practice.index === practice.phrases.length - 1;

    // In spaceExact mode a lone space (the word delimiter typed into an empty word) is
    // consumed without error.
    if (settings.space_match === "exact" && next === " ") {
        const input = document.getElementById("practiceInput");
        if (input) input.value = "";
        practice.typedBuffer = "";
        practice.actualText = "";
        return;
    }

    const split = currentSplit();

    // Exact space trailing: target matched, remaining actual is only trailing whitespace (word delimiter)
    const exactSpaceTrailing = settings.space_match === "exact" && split.unmatchedExpected.length === 0 && split.unmatchedActual.trim() === "";
    // After output: last word in drill completes even if trailing space omitted
    const afterSpaceLastWord = settings.space_match === "after" && isLastWord && split.matchedExpected === phrase && split.unmatchedActual.length === 0;
    // Before output: first word in drill completes even if leading space omitted
    const beforeSpaceFirstWord = settings.space_match === "before" && isFirstWord && next === phrase;

    if (split.unmatchedActual.length > 0 && !exactSpaceTrailing && !beforeSpaceFirstWord) {
        practice.dirty = true;
        practice.lastMiss = next.trim();
    }
    const progressed = next.length > 0;
    recordPracticeEvent(fromStroke ? "text" : "input", { actual: next,
        accurate: !(split.unmatchedActual.length > 0 && !exactSpaceTrailing && !beforeSpaceFirstWord), chars });
    const isFullMatch = (split.unmatchedExpected.length === 0 && (split.unmatchedActual.length === 0 || exactSpaceTrailing)) || afterSpaceLastWord || beforeSpaceFirstWord;
    if (isFullMatch && progressed) {
        const matchedLen = phrase.length;
        advancePhrase(!practice.dirty, matchedLen);
        return;
    }
    renderTyped();
}

export function onStenoStroke(event) {
    if (!activeWindow()) return;
    if (!englishLive() && !hasRawStenoStream() && document.body.classList.contains("practice-mode")) { drillLinkBlocked(); return; }
    caretActivity();
    const layoutModal = document.getElementById("layoutSettingsModal");
    if (layoutModal && !layoutModal.classList.contains("hidden")) return;
    if (practice.done || practice.summaryOpen || learnStopped() || !practice.phrases.length) return;
    if (practice.timeLimitMs && (practice.startTime !== null || practice.elapsedMs > 0) && elapsedNow() >= practice.timeLimitMs) {
        tickTimeLimit(); return;
    }
    // The translator may wait for its dictionary. Own physical timing
    // here; its later word/Undo event adds grading, never another chord.
    if (practice.startTime === null) startTimer();
    prepareRecording();
    recordPracticeEvent("chord", { strokeId: event.detail?.strokeId || 0,
        stroke: event.detail?.outline || "", rawKeys: event.detail?.rawKeys || [], input_mode: getEngineMode() });
}

export function onStenoWord(event) {
    const layoutModal = document.getElementById("layoutSettingsModal");
    if (layoutModal && !layoutModal.classList.contains("hidden")) return;
    if (practice.done || practice.summaryOpen || !practice.phrases.length) return;
    if (!activeWindow()) return;
    if (document.activeElement && document.activeElement.tagName === "BUTTON") {
        document.activeElement.blur();
    }
    const practiceInputEl = document.getElementById("practiceInput");
    if (practiceInputEl && document.activeElement !== practiceInputEl) {
        practiceInputEl.focus();
    }
    const spoken = String(event.detail?.word || "").trim();
    const stroked = String(event.detail?.outline || "").trim();
    if (!spoken && !stroked) return;
    if (drillLinkBlocked()) return;
    const seq = event.detail?.seq || 0;
    const undoPoint = captureStenoUndo();
    const settings = drawer();
    const phrase = currentPhrase();
    const expected = expectedForMatch(phrase, settings);
    const bare = matchSplit(phrase, spoken, settings);
    const correct = !!(phrase && spoken && event.detail?.matched && !bare.unmatchedExpected && !bare.unmatchedActual);
    // Text with no linked chord is not measured, even with the stream connected.
    if (!event.detail?.strokeId) practice.noRawStroke = true;
    const absorbed = event.detail?.absorbed || [];
    // The tape shows what this stroke's own entry wrote and did; earlier strokes it absorbed note the word.
    const tapeDetail = { tape: event.detail?.tape || null, absorbed, joined: spoken };
    if (practice.startTime === null) startTimer();
    prepareRecording();
    // `caret`: the word with "|" where this stroke left it, as the Book tape stamps it.
    const logStroke = (accurate, status = "committed", tapeExpected = "", chars = 0, caret = "") => recordPracticeEvent("stroke", {
        chars, stroke: stroked, ...(caret ? { caret } : {}), rawKeys: event.detail?.rawKeys || [],
        tapeStroke: outlineParts(stroked).at(-1) || "", tapeExpected,
        strokeId: event.detail?.strokeId || 0, seq, translation: spoken, status,
        ...(tapeDetail.tape ? { tape: tapeDetail.tape } : {}), ...(absorbed.length ? { absorbed: [...absorbed] } : {}),
        accurate,
        physical: true,
        input_mode: getEngineMode(),
    });
    const finishWord = (tapeOutline, tapeExpected) => {
        abandonSkipCandidate();
        practice.miss = null;
        prepareRecording();
        forgiveMisses(absorbed, stroked);
        addTapeLine({ ...tapeDetail, outline: tapeOutline, word: phrase, expected: tapeExpected, seq });
        const chars = helperCharacters(phrase);
        logStroke(true, "committed", tapeExpected, 0, caretWord(chars, chars.length));
        const input = document.getElementById("practiceInput");
        if (input) input.value = expected;
        pushUndoPoint(seq, undoPoint);
        onTyped(expected, true);
    };
    const acceptNextWord = (outline, pending = null, carets = pending?.carets) => {
        const nextIndex = practice.index + 1;
        const nextPhrase = practice.phrases[nextIndex];
        const attemptId = practice.attemptIds[nextIndex];
        const nextExpected = outline || expectedOutline(nextIndex);
        const owner = { attemptId, index: nextIndex, phrase: nextPhrase, expected: nextExpected };
        const transferred = new Set([...(pending?.seqs || []), ...absorbed].filter(Boolean));
        const priorIds = recordedStrokeIds(practice.attemptIds[practice.index], transferred, pending?.eventIds);
        const parts = outlineParts(nextExpected);
        if (priorIds.length) {
            // Only this word's strokes change hands; an absorbed one may be an earlier word's.
            const moved = new Set([...(pending?.seqs || []), ...practice.partialSeqs, ...practice.missSeqs].filter(id => transferred.has(id)));
            recordPracticeEvent("reassign", { eventIds: priorIds, owner, parts, ...(carets ? { carets } : {}) });
            reassignTapeLines(moved, parts, seq);
        }
        practice.partialStrokes = practice.partialStrokes.filter((_, i) => !transferred.has(practice.partialSeqs[i]));
        practice.partialCarets = practice.partialCarets.filter((_, i) => !transferred.has(practice.partialSeqs[i]));
        practice.partialSeqs = practice.partialSeqs.filter(id => !transferred.has(id));
        const hadMisses = practice.missSeqs.length > 0;
        practice.missSeqs = practice.missSeqs.filter(id => !transferred.has(id));
        if (hadMisses && !practice.missSeqs.length) {
            practice.dirty = false;
            practice.lastMiss = "";
            practice.miss = null;
        }
        practice.skipCandidate = null;
        pushUndoPoint(seq, { ...undoPoint, autoSkip: true });
        skipCurrentWord(() => {
            setRecordingContext({ ...owner, step: Math.max(0, parts.length - 1) }, elapsedNow);
            const chars = helperCharacters(nextPhrase);
            logStroke(true, "committed", parts.at(-1) || "", 0, caretWord(chars, chars.length));
            addTapeLine({ ...tapeDetail, outline: outlineParts(stroked).at(-1), word: nextPhrase,
                expected: parts.at(-1), seq });
        });
        // Learning may finish or rearrange the queue at its configured repeat boundary.
        if (practice.done || practice.attemptIds[practice.index] !== attemptId) return;
        practice.activeOutline = outline;
        const value = expectedForMatch(currentPhrase(), settings);
        if (practiceInputEl) practiceInputEl.value = value;
        onTyped(value, true);
    };

    if (event.detail?.silent) {
        logStroke(true, "silent", "", 0, drawnCaret());
        // Formatting-only strokes change nothing yet, but still need an undo entry so `*`
        // removes just that stroke instead of a whole word.
        addTapeLine({ ...tapeDetail, outline: stroked, word: "", expected: activeOutline(), seq });
        pushUndoPoint(seq, undoPoint);
        return;
    }

    // Each stroke is matched against every accepted outline for the word, so a valid
    // alternate (TERPL/TPHAL vs TER/PHEU/TPHAL) never reads as a miss half-way through.
    const latest = normalizeOutline(outlineParts(stroked).pop() || "");
    const before = livePaths();
    const target = before[0] || activeOutline();
    let typed = [...practice.partialStrokes, latest];
    let paths = candidateOutlines().filter((outline) => followsPath(typed, outline));
    if (!paths.length && !correct && practice.partialStrokes.length) {
        const fresh = candidateOutlines().filter((outline) => followsPath([latest], outline));
        if (fresh.length) {
            // Restarting the word on a fresh outline: the abandoned strokes count as misses.
            const strays = practice.partialSeqs.filter(Boolean);
            practice.missSeqs.push(...(strays.length ? strays : [-1]));
            practice.dirty = true;
            practice.lastMiss = practice.partialStrokes.join("/");
            practice.partialStrokes = [];
            practice.partialSeqs = [];
            practice.partialCarets = [];
            practice.partialOutput = "";
            typed = [latest];
            paths = fresh;
        }
    }
    const complete = paths.find((outline) => outlineParts(outline).length === typed.length);
    // A taught write-out still owns its physical prefix even when a shorter
    // dictionary match already prints the target word. Following a different
    // valid path may still complete the word normally.
    const continuingTarget = paths.includes(target) && typed.length < outlineParts(target).length;

    if (!continuingTarget && (correct || complete)) {
        if (complete) {
            practice.activeOutline = complete;
        } else {
            const strays = practice.partialSeqs.filter((item) => item && !absorbed.includes(item));
            if (strays.length) {
                practice.missSeqs.push(...strays);
                practice.dirty = true;
            }
        }
        finishWord(latest, outlineParts(complete || target)[typed.length - 1] || "");
        return;
    }

    if (paths.length) {
        abandonSkipCandidate();
        // A retranslation replaces the output it absorbed.
        const output = [absorbed.length ? "" : practice.partialOutput, spoken].filter(Boolean).join(" ");
        const followed = paths.includes(target) ? target : paths[0];
        const reached = strokeCaret(phrase, { strokes: typed, output, from: writtenSoFar(),
            outlines: () => [followed, ...candidateOutlines()] });
        logStroke(true, "partial", outlineParts(paths[0])[typed.length - 1] || "", 0, caretWord(helperCharacters(phrase), reached));
        practice.partialStrokes = typed;
        practice.partialSeqs = [...practice.partialSeqs, seq];
        practice.partialCarets = [...practice.partialCarets, reached];
        practice.partialOutput = output;
        practice.strokeStep = typed.length;
        practice.miss = null;
        practice.activeOutline = followed;
        if (practice.startTime === null) startTimer();
        addTapeLine({ ...tapeDetail, outline: latest, word: "", expected: outlineParts(paths[0])[typed.length - 1] || "", seq });
        pushUndoPoint(seq, undoPoint);
        renderMaterial();
        return;
    }

    if (editing().skipWords && practice.phrases[practice.index + 1]) {
        const candidates = candidateOutlines(practice.index + 1);
        const pending = practice.skipCandidate;
        let nextStrokes = [...(pending?.strokes || []), latest];
        let nextPaths = candidates.filter(outline => followsPath(nextStrokes, outline));
        const translatedOutline = candidates.find(outline => outline === normalizeOutline(stroked));
        const translatedWord = event.detail?.matched && translationSkips(spoken, settings);
        let nextComplete = nextPaths.find(outline => outlineParts(outline).length === nextStrokes.length);
        if (nextComplete || translatedOutline || translatedWord) {
            const continued = nextComplete ? pending : null;
            if (pending && !continued) abandonSkipCandidate();
            acceptNextWord(nextComplete || translatedOutline || "", continued, pending?.carets);
            return;
        }
        if (!nextPaths.length && pending) {
            abandonSkipCandidate();
            nextStrokes = [latest];
            nextPaths = candidates.filter(outline => followsPath(nextStrokes, outline));
            nextComplete = nextPaths.find(outline => outlineParts(outline).length === 1);
            if (nextComplete) {
                acceptNextWord(nextComplete);
                return;
            }
        }
        if (nextPaths.length) {
            // A miss of this word until the next word takes it: shown as one, counted only if it never does.
            const waiting = practice.skipCandidate, nextPhrase = practice.phrases[practice.index + 1];
            const miss = gradeMiss(latest, before, target, practice.miss?.output || "");
            practice.miss = miss;
            practice.strokeStep = miss.step;
            const id = logStroke(false, "lookahead", miss.expected, 0, drawnCaret());
            addTapeLine({ ...tapeDetail, outline: latest, word: "", expected: miss.expected, isMiss: true, isPartial: miss.partial, seq });
            const output = [waiting?.output, spoken].filter(Boolean).join(" ");
            const caret = strokeCaret(nextPhrase, { strokes: nextStrokes, output, from: waiting?.caret || 0,
                outlines: () => [nextPaths[0], ...candidates] });
            practice.skipCandidate = { strokes: nextStrokes, output, caret,
                carets: { ...waiting?.carets, [id]: caretWord(helperCharacters(nextPhrase), caret) },
                seqs: [...(waiting?.seqs || []), seq], eventIds: [...(waiting?.eventIds || []), id] };
            pushUndoPoint(seq, undoPoint);
            renderMaterial();
            return;
        }
    }
    abandonSkipCandidate();

    // A genuine misstroke. The board shows the outline it was graded against while
    // it stands, then teaches the preferred path again, as the Book Helper does.
    const wrongOutput = spoken && spoken !== stroked ? spoken : "";
    const miss = gradeMiss(latest, before, target, wrongOutput);
    practice.dirty = true;
    practice.lastMiss = stroked;
    if (seq) practice.missSeqs.push(seq);
    practice.miss = miss;
    practice.strokeStep = miss.step;
    if (practice.activeOutline && !before.includes(practice.activeOutline)) practice.activeOutline = "";
    if (practice.startTime === null) startTimer();
    addTapeLine({ ...tapeDetail,
        outline: latest,
        word: spoken && spoken !== stroked ? spoken : "",
        isMiss: true,
        isPartial: miss.partial,
        expected: miss.expected,
        seq,
    });
    // Raw counts wrong output too. An untranslated stroke produced no letters,
    // and a retranslation of a counted miss adds only its new letters.
    const wrongChars = Math.max(0, insertedCharacters(absorbed.includes(practice.missOutput.seq) ? practice.missOutput.text : "", wrongOutput));
    if (seq) practice.missOutput = { seq, text: wrongOutput };
    practice.keystrokes += wrongChars;
    // A miss holds the caret where the good strokes reached.
    logStroke(false, "committed", miss.expected, wrongChars, drawnCaret());
    pushUndoPoint(seq, undoPoint);
    renderMaterial();
    renderStats();
}
