// English activity: random words from one frequency tier (activity.english.pool),
// no lesson. Which words is rolled here, in the browser: one endless gacha
// stream per tier for the page's life (random/word-streams.js), so a restart
// takes the next words and coming back to a tier continues its stream. The
// server only turns the rolled ids into words (/api/practice/english/words).
// It is typed on QWERTY (Book's engine, english-qwerty.js) or Steno (a drill
// whose outlines come from reverse lookup, english-steno.js; with no Plover
// link, simple steno in Book's engine).
import { fetchJSON } from "../core/api.js";
import { getZone } from "../core/settings-zones.js";
import { newSeed } from "../random/prng.js";
import { WordStream } from "../random/word-streams.js";
import { hasRawStenoStream } from "../steno-app/steno-engine.js";

export const ENGLISH_POOLS = ["500", "1k", "5k", "10k", "25k", "50k", "60k", "310k"];
const MAX_BATCH = 5000;
// A time run gets enough words for 300 wpm; past them the block reshuffles.
const WORDS_PER_SECOND = 5;

export const isEnglishActivity = () => getZone("app.startup").activity === "english";
export const englishPool = () => getZone("activity.english").pool;
export const englishInput = () => getZone("activity.english").input;
/** How English is typed now: "qwerty"; "steno", a drill on raw strokes; or
 *  "steno_text", simple steno in Book's engine while Plover has no link. Learning
 *  is a drill, so English with Learning stays one (and waits for the link). */
export const englishEngine = () => englishInput() === "qwerty" ? "qwerty" :
    hasRawStenoStream() || getZone("app.startup").learning ? "steno" : "steno_text";

const streams = new Map();
let poolList = null;

async function poolsByName() {
    // A failed load is not kept, so the next run asks again.
    poolList ||= fetchJSON("/api/practice/english/pools")
        .then(({ pools }) => new Map(pools.map((pool) => [pool.name, pool])))
        .catch((err) => { poolList = null; throw err; });
    return poolList;
}

/** A new stream over one tier with a fresh seed, apart from the runs' streams. */
export async function newEnglishStream(pool) {
    const meta = (await poolsByName()).get(pool);
    if (!meta) throw new Error(`Unknown English pool ${pool}`);
    return new WordStream(meta, newSeed());
}

async function streamFor(pool) {
    if (!streams.has(pool)) {
        const stream = await newEnglishStream(pool);
        if (!streams.has(pool)) streams.set(pool, stream);
    }
    return streams.get(pool);
}

/** The words of `ids`, in order. */
export async function englishWordsById(ids) {
    const { words } = await fetchJSON("/api/practice/english/words", { method: "POST", body: JSON.stringify({ ids }) });
    return words;
}

export function englishBatchSize(run) {
    const wanted = run.target === "time" ? run.time_seconds * WORDS_PER_SECOND : run.words;
    return Math.min(MAX_BATCH, Math.max(1, Math.ceil(wanted)));
}

// The next `count` words of the tier's stream, as Practice entries.
export async function nextEnglishWords(pool, count) {
    const words = await englishWordsById((await streamFor(pool)).next(count));
    return words.map((phrase) => ({ phrase, stroke: "" }));
}
