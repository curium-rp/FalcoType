// @ts-check
import { STENO_HEADER, strokeColIndices } from "./stroke.js";
import { compareKeys } from "./feedback.js";

/** @typedef {{outline: string, expected?: string, word?: string, isMiss?: boolean, isPartial?: boolean, isUndo?: boolean, isUndone?: boolean,
 * note?: string, joined?: string, skip?: boolean, tags?: string[], title?: string, attach?: string}} TapeRow */
/** @param {string} stroke @param {string} [expected] @param {boolean} [isMiss] @param {Document} [document] */
export function renderTapeOutline(stroke, expected = "", isMiss = false, document = globalThis.document) {
    const outline = document.createElement("span");
    outline.className = "paper-tape-outline";
    const activeCols = strokeColIndices(stroke);
    const expectedCols = strokeColIndices(expected);
    const difference = compareKeys(expectedCols, activeCols), missed = new Set(difference.missing), extra = new Set(difference.extra);
    for (let i = 0; i < STENO_HEADER.length; i++) {
        if (activeCols.has(i) || (isMiss && expectedCols.has(i))) {
            const key = document.createElement("span");
            const tone = isMiss && missed.has(i) ? " is-missed" : isMiss && extra.has(i) ? " is-extra" : "";
            key.className = `tape-key${tone}`;
            key.textContent = STENO_HEADER[i];
            outline.append(key);
        } else {
            outline.append(" ");
        }
    }
    return outline;
}

/** The tape's keys and colours on one tight line. A hyphen marks the right hand when no vowel separates it.
 * @param {string} stroke @param {string} [expected] @param {boolean} [isMiss] @param {Document} [document] */
export function renderCompactOutline(stroke, expected = "", isMiss = false, document = globalThis.document) {
    const outline = renderTapeOutline(stroke, expected, isMiss, document);
    const nodes = [...outline.childNodes], vowels = [STENO_HEADER.indexOf("A"), STENO_HEADER.indexOf("U")];
    const pressed = (/** @type {number} */ i) => nodes[i]?.nodeType === 1;
    const right = nodes.findIndex((_, i) => i > vowels[1] && pressed(i));
    const middle = nodes.some((_, i) => i >= vowels[0] && i <= vowels[1] && pressed(i));
    outline.replaceChildren(...nodes.flatMap((node, i) => pressed(i) ? (i === right && !middle ? ["-", node] : [node]) : []));
    return outline;
}

/** @param {TapeRow} row @param {{showWord?: boolean, document?: Document}} [options] */
export function createTapeRow(row, { showWord = true, document = globalThis.document } = {}) {
    const line = document.createElement("div"); line.className = "paper-tape-line";
    for (const [flag, name] of /** @type {[boolean | undefined, string][]} */ ([[row.isMiss, "is-miss"], [row.isPartial, "is-partial-miss"],
        [row.isUndo, "is-undo"], [row.isUndone, "is-undone"], [!!row.note, "is-command"], [!!row.joined, "is-joined"],
        [row.skip, "is-skip"]])) if (flag) line.classList.add(name);
    line.append(renderTapeOutline(row.outline, row.expected || "", !!row.isMiss, document));
    const word = showWord && createTapeWord(row, document);
    if (word) line.append(word);
    return line;
}

/** The word column shared by the live and result tapes: the stroke's own text (italic when it joins a
 * neighbour), then short tags; null when there is nothing to show.
 * @param {TapeRow} row @param {Document} [document] */
export function createTapeWord(row, document = globalThis.document) {
    const text = row.word?.trim() ? row.word : "", tags = row.tags || [];
    if (!text && !row.note && !tags.length) return null;
    const word = document.createElement("span"); word.className = "paper-tape-word";
    // A command shows what it does; a word that later merged keeps its own text.
    if (row.note) {
        const note = document.createElement("span"); note.className = "tape-note"; note.textContent = row.note; word.append(note);
    } else {
        // A word part that joins a neighbour ({^ing}, {re^}) is set in italic, not marked with ^.
        if (text && row.attach) {
            const part = document.createElement("span"); part.className = `tape-attached is-${row.attach}`; part.textContent = text; word.append(part);
        } else word.append(text);
        // Tags say what the entry does beyond its text: dim beside a word, plain on their own.
        word.classList.toggle("is-command-only", !text && tags.length > 0);
        for (const label of tags) {
            const tag = document.createElement("span"); tag.className = "tape-tag"; tag.textContent = label; word.append(tag);
        }
    }
    if (row.skip) {
        const tag = document.createElement("span"); tag.className = "tape-skip"; tag.textContent = "skip"; word.append(tag);
    }
    word.title = [[row.note || text, ...tags].filter(Boolean).join(" "), row.joined && `→ ${row.joined}`, row.skip && "skipped", row.title]
        .filter(Boolean).join("\n");
    return word;
}

