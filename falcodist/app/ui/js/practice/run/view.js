// Drawing the run: words, letters, Ruby, blur, caret, hints, stroke board and stats.
import { state } from "../../core/state.js";
import { alternativeParts } from "../../steno/ranking.js";
import { alternativeStrokesMode } from "../../steno-app/alt-strokes-menu.js";
import { renderRubyAnnotation } from "../../steno/ruby.js";
import { emptyOverText, emptyUnderText, fitRuby } from "../../core/ruby-fit.js";
import { stopPromptPrecache } from "../../reader/tts.js";
import { getZone } from "../../core/settings-zones.js";
import { hasRawStenoStream } from "../../steno-app/steno-engine.js";
import { renderStenoBoard } from "../../steno-app/steno-board.js";
import { resolveBoardHighlight, shouldRevealHint } from "../../steno/key-highlights.js";
import { learningWindow, maskWordPreview, renderLearningLine } from "../learning/learning-view.js";
import { formatAccuracy, formatWpm, wpm } from "../../shared/run-metrics.js";
import { BlurFade } from "../../shared/blur-window.js";
import { PracticeCaret, fillPracticeLetters, practiceCaretIndex, updatePracticeLetters } from "../practice-letters.js";
import { libraryNeighbor } from "../lesson-nav.js";
import { practice, qwertyTyping, englishText, englishLive, drawer, feedback, lineDisplay, multiStrokePreference, currentPhrase, wordErrorKey, elapsedNow, accuracyPct } from "./run-state.js";
import { outlineParts, followsPath, candidateInfo, candidateOutlines, activeOutline, expectedOutline, writtenSoFar } from "./outlines.js";
import { currentSplit, currentLetters } from "./grading.js";
import { practiceRunRevision } from "./session.js";
import { syncVoiceLock, tickTimeLimit, syncPromptPrecache } from "./stage.js";

const SPEED_WARMUP_ITEMS = 3;
const SPEED_WARMUP_MS = 2000;
function speedReady(elapsed = elapsedNow()) {
    // Count completed items in the measured run, not the lesson position or raw strokes.
    return practice.correct + practice.mistyped >= SPEED_WARMUP_ITEMS && elapsed >= SPEED_WARMUP_MS;
}

function formatRemain(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    const minutes = Math.floor(seconds / 60);
    return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

function wordsPerMinute() {
    return wpm(practice.matchedChars, elapsedNow());
}

let practiceCaret = null;
let rubyInset = 0;
let caretSeen = { phrase: null, index: 0 };
/** Typing shows the caret solid, as a text field's does. */
export function caretActivity() { practiceCaret?.activity(); }
export function syncPracticeCaret(options = { animate: true }, letters = null) {
    const host = document.getElementById("practiceWords"), canvas = document.getElementById("practiceCanvas");
    if (!host || !canvas) return;
    practiceCaret ||= new PracticeCaret(canvas);
    const settings = drawer();
    host.classList.toggle("is-fade-off", settings.cursor_smooth === "off");
    const inactive = practice.done || practice.summaryOpen || practice.historyOpen || state.bookPractice || !!englishText?.resultOpen;
    if (inactive || !host.getClientRects().length || getComputedStyle(host).visibility === "hidden") {
        practiceCaret.hide(settings);
        return;
    }
    const word = host.querySelector(`.mt-word.is-current[data-index="${practice.index}"]`);
    const index = word ? practiceCaretIndex(letters ?? (englishLive() ? englishText.letters(practice.index) : currentLetters(currentSplit()))) : 0;
    // A new lesson or a reset goes straight there. One word back is Undo, which glides.
    const snap = Boolean(options?.snap) || practice.phrases[caretSeen.index] !== caretSeen.phrase || practice.index < caretSeen.index - 1;
    caretSeen = { phrase: practice.phrases[practice.index], index: practice.index };
    practiceCaret.place(host, word, index, settings, { ...options, snap, inset: rubyInset });
}

export function renderMaterial(caretOptions) {
    drawMaterial();
    syncBlur();
    syncPracticeCaret(caretOptions);
}

// Blur words (shared/blur-window.js): the run's first word is clear. After it,
// a letter clears only when it was typed right, and the words ahead stay
// blurred. A wrong stroke's output can match some letters ("cat" for "car"),
// so while the open word holds wrong output or a miss, only the letters its
// accepted strokes wrote (their caret) clear. What was shown stays shown until
// a new run.
const blurFade = new BlurFade();
let blurSeen = { phrases: null, run: -1, on: false };
function syncBlur(letters = null) {
    const host = document.getElementById("practiceWords");
    if (!host) return;
    const { phrases, index } = practice;
    const on = !!feedback().blur_words && !practice.done;
    if (on !== blurSeen.on || phrases !== blurSeen.phrases || practiceRunRevision !== blurSeen.run) blurFade.reset();
    blurSeen = { phrases, run: practiceRunRevision, on };
    const words = host.querySelectorAll(".mt-word[data-index]");
    if (!on) { blurFade.strip([...words, ...host.querySelectorAll(".mt-letter")]); return; }
    const english = englishLive();
    for (const word of words) {
        const at = Number(word.dataset.index);
        if (word.classList.contains("is-masked")) continue;
        if (at > index) { blurFade.paint(word, at, true); continue; }
        const spans = word.querySelectorAll(".mt-letter");
        // The first word, and a word finished right, are read whole: back on one after Undo, it stays clear.
        if (at === 0 || !spans.length) {
            blurFade.keep(`${at}:word`);
            blurFade.paint(word, at, false);
            continue;
        }
        // The word being typed, or one left behind with mistakes: its letters carry
        // the blur. The word is still remembered as blurred while no letter shows,
        // so a brief fades in whole.
        const open = at === index, whole = blurFade.isKept(`${at}:word`);
        const typed = open ? letters ?? (english ? englishText.letters(index) : currentLetters(currentSplit())) : null;
        const clean = english || !open || (!practice.miss && !currentSplit().unmatchedActual);
        const written = open && !english ? writtenSoFar() : 0;
        let shown = 0;
        spans.forEach((span, letter) => {
            const state = open ? typed[letter]?.state : span.dataset.state || "waiting";
            const clear = whole || (open && !!typed[letter]?.extra) || (state === "done" && (clean || letter < written));
            blurFade.paint(span, `${at}:${letter}`, !clear, true);
            if (!span.classList.contains("is-blurred")) shown++;
        });
        word.classList.remove("is-blurred", "is-unblurring");
        blurFade.mark(at, shown === 0);
    }
}

export function renderTyped() {
    if (englishLive()) { renderEnglishTyped(); return; }
    const host = document.getElementById("practiceWords");
    const word = host?.querySelector(`.mt-word.is-current[data-index="${practice.index}"]`);
    const split = currentSplit(), bad = split.unmatchedActual, letters = currentLetters(split);
    // Keyboard text changes only letters. Strokes also change the Ruby, so they redraw.
    if (!word || word.dataset.word !== currentPhrase() || hasRawStenoStream() || !updatePracticeLetters(word, letters)) {
        renderMaterial();
    } else {
        word.classList.toggle("is-bad", !!bad);
        renderStrokeTip();
        syncPromptPrecache();
        syncBlur(letters);
        syncPracticeCaret(undefined, letters);
    }
    caretActivity();
}

function drawMaterial() {
    const host = document.getElementById("practiceWords");
    if (!host) { stopPromptPrecache(); return; }
    const parked = practice.done && practice.phrases.length > 0;
    const phrase = currentPhrase();
    if (!phrase && !parked) {
        stopPromptPrecache();
        host.classList.remove("hidden");
        host.replaceChildren();
        renderStrokeTip();
        return;
    }

    const split = currentSplit();
    const bad = split.unmatchedActual || practice.miss;
    const english = englishLive();
    const { input_ruby, ruby_gap } = feedback();
    // The room is there before Ruby shows, so the first stroke moves nothing.
    const roomForRuby = input_ruby && !english;
    host.classList.toggle("has-ruby-room", roomForRuby);
    host.style.setProperty("--ruby-space", `${roomForRuby ? Math.max(0, ruby_gap) : 0}px`);
    const fit = practiceRubyFit(host, roomForRuby ? ruby_gap : 0);
    host.style.setProperty("--ruby-tight", `${fit.tighten}px`);
    host.style.setProperty("--ruby-drop", `${fit.drop}px`);
    rubyInset = fit.inset;
    if (english) practice.index = englishText.currentIndex;
    if (practice.learn && !english) {
        renderLearningMaterial(host, split, bad, parked);
        renderStrokeTip();
        syncPromptPrecache();
        return;
    }

    if (practice.lineStart > practice.index) practice.lineStart = practice.index;
    const layout = lineDisplay();
    host.classList.toggle("is-single", layout === "single");
    host.classList.toggle("is-multi", layout !== "single" && layout !== "hidden");
    host.classList.toggle("is-one-word", layout === "hidden");
    host.classList.remove("is-learn");
    const limit = visibleLineCount();
    const indexes = [];
    const last = parked
        ? practice.phrases.length
        : (layout === "hidden"
            ? practice.index + 1
            : Math.min(practice.phrases.length, practice.lineStart + 80));
    const first = parked
        ? (layout === "hidden" ? Math.max(0, practice.phrases.length - 1) : practice.lineStart)
        : (layout === "hidden" ? practice.index : practice.lineStart);
    for (let i = first; i < last; i++) indexes.push(i);
    const packed = packWordLines(host, indexes, english ? makeEnglishWord : (index) => makePracticeWord(index, split, bad), limit > 1);
    let currentLine = 0;
    packed.forEach((line, index) => {
        if (line.some((word) => Number(word.dataset.index) === practice.index)) currentLine = index;
    });
    const multiline = limit > 1;
    const shiftAt = multiline ? 2 : 1;
    const anchorIndex = multiline ? currentLine - 1 : currentLine;
    if (!parked && currentLine >= shiftAt && !host.dataset.clipping) {
        const anchor = packed[anchorIndex];
        const nextStart = anchor ? Number(anchor[0].dataset.index) : NaN;
        if (Number.isInteger(nextStart) && nextStart > practice.lineStart) {
            practice.lineStart = nextStart;
            host.dataset.clipping = "1";
            drawMaterial();
            delete host.dataset.clipping;
            return;
        }
    }
    host.replaceChildren();
    packed.slice(0, limit).forEach((line) => {
        const row = document.createElement("div");
        row.className = "mt-line";
        line.forEach((word) => row.append(word));
        host.append(row);
    });
    renderStrokeTip();
    syncPromptPrecache();
}

export function triggerWordHint() {
    if (practice.done || practice.summaryOpen || !practice.phrases.length) return;
    practice.showHintThisWord = true;
    renderStrokeTip();
    renderMaterial();
    document.getElementById("practiceInput")?.focus();
}

function renderLearningMaterial(host, split, bad, parked) {
    const items = learningWindow(practice.index, practice.phrases.length, parked,
        practice.learn.stopped ? practice.learn.completed - 1 : null);
    renderLearningLine(host, items, (item) => makePracticeWord(item.index, split, bad, item.masked));
}

function makePracticeWord(index, split, bad, masked = false) {
    const word = document.createElement("span");
    word.className = "mt-word";
    word.dataset.index = String(index);
    word.dataset.word = practice.phrases[index] || "";
    word.dataset.stroke = expectedOutline(index);
    if (masked && index > practice.index) {
        word.classList.add("is-masked");
        word.textContent = maskWordPreview(practice.phrases[index]);
        return word;
    }
    if (index < practice.index || (practice.done && index === practice.index)) {
        word.classList.add("is-done");
        if (practice.skippedWords[index]) fillPracticeLetters(word, practice.skippedWords[index]);
        else word.textContent = practice.phrases[index];
    } else if (index === practice.index) {
        word.classList.add("is-current");
        if (!practice.done && !practice.summaryOpen) {
            word.style.cursor = "pointer";
            word.title = "Click to show outline hint";
            word.addEventListener("click", () => {
                triggerWordHint();
            });
        }
        if (bad) word.classList.add("is-bad");
        // Ruby is only what was pressed, never the answer: without raw strokes there is none.
        const fb = feedback(), annotation = hasRawStenoStream() && fb.input_ruby ? practiceRuby(fb.ruby_highlight) : null;
        let rt = null;
        if (annotation) {
            rt = document.createElement("rt");
            renderRubyAnnotation(rt, annotation, { document });
        }
        const letters = currentLetters(split);
        if (rt) {
            const ruby = document.createElement("ruby");
            fillPracticeLetters(ruby, letters);
            ruby.append(rt);
            word.append(ruby);
        } else fillPracticeLetters(word, letters);
    } else {
        word.textContent = practice.phrases[index];
    }
    return word;
}

// The strokes typed for the current word, as the shared Ruby reads them.
function practiceRuby(highlight) {
    const { partialStrokes, miss } = practice;
    if (!partialStrokes.length && !miss) return null;
    const strokes = partialStrokes.map((text) => ({ text, state: "progress" }));
    if (miss) strokes.push(highlight ? { text: miss.stroke, state: "mistake", expected: miss.expected } : { text: miss.stroke, state: "neutral" });
    return { strokes };
}

// Fitted to every character of the run, not the lines on screen, so no row moves as they scroll.
let runCharacters = { phrases: null, length: 0, text: "" };
function practiceRubyFit(host, space) {
    if (space >= 0) return { tighten: 0, drop: 0, inset: 0 };
    const { phrases } = practice;
    if (runCharacters.phrases !== phrases || runCharacters.length !== phrases.length)
        runCharacters = { phrases, length: phrases.length, text: [...new Set(phrases.join(""))].join("") };
    const style = getComputedStyle(host), { text } = runCharacters;
    return fitRuby({ space, size: parseFloat(style.fontSize) * .85, family: style.fontFamily, clear: 3,
        above: emptyUnderText(style, text), word: emptyOverText(style, text) });
}

// Ruby sits on the font's glyph box, which CSS cannot read: pass its height on, in em.
function measureGlyphBox(host, probe) {
    const glyph = document.createElement("span");
    glyph.textContent = "x";
    // Inline in a block: as a flex item it would measure the line instead.
    probe.style.display = "block";
    probe.append(glyph);
    const height = glyph.getBoundingClientRect().height;
    // Zero while Practice is hidden; the last measure stands.
    if (height) host.style.setProperty("--glyph-height", String(height / parseFloat(getComputedStyle(glyph).fontSize)));
}

function packWordLines(host, indexes, makeWord, multiline) {
    const full = Math.max(120, host.clientWidth || host.parentElement?.clientWidth || 640);
    const width = full;
    const probe = document.createElement("div");
    probe.className = "mt-line";
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.style.whiteSpace = "nowrap";
    host.append(probe);
    const words = indexes.map((index) => makeWord(index));
    probe.append(...words);
    const widths = words.map((word) => word.offsetWidth + 8);
    measureGlyphBox(host, probe);
    probe.remove();
    const lines = [];
    let line = [];
    let used = 0;
    words.forEach((word, n) => {
        if (line.length && used + widths[n] > width) {
            lines.push(line);
            line = [];
            used = 0;
        }
        line.push(word);
        used += widths[n];
    });
    if (line.length) lines.push(line);
    return lines;
}

function visibleLineCount() {
    return lineDisplay() === "three" ? 3 : 1;
}

let hintTimer = 0;

export function armHintDelay() {
    if (hintTimer) clearTimeout(hintTimer);
    hintTimer = 0;
    const fb = feedback(), timing = fb.hints;
    practice.hintReady = timing !== "delay";
    if (timing !== "delay") return;
    hintTimer = setTimeout(() => {
        hintTimer = 0;
        practice.hintReady = true;
        renderStrokeTip();
    }, fb.hint_delay_ms);
}

// An error shows the hint at once, also before a Delay ends. With hints Off only a click does.
function shouldShowStrokeTip() {
    if (qwertyTyping()) return false;
    const timing = feedback().hints;
    const stickyWord = timing === "on-error" && practice.errorWords.has(wordErrorKey());
    return shouldRevealHint({
        timing,
        forced: !!practice.showHintThisWord,
        errorRevealed: !!(practice.errorRevealed || practice.dirty || practice.miss || stickyWord),
        delayReady: !!practice.hintReady,
    });
}

export function renderStrokeTip() {
    const phrase = currentPhrase();
    if (!phrase || practice.done || qwertyTyping()) {
        renderStenoBoard({ empty: true });
        return;
    }
    const wordKey = `${practice.index}|${phrase}`;
    const errKey = wordErrorKey();
    const fb = feedback();
    if (practice.strokePhrase !== wordKey) {
        practice.strokePhrase = wordKey;
        practice.strokeStep = practice.partialStrokes.length;
        practice.errorRevealed = fb.hints === "on-error" && practice.errorWords.has(errKey);
        armHintDelay();
    }
    if (practice.dirty || practice.miss) {
        practice.errorRevealed = true;
        practice.errorWords.add(errKey);
    }
    const info = candidateInfo();
    // While a miss stands the board shows the outline it was graded against, unless another was picked.
    const graded = !!practice.miss && !practice.miss.picked && (!practice.miss.outline || info.list.includes(practice.miss.outline));
    const outline = graded ? practice.miss.outline : activeOutline();
    if (!shouldShowStrokeTip()) {
        renderStenoBoard({ idle: true, presentation: fb.diagram });
        return;
    }
    // English on Steno: the word's own outlines are still coming (a fresh start, or
    // new words after ESC). The board stays up, blank, rather than flash the
    // stand-in (a fingerspelling) or vanish and come back.
    if (info.pending) {
        renderStenoBoard({ blank: true, presentation: fb.diagram, status: "Loading verified outlines…" });
        return;
    }
    practice.hintSeen ||= fb.diagram !== "off";
    const hasMiss = graded;

    // Other outlines still on the strokes typed, by the word's dictionary parts.
    const typed = practice.partialStrokes, mode = alternativeStrokesMode();
    // A phrasing system's outline (Jeff phrasing) is a phrase brief, with its border;
    // Practice has no Phrase briefs setting, so its list works as Auto.
    const row = (item) => ({ outline: item, steps: outlineParts(item), pieces: info.paths?.get(item)?.pieces ?? null,
        ...(info.phrasing?.has(item) ? { brief: true } : {}) });
    const alternatives = mode === "off" ? [] : alternativeParts(info.list.filter((item) => item !== outline &&
        followsPath(typed, item) && outlineParts(item).length > typed.length).map(row), row(outline), typed.length, mode, { preference: multiStrokePreference() });
    renderStenoBoard({
        ...resolveBoardHighlight({
            outline,
            step: practice.strokeStep,
            compare: hasMiss ? practice.miss.stroke : "",
            partial: !!practice.miss?.partial,
        }),
        plain: outline || "xxx",
        presentation: fb.diagram,
        alts: alternatives,
        fingerspelled: info.fingerspelled,
        onPickAlt(alt) {
            // A rendered button can outlive its word/prefix. Recheck the live
            // candidates before changing either the taught path or its step.
            if (wordKey !== `${practice.index}|${currentPhrase()}` || !candidateOutlines().includes(alt) ||
                !followsPath(practice.partialStrokes, alt) || outlineParts(alt).length <= practice.partialStrokes.length) return;
            practice.activeOutline = alt;
            // The stroke was not graded against this one, so it is not compared with it.
            if (practice.miss) practice.miss = { ...practice.miss, picked: true };
            practice.strokeStep = practice.partialStrokes.length;
            renderStrokeTip();
        },
    });
}

export function renderStats() {
    // English in simple steno, or a drill waiting for Plover's link.
    const badge = document.getElementById("practiceNoRaw"), simple = englishLive() && englishText.kind === "steno_text";
    if (badge) {
        badge.toggleAttribute("hidden", !simple && (qwertyTyping() || englishLive() || hasRawStenoStream() && !practice.noRawStroke));
        badge.textContent = simple ? "Simple steno" : hasRawStenoStream() ? "No raw" : "Not linked";
    }
    const wpmEl = document.getElementById("practiceWpm");
    const accEl = document.getElementById("practiceAccuracy");
    const countEl = document.getElementById("practiceCount");
    const barCount = document.getElementById("practiceBarCount");
    const barWpm = document.getElementById("practiceBarWpm");
    const barAcc = document.getElementById("practiceBarAcc");
    const titleEl = document.getElementById("practiceLessonTitle");
    const barTitle = document.getElementById("practiceBarTitle");
    const pos = practice.phrases.length ? Math.min(practice.index + (practice.done ? 0 : 1), practice.phrases.length) : 0;
    const englishStats = englishLive() ? englishText.stats() : null;
    const countText = englishStats ? englishStats.count : practice.timeLimitMs ? formatRemain(practice.timeLimitMs - elapsedNow())
        : practice.learn ? String(practice.learn.completed + (practice.done ? 0 : (practice.phrases.length ? 1 : 0)))
        : `${pos} / ${practice.phrases.length}`;
    const wpmText = englishStats ? englishStats.wpm : speedReady() ? formatWpm(wordsPerMinute()) : "--";
    const accText = englishStats ? englishStats.accuracy : formatAccuracy(accuracyPct());
    if (wpmEl) wpmEl.textContent = wpmText;
    if (accEl) accEl.textContent = accText;
    if (countEl) countEl.textContent = countText;
    if (barCount) barCount.textContent = countText;
    if (barWpm) barWpm.textContent = wpmText;
    if (barAcc) barAcc.textContent = accText;
    if (titleEl) titleEl.textContent = practice.lessonTitle || "Practice";
    if (barTitle) barTitle.textContent = practice.lessonTitle || "Practice";
    renderLessonSteps();
    const showScores = getZone("app.view").live_scores;
    const editorOpen = !document.getElementById("customLessonPage")?.classList.contains("hidden");
    document.getElementById("practiceScores")?.classList.toggle("hidden", !showScores || editorOpen);
    document.querySelector(".practice-bar-metrics")?.classList.toggle("hidden", !showScores);
    if (!englishStats) tickTimeLimit();
    syncVoiceLock();
}

export function renderSpeakToggle() {
    const btn = document.getElementById("practiceSpeakToggle");
    const barBtn = document.getElementById("practiceBarSpeak");
    [btn, barBtn].forEach((el) => {
        if (!el) return;
        el.setAttribute("aria-pressed", practice.speakOnAdvance ? "true" : "false");
        el.classList.toggle("is-on", practice.speakOnAdvance);
        el.title = practice.speakOnAdvance ? "Speak prompts on" : "Speak prompts off";
    });
    document.getElementById("practiceSayBtn")?.classList.toggle("hidden", !practice.speakOnAdvance);
}

// Prev and next step through the lesson's group; each dims at its end of the list.
export function renderLessonSteps() {
    const prev = document.getElementById("practicePrevBtn");
    if (prev) prev.disabled = !libraryNeighbor(-1);
    const next = document.getElementById("practiceNextBtn");
    if (next) next.disabled = !libraryNeighbor(1);
}

// One English word: Book's comparison per letter, typed extras after it.
function makeEnglishWord(index) {
    const word = document.createElement("span");
    word.className = "mt-word";
    word.dataset.index = String(index);
    word.dataset.word = practice.phrases[index] || "";
    if (index > practice.index) {
        word.textContent = practice.phrases[index];
        return word;
    }
    word.classList.add(index === practice.index ? "is-current" : "is-done");
    paintEnglishLetters(word, englishText.letters(index));
    return word;
}
function paintEnglishLetters(word, letters) {
    fillPracticeLetters(word, letters);
    letters.forEach((letter, at) => { if (letter.extra) word.children[at].dataset.extra = ""; });
}
// Typing within a word repaints its letters; a new word or extra letters redraw the lines.
function renderEnglishTyped() {
    const host = document.getElementById("practiceWords");
    const index = englishText.currentIndex, letters = englishText.letters(index);
    const word = index === practice.index && host?.querySelector(`.mt-word.is-current[data-index="${index}"]`);
    const same = word && [...word.children].every((span, at) => "extra" in span.dataset === !!letters[at]?.extra);
    if (!same || !updatePracticeLetters(word, letters)) { renderMaterial(); return; }
    syncBlur(letters);
    syncPracticeCaret(undefined, letters);
    caretActivity();
}
