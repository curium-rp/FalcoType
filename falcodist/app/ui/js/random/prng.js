// Seeded randomness for FalcoType's random activities. Everything here is a
// pure function of its seed text, so a stream replays exactly from its seed:
//   hashSeed(text)   -> four 32-bit words (cyrb128)
//   createRandom(t)  -> sfc32 generator: float(), below(n), chance(p), between(a, b)
//   mix32(x)         -> MurmurHash3's 32-bit finalizer
//   newSeed()        -> 16 hex digits from the browser's crypto source

/** MurmurHash3 fmix32: every input bit reaches every output bit. */
export function mix32(value) {
    value >>>= 0;
    value ^= value >>> 16;
    value = Math.imul(value, 0x85ebca6b);
    value ^= value >>> 13;
    value = Math.imul(value, 0xc2b2ae35);
    value ^= value >>> 16;
    return value >>> 0;
}

/** cyrb128: four well-mixed 32-bit words from any text. */
export function hashSeed(text) {
    let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
    const source = String(text);
    for (let i = 0; i < source.length; i++) {
        const k = source.charCodeAt(i);
        h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
        h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
        h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
        h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
    }
    h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
    h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
    h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
    h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
    h1 ^= h2 ^ h3 ^ h4;
    h2 ^= h1;
    h3 ^= h1;
    h4 ^= h1;
    return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** An sfc32 generator seeded from `text`. */
export function createRandom(text) {
    let [a, b, c, d] = hashSeed(text);
    const uint32 = () => {
        const t = (((a + b) | 0) + d) | 0;
        d = (d + 1) | 0;
        a = b ^ (b >>> 9);
        b = (c + (c << 3)) | 0;
        c = (c << 21) | (c >>> 11);
        c = (c + t) | 0;
        return t >>> 0;
    };
    // Warm up so near-equal seeds part ways before the first draw.
    for (let i = 0; i < 12; i++) uint32();
    const float = () => uint32() / 4294967296;
    return {
        uint32,
        float,
        /** An integer in 0..n-1. */
        below: (n) => Math.floor(float() * n),
        /** True with probability p. */
        chance: (p) => float() < p,
        /** A float in [low, high). */
        between: (low, high) => low + (high - low) * float(),
    };
}

export function newSeed() {
    const bytes = new Uint8Array(8);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
