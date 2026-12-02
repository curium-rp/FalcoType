// Cross-session History graph data, as Monkeytype's account chart: one point
// per saved session in session order (oldest left), one PB line and one Avg of
// 10 / Avg of 100 per measurement over every shown session, whatever its mode.
// The History filters isolate a mode; the graph is the overall picture.
const value = input => typeof input === "number" && Number.isFinite(input) ? input : null;
const MEASUREMENTS = ["wpm", "accuracy"];
const ACTIVITY_NAMES = { drill: "Drill", english: "English", book: "Book" };

// A material name cut to fit one line. The cut sits in the middle, so the
// start and the end ("Vol. 12", "Part 3") both stay readable.
export function historyShortName(text, max = 48) {
    const chars = Array.from(String(text ?? "").trim());
    if (chars.length <= max) return chars.join("");
    const tail = Math.floor((max - 1) / 3), head = max - 1 - tail;
    return `${chars.slice(0, head).join("").trimEnd()}…${chars.slice(-tail).join("").trimStart()}`;
}

export function historySelectionIndex(rows, id) {
    if (id == null) return null;
    const index = rows.findIndex(row => row.id === id);
    return index < 0 ? null : index;
}

// Every dataset holds one entry per row, so a row index is also its point index.
export function historyInspectionDataset(datasets, index, visible) {
    if (!Number.isInteger(index) || index < 0) return -1;
    return datasets.findIndex((dataset, i) => visible(i) && MEASUREMENTS.includes(dataset.historyKey) &&
        Number.isFinite(dataset.data[index]?.y));
}

// The last `days` days up to today, across New Year; without `days`, `year` up to today.
export function historyDailyRows(activity, year, days = 0) {
    const today = Date.parse(`${activity.today}T00:00:00Z`);
    const last = days ? today : Math.min(Date.UTC(year, 11, 31), today);
    const first = days ? today - (days - 1) * 86400000 : Date.UTC(year, 0, 1);
    const byDay = new Map(activity.days.map(day => [day.date, day])), rows = [];
    for (let time = first; time <= last; time += 86400000) {
        const date = new Date(time).toISOString().slice(0, 10), day = byDay.get(date);
        rows.push({ date, minutes: Math.max(0, Number(day?.elapsed_ms) || 0) / 60000 });
    }
    return rows;
}

// The bars that get a date: evenly stepped back from the last, which always has one.
export function historyDailyTicks(count, maxTicks) {
    const step = Math.max(1, Math.ceil(count / Math.max(2, Math.floor(maxTicks)))), ticks = [];
    for (let index = count - 1; index >= 0; index -= step) ticks.push(index);
    return ticks.reverse();
}

// The bars count in minutes until the longest day reaches two hours, then in hours,
// so a short day and an eight-hour day both read on the same axis.
export function historyDailyScale(rows) {
    const longest = rows.reduce((most, row) => Math.max(most, row.minutes), 0);
    return longest >= 120 ? { unit: "Hours", per: 60 } : { unit: "Minutes", per: 1 };
}

// A day's typing time as hh:mm; any time under a minute still shows as 00:01.
export function historyDayTime(minutes) {
    const total = minutes > 0 ? Math.max(1, Math.round(minutes)) : 0;
    return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export function historyFamilyVisible(dataset, families) {
    if (dataset.historyAverage) {
        return !!families[dataset.historyAverage] && !!families[dataset.historyFamily];
    }
    return !!families[dataset.historyFamily];
}

// Local calendar parts of when a run ended: saved in UTC, shown in the viewer's zone.
export function historyRunDate(row) {
    const at = new Date(row.timestamp), two = number => String(number).padStart(2, "0");
    const year = String(at.getFullYear()), month = `${year}-${two(at.getMonth() + 1)}`, day = `${month}-${two(at.getDate())}`;
    const hour = two(at.getHours()), minute = two(at.getMinutes());
    return { year, month, day, hour: `${day} ${hour}`, minute: `${day} ${hour}:${minute}`, time: `${hour}:${minute}` };
}

// X-axis labels in session order: a label marks the first session of a new
// minute or hour (all in one day), or of a new day, month or year: the finest
// level whose boundaries fit. Labels never repeat.
export function historyAxisTicks(dates, maxTicks) {
    const n = dates.length, limit = Math.max(2, Math.floor(maxTicks));
    if (!n) return [];
    const monthName = month => new Date(`${month}-15T12:00:00Z`).toLocaleDateString([], { month: "short", timeZone: "UTC" });
    const dayName = day => new Date(`${day}T12:00:00Z`).toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" });
    const years = new Set(dates.map(date => date.year)).size > 1;
    const clock = text => (date, first) => first ? `${dayName(date.day)} ${text(date)}` : text(date);
    const levels = new Set(dates.map(date => date.day)).size === 1 ? [
        ["minute", clock(date => date.time)],
        ["hour", clock(date => `${date.time.slice(0, 2)}:00`)],
    ] : [
        ["day", (date, first) => years && (first || date.yearChanged) ? `${dayName(date.day)}, ${date.year}` : dayName(date.day)],
        ["month", (date, first) => first || date.yearChanged ? `${monthName(date.month)} ${date.year}` : monthName(date.month)],
        ["year", date => date.year],
    ];
    const minGap = n / limit;
    for (const [level, label] of levels) {
        // Runs from different zones can step back a day: only a later period is new.
        const starts = [];
        let latest = "";
        dates.forEach((date, i) => { if (date[level] > latest) { latest = date[level]; starts.push(i); } });
        if (starts.length > limit && level !== levels.at(-1)[0]) continue;
        // Boundaries closer than one label width are dropped, keeping the first.
        const ticks = [];
        for (const i of starts) {
            if (ticks.length && i - ticks.at(-1).value < minGap) continue;
            const yearChanged = !!ticks.length && dates[i].year !== dates[ticks.at(-1).value].year;
            ticks.push({ value: i, label: label({ ...dates[i], yearChanged }, !ticks.length) });
        }
        return ticks;
    }
    return [];
}

// A run's activity by its full name: "Drill", "English 10k", "Book". History
// stores it as a number (1, 2 with pool 1-9, 5); the API decodes it.
export function historyActivityName(row) {
    const name = ACTIVITY_NAMES[row.activity];
    if (name) return row.activity === "english" && row.pool ? `${name} ${row.pool}` : name;
    return row.activity != null || row.activity_code != null ? `Unknown (${row.activity ?? row.activity_code})` : "";
}

// Monkeytype's seven datasets: session points, the PB step line, and the
// averages. A line spans sessions that lack its measurement.
export function historyTrendDatasets(rows) {
    const definitions = [
        ["wpm", "WPM", "speed", null, false, "circle", 3],
        ["pb", "Best WPM so far", "speed", null, true, null, 4],
        ["accuracy", "Accuracy", "accuracy", null, false, "triangle", 3],
        ["avg10", "WPM · average 10", "speed", "avg10", true, null, 2],
        ["acc_avg10", "Accuracy · average 10", "accuracy", "avg10", true, null, 2],
        ["avg100", "WPM · average 100", "speed", "avg100", true, null, 1],
        ["acc_avg100", "Accuracy · average 100", "accuracy", "avg100", true, null, 1],
    ];
    return definitions.map(([key, label, family, average, line, marker, order]) => ({
        label, historyKey: key, historyFamily: family, historyAverage: average,
        data: rows.map((row, x) => ({ x, y: value(row[key]), nrs: row.raw_flag === "NRS" })),
        yAxisID: family, showLine: line, spanGaps: line, stepped: key === "pb" ? "after" : false,
        pointStyle: marker || "circle", pointRadius: marker ? (key === "accuracy" ? 3.5 : 2.5) : 0, pointHoverRadius: marker ? 5 : 0,
        borderWidth: line ? 2 : 0, tension: 0, order,
    }));
}

function rgb(color) {
    const text = String(color || "").trim();
    let match = /^#([a-f\d])([a-f\d])([a-f\d])$/i.exec(text);
    if (match) return match.slice(1).map(part => parseInt(part + part, 16));
    match = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})(?:[a-f\d]{2})?$/i.exec(text);
    if (match) return match.slice(1).map(part => parseInt(part, 16));
    match = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(text);
    return match ? match.slice(1).map(Number) : null;
}

// Monkeytype's blendTwoHexColors: background * (1 - amount) + color * amount.
export function historyBlend(background, color, amount) {
    const a = rgb(background), b = rgb(color);
    if (!a || !b) return color;
    return `#${a.map((part, i) => Math.round(part * (1 - amount) + b[i] * amount).toString(16).padStart(2, "0")).join("")}`;
}

const luminance = parts => {
    const [r, g, b] = parts.map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b;
};
// WCAG contrast of two colours; null when either is not a plain colour.
export function historyContrast(a, b) {
    const x = rgb(a), y = rgb(b);
    if (!x || !y) return null;
    const [high, low] = [luminance(x), luminance(y)].sort((p, q) => q - p);
    return (high + .05) / (low + .05);
}

// Monkeytype's fade, but never under 3:1 against the background (WCAG 1.4.11): the
// faded points and lines are still the data. Two fades may meet at that floor.
export function historyFade(background, color, amount, min = 3) {
    let shade = historyBlend(background, color, amount);
    for (let step = amount; step < 1 && (historyContrast(shade, background) ?? min) < min; ) {
        step = Math.min(1, step + .02);
        shade = historyBlend(background, color, step);
    }
    return shade;
}

// Visibility and Monkeytype shading: with average lines on, session points
// fade so the averages read first; average 100 keeps the full colour.
export function historyTrendStyle(datasets, families, palette) {
    const shades = color => [color, historyFade(palette.bg, color, .4), historyFade(palette.bg, color, .2)];
    const colors = { speed: shades(palette.speed), accuracy: shades(palette.accuracy) };
    const averages = (families.avg10 ? 1 : 0) + (families.avg100 ? 1 : 0);
    for (const dataset of datasets) {
        const tones = colors[dataset.historyFamily] || colors.speed;
        const color = dataset.historyKey === "pb" ? historyFade(palette.bg, palette.text, .2) :
            dataset.historyAverage === "avg100" ? tones[0] :
            dataset.historyAverage === "avg10" ? tones[Math.max(0, averages - 1)] : tones[averages];
        dataset.borderColor = dataset.backgroundColor = dataset.pointBorderColor = color;
        // A hollow point is a run with no raw strokes.
        dataset.pointBackgroundColor = context => context.raw?.nrs ? "transparent" : color;
        dataset.pointBorderWidth = context => context.raw?.nrs ? 1.5 : 0;
        dataset.hidden = !historyFamilyVisible(dataset, families);
    }
    return datasets;
}

// Monkeytype: with Speed shown, Accuracy spans 0-100 so both read together;
// alone it zooms to the nearest 5% below the lowest accuracy.
export function historyAccuracyMin(rows, families) {
    const values = rows.map(row => value(row.accuracy)).filter(item => item !== null);
    if (families.speed || !values.length) return 0;
    return Math.max(0, Math.min(90, Math.floor(Math.min(...values) / 5) * 5));
}
