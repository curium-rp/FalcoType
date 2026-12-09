// @ts-check

// Plover's English system uses the same wordlist for Plover and Lapwing.
// Loaded on demand from /api/steno/dictionaries/source/share/wordlist
// (backed by userdata/theory/share/american_english_words.txt).
//
// Compact blocked front-coded table (ported from PloverRS orthography.rs):
// packs all ~339k English words into ~1.8 MB of Uint8Array/Uint32Array instead
// of ~24 MB of V8 Map + string objects.

const WORD_BLOCK = 32;
const textEncoder = new TextEncoder();

/** @type {Uint32Array | null} */
let blocks = null;
/** @type {Uint8Array | null} */
let data = null;
/** @type {Map<string, number> | null} */
let fallbackRanks = null;
let wordCount = 0;
/** @type {Promise<boolean> | null} */
let loadPromise = null;
let wordlistVersion = 0;

// Reusable scratch buffers for zero-allocation lookup.
const targetBuf = new Uint8Array(256);
let curBuf = new Uint8Array(256);

/** @param {Uint8Array} buf @param {number} pos @param {number} v @returns {number} */
function writeVarint(buf, pos, v) {
    while (v >= 0x80) {
        buf[pos++] = (v & 0x7F) | 0x80;
        v >>>= 7;
    }
    buf[pos++] = v;
    return pos;
}

/** @param {Uint8Array} a @param {number} aStart @param {number} aLen @param {Uint8Array} b @param {number} bStart @param {number} bLen @returns {number} */
function compareBytes(a, aStart, aLen, b, bStart, bLen) {
    const min = aLen < bLen ? aLen : bLen;
    for (let i = 0; i < min; i++) {
        const diff = a[aStart + i] - b[bStart + i];
        if (diff !== 0) return diff;
    }
    return aLen - bLen;
}

/** @param {string} text */
function loadFallbackMap(text) {
    const map = new Map();
    for (const rawLine of text.split(/\r?\n/u)) {
        const line = rawLine.trimEnd();
        if (!line) continue;
        const split = Math.max(line.lastIndexOf(" "), line.lastIndexOf("\t"));
        if (split <= 0) continue;
        const score = Number(line.slice(split + 1));
        if (!Number.isNaN(score)) map.set(line.slice(0, split), score);
    }
    blocks = null;
    data = null;
    fallbackRanks = map;
    wordCount = map.size;
}

/** @param {string} text */
export function setEnglishWordlistText(text) {
    blocks = null;
    data = null;
    fallbackRanks = null;
    wordCount = 0;
    wordlistVersion++;
    if (!text) return;
    // Small or test wordlists use a plain Map so non-integer/negative scores work too.
    if (text.length < 32768) {
        loadFallbackMap(text);
        return;
    }
    const src = textEncoder.encode(text);
    const len = src.length;
    let cap = Math.max(1024, (len / 12) | 0);
    let starts = new Int32Array(cap);
    let ends = new Int32Array(cap);
    let scores = new Int32Array(cap);
    let count = 0;

    let pos = 0;
    while (pos < len) {
        const lineStart = pos;
        let lineEnd = pos;
        while (lineEnd < len && src[lineEnd] !== 10) lineEnd++;
        pos = lineEnd + 1;
        // Trim trailing whitespace (CR, space, tab) matching trimEnd().
        let trimEnd = lineEnd;
        while (trimEnd > lineStart) {
            const b = src[trimEnd - 1];
            if (b === 13 || b === 32 || b === 9) trimEnd--;
            else break;
        }
        if (trimEnd <= lineStart) continue;
        // Find last space or tab.
        let split = trimEnd - 1;
        while (split > lineStart && src[split] !== 32 && src[split] !== 9) split--;
        if (split <= lineStart) continue;
        // Parse non-negative integer score; fall back to Map on floats/negatives.
        let score = 0;
        let digits = 0;
        let nonInt = false;
        for (let i = split + 1; i < trimEnd; i++) {
            const d = src[i] - 48;
            if (d < 0 || d > 9) { nonInt = true; break; }
            score = score * 10 + d;
            digits++;
        }
        if (nonInt || digits === 0 || score > 0x7FFFFFFF) {
            loadFallbackMap(text);
            return;
        }
        if (count === cap) {
            cap = (cap * 3) >> 1;
            const ns = new Int32Array(cap); ns.set(starts); starts = ns;
            const ne = new Int32Array(cap); ne.set(ends); ends = ne;
            const nr = new Int32Array(cap); nr.set(scores); scores = nr;
        }
        starts[count] = lineStart;
        ends[count] = split;
        scores[count] = score;
        count++;
    }
    if (!count) return;

    // Sort entry indices lexicographically by UTF-8 bytes; tie-break by original
    // file index so duplicate words keep the last rank (matching Map.set).
    const order = new Int32Array(count);
    for (let i = 0; i < count; i++) order[i] = i;
    order.sort((a, b) => {
        const cmp = compareBytes(src, starts[a], ends[a] - starts[a], src, starts[b], ends[b] - starts[b]);
        return cmp !== 0 ? cmp : a - b;
    });

    // Deduplicate in place, keeping the last rank for identical words.
    let unique = 0;
    for (let i = 0; i < count; i++) {
        const idx = order[i];
        if (unique > 0) {
            const prev = order[unique - 1];
            if (compareBytes(src, starts[prev], ends[prev] - starts[prev], src, starts[idx], ends[idx] - starts[idx]) === 0) {
                order[unique - 1] = idx;
                continue;
            }
        }
        order[unique++] = idx;
    }

    const blockCount = Math.ceil(unique / WORD_BLOCK);
    const blockOffsets = new Uint32Array(blockCount);
    let out = new Uint8Array(Math.max(1024, (len >> 1) + 4096));
    let outPos = 0;
    let prevStart = 0, prevLen = 0;
    for (let i = 0; i < unique; i++) {
        const idx = order[i];
        const wStart = starts[idx];
        const wLen = ends[idx] - wStart;
        const rank = scores[idx];
        let shared = 0;
        if (i % WORD_BLOCK === 0) {
            blockOffsets[i / WORD_BLOCK] = outPos;
        } else {
            const maxShared = prevLen < wLen ? prevLen : wLen;
            while (shared < maxShared && src[prevStart + shared] === src[wStart + shared]) shared++;
        }
        const suffixLen = wLen - shared;
        // Worst case: 3 varints (15 bytes) + suffixLen.
        if (outPos + suffixLen + 16 > out.length) {
            const grown = new Uint8Array(Math.max(out.length * 2, outPos + suffixLen + 4096));
            grown.set(out.subarray(0, outPos));
            out = grown;
        }
        outPos = writeVarint(out, outPos, shared);
        outPos = writeVarint(out, outPos, suffixLen);
        outPos = writeVarint(out, outPos, rank);
        out.set(src.subarray(wStart + shared, wStart + wLen), outPos);
        outPos += suffixLen;
        prevStart = wStart;
        prevLen = wLen;
    }
    blocks = blockOffsets;
    data = out.slice(0, outPos);
    wordCount = unique;
}

/** @returns {number} */
export function englishWordlistVersion() {
    return wordlistVersion;
}

/** @returns {Promise<boolean>} */
export function loadEnglishWordlist() {
    if (wordCount > 0) return Promise.resolve(true);
    if (!loadPromise) {
        loadPromise = fetch("/api/steno/dictionaries/source/share/wordlist", { cache: "no-store" })
            .then(async (response) => {
                if (!response.ok) {
                    loadPromise = null;
                    return false;
                }
                setEnglishWordlistText(await response.text());
                if (wordCount === 0) {
                    loadPromise = null;
                    return false;
                }
                return true;
            })
            .catch(() => {
                loadPromise = null;
                return false;
            });
    }
    return loadPromise;
}

/** @param {string} word @returns {number | undefined} */
export function englishOrthographyRank(word) {
    if (fallbackRanks) return fallbackRanks.get(word);
    if (!blocks || !data || !word) return undefined;

    /** @type {Uint8Array} */
    let target;
    let targetLen;
    if (word.length <= 64) {
        const res = textEncoder.encodeInto(word, targetBuf);
        if (res.read === word.length) {
            target = targetBuf;
            targetLen = res.written;
        } else {
            target = textEncoder.encode(word);
            targetLen = target.length;
        }
    } else {
        target = textEncoder.encode(word);
        targetLen = target.length;
    }

    const n = blocks.length;
    let lo = 0, hi = n;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        let p = blocks[mid];
        // Block head always has shared === 0 (1 byte).
        p++;
        let headLen = data[p++];
        if (headLen >= 0x80) {
            headLen &= 0x7F;
            let shift = 7, b;
            do { b = data[p++]; headLen |= (b & 0x7F) << shift; shift += 7; } while (b >= 0x80);
        }
        let rank = data[p++];
        if (rank >= 0x80) {
            rank &= 0x7F;
            let shift = 7, b;
            do { b = data[p++]; rank |= (b & 0x7F) << shift; shift += 7; } while (b >= 0x80);
        }
        const cmp = compareBytes(data, p, headLen, target, 0, targetLen);
        if (cmp < 0) lo = mid + 1;
        else if (cmp > 0) hi = mid;
        else return rank;
    }
    if (lo === 0) return undefined;
    const block = lo - 1;
    let p = blocks[block];
    const end = block + 1 < n ? blocks[block + 1] : data.length;
    while (p < end) {
        let shared = data[p++];
        if (shared >= 0x80) {
            shared &= 0x7F;
            let shift = 7, b;
            do { b = data[p++]; shared |= (b & 0x7F) << shift; shift += 7; } while (b >= 0x80);
        }
        let suffixLen = data[p++];
        if (suffixLen >= 0x80) {
            suffixLen &= 0x7F;
            let shift = 7, b;
            do { b = data[p++]; suffixLen |= (b & 0x7F) << shift; shift += 7; } while (b >= 0x80);
        }
        let rank = data[p++];
        if (rank >= 0x80) {
            rank &= 0x7F;
            let shift = 7, b;
            do { b = data[p++]; rank |= (b & 0x7F) << shift; shift += 7; } while (b >= 0x80);
        }
        const total = shared + suffixLen;
        if (total > curBuf.length) {
            const grown = new Uint8Array(Math.max(curBuf.length * 2, total));
            grown.set(curBuf);
            curBuf = grown;
        }
        for (let i = 0; i < suffixLen; i++) curBuf[shared + i] = data[p + i];
        p += suffixLen;
        const cmp = compareBytes(curBuf, 0, total, target, 0, targetLen);
        if (cmp === 0) return rank;
        if (cmp > 0) return undefined;
    }
    return undefined;
}
