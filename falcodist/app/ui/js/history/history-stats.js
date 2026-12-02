// Overview values always belong to the selected History filters. Activity's
// Today/all-time totals have their own explicitly global section.
// After the three totals, each measurement row reads from recent to all-time:
// Last 10 average, Last 100 average, overall average, best.
export const HISTORY_METRICS = [
    ["historyTotal", "Saved sessions", "total_sessions", "count"],
    ["historyTotalTime", "Typing time", "total_time_ms", "time"],
    ["historyWords", "Estimated words typed", "estimated_words", "count"],
    ["historyLast10", "Average WPM · last 10", "last10_wpm", "number"],
    ["historyLast100", "Average WPM · last 100", "last100_wpm", "number"],
    ["historyAverage", "Average WPM · all sessions", "avg_wpm", "number"],
    ["historyBest", "Highest WPM", "best_wpm", "number"],
    ["historyLast10Raw", "Average Raw WPM · last 10", "last10_raw", "number"],
    ["historyLast100Raw", "Average Raw WPM · last 100", "last100_raw", "number"],
    ["historyAverageRaw", "Average Raw WPM · all sessions", "avg_raw", "number"],
    ["historyBestRaw", "Highest Raw WPM", "best_raw", "number"],
    ["historyLast10Acc", "Average accuracy · last 10", "last10_accuracy", "percent"],
    ["historyLast100Acc", "Average accuracy · last 100", "last100_accuracy", "percent"],
    ["historyAccuracy", "Average accuracy · all sessions", "avg_accuracy", "percent"],
    ["historyPerfectAccuracy", "Runs at 100% accuracy", "perfect_accuracy", "percent"],
    ["historyLast10Consistency", "Average consistency · last 10", "last10_consistency", "percent"],
    ["historyLast100Consistency", "Average consistency · last 100", "last100_consistency", "percent"],
    ["historyAverageConsistency", "Average consistency · all sessions", "avg_consistency", "percent"],
    ["historyBestConsistency", "Highest consistency", "best_consistency", "percent"],
];
// One row per measurement: [name, summary key, why a session can lack it].
export const HISTORY_METRIC_ROWS = [
    ["WPM", "wpm", "Not measured"],
    ["Raw WPM", "raw", "Needs raw strokes"],
    ["Accuracy", "accuracy", "Not measured"],
    ["Consistency", "consistency", "Needs raw strokes"],
];
const COLUMNS = 4;
const WINDOWS = [10, 100];
// The speed line waits for this many sessions: through fewer it swings too far to mean anything.
export const SPEED_CHANGE_MIN_SESSIONS = 10;
// A slope over a few minutes of typing swings wildly (−865 WPM per hour); wait for real hours.
export const SPEED_CHANGE_MIN_TYPING_MS = 2 * 3600000;
const valid = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const EMPTY = "—";

export function historyTypingTime(ms) {
    const seconds = Math.round(Math.max(0, Number(ms) || 0) / 1000);
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(value => String(value).padStart(2, "0")).join(":");
}

export function historyMetricText(summary, key, kind) {
    const value = summary[key];
    if (kind === "time") return historyTypingTime(value);
    if (kind === "count") return valid(value) ? Math.round(value).toLocaleString() : "0";
    if (!summary.total_sessions || !valid(value)) return EMPTY;
    const text = value.toLocaleString(undefined, { minimumFractionDigits: kind === "number" ? 1 : 0, maximumFractionDigits: 1 });
    return kind === "percent" ? `${text}%` : text;
}

// The Overview: three totals, then the measurement table. IDs are the ones paintHistoryStats fills.
export function historyOverviewHTML() {
    const words = ' title="Five correct text characters equal one estimated word, partial words included."';
    const totals = HISTORY_METRICS.slice(0, 3).map(([id, label, key, kind]) =>
        `<div class="history-stat"><small>${label}</small><strong id="${id}"${key === "estimated_words" ? words : ""}>${kind === "time" ? "00:00:00" : "0"}</strong></div>`).join("");
    const caption = key => {
        if (key === "perfect_accuracy") return "<small>of runs at 100%</small>";
        const size = /^last(\d+)_/.exec(key)?.[1];
        return size ? `<small data-history-delta="${size}"></small>` : "";
    };
    const rows = HISTORY_METRIC_ROWS.map(([name, measure], row) => `<tr data-history-measure="${measure}"><th scope="row">${name}<small data-history-coverage></small></th>${
        HISTORY_METRICS.slice(3 + row * COLUMNS, 3 + (row + 1) * COLUMNS).map(([id, label, key]) =>
            `<td title="${label}"><strong id="${id}">${EMPTY}</strong>${caption(key)}</td>`).join("")}</tr>`).join("");
    return `<div class="history-totals">${totals}</div>
        <table id="historyMetricTable" class="history-metric-table"><thead><tr><th scope="col"><span class="visually-hidden">Measurement</span></th>
            ${WINDOWS.map(size => `<th scope="col" id="historyLast${size}Head">Last ${size} avg</th>`).join("")}
            <th scope="col" title="Average of every selected session">Overall avg</th><th scope="col" title="Best of every selected session">Best</th></tr></thead><tbody>${rows}</tbody></table>
        <p id="historySpeedChange" class="history-speed-change" hidden
            title="A straight line through each session's WPM against your total typing time; breaks between sessions do not count. Book, Practice, Learning and no-raw-stroke runs each keep their own speed level and share this one slope."></p>`;
}

export function paintHistoryStats(root, summary) {
    for (const [id, , key, kind] of HISTORY_METRICS) {
        const node = root.querySelector(`#${id}`), text = historyMetricText(summary, key, kind);
        node.textContent = text;
        node.classList?.toggle("is-empty", text === EMPTY);
    }
    const total = summary.total_sessions || 0;
    // With no session the table would be rows of dashes: the note says why instead.
    const table = root.querySelector("#historyMetricTable");
    if (table) table.hidden = !total;
    // A window larger than the selection holds all of it, and its header says so.
    const reach = size => summary[`last${size}_sessions`] ?? Math.min(size, total);
    for (const size of WINDOWS) {
        const head = root.querySelector(`#historyLast${size}Head`);
        if (!head) continue;
        head.textContent = `Last ${total && total < size ? total : size} avg`;
        head.title = `Average of the ${reach(size) || size} most recent sessions; a session without that measurement is skipped`;
    }
    for (const [, measure, needs] of HISTORY_METRIC_ROWS) {
        const row = root.querySelector(`[data-history-measure="${measure}"]`);
        if (!row) continue;
        const count = summary[`${measure}_sessions`] || 0, average = summary[`avg_${measure}`];
        row.classList.toggle("is-unmeasured", !!total && !count);
        // A row says how many sessions its numbers come from when that is not all of them.
        row.querySelector("[data-history-coverage]").textContent = !total || count >= total ? "" : count ? `${count} of ${total} sessions` : needs;
        // Each window against the next wider one: Last 10 against Last 100 (rising or
        // falling now), Last 100 against the overall average. No arrow until the wider
        // window holds more measured sessions than the narrower one.
        WINDOWS.forEach((size, index) => {
            const delta = row.querySelector(`[data-history-delta="${size}"]`);
            if (!delta) return;
            const wider = WINDOWS[index + 1];
            const recent = summary[`last${size}_${measure}_sessions`] || 0, latest = summary[`last${size}_${measure}`];
            const baseCount = wider ? summary[`last${wider}_${measure}_sessions`] || 0 : count;
            const base = wider ? summary[`last${wider}_${measure}`] : average;
            const change = baseCount > recent && valid(base) && valid(latest) ? Math.round((latest - base) * 10) / 10 : 0;
            delta.textContent = change ? `${change > 0 ? "▲" : "▼"} ${Math.abs(change).toLocaleString()}${measure === "wpm" || measure === "raw" ? "" : " pts"}`
                : count && !recent ? `none in the last ${reach(size)}` : "";
            delta.className = change > 0 ? "is-up" : change < 0 ? "is-down" : "";
            delta.title = change ? `Last ${size} compared with ${wider ? `the last ${reach(wider)}` : "the overall average"}` : "";
        });
    }
    for (const [id, , key] of HISTORY_METRICS) {
        const size = /^last(\d+)_/.exec(key)?.[1];
        if (size) root.querySelector(`#${id}`).title = `${summary[`${key}_sessions`] || 0} measured values among the most recent ${reach(size)} selected sessions`;
    }
    paintSpeedChange(root.querySelector("#historySpeedChange"), summary.speed_change, total);
    const note = root.querySelector("#historyMetricsNote");
    note.textContent = !total ? "No saved sessions match these filters."
        : summary.mixed_accuracy_bases ? "Accuracy mixes different attempt units (words and strokes); pick one accuracy basis to compare them directly." : "";
    root.querySelector("#historyPerfectAccuracy").title = summary.accuracy_sessions
        ? `${summary.perfect_accuracy_sessions || 0} of ${summary.accuracy_sessions} sessions with a measured accuracy` : "";
}

// Nothing loaded: dashes, never another view's numbers or a 0 that reads as none saved.
export function clearHistoryStats(root, message) {
    paintHistoryStats(root, { total_sessions: 0 });
    for (const [id] of HISTORY_METRICS) {
        const node = root.querySelector(`#${id}`);
        node.textContent = EMPTY;
        node.classList?.add("is-empty");
    }
    // The table stays, as dashes: hiding it would make the page jump on every load.
    const table = root.querySelector("#historyMetricTable");
    if (table) table.hidden = false;
    root.querySelector("#historyMetricsNote").textContent = message;
}

const typingSpan = ms => {
    const minutes = Math.round((Number(ms) || 0) / 60000);
    return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} m` : `${minutes} m`;
};

// Speed change per typing hour, one line under the table, for every selected session.
export function historySpeedChangeText(change) {
    const sessions = change?.sessions || 0, slope = change?.slope_wpm_per_hour;
    if (sessions < SPEED_CHANGE_MIN_SESSIONS || !Number.isFinite(slope))
        return { value: `needs ${SPEED_CHANGE_MIN_SESSIONS} sessions with a measured speed (${sessions} so far)`, tone: "" };
    if ((Number(change.typing_ms) || 0) < SPEED_CHANGE_MIN_TYPING_MS)
        return { value: `needs ${typingSpan(SPEED_CHANGE_MIN_TYPING_MS)} of typing (${typingSpan(change.typing_ms)} so far)`, tone: "" };
    const rounded = Math.round(slope * 100) / 100;
    return { value: `${rounded > 0 ? "▲ +" : rounded < 0 ? "▼ −" : "± "}${Math.abs(rounded).toFixed(2)} WPM per typing hour`,
        tone: rounded > 0 ? "is-up" : rounded < 0 ? "is-down" : "", detail: `${sessions.toLocaleString()} sessions over ${typingSpan(change.typing_ms)}` };
}

function paintSpeedChange(node, change, total) {
    if (!node) return;
    node.hidden = !total;
    const { value, tone, detail } = historySpeedChangeText(change), doc = node.ownerDocument;
    const part = (tag, text, className = "") => { const item = doc.createElement(tag); item.textContent = text; item.className = className; return item; };
    node.replaceChildren(part("span", "Speed change", "history-speed-change-label"), part(tone ? "strong" : "span", value, tone),
        ...(detail ? [part("span", detail, "history-speed-change-detail")] : []));
}
