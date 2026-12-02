export const resultState = { active: null };

export function setText(id, text) {
    const el = document.getElementById(id);
    if (el && el.textContent !== text) el.textContent = text;
}

export function historyDetailLabel(status) {
    return ({ available: "details saved", off: "details off", expired: "details expired",
        deleted: "details deleted", unavailable: "details unavailable", summary_only: "summary only" })[status] || "details not saved";
}

export function formatPct(value) {
    const number = Number(value) || 0;
    const rounded = Math.round(number * 10) / 10;
    const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    return `${text}%`;
}

export function formatClock(ms) {
    const seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    const minutes = Math.floor(seconds / 60);
    return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export function formatDuration(ms) {
    const seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (seconds < 60) return `${seconds} sec`;
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours <= 0) return `${rest} min ${seconds % 60} sec`;
    return `${hours} hr ${rest} min ${seconds % 60} sec`;
}
