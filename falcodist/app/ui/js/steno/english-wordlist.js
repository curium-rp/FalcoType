// @ts-check

// Plover's English system uses the same wordlist for Plover and Lapwing.
// Loaded on demand from /api/steno/dictionaries/source/share/wordlist
// (backed by userdata/theory/share/american_english_words.txt).
/** @type {Map<string, number>} */
const ranks = new Map();
/** @type {Promise<boolean> | null} */
let loadPromise = null;

/** @param {string} text */
export function setEnglishWordlistText(text) {
    ranks.clear();
    if (!text) return;
    for (const rawLine of text.split(/\r?\n/u)) {
        const line = rawLine.trimEnd();
        if (!line) continue;
        const split = Math.max(line.lastIndexOf(" "), line.lastIndexOf("\t"));
        if (split <= 0) continue;
        const score = Number(line.slice(split + 1));
        if (!Number.isNaN(score)) ranks.set(line.slice(0, split), score);
    }
}

/** @returns {Promise<boolean>} */
export function loadEnglishWordlist() {
    if (ranks.size > 0) return Promise.resolve(true);
    if (!loadPromise) {
        loadPromise = fetch("/api/steno/dictionaries/source/share/wordlist", { cache: "no-store" })
            .then(async (response) => {
                if (!response.ok) {
                    loadPromise = null;
                    return false;
                }
                setEnglishWordlistText(await response.text());
                if (ranks.size === 0) {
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
    return ranks.get(word);
}
