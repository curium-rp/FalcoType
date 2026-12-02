import { characters, normalizeTarget } from "./book-typing-run.js";

export const BOOK_CHUNK_RANGES = Object.freeze({
    short: Object.freeze([0, 450]),
    medium: Object.freeze([451, 1200]),
    long: Object.freeze([1201, 2800]),
    thicc: Object.freeze([2801, 8000]),
});

function checkPreset(preset) {
    if (!Object.hasOwn(BOOK_CHUNK_RANGES, preset))
        throw new RangeError(`Unknown Book chunk preset: ${preset}`);
}

// Inclusive integer targets. Zero still consumes a whole nonempty reader unit.
export function randomBookChunkTarget(preset, random = Math.random) {
    checkPreset(preset);
    const value = random();
    if (!Number.isFinite(value) || value < 0 || value >= 1)
        throw new RangeError("Book chunk random source must return a number from 0 up to 1.");
    const [min, max] = BOOK_CHUNK_RANGES[preset];
    return min + Math.floor(value * (max - min + 1));
}

export function bookUnitCharacterCount(unit) {
    if (!unit || !["text", "heading", "image", "scene"].includes(unit.kind))
        throw new TypeError("Book grouping requires an existing reader unit kind.");
    if (unit.kind === "image" || unit.kind === "scene") return 0;
    if (typeof unit.text !== "string") throw new TypeError("Book text units require canonical typing text.");
    return characters(normalizeTarget(unit.text)).length;
}

// Plan around existing reader/TTS units, never re-segment their text. A chunk is a
// character target: only reaching it ends one. A page, chapter, heading, image or scene
// inside it doesn't. Each group is a chunk's part on this page: `carried` counts the
// characters in its parts on earlier pages, and `last` marks the part that reaches the
// target. start/end are positions in the supplied unit array; end is exclusive.
// Media and blank units before a chunk's first character are groups of their own.
// `open` is the chunk still short of its target when this page begins.
export function planBookChunks(units, preset, { random = Math.random, open = null } = {}) {
    checkPreset(preset);
    if (!Array.isArray(units)) throw new TypeError("Book grouping requires an ordered reader unit array.");
    const lengths = units.map(bookUnitCharacterCount);
    const groups = [];
    let start = 0, count = 0, carried = open?.carried ?? 0, target = open?.target ?? null;
    const add = (kind, end, last = false) => {
        if (start === end) return;
        groups.push(Object.freeze({ kind, start, end, characters: count, carried, target, last }));
        start = end; count = 0; carried = 0; target = null;
    };
    units.forEach((unit, index) => {
        if (target === null) {
            if (unit.kind === "image" || unit.kind === "scene") {
                add("empty", index);
                add(unit.kind, index + 1);
                return;
            }
            if (!lengths[index]) return;
            // The chunk's head is the first unit with something to type.
            add("empty", index);
            target = randomBookChunkTarget(preset, random);
        }
        if (!lengths[index]) return;
        count += lengths[index];
        // Crossing the target is intentional: the whole final unit is retained,
        // including a Short unit longer than the nominal range.
        if (carried + count >= target) add("text", index + 1, true);
    });
    add(target === null ? "empty" : "text", units.length);
    return Object.freeze(groups);
}

const sourceKey = source => JSON.stringify([source.book_id, source.page_index, source.page_revision]);

// Retain sampled targets through polls, reflow, page turns and Retry. Apply a changed
// preset at the next canonical selection, preserving the unfinished unit and its audio.
export class BookChunkCursor {
    constructor({ random = Math.random } = {}) { this.random = random; this.serial = 0; this.reset(); }
    reset() { this.plan = null; this.current = null; this.position = null; this.head = null; }
    capture() { return { plan: this.plan, current: this.current, head: this.head }; }
    // Next chunk: whatever is selected next is not the rest of this one.
    leave() { this.current = null; this.position = null; }
    select(source, index, preset, continuous = true) {
        checkPreset(preset);
        if (!Number.isInteger(index) || index < 0 || index >= source.units.length)
            throw new RangeError("Book chunk cursor is outside the canonical source.");
        const key = sourceKey(source);
        if (continuous && this.position === `${key}:${index}`) return this.current;
        if (!continuous || this.plan?.key !== key || this.plan.preset !== preset || index < this.plan.from) {
            const previous = this.current;
            // A chunk short of its target goes on into the next page.
            const open = continuous && previous?.kind === "text" && !previous.last && previous.preset === preset &&
                previous.book_id === source.book_id && source.page_index > previous.page_index ?
                { ...previous, carried: previous.carried + previous.characters, head: this.head } : null;
            this.build(source, index, preset, open);
        }
        return this.locate(source, index);
    }
    // Back to a captured chunk, at its head or inside the captured part. Its page can have
    // a new revision by then, so the part is planned again around the same target.
    rewind(source, index, saved) {
        const { plan, current, head } = saved;
        if (plan.key === sourceKey(source) && index >= plan.from) this.plan = plan;
        else {
            const text = current.kind === "text", here = current.page_index === source.page_index;
            const inside = text && here && current.start <= index && index < current.end;
            const atHead = text && head.page_index === source.page_index && head.sentence_index === index;
            this.build(source, inside ? current.start : index, current.preset,
                inside ? { ...current, head } : atHead ? { ...current, carried: 0, head } : null);
        }
        return this.locate(source, index);
    }
    build(source, from, preset, open) {
        const groups = planBookChunks(source.units.slice(from), preset, { random: this.random, open }).map((group, slot) => Object.freeze({
            version: 1, generation: open && !slot ? open.generation : ++this.serial, preset, book_id: source.book_id,
            page_index: source.page_index, page_revision: source.page_revision,
            start: group.start + from, end: group.end + from, kind: group.kind,
            characters: group.characters, carried: group.carried, target: group.target, last: group.last,
        }));
        this.plan = { key: sourceKey(source), preset, from, groups, head: open?.head ?? null };
    }
    locate(source, index) {
        const { key, groups, head } = this.plan;
        let lo = 0, hi = groups.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (groups[mid].end <= index) lo = mid + 1; else hi = mid;
        }
        const selected = groups[lo];
        if (!selected || selected.start > index) throw new Error("Reader chunk mapping is incomplete.");
        this.current = selected;
        // A part carried over began on an earlier page.
        this.head = selected.carried ? head : { page_index: source.page_index, sentence_index: selected.start };
        this.position = `${key}:${index}`;
        return selected;
    }
}
