// English word streams: which word ids a run gets, rolled in the browser. The
// server only stores the words (app/wordlists/english.sqlite) and returns them
// by id; the pool list comes from /api/practice/english/pools as
// { name, first_id, size, older } (older: words of the pool before it).
//
// A frequency pool after the first is a gacha banner (gacha.js):
//   featured - its new words (1k: ranks 501-1000), at POOL_RULES[name].rateRange
//   common   - the ranks between the easiest 500 and the new words
//              (1k has none: its common band is the easiest 500)
//   rare     - from 5k up, the easiest 500 words, held to 1-5% by pity
// "500", "310k" and any pool without a rule are a plain shuffled deck.
import { GachaBanner, UniformDeck } from "./gacha.js";

export const EASY = 500;
export const POOL_RULES = Object.freeze({
    "1k": { rateRange: [0.65, 0.85] },
    "5k": { rateRange: [0.70, 0.90] },
    "10k": { rateRange: [0.55, 0.80] },
    "25k": { rateRange: [0.60, 0.85] },
    "50k": { rateRange: [0.60, 0.80] },
    "60k": { rateRange: [0.45, 0.70] },
});

/** The bands of a pool, offsets counted from its first word; null for a plain deck. */
export function poolBands({ name, size, older }) {
    if (!POOL_RULES[name] || !older) return null;
    const featured = { offset: older, size: size - older };
    if (older <= EASY) return { featured, common: { offset: 0, size: older } };
    return { featured, common: { offset: EASY, size: older - EASY }, rare: { offset: 0, size: EASY } };
}

export class WordStream {
    /** @param {{name: string, first_id: number, size: number, older: number}} pool */
    constructor(pool, seed) {
        this.pool = pool;
        this.seed = String(seed);
        const bands = poolBands(pool);
        this.source = bands ? new GachaBanner(bands, POOL_RULES[pool.name], `${pool.name}|${this.seed}`)
            : new UniformDeck(pool.size, `${pool.name}|${this.seed}`);
        this.position = 0;
    }

    /** The next `count` pulls as { role, id }. */
    pulls(count) {
        this.position += count;
        return Array.from({ length: count }, () => {
            const { role, index } = this.source.pull();
            return { role, id: this.pool.first_id + index };
        });
    }

    /** The next `count` word ids. */
    next(count) {
        return this.pulls(count).map((pull) => pull.id);
    }
}
