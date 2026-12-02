// @ts-check
// Pure classification/editing only. Never synthesize OS keys or run shortcuts.
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const named = /** @type {Readonly<Record<string, string | undefined>>} */ (Object.freeze({ space: " ", tab: "\t", return: "\n", enter: "\n", quotedbl: '"', apostrophe: "'",
    exclam: "!", numbersign: "#", dollar: "$", percent: "%", ampersand: "&", parenleft: "(", parenright: ")",
    bracketleft: "[", bracketright: "]", braceleft: "{", braceright: "}", asterisk: "*", plus: "+", comma: ",",
    minus: "-", period: ".", slash: "/", colon: ":", semicolon: ";", less: "<", greater: ">", equal: "=",
    question: "?", at: "@", backslash: "\\", asciicircum: "^", underscore: "_", grave: "`", bar: "|", asciitilde: "~",
    notsign: "¬", exclamdown: "¡", multiply: "×", division: "÷", questiondown: "¿", guillemotleft: "«", guillemotright: "»", mu: "µ" }));
// These dictionaries use English key names. Shifted punctuation follows the
// same US key mapping as the in-app keyboard, without consulting OS key state.
const shifted = /** @type {Readonly<Record<string, string | undefined>>} */ (Object.freeze(Object.fromEntries([..."`1234567890-=[]\\;',./"].map((key, index) =>
    [key, [...'~!@#$%^&*()_+{}|:"<>?'][index]]))));
/** @typedef {{kind: "command", combo: unknown} | {kind: "delete", unit: "word" | "character"} | {kind: "insert", text: string}} StenoKeyAction */
/** @param {unknown} combo @returns {StenoKeyAction} */
export function classifyStenoKeyCombo(combo) {
    let key = String(combo).trim();
    /** @type {string[]} */
    const modifiers = [];
    for (let depth = 0; depth < 8; depth++) {
        const match = /^(\w+)\((.*)\)$/su.exec(key);
        if (!match) break;
        const modifier = match[1].toLowerCase().replace(/_[lr]$/u, "");
        if (!["control", "ctrl", "alt", "shift", "super", "meta"].includes(modifier)) return { kind: "command", combo };
        modifiers.push(modifier === "ctrl" ? "control" : modifier); key = match[2];
    }
    const name = key.toLowerCase(), onlyShift = modifiers.every(mod => mod === "shift");
    if (name === "backspace" && modifiers.every(mod => ["control", "shift"].includes(mod)))
        return { kind: "delete", unit: modifiers.includes("control") ? "word" : "character" };
    if (onlyShift) {
        let text = named[name] ?? (/^.$/su.test(key) ? key : /^kp_[0-9]$/u.test(name) ? name.at(-1) : null);
        if (text != null) {
            if (modifiers.includes("shift")) text = shifted[text] ?? text.toUpperCase();
            return { kind: "insert", text };
        }
    }
    return { kind: "command", combo };
}
/** @param {unknown} text @param {readonly unknown[] | null | undefined} commands @param {number} [editableStart] */
export function applyStenoKeyCommands(text, commands, editableStart = 0) {
    let value = String(text); const before = value;
    for (const combo of commands || []) {
        const action = classifyStenoKeyCombo(combo);
        if (action.kind === "insert") value += action.text;
        else if (action.kind === "delete") {
            const units = [...graphemes.segment(value)].map(row => row.segment);
            const remove = action.unit === "word" ? /\S+\s*$/u.exec(value)?.[0] || value : units.at(-1) || "";
            const next = value.slice(0, value.length - remove.length);
            if ([...graphemes.segment(next)].length < editableStart) return { supported: false, reason: "edit_boundary", text: before };
            value = next;
        }
    }
    return { supported: true, text: value };
}
