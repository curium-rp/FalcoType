import { renderIcons } from "../../core/ui.js";
import { ReplayClock } from "../../shared/replay-clock.js";
import { renderReplayBoard } from "../../steno-app/steno-board.js";
import { SessionGraph } from "../../graph/session-graph.js";
import { practiceGraphModel } from "../practice-graph.js";
import { timelineLabel } from "../result-counts.js";
import { resultState, setText } from "./result-state.js";

let replayView = "tape";
// The result's graph is the shared session graph, as Book's, on the dark card.
let graphView = null;
let pauseGuardsWired = false;

function wireReplayPauseGuards() {
    if (pauseGuardsWired || typeof document === "undefined") return;
    pauseGuardsWired = true;
    document.addEventListener("visibilitychange", () => { if (document.hidden) pausePlayback(); });
    window.addEventListener("blur", () => pausePlayback());
}

export function isGraphDragging() {
    return !!graphView?.drag?.moved;
}

export function setReplayViewKind(kind) {
    replayView = kind === "keyboard" ? "keyboard" : "tape";
    if (resultState.active) paintReplayView(resultState.active.session.playback[resultState.active.frame]);
}

function chordFromEvent(event) {
    if (!event) return null;
    const accurate = event.accurate !== false;
    return {
        phrase: event.phrase || "",
        expected: event.expected || "",
        actual: event.stroke || event.actual || "",
        type: event.type,
        step: event.step || 0,
        accurate,
    };
}

function describePractice(item, text) {
    const chord = chordFromEvent(item.error?.event || item.event);
    if (!chord) return;
    if (chord.phrase) text(chord.phrase, "session-graph-word");
    if (item.error) {
        text(chord.actual || "?");
        if (chord.expected) text(`→ ${chord.expected}`, "session-graph-muted");
    } else if (chord.actual || chord.expected) text(chord.actual || chord.expected, "session-graph-muted");
}

// A click or an error opens the replay there; a drag scrubs it once the replay is open.
function seekFromGraph(time, error, info = {}) {
    const active = resultState.active;
    if (!active?.session.playback.length || info.scrub && active.page !== "replay") return;
    const index = error ? active.session.playback.findIndex(frame => frame.id === error.id) : -1;
    if (!setResultPage("replay", false)) return;
    pausePlayback();
    if (index >= 0) selectFrame(index);
    else if (info.scrub) queuePlaybackSeek(time);
    else { cancelPendingSeek(); seekPlayback(time); }
}

function resultGraph() {
    const host = document.getElementById("practiceResultSessionGraph");
    if (graphView || !host) return graphView;
    graphView = new SessionGraph(host, { surface: "card", title: "Lesson graph", describe: describePractice,
        // Hovering shows that moment on the tape; leaving puts the replay back.
        inspect: item => {
            const active = resultState.active;
            if (active && !active.playing) {
                active.tape?.wake();
                paintReplayView(item.error?.event || item.event);
            }
        },
        restore: () => { const active = resultState.active; if (active && !active.playing) paintReplayView(active.session.playback[active.frame], false); },
        seek: (time, id, error, info) => seekFromGraph(time, error, info),
        play: () => { const active = resultState.active; if (active) active.playing ? pausePlayback() : playPlayback(); } });
    for (const button of host.querySelectorAll("[data-graph-error]")) button.addEventListener("click", () => {
        const item = graphView.stepError(Number(button.dataset.graphError));
        if (item) graphView.commit(item);
    });
    return graphView;
}

export function paintChart() {
    const active = resultState.active;
    if (!active) return;
    active.graphModel ||= practiceGraphModel(active.session, active.mistakes);
    const model = active.graphModel, available = !!model;
    for (const id of ["practiceResultGraph", "practiceResultSummaryChart", "practiceResultReplayChart"]) {
        document.getElementById(id)?.classList.toggle("hidden", !available);
    }
    document.getElementById("practiceResultSessionGraph")?.classList.toggle("hidden", !available);
    const empty = document.getElementById("practiceResultChartEmpty");
    if (empty) {
        empty.classList.toggle("hidden", available);
        empty.textContent = active.session.stored ? "No per-second graph for this session." : "Too little data for a speed graph.";
    }
    const view = resultGraph();
    if (!view) return;
    if (!available) { view.clear(); return; }
    if (view.model !== model) {
        view.load(model);
        // The summary in words, for the canvas (WCAG 1.1.1).
        view.canvas.setAttribute("aria-label", timelineLabel(active.session, model.points));
    }
    view.show(active.position);
    const scrubbable = active.page === "replay" && active.session.playback.length > 0;
    view.canvas.classList.toggle("is-scrubbable", scrubbable);
    view.canvas.title = scrubbable ? "Drag to seek replay" : "";
}

function frameIndexAt(ms) {
    const frames = resultState.active?.session.playback || [];
    let lo = 0, hi = frames.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (frames[mid].t <= ms) lo = mid + 1;
        else hi = mid;
    }
    return lo - 1;
}

export function pausePlayback() {
    const active = resultState.active;
    if (!active) return;
    const wasPlaying = active.playing;
    active.playing = false;
    active.clock?.pause(performance.now());
    if (active.raf) cancelAnimationFrame(active.raf);
    active.raf = 0;
    if (!wasPlaying) return;
    // The tape stays on the paused time, then settles back to idle.
    active.tape?.wake();
    const play = document.getElementById("practiceResultPlay");
    if (play) { play.innerHTML = '<i data-lucide="play"></i>'; play.title = "Play"; renderIcons(); }
}

export function paintResultPage() {
    const active = resultState.active;
    if (!active) return;
    const hasLog = active.session.playback.length > 0;
    if (!hasLog) active.page = "summary";
    const replay = active.page === "replay";
    document.getElementById("practiceResultModal")?.classList.toggle("is-replay", replay);
    for (const [id, visible] of [["practiceResultSummary", !replay], ["practiceResultReplay", replay]]) {
        const panel = document.getElementById(id);
        panel?.classList.toggle("hidden", !visible);
        panel?.setAttribute("aria-hidden", String(!visible));
    }
    document.getElementById("practiceResultShowReplay")?.classList.toggle("hidden", !hasLog || replay);
    document.getElementById("practiceResultShowSummary")?.classList.toggle("hidden", !replay);
    const graph = document.getElementById("practiceResultGraph");
    const host = document.getElementById(replay ? "practiceResultReplayChart" : "practiceResultSummaryChart");
    if (graph && host && graph.parentElement !== host) host.append(graph);
    const scrub = document.getElementById("practiceResultScrub");
    if (scrub) scrub.disabled = !replay || !hasLog;
}

export function setResultPage(page, focus = true) {
    const active = resultState.active;
    if (!active || (page === "replay" && !active.session.playback.length)) return false;
    if (page === active.page) return true;
    flushPendingSeek();
    clearInspection();
    if (page === "summary") pausePlayback();
    active.page = page;
    paintResultPage();
    paintChart();
    if (page === "replay") paintFrame(active.session.playback[active.frame]);
    const modal = document.getElementById("practiceResultModal");
    if (modal) modal.scrollTop = 0;
    if (focus) document.getElementById(page === "replay" ? "practiceResultShowSummary" : "practiceResultShowReplay")?.focus({ preventScroll: true });
    const owner = active;
    requestAnimationFrame(() => {
        if (resultState.active !== owner) return;
        graphView?.resize();
        paintChart();
        if (owner.page === "replay") paintReplayView(owner.session.playback[owner.frame], false);
    });
    return true;
}

export function paintFrame(frame) {
    const active = resultState.active;
    if (!active) return;
    paintReplayView(frame);
    setText("practiceResultFrame", frame ? `${frame.phrase || ""} / ${frame.type || "stroke"} / ${frame.stroke || frame.actual || ""}` : "");
    const word = active.wordButtons?.get(frame?.attemptId);
    const event = active.eventButtons?.get(frame?.id);
    if (active.selectedWord !== word) {
        active.selectedWord?.classList.remove("is-on");
        word?.classList.add("is-on");
        active.selectedWord = word;
        // The word list is its own scroller: keep the selected word in it, the page stays put.
        const list = word?.parentElement;
        if (list && (word.offsetTop < list.scrollTop || word.offsetTop + word.offsetHeight > list.scrollTop + list.clientHeight))
            list.scrollTop = Math.max(0, word.offsetTop - (list.clientHeight - word.offsetHeight) / 2);
    }
    if (active.selectedEvent !== event) {
        active.selectedEvent?.classList.remove("is-on");
        event?.classList.add("is-on");
        active.selectedEvent = event;
    }
}

export function paintReplayView(frame, follow = true, force = false) {
    const active = resultState.active;
    if (!active) return;
    const changed = force || active.viewFrame !== frame || active.viewKind !== replayView || active.viewPage !== active.page;
    if (force || active.viewKind !== replayView) {
        document.getElementById("practiceResultTape")?.classList.toggle("hidden", replayView !== "tape");
        document.getElementById("practiceResultKeyboard")?.classList.toggle("hidden", replayView !== "keyboard");
        document.querySelectorAll("[data-result-view]").forEach(button => {
            const selected = button.dataset.resultView === replayView;
            button.classList.toggle("is-on", selected);
            button.setAttribute("aria-pressed", String(selected));
        });
    }
    active.viewFrame = frame;
    active.viewKind = replayView;
    active.viewPage = active.page;
    if (active.page !== "replay") return;
    if (replayView === "tape") active.tape?.select(frame, follow);
    else if (changed) renderReplayBoard(document.getElementById("practiceResultKeyboard"), frame);
}

export function selectFrame(index) {
    const active = resultState.active;
    if (!active) return;
    active.tape?.wake();
    cancelPendingSeek();
    clearInspection();
    active.frame = index;
    const frame = active.session.playback[index];
    const scrub = document.getElementById("practiceResultScrub");
    if (scrub) scrub.value = String(frame?.t || 0);
    active.position = frame?.t || 0;
    graphView?.setPosition(active.position);
    paintFrame(frame);
}

export function paintWords() {
    const active = resultState.active;
    const host = document.getElementById("practiceResultWordsList");
    if (!host || !active) return;
    host.replaceChildren();
    active.wordButtons = new Map();
    active.selectedWord = null;
    const seen = new Set();
    const skipped = new Set(active.session.playback.filter(frame => frame.type === "skip").map(frame => frame.attemptId));
    active.session.playback.forEach((frame, index) => {
        if (!frame.phrase || seen.has(frame.attemptId)) return;
        seen.add(frame.attemptId);
        const button = document.createElement("button");
        button.type = "button";
        button.className = "replay-word";
        button.dataset.replayAttempt = String(frame.attemptId);
        active.wordButtons.set(frame.attemptId, button);
        button.textContent = frame.phrase;
        if (skipped.has(frame.attemptId)) button.title = "Skipped";
        button.addEventListener("click", () => { pausePlayback(); selectFrame(index); });
        host.append(button);
    });
}

export function stepWord(delta) {
    const active = resultState.active;
    if (!active) return;
    flushPendingSeek();
    const frames = active.session.playback;
    const id = frames[active.frame]?.attemptId;
    let i = active.frame + delta;
    while (i >= 0 && i < frames.length && frames[i].attemptId === id) i += delta;
    if (i >= 0 && i < frames.length) { pausePlayback(); selectFrame(i); }
}

export function seekPlayback(ms) {
    const active = resultState.active;
    if (!active) return;
    active.tape?.wake();
    const session = active.session;
    const end = Math.max(0, Number(session.elapsed_ms) || 0);
    const clamped = Math.max(0, Math.min(end, ms));
    active.position = clamped;
    graphView?.setPosition(clamped);
    const scrub = document.getElementById("practiceResultScrub");
    if (scrub) scrub.value = String(Math.round(clamped));
    const index = frameIndexAt(clamped);
    if (index !== active.frame) {
        active.frame = index;
        paintFrame(session.playback[index]);
    } else {
        paintReplayView(session.playback[index]);
    }
}

export function queuePlaybackSeek(ms) {
    const active = resultState.active;
    if (!active || !Number.isFinite(ms)) return;
    pausePlayback();
    clearInspection();
    active.pendingSeek = Math.max(0, Math.min(active.session.elapsed_ms || 0, ms));
    const scrub = document.getElementById("practiceResultScrub");
    if (scrub) scrub.value = String(Math.round(active.pendingSeek));
    if (active.seekRaf) return;
    const owner = active;
    active.seekRaf = requestAnimationFrame(() => {
        if (resultState.active !== owner) return;
        active.seekRaf = 0;
        flushPendingSeek();
    });
}

export function cancelPendingSeek() {
    const active = resultState.active;
    if (!active) return;
    if (active.seekRaf) cancelAnimationFrame(active.seekRaf);
    active.seekRaf = 0;
    active.pendingSeek = null;
}

export function flushPendingSeek() {
    const active = resultState.active;
    if (!active || active.pendingSeek == null) return;
    const ms = active.pendingSeek;
    cancelPendingSeek();
    seekPlayback(ms);
}

export function clearInspection() {
    graphView?.clearInspection(false);
}

export function setReplaySpeed(speed) {
    const active = resultState.active;
    if (!active) return;
    const next = Number(speed) || 1;
    active.speed = next;
    active.clock?.rate(next, performance.now());
}

export function playPlayback() {
    const active = resultState.active;
    if (!active) return;
    const frames = active.session.playback || [];
    if (!frames.length) return;
    wireReplayPauseGuards();
    flushPendingSeek();
    clearInspection();
    setResultPage("replay", false);
    pausePlayback();
    const duration = Math.max(0, Number(active.session.elapsed_ms) || 0);
    const replayClock = active.clock = new ReplayClock(duration, [0.5, 1, 1.5, 2, 3, 4]);
    const scrub = document.getElementById("practiceResultScrub");
    const startMs = Number(scrub?.value) || 0;
    replayClock.seek(startMs >= duration ? 0 : startMs);
    const nowStart = performance.now();
    replayClock.rate(active.speed, nowStart);
    replayClock.play(nowStart);
    active.playing = replayClock.playing;
    if (!active.playing) return;
    const play = document.getElementById("practiceResultPlay");
    if (play) { play.innerHTML = '<i data-lucide="pause"></i>'; play.title = "Pause"; renderIcons(); }
    if (replayClock.position === 0) { active.frame = -1; paintFrame(null); }
    else paintFrame(frames[active.frame]);
    const owner = active;
    const loop = (now) => {
        if (resultState.active !== owner || !active.playing) return;
        if (Number.isFinite(active.speed) && active.speed > 0 && replayClock.speed !== active.speed) replayClock.speed = active.speed;
        const ms = replayClock.sample(now);
        if (!replayClock.playing || ms >= duration) {
            seekPlayback(duration);
            pausePlayback();
            return;
        }
        seekPlayback(ms);
        active.raf = requestAnimationFrame(loop);
    };
    active.raf = requestAnimationFrame(loop);
}

export function stepFrame(delta) {
    const active = resultState.active;
    if (!active) return;
    const frames = active.session.playback || [];
    if (!frames.length) return;
    flushPendingSeek();
    setResultPage("replay", false);
    pausePlayback();
    let index = active.frame;
    if (index < 0) index = delta > 0 ? 0 : frames.length - 1;
    else index = Math.max(0, Math.min(frames.length - 1, index + delta));
    selectFrame(index);
}

export function teardownReplay() {
    pausePlayback();
    cancelPendingSeek();
    clearInspection();
    resultState.active?.tape?.destroy();
    graphView?.clear();
}
