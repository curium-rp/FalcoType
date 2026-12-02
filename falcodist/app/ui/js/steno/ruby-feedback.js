// Standalone actual-output Ruby state. The host supplies accepted input events
// and optional correlated grades; this module never runs lookup or input devices.
import { helperCharacters as characters } from "./text.js";
import { stenoCaseNote } from "./command-notes.js";

// All positions are canonical graphemes. Feedback never supplies typing targets,
// dictionary answers, timing decisions or an input/history connection.
export class RubyFeedback {
    constructor(options = {}) { this.select("", "", 0); this.configure(options); }
    get mode() { return this.fill ? "feedback" : "neutral"; }
    configure({ mode = this.mode, compare = true } = {}) {
        if (!["neutral", "feedback"].includes(mode)) throw new RangeError("Ruby mode must be neutral or feedback");
        if (typeof compare !== "boolean") throw new TypeError("Ruby comparison must be a boolean");
        // Grades belong to the configuration captured with their input context.
        // A mode/compare change retires pending work without inventing an edit.
        this.configurationRevision = (this.configurationRevision ?? 0) + 1;
        this.fill = mode === "feedback"; this.colour = this.fill && compare;
        this.feedback = null;
        if (!this.fill) this.continuing = false;
        return this;
    }
    select(target, id, offset = 0, location = {}) {
        this.target = characters(target); this.id = id; this.offset = offset;
        this.location = { ...location };
        this.revision = 0; this.typed = []; this.source = "unknown";
        this.ruby = null; this.feedback = null; this.raw = null; this.word = null; this.pendingRaw = false;
        this.rows = new Map(); this.edits = new Map(); this.continuing = false;
        this.fill ??= false; this.colour ??= false;
        this.linked = false; this.undone = false; this.gradeScope = null;
        this.formatState = null;
        const positions = [0];
        for (const char of this.target) positions.push(positions.at(-1) + char.length);
        this.words = [];
        let start = 0;
        for (const part of new Intl.Segmenter(undefined, { granularity: "word" }).segment(this.target.join(""))) {
            if (/^\s+$/u.test(part.segment)) continue;
            // Word segments arrive in order; visit each grapheme offset at most once.
            while (positions[start] < part.index) start++;
            const chars = characters(part.segment);
            let lexical = null;
            for (const [index, char] of chars.entries()) {
                if (/^\s+$/u.test(char)) { lexical = null; continue; }
                // Intl treats dotted/colon text as one word. Attachment does
                // not merge punctuation with a lexical Ruby owner. Preserve
                // interior apostrophes in contractions and each grapheme intact.
                const apostrophe = /^['’]$/u.test(char) && /\p{L}/u.test(chars[index - 1] || "") && /\p{L}/u.test(chars[index + 1] || "");
                const kind = part.isWordLike && (!/^[\p{P}\p{S}]+$/u.test(char) || apostrophe) ? "word" : "symbol";
                if (kind === "word" && lexical) lexical.end++;
                else {
                    const unit = { start: start + index, end: start + index + 1, kind };
                    this.words.push(unit); lexical = kind === "word" ? unit : null;
                }
            }
        }
    }
    wordAt(position) {
        return this.words.find(word => word.end > position) || this.words.at(-1) || null;
    }
    matched(text) {
        let prefix = 0;
        while (prefix < text.length && text[prefix] === this.target[this.offset + prefix]) prefix++;
        return prefix;
    }
    actualRows(word = this.ruby?.word) {
        return word ? [...this.rows.values()].filter(row => row.active && row.word?.start === word.start) : [];
    }
    acceptRaw(detail, before, after, word, anchor) {
        const row = this.rows.get(detail?.strokeId);
        this.linked = !!row;
        this.undone = !!detail?.undo && !!row;
        if (this.undone) {
            row.seq = detail.seq;
            const saved = this.edits.get(detail.seq);
            if (saved && saved.after === before.join("") && saved.before === after.join("")) {
                for (const item of this.rows.values()) item.active = saved.active.has(item.id);
                let remove = false;
                for (const seq of this.edits.keys()) {
                    if (seq === detail.seq) remove = true;
                    if (remove) this.edits.delete(seq);
                }
            } else {
                // Unknown Undo cannot restore a guessed physical prefix.
                for (const item of this.rows.values()) item.active = false;
                this.edits.clear();
            }
            row.active = false;
            const restored = [...this.rows.values()].findLast(item => item.active);
            if (restored) {
                this.word = this.ruby.word = restored.word;
                this.ruby.anchor = restored.anchor;
            }
            return;
        }
        if (!row || !detail?.seq) {
            this.linked = false;
            // A text-only edit breaks physical continuity. Keep its literal
            // latest output, but never reconstruct a chain from dictionary text.
            for (const item of this.rows.values()) item.active = false;
            this.edits.clear();
            return;
        }
        const active = new Set([...this.rows.values()].filter(item => item.active).map(item => item.id));
        const absorbed = [...this.rows.values()].filter(item => item.active && detail.absorbed?.includes(item.seq));
        const first = absorbed.find(item => item.word?.start < word?.start);
        const whitespace = after.length > before.length && before.every((char, index) => after[index] === char) &&
            after.slice(before.length).every(char => /^\s$/u.test(char));
        // An entry that types no visible text is a command, even when it rewrites the last word (KA*PD).
        const note = detail.command_note || null;
        const kind = note || detail.silent && !detail.pending || whitespace ? "command" : word?.kind || "word";
        Object.assign(row, { seq: detail.seq, active: true, word: first?.word || word, anchor: first?.anchor ?? anchor, kind, note });
        this.word = this.ruby.word = row.word; this.ruby.anchor = row.anchor;
        this.edits.set(detail.seq, { active, before: before.join(""), after: after.join("") });
        if (this.edits.size > 128) this.edits.delete(this.edits.keys().next().value);
    }
    context() {
        const word = this.pendingRaw ? null : this.ruby?.word || this.word || this.wordAt(this.offset + this.typed.length);
        return { ...this.location, target_id: this.id, revision: this.revision, configuration_revision: this.configurationRevision,
            word_id: word ? `${this.id}:${word.start}` : null,
            word_start: word?.start ?? null, word_end: word?.end ?? null,
            word_kind: word?.kind ?? null,
            word: word ? this.target.slice(word.start, word.end).join("") : "",
            offset: this.offset, source: this.source, association_pending: this.pendingRaw };
    }
    observe(event) {
        this.revision++; this.feedback = null;
        if (event.kind === "stroke") {
            this.source = "steno";
            this.raw = { strokeId: event.detail.strokeId, seq: event.detail.seq, outline: event.detail.outline };
            if (Number.isSafeInteger(this.raw.strokeId) && !this.rows.has(this.raw.strokeId)) {
                this.rows.set(this.raw.strokeId, { id: this.raw.strokeId, text: this.raw.outline, active: false });
                if (this.rows.size > 256) this.rows.delete(this.rows.keys().next().value);
            }
            this.linked = false; this.undone = false;
            this.ruby = { word: this.pendingRaw ? null : this.wordAt(this.offset + this.matched(this.typed)), anchor: this.offset + this.typed.length,
                strokes: [{ text: event.detail.outline, state: "neutral" }] };
            this.word = this.ruby.word;
        } else {
            const before = characters(event.before), after = characters(event.after);
            let prefix = 0;
            while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
            let suffix = 0;
            while (suffix < before.length - prefix && suffix < after.length - prefix && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix++;
            const inserted = after.slice(prefix, after.length - suffix).join("");
            this.typed = after;
            this.word = this.wordAt(this.offset + Math.min(prefix, this.matched(before)));
            this.source = event.source;
            const steno = event.detail;
            if (this.source === "steno") {
                // A late translation must not replace the newer physical stroke
                // already shown. Accepted text still follows the input owner.
                const olderRaw = this.raw && ((steno?.strokeId && this.raw.strokeId > steno.strokeId) ||
                    (steno?.seq && this.raw.seq > steno.seq));
                if (olderRaw && this.ruby) {
                    // The newest stroke may extend this word or start the next.
                    // Keep its actual outline, but wait for its own accepted edit
                    // rather than publishing a guessed canonical association.
                    this.acceptRaw(steno, before, after, this.word, this.offset + Math.min(prefix, this.matched(before)));
                    this.pendingRaw = true; this.linked = false; this.word = null; this.ruby.word = null;
                    return this.context();
                }
                // The translator owns command lifetime. Text deletion or a
                // restored row set cannot cancel an otherwise active case mode.
                const format = steno?.format_state;
                if (format?.profile === "book" && this.raw?.strokeId === steno.strokeId &&
                    Array.isArray(format.case_commands) && format.case_commands.every(command =>
                        ["case_next", "case_mode", "upper_carry"].includes(command.field) &&
                        typeof command.outline === "string" && command.outline && Number.isSafeInteger(command.seq))) {
                    this.formatState = { ...format, case_commands: format.case_commands.map(command => ({ ...command })) };
                } else this.formatState = null;
                const sameRaw = this.raw && (steno?.strokeId ? steno.strokeId === this.raw.strokeId :
                    steno?.seq ? steno.seq === this.raw.seq : false);
                const text = steno?.outline?.split("/").at(-1) || (sameRaw ? this.raw.outline : "") ||
                    (steno?.undo ? "*" : String(steno?.word || event.data || inserted));
                this.ruby = text ? { word: this.word, anchor: this.offset + Math.min(prefix, this.matched(before)),
                    strokes: [{ text, state: "neutral" }] } : null;
            } else {
                const text = String(event.data || inserted);
                this.ruby = text ? { word: this.word, anchor: this.offset + prefix, strokes: [{ text, state: "neutral" }] } : null;
                this.raw = null;
                this.formatState = null;
            }
            if (this.ruby) this.acceptRaw(this.source === "steno" ? steno : null, before, after, this.word, this.ruby.anchor);
            else {
                this.linked = false; this.undone = false;
                for (const item of this.rows.values()) item.active = false;
                this.edits.clear();
            }
            this.pendingRaw = false;
        }
        return this.context();
    }
    // A caller may grade actual output for this exact input revision. Expected
    // dictionary strokes and previews never become output ruby.
    applyFeedback(detail) {
        const context = this.context();
        if (!context.word_id || detail?.target_id !== context.target_id || detail.revision !== context.revision) return false;
        if (detail.configuration_revision !== context.configuration_revision) return false;
        if (detail.hint === true || detail.word_id !== context.word_id) return false;
        const fill = typeof detail.fill === "boolean" ? detail.fill : this.fill;
        let strokes;
        if (detail.clear !== true) {
            if (!Array.isArray(detail.strokes) || !detail.strokes.length || detail.strokes.some(stroke =>
                !stroke || typeof stroke.text !== "string" || !stroke.text || !["neutral", "progress", "mistake"].includes(stroke.state) ||
                stroke.expected !== undefined && typeof stroke.expected !== "string" ||
                stroke.atomic !== undefined && typeof stroke.atomic !== "boolean")) return false;
            const actual = fill && this.linked ? this.actualRows().map(item => ({ text: item.text })) : this.ruby?.strokes;
            if (!this.linked || !this.raw || !actual || detail.strokes.length !== actual.length ||
                detail.strokes.some((stroke, index) => stroke.text !== actual[index].text)) return false;
            strokes = detail.strokes.map(stroke => ({ text: stroke.text, state: stroke.state,
                ...(stroke.expected !== undefined ? { expected: stroke.expected } : {}),
                ...(stroke.atomic !== undefined ? { atomic: stroke.atomic } : {}) }));
        }
        // Commit configuration/grades only after the whole payload is accepted.
        this.fill = fill;
        this.colour = fill && (typeof detail.colour === "boolean" ? detail.colour : this.colour);
        if (!fill) this.continuing = false;
        else if (typeof detail.continuing === "boolean") this.continuing = detail.continuing;
        if (detail.grade_scope && this.gradeScope !== detail.grade_scope) {
            for (const row of this.rows.values()) delete row.grade;
            this.gradeScope = detail.grade_scope;
        }
        const grade = detail.tape, row = grade && this.rows.get(grade.stroke_id);
        if (this.linked && row?.active && row.id === this.raw?.strokeId && row.seq === grade.seq &&
            row.text === grade.actual && row.word?.start === context.word_start) {
            row.grade = { state: grade.isMiss ? "mistake" : "progress", expected: grade.expected,
                ...(grade.isMiss && typeof grade.miss_kind === "string" ? { kind: grade.miss_kind } : {}),
                ...(grade.isMiss && grade.miss_letter === true ? { letter: true } : {}) };
            // The entry's own note already says it is a command ({^ ^} types only a space).
            if (!row.note && ["word", "command", "symbol", "fingerspell"].includes(grade.ruby_kind)) row.kind = grade.ruby_kind;
        }
        if (detail.clear === true) { this.feedback = null; return true; }
        this.feedback = { ...this.ruby, strokes };
        return true;
    }
    get annotation() {
        const caretWord = this.wordAt(this.offset + this.matched(this.typed));
        // The next stroke, even before its translation arrives, replaces a waiting command.
        const rawRow = this.rows.get(this.raw?.strokeId), untranslated = !!rawRow && !rawRow.seq;
        if (this.fill && this.source === "steno" && !this.pendingRaw && !untranslated && this.formatState && caretWord &&
            this.offset + this.typed.length <= caretWord.start) {
            const commands = this.formatState.case_commands.filter(command =>
                this.formatState[command.field] && (command.field === "upper_carry" ? this.formatState.attach_next :
                    this.formatState[command.field] === command.mode));
            const owners = [...new Map(commands.map(command => [command.outline, command])).values()];
            // A command waiting for the next word stands raised until that word's first stroke.
            const note = command => [...this.rows.values()].find(row => row.seq === command.seq)?.note || stenoCaseNote(command.field, command.mode);
            if (owners.length) return { word: caretWord, anchor: caretWord.start, continuing: false, command: true,
                strokes: owners.map(command => ({ text: command.outline, state: "neutral", atomic: true, note: note(command), ...(command.mark ? { dim: true } : {}) })) };
        }
        const actual = this.actualRows(), latest = actual.at(-1), word = this.ruby?.word;
        const symbol = word?.kind === "symbol";
        const lexical = actual.filter(row => row.kind === "word" || row.kind === "fingerspell");
        const spelled = !symbol && this.fill && lexical.length && lexical.every(row => row.kind === "fingerspell") && latest?.kind === "fingerspell";
        const matched = word && this.matched(this.typed);
        // Like Normal practice, accepted text retires the completed Ruby, not
        // its raw ledger. Pending output, mistakes and partials remain visible;
        // fingerspelling may retain the complete actual letter chain.
        if (this.linked && !this.pendingRaw && !this.continuing && latest?.kind !== "command" &&
            word && matched === this.typed.length && this.offset + matched >= word.end && !spelled) return null;
        if (!this.fill) return this.ruby;
        if (this.feedback) {
            const feedback = { ...this.feedback, continuing: this.continuing,
                strokes: this.colour ? this.feedback.strokes : this.feedback.strokes.map(stroke => ({
                    text: stroke.text, state: "neutral", ...(stroke.atomic !== undefined ? { atomic: stroke.atomic } : {}) })) };
            return symbol ? { ...feedback, strokes: [{ ...feedback.strokes.at(-1), atomic: true }], continuing: false } : feedback;
        }
        if (this.fill && this.ruby && !this.pendingRaw) {
            // Formatting is a temporary atomic display. Lexical input restores
            // its own accumulated strokes; the actual ledger remains intact.
            const row = this.rows.get(this.raw?.strokeId), pending = row && !row.seq ? row : null;
            // A symbol target shows only the newest actual attempt, even when
            // its wrong translation is a word. Keep older rows for tape/Undo.
            // A command never joins a word's outline: the next stroke replaces it.
            const rows = symbol ? [pending || latest].filter(Boolean) :
                latest?.kind === "command" ? pending ? [] : [latest] : latest?.kind === "symbol" ? [latest] : lexical;
            if (this.linked || pending) {
                const strokes = rows.map(row => ({ text: row.text, state: this.colour ? row.grade?.state || "neutral" : "neutral",
                    // Out of place, the stroke itself is right and has no expected keys: all of it is wrong.
                    ...(this.colour && row.grade?.state === "mistake" && row.grade.kind !== "place" ? { expected: row.grade.expected } : {}),
                    ...(symbol || row.kind === "command" || row.kind === "symbol" ? { atomic: true } : {}),
                    ...(row.kind === "command" && row.note ? { note: row.note } : {}) }));
                if (!symbol && pending) strokes.push({ text: pending.text, state: "neutral" });
                const command = !symbol && !pending && latest?.kind === "command";
                return strokes.length ? { ...this.ruby, strokes, command, continuing: !symbol && latest?.kind !== "command" && this.continuing } : null;
            }
        }
        return this.feedback || this.ruby;
    }
}

