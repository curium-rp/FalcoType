// Learning on English typed on Steno. The words come from the pool, not from a
// lesson, so there is nothing to move or reuse: a repeat that finds no ordinary
// slot is put after the last word, spaced by new pool words. Like a Drill, it
// plays Words: the pass is the run's word count, and fresh spacing words can
// extend it.
import { LearningRun, descriptor, isRepeatLike } from "./scheduler.js";

// Pool words held back for spacing, and the level that fetches more.
export const ENGLISH_RESERVE = 40;
const LOW = 20;

/** New pool words kept ready, since the pool answers asynchronously and a repeat cannot wait. */
export class EnglishSpacing {
    /** more(count): a promise of the pool's next `count` words, as entries. */
    constructor({ words = [], more }) {
        this.words = words.slice();
        this.more = more;
        this.loading = null;
    }

    /** Up to `count` held words not in `avoid`; they stay held until taken. */
    pick(count, avoid) {
        return this.words.filter(entry => !avoid.has(entry.phrase)).slice(0, count);
    }

    take(picked) {
        const used = new Set(picked);
        this.words = this.words.filter(entry => !used.has(entry));
        this.refill();
    }

    refill() {
        if (this.loading || this.words.length >= LOW) return;
        this.loading = this.more(ENGLISH_RESERVE)
            .then(words => { this.words.push(...words); })
            .catch(err => console.warn("[Learning] Spacing words not loaded:", err))
            .finally(() => { this.loading = null; });
    }
}

export function createEnglishRun(entries, { settings, spacing }) {
    return new LearningRun({ kind: "english", entries, settings,
        fallback: (run, index, target, repeat, draft) => tailSpacing(run, index, target, repeat, draft, spacing) });
}

// The repeat after the last word: the words left plus as few new ones as reach
// the minimum gap, more when an equal word crowds it. Only when the end is within
// the gap range: further away is no longer spacing.
function tailSpacing(run, index, target, repeat, draft, spacing) {
    const { min, max } = run.gaps();
    const rest = run.queue.length - index - 1;
    if (rest > max) return null;
    const placed = { ...repeat, minGap: min };
    const near = run.queue.slice(Math.max(index + 1, run.queue.length - max));
    const avoid = new Set([target.phrase, ...near.filter(isRepeatLike).map(entry => entry.phrase)]);
    const need = Math.max(0, min - rest);
    const words = spacing.pick(need + max, avoid);
    for (let count = need; count <= words.length; count++) {
        const fresh = words.slice(0, count).map((word, slot) => descriptor(word, { attemptId: -slot - 1, role: "fresh", reservedFor: placed.attemptId }));
        if (!run.validSpacing(run.queue.concat(fresh, placed))) continue;
        spacing.take(words.slice(0, count));
        return { queue: run.queue.concat(fresh.map(entry => ({ ...entry, attemptId: draft.id() })), placed), at: run.queue.length + count };
    }
    // The held words ran out (they are on their way) or all crowd the repeat.
    spacing.refill();
    return { reason: words.length < need ? "exhausted_unseen" : "blocked_spacing" };
}
