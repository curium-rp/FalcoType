// DEBUG only. Turns Book's paragraph Helper lookup (controller.debugHelperDump) into
// readable text: each sentence, then each word with every outline the Helper saw.

const RANKS = [["command", "cmd"], ["composition", "comp"], ["case", "case"], ["guidance", "guide"], ["formatting", "fmt"], ["punctuation", "punct"], ["fold", "fold"]];

function details(path) {
    const parts = [...path.notes];
    if (path.parts.length > 1) parts.push(path.parts.join(" + "));
    if (path.phrase) parts.push(`phrase "${path.phrase}"`);
    if (path.direct) parts.push("direct");
    if (path.passing) parts.push("passing");
    const ranks = RANKS.filter(([key]) => path.ranks?.[key]).map(([key, label]) => `${label} ${path.ranks[key]}`);
    if (ranks.length) parts.push(ranks.join(" "));
    return parts.join(" · ");
}

export function helperDumpText(dump, savedAt = new Date().toISOString()) {
    const lines = [`Helper dump · ${dump.theory || "?"} · Outline ${dump.outline_preference === "long" ? "Long" : "Short"} · ` +
        `Phrase ${dump.phrase_mode === "prefer" ? "Prefer" : "Auto"} · Auto Enter ${dump.auto_enter ? "on" : "off"} · Punctuation ${dump.punctuation || "strict"}`,
        savedAt,
        "Each word is looked up as the live Helper asks for it when you follow its hints: the book's text before it, and the",
        "format the previous word's hint leaves (a capital after \".\"). The first sentence starts with nothing pending, like a run.",
        "board: the hint, the words the board lists, and other commands its hover names. * marks the hint; the other outlines follow in its order.",
        "blocked: outlines the board hides, with the reason they can't type the word here.", ""];
    if (!dump.available) return [...lines, `Not available: ${dump.reason || "unknown"}`, ""].join("\n");
    for (const unit of dump.units) {
        lines.push(`== ${unit.current ? "▶ " : ""}${unit.text}`, "");
        for (const word of unit.words) {
            lines.push(word.pending ? `${word.marked}   (${word.pending} pending)` : word.marked);
            const outlines = word.candidates.map(path => path.outline);
            // Outlines are separated by ";" since one ending's strokes read "EUPB/TKAEUT/-Z, -S".
            lines.push(`${word.text}: ${word.outlines.join("; ") || `(none: ${word.reason || "no verified path"})`}${word.limited ? " · search limited" : ""}`);
            if (word.board) lines.push(`  board: ${word.board.hint}` +
                (word.board.words.length ? ` · words ${word.board.words.join("; ")}` : "") +
                (word.board.commands.length ? ` · hover also works ${word.board.commands.join(", ")}` : "") +
                (word.board.endings?.length ? ` · hover also works ${word.board.endings.join(", ")}` : "") +
                (word.board.fold ? ` · hover folded ${word.board.fold}` : ""));
            const width = Math.min(28, Math.max(0, ...outlines.map(outline => outline.length)));
            word.candidates.forEach((path, index) => {
                const extra = details(path);
                lines.push(`  ${index ? " " : "*"} ${path.outline.padEnd(width)}  ${JSON.stringify(path.text ?? "")}${extra ? `  ${extra}` : ""}`);
            });
            if (word.blocked.length) lines.push(`  blocked: ${word.blocked.map(row => `${row.outline} (${row.reason})`).join(", ")}`);
            lines.push("");
        }
    }
    return lines.join("\n");
}
