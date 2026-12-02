import { compareQwertyText } from "../../keyboard/qwerty/match.js";
import { helperCharacters } from "../../steno/text.js";

// Simple steno: Plover with no raw stroke link types its translations into the
// field itself. Words line up by position, as QWERTY's do, but nothing is
// refused (Plover has already written it), and Plover's spacing is read
// loosely: leading, doubled and trailing spaces only separate words.
//
// Plover rewrites recent text (a multi-stroke word shows "RAOEPB car" before
// "reincarnation"), so a word is not judged while it may still change. A word
// settles once a later word is written exactly right: that word anchors every
// word before it. A finished target settles all of them. Unsettled words are
// pending: their cells carry `pending`, nothing marks them wrong, and their
// skips are not reported. `settled_end` is the source offset settled so far.
export function compareStenoText(source, output, mode = "strict") {
    const target = Array.isArray(source) ? source : helperCharacters(source);
    const input = Array.isArray(output) ? output : helperCharacters(output);
    // kept[n]: the input index of folded character n; one past the end last.
    const kept = [], folded = [];
    input.forEach((char, at) => {
        const space = /\s/u.test(char);
        if (space && (!folded.length || folded.at(-1) === " ")) return;
        kept.push(at); folded.push(space ? " " : char);
    });
    kept.push(input.length);
    const base = compareQwertyText(target, folded, mode, true);
    const at = index => kept[Math.min(index, kept.length - 1)];
    const clean = Array(input.length).fill(true), inputToSource = Array(input.length + 1).fill(0);
    base.clean.forEach((value, n) => { clean[kept[n]] = value; });
    // A dropped space belongs to the folded character after it.
    for (let i = input.length, n = folded.length; i >= 0; i--) {
        while (n > 0 && kept[n - 1] >= i) n--;
        inputToSource[i] = base.inputToSource[n] ?? base.inputToSource.at(-1);
    }
    const cells = base.cells.map(cell => cell && { ...cell, input_start: at(cell.input_start), input_end: at(cell.input_end) });
    const skipped = base.skipped.map(skip => ({ ...skip, input_start: at(skip.input_start), input_end: at(skip.input_end) }));
    let settled = base.complete ? target.length : 0;
    if (!base.complete) for (let start = 0; start < target.length;) {
        while (start < target.length && /\s/u.test(target[start])) start++;
        let end = start;
        while (end < target.length && !/\s/u.test(target[end])) end++;
        if (end > start && cells.slice(start, end).every(cell => cell?.state === "correct") && cells.length >= end && !cells[end - 1].extra) settled = start;
        start = end;
    }
    for (let index = settled; index < cells.length; index++) if (cells[index]) cells[index].pending = true;
    return { ...base, input, cells, clean, inputToSource, blocked: false,
        sourceToInput: base.sourceToInput.map(index => at(index)),
        skipped: skipped.filter(skip => skip.start < settled), skip_pending: [], settled_end: settled,
        extras: base.extras.filter(extra => extra.at <= settled) };
}
