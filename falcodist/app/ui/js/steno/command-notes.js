// What a command entry does, in a few words, read from its parsed operations
// (format.js), never from the stroke or the raw text. Plover's {<} and Lapwing's
// {:case:upper_first_word} parse to the same operation, so they read the same;
// where theories really differ (Lapwing R*R {^\n}{^}{-|}, Plover R*R {#Return}{^})
// the entry itself says so. Pure: no DOM, settings or dictionaries.

const CASE = { cap: "Cap", lower: "Lower", upper: "CAPS" };
const MODES = { caps: "Caps on", lower: "Lower on", title: "Title on", reset: "Mode reset", reset_case: "Case reset" };
const MACROS = { "repeat-translation": "Repeat last", repeat: "Repeat stroke", "toggle-star": "Toggle *" };
const KEYS = { Left: "← key", Right: "→ key", Up: "↑ key", Down: "↓ key", BackSpace: "Delete letter", Delete: "Delete key",
    Tab: "Tab", Escape: "Esc", Home: "Home", End: "End", Page_Up: "Page up", Page_Down: "Page down" };
const MODIFIERS = { control: "Ctrl", ctrl: "Ctrl", alt: "Alt", shift: "Shift", super: "Win", meta: "Win" };

function keyNote(keys) {
    const combo = keys.trim();
    if (/^control_[lr]\(backspace\)$/iu.test(combo)) return "Delete word";
    if (KEYS[combo]) return KEYS[combo];
    const parts = /^(\w+?)(?:_[lr])?\((.+)\)$/iu.exec(combo);
    if (parts && MODIFIERS[parts[1].toLowerCase()]) {
        const inner = keyNote(parts[2]);
        return `${MODIFIERS[parts[1].toLowerCase()]}+${inner.replace(/ key$/u, "").replace(/^\w$/u, char => char.toUpperCase())}`;
    }
    return combo.length === 1 ? combo : `${combo} key`;
}

function opNote(op, ops) {
    switch (op.type) {
        // Beside Enter or a key press, the glue only keeps spacing tidy.
        case "attach": return ops.some(item => item.type === "command" && item.keys.trim() || item.type === "text" && /[\r\n]/u.test(item.text)) ? null : "No space";
        case "case": return `${CASE[op.mode]} next`;
        case "retro_case": return `${CASE[op.mode]} last`;
        case "retro_space": return op.insert ? "Space before last" : "Join last";
        case "word_end": return "Word end";
        case "command": return op.keys.trim() ? keyNote(op.keys) : null;
        case "mode":
            // Camel case is title + no spaces + lower first.
            if (op.mode === "title" && ops.some(item => item.type === "mode" && item.mode === "space" && item.value === "")) return "Camel on";
            if (op.mode === "space") return op.value === "" ? ops.some(item => item.mode === "title") ? null : "No spaces on" :
                op.value === "_" ? "Snake on" : op.value === " " ? "Spaces back" : `Space "${op.value}"`;
            return MODES[op.mode] || null;
        case "text":
            if (/[\r\n]/u.test(op.text)) return "Enter";
            if (/^ +$/u.test(op.text)) return "Space";
            return null;
        // SKWR {}: writes nothing. A misstroke safety, and it ends a glue or attach.
        case "reset": return ops.length === 1 ? "Nothing" : null;
        default: return null; // carry {~|} only shapes the text around it
    }
}

/** A short label for an entry that types no visible text, or null for a word or
 * symbol. Several actions read in order: "No space · Cap next". */
export function stenoCommandNote(entry) {
    if (!entry || typeof entry !== "object") return null;
    if (entry.undo) return "Undo";
    if (entry.macro) return MACROS[entry.macro] || null;
    const ops = entry.ops;
    if (!ops || !ops.length) return null;
    // Fast reject for ordinary word/symbol entries (a single visible text op).
    if (ops.length === 1 && ops[0].type === "text") {
        const t = ops[0].text;
        for (let i = 0; i < t.length; i++) {
            const c = t.charCodeAt(i);
            if (c > 32 && c < 127) return null;
        }
    }
    if (ops.some(op => op.type === "raw" || op.type === "text" && /[^\s]/u.test(op.text))) return null;
    // A camel command lowers its first letter as part of the mode, not as its own case.
    const camel = ops.some(op => op.type === "mode" && op.mode === "title") && ops.some(op => op.type === "mode" && op.mode === "space" && op.value === "");
    const notes = [...new Set(ops.filter(op => !(camel && op.type === "case")).map(op => opNote(op, ops)).filter(Boolean))];
    return notes.length ? notes.join(" · ") : null;
}

// The full name of what a command does, for the Helper board's label and hover.
// Ruby above the words keeps the short note ("Cap next"). Read from the parsed
// operations, like the short note: KPA, SKWR-F and {:case:cap_first_word} all read
// "Capitalize the next word".
const CASE_NAMES = {
    case: { cap: "Capitalize the next word", upper: "Uppercase entire next word", lower: "Lowercase the next character" },
    retro_case: { cap: "Retroactively capitalize last word", upper: "Retroactively uppercase last word", lower: "Retroactively lowercase last character" },
};
const MODE_NAMES = { caps: "Turn on caps mode", lower: "Turn on lowercase mode", title: "Turn on title case mode",
    reset: "Reset all active modes", reset_case: "Reset the case mode" };

function opName(op, ops) {
    switch (op.type) {
        case "case": case "retro_case": return CASE_NAMES[op.type][op.mode] || null;
        case "retro_space": return op.insert ? "Retroactively insert a space" : "Retroactively delete last space";
        case "word_end": return "End the word";
        case "mode":
            if (op.mode === "title" && ops.some(item => item.type === "mode" && item.mode === "space" && item.value === "")) return "Turn on camel case mode";
            if (op.mode === "space") return op.value === "" ? ops.some(item => item.mode === "title") ? null : "Set custom space mode: no spaces" :
                op.value === "_" ? "Turn on snake case mode" : op.value === " " ? "Reset the space mode" : `Set custom space mode: "${op.value}"`;
            return MODE_NAMES[op.mode] || null;
        default: return null;
    }
}

/** The full name of a command entry ("Capitalize, remove space"), or null for a
 * word or symbol. Falls back to the short note when no name fits. */
export function stenoCommandName(entry) {
    const note = stenoCommandNote(entry);
    if (!note) return null;
    if (entry.undo) return "Undo last stroke";
    if (entry.macro) return note;
    const ops = entry.ops || [], has = type => ops.some(op => op.type === type);
    const newline = ops.find(op => op.type === "text" && /[\r\n]/u.test(op.text));
    const capNext = ops.some(op => op.type === "case" && op.mode === "cap");
    if (newline) return /\n\s*\n/u.test(newline.text) ? "Start a new paragraph" :
        capNext ? "Newline and capitalize next" : "Soft newline without capitalization";
    if (ops.length === 1 && ops[0].type === "text" && /^ +$/u.test(ops[0].text)) return "Force insert space forward";
    if (ops.every(op => op.type === "attach")) return "Suppress next word space";
    if (ops.length === 1 && ops[0].type === "reset") return "Null command: does nothing";
    if (ops.length === 2 && has("attach") && capNext) return "Capitalize, remove space";
    if (has("command")) return note;
    const camel = ops.some(op => op.type === "mode" && op.mode === "title") && ops.some(op => op.type === "mode" && op.mode === "space" && op.value === "");
    const names = [...new Set(ops.filter(op => !(camel && op.type === "case")).map(op => opName(op, ops)).filter(Boolean))];
    if (has("attach")) names.unshift("Suppress next word space");
    return names.length ? names.join(", then ") : note;
}

/** The label for a case command the formatter still holds for the next word. */
export function stenoCaseNote(field, mode) {
    if (field === "case_mode") return MODES[mode] || null;
    if (field === "upper_carry") return "CAPS next";
    return CASE[mode] ? `${CASE[mode]} next` : null;
}

// A punctuation stroke's name for the Helper board, which shows names, not the
// symbol (the tape and Ruby already show it). Straight quotes and a dot are told
// apart by how they join: a quote glued to the next word opens, one glued to the
// word before closes; a dot glued on both sides is a decimal point.
const MARK_NAMES = {
    ".": "Full stop", ",": "Comma", "?": "Question mark", "!": "Exclamation mark", ":": "Colon", ";": "Semicolon",
    "...": "Ellipsis", "…": "Ellipsis", "‽": "Interrobang", "—": "Em dash", "–": "En dash", "-": "Hyphen", "/": "Slash",
    "\\": "Backslash", "`": "Backtick", "&": "Ampersand", "*": "Asterisk", "#": "Number sign", "@": "At sign", "%": "Percent",
    "(": "Opening parenthesis", ")": "Closing parenthesis", "[": "Opening bracket", "]": "Closing bracket",
    "{": "Opening brace", "}": "Closing brace", "“": "Opening quote", "”": "Closing quote",
    "‘": "Opening single quote", "’": "Closing single quote", "«": "Opening guillemet", "»": "Closing guillemet",
};
const CASE_LABELS = { cap: "Cap next", upper: "CAPS next", lower: "Lower next" };
const CASE_FULL = { cap: "capitalizes the next word", upper: "uppercases the next word", lower: "lowercases the next character" };

/** The name of a punctuation entry and the capital it leaves, or null for a word
 * or a command. label: "Full stop & Cap next"; full: the hover sentence. */
export function stenoMarkName(entry) {
    if (!entry || typeof entry !== "object" || entry.undo || entry.macro) return null;
    const ops = entry.ops || [];
    const index = ops.findIndex(op => op.type === "text" && /\S/u.test(op.text));
    if (index < 0 || ops.some((op, i) => i !== index && op.type === "text" && /\S/u.test(op.text) || op.type === "raw")) return null;
    const op = ops[index], mark = op.text.trim();
    if (/[\p{L}\p{N}\s]/u.test(mark)) return null;
    const before = ops.slice(0, index), after = ops.slice(index + 1);
    const left = !!op.left || before.at(-1)?.type === "attach";
    const right = !!op.right || after.some(item => item.type === "attach");
    let name = MARK_NAMES[mark];
    if (mark === '"' || mark === "'") name = `${left && !right ? "Closing" : "Opening"} ${mark === "'" ? "single quote" : "quote"}`;
    else if (mark === "." && left && right) name = "Decimal point";
    else if (mark === ":" && left && right) name = "Time colon";
    if (!name) return null;
    // The capital it leaves: a sentence mark ({.}), or a case command after the
    // mark (KW-BGS {} " {^}{-|}). A carried capital ({~|"^}) is the earlier stroke's.
    const caseOp = after.findLast(item => item.type === "case");
    const mode = caseOp?.mode || (op.sentence ? "cap" : null);
    const carry = ops.some(item => item.type === "carry_case" && !item.empty);
    const joins = [left && "attaches to the word before", right && "glues to the next word"].filter(Boolean);
    // Glued to the next word, the capital is that word's: "glues to the next word and capitalizes it".
    const effect = mode ? right ? CASE_FULL[mode].replace("the next word", "it").replace("the next character", "its first character") : CASE_FULL[mode] :
        carry ? "keeps a waiting capital for the next word" : "";
    const parts = [...joins, effect].filter(Boolean);
    const full = parts.length ? `${name}: ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]}` : name;
    return { name, case_next: mode, label: mode ? `${name} & ${CASE_LABELS[mode]}` : name, full: `${full}.` };
}

// The paper tape's few-letter tags. A stroke's visible output stays plain text;
// what it does beyond that reads as tags after it: KPA* {^}{-|} "no sp · cap",
// TP-PL {.} "." + "cap", A*P {&a} "a" + "&". The row's hover gives the full name.
const TAPE_CASE = { cap: "cap", lower: "low", upper: "CAPS" };
const TAPE_KEYS = { BackSpace: "⌫", Delete: "Del", Left: "←", Right: "→", Up: "↑", Down: "↓", Tab: "⇥", Escape: "Esc",
    Home: "Home", End: "End", Page_Up: "PgUp", Page_Down: "PgDn", space: "␣" };
const TAPE_MACROS = { "repeat-translation": "rep", repeat: "rep stroke", "toggle-star": "±*" };

function tapeKey(keys) {
    const combo = keys.trim();
    if (/^control_?[lr]?\(backspace\)$/iu.test(combo)) return "⌫w";
    if (TAPE_KEYS[combo]) return TAPE_KEYS[combo];
    const parts = /^(\w+?)(?:_[lr])?\((.+)\)$/iu.exec(combo);
    if (parts && MODIFIERS[parts[1].toLowerCase()]) return `${MODIFIERS[parts[1].toLowerCase()]}+${tapeKey(parts[2]).replace(/^\w$/u, char => char.toUpperCase())}`;
    return combo;
}

function tapeMode(op, ops) {
    if (op.mode === "title") return ops.some(item => item.type === "mode" && item.mode === "space" && item.value === "") ? "camel" : "Title on";
    if (op.mode === "space") {
        if (op.value === "") return ops.some(item => item.mode === "title") ? null : "no sp on";
        return op.value === "_" ? "snake" : op.value === " " ? "sp reset" : `sp "${op.value}"`;
    }
    return { caps: "CAPS on", lower: "low on", reset: "mode off", reset_case: "case off" }[op.mode] || null;
}

/** A parsed entry (format.js) as the tape shows it: { text, tags, title, attach },
 * or null when there is nothing to show (no entry, an undo). A word part that
 * joins a neighbour ({^ing}, {re^}) reports the side in `attach` ("left",
 * "right", "both") and the tape sets it in italic instead of Plover's ^.
 * Punctuation attaches by nature and glue has its own tag, so neither counts. */
/** Fast tape-tag builder for plain literal words (lives in the steno module so
 * `tags` always uses the host realm's Array prototype). */
export function stenoPlainTapeTag(text, raw) {
    return raw === undefined
        ? { text, tags: [], title: "" }
        : { text, tags: [], title: raw ? `Entry: ${raw}` : "", attach: "" };
}

/** Shallow-clones a cached tape tag object in the host realm. */
export function stenoCloneTapeTag(tag) {
    return { text: tag.text, tags: tag.tags.length ? tag.tags.slice() : [], title: tag.title, attach: tag.attach };
}

export function stenoTapeTags(entry, raw = "") {
    if (!entry || typeof entry !== "object" || entry.undo) return null;
    // Fast path for plain literal words (single unattached text op containing an ASCII letter, no newlines).
    if (!entry.macro && entry.supported !== false && entry.ops && entry.ops.length === 1) {
        const op = entry.ops[0];
        if (op.type === "text" && !op.left && !op.right && !op.glue && !op.sentence) {
            const t = op.text;
            let hasLetter = false, hasNewline = false;
            for (let i = 0; i < t.length; i++) {
                const c = t.charCodeAt(i);
                if (c === 10 || c === 13) { hasNewline = true; break; }
                if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90)) hasLetter = true;
            }
            if (hasLetter && !hasNewline) {
                return { text: t, tags: [], title: raw ? `Entry: ${raw}` : "", attach: "" };
            }
        }
    }
    const title = [stenoMarkName(entry)?.full || stenoCommandName(entry), raw && `Entry: ${raw}`].filter(Boolean).join("\n");
    if (entry.macro) return { text: "", tags: [TAPE_MACROS[entry.macro] || "macro"], title, attach: "" };
    const ops = entry.ops || [], tags = [];
    let text = "", attach = false, left = false, right = false;
    const camel = ops.some(op => op.type === "mode" && op.mode === "title") && ops.some(op => op.type === "mode" && op.mode === "space" && op.value === "");
    for (const op of ops) {
        switch (op.type) {
            case "text": case "raw": {
                if (/[\r\n]/u.test(op.text)) { tags.push(/\n\s*\n/u.test(op.text) ? "¶" : "⏎"); break; }
                if (/^ +$/u.test(op.text)) { tags.push("␣"); break; }
                const word = /[\p{L}\p{N}]/u.test(op.text) && !op.glue;
                if (word && op.left && !text) left = true;
                if (word) right = !!op.right;
                text += op.text;
                if (op.glue) tags.push("&");
                if (op.sentence) tags.push("cap");
                break;
            }
            case "attach": attach = true; break;
            case "case": if (!camel) tags.push(TAPE_CASE[op.mode]); break;
            case "retro_case": tags.push(`${TAPE_CASE[op.mode]}←`); break;
            case "retro_space": tags.push(op.insert ? "sp←" : "join←"); break;
            case "word_end": tags.push("end"); break;
            case "command": if (op.keys.trim()) tags.push(tapeKey(op.keys)); break;
            case "mode": { const tag = tapeMode(op, ops); if (tag) tags.push(tag); break; }
            case "reset": if (ops.length === 1) tags.push("∅"); break;
            default: break; // carry {~|} only shapes the text around it
        }
    }
    // Beside visible text, Enter or a key press, the attach only keeps spacing tidy.
    const keyed = ops.some(op => op.type === "command" && op.keys.trim());
    if (attach && !text && !keyed && !tags.includes("⏎") && !tags.includes("¶")) tags.unshift("no sp");
    if (entry.supported === false && entry.reason === "unknown_command") tags.push("cmd");
    const side = left && right ? "both" : left ? "left" : right ? "right" : "";
    const joins = { left: "Suffix: joins the word before", right: "Prefix: joins the next word", both: "Infix: joins both neighbours" }[side];
    return { text, tags: [...new Set(tags)], title: [joins, title].filter(Boolean).join("\n"), attach: side };
}
