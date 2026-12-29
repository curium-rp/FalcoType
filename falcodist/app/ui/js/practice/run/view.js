// Drawing the run: words, letters, Ruby, blur, caret, hints, stroke board and stats.
import { state } from "../../core/state.js";
import { alternativeParts, helperBoardAlternatives } from "../../steno/ranking.js";
import { alternativeStrokesMode } from "../../steno-app/alt-strokes-menu.js";
import { renderRubyAnnotation } from "../../steno/ruby.js";
import { alignRubyX, emptyOverText, emptyUnderText, fitRuby } from "../../core/ruby-fit.js";
import { stopPromptPrecache } from "../../reader/tts.js";
import { getZone } from "../../core/settings-zones.js";
import { hasRawStenoStream } from "../../steno-app/steno-engine.js";
import { describeHelperBoardStep, renderStenoBoard } from "../../steno-app/steno-board.js";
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
let caretSeen = { phrases: null, phrase: null, index: 0, lineStart: 0 };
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
    if (!word) {
        practiceCaret.hide(settings);
        return;
    }
    const index = practiceCaretIndex(letters ?? (englishLive() ? englishText.letters(practice.index) : currentLetters(currentSplit())));
    // A new lesson or a reset goes straight there. One word back is Undo, which glides.
    const snap = Boolean(options?.snap) || practice.phrases !== caretSeen.phrases || practice.phrases[caretSeen.index] !== caretSeen.phrase || practice.index < caretSeen.index - 1;
    // When Practice scrolls its 1- or 3-line window, the new line reuses the old
    // row's `top` coordinate; tell TextCursor so it enters as a line wrap rather
    // than sweeping backward across the row.
    const lineWrap = !snap && practice.lineStart !== caretSeen.lineStart && practice.index !== caretSeen.index
        ? Math.sign(practice.lineStart - caretSeen.lineStart) : 0;
    caretSeen = { phrases: practice.phrases, phrase: practice.phrases[practice.index], index: practice.index, lineStart: practice.lineStart };
    practiceCaret.place(host, word, index, settings, { ...options, snap, lineWrap, inset: rubyInset });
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

let packedView = null;
/** Marks the packed word lines dirty so the next draw re-measures widths. */
export function invalidatePracticeLayout() { packedView = null; }

function drawMaterial() {
    const host = document.getElementById("practiceWords");
    if (!host) { stopPromptPrecache(); packedView = null; return; }
    const parked = practice.done && practice.phrases.length > 0;
    const phrase = currentPhrase();
    if (!phrase && !parked) {
        stopPromptPrecache();
        packedView = null;
        host.classList.remove("hidden");
        host.replaceChildren();
        renderStrokeTip();
        return;
    }

    const split = currentSplit();
    const bad = split.unmatchedActual || practice.miss;
    const english = englishLive();
    const { input_ruby, ruby_gap } = feedback();
    // Ruby only appears with a raw steno stream; reserve space only when it can show.
    const roomForRuby = input_ruby && !english && hasRawStenoStream();
    if (english) practice.index = englishText.currentIndex;
    if (practice.learn && !english) {
        packedView = null;
        applyPracticeRuby(host, roomForRuby, ruby_gap, false);
        renderLearningMaterial(host, split, bad, parked);
        alignPracticeRuby(host);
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
    const multiline = limit > 1;
    const shiftAt = multiline ? 2 : 1;
    const makeWord = english ? makeEnglishWord : (index) => makePracticeWord(index, split, bad);

    // Fast path: when visible lines, width, and word list did not change and the
    // active word stays before the line-shift threshold, update only the changed
    // word(s) in place instead of rebuilding and measuring 80 probe elements.
    if (!parked && layout !== "hidden" && packedView &&
        packedView.runRevision === practiceRunRevision &&
        packedView.phrases === practice.phrases &&
        packedView.phrasesLen === practice.phrases.length &&
        packedView.lineStart === practice.lineStart &&
        packedView.layout === layout &&
        packedView.english === english &&
        packedView.summaryOpen === practice.summaryOpen &&
        !packedView.hadExtras &&
        packedView.width === host.clientWidth) {
        const englishHasExtras = english && (
            englishText.letters(packedView.renderedIndex)?.some((l) => l.extra) ||
            englishText.letters(practice.index)?.some((l) => l.extra)
        );
        const targetWord = !englishHasExtras ? host.querySelector(`.mt-word[data-index="${practice.index}"]`) : null;
        const currentLine = targetWord ? Array.prototype.indexOf.call(host.children, targetWord.parentElement) : -1;
        if (targetWord && currentLine >= 0 && currentLine < shiftAt) {
            const lo = Math.min(packedView.renderedIndex, practice.index);
            const hi = Math.max(packedView.renderedIndex, practice.index);
            for (let idx = lo; idx <= hi; idx++) {
                const existing = host.querySelector(`.mt-word[data-index="${idx}"]`);
                if (existing) existing.replaceWith(makeWord(idx));
            }
            applyPracticeRuby(host, roomForRuby, ruby_gap, currentLine >= 1);
            alignPracticeRuby(host);
            packedView.renderedIndex = practice.index;
            renderStrokeTip();
            syncPromptPrecache();
            return;
        }
    }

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
    const packed = packWordLines(host, indexes, makeWord, multiline);
    let currentLine = 0;
    packed.forEach((line, index) => {
        if (line.some((word) => Number(word.dataset.index) === practice.index)) currentLine = index;
    });
    const anchorIndex = multiline ? currentLine - 1 : currentLine;
    if (!parked && currentLine >= shiftAt && !host.dataset.clipping) {
        const anchor = packed[anchorIndex];
        const nextStart = anchor ? Number(anchor[0].dataset.index) : NaN;
        if (Number.isInteger(nextStart) && nextStart > practice.lineStart) {
            practice.lineStart = nextStart;
            packedView = null;
            host.dataset.clipping = "1";
            drawMaterial();
            delete host.dataset.clipping;
            return;
        }
    }
    // Fit Ruby into the existing ink gap (no line pushing).
    applyPracticeRuby(host, roomForRuby, ruby_gap, currentLine >= 1);
    host.replaceChildren();
    packed.slice(0, limit).forEach((line) => {
        const row = document.createElement("div");
        row.className = "mt-line";
        line.forEach((word) => row.append(word));
        host.append(row);
    });
    packedView = !parked && layout !== "hidden" ? {
        runRevision: practiceRunRevision,
        phrases: practice.phrases,
        phrasesLen: practice.phrases.length,
        lineStart: practice.lineStart,
        layout,
        english,
        summaryOpen: practice.summaryOpen,
        hadExtras: english && !!host.querySelector(".mt-letter[data-extra]"),
        width: host.clientWidth,
        renderedIndex: practice.index,
    } : null;
    alignPracticeRuby(host);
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
let glyphHeightRatio = 1.2;
let rubyFitKey = "";
function applyPracticeRuby(host, enabled, space, hasLineAbove) {
    if (!enabled) {
        if (rubyFitKey !== "off") {
            host.style.removeProperty("--ruby-size");
            host.style.setProperty("--ruby-drop", "0px");
            rubyInset = 0;
            rubyFitKey = "off";
        }
        return;
    }
    const { phrases } = practice;
    if (runCharacters.phrases !== phrases || runCharacters.length !== phrases.length)
        runCharacters = { phrases, length: phrases.length, text: [...new Set(phrases.join(""))].join("") };
    const style = getComputedStyle(host), { text } = runCharacters;
    const fontSize = parseFloat(style.fontSize) || 26;
    const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.55;
    const rawGap = parseFloat(style.getPropertyValue("--line-gap"));
    const lineGap = Number.isFinite(rawGap) ? rawGap : .85;
    const key = `${space}|${hasLineAbove ? 1 : 0}|${fontSize}|${lineHeight}|${lineGap}|${style.fontFamily}|${glyphHeightRatio}|${text}`;
    if (key === rubyFitKey) return;
    rubyFitKey = key;
    const boxGap = hasLineAbove ? lineHeight + lineGap * fontSize - glyphHeightRatio * fontSize : Infinity;
    const fit = fitRuby({
        space,
        wordSize: fontSize,
        family: style.fontFamily,
        boxGap,
        above: hasLineAbove ? emptyUnderText(style, text) : 0,
        word: emptyOverText(style, text),
        hasLineAbove,
        hasNotes: false,
        allowReserve: false,
    });
    host.style.setProperty("--ruby-size", `${fit.size}px`);
    host.style.setProperty("--ruby-drop", `${fit.drop}px`);
    rubyInset = fit.inset;
}

// Smoothly clamp long multi-stroke Ruby so it stops expanding past 25% of the next word.
function alignPracticeRuby(host) {
    const word = host.querySelector(`.mt-word.is-current[data-index="${practice.index}"]`);
    const rt = word?.querySelector("rt.ruby-feedback");
    if (!rt) return;
    const multiStroke = rt.querySelectorAll(".ruby-stroke").length > 1;
    if (!multiStroke) { rt.style.removeProperty("--ruby-shift-x"); return; }
    const wordRect = word.getBoundingClientRect(), rubyWidth = rt.getBoundingClientRect().width;
    if (!wordRect.width || !rubyWidth) return;
    const next = word.nextElementSibling;
    const nextRect = next?.classList?.contains("mt-word") ? next.getBoundingClientRect() : null;
    const sameLine = nextRect && Math.abs(nextRect.top - wordRect.top) < 4;
    const canvas = document.getElementById("practiceCanvas");
    const minLeft = canvas ? canvas.getBoundingClientRect().left + 4 : -Infinity;
    const shift = alignRubyX({
        wordLeft: wordRect.left,
        wordRight: wordRect.right,
        rubyWidth,
        nextLeft: sameLine ? nextRect.left : null,
        nextRight: sameLine ? nextRect.right : null,
        minLeft,
        multiStroke: true,
    });
    if (shift) rt.style.setProperty("--ruby-shift-x", `${shift}px`);
    else rt.style.removeProperty("--ruby-shift-x");
}

// Ruby sits on the font's glyph box; measure its height in em for ink-gap math.
function measureGlyphBox(probe) {
    const glyph = document.createElement("span");
    glyph.textContent = "x";
    // Inline in a block: as a flex item it would measure the line instead.
    probe.style.display = "block";
    probe.append(glyph);
    const height = glyph.getBoundingClientRect().height;
    // Zero while Practice is hidden; the last measure stands.
    if (height) glyphHeightRatio = height / parseFloat(getComputedStyle(glyph).fontSize);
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
    measureGlyphBox(probe);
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

const LOADING_STATUS_DELAY_MS = 200;
let pendingBoardTimer = 0;
let pendingBoardShown = false;

function clearPendingBoardStatus() {
    clearTimeout(pendingBoardTimer);
    pendingBoardTimer = 0;
    pendingBoardShown = false;
}

export function renderStrokeTip() {
    const phrase = currentPhrase();
    if (!phrase || practice.done || qwertyTyping()) {
        clearPendingBoardStatus();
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
        clearPendingBoardStatus();
        renderStenoBoard({ idle: true, presentation: fb.diagram });
        return;
    }
    // English on Steno: the word's own outlines are still coming (a fresh start, or
    // new words after ESC). Keep the blank board quiet for fast warm lookups and only
    // show the loading status in the top/number-bar slot if it genuinely waits.
    if (info.pending) {
        if (!pendingBoardShown && !pendingBoardTimer) {
            pendingBoardTimer = setTimeout(() => {
                pendingBoardTimer = 0;
                pendingBoardShown = true;
                renderStrokeTip();
            }, LOADING_STATUS_DELAY_MS);
        }
        renderStenoBoard({
            blank: true,
            presentation: fb.diagram,
            status: pendingBoardShown ? "Loading verified outlines…" : "",
        });
        return;
    }
    clearPendingBoardStatus();
    practice.hintSeen ||= fb.diagram !== "off";
    const hasMiss = graded;

    // Other outlines still on the strokes typed, by the word's dictionary parts.
    // English on Steno has verified HelperResolver paths, so it shares Book's
    // exact tier, folded-suffix, command-step and hover-note logic.
    const typed = practice.partialStrokes, mode = alternativeStrokesMode();
    const selectedPath = info.paths?.get(outline) || null;
    let alternatives = [];
    let boardMeta = { label: phrase, hover: info.phrasing?.has(outline) ? "Phrasing brief" : "" };
    if (selectedPath) {
        const candidates = info.list.map((item) => info.paths.get(item)).filter(Boolean);
        const choices = helperBoardAlternatives(candidates, selectedPath, {
            step: typed.length,
            typed,
            mode,
            preference: multiStrokePreference(),
            phraseMode: "auto",
            requireRemaining: true,
        });
        alternatives = mode !== "off" ? choices.words : [];
        boardMeta = describeHelperBoardStep(selectedPath, {
            step: practice.strokeStep,
            word: phrase,
            choices,
            candidates,
        });
    } else if (mode !== "off") {
        // A phrasing system's outline (Jeff phrasing) is a phrase brief, with its border;
        // Practice has no Phrase briefs setting, so its list works as Auto.
        const row = (item) => ({ outline: item, steps: outlineParts(item), pieces: null,
            ...(info.phrasing?.has(item) ? { brief: true } : {}) });
        alternatives = alternativeParts(info.list.filter((item) => item !== outline &&
            followsPath(typed, item) && outlineParts(item).length > typed.length).map(row), row(outline), typed.length, mode, { preference: multiStrokePreference() });
    }
    renderStenoBoard({
        ...resolveBoardHighlight({
            outline,
            step: practice.strokeStep,
            compare: hasMiss ? practice.miss.stroke : "",
            partial: !!practice.miss?.partial,
        }),
        plain: outline || "xxx",
        presentation: fb.diagram,
        label: boardMeta.label,
        hover: boardMeta.hover,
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

const setText = (el, text) => { if (el && el.textContent !== text) el.textContent = text; };
const setHidden = (el, hidden) => { if (el && el.classList.contains("hidden") !== hidden) el.classList.toggle("hidden", hidden); };

export function renderStats() {
    // English in simple steno, or a drill waiting for Plover's link.
    const badge = document.getElementById("practiceNoRaw"), simple = englishLive() && englishText.kind === "steno_text";
    if (badge) {
        const hideBadge = !simple && (qwertyTyping() || englishLive() || hasRawStenoStream() && !practice.noRawStroke);
        if (badge.hidden !== hideBadge) badge.hidden = hideBadge;
        setText(badge, simple ? "Simple steno" : hasRawStenoStream() ? "No raw" : "Not linked");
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
    const titleText = practice.lessonTitle || "Practice";
    setText(wpmEl, wpmText);
    setText(accEl, accText);
    setText(countEl, countText);
    setText(barCount, countText);
    setText(barWpm, wpmText);
    setText(barAcc, accText);
    setText(titleEl, titleText);
    setText(barTitle, titleText);
    renderLessonSteps();
    const showScores = getZone("app.view").live_scores;
    const editorOpen = !document.getElementById("customLessonPage")?.classList.contains("hidden");
    setHidden(document.getElementById("practiceScores"), !showScores || editorOpen);
    setHidden(document.querySelector(".practice-bar-metrics"), !showScores);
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
    const prevDisabled = !libraryNeighbor(-1);
    if (prev && prev.disabled !== prevDisabled) prev.disabled = prevDisabled;
    const next = document.getElementById("practiceNextBtn");
    const nextDisabled = !libraryNeighbor(1);
    if (next && next.disabled !== nextDisabled) next.disabled = nextDisabled;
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
