import { fetchJSON } from "../../core/api.js";
import { formatAccuracy, formatWpm } from "../../shared/run-metrics.js";
import { hasRawStenoStream } from "../../steno-app/steno-engine.js";
import { localDayKey, nextLocalMidnight, activityFromRuns } from "../practice-time.js";
import { paintReached, paintResultCounts } from "../result-counts.js";
import { resultState, setText, formatPct, formatClock, formatDuration } from "./result-state.js";
import { paintSaveStatus } from "./save-queue.js";
import { setResultPage, pausePlayback, selectFrame } from "./replay.js";

// Mistakes typed right in a Practice mistakes drill, by result. RAM only, never saved:
// the list keeps every mistake, and a cleared one stays dimmed until Reset or the result closes.
const clearedMistakes = new Map();

export function mistakeKey(row) {
    return `${String(row.word || row.phrase || "").trim()}\u0000${String(row.expected || row.stroke || "")}`;
}

/** A drill's last try at a word decides it: right dims it, a miss or skip brings it back. */
export function markMistakeCleared(resultId, row, cleared) {
    const keys = clearedMistakes.get(resultId) || new Set();
    if (cleared) keys.add(mistakeKey(row)); else keys.delete(mistakeKey(row));
    clearedMistakes.set(resultId, keys);
}

export function clearMistakeDims(resultId) {
    clearedMistakes.delete(resultId);
}

export function remainingMistakes(session) {
    const rows = session.misstrokes || [];
    const cleared = clearedMistakes.get(session.id);
    const left = rows.filter(row => !cleared?.has(mistakeKey(row)));
    // Every mistake dimmed: practice them all again.
    return left.length ? left : rows;
}

export function paintMistakeDims() {
    const active = resultState.active;
    if (!active) return;
    const { session } = active;
    const cleared = clearedMistakes.get(session.id);
    const cards = [...(document.getElementById("practiceResultMisses")?.children || [])];
    cards.forEach(card => card.classList.toggle("is-cleared", !!cleared?.has(card.dataset.mistakeKey)));
    const dimmed = cards.filter(card => card.classList.contains("is-cleared")).length;
    const button = document.getElementById("practiceResultMistakes");
    if (button) button.textContent = cards.length && dimmed === cards.length ? "Practice all again" : "Practice mistakes";
    const offered = !!button && !button.classList.contains("hidden") && !session.transient;
    document.getElementById("practiceResultMistakesReset")?.classList.toggle("hidden", !dimmed || !offered);
}

function strokeLine(label, value) {
    const line = document.createElement("div");
    line.className = "result-miss-line";
    const name = document.createElement("span");
    name.textContent = label;
    const pill = document.createElement("span");
    pill.className = "steno-alt-pill";
    pill.textContent = value || "";
    line.append(name, pill);
    return line;
}

function lessonLabel(session) {
    const lesson = session.lessonTitle || "";
    const group = session.groupName || "";
    if (lesson && group) return `${lesson} / ${group}`;
    return lesson || group || "Practice";
}

function paintMisses(session) {
    const active = resultState.active;
    active.eventButtons = new Map();
    active.selectedEvent = null;
    const header = document.getElementById("practiceResultMissHeader");
    const rowWrap = document.getElementById("practiceResultMissRow");
    const list = document.getElementById("practiceResultMisses");
    const clean = document.getElementById("practiceResultClean");
    const button = document.getElementById("practiceResultMistakes");
    const sectionHead = header?.closest(".result-section-head");
    const hasRaw = session.stored ? !session.raw_flag : session.has_raw ?? (typeof hasRawStenoStream === "function" ? hasRawStenoStream() : true);
    if (!hasRaw) {
        if (sectionHead) sectionHead.classList.add("hidden");
        if (header) header.classList.add("hidden");
        if (rowWrap) rowWrap.classList.add("hidden");
        if (clean) clean.classList.add("hidden");
        if (button) button.classList.add("hidden");
        document.getElementById("practiceResultMistakesReset")?.classList.add("hidden");
        if (list) list.classList.add("hidden");
        return;
    }
    if (sectionHead) sectionHead.classList.remove("hidden");
    if (header) header.classList.remove("hidden");
    if (rowWrap) rowWrap.classList.remove("hidden");
    const known = !session.stored || !!session.recording;
    const rows = known ? session.misstrokes || [] : [];
    if (clean) {
        clean.classList.toggle("hidden", rows.length > 0);
        clean.textContent = known ? "No recorded mistakes." : session.recording_state === "expired" ? "Mistake details expired."
            : session.recording_state === "deleted" ? "Mistake details deleted." : "Mistake details were not saved.";
    }
    if (button) button.classList.toggle("hidden", rows.length === 0 || !!session.transient);
    if (!list) return;
    list.classList.toggle("hidden", rows.length === 0);
    list.replaceChildren();
    rows.forEach((row) => {
        const card = document.createElement("article");
        card.className = "result-miss";
        card.dataset.mistakeKey = mistakeKey(row);
        const word = document.createElement("div");
        word.className = "result-miss-word";
        word.textContent = row.word || "";
        const count = document.createElement("div");
        count.className = "result-miss-count";
        const n = Number(row.count) || 1;
        count.textContent = n === 1 && row.skipped ? "Skipped" : n === 1 ? "1 miss" : `${n} misses`;
        card.append(word, count, strokeLine("Expected", row.expected));
        if (row.actual) card.append(strokeLine("Typed", row.actual));
        (row.eventIds || []).forEach((id, n) => {
            const inspect = document.createElement("button");
            inspect.type = "button";
            inspect.className = "practice-bar-btn";
            inspect.textContent = String(n + 1);
            inspect.title = `Inspect mistake ${n + 1}`;
            inspect.dataset.replayEvent = String(id);
            active.eventButtons.set(id, inspect);
            inspect.addEventListener("click", () => {
                const index = resultState.active?.session.playback.findIndex(frame => frame.id === id) ?? -1;
                if (index >= 0) { setResultPage("replay"); pausePlayback(); selectFrame(index); }
            });
            card.append(inspect);
        });
        list.append(card);
    });
    paintMistakeDims();
}

function paintLearning(session) {
    const host = document.getElementById("practiceResultLearning");
    if (!host) return;
    const learning = session.learning;
    const mastered = learning?.mastered || [];
    const capped = learning?.capped || [];
    const unresolved = learning?.unresolved || [];
    const pending = learning?.pending || [];
    const untouched = learning?.untouched || [];
    const pendingBuffers = learning?.pendingBuffers || [];
    const reason = learning?.stoppedReason || "";
    const show = !!(learning && (reason || mastered.length || capped.length || unresolved.length));
    host.classList.toggle("hidden", !show);
    host.replaceChildren();
    if (!show) return;
    // Only these two end a run; a repeat that finds no room is listed under Unresolved.
    const notices = {
        budget_exhausted: `Repeat budget reached: this mistake would need more than ${Number(learning?.repeatBudget) || 0} repeats in one run.`,
        runaway_limit: `Runaway mistake limit reached: ${Number(learning?.overtimeMistakes) || 0} mistakes after the selected words, including mistakes on repeats.`,
    };
    if (notices[reason]) {
        const note = document.createElement("p");
        note.className = "learning-runway-note";
        note.textContent = `${notices[reason]} Completed ${Number(learning.completedAttempts) || 0} attempts.`;
        host.append(note);
    }
    const block = (title, rows, tail = "") => {
        if (!rows.length) return;
        const head = document.createElement("h2");
        head.className = "result-section";
        head.textContent = title;
        const line = document.createElement("p");
        line.textContent = rows.map(row => `${row.word} (${Number(row.count) || 1}x${tail ? ` ${tail}` : ""})`).join(", ");
        host.append(head, line);
    };
    block("Mastered repeats", mastered);
    block("Hit the repeat cap", capped, "cap");
    block("Unresolved repeat requests", unresolved);
    block("Scheduled repeats not practiced", pending);
    block("Selected entries not practiced", untouched);
    block("Spacing words not practiced", pendingBuffers);
    if (pending.length || untouched.length || pendingBuffers.length) {
        const note = document.createElement("p");
        note.textContent = "Unpracticed entries and pending repeats do not affect accuracy.";
        host.append(note);
    }
}

export function canGoNext(session, navigation) {
    if (session.transient) return true;
    return !session.stored && !!navigation.libraryNext;
}

function paintResultNavigation() {
    const active = resultState.active;
    if (!active) return;
    const { session, hooks } = active;
    const navigation = hooks.navigation?.() || session;
    const next = document.getElementById("practiceResultNext");
    if (!next) return;
    // A History result has no lesson to go on to. Elsewhere the button stays, dimmed when
    // there is nothing after this lesson (a later Lapwing theory link may fill that gap).
    next.classList.toggle("hidden", !!session.stored && !session.transient);
    next.disabled = !canGoNext(session, navigation);
    next.textContent = session.transient ? "Return to lesson" : "Next lesson";
    next.title = next.disabled ? "No next lesson in this group" : "";
}

export async function refreshTodayTime() {
    const owner = resultState.active;
    const node = document.getElementById("practiceResultToday");
    if (!owner || !node || owner.session.transient) return;
    const own = owner.timeRevision = (owner.timeRevision || 0) + 1;
    const today = localDayKey();
    const query = new URLSearchParams({ kind: "steno" });
    if (!owner.session.stored) query.set("exclude_id", owner.session.id);
    clearTimeout(owner.timeTimeout);
    try {
        const activity = await fetchJSON(`/api/practice/history/activity?${query}`);
        if (resultState.active !== owner || owner.timeRevision !== own || localDayKey() !== today) return;
        const current = !owner.session.stored && !owner.session.summary_deleted && !owner.session.rejected && localDayKey(owner.session.timestamp) === today ? (owner.session.elapsed_ms || 0) + (owner.session.incomplete_ms || 0) : 0;
        node.textContent = formatDuration(activityFromRuns(activity.runs, today).today_time_ms + current);
    } catch {
        if (resultState.active === owner && owner.timeRevision === own) node.textContent = "--";
    } finally {
        if (resultState.active === owner && owner.timeRevision === own) {
            owner.timeTimeout = setTimeout(refreshTodayTime, localDayKey() !== today ? 1 : Math.max(1, nextLocalMidnight() - Date.now() + 50));
        }
    }
}

export function paintSummaryCard() {
    const active = resultState.active;
    if (!active) return;
    const session = active.session;
    document.getElementById("practiceResultModal")?.classList.toggle("is-transient", !!session.transient);
    setText("practiceResultWpm", formatWpm(session.wpm, 1));
    setText("practiceResultAcc", formatAccuracy(session.accuracy, 1));
    setText("practiceResultConsistency", session.consistency == null ? "—" : formatPct(session.consistency));
    const noRaw = session.raw_flag === "NRS";
    for (const id of ["practiceResultWpm", "practiceResultAcc"]) {
        const item = document.getElementById(id)?.parentElement;
        item?.classList.toggle("is-text-only", noRaw);
        if (item) item.title = noRaw ? "Text only: no raw strokes to compare" : "";
    }
    document.getElementById("practiceResultNoRaw")?.toggleAttribute("hidden", !noRaw);
    paintResultCounts(document.getElementById("practiceResultCounts"), session);
    // A run stopped before its target shows how far it got, in red.
    const stopped = !!session.tags?.includes("stopped");
    const targetWords = session.target_words ?? session.mode_settings?.words_count;
    paintReached(document.getElementById("practiceResultTime"), formatClock(session.elapsed_ms),
        session.mode === "time" && session.time_limit_ms ? formatClock(session.time_limit_ms) : "", stopped);
    paintReached(document.getElementById("practiceResultWords"), String(session.words_count || 0),
        session.mode === "words" && targetWords ? String(targetWords) : "", stopped);
    document.getElementById("practiceResultWords")?.append(" words");
    setText("practiceResultDate", session.timestamp == null ? "" : new Date(session.timestamp).toLocaleString());
    const mode = document.getElementById("practiceResultMode");
    if (mode) {
        mode.textContent = session.mode ? `${session.learning_enabled ? "Learning / " : ""}${session.mode.replace(/_/g, " ")}${stopped ? " · stopped early" : ""}` : "";
        mode.classList.toggle("hidden", !session.mode);
    }
    setText("practiceResultLesson", lessonLabel(session));
    paintLearning(session);
    paintSaveStatus(session);
    document.getElementById("practiceResultRepeat")?.classList.toggle("hidden", !!session.stored);
    setText("practiceResultRepeat", session.transient ? "Repeat mistakes" : "Repeat lesson");
    paintResultNavigation();
    const hasLog = (session.playback || []).length > 0;
    document.getElementById("practiceResultPlayback")?.classList.toggle("hidden", !hasLog);
    const status = session.recording_state;
    setText("practiceResultRecordingStatus", session.recording?.partial && !hasLog ? "Restored result. Earlier replay was not retained in the checkpoint." :
        session.recording?.partial || session.graph?.partial ? "Partial graph/replay: resumed from a checkpoint" :
        session.stored && status === "expired" ? "Graph and replay expired. Summary retained." :
        session.stored && status === "deleted" ? "Graph and replay deleted. Summary retained." :
        session.stored && status === "off" ? "Summary saved. Graph and replay saving was off." :
        session.stored && status === "unavailable" ? "Summary saved. Graph and replay were not retained." :
        session.stored && status === "summary_only" ? "Summary saved. Only a Drill keeps its graph and replay." :
        !hasLog && session.stored && session.graph?.points?.length ? "Graph saved. No stroke replay available." :
        !hasLog ? "No replay available" : !session.stored && status === "off" ? "Graph and replay available until this lesson is closed. Detail saving is off." : "");
    const scrub = document.getElementById("practiceResultScrub");
    if (scrub) {
        scrub.max = String(Math.max(0, Number(session.elapsed_ms) || 0));
        if (!active.playing) scrub.value = scrub.value || "0";
    }
    document.querySelectorAll("[data-result-speed]").forEach((button) => {
        button.classList.toggle("is-on", Number(button.dataset.resultSpeed) === active.speed);
    });
    const play = document.getElementById("practiceResultPlay");
    if (play) { play.innerHTML = `<i data-lucide="${active.playing ? "pause" : "play"}"></i>`; play.title = active.playing ? "Pause" : "Play"; }
    paintMisses(session);
}
