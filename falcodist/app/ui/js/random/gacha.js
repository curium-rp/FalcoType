// Gacha-style band picking: every pick is a "pull" that first rolls a band
// (like a rarity), then takes that band's next unused index. Each band draws
// from its own ShuffledSequence in order, so no band repeats an index until it
// has used them all, however the rolls fall.
//
// Roles, with the gacha rule each one follows:
//   featured - the rate-up band. Its rate is rolled per banner from
//              `rateRange` (two dice averaged: mostly middling, sometimes an
//              edge) and holds for a banner of `bannerLength` pulls, then a
//              new banner rolls a new rate. So the mix drifts, never one rate.
//   common   - what the featured band leaves.
//   rare     - optional pity band. Locked out for `cooldown` pulls after it
//              hits, then `base` chance, rising by `softStep` per pull from
//              `softPity` on (soft pity), certain at `hardPity` (hard pity).
//              Its share therefore stays between 1/hardPity and 1/cooldown.
//              The pity counter starts at a random point, as if carried over.
// Streak breaker (featured vs common): after `streak.featured` featured pulls
// in a row, each further one moves `streak.bonus` of chance to common, and
// after `streak.common` common pulls in a row the same for featured.
//
// A banner is a pure function of (bands, rules, seed): it replays from its seed.
import { createRandom } from "./prng.js";
import { ShuffledSequence } from "./shuffle.js";

export const RARE_PITY = Object.freeze({ cooldown: 20, base: 0.015, softPity: 35, softStep: 0.06, hardPity: 60 });
export const STREAK = Object.freeze({ featured: 8, common: 3, bonus: 0.12 });
export const BANNER_LENGTH = Object.freeze([20, 60]);

class Band {
    constructor(role, offset, size, seed) {
        this.role = role;
        this.offset = offset;
        this.size = size;
        this.sequence = new ShuffledSequence(size, `${seed}|${role}`);
        this.drawn = 0;
    }

    take() {
        return this.offset + this.sequence.indexAt(this.drawn++);
    }
}

/** One band, no rolls: every index once per round, in seeded order. */
export class UniformDeck {
    constructor(size, seed) {
        this.band = new Band("featured", 0, size, seed);
    }

    pull() {
        return { role: "featured", index: this.band.take() };
    }
}

export class GachaBanner {
    /**
     * @param {{featured: {offset: number, size: number}, common: {offset: number, size: number}, rare?: {offset: number, size: number}}} bands
     * @param {{rateRange: [number, number], bannerLength?: [number, number], rare?: object, streak?: object}} rules
     */
    constructor(bands, rules, seed) {
        this.seed = String(seed);
        this.random = createRandom(`gacha|${this.seed}`);
        this.bands = {};
        for (const [role, band] of Object.entries(bands)) {
            if (band) this.bands[role] = new Band(role, band.offset, band.size, this.seed);
        }
        if (!this.bands.featured || !this.bands.common) throw new Error("a banner needs a featured and a common band");
        this.rateRange = rules.rateRange;
        this.bannerLength = rules.bannerLength || BANNER_LENGTH;
        this.pity = this.bands.rare ? { ...RARE_PITY, ...rules.rare } : null;
        this.streak = { ...STREAK, ...rules.streak };
        this.sinceRare = this.pity ? this.random.below(this.pity.hardPity) : 0;
        this.bannerLeft = 0;
        this.rate = 0;
        this.last = "";
        this.run = 0;
    }

    /** A new banner: the featured rate for the next stretch of pulls. */
    rollBanner() {
        const [low, high] = this.rateRange;
        this.rate = low + (high - low) * (this.random.float() + this.random.float()) / 2;
        const [shortest, longest] = this.bannerLength;
        this.bannerLeft = shortest + this.random.below(longest - shortest + 1);
    }

    rareChance() {
        const { cooldown, base, softPity, softStep, hardPity } = this.pity;
        const since = this.sinceRare + 1;
        if (since <= cooldown) return 0;
        if (since >= hardPity) return 1;
        return since < softPity ? base : Math.min(1, base + softStep * (since - softPity + 1));
    }

    featuredChance() {
        const { featured, common, bonus } = this.streak;
        let chance = this.rate;
        if (this.last === "featured" && this.run >= featured) chance -= bonus * (this.run - featured + 1);
        if (this.last === "common" && this.run >= common) chance += bonus * (this.run - common + 1);
        return Math.min(1, Math.max(0, chance));
    }

    /** One pick: { role, index } with index counted from the first band's offset. */
    pull() {
        if (this.bannerLeft <= 0) this.rollBanner();
        this.bannerLeft--;
        let role;
        if (this.pity && this.random.chance(this.rareChance())) {
            role = "rare";
            this.sinceRare = 0;
        } else {
            role = this.random.chance(this.featuredChance()) ? "featured" : "common";
            if (this.pity) this.sinceRare++;
            // A rare pull sits outside the featured/common streak.
            this.run = role === this.last ? this.run + 1 : 1;
            this.last = role;
        }
        return { role, index: this.bands[role].take() };
    }
}
