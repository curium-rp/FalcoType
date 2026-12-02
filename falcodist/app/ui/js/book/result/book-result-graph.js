// Book's session graph: the shared view (graph/session-graph.js) with Book's
// own readout, a steno error's outline against the expected one, or the
// QWERTY text typed, and the event's outline otherwise.
import { SessionGraph } from "../../graph/session-graph.js";
import { renderCompactOutline } from "../../steno/tape.js";

function describeBook(item, text, line) {
    const { error } = item;
    if (error) {
        if (error.word) text(error.word, "session-graph-word");
        if (error.source === "steno" && error.actual) {
            const outline = renderCompactOutline(error.actual, error.expected, true);
            outline.classList.toggle("is-partial-miss", !!error.isPartial); line.append(outline);
            if (error.expected) text(`→ ${error.expected}`, "session-graph-muted");
        } else if (error.source !== "steno") text(`Typed: ${error.actual}`);
        if (error.output && error.output.trim() !== error.word) text(error.output, "session-graph-muted");
    } else if (item.event?.type === "stroke") text(item.event.detail.outline || "Captured stroke", "session-graph-muted");
}

export class BookResultGraph extends SessionGraph {
    constructor(host, callbacks) { super(host, { ...callbacks, surface: "theme", closable: true, describe: describeBook }); }
}
