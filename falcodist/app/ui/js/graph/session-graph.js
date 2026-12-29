// The session graph every result draws: Book (steno and QWERTY) and Practice
// drills. One view, one interaction model; each mode supplies its model (see
// graph-model.js) and what its readout says about an error or event.
//
// Lines: WPM (filled), Raw (dashed), a pace line (QWERTY's Burst or steno's
// Strokes/min). Consistency is a whole-run score, shown only as a percent in
// the result summary, never as a line. Marks: errors (x),
// Undo strokes (star) and skipped words (triangle) on a strip, pauses as bands.
// Pointer: hover inspects, click seeks, drag scrubs. Keys: arrows walk the
// samples, Home/End, Enter seeks, Space plays, Escape clears.
import { chartColors, withAlpha, wpmFill } from "../practice/practice-charts.js";
import { graphMarks, inspectGraph } from "./graph-model.js";
import { pauseDepth } from "./steno-rhythm.js";

const timeText = ms => `${(ms / 1000).toFixed(2)}s`;
const valueText = value => `${Math.round(value * 10) / 10}`;
// Dataset order. QWERTY's Burst and steno's Strokes/min share the pace slot.
const SERIES = { wpm: 0, raw: 1, burst: 2, spm: 2, errors: 3, undos: 4, skips: 5 };
const paceKey = model => model.spm ? "spm" : "burst";
// Undo stars and skip triangles ride a fixed strip just above the time axis.
const STRIP_Y = .05;
// Chart choices last for the app session and apply to every result, as
// Monkeytype keeps its result-chart toggles.
const prefs = { series: { raw: true, burst: true, spm: true, errors: true, undos: true, skips: true, pauses: true } };
// A speed step giving about four even intervals, so the top label sits on a step.
const STEPS = [5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 100, 150, 200, 250, 500];
const speedStep = top => STEPS.find(step => step * 4 >= top) ?? STEPS.at(-1);
// Seconds as Monkeytype labels them: whole samples by number, a short tail with two decimals.
const secondsLabel = ms => ms % 1000 ? (ms / 1000).toFixed(2) : String(ms / 1000);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const LEGEND = [
    ["wpm", "WPM", ""],
    ["raw", "Raw", "Everything your input produced, wrong or later undone included"],
    ["burst", "Burst", "Characters entered in each second, wrong ones included"],
    ["spm", "Strokes/min", "Strokes over the last 5 seconds, as a per-minute rate; misstrokes and Undo strokes included"],
    ["errors", "Errors", ""],
    ["undos", "Undo", "Seconds with an Undo stroke (*): a correction breaks the rhythm"],
    ["skips", "Skipped", "Seconds where a word was skipped"],
    ["pauses", "Pauses", "Stalls far longer than your recent pace, darker the longer they ran; fixing a misstroke (the *, the retry) is not a stall"],
];

export class SessionGraph {
    // surface: "theme" follows the app theme (Book); "card" is the always-dark
    // Practice/History card. describe(item, text, node) fills the readout's
    // second line; inspect/restore/seek/play are the owner's replay hooks.
    constructor(host, { surface = "theme", title = "Session graph", closable = false, describe = null, inspect, restore, seek, play }) {
        this.host = host; this.surface = surface; this.describe = describe; this.callbacks = { inspect, restore, seek, play }; this.listeners = [];
        host.classList.add("session-graph"); host.classList.toggle("is-card", surface === "card");
        host.innerHTML = `<div class="session-graph-head"><div class="session-graph-readout" role="group" aria-label="Graph inspection">
            <span data-graph-title>${title} <small data-graph-basis>active time</small></span>
            <div data-graph-detail role="status" aria-live="polite" hidden></div></div><div class="session-graph-actions">
            <button type="button" data-graph-error="-1" title="Previous mistake" aria-label="Previous mistake">‹</button>
            <button type="button" data-graph-error="1" title="Next mistake" aria-label="Next mistake">›</button>
            ${closable ? '<button type="button" data-graph-close title="Close graph" aria-label="Close graph">×</button>' : ""}</div></div>
            <div class="session-graph-legend" role="group" aria-label="Graph measurements">${LEGEND.map(([key, label, tip]) =>
                key === "wpm" ? `<span data-graph-series="${key}">${label}</span>` :
                `<button type="button" data-graph-series="${key}" aria-pressed="true"${tip ? ` title="${tip}"` : ""} hidden>${label}</button>`).join("")}</div>
            <div class="session-graph-plot"><canvas tabindex="0" role="img" aria-label="Session graph. Arrow keys inspect, Enter seeks, Space replays."></canvas>
            <span class="session-graph-line" data-graph-cursor hidden></span><span class="session-graph-line is-hover" data-graph-hover hidden></span></div>`;
        this.find = name => host.querySelector(`[data-graph-${name}]`);
        this.canvas = host.querySelector("canvas"); this.title = this.find("title"); this.detail = this.find("detail");
        this.line = this.find("hover"); this.cursor = this.find("cursor");
        const listen = (node, type, fn, options) => { node.addEventListener(type, fn, options); this.listeners.push(() => node.removeEventListener(type, fn, options)); };
        this.listen = listen;
        listen(document, "lr-theme-change", () => this.applyTheme());
        listen(this.canvas, "pointermove", event => {
            if (this.drag?.pointerId === event.pointerId) { this.dragTo(event); return; }
            if (event.pointerType === "touch") return;
            this.pointer = { clientX: event.clientX, clientY: event.clientY };
            if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; if (this.pointer) this.inspectPointer(this.pointer); });
        });
        listen(host, "pointerleave", () => { if (!this.drag?.moved) this.clearInspection(); });
        // A press that moves scrubs the replay; one that stays put is a click.
        listen(this.canvas, "pointerdown", event => {
            this.skipClick = false;
            if (event.button !== 0 || event.isPrimary === false || !this.hit(event)) return;
            this.drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, touch: event.pointerType === "touch", moved: false };
        });
        const endDrag = event => {
            const drag = this.drag;
            if (!drag || event && drag.pointerId !== event.pointerId) return;
            this.drag = null; this.canvas.classList.remove("is-scrubbing");
            if (this.canvas.hasPointerCapture?.(drag.pointerId)) this.canvas.releasePointerCapture(drag.pointerId);
            if (drag.moved && event?.type === "pointerup") { this.skipClick = true; this.dragTo(event, true); }
        };
        listen(this.canvas, "pointerup", endDrag);
        listen(this.canvas, "pointercancel", endDrag);
        listen(this.canvas, "lostpointercapture", endDrag);
        listen(this.canvas, "click", event => {
            if (this.skipClick) { this.skipClick = false; return; }
            const hit = this.hit(event); if (hit) this.commit(this.pointed(hit));
        });
        // The pointer cannot reach the header without crossing other seconds, so a crowded mark also scrolls in place.
        listen(this.canvas, "wheel", event => {
            if (!(this.inspection?.group.length > 1)) return;
            event.preventDefault(); this.stepInspection(Math.sign(event.deltaY));
        }, { passive: false });
        listen(this.canvas, "keydown", event => {
            if (!["Home", "End", "ArrowLeft", "ArrowRight", "Enter", " ", "Escape"].includes(event.key) || !this.model) return;
            if (event.key === "Escape" && !this.inspection) return;
            event.preventDefault(); event.stopPropagation();
            if (event.key === "Escape") { this.clearInspection(); return; }
            if (event.key === " ") { if (!event.repeat) this.callbacks.play?.(); return; }
            if (event.key === "Enter") { this.commit(this.inspection); return; }
            // Arrows walk one sample at a time, whatever a sample's width.
            const step = event.key === "ArrowLeft" ? -1 : 1, points = this.model.points, from = this.inspection?.index;
            const time = event.key === "Home" ? 0 : event.key === "End" ? this.model.duration :
                from != null ? points[Math.max(0, Math.min(points.length - 1, from + step))]?.t ?? 0 : (this.position ?? 0) + step * this.model.width;
            this.inspect(inspectGraph(this.model, time));
        });
        for (const button of host.querySelectorAll("button[data-graph-series]")) listen(button, "click", () => {
            // The button's own state decides, in case another result view changed prefs.
            const key = button.dataset.graphSeries, shown = button.getAttribute("aria-pressed") !== "true";
            prefs.series[key] = shown; button.setAttribute("aria-pressed", String(shown));
            // Pauses are bands under the lines, not a dataset.
            if (key in SERIES) this.chart?.setDatasetVisibility(SERIES[key], shown);
            this.refit(); this.clearInspection();
        });
    }
    load(model) {
        this.clear(); this.model = model;
        this.find("basis").textContent = model.partial ? "active time · partial" : "active time";
        for (const [key] of LEGEND) if (key !== "wpm" && key !== "errors") this.host.querySelector(`[data-graph-series="${key}"]`).hidden = !this.has(key);
        this.host.querySelector('[data-graph-series="errors"]').hidden = false;
        for (const button of this.host.querySelectorAll("button[data-graph-series]")) button.setAttribute("aria-pressed", String(prefs.series[button.dataset.graphSeries]));
        for (const button of this.host.querySelectorAll("[data-graph-error]")) button.disabled = !this.errorTimes().length;
        const lines = ["WPM", model.raw && "Raw", model.burst && "Burst", model.spm && "strokes per minute",
            "errors", model.undos && "Undo strokes", model.skips && "skipped words", this.has("pauses") && "pauses"].filter(Boolean).join(", ");
        this.canvas.setAttribute("aria-label", `${model.mode === "steno" ? "Steno" : "Typing"} session graph: ${lines}. Arrow keys inspect, Enter seeks, Space replays.`);
    }
    // What this model can draw at all, then what the choices show of it.
    has(key) { return key === "pauses" ? !!this.model?.pauses?.length : !!this.model?.[key]; }
    shown(key) { return prefs.series[key] && (key === "errors" || this.has(key)); }
    // Every mistake, oldest first, for the header arrows.
    errorTimes() { return this.model ? this.model.points.flatMap(point => point.errors || []) : []; }
    // The speed axis always starts at zero (the WPM fill reaches the axis, so a
    // raised floor would exaggerate dips) and ends on an even step above the
    // highest shown speed line.
    speedRange() {
        const values = this.model.points.flatMap(point => [point.wpm, this.shown("raw") ? point.raw : null,
            this.shown("burst") ? point.burst : null, this.shown("spm") ? point.spm : null]).filter(Number.isFinite);
        const top = Math.max(1, ...values), step = speedStep(top);
        return { min: 0, max: Math.ceil(top / step) * step, step };
    }
    refit() {
        if (!this.chart) return;
        const { min, max, step } = this.speedRange(), speed = this.chart.options.scales.speed;
        Object.assign(speed, { min, max }); speed.ticks.stepSize = step;
        this.chart.options.scales.errors.display = this.errorAxis();
        this.chart.update("none");
    }
    errorAxis() { return prefs.series.errors && this.model.points.some(point => graphMarks(point) > 0); }
    colors() {
        // Undo stars and pause bands share one rhythm tone.
        const { speed, consistency: rhythm, muted, error, raw, skip } = chartColors(this.surface);
        return { main: speed, rhythm, muted, error, raw, skip };
    }
    show(position) {
        if (!this.model || !globalThis.Chart) return;
        if (!this.chart) {
            const { main, rhythm, muted, error, raw, skip } = this.colors();
            const single = this.model.points.length === 1, model = this.model, pace = paceKey(model);
            // Monotone curves pass through every sample without overshooting it
            // (Monkeytype's tension 0.5 can dip below zero or above a peak).
            const series = (key, label, tone) => ({ label, data: model.points.map(p => ({ x: p.t, y: p[key] ?? null })),
                borderColor: tone, backgroundColor: tone, borderWidth: 2, pointRadius: single ? 3 : 0,
                cubicInterpolationMode: "monotone", borderCapStyle: "round", borderJoinStyle: "round",
                spanGaps: false, clip: false, yAxisID: "speed" });
            const strip = (key, label, tone, style, radius) => ({ label, type: "scatter", data: model.points.map(p => ({ x: p.t, y: p[key] ? STRIP_Y : null })),
                hidden: !this.shown(key), yAxisID: "strip", borderColor: tone, backgroundColor: tone, pointStyle: style, borderWidth: 1.5, order: 1, clip: false,
                pointRadius: ctx => ctx.raw?.y ? radius : 0, pointHoverRadius: radius + .5 });
            const tick = { color: muted, font: { size: 11 }, padding: 6 };
            this.halo = getComputedStyle(this.host).backgroundColor; this.pauseTone = rhythm;
            const errorMax = Math.max(0, ...model.points.map(graphMarks)), range = this.speedRange();
            this.paint({ main, error, rhythm });
            this.chart = new globalThis.Chart(this.canvas, { type: "line", data: { datasets: [
                // Lower order draws on top: the pace line lowest, then WPM, then the
                // thin dashed Raw over WPM, so where Raw equals WPM its dashes still
                // run along the WPM line instead of vanishing under it.
                { ...series("wpm", "WPM", main), borderWidth: 2.5, order: 3, fill: "origin", backgroundColor: wpmFill(main) },
                { ...series("raw", "Raw", raw), hidden: !this.shown("raw"), borderWidth: 1.5, borderDash: [4, 5], borderCapStyle: "round", order: 2 },
                { ...series(pace, model.spm ? "Strokes/min" : "Burst", withAlpha(muted, .6)), hidden: !this.shown(pace), borderWidth: 1.25, order: 4 },
                { label: "Errors", type: "scatter", data: model.points.map(p => ({ x: p.t, y: graphMarks(p) })), hidden: !prefs.series.errors,
                    yAxisID: "errors", borderColor: error, backgroundColor: error, pointStyle: "crossRot", borderWidth: 2, order: 1, clip: false,
                    pointRadius: ctx => ctx.raw?.y > 0 ? 4 : 0, pointHoverRadius: 5, hitRadius: 6 },
                strip("undos", "Undo", rhythm, "star", 4.5),
                { ...strip("skips", "Skipped", skip, "triangle", 4), borderColor: this.halo } ] },
                options: { responsive: true, maintainAspectRatio: false, animation: false, parsing: false, events: [],
                    layout: { padding: { top: 8, right: 4 } },
                    plugins: { legend: { display: false }, tooltip: { enabled: false } },
                    // As Monkeytype, the axis starts at the first sample: no empty first second.
                    scales: { x: { type: "linear", min: model.points.length > 1 ? model.points[0].t : 0, max: Math.max(1, model.duration),
                        // One label per sample (1, 2 … 30), thinned only when they would touch.
                        afterBuildTicks: scale => { scale.ticks = model.points.map(point => ({ value: point.t })); },
                        grid: { display: false }, border: { display: false }, ticks: { ...tick, maxRotation: 0,
                            autoSkip: true, autoSkipPadding: 12, callback: secondsLabel } },
                        speed: { min: 0, max: range.max, title: { display: true, text: model.spm ? "WPM · strokes/min" : "WPM", color: muted, font: { size: 11 } }, border: { display: false },
                            grid: { color: withAlpha(muted, .12), drawTicks: false }, ticks: { ...tick, stepSize: range.step } },
                        // Headroom above the highest count keeps every x inside the plot, off its top edge.
                        errors: { position: "right", min: 0, max: Math.max(1, errorMax) + 1, display: this.errorAxis(),
                            grid: { drawOnChartArea: false }, border: { display: false }, title: { display: true, text: "Errors", color: error },
                            ticks: { color: error, precision: 0, maxTicksLimit: 4, callback: value => value > errorMax ? "" : value } },
                        strip: { min: 0, max: 1, display: false } } },
                plugins: [{ id: "graphPosition", afterDraw: () => this.paintLines() },
                    // Pauses shade the gap they measured, under every line.
                    { id: "graphPauses", beforeDatasetsDraw: chart => {
                        if (!this.shown("pauses")) return;
                        const { top, bottom, left, right } = chart.chartArea, x = chart.scales.x, ctx = chart.ctx;
                        ctx.save();
                        // A stall just past its limit is faint; three times past it is the darkest.
                        for (const pause of this.model.pauses) {
                            const from = Math.max(left, x.getPixelForValue(pause.start)), to = Math.min(right, x.getPixelForValue(pause.end));
                            if (to <= from) continue;
                            ctx.fillStyle = withAlpha(this.pauseTone, .05 + .15 * pauseDepth(pause));
                            ctx.fillRect(from, top, Math.max(1, to - from), bottom - top);
                        }
                        ctx.restore();
                    } },
                    // A soft halo in the panel colour under WPM and Raw keeps every
                    // crossing readable: the line on top parts the one beneath.
                    { id: "graphHalo", beforeDatasetDraw: (chart, { index }) => {
                        if (index > SERIES.raw) return;
                        chart.ctx.save(); chart.ctx.shadowColor = this.halo; chart.ctx.shadowBlur = index === SERIES.raw ? 4 : 6;
                    }, afterDatasetDraw: (chart, { index }) => { if (index <= SERIES.raw) chart.ctx.restore(); } }] });
        }
        this.chart.resize(); this.setPosition(position);
    }
    paint({ main, error, rhythm }) {
        this.host.style.setProperty("--graph-main", main); this.host.style.setProperty("--graph-error", error);
        this.host.style.setProperty("--graph-rhythm", rhythm);
    }
    applyTheme() {
        if (!this.chart) return;
        const { main, rhythm, muted, error, raw, skip } = this.colors(), sets = this.chart.data.datasets;
        this.halo = getComputedStyle(this.host).backgroundColor; this.pauseTone = rhythm;
        for (const [i, color] of [[0, main], [1, raw], [2, withAlpha(muted, .6)], [3, error], [4, rhythm], [5, skip]]) {
            sets[i].borderColor = color; sets[i].backgroundColor = color;
        }
        sets[0].backgroundColor = wpmFill(main); sets[SERIES.skips].borderColor = this.halo;
        const scales = this.chart.options.scales;
        for (const key of ["x", "speed"]) scales[key].ticks.color = muted;
        scales.speed.grid.color = withAlpha(muted, .12); scales.speed.title.color = muted;
        scales.errors.ticks.color = scales.errors.title.color = error;
        this.paint({ main, error, rhythm });
        this.chart.update("none");
    }
    hit(event) {
        if (!this.chart || !this.model) return null;
        const rect = this.canvas.getBoundingClientRect(), chart = this.chart;
        if (!rect.width || !rect.height) return null;
        const x = (event.clientX - rect.left) * chart.width / rect.width, y = (event.clientY - rect.top) * chart.height / rect.height;
        const area = chart.chartArea;
        if (x < area.left || x > area.right || y < area.top || y > area.bottom) return null;
        const time = chart.scales.x.getValueForPixel(x);
        const hits = chart.isDatasetVisible(SERIES.errors) ? chart.getDatasetMeta(SERIES.errors).data : [];
        // Only drawn marks are hit, the same count the scatter plots; resolve a
        // bucket, never a globally nearest mistake from another target or time.
        let marker = null, distance = 11 * 11;
        hits.forEach((point, index) => {
            const squared = (point.x - x) ** 2 + (point.y - y) ** 2;
            if (this.model.points[index]?.errors?.length && squared <= distance) { marker = index; distance = squared; }
        });
        return { time, marker };
    }
    // The time under a pointer, held to the plot's edges while scrubbing.
    timeAt(event) {
        const rect = this.canvas.getBoundingClientRect(), chart = this.chart, area = chart.chartArea;
        if (!rect.width) return this.position ?? 0;
        const x = Math.max(area.left, Math.min(area.right, (event.clientX - rect.left) * chart.width / rect.width));
        return Math.max(0, Math.min(this.model.duration, chart.scales.x.getValueForPixel(x)));
    }
    dragTo(event, final = false) {
        const drag = this.drag;
        // A release missed outside the canvas: the button is up, so this is a hover again.
        if (drag && !final && event.pointerType !== "touch" && !(event.buttons & 1)) { this.drag = null; this.canvas.classList.remove("is-scrubbing"); return; }
        if (drag && !drag.moved) {
            const dx = Math.abs(event.clientX - drag.x), dy = Math.abs(event.clientY - drag.y);
            if (Math.max(dx, dy) < 4) return;
            // A vertical touch swipe scrolls the page instead.
            if (drag.touch && dy > dx) { this.drag = null; return; }
            drag.moved = true; this.canvas.setPointerCapture?.(drag.pointerId); this.canvas.classList.add("is-scrubbing");
            this.canvas.focus({ preventScroll: true }); this.clearInspection(false);
        }
        if (!this.chart || (!drag?.moved && !final)) return;
        event.preventDefault?.();
        this.scrubTime = this.timeAt(event);
        if (final) { cancelAnimationFrame(this.scrubRaf || 0); this.scrubRaf = 0; this.callbacks.seek?.(this.scrubTime, Infinity, null, { scrub: true }); return; }
        if (!this.scrubRaf) this.scrubRaf = requestAnimationFrame(() => { this.scrubRaf = 0; this.callbacks.seek?.(this.scrubTime, Infinity, null, { scrub: true }); });
    }
    inspectPointer(event) {
        const hit = this.hit(event);
        if (!hit) { this.clearInspection(); return; }
        this.inspect(this.pointed(hit));
    }
    // Keep the selected error stable while the pointer stays on its marker.
    pointed(hit) {
        const item = inspectGraph(this.model, hit.time, hit.marker);
        if (item?.group.length && this.inspection?.index === item.index && this.inspection.group.length)
            item.errorIndex = this.inspection.errorIndex, item.error = item.group[item.errorIndex], item.time = item.error.t, item.id = item.error.id;
        return item;
    }
    // The longest stall ending in this sample, against the pace it broke.
    pauseText(point) {
        const width = this.model.width || 1000;
        const pause = this.model.pauses.filter(item => item.end > point.t - width && item.end <= point.t).reduce((a, b) => !a || b.ms > a.ms ? b : a, null);
        const pace = pause?.pace_ms > 0 ? ` · ${valueText(pause.ms / pause.pace_ms)}x your pace` : "";
        return `hesitated ${timeText(pause?.ms ?? point.pause_ms)}${pace}`;
    }
    // The header shows what is under the pointer: one line of numbers, one for its error or event.
    inspect(item) {
        if (!item) return;
        this.inspection = item; this.paintLines(); this.title.hidden = true; this.detail.hidden = false;
        const { point, error } = item, visible = key => this.chart?.isDatasetVisible(SERIES[key]);
        const stats = [timeText(error ? item.time : point.t), `${valueText(point.wpm)} WPM`,
            this.has("raw") && visible("raw") && point.raw != null && `Raw ${valueText(point.raw)}`,
            this.has("burst") && visible("burst") && point.burst != null && `Burst ${valueText(point.burst)}`,
            this.has("spm") && visible("spm") && point.spm != null && `${valueText(point.spm)} strokes/min`,
            this.model.hasStrokes && point.strokes && plural(point.strokes, "stroke"),
            point.wrong_letters && plural(point.wrong_letters, "wrong letter"),
            !point.errors?.length && point.error_count && plural(point.error_count, "mistake"),
            this.has("undos") && point.undos && plural(point.undos, "undo"),
            this.has("skips") && point.skips && plural(point.skips, "skip"),
            this.has("pauses") && point.pause_ms && this.pauseText(point)].filter(Boolean);
        const row = document.createElement("div"); row.className = "session-graph-stats"; row.textContent = stats.join(" · ");
        const second = document.createElement("div"); second.className = "session-graph-event";
        const text = (value, className = "") => { const node = document.createElement("span"); node.textContent = value; node.className = className; second.append(node); return node; };
        this.describe?.(item, text, second);
        if (error && item.group.length > 1) text(`${item.errorIndex + 1}/${item.group.length}`, "session-graph-muted").title = "Scroll on the mark to see the others";
        this.detail.replaceChildren(row, ...(second.childNodes.length ? [second] : []));
        this.placeDetail(item.point.t);
        this.callbacks.inspect?.(item);
    }
    // The readout slides along the header above the inspected time, as far as its room allows.
    placeDetail(time) {
        const room = this.detail.parentElement.getBoundingClientRect(), width = this.detail.offsetWidth;
        const center = this.canvas.getBoundingClientRect().left - room.left + (this.chart?.scales.x.getPixelForValue(time) ?? 0);
        const left = Math.max(0, Math.min(room.width - width, center - width / 2));
        this.detail.style.transform = `translateX(${left}px)`;
    }
    // The header arrows walk the marks of one crowded second before leaving it.
    stepInspection(direction) {
        const item = this.inspection, next = item?.errorIndex + direction;
        if (!item?.error || !item.group[next]) return false;
        this.inspect(inspectGraph(this.model, item.time, item.index, next));
        return true;
    }
    // Inspect the mistake before or after the current time (or inspection).
    stepError(direction, from = this.position ?? 0) {
        if (!this.model) return null;
        if (this.stepInspection(direction)) return this.inspection;
        const current = this.inspection?.error || (this.lastError?.t === from ? this.lastError : null);
        const errors = this.errorTimes(), at = current ? current.t : from;
        const id = current ? current.id
            : direction > 0 ? (at <= 0 ? -Infinity : Infinity)
            : (at >= this.model.duration ? Infinity : -Infinity);
        const target = direction > 0 ? errors.find(error => error.t > at || error.t === at && error.id > id) : errors.findLast(error => error.t < at || error.t === at && error.id < id);
        if (!target) return null;
        const index = this.model.points.findIndex(point => point.errors?.includes(target));
        const item = inspectGraph(this.model, target.t, index, this.model.points[index].errors.indexOf(target));
        this.lastError = target; this.inspect(item);
        return item;
    }
    commit(item) { if (item) { this.clearInspection(false); this.callbacks.seek?.(item.time, item.id, item.error, { event: item.event }); } }
    clearInspection(restore = true) {
        cancelAnimationFrame(this.raf || 0); this.raf = 0; this.pointer = null;
        const active = !!this.inspection; this.inspection = null; this.title.hidden = false; this.detail.hidden = true; this.line.hidden = true;
        if (active && restore) this.callbacks.restore?.();
    }
    setPosition(position) { this.position = position; this.paintLines(); }
    paintLines() {
        if (!this.chart?.chartArea) return;
        const { top, bottom, left, right } = this.chart.chartArea;
        // The hover line stands on the inspected sample, where its error marks
        // are drawn; an error's own time only drives the readout and seeking.
        for (const [node, time] of [[this.cursor, this.position], [this.line, this.inspection?.point?.t ?? this.inspection?.time]]) {
            const x = time == null ? NaN : this.chart.scales.x.getPixelForValue(Math.max(this.chart.scales.x.min, time));
            node.hidden = !Number.isFinite(x) || x < left || x > right;
            if (!node.hidden) { node.style.transform = `translate3d(${x}px, ${top}px, 0)`; node.style.height = `${bottom - top}px`; }
        }
    }
    resize() { this.clearInspection(); this.chart?.resize(); this.paintLines(); }
    hide() { this.clearInspection(); }
    clear() {
        this.clearInspection(false); this.drag = null; this.skipClick = false; this.lastError = null; cancelAnimationFrame(this.scrubRaf || 0); this.scrubRaf = 0;
        this.chart?.destroy(); this.chart = null; this.model = null; this.cursor.hidden = true;
        this.detail.replaceChildren();
    }
    dispose() { this.clear(); this.listeners.splice(0).forEach(remove => remove()); this.host.replaceChildren(); }
}
