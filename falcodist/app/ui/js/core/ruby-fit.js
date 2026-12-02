// Ruby space below zero, shared by Book and Practice. Lines and Ruby come in boxes
// with empty bands: over the letters, under the descenders and inside Ruby's own
// box. Tightening spends those bands, the one above Ruby and the one on its word
// in the same proportion, and never the ink, so the tightest value still fits.
// The hosts measure their lines and place Ruby; this only says how far it can go.

// Left between two inks. Text paints on whole pixels: the line above and Ruby
// can each round half a pixel toward the other; Ruby and its word round together.
const MARGIN_ABOVE = 1, MARGIN = .5;
// Every key a stroke can show, and the letters a command's note can hang down.
const KEYS = "#*-/0123456789STKPWHRAOEUFBLGDZ";
const NOTE = "gjpqy";
// What any line may hold, besides the text the host passes.
const TALL = "bdfhklijt", DEEP = "gjpqy";

let canvas = null;
const measured = new Map();

function metrics(font, text) {
    const key = `${font}\n${text}`;
    if (measured.has(key)) return measured.get(key);
    canvas ||= document.createElement("canvas").getContext("2d");
    canvas.font = font;
    const m = canvas.measureText(text);
    const value = { ascent: m.fontBoundingBoxAscent, descent: m.fontBoundingBoxDescent,
        up: m.actualBoundingBoxAscent, down: m.actualBoundingBoxDescent };
    if (measured.size >= 1024) measured.clear();
    measured.set(key, value);
    return value;
}

const fontOf = style => `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
// Text thickness is a stroke centred on the outline: half of it is outside.
const outside = style => (parseFloat(style.webkitTextStrokeWidth) || 0) / 2;

/** The empty band between the top of a text's box and its tallest ink. */
export function emptyOverText(style, text = "") {
    const m = metrics(fontOf(style), TALL + [...new Set(text)].sort().join(""));
    return m.ascent - m.up - outside(style);
}

/** The empty band between a text's deepest ink and the bottom of its box. */
export function emptyUnderText(style, text = "") {
    const m = metrics(fontOf(style), DEEP + [...new Set(text)].sort().join(""));
    return m.descent - m.down - outside(style);
}

/** How far Ruby space below zero really goes.
 * size, family: Ruby's font. above, word: the empty bands of the two lines.
 * clear: the gap kept between the line above and Ruby's box at zero.
 * tighten: px less room between the lines. drop: px Ruby moves down onto its word.
 * inset: where a cursor may start, from the top of the word's box. */
export function fitRuby({ space, size, family, above, word, clear }) {
    if (space >= 0) return { tighten: 0, drop: 0, inset: 0 };
    const keys = metrics(`700 ${size}px ${family}`, KEYS);
    const note = metrics(`500 ${size * .75}px ${family}`, NOTE);
    const height = size * 1.2; // Both Ruby hosts use line-height 1.2; a note is centred in it.
    const baseline = m => (height - m.ascent - m.descent) / 2 + m.ascent;
    const top = baseline(keys) - keys.up;
    const bottom = height - Math.max(baseline(keys) + keys.down, baseline(note) + note.down);
    const overRuby = Math.max(0, clear + top + above - MARGIN_ABOVE);
    const underRuby = Math.max(0, bottom + word - MARGIN);
    const free = overRuby + underRuby;
    const tighten = Math.min(-space, free);
    const drop = free ? tighten * underRuby / free : 0;
    return { tighten, drop, inset: drop ? drop - bottom + MARGIN : 0 };
}
