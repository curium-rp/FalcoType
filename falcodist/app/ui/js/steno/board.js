import { renderStrokeDiagrams, strokeParts, boardShellSignature, applyStrokeHighlights } from "./diagram.js";
import { resolveBoardHighlight, shouldShowIdleBoard } from "./key-highlights.js";
import { formatSpacedStroke, strokeColIndices, handParts, LEFT_COLS, VOWEL_COLS, RIGHT_COLS, looksLikeOutline } from "./stroke.js";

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
export function renderStenoBoardInto(tip, list, view, { display, customLayout, document = tip?.ownerDocument || globalThis.document, showAlternatives = true, updateBoard = true } = {}) {
    const state = view || {};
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
        return;
    }
    // blank: the board stays up with nothing on it (no key lit, no text) while its
    // hint is on the way, so it doesn't vanish and come back.
    if (state.blank && !boardOff) {
        if (state.presentation === "diagram") {
            fillBoard(tip, "-", { presentation: state.presentation, display, customLayout, document });
            if (state.status) {
                const note = document.createElement("p");
                note.className = "steno-board-status";
                note.textContent = state.status;
                tip.append(note);
            }
        } else if (state.status) {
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
        return;
    }
    if (state.empty || state.blank) {
        pinnedShells.delete(tip);
        tip.replaceChildren();
        tip.classList.add("is-empty");
        if (list) list.replaceChildren();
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
    if (list) {
        if (boardOff) list.replaceChildren();
        else if (state.alts?.length || state.blockedAlts?.length)
            fillAltPills(list, state.alts, !!state.fingerspelled, state.onPickAlt || null, document, state.blockedAlts);
        else if (state.fingerspelled) fillAltPills(list, [], true, null, document);
        else list.replaceChildren();
    }
}

