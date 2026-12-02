// History's Activity section: calendar, Today, all-time and the daily chart.
// It counts every session of the shown history, so it loads apart from the
// filters and the table: neither a bad filter nor their failed request holds it.
// History says when to load (history.js).
import { fetchJSON } from "../core/api.js";
import { formatDuration, flushHistoryWrites } from "../practice/practice-result.js";
import { renderDailyActivity, destroyPracticeChart } from "../practice/practice-charts.js";
import { localDayKey, activityFromRuns, activityYears } from "../practice/practice-time.js";
import { historyTypingTime } from "./history-stats.js";
import { renderActivityCalendar } from "./history-activity.js";

const RANGES = [7, 30, 90], DEFAULT_RANGE = 30;
const KIND_NAMES = { steno: "Steno", qwerty: "QWERTY" };

export function historyActivityHTML() {
    const ranges = RANGES.map(days => `<option value="${days}"${days === DEFAULT_RANGE ? " selected" : ""}>Last ${days} days</option>`).join("");
    return `<section class="history-activity" aria-label="Practice activity">
            <div class="history-section-head"><h3>Activity <small id="historyActivityScope"></small></h3><label class="history-activity-pick">Year <select id="historyActivityYear" aria-label="Activity year"></select></label></div>
            <div class="history-activity-summary"><span id="historyActivityTitle">Activity</span><span>Today <strong id="historyTime">—</strong></span><span>All-time typing <strong id="historyAllTime">—</strong></span></div>
            <div class="history-activity-body"><div id="historyActivityCalendar"></div></div>
            <div class="history-activity-foot"><span class="history-activity-legend" aria-label="Practice minutes: zero, under 15, 15 to 30, 30 to 60, 60 or more">Less<i></i><i class="is-1"></i><i class="is-2"></i><i class="is-3"></i><i class="is-4"></i>More</span></div>
            <div class="history-daily-head"><span>Daily activity</span><span id="historyActivityStatus" class="history-activity-status" role="status"></span><label class="history-activity-pick">Range <select id="historyDailyRange" aria-label="Daily activity range">${ranges}<option value="year">Year</option></select></label></div>
            <div class="history-daily-wrap"><canvas id="historyDailyChart" role="img"></canvas></div>
          </section>`;
}

export function createActivityPanel(root) {
    const find = id => root.querySelector(`#${id}`);
    const yearSelect = find("historyActivityYear"), rangeSelect = find("historyDailyRange");
    const canvas = find("historyDailyChart"), status = find("historyActivityStatus");
    // runs: as loaded, so a new day regroups them without waiting for the server.
    // pickedYear: null follows the current year.
    let kind = null, runs = null, activity = null, pickedYear = null, failed = false;
    let request = 0;

    function paintChart() {
        if (!activity) return;
        const days = Number(rangeSelect.value) || 0, year = Number(yearSelect.value);
        canvas.setAttribute("aria-label", `Typing time per day, ${days ? `last ${days} days` : year}. The calendar above provides keyboard-accessible daily values.`);
        renderDailyActivity(canvas, activity, { days, year });
    }

    function paint() {
        if (!runs) return;
        activity = activityFromRuns(runs);
        const years = activityYears(activity.days, activity.today);
        const year = years.includes(pickedYear) ? pickedYear : years[0];
        yearSelect.replaceChildren(...years.map(value => new Option(String(value), String(value))));
        yearSelect.value = String(year);
        rangeSelect.querySelector('[value="year"]').textContent = `Year ${year}`;
        const count = renderActivityCalendar(find("historyActivityCalendar"), activity, year);
        find("historyActivityTitle").textContent = `${count.toLocaleString()} ${count === 1 ? "session" : "sessions"} in ${year}`;
        find("historyTime").textContent = formatDuration(activity.today_time_ms);
        find("historyAllTime").textContent = historyTypingTime(activity.total_time_ms);
        paintChart();
    }

    function clear() {
        runs = activity = pickedYear = null; failed = false;
        yearSelect.replaceChildren();
        find("historyActivityCalendar").replaceChildren();
        find("historyActivityTitle").textContent = "Activity";
        find("historyTime").textContent = find("historyAllTime").textContent = "—";
        status.textContent = "";
        destroyPracticeChart(canvas);
    }

    async function load() {
        if (!kind) return;
        const own = ++request;
        if (!runs) status.textContent = "Loading...";
        // An unsaved summary is the table's to report; what is saved still shows.
        try { await flushHistoryWrites(); } catch { /* Retry unsaved summaries, under the table */ }
        if (own !== request) return;
        try {
            const reply = await fetchJSON(`/api/practice/history/activity?kind=${kind}`);
            if (own !== request) return;
            runs = reply.runs;
            paint();
            failed = false;
            status.textContent = "";
        } catch (error) {
            if (own !== request) return;
            console.warn("[History] Activity load failed:", error);
            failed = true;
            status.textContent = `Activity could not be ${runs ? "updated" : "loaded"}. Retrying every minute.`;
        }
    }

    function retry() {
        if (failed) void load();
    }

    // Opening and switching both start clean: one history's numbers never stand under the other's name.
    function show(nextKind) {
        kind = nextKind;
        clear();
        find("historyActivityScope").textContent = `All ${KIND_NAMES[kind]} sessions · filters don't apply`;
        void load();
    }

    function close() {
        kind = null; ++request;
        clear();
    }

    yearSelect.addEventListener("change", () => {
        const year = Number(yearSelect.value);
        pickedYear = year === Number(localDayKey().slice(0, 4)) ? null : year;
        paint();
    });
    rangeSelect.addEventListener("change", paintChart);
    return { show, load, retry, close, repaint: paint };
}
