import { characterSegments } from "./book-typing-run.js";

const ANNOTATIONS = "rt, rp, [data-book-annotation]";
const WRAP_BLOCKS = "p, h1, h2, h3, h4, h5, h6, .book-heading";

// Read without decorating the live chapter or changing the reader's unit IDs.
// Reuse typing's exact text mapping, including its existing annotation rules.
export function readBookChunkUnits(root) {
    return [...root.querySelectorAll("[data-falco-unit]")].map((unit, index) => {
        if (unit.dataset.falcoUnit !== String(index)) throw new Error("Reader chunk mapping is unavailable.");
        const kind = unit.dataset.bookKind;
        // Cloning a unit alone detaches it from annotation ancestors.
        const text = kind === "image" || kind === "scene" || unit.closest(ANNOTATIONS) ? "" :
            decorateBookText(unit.cloneNode(true)).spans.map(span => span.textContent).join("");
        return { index, kind, text };
    });
}

// A paragraph wrap: this unit and the text before it sit in different paragraph
// or heading blocks, with no image or scene between them. An annotation-only or
// empty unit is not typed, so it does not separate them. `previousKind` is the
// unit typed before this page; a page's first unit has only that to go on.
export function isBookParagraphWrap(root, index, previousKind) {
    const units = [...root.querySelectorAll("[data-falco-unit]")];
    const textual = unit => ["text", "heading"].includes(unit?.dataset.bookKind);
    if (!textual(units[index])) return false;
    let at = index - 1;
    while (at >= 0 && textual(units[at]) && (units[at].closest(ANNOTATIONS) || !units[at].textContent.trim())) at--;
    if (at < 0) return ["text", "heading"].includes(previousKind) && !!units[index].closest(WRAP_BLOCKS);
    if (!textual(units[at])) return false;
    const block = units[index].closest(WRAP_BLOCKS), previous = units[at].closest(WRAP_BLOCKS);
    return !!block && !!previous && block !== previous;
}

// This unit and the one before it are sentences of one source block, which may be
// a block FalcoType doesn't keep (a div, say), so the Reader's own block id comes first.
export function isBookSameParagraph(root, index) {
    const units = [...root.querySelectorAll("[data-falco-unit]")];
    const block = unit => unit?.dataset.bookBlock || unit?.closest(WRAP_BLOCKS);
    return !!block(units[index]) && block(units[index]) === block(units[index - 1]);
}

export function decorateBookText(unit) {
    if (unit.closest(ANNOTATIONS)) return { spans: [], annotationOnly: true };
    const excluded = `${ANNOTATIONS}, img`;
    const annotationOnly = !!unit.querySelector(ANNOTATIONS);
    unit.querySelectorAll("br").forEach(node => node.replaceWith(document.createTextNode(" ")));
    const walker = document.createTreeWalker(unit, NodeFilter.SHOW_TEXT, {
        acceptNode: node => node.parentElement.closest(excluded) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const spans = [];
    let lastSpace = true;
    const parts = nodes.map(node => ({ node, text: node.textContent.replace(/[\u200B-\u200D\uFEFF]/g, ""), fragment: document.createDocumentFragment() }));
    let owner = 0, nextOffset = parts[0]?.text.length || 0;
    for (const segment of characterSegments(parts.map(part => part.text).join(""))) {
        while (owner + 1 < parts.length && segment.index >= nextOffset) nextOffset += parts[++owner].text.length;
        const char = segment.segment.normalize("NFC");
        const space = /^\s+$/u.test(char);
        if (space && lastSpace) continue;
        const span = document.createElement("span");
        span.className = "book-typing-char";
        span.textContent = space ? " " : char;
        spans.push(span); parts[owner].fragment.append(span); lastSpace = space;
    }
    for (const { node, fragment } of parts) node.replaceWith(fragment);
    if (spans.at(-1)?.textContent === " ") spans.pop().remove();
    return { spans, annotationOnly: annotationOnly && spans.length === 0 };
}
