import { historyBlend, historyTrendDatasets, historyTrendStyle, historyAccuracyMin, historyAxisTicks, historyRunDate, historyDailyRows, historyDailyTicks, historyDailyScale, historyDayTime,
    historyInspectionDataset, historySelectionIndex, historyShortName } from "../history/history-trend.js";

const charts = new WeakMap();
// The History datasets a tooltip and an inspection can land on: session points, not lines.
const MEASURED = ["wpm", "accuracy"];
// Choices belong to the open History view, including its temporary empty
// results. Explicit disposal on close retires this RAM state as well.
const historyStates = new WeakMap();
// One palette for every graph. "card" is the always-black Practice result and
// History background; "theme" is Book's result, which follows the theme.
export function chartColors(surface = "card") {
    const style = typeof getComputedStyle === "function" && typeof document !== "undefined" && document.documentElement
        ? getComputedStyle(document.documentElement) : null;
    const read = (name, fallback) => style?.getPropertyValue?.(name)?.trim() || fallback;
    const token = (name, fallback) => read(surface === "card" ? `--chart-card-${name}` : `--chart-${name}`, fallback);
    const speed = token("wpm", "#e6c15a");
    return { text: read("--text-app-shell", "#e4e4e7"), bg: read("--bg-app-shell", "#09090b"), muted: token("muted", "#a1a1aa"),
        // Raw is WPM's hue, lighter on the away-from-background side, so its dashes
        // still show when Raw exactly matches WPM.
        speed, consistency: token("consistency", "#7dd3fc"), raw: historyBlend(surface === "card" ? "#ffffff" : read("--text-content", "#ffffff"), speed, .5), error: token("error", "#fb7185"),
        effort: token("strokes", "#a3e635"), accuracy: token("accuracy", "#a78bfa"), recent: token("muted", "#a1a1aa"), undo: token("undo", "#fb923c"), skip: token("skip", "#f0abfc") };
}
const colors = chartColors;

// A colour at `alpha` for canvas (hex or rgb); anything else stays as given.
export function withAlpha(color, alpha) {
    const text = String(color || "").trim(), hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) {
        const h = hex[1].length === 3 ? [...hex[1]].map(x => x + x).join("") : hex[1];
        return `rgba(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)}, ${alpha})`;
    }
    const rgb = text.match(/^rgba?\(([^)]+)\)$/i);
    if (rgb) { const [r, g, b] = rgb[1].split(/[\s,/]+/).filter(Boolean); return `rgba(${r}, ${g}, ${b}, ${alpha})`; }
    return text;
}
// WPM's soft fill: its colour fading to nothing at the axis.
export const wpmFill = color => ({ chart }) => {
    const area = chart.chartArea;
    if (!area || !chart.ctx?.createLinearGradient) return "transparent";
    const fill = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
    fill.addColorStop(0, withAlpha(color, .22)); fill.addColorStop(1, withAlpha(color, 0));
    return fill;
};
export function destroyPracticeChart(canvas) {
    retireChartInstance(canvas);
    if (canvas) historyStates.delete(canvas);
}

function retireChartInstance(canvas) {
    if (!canvas) return;
    const chart = charts.get(canvas);
    chart?.$cleanup?.();
    chart?.$overlay?.host.remove();
    chart?.$legend?.remove();
    chart?.destroy();
    charts.delete(canvas);
}

export function historyFamilyChoices(canvas) {
    return { ...(historyStates.get(canvas)?.families || {}) };
}

function applyHistoryFamilies(chart, state) {
    historyTrendStyle(chart.data.datasets, state.families, colors());
    if (chart.options.scales.accuracy) chart.options.scales.accuracy.min = historyAccuracyMin(state.rows, state.families);
}

export function setHistoryFamily(canvas, key, visible) {
    const state = historyStates.get(canvas), chart = charts.get(canvas);
    if (!state || !Object.hasOwn(state.families, key)) return;
    state.families[key] = !!visible;
    if (chart) {
        applyHistoryFamilies(chart, state);
        chart.data.datasets.forEach((dataset, i) => chart.setDatasetVisibility(i, !dataset.hidden));
        chart.update("none");
    }
}

function selectHistoryIndex(chart, state, index) {
    state.index = index; state.selectedId = state.rows[index]?.id ?? null;
    chart.$historyIndex = index;
}

// Keyboard inspection shows the same tooltip as hovering that session.
function paintHistoryInspection(chart, state) {
    chart.$historyRows = state.rows; chart.$historyIndex = state.index;
    const index = state.index, active = [];
    if (Number.isInteger(index)) {
        chart.data.datasets.forEach((dataset, datasetIndex) => {
            const point = chart.getDatasetMeta(datasetIndex).data[index];
            if (historyInspectionDataset([dataset], index, () => chart.isDatasetVisible(datasetIndex)) === 0 &&
                Number.isFinite(point?.x) && Number.isFinite(point?.y)) active.push({ datasetIndex, index });
        });
    }
    chart.setActiveElements(active);
    chart.tooltip?.setActiveElements(active, active.length ? chart.getDatasetMeta(active[0].datasetIndex).data[index] : { x: 0, y: 0 });
}

// Fixed side gutters keep the plot steady while the accuracy axis zooms.
const historyGutter = scale => { scale.width = scale.chart.width < 480 ? 44 : 60; };

export function renderHistoryTrend(canvas, rows, onSelect, config = {}) {
    if (!canvas || !globalThis.Chart) return;
    let state = historyStates.get(canvas);
    if (!state) {
        state = { families: { speed: true, accuracy: true, avg10: false, avg100: true },
            selectedId: null, committedId: null, index: null };
        historyStates.set(canvas, state);
    }
    const describe = config.describe || (() => "");
    let chart = charts.get(canvas);
    if (Object.hasOwn(config, "selectedId") && state.committedId !== config.selectedId) {
        state.selectedId = config.selectedId; state.committedId = config.selectedId;
    }
    state.rows = rows; state.onSelect = onSelect;
    state.index = historySelectionIndex(rows, state.selectedId);
    if (rows.length && state.index === null) state.selectedId = null;
    if (!rows.length) { retireChartInstance(canvas); return; }
    const c = colors(), datasets = historyTrendStyle(historyTrendDatasets(rows), state.families, c);
    const dates = rows.map(historyRunDate);
    let tickLabels = new Map();
    const percent = number => `${Math.round(number * 100) / 100}%`, speed = number => `${Math.round(number * 100) / 100}`;
    const options = { responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
        interaction: { mode: "index", intersect: false },
        onClick(event, elements, instance) {
            const area = instance.chartArea;
            if (event.x < area.left - 3 || event.x > area.right + 3 || event.y < area.top - 3 || event.y > area.bottom + 3) return;
            const index = elements[0]?.index;
            if (!Number.isInteger(index) || historyInspectionDataset(instance.data.datasets, index, i => instance.isDatasetVisible(i)) < 0) return;
            selectHistoryIndex(instance, state, index); state.onSelect(rows[index].id);
        },
        // As Monkeytype, one tooltip per session: a WPM point lists the run,
        // an accuracy point its accuracy and error rate. Raw and Consistency
        // have no line of their own; the session's values are read here.
        plugins: { legend: { display: false }, tooltip: { displayColors: false,
            filter: (item, index, items) => MEASURED.includes(item.dataset.historyKey) && Number.isFinite(item.parsed.y) &&
                !items.slice(0, index).some(other => MEASURED.includes(other.dataset.historyKey) && Number.isFinite(other.parsed.y)),
            callbacks: {
                title: items => items.length ? historyShortName(rows[items[0].dataIndex].lessonTitle || "Practice") : "",
                label: item => {
                    const row = rows[item.dataIndex];
                    if (item.dataset.historyKey === "accuracy") return [`Accuracy: ${percent(row.accuracy)}`, `Error rate: ${percent(100 - row.accuracy)}`];
                    return [`WPM: ${speed(row.wpm)}`, Number.isFinite(row.raw) && `Raw: ${speed(row.raw)}`,
                        Number.isFinite(row.accuracy) && `Accuracy: ${percent(row.accuracy)}`,
                        Number.isFinite(row.consistency) && `Consistency: ${percent(row.consistency)}`].filter(Boolean);
                },
                afterBody: items => {
                    if (!items.length) return [];
                    const row = rows[items[0].dataIndex], lines = [describe(row)].filter(Boolean);
                    if (Number.isFinite(row.accuracy)) lines.push(`Accuracy unit: ${(row.accuracy_basis || "unknown").replaceAll("_", " ")}`);
                    if (row.raw_flag === "NRS") lines.push("No raw strokes: text only");
                    if (Number.isFinite(row.pb) && row.wpm === row.pb) lines.push("Best WPM so far");
                    lines.push(new Date(row.timestamp).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }));
                    return lines;
                },
                footer: items => items.length ? "Click or press Enter to locate this session" : "",
            } } },
        scales: { x: { type: "linear", min: rows.length > 1 ? -0.5 : -1, max: rows.length > 1 ? rows.length - 0.5 : 1,
                grid: { display: true, drawOnChartArea: false, color: c.muted },
                title: { display: true, text: "Sessions, oldest to newest", color: c.muted },
                afterBuildTicks: scale => {
                    const ticks = historyAxisTicks(dates, Math.max(2, Math.min(12, Math.floor(scale.chart.width / 110))));
                    tickLabels = new Map(ticks.map(tick => [tick.value, tick.label]));
                    scale.ticks = ticks.map(tick => ({ value: tick.value }));
                },
                ticks: { color: c.muted, autoSkip: false, maxRotation: 0, callback: value => tickLabels.get(value) ?? "" } },
            speed: { position: "right", beginAtZero: true, afterFit: historyGutter, grid: { color: "#80808020" },
                ticks: { color: c.muted }, title: { display: true, text: "WPM", color: c.speed } },
            accuracy: { min: historyAccuracyMin(rows, state.families), max: 100, position: "left", reverse: true, afterFit: historyGutter,
                grid: { display: false }, title: { display: true, text: "Accuracy %", color: c.accuracy }, ticks: { color: c.muted, stepSize: 10 } } } };
    if (chart) {
        chart.setActiveElements([]); chart.tooltip?.setActiveElements([], { x: 0, y: 0 });
        chart.data = { datasets }; chart.options = options; chart.update("none");
    } else {
        chart = new globalThis.Chart(canvas, { type: "line", data: { datasets }, options,
            plugins: [{ id: "historyInspection", afterUpdate: instance => paintHistoryInspection(instance, state) }] });
        const keydown = event => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End", "Enter"].includes(event.key)) return;
            event.preventDefault(); event.stopPropagation();
            const data = state.rows;
            if (!data?.length) return;
            let index = state.index ?? data.length - 1;
            if (event.key === "Enter") {
                if (historyInspectionDataset(chart.data.datasets, index, i => chart.isDatasetVisible(i)) >= 0) {
                    selectHistoryIndex(chart, state, index); state.onSelect(data[index].id);
                }
                return;
            }
            index = event.key === "Home" ? 0 : event.key === "End" ? data.length - 1 :
                Math.max(0, Math.min(data.length - 1, index + (event.key === "ArrowLeft" ? -1 : 1)));
            selectHistoryIndex(chart, state, index); chart.update("none");
        };
        canvas.addEventListener("keydown", keydown);
        chart.$cleanup = () => canvas.removeEventListener("keydown", keydown);
    }
    chart.$historyRows = rows; chart.$historyIndex = state.index;
    charts.set(canvas, chart);
    return chart;
}

// Daily activity: typing time per day, nothing else. The tooltip is two lines,
// the day (yy-mm-dd) and its time (hh:mm).
export function renderDailyActivity(canvas, activity, { days = 0, year }) {
    if (!canvas || !globalThis.Chart) return;
    const rows = historyDailyRows(activity, year, days);
    if (!rows.length) { destroyPracticeChart(canvas); return; }
    const c = colors(), style = getComputedStyle(document.documentElement);
    // The calendar above uses the theme's accent; its bars match it.
    const accent = style.getPropertyValue("--mt-caret").trim() || c.speed;
    const fill = /^#[a-f\d]{6}$/i.test(accent) ? `${accent}b3` : accent;
    const scale = historyDailyScale(rows);
    // An empty day is null, not 0: the minimum height would draw a bar for a 0.
    const datasets = [{ label: "Typing time", historyKey: "minutes", data: rows.map(row => row.minutes > 0 ? row.minutes / scale.per : null),
        minBarLength: 3.5, maxBarThickness: 40, // 3 px shows: the axis line takes half a pixel
        backgroundColor: fill, hoverBackgroundColor: accent, borderWidth: 0, borderRadius: 1 }];
    let chart = charts.get(canvas);
    const options = { responsive: true, maintainAspectRatio: false, animation: false,
        interaction: { mode: "index", intersect: false },
        plugins: { legend: { display: false }, tooltip: { displayColors: false, callbacks: {
            title: items => rows[items[0].dataIndex].date.slice(2),
            label: item => historyDayTime(rows[item.dataIndex].minutes),
        } } },
        scales: { x: { grid: { display: false }, border: { display: false },
                afterBuildTicks: axis => {
                    axis.ticks = historyDailyTicks(rows.length, Math.min(12, axis.chart.width / 64)).map(value => ({ value }));
                },
                ticks: { color: c.muted, autoSkip: false, maxRotation: 0, callback: value => rows[value]?.date.slice(5) || "" } },
            y: { min: 0, suggestedMax: 1, border: { display: false }, title: { display: true, text: scale.unit, color: c.muted },
                ticks: { color: c.muted, maxTicksLimit: 4 }, grid: { color: "#80808018" } } } };
    if (chart) {
        chart.setActiveElements([]); chart.tooltip?.setActiveElements([], { x: 0, y: 0 });
        chart.data = { labels: rows.map(row => row.date), datasets }; chart.options = options; chart.update("none");
    } else chart = new globalThis.Chart(canvas, { type: "bar", data: { labels: rows.map(row => row.date), datasets }, options });
    charts.set(canvas, chart); return chart;
}
