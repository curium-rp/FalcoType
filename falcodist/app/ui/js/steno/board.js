import { renderStrokeDiagrams, strokeParts, boardShellSignature, applyStrokeHighlights } from "./diagram.js";
import { resolveBoardHighlight, shouldShowIdleBoard } from "./key-highlights.js";
import { formatSpacedStroke, strokeColIndices, handParts, LEFT_COLS, VOWEL_COLS, RIGHT_COLS, looksLikeOutline } from "./stroke.js";
import { emilyStrokeNote } from "./lesson-outlines.js";

const OPERATIONS = {
    attachment: "attachment", attach: "attach next", glue: "glue", suffix: "suffix",
    case: "next-text case", "sentence-case": "sentence case", newline: "newline", "carry-case": "carry case",
    "retro-case": "retro case", "retro-space": "retro spacing", undo: "Undo",
};
const CASE_INSTRUCTIONS = {
    next: { cap: "Capitalize the next first letter.", lower: "Lowercase the next first letter.", upper: "Uppercase the next word." },
    previous: { cap: "Capitalize the previous first letter.", lower: "Lowercase the previous first letter.", upper: "Uppercase the previous word." },
};

/** Label and hover text for a HelperResolver path step (shared by Book and Practice English-steno). */
export function describeHelperBoardStep(selected, { step = 0, word = "", choices = null, candidates = [], guidance = false } = {}) {
    if (!selected) return { label: word, hover: "" };
    const commandStep = step < (selected.leading_steps || 0);
    const mark = !commandStep && selected.step_marks?.[step];
    const label = commandStep ? selected.step_names?.[step] || selected.step_notes?.[step] || "Command" : mark ? mark.label : word;
    const command = selected.case_command;
    const currentCommand = command && step >= command.step && step < command.step + command.length;
    const stepNote = selected.step_notes?.[step];
    const stepName = selected.step_names?.[step] || stepNote;
    const stroke = selected.steps?.[step] || "";
    const info = stepNote ? [`${stroke}: ${stepName}`] : mark ? [`${stroke}: ${mark.full}`] : (selected.step_operations?.[step] || selected.required_operations || []).filter(op => op !== "text" &&
        !(command && ["case", "retro-case"].includes(op))).map(op => OPERATIONS[op] || op);
    if (currentCommand) {
        if (!stepNote) info.push(`${stroke}: ${CASE_INSTRUCTIONS[command.kind][command.mode]}`);
        if (command.kind === "next" && command.mode === "lower" && command.pending === "cap") info.push("Replaces pending capitalization.");
    }
    if (commandStep && choices?.commands?.length)
        info.push(`Also works: ${choices.commands.map(row => row.note ? `${row.label} (${row.note})` : row.label).join(", ")}`);
    const endingLength = selected.ending ? selected.ending.outline.split("/").length : 0;
    const endingStart = selected.ending ? selected.steps.length - (selected.ending.tail ? selected.ending.tail.split("/").length : 0) - endingLength : -1;
    if (selected.ending && step >= endingStart && step < endingStart + endingLength && choices?.endings?.length) info.push(`Also works: ${choices.endings.join(", ")}`);
    if (step === endingStart - 1 && choices?.fold) info.push(`Also works folded: ${choices.fold}`);
    if ((commandStep || step === 0) && choices?.repairs?.length)
        info.push(`Or fix it after: ${choices.repairs.map(row => row.label).join("; ")}`);
    const stepOps = selected.step_operations?.[step] || [];
    const retroStep = stepOps.includes("retro-space") || stepOps.includes("retro-case") || selected.case_command?.kind === "previous" && step >= selected.case_command.step;
    if (retroStep || selected.repair_rank && step === selected.steps.length - 1) {
        const forward = candidates.find(path => !path.repair_rank && path.span?.end === selected.span?.end && path.leading_steps);
        if (forward) info.push(`Next time, ${forward.steps.slice(0, forward.leading_steps).join("/")} before the word does it in one stroke.`);
    }
    if (selected.emily && !guidance) {
        const note = emilyStrokeNote(stroke);
        if (note) info.push(note);
    }
    if (selected.phrasing && !guidance && !commandStep) info.push("Phrasing brief");
    return { label, hover: info.join(" · ") };
}

/** Place the current word / command label on the board (empty number-bar row,
 *  above the board when # is shown or on Text/QWERTY, below alternatives, or off). */
export function syncBoardLabel(tip, { topEl = null, belowEl = null, label = "", position = "off", muted = false, document = tip?.ownerDocument || globalThis.document } = {}) {
    const svg = tip?.querySelector?.("svg.steno-diagram-svg") || null;
    if (svg) for (const old of svg.querySelectorAll(".steno-board-word")) old.remove();
    const text = String(label || "");
    const show = !!text && (position === "top" || position === "below");
    if (topEl) topEl.classList.toggle("is-status", show && position === "top" && muted);
    if (!show) {
        if (topEl) { topEl.textContent = ""; topEl.hidden = true; }
        if (belowEl) { belowEl.textContent = ""; belowEl.hidden = true; }
        return;
    }
    if (position === "below") {
        if (topEl) { topEl.textContent = ""; topEl.hidden = true; }
        if (belowEl) { belowEl.textContent = text; belowEl.hidden = false; }
        return;
    }
    // On top: when the Steno SVG's # number bar is hidden, tuck the label into
    // that reserved empty row; when # is shown (or on Text / QWERTY), render it
    // cleanly above the board so # stays visible and never collides with lit keys.
    const hasNumberBar = !!svg?.querySelector('[data-key-id="numberBar"]');
    const reserved = svg && !hasNumberBar ? svg.getAttribute("data-number-bar-row")?.split(" ").map(Number) : null;
    if (reserved && Number.isFinite(reserved[0]) && Number.isFinite(reserved[1])) {
        const [y, height] = reserved;
        const viewWidth = svg.viewBox?.baseVal?.width || Number(svg.getAttribute("viewBox")?.split(/\s+/)[2]) || 215;
        const right = Math.max(8, viewWidth - 2);
        const node = document.createElementNS("http://www.w3.org/2000/svg", "text");
        node.classList.add("steno-board-word", "book-helper-word");
        if (muted) node.classList.add("is-status");
        node.textContent = text;
        node.setAttribute("x", String(right / 2));
        node.setAttribute("y", String(y + height / 2));
        node.setAttribute("text-anchor", "middle");
        node.setAttribute("dominant-baseline", "central");
        node.setAttribute("fill", muted ? "var(--text-muted, #a1a1aa)" : "var(--text-content)");
        node.style.fontSize = `${height * 0.65}px`;
        const layer = svg.querySelector(":scope > g") || svg;
        layer.append(node);
        if (typeof node.getComputedTextLength === "function" && node.getComputedTextLength() > right - 8) {
            node.setAttribute("textLength", String(right - 8));
            node.setAttribute("lengthAdjust", "spacingAndGlyphs");
        }
        if (topEl) { topEl.textContent = ""; topEl.hidden = true; topEl.classList.remove("is-status"); }
        if (belowEl) { belowEl.textContent = ""; belowEl.hidden = true; }
        return;
    }
    if (topEl) { topEl.textContent = text; topEl.hidden = false; }
    if (belowEl) { belowEl.textContent = ""; belowEl.hidden = true; }
}

/** Sync the stroke hover tooltip on the board container, label elements, and SVG <title>. */
export function syncBoardHover(tip, elements = [], text = "", document = tip?.ownerDocument || globalThis.document) {
    const hoverText = String(text || "");
    for (const element of [tip, ...elements].filter(Boolean)) {
        if (hoverText) element.title = hoverText;
        else if (typeof element.removeAttribute === "function") element.removeAttribute("title");
    }
    const svg = tip?.querySelector?.("svg") || null;
    if (!svg || typeof svg.querySelector !== "function") return;
    let tooltip = svg.querySelector(":scope > title.steno-board-hover");
    if (!hoverText) { tooltip?.remove(); return; }
    if (!tooltip) {
        tooltip = document.createElementNS("http://www.w3.org/2000/svg", "title");
        tooltip.classList.add("steno-board-hover", "book-helper-hover");
        svg.prepend(tooltip);
    }
    tooltip.textContent = hoverText;
}

// Pinned SVG board shells keyed by their host container, so stroke/idle updates
// only toggle highlight classes instead of tearing down and rebuilding the SVG.
const pinnedShells = new WeakMap();

/** Mount the board SVG shell once per geometry/layout, then patch key highlights in place. */
export function syncDiagramSvg(host, outline, diagramSize = 1, options = {}) {
    if (!host) return null;
    const shellSig = boardShellSignature(diagramSize, options);
    const pinned = pinnedShells.get(host);
    if (pinned && pinned.shellSig === shellSig && pinned.svg && host.contains?.(pinned.svg) && typeof pinned.svg.querySelectorAll === "function") {
        applyStrokeHighlights(pinned.svg, outline, options);
        return pinned.svg;
    }
    const doc = options.document || host.ownerDocument || globalThis.document;
    const holder = doc.createElement("div");
    holder.innerHTML = renderStrokeDiagrams(outline, diagramSize, options);
    const svg = holder.firstElementChild;
    if (!svg) {
        pinnedShells.delete(host);
        host.replaceChildren();
        return null;
    }
    host.replaceChildren(svg);
    pinnedShells.set(host, { shellSig, svg });
    return svg;
}

function formatDiffSpacedStroke(expectedStroke, actualStroke) {
    const expectedCols = strokeColIndices(expectedStroke);
    const hands = handParts(actualStroke);
    const wrap = (colIndex, ch) => {
        if (colIndex != null && !expectedCols.has(colIndex)) {
            return `<span class="steno-text-wrong">${ch}</span>`;
        }
        return ch;
    };

    const bits = [];
    if (hands.number) bits.push(wrap(0, "#"));
    if (hands.left) {
        bits.push(Array.from(hands.left, (ch) => wrap(LEFT_COLS[ch], ch)).join(""));
    }
    if (hands.vowel) {
        bits.push(Array.from(hands.vowel, (ch) => wrap(VOWEL_COLS[ch], ch)).join(""));
    }
    if (hands.right) {
        const rightChars = Array.from(hands.right, (ch) => wrap(RIGHT_COLS[ch], ch)).join("");
        bits.push(`-${rightChars}`);
    }
    return bits.join(" ");
}

// An outline written compact (KPHRAOEUT, KP-PL), strokes split by a slash.
// The vowels are their own span, tinted by CSS, so the hands read apart
// without spaces. The first `typed` strokes are dimmed: already typed. A part
// that isn't strokes ("-S, -Z" of an ending bundle) stays as written.
function fillOutlineLabel(pill, label, document, typed = 0) {
    strokeParts(label).forEach((stroke, index) => {
        if (index) {
            const sep = document.createElement("span");
            sep.className = "steno-alt-sep";
            sep.textContent = "/";
            pill.append(sep);
        }
        const part = document.createElement("span");
        part.className = index < typed ? "steno-alt-stroke is-typed" : "steno-alt-stroke";
        if (looksLikeOutline(stroke)) {
            const hands = handParts(stroke);
            const add = (text, className) => {
                if (!text) return;
                const span = document.createElement("span");
                if (className) span.className = className;
                span.textContent = text;
                part.append(span);
            };
            add(hands.number ? "#" : "");
            add(hands.left);
            add(hands.vowel, "steno-alt-vowel");
            // The dash only marks the right hand where no vowel does.
            add(hands.right && (hands.vowel ? hands.right : `-${hands.right}`));
        } else part.textContent = stroke;
        pill.append(part);
    });
}

// alts: outlines, or { outline, label, group?, typed?, current?, brief?, tag? } from
// alternativeParts: label is what shows (a word's strokes, one part of it, a
// root with its ending's strokes), outline what a pick chooses. Items with a
// group (Show all) sit under the part's name; current marks the hint's own;
// brief marks a phrase brief with its border (the list's data-phrase-mode dims
// it under Auto, bolds it under Prefer: CSS); writes names its words in the hover.
function fillAltPills(list, alts, fingerspelled, onPick, document, blocked = []) {
    if (!list) return;
    const scroll = list.scrollTop;
    list.replaceChildren();
    if (fingerspelled) {
        const pill = document.createElement("span");
        pill.className = "steno-alt-pill is-note";
        pill.textContent = "fingerspelled";
        list.append(pill);
    }
    // Text mode reads the list as a sentence, "or KPHREUT TKPWO/-G"; the
    // chips under a diagram need no word, so CSS shows it only for text.
    if ((alts || []).some(item => typeof item === "string" || !item.group) || blocked.length) {
        const or = document.createElement("span");
        or.className = "steno-alt-or";
        or.textContent = "or";
        or.setAttribute("aria-hidden", "true");
        list.append(or);
    }
    let host = list, groupName = null;
    (alts || []).forEach((item) => {
        const alt = typeof item === "string" ? item : item.outline;
        const label = typeof item === "string" ? item : item.label ?? item.outline;
        const group = typeof item === "string" ? null : item.group ?? null;
        if (group !== groupName) {
            groupName = group;
            host = list;
            if (group) {
                host = document.createElement("span");
                host.className = "steno-alt-group";
                const name = document.createElement("span");
                name.className = "steno-alt-part";
                name.textContent = group;
                host.append(name);
                list.append(host);
            }
        }
        const current = typeof item !== "string" && !!item.current;
        const pickable = !!onPick && !current;
        const pill = document.createElement(pickable ? "button" : "span");
        pill.className = current ? "steno-alt-pill is-current" : "steno-alt-pill";
        fillOutlineLabel(pill, label, document, typeof item === "string" ? 0 : item.typed || 0);
        const brief = typeof item !== "string" && !!item.brief, writes = typeof item === "string" ? "" : item.writes || "";
        if (brief) pill.classList.add("is-brief");
        const count = strokeParts(alt).length;
        pill.title = (current ? "On the board now" : label === alt ? `${count} stroke${count === 1 ? "" : "s"}` : alt) +
            (brief ? " · Phrase brief" : "") + (writes ? ` · writes "${writes}"` : "");
        if (pickable) {
            pill.type = "button";
            pill.classList.add("is-pickable");
            pill.addEventListener("click", (event) => {
                event.preventDefault();
                event.stopPropagation();
                onPick(alt);
            });
        }
        host.append(pill);
    });
    // Outlines the dictionary holds that can't type this word here: listed, not offered.
    blocked.forEach(({ outline, note }) => {
        const pill = document.createElement("span");
        pill.className = "steno-alt-pill is-blocked";
        fillOutlineLabel(pill, outline, document);
        pill.title = note;
        list.append(pill);
    });
    list.scrollTop = scroll;
}

function fillBoard(tip, outline, options) {
    const document = options.document || tip.ownerDocument || globalThis.document;
    const parts = strokeParts(outline);
    const total = parts.length;
    const index = total ? ((Number(options.step) || 0) % total + total) % total : 0;
    const brief = parts[index] || "";
    const display = options.display || { diagram_size: 50, split_layout: false, split_distance: 0 };
    const presentation = options.presentation || "diagram";
    const showDiagram = presentation === "diagram" && looksLikeOutline(brief);
    if (presentation === "off" || (!brief && !options.plain)) {
        pinnedShells.delete(tip);
        tip.replaceChildren();
        tip.classList.add("is-empty");
        return;
    }
    const comparing = options.tone === "diff" || options.tone === "half-diff";
    const isPartialMiss = options.tone === "half-diff" || comparing && options.severity === "partial";
    if (showDiagram) {
        const diagramSize = display.diagram_size / 50;
        const diagOptions = {
            strokeIndex: index,
            split: display.split_layout,
            distance: display.split_distance * 280 / 100,
            tone: options.tone || "theme",
            severity: options.severity,
            compare: options.compare || "",
            customLayout: options.customLayout,
            keyGroups: options.keyGroups,
        };
        const shellSig = boardShellSignature(diagramSize, diagOptions);
        const pinned = pinnedShells.get(tip);
        if (pinned && pinned.shellSig === shellSig && pinned.wrap && pinned.svg && tip.contains?.(pinned.wrap) && typeof pinned.svg.querySelectorAll === "function") {
            tip.classList.remove("is-empty");
            for (const child of Array.from(tip.children)) {
                if (child !== pinned.wrap) child.remove();
            }
            pinned.wrap.classList.toggle("is-partial-miss", !!isPartialMiss);
            applyStrokeHighlights(pinned.svg, outline, diagOptions);
            return;
        }
        tip.replaceChildren();
        tip.classList.remove("is-empty");
        const wrap = document.createElement("div");
        wrap.className = "steno-board";
        if (isPartialMiss) wrap.classList.add("is-partial-miss");
        const holder = document.createElement("div");
        holder.innerHTML = renderStrokeDiagrams(outline, diagramSize, diagOptions);
        const svg = holder.firstElementChild;
        if (svg) wrap.append(svg);
        tip.append(wrap);
        pinnedShells.set(tip, { shellSig, wrap, svg });
        return;
    }
    pinnedShells.delete(tip);
    tip.replaceChildren();
    tip.classList.remove("is-empty");
    const wrap = document.createElement("div");
    wrap.className = "steno-board";
    if (isPartialMiss) wrap.classList.add("is-partial-miss");
    {
        const pre = document.createElement("div");
        pre.className = "steno-stroke-text";
        const strokeText = brief || options.plain || "";
        const formattedExpected = looksLikeOutline(strokeText) ? formatSpacedStroke(strokeText) : strokeText;

        if (comparing && options.compare) {
            pre.classList.add("is-diff");
            const compareParts = strokeParts(options.compare || "");
            const actualBrief = (compareParts.length === 1 ? compareParts[0] : compareParts[index]) || "";
            const actualIsOutline = actualBrief && looksLikeOutline(actualBrief);
            const formattedActual = actualIsOutline
                ? formatDiffSpacedStroke(brief, actualBrief)
                : actualBrief;
            if (formattedActual && formattedActual !== formattedExpected) {
                const expected = document.createElement("span"); expected.className = "steno-text-expected"; expected.textContent = formattedExpected;
                const separator = document.createElement("span"); separator.className = "steno-text-sep"; separator.textContent = "←";
                const actual = document.createElement("span"); actual.className = "steno-text-actual";
                // Only the validated outline formatter supplies this markup.
                if (actualIsOutline) actual.innerHTML = formattedActual;
                else actual.textContent = formattedActual;
                pre.append(expected, separator, actual);
            } else {
                const expected = document.createElement("span"); expected.className = "steno-text-expected";
                expected.textContent = formattedExpected; pre.append(expected);
            }
        } else {
            pre.textContent = formattedExpected;
        }
        wrap.append(pre);
    }
    tip.append(wrap);
}


export function renderReplayBoard(target, frame, step = frame?.step || 0, options = {}) {
    if (!target) return;
    const actual = frame?.stroke || frame?.actual || "";
    const actualOutline = looksLikeOutline(actual) ? actual : "";
    const expected = frame?.expected || "";
    const missed = frame?.accurate === false;
    const outline = frame?.type === "undo" ? "*" : missed && expected ? expected : actualOutline || expected;
    const partial = frame?.isPartial ?? frame?.partial ?? (missed && expected ? strokeParts(expected).length > 1 : false);
    const highlight = resolveBoardHighlight({
        outline,
        step,
        compare: missed && expected ? actualOutline : "",
        partial: !!partial,
        tone: missed ? (expected ? (partial ? "half-diff" : "diff") : "wrong") : "theme",
    });
    fillBoard(target, highlight.outline, {
        ...options,
        step: highlight.step,
        presentation: "diagram",
        tone: highlight.tone,
        compare: highlight.compare,
        severity: highlight.severity,
    });
}

// Normal drills and live Book lookup supply the same outline/step/error view.
// Explicit hosts/preferences keep their state, settings and input owners apart.
export function renderStenoBoardInto(tip, list, view, { display, customLayout, document = tip?.ownerDocument || globalThis.document, showAlternatives = true, updateBoard = true, topLabelEl = null, belowLabelEl = null, labelPosition = "off" } = {}) {
    const state = view || {};
    const clearChrome = () => {
        syncBoardLabel(tip, { topEl: topLabelEl, belowEl: belowLabelEl, label: "", position: "off", document });
        syncBoardHover(tip, [topLabelEl, belowLabelEl], "", document);
    };
    // With the board off nothing of the hint shows, the other outlines included.
    const boardOff = state.presentation === "off";
    if (list) {
        list.classList.toggle("hidden", !showAlternatives || boardOff);
        // The list wears the board's look: chips under a diagram, text under text.
        list.dataset.presentation = state.presentation === "text" ? "text" : "diagram";
    }
    if (!tip) return;
    if (state.hint) {
        pinnedShells.delete(tip);
        tip.classList.remove("is-empty");
        const btn = document.createElement("button"); btn.type = "button"; btn.className = "practice-hint-btn";
        btn.textContent = "Get a hint";
        if (state.hint_button_id) btn.id = state.hint_button_id;
        btn.addEventListener("click", () => state.onHint?.()); tip.replaceChildren(btn);
        if (list) list.replaceChildren();
        clearChrome();
        return;
    }
    // blank: the board stays up with nothing on it (no key lit, no text) while its
    // hint is on the way, so it doesn't vanish and come back. Any board status sits
    // in the top / reserved number-bar slot so the board never shifts.
    if (state.blank && !boardOff) {
        if (state.presentation === "diagram") {
            fillBoard(tip, "-", { presentation: state.presentation, display, customLayout, document });
        } else if (state.status && !topLabelEl) {
            pinnedShells.delete(tip);
            tip.classList.remove("is-empty");
            const note = document.createElement("p");
            note.className = "steno-board-status";
            note.textContent = state.status;
            tip.replaceChildren(note);
        } else {
            fillBoard(tip, "", { presentation: state.presentation, plain: "\u00a0", display, customLayout, document });
        }
        if (list) list.replaceChildren();
        syncBoardLabel(tip, {
            topEl: topLabelEl,
            belowEl: belowLabelEl,
            label: state.status || "",
            position: state.status ? "top" : "off",
            muted: true,
            document,
        });
        syncBoardHover(tip, [topLabelEl, belowLabelEl], "", document);
        return;
    }
    if (state.idle) {
        if (shouldShowIdleBoard(state.presentation, customLayout)) {
            fillBoard(tip, "-", { presentation: "diagram", display, customLayout, document });
        } else {
            pinnedShells.delete(tip);
            tip.replaceChildren();
            tip.classList.add("is-empty");
        }
        if (list) list.replaceChildren();
        clearChrome();
        return;
    }
    if (state.empty || state.blank) {
        pinnedShells.delete(tip);
        tip.replaceChildren();
        tip.classList.add("is-empty");
        if (list) list.replaceChildren();
        clearChrome();
        return;
    }
    if (updateBoard) {
        const highlight = resolveBoardHighlight({
            outline: state.outline || "",
            step: state.step || 0,
            compare: state.compare || "",
            partial: state.severity === "partial" || state.tone === "half-diff",
            tone: state.tone || "theme",
            keyGroups: state.keyGroups,
        });
        fillBoard(tip, highlight.outline, {
            step: highlight.step,
            presentation: state.presentation,
            plain: state.plain || "",
            tone: highlight.tone,
            compare: highlight.compare,
            severity: highlight.severity,
            keyGroups: highlight.keyGroups,
            display, customLayout, document,
        });
    }
    syncBoardLabel(tip, {
        topEl: topLabelEl,
        belowEl: belowLabelEl,
        label: boardOff ? "" : state.label || "",
        position: boardOff ? "off" : labelPosition,
        document,
    });
    if ("hover" in state || boardOff) {
        syncBoardHover(tip, [topLabelEl, belowLabelEl], boardOff ? "" : state.hover || "", document);
    }
    if (list) {
        if (boardOff) list.replaceChildren();
        else if (state.alts?.length || state.blockedAlts?.length)
            fillAltPills(list, state.alts, !!state.fingerspelled, state.onPickAlt || null, document, state.blockedAlts);
        else if (state.fingerspelled) fillAltPills(list, [], true, null, document);
        else list.replaceChildren();
    }
}

