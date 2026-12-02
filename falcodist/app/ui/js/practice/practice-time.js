export function localDayKey(value = Date.now()) {
    const date = new Date(value);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function nextLocalMidnight(value = Date.now()) {
    const date = new Date(value);
    date.setHours(24, 0, 0, 0);
    return date.getTime();
}

// Runs are saved in UTC only. As in Monkeytype, each counts whole on the local day it ended.
export function activityFromRuns(runs, today = localDayKey()) {
    const days = new Map();
    let total = 0;
    for (const run of runs) {
        const date = localDayKey(run.timestamp);
        const row = days.get(date) || { date, elapsed_ms: 0, sessions: 0, wpm: 0, measured: 0 };
        row.elapsed_ms += run.elapsed_ms; row.sessions++;
        if (Number.isFinite(run.wpm)) { row.wpm += run.wpm; row.measured++; }
        days.set(date, row);
        total += run.elapsed_ms;
    }
    return { today, today_time_ms: days.get(today)?.elapsed_ms || 0, total_time_ms: total,
        days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map(({ date, elapsed_ms, sessions, wpm, measured }) =>
            ({ date, elapsed_ms, sessions, avg_wpm: measured ? wpm / measured : null })) };
}

export function activityYears(rows, today = localDayKey()) {
    const current = Number(today.slice(0, 4));
    const oldest = rows.reduce((year, row) => Math.min(year, Number(row.date.slice(0, 4))), current);
    return Array.from({ length: current - oldest + 1 }, (_, index) => current - index);
}

export function activityDays(rows, today = localDayKey(), year = Number(today.slice(0, 4))) {
    const start = new Date(`${year}-01-01T12:00:00`);
    const end = new Date(`${year}-12-31T12:00:00`);
    start.setDate(start.getDate() - start.getDay());
    end.setDate(end.getDate() + 6 - end.getDay());
    const byDay = new Map(rows.map(row => [row.date, row]));
    const days = [];
    for (const cursor = new Date(start); cursor <= end; cursor.setDate(cursor.getDate() + 1)) {
        const date = localDayKey(cursor);
        const outsideYear = Number(date.slice(0, 4)) !== year;
        const future = date > today;
        const row = (!outsideYear && !future && byDay.get(date)) || { date, elapsed_ms: 0, sessions: 0 };
        const minutes = row.elapsed_ms / 60000;
        const level = minutes <= 0 ? 0 : minutes < 15 ? 1 : minutes < 30 ? 2 : minutes < 60 ? 3 : 4;
        days.push({ ...row, level, outsideYear, future });
    }
    return days;
}
