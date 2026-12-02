// The end of a run: the saved session, its history fields and the result card.
import { state } from "../../core/state.js";
import { showToast } from "../../core/ui.js";
import { getEngineMode, getTheory, hasRawStenoStream } from "../../steno-app/steno-engine.js";
import { isEnglishActivity } from "../english-run.js";
import { timeLabel } from "../../float-bar/float-bar.js";
import { openPracticeResult, buildHistorySummary } from "../practice-result.js";
import { buildPracticeMetrics } from "../practice-metrics.js";
import { letterOutcome, round1, wpm } from "../../shared/run-metrics.js";
import { recordPracticeEvent, recordingId, recordingMisses, recordingFrames, snapshotRecording } from "../practice-recording.js";
import { libraryNeighbor, stepLibraryLesson } from "../lesson-nav.js";
import { practice, drawer, feedback, runSettings, currentPhrase, finalTextChars, prepareRecording, accuracyPct } from "./run-state.js";
import { pendingLessonLoad, practiceRunRevision, discardedAttempts, restartLesson } from "./session.js";
import { mistakeDrill, startMistakeDrill, restartMistakeDrill, returnFromMistakeDrill } from "./mistake-drill.js";
import { renderMaterial, renderStats } from "./view.js";
import { stopTimer, syncPracticeWakeLock } from "./stage.js";

function drillTags() {
    const tags = [];
    const lang = String(state.bookLanguage || state.pageLanguage || "en").split("-")[0].toLowerCase() || "en";
    tags.push(`lang:${lang}`);
    if (state.practiceGroup) tags.push(`group:${state.practiceGroup}`);
    const lesson = state.practiceLesson || practice.lessonTitle;
    if (lesson) tags.push(`lesson:${lesson}`);
    const run = practice.appliedMode || runSettings();
    if (practice.learn) tags.push("learning");
    if (practice.stopped) tags.push("stopped");
    if (run.target === "time") tags.push(`time:${timeLabel(run.time_seconds)}`);
    else tags.push(`words:${practice.learn?.passLength || run.words}`);
    return tags;
}

// The settings that change what counts as correct. Runs with different rules
// are never compared as equal. History keeps its own names so earlier runs stay
// in the same comparison group; simple typography is retired (always off).
const HISTORY_SPACE = { off: "spaceOff", before: "spaceBeforeOutput", after: "spaceAfterOutput", exact: "spaceExact" };
function scoringSettings() {
    const { case_sensitive, space_match, skip_words, delete_correct_words } = drawer();
    return { caseSensitive: case_sensitive, spacePlacement: HISTORY_SPACE[space_match], allowSkipWords: skip_words,
        allowDeleteCorrectWords: delete_correct_words, simpleTypography: false };
}

// History keeps its own record shape: words_count, time_target ("1m"), repeat_rule ("2x").
function historyModeSettings(run) {
    return { words_count: run.words, time_target: timeLabel(run.time_seconds), repeat_rule: `${run.repeat}x` };
}

// NRS: text only. Press spacing and stroke errors stay empty, never guessed; Raw is the final text.
function noRawGraph(graph, finals) {
    return { ...graph, pauses: [], points: graph.points.map((point, i) => ({ ...point, raw: finals[i], spm: null, errors: null, pause_ms: 0 })) };
}

// The run ended inside a word: credit its correct start, as Monkeytype's timed
// tests and bail-outs do. A wrong word earns no WPM but stays in the final text.
function creditUnfinishedWord() {
    const typed = practice.lastMiss || practice.typedBuffer;
    if (practice.done || !typed.trim() || practice.index >= practice.phrases.length) return;
    const letters = letterOutcome(currentPhrase(), typed, drawer().case_sensitive);
    if (letters.wrong || letters.extra) {
        practice.looseChars += letters.correct; practice.errorChars += letters.wrong; practice.extraChars += letters.extra;
    } else practice.matchedChars += letters.correct;
    practice.typedBuffer = ""; practice.lastMiss = "";
    prepareRecording();
    recordPracticeEvent("input", { actual: typed, accurate: !letters.wrong && !letters.extra, chars: 0, matchedChars: practice.matchedChars, finalChars: finalTextChars() });
}

function buildSession() {
    const elapsed = Math.max(0, Math.round(practice.elapsedMs));
    const speed = wpm(practice.matchedChars, elapsed);
    const recording = snapshotRecording(practice.phrases.map((phrase, i) => ({ phrase, stroke: practice.strokes[i] || "", attemptId: practice.attemptIds[i] })),
        { input: getEngineMode(), theory: getTheory(), drawer: drawer(), run: practice.appliedMode, learning: !!practice.learn, feedback: feedback() });
    const metrics = buildPracticeMetrics(recording, elapsed);
    const noRaw = practice.noRawStroke;
    const graph = noRaw ? noRawGraph(metrics.graph, metrics.finals) : metrics.graph;
    const measured = noRaw ? { raw: round1(wpm(finalTextChars(), elapsed)), spm: null, consistency: null, stroke_count: null, error_count: null, error_chars: null, extra_chars: null, missed_chars: null,
        interval_avg_ms: null, interval_sd_ms: null, interval_count: null, idle_ms: null } :
        { raw: metrics.raw, spm: metrics.spm, consistency: metrics.consistency, stroke_count: metrics.totals.strokes, error_count: metrics.totals.errors,
            error_chars: practice.errorChars, extra_chars: practice.extraChars, missed_chars: practice.missedChars, ...metrics.cadence };
    return {
        id: recordingId(),
        stored: false,
        // When the run ended; its length is elapsed_ms.
        timestamp: Date.now(),
        source: practice.english ? "english" : state.practiceGroup ? "curriculum" : "custom",
        pool: practice.english || null,
        source_ref: { group: state.practiceGroup || "", lesson: practice.lessonTitle },
        // Without a source ID the server uses a stable name key, never a new random one.
        history_identity: practice.historyIdentity || null,
        outcome: "completed",
        recording,
        wpm: round1(speed),
        ...measured,
        raw_flag: noRaw ? "NRS" : null,
        graph,
        scoring: scoringSettings(),
        theory: getTheory(),
        learning_enabled: !!practice.learn,
        mode_settings: historyModeSettings(practice.appliedMode || runSettings()),
        accuracy: accuracyPct(),
        accuracy_basis: "completed_word",
        attempts: practice.correct + practice.mistyped,
        correct_attempts: practice.correct,
        mode: practice.timeLimitMs ? "time" : (practice.appliedMode || runSettings()).target,
        input_mode: getEngineMode(),
        has_raw: !noRaw && hasRawStenoStream(),
        tags: drillTags(),
        elapsed_ms: Math.round(elapsed),
        words_count: practice.learn ? practice.learn.completed : practice.index,
        time_limit_ms: practice.timeLimitMs || undefined,
        // Summary counters kept after replay detail expires. An NRS run reports
        // Undo and skips only when the app actually received one.
        undo_count: noRaw ? metrics.totals.undos || null : metrics.totals.undos, skip_count: noRaw ? metrics.totals.skips || null : metrics.totals.skips,
        correct_chars: practice.matchedChars,
        hint_count: practice.hintCount, restart_count: discardedAttempts.count, incomplete_ms: Math.round(discardedAttempts.ms),
        misstrokes: recordingMisses(recording),
        playback: recordingFrames(recording),
        lessonTitle: practice.lessonTitle || "",
        groupName: state.practiceGroup || "",
        learning: practice.learn?.report() || null,
        ...practice.resultSummary,
        summary_saved: practice.resultSaved,
        recording_state: practice.resultRecordingState,
    };
}

function showFinishedLesson(message) {
    practice.done = true;
    practice.actualText = "";
    stopTimer();
    renderMaterial();
    renderStats();
    const input = document.getElementById("practiceInput");
    if (input) {
        input.value = "";
        input.blur();
        input.disabled = true;
    }
    if (message) showToast(message);
    syncPracticeWakeLock();
}

export function completeLesson() {
    if (practice.summaryOpen) return;
    creditUnfinishedWord();
    stopTimer();
    if (mistakeDrill) {
        const session = { ...buildSession(), transient: true, groupName: "" };
        showFinishedLesson("");
        practice.summaryOpen = true;
        const opened = openPracticeResult(session, {
            autoSave: false,
            repeat: restartMistakeDrill,
            closed(action) {
                practice.summaryOpen = false;
                if (action !== "repeat" && !mistakeDrill?.restarting) returnFromMistakeDrill();
            },
        });
        if (!opened) returnFromMistakeDrill();
        return;
    }
    const owner = practice;
    const runRevision = practiceRunRevision;
    const session = buildSession();
    const ownsRun = () => practice === owner && practiceRunRevision === runRevision;
    const canNavigate = () => ownsRun() && !pendingLessonLoad;
    practice.resultSummary = JSON.parse(JSON.stringify(buildHistorySummary(session)));
    showFinishedLesson("");
    practice.summaryOpen = true;
    const opened = openPracticeResult(session, {
        // Next steps through the lesson's group, like the bar's Next.
        navigation: () => ({ libraryNext: canNavigate() && !isEnglishActivity() && !!libraryNeighbor(1) }),
        async saved(row) {
            if (owner.resultSummary?.id !== session.id) return;
            owner.resultSaved = true;
            owner.resultRecordingState = row.recording_state;
        },
        repeat() {
            if (!canNavigate()) return;
            restartLesson();
        },
        next() {
            if (!canNavigate()) return;
            stepLibraryLesson(1);
        },
        continue() {
            if (!canNavigate()) return;
            restartLesson();
        },
        mistakes(list, origin) {
            if (!canNavigate()) return;
            startMistakeDrill(list, origin);
        },
        closed() {
            if (ownsRun()) practice.summaryOpen = false;
        },
    });
    if (!opened) practice.summaryOpen = false;
}
