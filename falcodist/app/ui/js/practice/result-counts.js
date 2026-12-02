import { formatWpm } from "../shared/run-metrics.js";

// The number block shared by Practice and Book results. Unknown shows a dash,
// never zero: an empty count must not read as a perfect score.
const count = value => Number.isFinite(value) ? String(value) : "—";
const decimal = value => Number.isFinite(value) ? String(Math.round(value * 10) / 10) : "—";

/**
 * "reached / target" for a run stopped before its target: the reached part red,
 * named for screen readers, as History's table shows it. Otherwise `reached` alone.
 */
export function paintReached(node, reached, target, stopped) {
    if (!node) return;
    if (!stopped || !target) { node.textContent = reached; return; }
    const document = node.ownerDocument, short = document.createElement("span"), hidden = document.createElement("span");
    short.className = "result-short"; short.textContent = reached; short.title = "Stopped early: the target was not reached";
    hidden.className = "visually-hidden"; hidden.textContent = " (stopped early)";
    node.replaceChildren(short, hidden, ` / ${target}`);
}

export function resultCountRows(row = {}) {
    const rows = [
        { key: "raw", label: "raw", value: decimal(row.raw), title: row.raw_flag === "NRS" || row.input_mode === "qwerty" ? "Raw WPM: the final text, right or wrong; deleted text is not counted" :
            "Raw WPM: all text your strokes produced, including wrong or undone text" },
        { key: "characters", label: "characters", value: [row.correct_chars, row.error_chars, row.extra_chars, row.missed_chars].map(count).join("/"),
            title: "correct / wrong / extra / missed" },
    ];
    if (row.input_mode !== "qwerty") rows.push({ key: "strokes", label: "strokes", value: [row.stroke_count, row.error_count, row.undo_count, row.skip_count].map(count).join("/"),
        title: "total / wrong / Undo / skipped" });
    return rows;
}

export function paintResultCounts(host, row) {
    if (!host) return;
    const document = host.ownerDocument;
    host.classList.add("result-counts");
    host.replaceChildren(...resultCountRows(row).map(({ key, label, value, title }) => {
        const item = document.createElement("div"), number = document.createElement("strong"), caption = document.createElement("span");
        item.dataset.resultCount = key; item.title = title;
        // Read as words, not "12/1/0/2": each number with its name.
        const names = title.includes(" / ") ? title.split(" / ") : null;
        item.setAttribute("aria-label", names ? `${label}: ${value.split("/").map((n, i) => `${n === "—" ? "unknown" : n} ${names[i]}`).join(", ")}`
            : `${label}: ${value === "—" ? "unknown" : value}`);
        number.textContent = value; caption.textContent = label;
        item.append(number, caption);
        return item;
    }));
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const total = (points, key) => points.some(p => Number.isFinite(p[key])) ? points.reduce((sum, p) => sum + (Number(p[key]) || 0), 0) : null;

/** The result timeline in words, for its canvas (WCAG 1.1.1): what the graph shows
 * and which keys work. Unknown values are left out, never read as zero. */
export function timelineLabel(session = {}, points = []) {
    const seconds = Math.round((Number(session.elapsed_ms) || points.at(-1)?.t || 0) / 1000);
    const peak = points.reduce((best, p) => Number.isFinite(p.wpm) && p.wpm > best ? p.wpm : best, -1);
    const parts = [`Speed over ${plural(seconds, "second")}`];
    if (Number.isFinite(session.wpm)) parts.push(`${formatWpm(session.wpm, 1)} WPM${peak > 0 ? `, peak ${Math.round(peak)}` : ""}`);
    if (Number.isFinite(session.consistency)) parts.push(`consistency ${Math.round(session.consistency)}%`);
    const errors = Number.isFinite(session.error_count) ? session.error_count : total(points, "errors");
    const undos = Number.isFinite(session.undo_count) ? session.undo_count : total(points, "undos");
    const skips = Number.isFinite(session.skip_count) ? session.skip_count : total(points, "skips");
    if (errors !== null) parts.push(plural(errors, "mistake"));
    if (undos) parts.push(plural(undos, "undo"));
    if (skips) parts.push(`${skips} skipped`);
    let text = `${parts.join(", ")}.`;
    text += session.playback?.length ? " Arrow keys inspect each second, Enter opens the replay there, Space plays or pauses." : " Arrow keys inspect each second.";
    return text;
}
