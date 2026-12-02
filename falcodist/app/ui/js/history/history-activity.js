import { activityDays } from "../practice/practice-time.js";
import { formatDuration } from "../practice/practice-result.js";

export function renderActivityCalendar(host, activity, year = Number(activity.today.slice(0, 4))) {
    host.replaceChildren();
    const days = activityDays(activity.days, activity.today, year);
    const first = days.findIndex(row => !row.outsideYear);
    const last = days.findLastIndex(row => !row.outsideYear);
    const selected = days.findIndex(row => row.date === activity.today && !row.outsideYear);
    const weekdays = document.createElement("div");
    weekdays.className = "history-activity-days";
    weekdays.setAttribute("aria-hidden", "true");
    for (const [label, row] of [["Mon", 2], ["Wed", 4], ["Fri", 6]]) {
        const node = document.createElement("span");
        node.textContent = label;
        node.style.gridRow = String(row);
        weekdays.append(node);
    }
    const months = document.createElement("div");
    months.className = "history-activity-months";
    months.setAttribute("aria-hidden", "true");
    const grid = document.createElement("div");
    grid.className = "history-activity-cells";
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", `Daily practice time in ${year}, local dates`);
    days.forEach((row, index) => {
        if (!row.outsideYear && row.date.endsWith("-01")) {
            const label = document.createElement("span");
            label.textContent = new Date(`${row.date}T12:00:00`).toLocaleDateString([], { month: "short" });
            label.style.gridColumn = String(Math.floor(index / 7) + 1);
            months.append(label);
        }
        const cell = document.createElement("span");
        cell.className = `history-activity-cell is-${row.level}`;
        if (row.outsideYear) {
            cell.classList.add("is-padding");
            cell.setAttribute("aria-hidden", "true");
            grid.append(cell);
            return;
        }
        cell.dataset.date = row.date;
        cell.tabIndex = index === (selected >= 0 ? selected : first) ? 0 : -1;
        cell.setAttribute("role", "img");
        cell.title = `${row.date}: ${formatDuration(row.elapsed_ms)}, ${row.sessions} ${row.sessions === 1 ? "session" : "sessions"}`;
        if (typeof row.avg_wpm === "number") cell.title += `, ${Math.round(row.avg_wpm * 10) / 10} average WPM`;
        cell.setAttribute("aria-label", cell.title);
        if (row.date === activity.today) cell.setAttribute("aria-current", "date");
        cell.addEventListener("keydown", event => {
            const delta = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[event.key];
            if (delta === undefined) return;
            event.preventDefault();
            const target = grid.children[Math.max(first, Math.min(last, index + delta))];
            cell.tabIndex = -1;
            target.tabIndex = 0;
            target.focus();
        });
        grid.append(cell);
    });
    const columns = Math.ceil(days.length / 7);
    host.style.setProperty("--activity-weeks", String(columns));
    host.append(months, weekdays, grid);
    return days.reduce((total, row) => total + row.sessions, 0);
}
