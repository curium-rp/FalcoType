import { fetchJSON, fetchBlob } from "../core/api.js";
import { renderIcons, showToast } from "../core/ui.js";
import { hasBlockingOverlay } from "../core/overlays.js";
import { formatAccuracy } from "../shared/run-metrics.js";
import { formatPct, formatClock, openPracticeResult, flushHistoryWrites, historyDetailLabel } from "../practice/practice-result.js";
import { setHistoryOpen, startMistakeDrill } from "../practice/practice.js";
import { getZone, loadZone } from "../core/settings-zones.js";
import { toggleHistorySettings, closeHistorySettings } from "./history-settings.js";
import { renderHistoryTrend, destroyPracticeChart, historyFamilyChoices, setHistoryFamily } from "../practice/practice-charts.js";
import { historyOverviewHTML, paintHistoryStats, clearHistoryStats } from "./history-stats.js";
import { historyShortName, historyActivityName } from "./history-trend.js";
import { localDayKey, nextLocalMidnight } from "../practice/practice-time.js";
import { historyActivityHTML, createActivityPanel } from "./history-activity-panel.js";
import { bookFinishLabel } from "../book/result/book-result.js";
import { requestBookPractice } from "../book/book-practice.js";

const PAGE_SIZE = 50;
// The day, and a load that failed, are checked at least this often:
// a timer set for midnight runs late after sleep.
const WATCH_MS = 60000;
// A recovery saves several runs at once: one refresh serves them.
const SAVED_DELAY_MS = 150;
const INVALID_DATES = "End date must be on or after start date.";
const FILTER_IDS = ["historyActivity", "historyMaster", "historyAccuracyBasis", "historyMode", "historyFrom", "historyTo", "historyPeriod", "historyRawFlag", "historyTheory", "historyLesson"];
let requestedKind = null;
let offset = 0, latestCohort = "";
// How much a refresh reloads: the table, or all that the filters change.
// Activity ignores the filters and loads by itself (history-activity-panel.js).
const SCOPE = { table: 0, filters: 1 };
let neededScope = SCOPE.table;
let revision = 0;
let reviewRevision = 0, reviewController = null;
function cancelReview() { ++reviewRevision; reviewController?.abort(); reviewController = null; }
let filterTimer = null;
let savedTimer = null, watchTimer = null, shownDay = "";
// The query the numbers on screen answer, null while there are none. They stay
// through a failed reload of that query and through nothing else.
let shownQuery = null;
let viewFailed = false, settingsLoaded = false;
let activityPanel = null;
// The "Show Drill runs" setting this view last loaded with.
let shownDrill = true;
let locateRequest = null, selectedSessionId = null, trendRows = [];
let sorting = { field: "date", direction: "desc" };
let exportController = null, masterRows = [];
let historyKind = "steno";
let codeCatalog = { mode: { 0: "words", 1: "time", 2: "unlimited", 3: "chunk" }, chunk: { 0: "short", 1: "medium", 2: "long", 3: "thicc" } };
// The material ID is an internal pointer, so the table does not show it.
const columns = [["lesson", "Title"], ["wpm", "WPM"], ["raw", "Raw WPM"], ["accuracy", "Accuracy"], ["consistency", "Consistency"],
    ["mode", "Mode"], ["duration", "Time"], ["date", "Date"]];
const defaultDirection = field => ["lesson", "mode"].includes(field) ? "asc" : "desc";
const el = id => document.getElementById(id);
export function isHistoryOpen() { return !!el("historyModal") && !el("historyModal").classList.contains("hidden"); }
const report = err => { showToast(err.message || "Could not load history", "error"); };

function filters() {
    const query = new URLSearchParams({ kind: historyKind });
    const mode = el("historyMode")?.value;
    if (mode) query.set("mode", mode);
    // "drill:learning" is activity 1l: Learning is its own choice, so plain Drill leaves it out.
    const [activity, learning] = (el("historyActivity")?.value || "").split(":");
    if (activity) {
        query.set("activity", activity);
        if (activity !== "book") query.set("learning", learning ? "learning" : "normal");
    }
    for (const [id, key] of [["historyTheory", "theory"], ["historyLesson", "lesson"], ["historyRawFlag", "raw_flag"]]) {
        if (el(id)?.value) query.set(key, el(id).value);
    }
    if (el("historyMaster")?.value) query.set("master_id", el("historyMaster").value);
    if (el("historyAccuracyBasis")?.value) query.set("accuracy_basis", el("historyAccuracyBasis").value);
    const period = el("historyPeriod")?.value;
    if (period === "custom") {
        for (const [id, key] of [["historyFrom", "since"], ["historyTo", "until"]]) {
            if (!el(id).value) continue;
            const date = new Date(`${el(id).value}T00:00:00`);
            if (key === "until") date.setDate(date.getDate() + 1);
            query.set(key, String(date.getTime()));
        }
    } else if (period) {
        const start = new Date(); start.setHours(0, 0, 0, 0);
        start.setDate(start.getDate() - (Number(period) - 1));
        query.set("since", String(start.getTime()));
        query.set("until", String(nextLocalMidnight()));
    }
    if (!shownDrill) query.set("hide_drill", "true");
    const cohort = el("historyCohort")?.value;
    if (cohort === "") { if (latestCohort) query.set("cohort", latestCohort); }
    else if (cohort && cohort !== "all") query.set("cohort", cohort);
    return query;
}

function setMoreFilters(open, restoreFocus = false) {
    el("historyMoreFilters").hidden = !open;
    el("historyMoreBtn").setAttribute("aria-expanded", String(open));
    if (!open && restoreFocus) el("historyMoreBtn").focus({ preventScroll: true });
}

function syncFilterControls() {
    const custom = el("historyPeriod").value === "custom";
    el("historyCustomDates").hidden = !custom;
    const from = el("historyFrom"), to = el("historyTo");
    to.setCustomValidity(custom && from.value && to.value && from.value > to.value ? INVALID_DATES : "");
    const count = ["historyMaster", "historyMode", "historyTheory", "historyAccuracyBasis"].filter(id => el(id).value).length +
        Number(el("historyCohort").value !== "all") + Number(custom && !!(from.value || to.value));
    el("historyMoreBtn").textContent = `More filters${count ? ` · ${count}` : ""}`;
    showFullName("historyMaster"); showFullName("historyCohort");
}

// Lists show short names; the chosen one's full name is the hover text.
function showFullName(id) {
    const select = el(id);
    select.title = select.value ? select.selectedOptions[0]?.title || "" : "";
}

function changeFilter(id, debounce = false) {
    clearTimeout(filterTimer);
    if (id !== "historyCohort") el("historyCohort").value = "all";
    if (id === "historyActivity") el("historyMaster").value = "";
    syncFilterControls();
    offset = 0; locateRequest = null; selectedSessionId = null;
    // Retire in-flight replies immediately, including during the search debounce.
    ++revision; cancelReview();
    if (!el("historyTo").checkValidity()) {
        showInvalidDates();
        setMoreFilters(true); el("historyTo").reportValidity(); return;
    }
    if (debounce) filterTimer = setTimeout(() => refreshHistory().catch(report), 250);
    else refreshHistory().catch(report);
}

function paintCohorts(cohorts) {
    const select = el("historyCohort");
    const previous = select.value;
    const previousLabel = select.selectedOptions[0]?.textContent || "Selected setup", previousTitle = select.selectedOptions[0]?.title || previousLabel;
    select.replaceChildren();
    // The setup parts follow the title, so the title gets less room than in the material list.
    const label = (title, parts) => [[historyShortName(title, 32), ...parts].filter(Boolean).join(" / "), [title, ...parts].filter(Boolean).join(" / ")];
    for (const [value, [text, full]] of [["all", ["All selected sessions"]], ["", ["Latest setup"]], ...cohorts.map(value => {
        let setup; try { setup = JSON.parse(value); } catch { return [value, ["Unknown setup"]]; }
        if (!setup || typeof setup !== "object") return [value, ["Unknown setup"]];
        const material = masterRows.find(row => row.id === setup.master_id || row.kind === "book" && row.source_key === setup.book_id);
        if (setup.source === "english") return [value, label(`English ${setup.pool}`, [
            setup.mode === "time" ? formatClock(setup.time_limit_ms) : `${setup.target_words} words`, setup.input_mode])];
        if (setup.source === "book") return [value, label(material?.title || "Book", [
            setup.mode === "chunk" ? "Chunk" : setup.mode === "unlimited" ? "Unlimited" : formatClock(setup.time_limit_ms), setup.input_mode,
            setup.theory, setup.settings?.chunk, setup.settings?.time_cut_mode,
            setup.settings?.kokoro_enabled ? "TTS" : "Silent", setup.settings?.media_enabled ? "Media" : "No media"])];
        return [value, label(material?.title || setup.lesson || "Practice", [setup.source, setup.learning ? "Learning" : "Normal",
            setup.mode, setup.target, setup.input, setup.theory, setup.repeat])];
    })]) {
        const option = document.createElement("option");
        option.value = value; option.textContent = text; option.title = full || text; select.append(option);
    }
    if (previous && previous !== "all" && !cohorts.includes(previous)) {
        const option = document.createElement("option"); option.value = previous; option.textContent = previousLabel;
        option.title = previousTitle; select.append(option);
    }
    // Latest setup stays its own choice, so a newer setup replaces the old one.
    select.value = previous; showFullName("historyCohort");
    const latest = previous === "" ? cohorts[0] || "" : latestCohort, changed = latest !== latestCohort;
    latestCohort = latest;
    return changed;
}

function iconButton(icon, title, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "practice-bar-btn";
    button.title = title;
    button.setAttribute("aria-label", title);
    button.innerHTML = `<i data-lucide="${icon}"></i>`;
    button.addEventListener("click", async () => {
        button.disabled = true;
        try { await action(); } catch (err) { report(err); } finally { button.disabled = false; }
    });
    return button;
}

// Book and English runs save only their summary, which the row already shows. The open-detail
// button stays in place, dimmed, as a document crossed at the corner: no detail saved.
function summaryOnlyMark() {
    const mark = document.createElement("button");
    mark.type = "button"; mark.className = "practice-bar-btn history-summary-only"; mark.disabled = true;
    mark.title = "Summary only: no graph or replay saved"; mark.setAttribute("aria-label", mark.title);
    mark.innerHTML = '<i data-lucide="file-x-corner"></i>';
    return mark;
}

async function review(id, kind) {
    cancelReview();
    const request = reviewRevision, controller = new AbortController();
    reviewController = controller;
    let row;
    try { row = await fetchJSON(`/api/practice/history/${encodeURIComponent(id)}?kind=${kind}`, { signal: controller.signal }); }
    catch (error) { if (request === reviewRevision && isHistoryOpen()) throw error; return; }
    finally { if (reviewController === controller) reviewController = null; }
    if (!isHistoryOpen() || request !== reviewRevision) return;
    const listed = [...el("historyTableBody").rows].find(item => item.dataset.sessionId === id);
    if (listed && listed.dataset.recordingState !== row.recording_state) {
        listed.replaceWith(sessionRow(row)); renderIcons();
    }
    openPracticeResult({ ...row, stored: true }, {
        async mistakes(rows, origin) {
            // Back from a drill, this result shows over Practice: drill again from there.
            if (!isHistoryOpen()) { startMistakeDrill(rows, origin); return; }
            const request = reviewRevision;
            const current = () => request === reviewRevision && isHistoryOpen();
            try {
                const switched = await requestBookPractice(false);
                if (!current()) return;
                if (!switched) throw new Error("Could not switch to Practice. Try again.");
                closeHistoryUI();
                startMistakeDrill(rows, origin);
            } catch (error) { if (current()) report(error); }
        },
    });
}

function codeKey(row, domain) {
    const field = `${domain}_code`;
    if (Object.hasOwn(row, field)) return codeCatalog[domain]?.[row[field]] ?? null;
    if (domain === "mode") return row.mode || "words";
    return null;
}
const codeLabel = (row, domain) => {
    const key = codeKey(row, domain);
    return key ? ({ thicc: "Thicc" }[key] || key[0].toUpperCase() + key.slice(1)) : `Unknown (${row[`${domain}_code`] ?? "unavailable"})`;
};
const numberText = value => Number.isFinite(value) ? String(Math.round(value * 10) / 10) : "—";
const percentText = value => Number.isFinite(value) ? formatPct(value) : "—";

// A Book-shaped text run (Book, or English on QWERTY / simple steno): summary only, no review.
const isTextRunRow = row => row.source === "book" || (row.source === "english" && (row.history_kind === "qwerty" || !!row.english || row.recording_state === "summary_only"));

// A run stopped before its target (saved past the History cut-off) shows the part
// of the target it reached in red: 10:00 / 20:00, 50 / 100, or the chunk's name.
const STOPPED_TITLE = "Stopped early: the target was not reached";
export const isStoppedRow = row => !!row.tags?.includes("stopped");

// Each part is { text, short }: short is how many leading characters fell short.
export function historyModeInfo(row) {
    const mode = codeKey(row, "mode"), book = row.activity === "book", stopped = isStoppedRow(row);
    const part = (text, short = 0) => ({ text, short: stopped ? short : 0 });
    // Activity by its full name, then Learning (a flag: the run keeps its real Words/Time mode).
    const chunk = book && mode === "chunk" && row.chunk_code != null ? codeLabel(row, "chunk") : "";
    const parts = [part(historyActivityName(row)), part(row.learning_enabled ? "Learning" : ""), part(chunk, chunk.length), part(codeLabel(row, "mode"))];
    const target = row.target_words ?? row.english?.target_words;
    if (mode === "words" && Number.isFinite(target)) {
        const done = stopped && Number.isFinite(row.words_count) ? String(row.words_count) : "";
        parts.push(part(done ? `${done} / ${target}` : String(target), done.length));
    }
    const actual = Number.isFinite(row.elapsed_ms) ? formatClock(row.elapsed_ms) : "—";
    const limit = row.time_limit_ms, timed = mode === "time" && Number.isFinite(limit);
    const nameParts = parts.filter(item => item.text), detailParts = [part(timed ? `${actual} / ${formatClock(limit)}` : actual, timed ? actual.length : 0)];
    const title = timed ? "Active typing time / configured limit" : "Active typing time";
    return { name: nameParts.map(item => item.text).join(" · "), detail: detailParts[0].text, nameParts, detailParts, stopped,
        title: stopped ? `${title}
${STOPPED_TITLE}` : title };
}

/** Fill a cell with parts; the reached part of a stopped run's target is red. */
export function paintModeParts(cell, parts, separator = " · ") {
    cell.replaceChildren();
    parts.forEach((item, index) => {
        if (index) cell.append(separator);
        if (!item.short) { cell.append(item.text); return; }
        const short = document.createElement("span");
        short.className = "history-short"; short.textContent = item.text.slice(0, item.short); short.title = STOPPED_TITLE;
        const hidden = document.createElement("span"); hidden.className = "visually-hidden"; hidden.textContent = " (stopped early)";
        cell.append(short, hidden, item.text.slice(item.short));
    });
}

// Saved summary counters, shown on hover. Missing counters stay unavailable.
export function historyCountsTitle(row, kind) {
    const count = value => Number.isFinite(value) ? String(value) : "—";
    const qwerty = row.history_kind === "qwerty";
    if (kind === "speed") {
        const letters = `Characters: ${count(row.correct_chars)} correct · ${count(row.error_chars)} wrong · ${count(row.extra_chars)} extra · ${count(row.missed_chars)} missed`;
        if (qwerty) return letters;
        const minutes = row.elapsed_ms / 60000;
        const spm = Number.isFinite(row.stroke_count) && minutes > 0 ? ` (${Math.round(row.stroke_count / minutes * 10) / 10} per minute)` : "";
        return `Strokes: ${count(row.stroke_count)}${spm}\n${letters}`;
    }
    return `Errors: ${count(row.error_count)}${qwerty ? "" : ` · Undo: ${count(row.undo_count)}`} · Skipped: ${count(row.skip_count)}`;
}

function paintSortHeaders() {
    for (const [field, label] of columns) {
        const button = el("historyModal").querySelector(`[data-history-sort="${field}"]`);
        const selected = sorting.field === field;
        button.parentElement.setAttribute("aria-sort", selected ? (sorting.direction === "asc" ? "ascending" : "descending") : "none");
        const next = selected ? (sorting.direction === "asc" ? "desc" : "asc") : defaultDirection(field);
        button.setAttribute("aria-label", `Sort by ${label}, ${next === "asc" ? "ascending" : "descending"}`);
        button.title = button.getAttribute("aria-label");
        button.innerHTML = `<span>${label}</span><i data-lucide="${selected ? (sorting.direction === "asc" ? "arrow-up" : "arrow-down") : "arrow-up-down"}"></i>`;
    }
    renderIcons();
}

function paintRows(items) {
    const body = el("historyTableBody"), held = document.activeElement;
    const heldId = held && body.contains(held) ? held.closest("tr")?.dataset.sessionId : null;
    body.replaceChildren();
    for (const row of items) body.append(sessionRow(row));
    if (heldId) {
        // The same row again, and the same button in it.
        const row = [...body.rows].find(item => item.dataset.sessionId === heldId);
        const button = held.title && row && [...row.querySelectorAll("button")].find(item => item.title === held.title);
        (button || row)?.focus({ preventScroll: true });
    }
    renderIcons();
}

function sessionRow(row) {
        const tr = document.createElement("tr");
        tr.dataset.sessionId = row.id;
        tr.dataset.recordingState = row.recording_state;
        tr.tabIndex = -1;
        tr.classList.toggle("is-graph-selected", row.id === selectedSessionId);
        tr.classList.toggle("is-no-raw", row.raw_flag === "NRS");
        if (row.id === selectedSessionId) tr.setAttribute("aria-current", "true");
        const lesson = document.createElement("td");
        const name = document.createElement("span");
        name.className = "history-lesson-name";
        name.textContent = row.lessonTitle || "Practice";
        name.title = name.textContent;
        lesson.append(name);
        if (row.groupName && row.groupName !== row.lessonTitle) {
            const group = document.createElement("small");
            group.className = "history-secondary";
            group.textContent = row.groupName;
            group.title = row.groupName;
            lesson.append(group);
        }
        if (isTextRunRow(row)) {
            const reason = (row.book ?? row.english)?.finish_reason;
            if (reason) lesson.title = `${row.lessonTitle} · ${bookFinishLabel(reason)}`;
        }
        if (row.raw_flag === "NRS") {
            const tag = document.createElement("small");
            tag.className = "history-row-tag"; tag.textContent = "NRS"; tag.title = "No raw strokes: text only";
            lesson.append(tag);
        }
        tr.append(lesson);
        const unit = `Accuracy basis: ${row.accuracy_basis?.replaceAll("_", " ") || "unavailable"}`;
        for (const [value, title, dim] of [[numberText(row.wpm), historyCountsTitle(row, "speed"), row.raw_flag === "NRS"], [numberText(row.raw), historyCountsTitle(row, "speed")],
            [Number.isFinite(row.accuracy) ? formatAccuracy(row.accuracy, 1) : "—", `${historyCountsTitle(row, "errors")}\n${unit}`, row.raw_flag === "NRS"], [percentText(row.consistency), ""]]) {
            const cell = document.createElement("td"); cell.className = "history-number"; cell.textContent = value;
            cell.classList.toggle("is-text-only", !!dim);
            if (title) cell.title = title;
            tr.append(cell);
        }
        const info = historyModeInfo(row);
        const mode = document.createElement("td"); mode.className = "history-mode"; paintModeParts(mode, info.nameParts);
        if (info.stopped) mode.title = STOPPED_TITLE;
        const time = document.createElement("td"); time.className = "history-time"; paintModeParts(time, info.detailParts); time.title = info.title;
        tr.append(mode, time);
        const date = document.createElement("td");
        const timestamp = new Date(row.timestamp);
        const day = document.createElement("span");
        day.textContent = timestamp.toLocaleDateString();
        const clock = document.createElement("small");
        clock.className = "history-secondary";
        clock.textContent = timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        date.append(day, clock);
        tr.append(date);
        const actions = document.createElement("td");
        actions.className = "history-recording";
        // The icon and its hover title tell what was saved; the README explains the states.
        const actionButtons = document.createElement("div"); actionButtons.className = "history-actions";
        actions.append(actionButtons);
        if (row.recording_state === "summary_only") actionButtons.append(summaryOnlyMark());
        else actionButtons.append(iconButton(row.recording_state === "available" ? "chart-no-axes-combined" : "file-text",
            `Open result: summary saved, ${historyDetailLabel(row.recording_state)}`, () => review(row.id, row.history_kind)));
        if (row.recording_state === "available") {
            actionButtons.append(iconButton("eraser", "Delete details only", async () => {
                if (!window.confirm("Delete this session's graph, mistake details and replay? The summary will remain.")) return;
                await fetchJSON(`/api/practice/history/${encodeURIComponent(row.id)}/recording`, { method: "DELETE" });
                await refreshHistory();
            }));
        }
        actionButtons.append(iconButton("trash-2", "Delete session", async () => {
            if (!window.confirm(row.recording_state === "summary_only" ? `Delete this ${row.source === "english" ? "English" : "Book"} summary?` : "Delete this session and its recording?")) return;
            await fetchJSON(`/api/practice/history/${encodeURIComponent(row.id)}?kind=${row.history_kind}`, { method: "DELETE" });
            if (isTextRunRow(row)) {
                document.dispatchEvent(new CustomEvent("book-history-deleted", { detail: { id: row.id } }));
            }
            await refreshAll();
        }));
        tr.append(actions);
        return tr;
}

// For what changes the history itself, not just its view.
function refreshAll(options) {
    if (isHistoryOpen()) void activityPanel.load();
    return refreshHistory(SCOPE.filters, options);
}

// Overview, graph and table with nothing to show, and why.
function clearView(message) {
    shownQuery = null; neededScope = SCOPE.filters;
    trendRows = [];
    clearHistoryStats(el("historyModal"), message);
    el("historyTableBody").replaceChildren();
    el("historyStatus").textContent = message;
    el("historyTrendStatus").textContent = "";
    el("historyExportScope").textContent = "Export matching sessions";
    el("historyPrev").disabled = el("historyNext").disabled = true;
    paintTrend();
}

function showInvalidDates() {
    viewFailed = false;
    el("historyOverview").setAttribute("aria-busy", "false");
    el("historyStatus").textContent = INVALID_DATES;
    if (shownQuery === null) el("historyMetricsNote").textContent = INVALID_DATES;
}

function watchHistory() {
    clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
        watchHistory();
        const today = localDayKey();
        if (today !== shownDay) {
            shownDay = today;
            activityPanel.repaint();
            // Period's days move at midnight, so the filtered view follows the turn of the day.
            refreshAll({ background: true }).catch(report);
            return;
        }
        activityPanel.retry();
        if (viewFailed) refreshHistory(SCOPE.filters, { background: true }).catch(report);
    }, Math.min(WATCH_MS, Math.max(1, nextLocalMidnight() - Date.now() + 50)));
}

// background: History reloads by itself (a save, a new day, a retry). That never
// retires a result being opened or shown over it, and its failure is a status, not a toast.
async function refreshHistory(scope = SCOPE.filters, { background = false } = {}) {
    if (!isHistoryOpen()) return;
    // A superseded refresh still owes what it would have loaded.
    const level = neededScope = Math.max(neededScope, scope), overview = level >= SCOPE.filters;
    syncFilterControls();
    if (!el("historyTo").checkValidity()) { showInvalidDates(); return; }
    if (!background) cancelReview();
    const own = ++revision;
    let asked = null;
    viewFailed = false;
    try {
        if (!settingsLoaded) {
            await loadZone("app.history");
            if (own !== revision || !isHistoryOpen()) return;
            settingsLoaded = true;
            paintDrillVisibility();
        }
        const query = filters();
        asked = query.toString();
        const listQuery = new URLSearchParams(query);
        const locate = locateRequest;
        if (locate) listQuery.set("locate_id", locate);
        listQuery.set("sort", sorting.field);
        listQuery.set("direction", sorting.direction);
        let unsaved = false;
        if (!background) el("historyStatus").textContent = "Loading...";
        if (overview) {
            el("historyOverview").setAttribute("aria-busy", "true");
        }
        el("historyRetrySave").classList.add("hidden");
        try { await flushHistoryWrites(); } catch (err) {
            if (own !== revision) return;
            el("historyRetrySave").classList.remove("hidden");
            unsaved = true;
        }
        const [page, summary, trend] = await Promise.all([
            fetchJSON(`/api/practice/history?${listQuery}&limit=${PAGE_SIZE}&offset=${offset}`),
            overview ? fetchJSON(`/api/practice/history/summary?${query}`) : null,
            overview ? fetchJSON(`/api/practice/history/trend?${query}`) : null,
        ]);
        if (own !== revision || !isHistoryOpen()) return;
        if (summary?.catalog?.codes) {
            codeCatalog = {};
            for (const entry of summary.catalog.codes) (codeCatalog[entry.domain] ||= {})[entry.code] = entry.semantic_key;
        }
        if (overview) {
            masterRows = summary.masters || [];
            paintFilterOptions("historyMaster", "All materials", masterRows.map(row => ({ value: String(row.id),
                label: `${row.kind === "group" ? "Group · " : ""}${historyShortName(row.title)} · #${row.id} (${row.sessions})`,
                title: `${row.kind === "group" ? "Group · " : ""}${row.title} · #${row.id} (${row.sessions})` })));
            paintFilterOptions("historyAccuracyBasis", "All accuracy bases", (summary.accuracy_bases || []).map(value => ({ value, label: value.replaceAll("_"," ") })));
            if (paintCohorts(summary.cohorts || [])) { offset = 0; return refreshHistory(level, { background }); }
        }
        syncFilterControls();
        if (Number.isInteger(page.offset)) offset = page.offset;
        if (offset >= page.total && offset > 0) { offset = Math.max(0, Math.floor((page.total - 1) / PAGE_SIZE) * PAGE_SIZE); return refreshHistory(level, { background }); }
        if (locate) {
            locateRequest = null;
            selectedSessionId = page.located_id === locate || page.items.some(row => row.id === locate) ? locate : null;
            if (!selectedSessionId) showToast("This session no longer matches the selected history.", "info");
        }
        paintRows(page.items);
        paintSortHeaders();
        const pageStatus = page.total ? `${offset + 1}-${Math.min(offset + PAGE_SIZE, page.total)} of ${page.total} sessions` : "No sessions match these filters.";
        el("historyStatus").textContent = unsaved ? `${pageStatus} A recent summary is not saved.` : pageStatus;
        el("historyPrev").disabled = offset === 0;
        el("historyNext").disabled = offset + PAGE_SIZE >= page.total;
        if (overview) {
            paintHistoryStats(el("historyModal"), summary);
            shownQuery = asked;
            trendRows = trend.items;
            el("historyExportScope").textContent = `Export all ${summary.total_sessions} matching sessions`;
            el("historyTrendStatus").textContent = trend.items.length ?
                (summary.total_sessions > trend.items.length ? `Latest ${trend.items.length} sessions of ${summary.total_sessions}` : `${trend.items.length} sessions`) : "No sessions in this view.";
        }
        // A located session is highlighted on the graphs too.
        if (overview || locate) paintTrend();
        neededScope = SCOPE.table;
        if (locate && selectedSessionId) {
            const row = [...el("historyTableBody").rows].find(item => item.dataset.sessionId === selectedSessionId);
            row?.focus({ preventScroll: true }); row?.scrollIntoView({ block: "nearest" });
        }
    } catch (error) {
        if (own === revision && isHistoryOpen()) {
            viewFailed = true;
            const kept = shownQuery !== null && shownQuery === asked;
            const message = `History could not be ${kept ? "updated" : "loaded"}. Retrying every minute.`;
            if (kept) el("historyStatus").textContent = message;
            else clearView(message);
            if (background) console.warn("[History] Reload failed:", error);
            else report(error);
        }
    } finally {
        if (own === revision) el("historyOverview").setAttribute("aria-busy", "false");
    }
}

function paintFilterOptions(id, all, options) {
    const select = el(id), previous = select.value, label = select.selectedOptions[0]?.textContent || "Selected material";
    const title = select.selectedOptions[0]?.title || label;
    select.replaceChildren();
    for (const row of [{ value: "", label: all }, ...options]) {
        const option = document.createElement("option"); option.value = row.value; option.textContent = row.label;
        option.title = row.title || row.label; select.append(option);
    }
    if (previous && !options.some(row => row.value === previous)) {
        const option = document.createElement("option"); option.value = previous; option.textContent = label; option.title = title; select.append(option);
    }
    select.value = previous; showFullName(id);
}

// Monkeytype's four chart toggles, under the graph: [family, label, icon, tip].
const TREND_CONTROLS = [
    ["speed", "Speed", "gauge", "Session WPM and best WPM so far"],
    ["accuracy", "Accuracy", "target", "Session accuracy, on the reversed left axis"],
    ["avg10", "Avg of 10", "chart-line", "Mean of the last 10 shown sessions"],
    ["avg100", "Avg of 100", "chart-line", "Mean of the last 100 shown sessions"],
];

function paintTrend() {
    const canvas = el("historyTrend"), chart = renderHistoryTrend(canvas, trendRows, id => {
        locateRequest = id; refreshHistory(SCOPE.table).catch(report);
    }, { selectedId: selectedSessionId, describe: trendDescription });
    const controls = el("historyTrendControls"), families = historyFamilyChoices(canvas);
    const heldFamily = controls.contains(document.activeElement) ? document.activeElement.dataset.historyFamily : null;
    controls.replaceChildren(...TREND_CONTROLS.map(([key, label, icon, tip]) => {
        const button = document.createElement("button"); button.type = "button"; button.className = "practice-bar-btn history-trend-toggle";
        button.dataset.historyFamily = key; button.title = tip; button.disabled = !chart;
        button.innerHTML = `<i data-lucide="${icon}"></i><span>${label}</span>`;
        button.setAttribute("aria-pressed", String(!!families[key]));
        button.addEventListener("click", () => {
            const shown = button.getAttribute("aria-pressed") !== "true";
            setHistoryFamily(canvas, key, shown); button.setAttribute("aria-pressed", String(shown));
        });
        return button;
    }));
    if (heldFamily) controls.querySelector(`[data-history-family="${heldFamily}"]`)?.focus({ preventScroll: true });
    renderIcons();
}

function trendDescription(row) {
    const info = historyModeInfo({ ...row, elapsed_ms: row.active_duration_ms, time_limit_ms: row.configured_duration_ms });
    return [info.name, info.detail, info.stopped ? "stopped early" : ""].filter(Boolean).join(" · ");
}

async function exportHistory(format) {
    if (!el("historyTo").checkValidity()) { el("historyTo").reportValidity(); return; }
    // Rows carry only IDs; the names of books, lessons and chapters are a table at the end, on request.
    const names = el("historyExportNames").checked;
    const selected = filters(), buttons = [...el("historyModal").querySelectorAll("[data-history-export]")];
    buttons.forEach(button => { button.disabled = true; });
    const controller = new AbortController(); exportController = controller;
    try {
        const native = window.pywebview?.api;
        if (native?.export_history) {
            selected.delete("kind");
            const result = await native.export_history(format, historyKind, Object.fromEntries(selected), names);
            if (result?.saved) showToast(`Saved ${result.filename}`, "success");
            return;
        }
        selected.set("format", format);
        if (names) selected.set("names", "true");
        const blob = await fetchBlob(`/api/practice/history/export?${selected}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(blob), link = document.createElement("a");
        link.href = url; link.download = `falcotype-history-${historyKind}-${localDayKey()}.${format}`;
        document.body.append(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { if (!controller.signal.aborted) report(error); }
    finally { if (exportController === controller) exportController = null; buttons.forEach(button => { button.disabled = false; }); }
}

// With Drill hidden (History settings), its Activity choices are off too.
function paintDrillVisibility() {
    shownDrill = getZone("app.history").show_drill !== false;
    const select = el("historyActivity");
    for (const option of select.options) option.disabled = !shownDrill && option.value.startsWith("drill");
    if (!shownDrill && select.value.startsWith("drill")) select.value = "";
}

// Each history has its own filters; nothing carries across the switch.
function paintHistoryKind() {
    const qwerty = historyKind === "qwerty";
    for (const button of el("historyModal").querySelectorAll("[data-history-kind]")) {
        const selected = button.dataset.historyKind === historyKind;
        button.classList.toggle("is-on", selected); button.setAttribute("aria-pressed", String(selected));
    }
    // QWERTY holds Book and English text runs: Activity picks between them; no Learning or Drill there.
    for (const id of ["historyTheory", "historyRawFlag"]) el(id).closest("label").hidden = qwerty;
    for (const option of el("historyActivity").options) option.hidden = qwerty && !["", "english", "book"].includes(option.value);
}

function resetFilters() {
    for (const id of FILTER_IDS) el(id).value = "";
}

function switchKind(kind) {
    historyKind = kind;
    resetFilters();
    // The choices are the other history's too.
    paintFilterOptions("historyMaster", "All materials", []);
    paintFilterOptions("historyAccuracyBasis", "All accuracy bases", []);
    masterRows = []; latestCohort = ""; offset = 0;
    el("historyCohort").value = "all";
    paintCohorts([]);
}

// Opening and switching both start with nothing on screen.
function showHistory() {
    paintHistoryKind();
    clearView("Loading...");
    activityPanel.show(historyKind);
}

function setHistoryKind(kind) {
    switchKind(kind);
    showHistory();
    changeFilter("historyKind");
}


export function mountHistoryUI() {
    if (el("historyModal")) return;
    const overlay = document.createElement("div");
    overlay.id = "historyModal";
    overlay.className = "history-browser hidden";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Practice history");
    overlay.innerHTML = `
        <div class="history-scroll"><div class="history-content">
          <header class="history-browser-head"><h2>History</h2>
            <div class="history-kind-switch" role="group" aria-label="Which history"><button type="button" class="practice-bar-btn" data-history-kind="steno">Steno</button><button type="button" class="practice-bar-btn" data-history-kind="qwerty">QWERTY</button></div>
            <button type="button" id="historySettingsBtn" class="practice-bar-btn history-settings-btn" aria-haspopup="dialog" aria-expanded="false" aria-controls="historySettingsMenu" title="History settings: save rules and Drill"><i data-lucide="settings-2"></i><span>Settings</span></button></header>
          <section class="history-filter-panel" aria-label="History filters">
          <div class="history-filter-row">
            <label>Activity <select id="historyActivity"><option value="">All</option><option value="drill">Drill</option><option value="drill:learning">Drill · Learning</option><option value="english">English</option><option value="english:learning">English · Learning</option><option value="book">Book</option></select></label>
            <label class="history-filter-search">Search <input id="historyLesson" type="search" placeholder="Lesson or book title" autocomplete="off"></label>
            <label>Raw strokes <select id="historyRawFlag"><option value="">All</option><option value="raw">Raw only</option><option value="nrs">NRS only</option></select></label>
            <label>Period <select id="historyPeriod"><option value="">All time</option><option value="1">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="custom">Custom</option></select></label>
            <button id="historyMoreBtn" class="practice-bar-btn" type="button" aria-expanded="false" aria-controls="historyMoreFilters">More filters</button>
            <button id="historyResetFilters" class="practice-bar-btn" type="button" title="Reset all filters">Reset</button>
          </div>
          <button id="historyCloseBtn" class="practice-bar-btn history-close-btn" type="button" aria-label="Close history" title="Close history"><i data-lucide="x"></i></button>
          <div id="historyMoreFilters" class="history-more-filters" hidden>
            <div class="history-section-head"><h3>More filters</h3><button id="historyMoreClose" class="practice-bar-btn" type="button">Done</button></div>
            <div class="history-filters">
            <label>Material <select id="historyMaster"><option value="">All materials</option></select></label>
            <label>Accuracy basis <select id="historyAccuracyBasis"><option value="">All accuracy bases</option></select></label>
            <label>Mode <select id="historyMode"><option value="">All</option><option value="words">Words</option><option value="time">Time</option><option value="unlimited">Unlimited</option><option value="chunk">Chunk</option></select></label>
            <label>Theory <input id="historyTheory" type="search"></label>
            <label class="history-cohort">Setup <select id="historyCohort"><option value="all">All selected sessions</option><option value="">Latest setup</option></select></label>
            <div id="historyCustomDates" class="history-custom-dates" hidden><label>From <input id="historyFrom" type="date"></label><label>To <input id="historyTo" type="date"></label></div>
            </div>
          </div>
          </section>
          <section class="history-overview" id="historyOverview" aria-labelledby="historyOverviewTitle">
            <div class="history-section-head"><h3 id="historyOverviewTitle">Overview</h3></div>
            ${historyOverviewHTML()}
            <p id="historyMetricsNote" class="history-metrics-note"></p>
          </section>
          ${historyActivityHTML()}
          <section class="history-sessions" aria-label="Saved session history">
          <div class="history-trend-head"><h3>Sessions over time</h3></div>
          <div class="history-trend-wrap"><canvas id="historyTrend" tabindex="0" role="img" aria-label="Session history: WPM and accuracy of every shown session. Arrow keys inspect, Home and End select endpoints, Enter locates the session in the table."></canvas></div>
          <div class="history-trend-controls">
            <p id="historyTrendStatus" class="result-recording-status"></p>
            <div id="historyTrendControls" class="history-trend-toggles" role="group" aria-label="History graph lines"></div>
          </div>
            <div class="history-section-head history-export-head"><h3>Sessions</h3><div><small id="historyExportScope">Export matching sessions</small><label class="history-export-names" title="Add the book, lesson and chapter titles as a table at the end of the file"><input id="historyExportNames" type="checkbox"> Material names</label><button type="button" class="practice-bar-btn" data-history-export="json">JSON</button><button type="button" class="practice-bar-btn" data-history-export="csv">CSV</button></div></div>
            <div class="history-table-wrap"><table class="history-table"><thead><tr>${columns.map(([field, label]) =>
            `<th scope="col"${["wpm", "raw", "accuracy", "consistency"].includes(field) ? ' class="history-number"' : ""}><button type="button" class="history-sort" data-history-sort="${field}">${label}</button></th>`).join("")}<th scope="col">Recording</th></tr></thead><tbody id="historyTableBody"></tbody></table></div>
            <footer class="history-pagination"><span id="historyStatus" role="status"></span><button id="historyRetrySave" class="practice-bar-btn hidden">Retry unsaved summaries</button><button id="historyRefresh" class="practice-bar-btn" title="Refresh" aria-label="Refresh"><i data-lucide="refresh-cw"></i></button><button id="historyPrev" class="practice-bar-btn" title="Previous page" aria-label="Previous page"><i data-lucide="chevron-left"></i></button><button id="historyNext" class="practice-bar-btn" title="Next page" aria-label="Next page"><i data-lucide="chevron-right"></i></button></footer>
          </section>
        </div></div>`;
    document.body.append(overlay);
    activityPanel = createActivityPanel(overlay);
    // A run can end behind History.
    document.addEventListener("history-saved", () => {
        if (!isHistoryOpen()) return;
        clearTimeout(savedTimer);
        savedTimer = setTimeout(() => refreshAll({ background: true }).catch(report), SAVED_DELAY_MS);
    });
    document.addEventListener("lr-theme-change", () => { if (isHistoryOpen()) { paintTrend(); activityPanel.repaint(); } });
    for (const button of overlay.querySelectorAll("[data-history-export]")) button.addEventListener("click", () => exportHistory(button.dataset.historyExport));
    el("historyMoreBtn").addEventListener("click", () => setMoreFilters(el("historyMoreFilters").hidden));
    el("historyMoreClose").addEventListener("click", () => setMoreFilters(false, true));
    overlay.addEventListener("click", event => {
        if (!event.target.closest(".history-filter-panel")) setMoreFilters(false);
    });
    el("historyResetFilters").addEventListener("click", () => { resetFilters(); changeFilter("historyResetFilters"); });
    for (const button of overlay.querySelectorAll("[data-history-kind]")) button.addEventListener("click", () => {
        if (button.dataset.historyKind !== historyKind) setHistoryKind(button.dataset.historyKind);
    });
    el("historyCloseBtn").addEventListener("click", closeHistoryUI);
    el("historyPrev").addEventListener("click", () => { offset = Math.max(0, offset - PAGE_SIZE); refreshHistory(SCOPE.table).catch(report); });
    el("historyNext").addEventListener("click", () => { offset += PAGE_SIZE; refreshHistory(SCOPE.table).catch(report); });
    for (const id of [...FILTER_IDS, "historyCohort"]) {
        el(id).addEventListener("change", () => {
            changeFilter(id);
            if (id === "historyPeriod" && el(id).value === "custom") {
                setMoreFilters(true); el("historyFrom").focus();
            }
        });
    }
    for (const id of ["historyLesson", "historyTheory"]) el(id).addEventListener("input", () => changeFilter(id, true));
    for (const [field] of columns) el("historyModal").querySelector(`[data-history-sort="${field}"]`).addEventListener("click", () => {
        sorting = { field, direction: sorting.field === field ? (sorting.direction === "asc" ? "desc" : "asc") : defaultDirection(field) };
        offset = 0;
        paintSortHeaders();
        refreshHistory(SCOPE.table).catch(report);
    });
    for (const id of ["historyRefresh", "historyRetrySave"]) el(id).addEventListener("click", () => refreshAll().catch(report));
    el("historySettingsBtn").addEventListener("click", () => toggleHistorySettings(el("historySettingsBtn")).catch(report));
    // Settings saved from the panel: hiding or showing Drill changes every view here.
    document.addEventListener("settings-change", event => {
        if (event.detail?.zone !== "app.history" || !isHistoryOpen()) return;
        if ((getZone("app.history").show_drill !== false) === shownDrill) return;
        paintDrillVisibility(); offset = 0;
        refreshHistory().catch(report);
    });
    document.addEventListener("history-recordings-cleared", () => { if (isHistoryOpen()) refreshHistory(SCOPE.table).catch(report); });
    document.addEventListener("keydown", event => {
        if (event.key !== "Escape" || event.defaultPrevented || !isHistoryOpen()) return;
        if (hasBlockingOverlay({ exclude: el("historyModal"), includeMenus: true, includeStageViews: false })) return;
        event.preventDefault();
        if (!el("historyMoreFilters").hidden) { setMoreFilters(false, true); return; }
        closeHistoryUI();
    });
    document.addEventListener("book-history-request", event => {
        const kind = event.detail?.kind === "qwerty" ? "qwerty" : "steno";
        if (kind !== historyKind) switchKind(kind);
        requestedKind = kind;
        if (kind === "steno") el("historyActivity").value = event.detail?.source === "english" ? "english" : "book";
        el("historyMaster").value = ""; el("historyCohort").value = "all"; offset = 0;
        openHistoryUI().catch(report);
    });
    paintSortHeaders();
}

export async function openHistoryUI() {
    mountHistoryUI();
    document.dispatchEvent(new CustomEvent("book-result-covered"));
    setHistoryOpen(true);
    el("historyModal").classList.remove("hidden");
    ++revision;
    // History always opens on Steno; the QWERTY choice is not saved.
    // Only a Book QWERTY result's own History button opens QWERTY.
    const kind = requestedKind || "steno";
    requestedKind = null;
    if (kind !== historyKind) switchKind(kind);
    showHistory();
    settingsLoaded = viewFailed = false;
    shownDay = localDayKey();
    watchHistory();
    await refreshHistory();
}

export function closeHistoryUI() {
    cancelReview(); exportController?.abort(); exportController = null;
    ++revision;
    locateRequest = null; selectedSessionId = null; trendRows = [];
    for (const timer of [filterTimer, savedTimer, watchTimer]) clearTimeout(timer);
    if (el("historyMoreFilters")) setMoreFilters(false);
    closeHistorySettings();
    el("historyModal")?.classList.add("hidden");
    destroyPracticeChart(el("historyTrend"));
    activityPanel?.close();
    setHistoryOpen(false);
}

if (typeof window !== "undefined") Object.assign(window, { openHistoryUI, closeHistoryUI, isHistoryOpen });
