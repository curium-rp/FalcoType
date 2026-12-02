// Learning's conveyor: one moving line of up to two past words, the current
// word, three readable upcoming words, then up to twelve masked previews. Masks
// are 3-6 asterisks from the word and its place, not its real length. A parked
// run shows the region it actually finished in.

const PAST = 2;
const AHEAD = 3;
const MASKED = 12;

export function maskWordPreview(word, index = 0) {
    const raw = String(word || "").trim();
    if (!raw) return "";
    const seed = (raw.length * 7 + (raw.charCodeAt(0) || 0) + Number(index || 0)) % 4;
    return "*".repeat(3 + seed);
}

/** lastDone: the last completed attempt's index, when the run stopped before its end. */
export function learningWindow(index, length, parked, lastDone = null) {
    const count = Math.max(0, Number(length) || 0);
    const at = Math.max(0, Number(index) || 0);
    const items = [];
    if (parked) {
        const last = Math.max(0, Math.min(count - 1, lastDone ?? at - 1));
        for (let i = Math.max(0, last - PAST); i <= last; i++) items.push({ index: i, masked: false });
        return items;
    }
    const visible = Math.min(count, at + 1 + AHEAD);
    const end = Math.min(count, visible + MASKED);
    for (let i = Math.max(0, at - PAST); i < end; i++) items.push({ index: i, masked: i >= visible });
    return items;
}

export function renderLearningLine(host, items, makeWord) {
    host.classList.add("is-single", "is-learn");
    host.classList.remove("is-multi", "is-one-word", "hidden");
    const row = document.createElement("div");
    row.className = "mt-line";
    const live = document.createElement("span");
    live.className = "learn-live";
    const mask = document.createElement("span");
    mask.className = "learn-mask";
    items.forEach((item) => (item.masked ? mask : live).append(makeWord(item)));
    row.append(live, mask);
    host.replaceChildren(row);
}
