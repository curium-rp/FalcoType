import { helperCharacters as characters } from "../steno/text.js";
import { outputMatch, strokeStartsWord } from "../caret/stroke-caret.js";
import { wordCaret } from "../caret/caret-position.js";

const space = char => /^\s$/u.test(char || "");
const letter = char => /[\p{L}\p{N}]/u.test(char || "");
const fold = char => (char || "").toLowerCase();
const remember = (map, key, value) => {
    map.set(key, value);
    while (map.size > 128) map.delete(map.keys().next().value);
};

// Presentation-only state. It consumes the existing accepted events; no lookup,
// grade, input mutation, subscription or persistence belongs to this estimate.
// Where a stroke puts the caret inside a word is caret/caret-position.js, shared
// with Practice (maps through mapsFor, injected). This keeps Book's rules around it:
// word boundaries, marks, glued suffixes, held carets and Undo.
export class BookCursorProgress {
    constructor({ mapsFor = () => [] } = {}) { this.mapsFor = mapsFor; this.select([]); }
    select(target) {
        this.target = Array.isArray(target) ? [...target] : characters(target);
        this.raw = new Map(); this.history = new Map(); this.used = new Set();
        this.source = "unknown"; this.pending = null; this.text = "";
        this.position = { index: 0 }; this.cacheKey = null; this.reached = 0;
        this.word = { start: -1, rows: [] };
    }
    // The strokes of the word at `start`, in order: what a caret map is read at.
    // Commands, Enter, silent formatting and a mark-only stroke ("“" before the
    // word) are not the word's. Each row keeps the translation seqs it wrote, so an
    // Undo takes off only the stroke whose translation it undid.
    track(start, raw, detail) {
        if (this.word.start !== start) this.word = { start, rows: [] };
        const id = detail.strokeId;
        if (!raw?.outline || detail.undo || detail.command || detail.enter || detail.silent && !detail.pending) return;
        const known = this.word.rows.find(row => row.id === id);
        // A repeat writes several translations for one stroke.
        if (known) { if (detail.seq && !known.seqs.includes(detail.seq)) known.seqs.push(detail.seq); return; }
        this.word.rows.push({ id, outline: raw.outline, seqs: detail.seq ? [detail.seq] : [] });
    }
    untrack(seq) {
        if (!seq) return;
        const index = this.word.rows.findIndex(row => row.seqs.includes(seq));
        if (index >= 0) this.word.rows.splice(index, 1);
    }
    caretIn(letters, options) {
        return wordCaret({ letters, maps: () => this.mapsFor(letters.join("")) || [], ...options });
    }
    observe(event) {
        const detail = event.detail || {};
        if (event.kind === "stroke") {
            if (detail.strokeId && !this.raw.has(detail.strokeId)) remember(this.raw, detail.strokeId, detail);
            return;
        }
        this.source = ["steno", "qwerty"].includes(event.source) ? event.source : "unknown";
        this.pending = { ...event, detail };
    }
    locate(typed, comparison) {
        const input = Array.isArray(typed) ? typed : characters(typed);
        const text = input.join(""), projected = comparison.projected.join("");
        const key = `${this.source}\0${text}\0${projected}\0${!!comparison.pending}`;
        if (!this.pending && this.cacheKey === key) return this.position;
        // Book hands the stroke over before its text: keep it until the text it wrote
        // arrives, or its strokes would be read against the text before them.
        if (this.pending?.after !== undefined && text === this.text && characters(this.pending.after).join("") !== text) return this.position;
        const event = this.pending, detail = event?.detail || {}, previous = { ...this.position };
        this.pending = null;
        if (event?.source === "steno" && detail.undo) this.untrack(detail.seq);
        if (this.source === "steno" && event && this.used.has(detail.strokeId) && text === this.text) {
            this.cacheKey = key; return this.position;
        }
        let position = { index: Math.min(comparison.projected.length, this.target.length) };
        let reached = position.index;
        // Pending punctuation is already rendered as actual output inside one
        // canonical cell. Follow its visible end without completing that token.
        if (comparison.pending) {
            const index = comparison.cells.findIndex(cell => cell?.state === "partial");
            if (index >= 0) position = { index, after: true };
        } else if (this.source === "steno" && input.length) {
            const target = this.target, output = comparison.projected;
            let prefix = 0;
            while (prefix < target.length && prefix < output.length && fold(target[prefix]) === fold(output[prefix])) prefix++;
            const boundary = prefix === output.length && (prefix === target.length || !letter(target[prefix]));
            // The next word has started, so the word before it is closed. Follow the writing.
            const closing = comparison.skip_pending?.at(-1);
            const raw = this.raw.get(detail.strokeId);
            const forward = event && event.source === "steno" && !detail.undo && !detail.command && !detail.enter &&
                (!detail.silent || detail.pending) && !detail.replaced && !detail.absorbed?.length &&
                input.length >= characters(event.before || "").length;
            const opened = !boundary && !closing && forward && raw?.outline && this.opensNextWord(prefix, output, previous, detail, raw.outline);
            if (boundary) position = { index: reached = prefix };
            else if (opened) { position = opened; reached = prefix; }
            else if (closing) {
                const index = Math.min(target.length, closing.end + closing.input_end - closing.input_start);
                position = { index: reached = index, fill: true, start: closing.end };
            } else {
                let start = prefix;
                while (start > 0 && letter(target[start - 1])) start--;
                let end = start;
                while (end < target.length && letter(target[end])) end++;
                // Symbols retain the regular literal insertion policy.
                if (end > start) {
                    const compact = output.slice(start).filter(char => !space(char));
                    const { matched, full } = outputMatch(target.slice(start, end), output.slice(start));
                    const index = start + (matched || Math.max(0, compact.length - 1));
                    // Never behind letters already painted finished.
                    position = { index: reached = Math.max(prefix, Math.min(end - 1, index)) };
                    // A stroke writing forward never pulls the caret back within its word.
                    const held = forward && previous.index >= start && previous.index < end ? previous.index : 0;
                    // A stroke that wrote only punctuation ("“" before "Why") moves past its
                    // mark and no further: its shape belongs to the mark, not the next word.
                    const added = forward ? input.slice(characters(event.before || "").length) : [];
                    const markOnly = added.length > 0 && !added.some(letter);
                    const tracked = event?.source === "steno" && !markOnly;
                    if (tracked) this.track(start, raw, detail);
                    if (full) position = { index: Math.max(position.index, held), fill: true, start };
                    else if (markOnly) position = { index: reached = Math.max(prefix, held) };
                    else {
                        // The map reads every stroke of the word, a replacing one included. The shape
                        // walks only forward, each stroke from what the output had really reached,
                        // so repeated misstrokes land on the same spot, never further.
                        const caret = this.caretIn(target.slice(start, end), { output: output.slice(start),
                            strokes: tracked && !detail.undo ? this.word.rows.map(row => row.outline) : [],
                            stroke: forward && raw?.outline || null, from: Math.max(0, Math.min(end, this.reached) - start) });
                        if (caret.source !== "none")
                            position = { index: Math.max(position.index, held, Math.min(end - 1, start + caret.index)), fill: true, start };
                    }
                }
            }
        }
        if (this.source === "steno" && event) {
            const saved = this.history.get(detail.seq);
            if (detail.undo && saved && saved.after === event.before && saved.before === text) {
                position = { ...saved.position };
                let remove = false;
                for (const seq of this.history.keys()) { if (seq === detail.seq) remove = true; if (remove) this.history.delete(seq); }
            } else if (text === this.text && (detail.command || detail.enter || detail.silent && !detail.pending)) position = previous;
            if (!detail.undo && detail.seq) remember(this.history, detail.seq, { before: event.before, after: text, position: previous });
            if (detail.strokeId) {
                this.used.add(detail.strokeId);
                while (this.used.size > 128) this.used.delete(this.used.values().next().value);
            }
        }
        this.text = text; this.cacheKey = key; this.reached = reached;
        this.position = position;
        return position;
    }
    // Where the caret stood before the edit with this translation seq, while it
    // is still in the history (an Undo past it removes it).
    // A stroke still held for its text (see locate) hasn't moved the caret yet.
    before(seq) {
        if (seq && this.pending?.detail?.seq === seq && !this.pending.detail.undo) return { ...this.position };
        return this.history.get(seq)?.position || null;
    }
    // A suffix entry can open a word: SEU is {^cy}, so in SEU/KHAOU/WAEUGS its "cy"
    // glues onto the word before ("Thecy"). Its shape still writes the next word ("si").
    // Only a stroke whose left hand fits that word's first letter opens it; later strokes
    // keep walking while the output stays glued.
    opensNextWord(prefix, output, previous, detail, outline) {
        const target = this.target;
        if (!prefix || !letter(target[prefix - 1]) || letter(target[prefix]) || !letter(output[prefix])) return null;
        let start = prefix;
        while (start < target.length && !letter(target[start])) start++;
        let end = start;
        while (end < target.length && letter(target[end])) end++;
        if (end === start) return null;
        const letters = target.slice(start, end), inside = previous.fill && previous.index >= start && previous.index < end;
        if (!inside && (/^\s/u.test(detail.word || "") || !strokeStartsWord(letters, outline))) return null;
        const from = inside ? previous.index - start : 0;
        this.track(start, { outline }, detail);
        // The glued output belongs to the word before, so only the map or the shape places it.
        const { index } = this.caretIn(letters, { output: [], strokes: this.word.rows.map(row => row.outline), stroke: outline, from });
        return { index: Math.max(start + from, Math.min(end - 1, start + index)), fill: true, start };
    }
}
