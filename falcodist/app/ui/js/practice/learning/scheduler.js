// One Learning run: the queue of attempts, which mistakes ask for a repeat, and
// where each repeat goes. Drill (a preloaded lesson, learning-drill.js) and
// English on Steno (words from the pool, learning-english.js) share it. It reads
// no settings and touches no page: its route passes the Learning settings and a
// spacing hook (`fallback`) for when no ordinary slot fits, and Practice drives it
// one completed attempt at a time.
//
// The queue holds descriptors, replaced and never mutated, so an Undo snapshot can
// keep a reference. Attempt IDs only grow, across Undo too: an ID is one
// opportunity to type a word, and the recording files mistakes under it.

// Only these end a run. Anything else declines that one repeat and the run goes on.
export const TERMINAL_STOPS = Object.freeze(["budget_exhausted", "runaway_limit"]);

// selected: a word of the chosen pass. buffer: one moved to space a repeat (Drill).
// recycled: a clean word typed again as spacing (Drill). fresh: a new pool word as
// spacing (English). repeat: an injected repeat. A later copy of the same word
// already in the queue can stand in for a repeat instead (naturalOf).
export function descriptor(from, fields) {
    return {
        phrase: String(from.phrase || ""), stroke: from.stroke || "",
        ...(Array.isArray(from.alts) && from.alts.length ? { alts: from.alts.slice() } : {}),
        attemptId: 0, source: null, role: "selected", repeatOf: null, naturalOf: null,
        minGap: 0, reservedFor: null, recycledFrom: null, ...fields,
    };
}

export const isOriginal = entry => entry.role === "selected" || entry.role === "buffer";
export const isRepeatLike = entry => entry.role === "repeat" || entry.naturalOf !== null;
const originOf = entry => entry.role === "repeat" ? entry.repeatOf : entry.naturalOf;

export function shuffled(list) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}
export const range = (lo, hi) => Array.from({ length: Math.max(0, hi - lo + 1) }, (_, i) => lo + i);

export class LearningRun {
    /**
     * kind: "drill" or "english". entries: the selected pass, in order.
     * settings(): the practice.learning zone, read when a repeat is planned, so a
     * change applies to the next repeat; a placed repeat keeps its own gap.
     * fallback(run, index, target, repeat, draft): the route's spacing when no
     * ordinary slot fits; a result ({queue, at}), a decline ({reason}) or null.
     */
    constructor({ kind, entries = [], settings, fallback = null }) {
        Object.assign(this, { kind, settings, fallback });
        this.nextId = 0;
        this.sources = 0;
        this.passLength = entries.length;
        this.queue = entries.map(entry => this.#selected(entry));
        this.#clear();
    }

    #clear() {
        this.completed = 0;
        this.stopped = "";
        this.overtime = 0;
        this.repeats = 0;
        this.practiced = new Set();
        this.clean = new Map();
        this.injected = new Map();
        this.mastered = new Set();
        this.capped = new Set();
        this.unresolved = new Map();
    }

    #selected(entry) {
        return descriptor(entry, { attemptId: ++this.nextId, source: this.sources++ });
    }

    get length() { return this.queue.length; }
    get budget() { return Math.max(10, this.passLength); }
    gaps(override = false) {
        const s = this.settings();
        return override ? { min: s.override_gap_min, max: s.override_gap_max } : { min: s.gap_min, max: s.gap_max };
    }
    /** The pass's own words, in their original order: what a restart reshuffles. */
    originals() {
        return this.queue.filter(isOriginal).sort((a, b) => a.source - b.source);
    }

    /**
     * The attempt at `index` was completed. Only the next attempt can complete.
     * A miss asks for one repeat; a repeat typed right masters its word.
     */
    finish(index, accurate) {
        const entry = this.queue[index];
        if (this.stopped || index !== this.completed || !entry) return;
        if (entry.source !== null) {
            this.practiced.add(entry.source);
            if (accurate) this.clean.set(entry.source, entry.attemptId);
            else this.clean.delete(entry.source);
        }
        this.completed += 1;
        if (accurate) {
            if (isRepeatLike(entry)) {
                this.mastered.add(entry.phrase);
                this.capped.delete(entry.phrase);
            }
            return;
        }
        if (this.completed > this.passLength) this.overtime += 1;
        this.#plan(index);
    }

    #plan(index) {
        const target = this.queue[index];
        if (this.queue.some(entry => isRepeatLike(entry) && originOf(entry) === target.attemptId)) return;
        const phrase = target.phrase, s = this.settings();
        this.mastered.delete(phrase);
        if (s.runaway_limit > 0 && this.overtime >= s.runaway_limit) return this.#stop("runaway_limit", phrase);
        const used = this.injected.get(phrase) || 0;
        if (used >= s.max_repeats) { this.capped.add(phrase); return; }
        // Over budget, a later copy already in the queue still serves: it costs nothing.
        if (this.repeats >= this.budget) {
            if (!this.#natural(index, target)) this.#stop("budget_exhausted", phrase);
            return;
        }
        // A candidate is committed only after every constraint passed: a failure
        // leaves no IDs, reservations or counters behind.
        const draft = { next: this.nextId, id() { return ++this.next; } };
        const repeat = descriptor(target, { attemptId: draft.id(), source: target.source, role: "repeat", repeatOf: target.attemptId });
        let result = this.#ordinary(index, repeat);
        if (!result && this.fallback) result = this.fallback(this, index, target, repeat, draft);
        if (!result) result = { reason: "insufficient_space" };
        if (result.reason) {
            if (!this.#natural(index, target)) this.#decline(phrase, result.reason);
            return;
        }
        this.queue = result.queue;
        this.nextId = draft.next;
        this.injected.set(phrase, used + 1);
        this.repeats += 1;
    }

    #stop(reason, phrase) {
        this.stopped = reason;
        this.#decline(phrase, reason);
    }

    #decline(phrase, reason) {
        const row = this.unresolved.get(phrase);
        this.unresolved.set(phrase, { word: phrase, count: (row?.count || 0) + 1, reason });
    }

    // A slot min..max words later in the queue as it is. Auto: anywhere later.
    #ordinary(index, repeat) {
        const { min, max } = this.gaps();
        const placed = { ...repeat, minGap: min };
        const reach = this.settings().spacing !== "auto" ? max : Infinity;
        const hi = Math.min(this.queue.length, index + 1 + reach);
        const slots = shuffled(range(index + 1 + min, hi));
        // Prefer not to put two repeats side by side; spacing stays the hard rule.
        const nearRepeat = at => Number(this.queue[at - 1]?.role === "repeat" || this.queue[at]?.role === "repeat");
        slots.sort((a, b) => nearRepeat(a) - nearRepeat(b));
        for (const at of slots) {
            const candidate = this.queue.slice();
            candidate.splice(at, 0, placed);
            if (this.validSpacing(candidate)) return { queue: candidate, at };
        }
        return null;
    }

    // No slot: a later copy of the word already in the queue, at least the
    // minimum gap away, is practised as its repeat (no new entry, no budget).
    #natural(index, target) {
        const { min } = this.gaps();
        for (let at = index + 1 + min; at < this.queue.length; at++) {
            const entry = this.queue[at];
            if (entry.phrase !== target.phrase || isRepeatLike(entry)) continue;
            const candidate = this.queue.slice();
            candidate[at] = { ...entry, naturalOf: target.attemptId, minGap: min };
            if (!this.validSpacing(candidate)) continue;
            this.queue = candidate;
            return true;
        }
        return false;
    }

    /**
     * Every pending repeat (injected or natural) sits at least its own gap after
     * the attempt it repeats, and no copy of its word is within that gap of it.
     */
    validSpacing(candidate) {
        const positions = new Map(candidate.map((entry, i) => [entry.attemptId, i]));
        for (let i = this.completed; i < candidate.length; i++) {
            const entry = candidate[i];
            if (!isRepeatLike(entry)) continue;
            const origin = positions.get(originOf(entry));
            if (origin === undefined || i - origin - 1 < entry.minGap) return false;
            if (this.crowded(candidate, i, entry.phrase, entry.minGap)) return false;
        }
        return true;
    }

    /** A copy of `phrase` other than position `at` within `gap` of it. */
    crowded(candidate, at, phrase, gap) {
        for (let j = Math.max(0, at - gap); j <= Math.min(candidate.length - 1, at + gap); j++) {
            if (j !== at && candidate[j].phrase === phrase) return true;
        }
        return false;
    }

    /** Whether `phrase` may sit at `pos` without crowding a pending repeat of the same word. */
    allowedAt(candidate, pos, phrase) {
        return candidate.every((other, at) => at < this.completed || !isRepeatLike(other)
            || other.phrase !== phrase || Math.abs(at - pos) > other.minGap);
    }

    /** Undo's projection. IDs are not part of it: they never roll back. */
    capture() {
        return {
            queue: this.queue, completed: this.completed, stopped: this.stopped, overtime: this.overtime,
            repeats: this.repeats, sources: this.sources,
            practiced: Array.from(this.practiced), clean: Array.from(this.clean),
            injected: Array.from(this.injected), mastered: Array.from(this.mastered),
            capped: Array.from(this.capped), unresolved: Array.from(this.unresolved.values(), row => ({ ...row })),
        };
    }

    restore(snap) {
        if (!snap) return;
        Object.assign(this, { queue: snap.queue, completed: snap.completed, stopped: snap.stopped,
            overtime: snap.overtime, repeats: snap.repeats, sources: snap.sources });
        this.practiced = new Set(snap.practiced);
        this.clean = new Map(snap.clean);
        this.injected = new Map(snap.injected);
        this.mastered = new Set(snap.mastered);
        this.capped = new Set(snap.capped);
        this.unresolved = new Map(snap.unresolved.map(row => [row.word, { ...row }]));
        // Restored IDs still count: a new attempt never reuses one.
        this.nextId = Math.max(this.nextId, ...snap.queue.map(entry => entry.attemptId));
    }

    report() {
        const counts = entries => {
            const by = new Map();
            entries.forEach(entry => by.set(entry.phrase, (by.get(entry.phrase) || 0) + 1));
            return Array.from(by, ([word, count]) => ({ word, count }));
        };
        const row = word => ({ word, count: this.injected.get(word) || 1 });
        const ahead = this.queue.slice(this.completed);
        return {
            kind: this.kind, stoppedReason: this.stopped,
            completedAttempts: this.completed, passLength: this.passLength,
            repeatCount: this.repeats, repeatBudget: this.budget,
            overtimeMistakes: this.overtime, runawayLimit: this.settings().runaway_limit,
            recycledCount: this.queue.filter(entry => entry.role === "recycled").length,
            freshCount: this.queue.filter(entry => entry.role === "fresh").length,
            mastered: Array.from(this.mastered).filter(word => !this.capped.has(word)).map(row),
            capped: Array.from(this.capped).map(row),
            unresolved: Array.from(this.unresolved.values(), item => ({ ...item })),
            pending: counts(ahead.filter(isRepeatLike)),
            pendingBuffers: counts(ahead.filter(entry => entry.role === "recycled" || entry.role === "fresh")),
            untouched: counts(this.queue.filter(entry => isOriginal(entry) && !this.practiced.has(entry.source))),
        };
    }
}


