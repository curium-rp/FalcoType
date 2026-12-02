// Scan pool words with the reverse lookup English on Steno uses (dev tool).
//
//     node scan_word_pool.mjs <words.json> <verdicts.json> [--theory lapwing] [--workers 4]
//
// words.json is a JSON array of words. Each is looked up as Practice's English on
// Steno looks it up (englishLookupRequest, the bundled dictionaries of the theory)
// and judged as it judges it (englishOutlineList): 1 when its hint is a word route,
// 0 when it is only spelled or has no route. verdicts.json maps word -> 1 | 0; it
// is read first and words already in it are skipped, and it is written as results
// come in, so a stopped scan resumes. build_word_pool.py drives this.
//
// Memory: one resolver holds ~160 MB live, but a long-lived scanner lets its heap
// grow far past that before collecting, and several of them fill the machine's
// RAM. So each scanner is a child process with a capped heap that scans one chunk
// and exits; the next chunk gets a fresh one. At most `workers` run at once
// (~0.4 GB each, HEAP_MB at most). A child that dies (a lookup past the cap kills
// V8) takes only itself: its word is retried alone with a bigger heap, and if that
// dies too it is reported and counted as not typeable; the rest of the chunk goes on.
import { fork } from "node:child_process";
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";

const FLUSH_EVERY = 2000;
// Words per child, each child's heap cap (MB), and the cap for a word retried alone.
const CHUNK = 5000, HEAP_MB = 1024, RETRY_HEAP_MB = 3072;

async function scanWords(theory, words) {
    const { runtime } = await import("../../../test/fixtures/steno-runtime.mjs");
    const { HelperResolver } = await import("../ui/js/steno/reverse-lookup.js");
    const { englishLookupRequest, englishOutlineList } = await import("../ui/js/practice/english-steno.js");
    const live = await runtime({ theory });
    const resolver = await HelperResolver.create(live.dict.getStenoDictionarySnapshot(), { yieldControl: async () => {} });
    const signal = new AbortController().signal;
    for (const word of words) {
        let verdict = 0;
        try {
            const result = await resolver.resolve(englishLookupRequest(word), { signal });
            const { list, spelled } = englishOutlineList((result.candidates || []).filter(path => !path.phrase));
            verdict = list.length && !spelled ? 1 : 0;
        } catch (error) {
            console.error(`[scan] ${word}: ${error.message}`);
        }
        // One message per word, so a child that dies leaves its word known.
        await new Promise(resolve => process.send([word, verdict], resolve));
    }
    resolver.dispose();
}

async function main() {
    const args = process.argv.slice(2), option = (name, fallback) => {
        const at = args.indexOf(name);
        return at < 0 ? fallback : args.splice(at, 2)[1];
    };
    const theory = option("--theory", "lapwing");
    const workers = Math.max(1, Number(option("--workers", Math.min(4, availableParallelism() - 2))));
    const [input, output] = args;
    if (!input || !output) throw new Error("usage: node scan_word_pool.mjs <words.json> <verdicts.json> [--theory lapwing] [--workers 4]");
    // No prototype: "constructor" is a word to scan, not a key every object has.
    const verdicts = Object.assign(Object.create(null), existsSync(output) ? JSON.parse(readFileSync(output, "utf8")) : {});
    const words = [...new Set(JSON.parse(readFileSync(input, "utf8")))].filter(word => !Object.hasOwn(verdicts, word));
    const save = () => { writeFileSync(`${output}.part`, JSON.stringify(verdicts)); renameSync(`${output}.part`, output); };
    console.error(`[scan] ${theory}: ${words.length} words to scan, ${Object.keys(verdicts).length} known, ${workers} workers`);
    if (!words.length) return;
    const started = Date.now(), failed = [];
    let done = 0, unsaved = 0;
    const record = (word, verdict) => {
        verdicts[word] = verdict; done++; unsaved++;
        if (unsaved < FLUSH_EVERY) return;
        unsaved = 0; save();
        const rate = done / ((Date.now() - started) / 1000);
        console.error(`[scan] ${done}/${words.length} (${rate.toFixed(0)}/s, ~${Math.round((words.length - done) / rate / 60)} min left)`);
    };
    // Scan `chunk` in one child; resolves with the words it didn't report.
    const run = (chunk, heap) => new Promise(resolve => {
        const child = fork(fileURLToPath(import.meta.url), ["--child", theory], { execArgv: [`--max-old-space-size=${heap}`], stdio: ["ignore", "inherit", "inherit", "ipc"] });
        const reported = new Set();
        child.on("message", ([word, verdict]) => { reported.add(word); record(word, verdict); });
        // "close", not "exit": every message the child sent has arrived by then.
        child.on("close", () => resolve(chunk.filter(word => !reported.has(word))));
        child.send(chunk);
    });
    const chunks = [];
    for (let at = 0; at < words.length; at += CHUNK) chunks.push(words.slice(at, at + CHUNK));
    // Each lane takes the next chunk when its child is done.
    await Promise.all(Array.from({ length: workers }, async () => {
        while (chunks.length) {
            const left = await run(chunks.shift(), HEAP_MB);
            if (!left.length) continue;
            // The child died on left[0]: that word alone with more room, the rest go on.
            const [word, ...rest] = left;
            if (rest.length) chunks.push(rest);
            if ((await run([word], RETRY_HEAP_MB)).length) { failed.push(word); record(word, 0); console.error(`[scan] ${word}: the lookup ran out of memory; counted as not typeable`); }
        }
    }));
    save();
    console.error(`[scan] done: ${done} words in ${Math.round((Date.now() - started) / 1000)} s${failed.length ? `; out of memory: ${failed.join(", ")}` : ""}`);
}

if (process.argv[2] === "--child") process.once("message", words => scanWords(process.argv[3], words).then(() => process.exit(0), error => { console.error(error); process.exit(1); }));
else main().catch(error => { console.error(error); process.exit(1); });
