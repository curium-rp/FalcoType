// A seeded, endless, random-access shuffle of the indexes 0..size-1.
//
// new ShuffledSequence(size, seed).indexAt(position) is a pure function of
// (size, seed, position): nothing is stored but a few cached round keys, so a
// 310k-word band costs the same as a 500-word one.
//
// The stream is a chain of rounds. Each round is one full permutation, so an
// index never repeats inside a round and every index comes up exactly once per
// round; each round has its own keys, so rounds are unrelated orders.
//
// A permutation is computed, not stored: a Feistel network over the two-digit
// mixed-radix form of an index (index = left * b + right, left < a, right < b,
// a * b >= size), with cycle walking for the few values a * b has beyond size.
//
// Round seams: a new permutation may replay, in its first positions, an index
// the previous round ended on. The first 2 * gap positions of every round after
// the first are reordered so the indexes the previous round ended on (its last
// `gap`) come after the others. Any index is then at least `gap` positions away
// from its previous use, across the whole stream.
import { createRandom, mix32 } from "./prng.js";

const ROUNDS = 10;
export const GAP = 128;
const CACHE = 4;

function remember(cache, key, make) {
    if (cache.has(key)) return cache.get(key);
    const value = make();
    cache.set(key, value);
    if (cache.size > CACHE) cache.delete(cache.keys().next().value);
    return value;
}

export class ShuffledSequence {
    constructor(size, seed) {
        if (!Number.isInteger(size) || size < 1) throw new RangeError("size must be a whole number of at least 1");
        this.size = size;
        this.seed = String(seed);
        let root = Math.floor(Math.sqrt(size - 1));
        while (root * root > size - 1) root--;
        while ((root + 1) * (root + 1) <= size - 1) root++;
        this.a = root + 1;
        this.b = Math.ceil(size / this.a);
        // The reordered head (2 * gap) and the previous round's tail (gap) must not overlap.
        this.gap = Math.min(GAP, Math.floor(size / 3));
        this.keyCache = new Map();
        this.headCache = new Map();
    }

    roundKeys(round) {
        return remember(this.keyCache, round, () => {
            const random = createRandom(`${this.size}|${round}|${this.seed}`);
            return Array.from({ length: ROUNDS }, () => random.uint32());
        });
    }

    /** The index at `offset` of a round's permutation, before seam reordering. */
    permute(round, offset) {
        const { a, b, size } = this;
        const keys = this.roundKeys(round);
        let value = offset;
        for (;;) {
            let left = Math.floor(value / b), right = value % b;
            for (let step = 0; step < ROUNDS; step++) {
                if (step % 2) right = (right + mix32(keys[step] + left)) % b;
                else left = (left + mix32(keys[step] + right)) % a;
            }
            value = left * b + right;
            if (value < size) return value;
        }
    }

    /** The first 2 * gap indexes of a round, the previous round's last `gap` moved behind the rest. */
    seamHead(round) {
        return remember(this.headCache, round, () => {
            const { gap, size } = this;
            const recent = new Set();
            for (let offset = size - gap; offset < size; offset++) recent.add(this.permute(round - 1, offset));
            const window = [];
            for (let offset = 0; offset < 2 * gap; offset++) window.push(this.permute(round, offset));
            return [...window.filter((index) => !recent.has(index)), ...window.filter((index) => recent.has(index))];
        });
    }

    indexAt(position) {
        if (!Number.isInteger(position) || position < 0) throw new RangeError("position must be a whole number, not negative");
        const round = Math.floor(position / this.size), offset = position % this.size;
        if (round && offset < 2 * this.gap) return this.seamHead(round)[offset];
        return this.permute(round, offset);
    }

    indexes(position, count) {
        return Array.from({ length: count }, (_, step) => this.indexAt(position + step));
    }
}
