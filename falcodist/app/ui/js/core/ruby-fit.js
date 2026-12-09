// Ink-aware Ruby auto-fit algorithm, shared by Book and Practice.
// Instead of pushing lines apart to make room for CSS font boxes, this measures
// the actual ink window between the line above and the current word, keeps Ruby
// anchored cleanly above its own word across every font, gently scales Ruby down
// if a line is genuinely cramped, and clamps vertical offset so Ruby never
// overlaps either line. Book may still request an emergency spacer if even the
// minimum readable Ruby size cannot fit (e.g. stacked on native EPUB <ruby>).

// Minimum ink-to-ink margins. Text paints on whole pixels: the line above and
// Ruby can each round half a pixel toward the other; Ruby and its word round together.
const MARGIN_ABOVE = 1, MARGIN_BELOW = .5;
// Natural ink gap above the word's ascenders at Ruby space = 0.
const BASE_BELOW_EM = .14, BASE_BELOW_MIN = 3;
// Default Ruby size relative to word font size, plus auto-scale floor.
const RUBY_SCALE = .85, MIN_SCALE = .55, MIN_RUBY_PX = 10;
const RUBY_LINE_HEIGHT = 1.2;
// Uppercase steno letters only: excludes oldstyle numerals (Georgia 3,4,5,7,9)
// and '/' whose descenders would otherwise inflate measured key height by ~35%.
const KEYS = "STKPWHRAOEUFBLGDZ";
const NOTE = "gjpqy";
// What any line may hold, besides the text the host passes.
const TALL = "bdfhklijt", DEEP = "gjpqy";

let canvas = null;
const measured = new Map();

function metrics(font, text, measure = null) {
    if (measure) return measure(font, text);
    const key = `${font}\n${text}`;
    if (measured.has(key)) return measured.get(key);
    canvas ||= globalThis.document?.createElement?.("canvas")?.getContext?.("2d") || null;
    if (!canvas) {
        // Headless/mock DOM without 2D canvas: fall back to typical font proportions.
        const size = parseFloat(/([\d.]+)px/.exec(font)?.[1]) || 26;
        return { ascent: size * .9, descent: size * .24, up: size * .72, down: /[gjpqy]/u.test(text) ? size * .21 : 0 };
    }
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
export function emptyOverText(style, text = "", measure = null) {
    const m = metrics(fontOf(style), TALL + [...new Set(text)].sort().join(""), measure);
    return m.ascent - m.up - outside(style);
}

/** The empty band between a text's deepest ink and the bottom of its box. */
export function emptyUnderText(style, text = "", measure = null) {
    const m = metrics(fontOf(style), DEEP + [...new Set(text)].sort().join(""), measure);
    return m.descent - m.down - outside(style);
}

function measureRuby(size, family, hasNotes, measure = null) {
    const height = size * RUBY_LINE_HEIGHT;
    const keys = metrics(`700 ${size}px ${family}`, KEYS, measure);
    const baseline = m => (height - m.ascent - m.descent) / 2 + m.ascent;
    const top = baseline(keys) - keys.up;
    let inkBottom = baseline(keys) + keys.down;
    if (hasNotes) {
        const note = metrics(`500 ${size * .75}px ${family}`, NOTE, measure);
        inkBottom = Math.max(inkBottom, baseline(note) + note.down);
    }
    const bottom = height - inkBottom;
    const ink = Math.max(1, height - top - bottom);
    return { size, height, top, bottom, ink };
}

/** Fit Ruby into the real ink gap between the line above and the current word.
 * space: user's ruby_gap (-24..24 px), acting as a safe vertical offset clamped
 *   within the non-overlapping ink window.
 * wordSize: base word font size in px. family: Ruby's font family.
 * boxGap: px between the line above's box bottom and this word's box top (or native <rt> top).
 * above, word: empty ink bands of the line above (bottom) and this word (top).
 * hasLineAbove: false when nothing sits above the typing line.
 * hasNotes: true in Book (command notes can have descenders); false in Practice.
 * allowReserve: if true (Book), returns minimal emergency `room` only when even
 *   the minimum readable Ruby size cannot fit with safe margins.
 * measure: optional `(font, text) => { ascent, descent, up, down }` for tests.
 * Returns { size, height, room, drop, inset, commandRoom }. */
export function fitRuby({
    space = 0,
    wordSize,
    family,
    boxGap = Infinity,
    above = 0,
    word = 0,
    hasLineAbove = true,
    hasNotes = false,
    allowReserve = false,
    measure = null,
}) {
    const baseWordSize = wordSize > 0 && Number.isFinite(wordSize) ? wordSize : 26;
    const offset = Number.isFinite(space) ? space : 0;
    const fullSize = baseWordSize * RUBY_SCALE;
    const minSize = Math.min(fullSize, Math.max(MIN_RUBY_PX, baseWordSize * MIN_SCALE));
    const availableInkGap = Number.isFinite(boxGap) ? boxGap + (hasLineAbove ? above : 0) + word : Infinity;

    let ruby = measureRuby(fullSize, family, hasNotes, measure);
    const minMargins = MARGIN_ABOVE + MARGIN_BELOW;
    // Keep full 0.85em whenever there is comfortable room; only auto-scale down on cramped lines.
    const scaleThreshold = Math.max(minMargins + 1.5, baseWordSize * .12);
    if (availableInkGap < ruby.ink + scaleThreshold) {
        const budget = Math.max(1, availableInkGap - scaleThreshold);
        const scaled = Math.max(minSize, Math.min(fullSize, fullSize * (budget / ruby.ink)));
        if (scaled < fullSize - .25) ruby = measureRuby(scaled, family, hasNotes, measure);
    }

    const spare = availableInkGap - ruby.ink;
    const room = allowReserve && Number.isFinite(spare) ? Math.max(0, minMargins - spare) : 0;
    const effectiveSpare = Number.isFinite(spare) ? spare + room : Infinity;

    // Anchor closer to the word than to the line above so Ruby visually belongs to its word.
    const baseBelow = Math.max(BASE_BELOW_MIN, baseWordSize * BASE_BELOW_EM);
    const autoBelow = Number.isFinite(effectiveSpare)
        ? Math.max(MARGIN_BELOW, Math.min(baseBelow, Math.max(MARGIN_BELOW, effectiveSpare * .42)))
        : baseBelow;
    const maxBelow = Number.isFinite(effectiveSpare)
        ? Math.max(MARGIN_BELOW, effectiveSpare - MARGIN_ABOVE)
        : baseBelow + 24;
    const belowGap = Math.max(MARGIN_BELOW, Math.min(maxBelow, autoBelow + offset));

    const drop = word + ruby.bottom - belowGap;
    const inset = Math.max(0, drop - ruby.bottom + MARGIN_BELOW);
    const aboveGap = Number.isFinite(effectiveSpare) ? effectiveSpare - belowGap : ruby.height;
    const commandRoom = Math.max(0, aboveGap - MARGIN_ABOVE);
    return { size: ruby.size, height: ruby.height, room, drop, inset, commandRoom };
}

// Multi-stroke Ruby horizontal placement: stay centered over the word until its
// right edge would pass 25% of the next word on the same line (or the word's own
// right edge at line end), then smoothly stop expanding rightward so prior strokes
// trail left over already-typed words instead of covering words ahead.
const NEXT_WORD_OVERHANG = .25;

/** Horizontal shift (px, <= 0) from centered placement over the current word. */
export function alignRubyX({
    wordLeft,
    wordRight,
    rubyWidth,
    nextLeft = null,
    nextRight = null,
    minLeft = -Infinity,
    multiStroke = false,
}) {
    if (!multiStroke || !(rubyWidth > 0) || !Number.isFinite(wordLeft) || !Number.isFinite(wordRight)) return 0;
    const center = (wordLeft + wordRight) / 2;
    const centeredRight = center + rubyWidth / 2;
    const hasNext = Number.isFinite(nextLeft) && Number.isFinite(nextRight) && nextRight > nextLeft;
    const maxRight = hasNext ? nextLeft + (nextRight - nextLeft) * NEXT_WORD_OVERHANG : wordRight;
    if (centeredRight <= maxRight) return 0;
    const desiredShift = maxRight - centeredRight;
    const minShift = Number.isFinite(minLeft) ? Math.min(0, minLeft - (center - rubyWidth / 2)) : -Infinity;
    return Math.max(minShift, desiredShift);
}
