import { showToast, renderIcons } from "../core/ui.js";
import { hasBlockingOverlay, isTextInputElement } from "../core/overlays.js";
import { replayTapeRows, mountReplayTape } from "./practice-result-tape.js";
import { recordingFrames, recordingMisses } from "./practice-recording.js";
import { buildPracticeMetrics } from "./practice-metrics.js";
import { historySaveRejection, historyRejectionToast } from "../history/history-save-rules.js";
import { resultState, setText } from "./result/result-state.js";
import {
    persistSession,
    setSaveHooks,
} from "./result/save-queue.js";
import {
    paintChart,
    paintResultPage,
    setResultPage,
    paintFrame,
    paintReplayView,
    selectFrame,
    paintWords,
    stepWord,
    queuePlaybackSeek,
    flushPendingSeek,
    playPlayback,
    pausePlayback,
    stepFrame,
    setReplaySpeed,
    setReplayViewKind,
    isGraphDragging,
    teardownReplay,
} from "./result/replay.js";
import {
    clearMistakeDims,
    remainingMistakes,
    paintMistakeDims,
    canGoNext,
    refreshTodayTime,
    paintSummaryCard,
} from "./result/summary-view.js";

export { initBookHistorySaving, buildHistorySummary, queueBookHistorySummary, flushHistoryWrites } from "./result/save-queue.js";
export { historyDetailLabel, formatPct, formatClock, formatDuration } from "./result/result-state.js";
export { mistakeKey, markMistakeCleared } from "./result/summary-view.js";

let wired = false;

setSaveHooks({
    onSaved() { if (resultState.active) refreshTodayTime(); },
    onSettled(id) {
        if (resultState.active?.session.id === id) paintResult();
    },
});

function paintResult() {
    if (!resultState.active) return;
    paintSummaryCard();
    paintResultPage();
    paintChart();
    renderIcons();
}

function persist() {
    const active = resultState.active;
    persistSession(active?.session, active?.hooks.saved);
}

function shutdown() {
    const active = resultState.active;
    if (!active) return;
    clearTimeout(active.timeTimeout);
    teardownReplay();
    document.body.classList.remove("practice-result-open");
    document.getElementById("practiceResultModal")?.classList.add("hidden");
    resultState.active = null;
}

// The drill returns to the result it came from, already saved: never save it again.
function reopenResult(session, hooks, extra = {}) {
    return openPracticeResult(session, { ...hooks, autoSave: false,
        closed(action) { hooks.closed?.(action); extra.closed?.(action); } });
}

function finish(which) {
    const active = resultState.active;
    if (!active) return;
    if (which === "next" && !canGoNext(active.session, active.hooks.navigation?.() || active.session)) return;
    const action = which;
    const hooks = active.hooks;
    const session = active.session;
    shutdown();
    hooks.closed?.(action);
    if (action === "continue" || (action === "close" && !session.stored && !session.transient)) hooks.continue?.();
    if (action === "repeat") hooks.repeat?.();
    if (action === "next") hooks.next?.();
    if (action !== "mistakes") { clearMistakeDims(session.id); return; }
    const nextRows = remainingMistakes(session);
    hooks.mistakes?.(nextRows, { id: session.id, reopen: extra => reopenResult(session, hooks, extra) });
}

function wireResultModal() {
    const modal = document.getElementById("practiceResultModal");
    if (!modal) return;
    document.getElementById("practiceResultShowReplay")?.addEventListener("click", () => setResultPage("replay"));
    document.getElementById("practiceResultShowSummary")?.addEventListener("click", () => setResultPage("summary"));
    document.getElementById("practiceResultClose")?.addEventListener("click", () => finish("close"));
    document.getElementById("practiceResultRepeat")?.addEventListener("click", () => finish("repeat"));
    document.getElementById("practiceResultNext")?.addEventListener("click", () => finish("next"));
    document.getElementById("practiceResultMistakes")?.addEventListener("click", () => finish("mistakes"));
    document.getElementById("practiceResultMistakesReset")?.addEventListener("click", () => {
        if (!resultState.active) return;
        clearMistakeDims(resultState.active.session.id);
        paintMistakeDims();
    });
    document.getElementById("practiceResultPlay")?.addEventListener("click", () => {
        const active = resultState.active;
        if (!active) return;
        if (active.playing) pausePlayback();
        else playPlayback();
    });
    document.getElementById("practiceResultPrev")?.addEventListener("click", () => stepFrame(-1));
    document.getElementById("practiceResultNextStroke")?.addEventListener("click", () => stepFrame(1));
    document.getElementById("practiceResultPrevWord")?.addEventListener("click", () => stepWord(-1));
    document.getElementById("practiceResultNextWord")?.addEventListener("click", () => stepWord(1));
    document.getElementById("practiceResultRetry")?.addEventListener("click", persist);
    document.getElementById("practiceResultScrub")?.addEventListener("input", (event) => {
        queuePlaybackSeek(Number(event.target.value) || 0);
    });
    document.getElementById("practiceResultScrub")?.addEventListener("change", flushPendingSeek);
    document.querySelectorAll("[data-result-speed]").forEach((button) => {
        button.addEventListener("click", () => {
            if (!resultState.active) return;
            setReplaySpeed(button.dataset.resultSpeed);
            paintResult();
        });
    });
    document.querySelectorAll("[data-result-view]").forEach(button => {
        button.addEventListener("click", () => {
            if (!resultState.active) return;
            setReplayViewKind(button.dataset.resultView);
        });
    });
    document.addEventListener("keydown", (event) => {
        const active = resultState.active;
        if (!active || event.defaultPrevented) return;
        const modal = document.getElementById("practiceResultModal");
        if (hasBlockingOverlay({ exclude: [modal, document.getElementById("historyModal")], includeMenus: true })) return;
        if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
            const page = event.key === "ArrowRight" ? "replay" : "summary";
            if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
                || isTextInputElement(event.target)
                || page === active.page) return;
            if (setResultPage(page)) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
            return;
        }
        const reset = event.key === "Escape" || ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "r");
        if (!reset) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) finish(active.session.stored || event.key === "Escape" ? "close" : "repeat");
    });
    window.addEventListener("resize", () => {
        const active = resultState.active;
        if (active) {
            paintChart();
            paintReplayView(active.session.playback[active.frame], false, true);
        }
    });
}

export function closePracticeResult() {
    const active = resultState.active;
    if (!active) return;
    const hooks = active.hooks;
    clearMistakeDims(active.session.id);
    shutdown();
    hooks.closed?.();
}

export function openPracticeResult(session, hooks) {
    const modal = document.getElementById("practiceResultModal");
    if (!modal || !session) return false;
    if (!wired) {
        wireResultModal();
        wired = true;
    }
    if (resultState.active) {
        if (resultState.active.session.id !== session.id) clearMistakeDims(resultState.active.session.id);
        shutdown();
    }
    const metrics = session.recording ? buildPracticeMetrics(session.recording, session.elapsed_ms) : null;
    if (session.recording) {
        session.playback = recordingFrames(session.recording);
        session.graph ||= metrics.graph;
        session.misstrokes = recordingMisses(session.recording);
        const selectable = new Set([...metrics.mistakes, ...session.playback.filter(e => e.type === "skip")].map(e => e.id));
        session.misstrokes.forEach(row => { row.eventIds = row.eventIds.filter(id => selectable.has(id)); });
    }
    session.playback ||= [];
    // A run under a History save rule shows here and is never saved.
    if (!session.stored && !session.transient && session.rejected === undefined) {
        session.rejected = historySaveRejection(session);
        if (session.rejected) showToast(historyRejectionToast(session.rejected), "warning", 5000);
    }
    session.elapsed_ms = session.playback.reduce((end, frame) => Math.max(end, frame.t), session.elapsed_ms || 0);
    const active = {
        session,
        hooks: hooks || {},
        page: "summary",
        speed: 1,
        playing: false,
        raf: 0,
        frame: -1,
        seekRaf: 0,
        pendingSeek: null,
        graphModel: null,
        position: 0,
        inputs: session.playback.filter(e => !["complete", "mistake"].includes(e.type)),
        mistakes: metrics?.mistakes || [],
    };
    resultState.active = active;
    const tapeHost = document.getElementById("practiceResultTape");
    if (tapeHost) active.tape = mountReplayTape(tapeHost, replayTapeRows(session.recording, session.playback), index => {
        pausePlayback();
        selectFrame(index);
    }, { busy: () => !!(resultState.active?.playing || isGraphDragging()) });
    const scrub = document.getElementById("practiceResultScrub");
    if (scrub) scrub.value = "0";
    modal.classList.remove("hidden");
    document.body.classList.add("practice-result-open");
    paintResult();
    setText("practiceResultToday", "--");
    refreshTodayTime();
    paintWords();
    paintFrame(null);
    requestAnimationFrame(() => {
        if (resultState.active !== active) return;
        paintChart();
        requestAnimationFrame(() => {
            if (resultState.active === active) paintChart();
        });
    });
    if (!session.stored && hooks?.autoSave !== false) persist();
    return true;
}
