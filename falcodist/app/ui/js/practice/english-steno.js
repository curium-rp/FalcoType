// English on Steno: pool words have no authored outlines, so each word's outlines
// come from Book's reverse lookup (HelperResolver), and the word is then drilled
// like a lesson row. Every outline is a real dictionary path, played forward with
// only the operations Practice's formatter has, so no retro, sentence, newline or
// mode command is suggested for a word typed on its own.
//
// Lookups run in the background, the word being typed first, then the next ones.
// Until a word's lookup is back, Practice's own dictionary lookup stands in for
// grading only; the board waits (pending) so the stand-in, a fingerspelling while
// the dictionary loads or the index builds, never flashes as the hint. If reverse lookup is
// unavailable, the stand-in is the hint.
// Results are kept per word for the dictionary generation, so a pool's words are
// looked up once.
import { getStenoDictionarySnapshot } from "../steno-app/steno-dict.js";
import { HelperResolver, orderHelperPaths } from "../steno/index.js";

// What Practice's (Normal) formatter does.
const PRACTICE_CAPABILITIES = Object.freeze(["text", "attachment", "attach", "glue", "suffix", "case", "undo", "word-end"]);
// Words looked up ahead of the current one, and words kept.
const AHEAD = 20, KEEP = 4096;

/** One pool word typed on its own, from nothing, as Practice types it after a word boundary. */
export function englishLookupRequest(word) {
    const length = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(word)].length;
    return { text: word, start: 0, end: length, run_end: length, word_start: 0, word_end: length,
        phrase_ends: [], symbol_ends: [], lookahead_end: length, phrase_mode: "auto", preference: "short",
        format: { before: "\n", editable_start: 1 }, strokes: "",
        capabilities: PRACTICE_CAPABILITIES, whitespace: "book", punctuation_mode: "strict" };
}

/** A pool word's outlines in hint order (tiers, then Short/Long) from its lookup's
 *  word paths (no phrase), each outline's route, and whether the hint is spelled
 *  (no word route): what Practice shows, and what the pool build
 *  (code/scan_word_pool.mjs) keeps a word by. */
export function englishOutlineList(paths, preference = "short") {
    // A word typed on its own needs no case command when an outline writes it
    // as it is (HRO*ER/#-T is not a way to write "the" next to -T).
    const plain = paths.filter(path => !path.case_command);
    const ordered = orderHelperPaths(plain.length ? plain : paths, preference);
    const routes = new Map();
    for (const path of ordered) if (!routes.has(path.outline)) routes.set(path.outline, path);
    return { list: [...routes.keys()], paths: routes, spelled: !!ordered.length && ordered[0].guidance_rank > 0 };
}

function snapshotUsable(snapshot) {
    if (!snapshot || snapshot.complete === false || snapshot.installed === false) return false;
    if (Array.isArray(snapshot.files)) {
        const totalEntries = snapshot.files.reduce((sum, file) => sum + (file.entries || 0), 0);
        if (snapshot.files.length > 0 && totalEntries > 0) return true;
        if (!snapshot.sources?.some(source => Object.keys(source?.entries || {}).length > 0)) return false;
    }
    if (Array.isArray(snapshot.sources)) {
        return snapshot.sources.some(source => Object.keys(source?.entries || {}).length > 0);
    }
    return true;
}

export class EnglishOutlines {
    /** getTheory: Layout's theory. onReady(word): a word's outlines arrived (null: lookup unavailable, every word). */
    constructor({ getTheory, getSnapshot = getStenoDictionarySnapshot, createResolver = (snapshot, options) => HelperResolver.create(snapshot, options),
        onReady = () => {} }) {
        Object.assign(this, { getTheory, getSnapshot, createResolver, onReady });
        this.paths = new Map(); this.queue = []; this.dictionary = ""; this.resolver = null; this.build = null; this.job = null;
        this.unavailable = false;
    }

    // The dictionary the outlines belong to; a new one drops them all.
    current() {
        const snapshot = this.getSnapshot();
        if (!snapshotUsable(snapshot) || snapshot.theory !== this.getTheory()) return null;
        const key = `${snapshot.theory}:${snapshot.generation}`;
        if (key !== this.dictionary) { this.release(); this.dictionary = key; }
        return snapshot;
    }

    /** Changes when the word's outlines arrive or the dictionary changes. */
    stamp(word) { return `${this.dictionary}:${this.paths.has(word) ? 1 : this.unavailable ? 2 : 0}`; }

    /** The word's lookup is still coming: its hint waits instead of showing a stand-in.
     *  That includes a fresh start, while the dictionary itself is loading (no
     *  snapshot yet, or one for another theory); a dictionary that failed to load
     *  (complete: false) has no lookup coming, so the stand-in shows. */
    pending(word) {
        if (!word || this.unavailable) return false;
        const snapshot = this.getSnapshot();
        if (!snapshot || snapshot.theory !== this.getTheory()) return true;
        if (snapshot.complete === false) return false;
        if (!snapshotUsable(snapshot)) return true;
        return !!this.current() && !this.paths.has(word);
    }

    /** The word's outlines in hint order (tiers, then Short/Long), or null while not looked up.
     *  paths: each outline's route, whose dictionary parts the board lists by. */
    outlines(word, preference = "short") {
        if (!this.current()) return null;
        const paths = this.paths.get(word);
        return paths ? englishOutlineList(paths, preference) : null;
    }

    /** Look up words[index] and the words after it, the current one first. */
    want(words, index) {
        if (!this.current()) return;
        const wanted = [...new Set(words.slice(Math.max(0, index), index + AHEAD).filter(word => word && !this.paths.has(word)))];
        this.queue = wanted;
        if (wanted.length && !this.job) this.job = this.pump().finally(() => { this.job = null; });
    }

    async pump() {
        while (this.queue.length) {
            const snapshot = this.current();
            if (!snapshot) { this.queue = []; return; }
            let resolver;
            try { resolver = await this.prepare(snapshot); }
            catch (error) {
                this.queue = [];
                if (error.name === "AbortError") return;
                console.warn("[English] Reverse lookup unavailable:", error);
                this.unavailable = true; this.onReady(null); return;
            }
            const word = this.queue.shift();
            if (!word || this.paths.has(word) || resolver !== this.resolver) continue;
            try {
                const result = await resolver.resolve(englishLookupRequest(word), { signal: this.build.controller.signal });
                if (resolver !== this.resolver) continue;
                this.paths.set(word, Object.freeze((result.candidates || []).filter(path => !path.phrase)));
                if (this.paths.size > KEEP) this.paths.delete(this.paths.keys().next().value);
                this.onReady(word);
            } catch (error) {
                if (error.name === "AbortError") return;
                console.warn(`[English] Reverse lookup failed for "${word}":`, error);
                this.paths.set(word, Object.freeze([]));
                this.onReady(word);
            }
            // Let input and paint run between words.
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }

    // One index per dictionary generation, shared by every lookup until released.
    prepare(snapshot) {
        if (this.resolver && !this.resolver.disposed) return Promise.resolve(this.resolver);
        if (this.build?.promise) return this.build.promise;
        const build = { controller: new AbortController() };
        this.build = build;
        build.promise = Promise.resolve().then(() => this.createResolver(snapshot, { signal: build.controller.signal })).then(resolver => {
            if (this.build !== build || build.controller.signal.aborted) { resolver.dispose(); throw new DOMException("English lookup retired", "AbortError"); }
            this.resolver = resolver; return resolver;
        }).finally(() => { if (this.build === build) build.promise = null; });
        return build.promise;
    }

    /** Leave English Steno, or a new dictionary: stop lookups and free the index. */
    release() {
        this.queue = [];
        this.build?.controller.abort(); this.build = null;
        this.resolver?.dispose(); this.resolver = null;
        this.paths.clear(); this.dictionary = ""; this.unavailable = false;
    }
}
