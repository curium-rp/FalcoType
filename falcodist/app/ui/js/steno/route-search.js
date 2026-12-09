// Routes the dictionary does not hold as one entry: a case command plus a word,
// stem + suffix, phrase briefs with a case command, joined words, spelling and
// bounded composition. Every limit here applies to these built routes only; the
// resolver lists dictionary outlines before this search starts.
import { prepareStenoFormat } from "./format.js";
import { formatKeys, parseStrokeKeys } from "./keys.js";
import { helperCharacters } from "./text.js";
import { isTaughtOutline } from "./lesson-outlines.js";
import { stenoSuffixRuleSpellings } from "./orthography.js";

export const abort = signal => { if (signal?.aborted) throw new DOMException("Helper lookup retired", "AbortError"); };
export const sentenceEnd = text => /(?:[.!?]["'’”»\)\]]*|\n)\s*$/u.test(text);
// The book's start, or just after an Enter: where KPA* starts the typing.
export const paragraphStart = text => /(?:^|\n)\s*$/u.test(text || "");
// The roots a piece of the target may be, before an ending respells it: make
// (mak + ing), city (citi + es, citie + s), box (boxe + s), stop (stopp + ing).
const stemVariants = part => new Set([part, `${part}e`, part.replace(/i$/u, "y"), part.replace(/ie$/u, "y"),
    part.replace(/e$/u, ""), part.replace(/(.)\1$/u, "$1"), part.replace(/y$/u, "ie")].filter(Boolean));

export async function searchRoutes(search) {
    const { resolver, run, signal, request, context, all, text, end, goal, prefix, limits, policy, whitespace, paragraphWrap, phraseEnds, templateSeeds, prepare,
        candidates, canonical, recordsFor, evaluate, accept, shouldYield, yieldSearch, listing } = search;
    const hasDirect = candidates.size > 0;
    // A whole dictionary word already writes this target from here, with any
    // capital already pending, so it needs no case command in front.
    const written = [...candidates.values()].some(path => !path.phrase && !path.guidance_rank && !path.composition_rank);
    // A verified word route for this span: a whole entry, a case command + word,
    // stem + ending, prefix + word, a chain or a join (not spelling, not a phrase).
    // Once one exists the search adds no more pieces: the broad walk would only
    // glue commands and spelled letters onto the same word (date + SP + S*).
    const worded = () => [...candidates.values()].some(path => !path.phrase && !path.guidance_rank);
    // No entry writes this symbol (½), so no search can reach it. Letters and
    // digits can come from orthography (happy + ness writes an i) or number strokes.
    if (!hasDirect && [...goal].some(character => !/[\p{L}\p{Nd}\s]/u.test(character) && !resolver.writable.has(character) && !recordsFor(character).length)) return;
    const punctuation = /[\p{P}\p{S}]+$/u.exec(goal)?.[0] || "";
    const core = punctuation ? goal.slice(0, -punctuation.length) : goal;
    // A word stands on its own when nothing attaches it on either side. {^it} is
    // the ending "-it", {pre^} a prefix and {&i} a spelled letter, not a standalone
    // word root; a case command in front or an ending after never makes them one.
    const standsAlone = record => {
        for (const op of record.entry.ops) {
            if (op.type === "attach") return false;
            // A glued number ({&0}, a number stroke) is still a root: 80 + {^s}.
            if (op.type === "text" && /\S/u.test(op.text)) return !op.left && !op.right && !(op.glue && /\p{L}/u.test(op.text));
        }
        return false;
    };
    const typed = record => prefix.length && record.steps.every((stroke, i) => prefix[i] === stroke);
    // A symbol system's strokes (Emily's SKWH*, SKWHE {*!}) belong to marks, so no
    // built word route uses one, unless the writer already typed it.
    const forWords = record => !resolver.symbolSystems.has(record.source) || typed(record);
    // Case commands that may lead a word, one per effect: KPA and SKWR-F do the
    // same, so only one is tried, the lesson's when it taught one, else the
    // fewest keys. A symbol system's strokes (Emily's SKWH*) belong to marks,
    // not words. A command the writer already typed is always followed.
    const caseEffects = new Map(), typedCommands = [];
    // A capital already pending (after "."): a plain Enter that carries it (Lapwing
    // R-R {^~|\n^}, Plover R-R {#Return}{^}) does what Enter+cap does with no extra
    // capital, so at a paragraph wrap it is the Enter offered, before R*R.
    const carried = context.case_next === "cap";
    const explicitCap = record => record.entry.ops.some(op => op.type === "case");
    for (const record of resolver.commands) {
        if (shouldYield()) await yieldSearch();
        if (!explicitCap(record) && !(carried && record.entry.text.includes("\n"))) continue;
        // A typed command is followed wherever it was typed, even an Enter that
        // Book graded a misplaced miss: the hint goes on from the state it left.
        if (typed(record)) { typedCommands.push(record); continue; }
        // Enter+cap (R*R) is suggested only where a paragraph wraps, which is
        // always a sentence end. Elsewhere it is never offered.
        if (record.entry.text.includes("\n") && (!paragraphWrap || !sentenceEnd(context.text))) continue;
        if (resolver.symbolSystems.has(record.source)) continue;
        const effect = resolver.commandEffect(record.entry, context);
        if (!effect?.format.case_next) continue;
        const kept = caseEffects.get(effect.signature);
        const plainEnter = row => carried && row.entry.text.includes("\n") && !explicitCap(row);
        if (!kept || plainEnter(record) && !plainEnter(kept) ||
            plainEnter(record) === plainEnter(kept) && !isTaughtOutline(resolver.theory, kept.outline) && isTaughtOutline(resolver.theory, record.outline))
            caseEffects.set(effect.signature, record);
    }
    // Commands are sorted shortest first, so the kept order stays plainest first.
    const caseCommands = [...typedCommands, ...resolver.commands.filter(record => [...caseEffects.values()].includes(record))];
    // A one-stroke command can also be written as two: KPA* ({^}{-|}) is SP-S
    // ({^^}) then KPA ({-|}). A pair of plain commands, an attach and a case,
    // in either order, is kept when the formatter gives it exactly the effect of
    // a one-stroke command offered here. It is an accepted, lower alternative (two
    // formatting strokes) and the hover names it; an order that loses the
    // capital (KPA then SP-S, where the attach drops it) is not the same, so it
    // is not offered.
    // The lesson's attach (SP-S) first; a symbol system's starter (SKWH) is a mark's, not a word's.
    const attaches = resolver.commands.filter(record => record.steps.length === 1 && record.entry.ops.length &&
        record.entry.ops.every(op => op.type === "attach") && !resolver.symbolSystems.has(record.source))
        .sort((a, b) => Number(isTaughtOutline(resolver.theory, b.outline)) - Number(isTaughtOutline(resolver.theory, a.outline))).slice(0, 2);
    const bundleLeads = [];
    {
        const singles = new Set(caseEffects.keys());
        const cases = caseCommands.filter(record => record.steps.length === 1 && record.entry.ops.every(op => op.type === "case"));
        const seen = new Set();
        for (const attach of attaches) for (const caseRecord of cases) for (const pair of [[attach, caseRecord], [caseRecord, attach]]) {
            const first = resolver.commandEffect(pair[0].entry, context);
            const second = first && resolver.commandEffect(pair[1].entry, first.format);
            if (!second?.format.case_next || !singles.has(second.signature)) continue;
            // One bundle per effect and order: the first attach found (the lesson's) is kept.
            const key = `${second.signature}|${pair[0] === attach ? "attach-first" : "case-first"}`;
            if (seen.has(key)) continue;
            seen.add(key);
            bundleLeads.push([...pair[0].steps, ...pair[1].steps]);
        }
    }
    // An outline in another case needs its command (-T for "The"), and stays a
    // valid way to write the word. One already in this case gets a command only
    // when no outline writes the span alone, at a paragraph wrap's Enter, or
    // when the writer typed it. A command that changes nothing is padding.
    const neededCommands = caseCommands.filter(record => typed(record) || paragraphWrap && record.entry.text.includes("\n"));
    const otherCase = (record, span) => record.entry.text.normalize("NFC") !== span;
    const repairCommands = [], repairCounts = new Map();
    if (!written && (context.case_next || context.case_mode || context.upper_carry || context.attach_next || context.glue)) for (const record of resolver.commands) {
        if (shouldYield()) await yieldSearch();
        // An Enter is never offered merely to cancel pending case.
        if (record.entry.ops.some(op => op.type === "case") || record.entry.text.includes("\n") || !forWords(record)) continue;
        const effect = resolver.commandEffect(record.entry, context);
        if (!effect || effect.format.case_next) continue;
        const count = repairCounts.get(effect.signature) || 0;
        if (count < 2) { repairCommands.push(record); repairCounts.set(effect.signature, count + 1); }
    }
    // Seed ordinary word + suffix + punctuation before the broad search.
    // A valid bully/ing/comma path should not lose its budget to unrelated
    // formatting aliases. Every seed still goes through effective forward
    // lookup, orthography, immutable boundaries and capability verification.
    const seedBudget = Math.min(limits.evaluations, run.evaluations + Math.min(768, Math.floor(limits.evaluations / 4)));
    const seedRoutes = Math.min(limits.candidates, 16);
    const tails = punctuation ? recordsFor(punctuation).slice(0, resolver.limits.alternatives).map(row => row.steps) : [[]];
    const allLeads = [[], ...caseCommands.map(row => row.steps), ...bundleLeads, ...repairCommands.map(row => row.steps)];
    const plainLeads = written ? [[], ...neededCommands.map(row => row.steps)] : allLeads;
    // Whether any of these routes is now a candidate. `meta` marks how it was
    // built (a folded ending), which the formatter's result can't always tell. An
    // ending's other stroke (meta.alias: -S after -Z) is no new route, so the
    // route cap doesn't stop it; accept still drops it if its first stroke was.
    const seed = async (lexical, budget = seedBudget, leads = plainLeads, meta = null) => {
        let found = false;
        for (const leading of leads) for (const tail of tails) {
            if (run.evaluations >= budget || run.routes >= seedRoutes && !meta?.alias) return found;
            const steps = [...leading, ...lexical, ...tail];
            if (steps.length > limits.steps || !prefix.every((stroke, index) => steps[index] === stroke)) continue;
            if (accept(steps, evaluate(steps), end, meta) && candidates.has(steps.join("/"))) found = true;
            if (shouldYield()) await yieldSearch();
        }
        return found;
    };
    // A one-key ending (-S, -Z, -D, -G) may also fold into the stroke before it:
    // TKRAUFT/-S or TKRAUFTS. The formatter decides whether the fold means the same.
    // It folds only into a stroke that writes the word: the caller passes the
    // root's (or an ending's) own strokes, never a command's (HRO*ER, SP).
    const folded = (steps, ending) => {
        const keys = ending.steps.length === 1 && parseStrokeKeys(ending.steps[0]), before = steps.length && parseStrokeKeys(steps.at(-1));
        if (keys?.size !== 1 || !before || !["-Z", "-D", "-S", "-G"].includes([...keys][0]) || before.has([...keys][0])) return null;
        return [...steps.slice(0, -1), formatKeys(new Set([...before, ...keys]))];
    };
    // Commands that join two whole words with no space: one before the second word
    // (letter {^^} press, SP {^}), or a retro one after it (letter press {*!}).
    // From the effective commands, so an override removing one removes its routes.
    const joins = resolver.commands.filter(row => forWords(row) && row.entry.ops.length === 1 && row.entry.ops[0].type === "attach").slice(0, 2);
    const retroJoins = resolver.commands.filter(row => forWords(row) && row.entry.ops.length === 1 && row.entry.ops[0].type === "retro_space" && !row.entry.ops[0].insert).slice(0, 2);
    const chain = async (letters, isPrefix, allowJoin = false) => {
        const word = letters.join("").toLowerCase(), budget = Math.min(limits.evaluations, run.evaluations + 512), keep = 3, keepOff = 2;
        const isEnding = row => row.entry.ops.length === 1 && row.entry.ops[0].type === "text" && row.entry.ops[0].suffix;
        // Prefer lower-case dictionary entries over capitalized proper nouns so
        // a proper noun (#TKPWOR "Gore") never crowds out the plain root (TKPWOR).
        const lowerFirst = rows => [...rows.filter(row => row.entry.text === row.entry.text.toLowerCase()),
            ...rows.filter(row => row.entry.text !== row.entry.text.toLowerCase())];
        // A whole word joined on right after the root, then its own endings: bed +
        // SP + stave + {^s} for "bedstaves", which no entry or two-word join writes
        // ("staves" is no entry). Only tried after simpler two-word joins (cat + SP + dogs)
        // found nothing, so a 4-piece joined chain never blocks a 3-piece two-word join.
        // Both words are letters only, as the book spells them: no respelled root or
        // joined word, no number (42 is #-FR/#-B, glued), and no join after an ending
        // (arch + {^i} + SP + bald is no split of ARCHIBALD). Otherwise an ending's
        // spelling rule makes a split up: "cyanochroic" is cyano + chroic, never
        // cyan + ochre + {^oic} (ochr-oic). The join and its word count as two pieces,
        // so a route with no join (sunflower + s) comes first. A retro join ends on
        // the command, so no ending folds into it.
        const lettered = row => /^\p{L}+$/u.test(row.entry.text.normalize("NFC"));
        const joined = (part, steps) => lowerFirst((resolver.lexemes.get(part) || []).filter(row => standsAlone(row) && lettered(row))).slice(0, 2)
            .flatMap(row => [...joins.map(join => ({ steps: [...join.steps, ...row.steps], foldable: true })),
                ...retroJoins.map(join => ({ steps: [...row.steps, ...join.steps], foldable: false }))])
            .slice(0, 4).map(piece => ({ ...piece, steps: [...steps, ...piece.steps], respelled: 0, joins: 1, open: true }));
        // Partial routes by the letter where the next piece starts. joinable: the
        // last piece is a lettered root as spelled; open: a joined word with no ending
        // yet; off: written letters past the book's that an ending must still rewrite.
        // Rank routes that already match up to `at` (`same >= at`), lower-case text,
        // smaller `off`, then fewer strokes; keep distinct `(rooted, text)` first so
        // aliases or proper nouns (TKEUS/TKPWOR + TKEUS/#TKPWOR) never evict another
        // split (TKEUS/TKPWORPBLG for "disgorging").
        const states = new Map([[0, [{ steps: [], rooted: false, pieces: 0, respelled: 0, foldable: false, joinable: false, open: false, off: 0, same: 0, cased: false, text: "" }]]]), finished = [];
        const add = (at, state) => {
            const rows = states.get(at) || [];
            if (rows.some(row => row.steps.join("/") === state.steps.join("/"))) return;
            rows.push(state);
            rows.sort((a, b) => Number(a.same < at) - Number(b.same < at) || Number(a.cased) - Number(b.cased) ||
                a.off - b.off || a.steps.length - b.steps.length);
            const pick = (list, limit) => {
                const distinct = [], dupes = [], seenText = new Set();
                for (const row of list) {
                    const key = `${Number(row.rooted)}|${row.text}`;
                    if (!seenText.has(key)) { seenText.add(key); distinct.push(row); }
                    else dupes.push(row);
                }
                return [...distinct, ...dupes].slice(0, limit);
            };
            states.set(at, [...pick(rows.filter(row => !row.off), keep), ...pick(rows.filter(row => row.off), keepOff)]);
        };
        // Where the written letters leave off. An ending may still rewrite the last
        // two (make + ing), so a route that far off stays open, at both places.
        const targetChars = helperCharacters(core.normalize("NFC"));
        const reach = steps => {
            const result = evaluate(steps);
            if (!result.supported) return null;
            const raw = canonical(result.text, whitespace).trimStart(), out = raw.toLowerCase();
            let same = 0; while (same < out.length && out[same] === word[same]) same++;
            if (out.length - same > 2) return null;
            const rawChars = helperCharacters(raw), outChars = helperCharacters(out);
            // Ignore expected uppercase (e.g. index 0 under context.case_next === "cap");
            // flag unexpected uppercase such as a proper-noun root inside a lowercase word.
            const cased = rawChars.some((ch, i) => ch !== outChars[i] && !(targetChars[i] && ch === ch.toUpperCase() && targetChars[i] === targetChars[i].toUpperCase()));
            return { same, written: out.length, done: same === word.length && out.length === word.length, cased, text: out };
        };
        scan: for (let at = 0; at < word.length; at++) for (const state of states.get(at) || []) {
            for (let length = 1; length <= Math.min(12, word.length - at); length++) {
                if (run.evaluations >= budget || run.routes >= seedRoutes) break scan;
                const part = word.slice(at, at + length);
                // The word's own letters first; a respelled root (make for "mak") counts.
                // Prefixes match exact letters (they never respell); roots check stemVariants
                // and cap per variant so aliases of one form never cut off respelled stems.
                // Once rooted: an ending, which may fold into a stroke that writes
                // the word, or (in the fallback pass) another word through a join.
                const pieces = state.rooted ? (resolver.lexemes.get(part) || []).filter(isEnding).slice(0, 4).flatMap(row => [
                    { steps: [...state.steps, ...row.steps], respelled: 0, foldable: true },
                    ...(state.foldable ? [{ steps: folded(state.steps, row), respelled: 0, foldable: true, fold: true }] : [])]) :
                    [...(resolver.lexemes.get(part) || []).filter(isPrefix).slice(0, 2)
                        .map(row => ({ steps: [...state.steps, ...row.steps], respelled: 0, foldable: false, root: false, joinable: false })),
                    ...[...stemVariants(part)].flatMap(form => lowerFirst((resolver.lexemes.get(form) || []).filter(standsAlone)).slice(0, 2)
                        .map(row => ({ steps: [...state.steps, ...row.steps], respelled: Number(form !== part), foldable: true, root: true,
                            joinable: form === part && lettered(row) })))];
                if (allowJoin && state.joinable) pieces.push(...joined(part, state.steps));
                for (const { steps, respelled, foldable, fold = false, root = false, joins = 0, joinable = false, open = false } of pieces) {
                    if (!steps || steps.length > limits.steps) continue;
                    const place = reach(steps);
                    if (!place) continue;
                    const rooted = state.rooted || root;
                    const counts = { pieces: state.pieces + 1 + joins, respelled: state.respelled + respelled };
                    if (place.done && rooted && !open) finished.push({ steps, fold, ...counts });
                    else {
                        const off = place.written - place.same;
                        for (const next of new Set([place.same, place.written])) if (next > at && next < word.length)
                            add(next, { steps, rooted, foldable, joinable, open, off, same: place.same, cased: place.cased, text: place.text, ...counts });
                        // Written exactly, an ending may still take the last letter back:
                        // out + rage + {^ed} is "outraged", its ed over rage's e, so after
                        // "outrage" the ending starts at the e. Only an ending goes there.
                        const back = place.same - 1;
                        if (rooted && !off && back > at) add(back, { steps, rooted, foldable, joinable: false, open, off, same: place.same, cased: place.cased, text: place.text, ...counts });
                    }
                    if (shouldYield()) await yieldSearch();
                }
            }
        }
        // Only the routes of the fewest pieces, the biggest words the dictionary
        // has: un + helpful + ness, never un + helpful + n + ess, nor draughts +
        // man + sh + i + p. Of those, the fewest respelled roots, as in the stem +
        // ending seeds (teas + el, not tease + el). Their strokes are already
        // verified; leads and punctuation tails get a small budget of their own.
        // If none of a group passes the full check (case, boundary, an early
        // finish), the next group is tried.
        finished.sort((a, b) => a.pieces - b.pieces || a.respelled - b.respelled);
        const seedLimit = Math.min(limits.evaluations, run.evaluations + 128);
        for (let i = 0; i < finished.length;) {
            const { pieces, respelled } = finished[i];
            let found = false;
            for (; i < finished.length && finished[i].pieces === pieces && finished[i].respelled === respelled; i++)
                if (await seed(finished[i].steps, seedLimit, plainLeads, finished[i].fold ? { folded: true } : null)) found = true;
            if (found) break;
        }
    };
    // An opening mark that starts a paragraph before a capital word, with no
    // capital pending (R-R after "one", then "Why): the case command goes first
    // and carries through the mark, KPA* / KW-GS / WHAOEU. The mark's own
    // stroke alone ranks below it there (next_rank).
    if (!core && punctuation && !context.case_next && paragraphStart(context.text) &&
        /\p{Lu}/u.test(/^\s*(\p{L})/u.exec(all.slice(end, request.run_end ?? all.length).join(""))?.[1] || "")) {
        await seed([], seedBudget, caseCommands.map(row => row.steps));
    }
    if (core && tails.length) {
        // Every dictionary outline was already listed on its own. A leading
        // command or a punctuation tail is what a seed can add.
        for (const record of resolver.wordRecords(core, policy).filter(standsAlone)) {
            const leads = otherCase(record, core) ? allLeads : plainLeads;
            if (leads.length > 1 || core !== goal) await seed(record.steps, seedBudget, leads);
        }
        // A retro fix after the word: type the word, then fix its case or the
        // space before it (SP-S/KAT/KA*PD or KPA/KAT/SP-LS for "was.Cat"). Only
        // where the word alone isn't already a verified route here, so a command
        // is needed anyway; every route is verified by the formatter and ranks below
        // the forward ones (repair_rank), so KPA* and R*R stay the hint.
        const retros = new Map();
        for (const record of resolver.commands) {
            if (record.steps.length !== 1 || !record.entry.ops.length || !record.entry.ops.every(op => ["retro_case", "retro_space"].includes(op.type))) continue;
            if (resolver.symbolSystems.has(record.source)) continue;
            const kind = record.entry.ops.map(op => op.type === "retro_case" ? `case:${op.mode}` : `space:${!!op.insert}`).join(",");
            const kept = retros.get(kind);
            if (!kept || !isTaughtOutline(resolver.theory, kept.outline) && isTaughtOutline(resolver.theory, record.outline)) retros.set(kind, record);
        }
        const retroBudget = Math.min(limits.evaluations, run.evaluations + 256);
        const retroLeads = [[], ...attaches.map(row => row.steps), ...caseCommands.map(row => row.steps)];
        if (retros.size) for (const record of resolver.wordRecords(core, policy).filter(standsAlone).slice(0, resolver.limits.alternatives)) {
            // The word alone (with its punctuation) already types the target here: nothing to fix.
            if (tails.some(tail => candidates.has([...record.steps, ...tail].join("/")))) continue;
            for (const leading of retroLeads) for (const retro of retros.values()) for (const tail of tails) {
                if (run.evaluations >= retroBudget || run.routes >= limits.candidates) break;
                const steps = [...leading, ...record.steps, ...retro.steps, ...tail];
                if (steps.length > limits.steps || !prefix.every((stroke, index) => steps[index] === stroke)) continue;
                // A retro stroke that changes nothing ({*!} with one earlier translation) is padding.
                const without = evaluate([...leading, ...record.steps, ...tail]), withFix = evaluate(steps);
                if (without.supported && withFix.supported && without.text === withFix.text &&
                    JSON.stringify(without.format) === JSON.stringify(withFix.format)) continue;
                accept(steps, withFix);
                if (shouldYield()) await yieldSearch();
            }
        }
        const letters = helperCharacters(core);
        // A word the dictionary holds whole is never also built from pieces. Its
        // entries (and a case command + entry, seeded above) are the routes:
        // "callipers" is KA*L/PERZ and Lapwing's other callipers entries, never
        // calliper + {^s} (KAL/PER/#TPH/-Z, folded KAL/PER/#TPH-Z). Stem + ending,
        // prefix + word, chains and joins are for words it doesn't have, or a typed
        // start no entry follows (that entry is then no candidate here).
        const whole = worded();
        // Stem + ending at the longest root the dictionary has: inundate + {^s}
        // (-Z, -S, and folded TKAEUTZ), so never inundat(e) + {^es} as well, nor
        // cite + {^ies} for "cities". At that split, in this order, the first
        // kind that verifies is the only one:
        // 1. The word's own letters as the root, joined as the orthography's rules
        //    spell it: teasel is teas + {^el} (TAEZ/KWREL), never tease + {^el}
        //    (TAOES/KWREL), though the dropped e makes that write "teasel" too.
        // 2. A respelled root: mak + ing is make + {^ing}, citie + s is city + {^s},
        //    boxe + s is box + {^s}, and hoped is hope + {^ed}.
        // 3. The word's own letters where the rules spell the join otherwise and
        //    only the word list picks the plain one: hop + ed is "hopped" by rule,
        //    so HOP/-D is no hint for "hoped", but visit + ed and happen + ed have
        //    nothing better.
        // The first split that verifies is the only one. Each ending stroke that
        // writes the same entry is an alias, not a new route (addPath), so
        // Plover's five {^s} strokes don't use up the budget.
        const word = letters.join("").toLowerCase();
        const endingText = row => row.entry.ops.find(op => op.suffix)?.text.toLowerCase() || "";
        const ruled = (root, suffix) => {
            const spellings = stenoSuffixRuleSpellings(root.entry.text.normalize("NFC").toLowerCase(), endingText(suffix));
            return !spellings.length || spellings.some(value => value === word);
        };
        if (!whole) for (let split = letters.length - 1; split >= 1 && run.evaluations < seedBudget && run.routes < seedRoutes; split--) {
            const ending = letters.slice(split).join("").toLowerCase();
            const suffixes = (resolver.lexemes.get(ending) || []).filter(row => row.entry.ops.some(op => op.suffix)).slice(0, resolver.limits.alternatives);
            if (!suffixes.length) continue;
            const stem = letters.slice(0, split).join(""), pairs = [], seen = new Set();
            const aliases = suffixes.map((suffix, i) => suffixes.slice(0, i).some(other => JSON.stringify(other.entry.ops) === JSON.stringify(suffix.entry.ops)));
            for (const variant of stemVariants(stem))
                for (const root of (resolver.lexemes.get(variant.toLowerCase()) || []).filter(standsAlone).slice(0, resolver.limits.alternatives)) {
                    if (seen.has(root.outline)) continue;
                    seen.add(root.outline);
                    suffixes.forEach((suffix, i) => pairs.push({ root, suffix, alias: aliases[i], kind: !ruled(root, suffix) ? 2 : variant !== stem ? 1 : 0 }));
                }
            let found = false;
            for (const kind of [0, 1, 2]) {
                for (const { root, suffix, alias } of pairs.filter(pair => pair.kind === kind)) {
                    if (await seed([...root.steps, ...suffix.steps], seedBudget, plainLeads, alias ? { alias: true } : null)) found = true;
                    const fold = folded(root.steps, suffix);
                    if (fold && await seed(fold, seedBudget, plainLeads, { folded: true })) found = true;
                }
                if (found) break;
            }
            if (found) break;
        }
        // The mirror: a prefix entry ({re^}, {un^}) then a whole word for the rest,
        // RE + A/SES for "reassess". A prefix writes only its letters, joined to what
        // follows; no join command and no case fix is part of it. A capital word
        // takes its case command in front (KPA*/RE/A/SES), as any word does.
        const isPrefix = record => {
            const ops = record.entry.ops;
            return ops.length === 1 && ops[0].type === "text" && /^\p{L}+$/u.test(ops[0].text) && ops[0].right && !ops[0].left && !ops[0].glue;
        };
        const prefixLeads = /^\p{Lu}/u.test(core) && context.case_next !== "cap" ? [[], ...caseCommands.map(row => row.steps)] : [[]];
        if (!whole) for (let split = 1; split < letters.length && run.evaluations < seedBudget && run.routes < seedRoutes; split++) {
            const starts = (resolver.lexemes.get(letters.slice(0, split).join("").toLowerCase()) || []).filter(isPrefix).slice(0, resolver.limits.alternatives);
            if (!starts.length) continue;
            const roots = (resolver.lexemes.get(letters.slice(split).join("").toLowerCase()) || []).filter(standsAlone).slice(0, resolver.limits.alternatives);
            for (const start of starts) for (const root of roots) await seed([...start.steps, ...root.steps], seedBudget, prefixLeads);
        }
        // Prefixes, one whole word, then any number of endings: un + helpful + ness,
        // draught + s + man + ship when the dictionary has no "draughtsman". Scanned
        // left to right without join commands first so a 4-piece joined chain never
        // blocks a cleaner 3-piece two-word join (cat + SP + dogs) below.
        if (!worded()) await chain(letters, isPrefix, false);
        // A word with no lexical route may still be two dictionary words
        // joined by a suppress-space command (letter {^^} press, or
        // letter press {*!}). Try every two-part split before joined-word
        // chains or spelling; joins come from the effective commands and
        // forward verification decides, so an override removing a word or
        // command removes the route. Case prefixes (KPA*) and punctuation
        // tails apply as above.
        if (!/\s/u.test(core) && !worded()) {
            // Each part is a whole word in the target's case ("Re" never stands in for
            // "re"). Only the first part of a capital word may be its lower-case entry:
            // the capital is then the whole word's, from a case command at the front
            // (KPA*/HRERT/SP/PRES) or a retro one at the back (HRERT/SP/PRES/KA*PD),
            // never one between the parts (rejected as mixed_join). Glue and case stay
            // two separate steps of the route.
            const lowerFirst = part => part.charAt(0).toLowerCase() + part.slice(1);
            const words = (part, first = false) => (resolver.lexemes.get(part.toLowerCase()) || []).filter(row => {
                const text = row.entry.text.normalize("NFC"), want = part.normalize("NFC");
                return (text === want || first && want !== lowerFirst(want) && text === lowerFirst(want)) &&
                    row.entry.ops.some(op => op.type === "text" && /\p{L}/u.test(op.text) && !op.glue && !op.left && !op.right);
            }).slice(0, 2);
            const compoundBudget = Math.min(limits.evaluations, run.evaluations + 128);
            const capFront = context.case_next === "cap" ? [] : caseCommands.filter(row => row.entry.ops.some(op => op.type === "case" && op.mode === "cap"));
            const capBack = context.case_next === "cap" ? [] : resolver.commands.filter(row => row.steps.length === 1 && row.entry.ops.length === 1 &&
                row.entry.ops[0].type === "retro_case" && row.entry.ops[0].mode === "cap" && !resolver.symbolSystems.has(row.source))
                .sort((a, b) => Number(isTaughtOutline(resolver.theory, b.outline)) - Number(isTaughtOutline(resolver.theory, a.outline))).slice(0, 1);
            // A first part already in the target's case needs nothing; a lower-case one
            // takes each capital command at the front, then the retro one at the back.
            const capped = async (a, joined) => {
                const head = letters.slice(0, helperCharacters(a.entry.text).length).join("").normalize("NFC");
                if (a.entry.text.normalize("NFC") === head) { await seed(joined, compoundBudget, [[]]); return; }
                await seed(joined, compoundBudget, capFront.map(row => row.steps));
                for (const back of capBack) await seed([...joined, ...back.steps], compoundBudget, [[]]);
            };
            // A word the dictionary only holds with another mark (don’t in a strict
            // book): its parts joined by that mark's own stroke, before any spelling.
            const inner = /^(\p{L}+)([^\p{L}\p{N}\s]+)(\p{L}+)$/u.exec(core);
            const joinsBoth = mark => {
                const trial = resolver.evaluate(mark.outline, prepareStenoFormat({ before: "x", editable_start: 1 }));
                return trial.supported && canonical(trial.text, "exact") === inner[2] && trial.format.attach_next;
            };
            if (inner) for (const mark of recordsFor(inner[2]).filter(joinsBoth).slice(0, 2)) for (const a of words(inner[1], true))
                for (const b of (resolver.lexemes.get(inner[3].toLowerCase()) || []).slice(0, 4))
                    await capped(a, [...a.steps, ...mark.steps, ...b.steps]);
            for (let split = 1; split < letters.length && run.evaluations < compoundBudget && (joins.length || retroJoins.length); split++) {
                const left = words(letters.slice(0, split).join(""), true); if (!left.length) continue;
                const right = words(letters.slice(split).join("")); if (!right.length) continue;
                for (const a of left) for (const b of right) {
                    for (const join of joins) await capped(a, [...a.steps, ...join.steps, ...b.steps]);
                    for (const join of retroJoins) await capped(a, [...a.steps, ...b.steps, ...join.steps]);
                }
            }
        }
        // Only when neither a non-joined chain nor a two-word join worked: a joined
        // word followed by endings (bed + SP + stave + {^s} for "bedstaves").
        if (!/\s/u.test(core) && !worded()) await chain(letters, isPrefix, true);
    }
    // An observed formatting command may interrupt a productive word path.
    // Try the actual remaining suffix before a broad graph can discover a
    // longer spelling/retro recipe and return it as the first continuation.
    if (prefix.length && run.evaluations < seedBudget) {
        const current = evaluate(prefix), output = current.supported && canonical(current.text, whitespace);
        if (output && goal.startsWith(output)) {
            for (const record of recordsFor(goal.slice(output.length))) {
                const steps = [...prefix, ...record.steps];
                if (steps.length <= limits.steps) accept(steps, evaluate(steps));
                if (shouldYield()) await yieldSearch();
                if (run.evaluations >= seedBudget || run.routes >= seedRoutes) break;
            }
        }
    }
    if (shouldYield()) await yieldSearch();
    // Every usable phrase brief is listed, with no budget. Only the routes that
    // add a case command in front of a brief share this small limit.
    let phrases = 0;
    const commanded = limits.alternatives;
    for (const phraseEnd of [...phraseEnds].sort((a, b) => b - a)) {
        const phrase = canonical(all.slice(search.start, phraseEnd).join(""), whitespace);
        await listing(async () => {
            if (prefix.length) for (const steps of resolver.directContinuations(phrase, prefix, policy)) {
                if (steps.length <= limits.steps) accept(steps, evaluate(steps), phraseEnd);
                if (shouldYield()) await yieldSearch();
            }
            for (const record of resolver.wordRecords(phrase, policy)) {
                if (record.steps.length <= limits.steps && prefix.every((stroke, i) => record.steps[i] === stroke)) accept(record.steps, evaluate(record.steps), phraseEnd);
                if (shouldYield()) await yieldSearch();
            }
        });
        const phraseWritten = [...candidates.values()].some(path => path.span.end === phraseEnd && !path.guidance_rank && !path.composition_rank);
        for (const record of resolver.wordRecords(phrase, policy).filter(standsAlone)) {
            for (const command of otherCase(record, phrase) || !phraseWritten ? caseCommands : neededCommands) {
                if (phrases >= commanded) break;
                const steps = [...command.steps, ...record.steps];
                if (steps.length > limits.steps || prefix.length && !prefix.every((stroke, i) => steps[i] === stroke)) continue;
                const before = candidates.size;
                accept(steps, evaluate(steps), phraseEnd); phrases += candidates.size - before;
                if (shouldYield()) await yieldSearch();
            }
            if (phrases >= commanded) break;
        }
    }
    // A template learned in another formatter state may lead with a case
    // command this state doesn't need; it follows the same rule as above.
    const leads = new Set(caseCommands.map(row => row.outline));
    const caseLead = steps => {
        const row = resolver.lookup([steps[0]], false);
        return row && !/\S/u.test(row.entry.text) && row.entry.ops.some(op => op.type === "case") ? row.outline : null;
    };
    for (const row of templateSeeds) {
        const targetEnd = search.start + row.length, steps = row.outline.split("/"), lead = caseLead(steps);
        if (targetEnd !== end && !phraseEnds.includes(targetEnd) || prefix.some((stroke, i) => steps[i] !== stroke) || lead && !leads.has(lead)) continue;
        accept(steps, evaluate(steps), targetEnd);
        if (shouldYield()) await yieldSearch();
    }
    // Any verified word route ends the search: a dictionary word with its
    // aliases, case actions and phrase briefs, or a built stem + ending, prefix,
    // chain or join route. The broad walk below would only invent longer
    // recipes of the same word (inundate + SP-Z, + HRO*ERS, + SP/S*).
    if (worded()) return;
    // A symbol has no lexical route, so the check above never ends its
    // search. A direct entry that types only the symbol is the answer;
    // composing formatting chains around it only delays the next word.
    if ([...candidates.values()].some(path => !path.phrase && path.symbol_only && !path.composition_rank)) return;
    if (request.observed && candidates.size) return;
    // Templates can come from a different live formatting state. Refresh
    // direct/case/phrase seeds before considering that preparation complete.
    if (templateSeeds.length && candidates.size && ([...candidates.values()].some(path => !path.guidance_rank) ||
        resolver.expandedTemplates.has(templateSeeds) && !recordsFor(goal).some(row => row.entry.ops.some(op => op.type === "text" && /[\p{L}\p{N}]/u.test(op.text) && !op.glue)))) return;
    // A verified whole-letter entry needs no speculative formatting chains.
    // Keep genuine multi-stroke aliases and required leading case actions.
    if (hasDirect && /^\p{L}$/u.test(goal) && [...candidates.values()].some(path => !path.guidance_rank)) return;
    // A spaced ellipsis with no entry of its own (Plover) is three dot strokes: a
    // spaced one, then two attached. The search below can't reach it, since "." and
    // ".." never match Auto's single "…" key. Accept verifies each route under Auto.
    if (policy === "auto" && !candidates.size && /^\s+(?:\.\.\.|…)$/u.test(text)) {
        const dots = left => resolver.reverseRecords(".").filter(row => row.entry.ops.length === 1 && !!row.entry.ops[0].left === left).slice(0, limits.alternatives);
        const attached = dots(true);
        for (const first of dots(false)) for (const second of attached) for (const third of attached) {
            const steps = [...first.steps, ...second.steps, ...third.steps];
            if (steps.length <= limits.steps && run.evaluations < limits.evaluations) accept(steps, evaluate(steps));
            if (shouldYield()) await yieldSearch();
            if (candidates.size >= limits.alternatives) return;
        }
        if (candidates.size) return;
    }
    // A targeted, bounded glue-letter/number beam is the fallback for a
    // missing word. It derives every step from effective entries, never
    // the old fixed FINGERSPELL table or a fabricated xxx outline.
    // Spelling advances with glue letters/numbers. Left-attached entries
    // ({^'s}, {^} ’ {^}) can also continue a spelled name; forward
    // verification still decides whether the result matches the target.
    const spellable = record => record.entry.ops.some(op => op.glue || op.type === "text" && op.left) ||
        record.entry.ops[0]?.type === "attach";
    // A finished spelled route. The last piece's other strokes for the same entry
    // (-Z and -S for {^s} after 1990) are the same route, so they group with it.
    const spelled = (before, record, records, steps, result) => {
        if (!result.supported || !accept(steps, result)) return false;
        const ops = JSON.stringify(record.entry.ops);
        if (record.entry.ops.some(op => op.suffix)) for (const alias of records) if (alias !== record && JSON.stringify(alias.entry.ops) === ops) {
            const other = [...before, ...alias.steps];
            if (other.length <= limits.steps) accept(other, evaluate(other));
        }
        return true;
    };
    // Spelling pieces from each place in the goal to its end, at the fewest
    // strokes, then fewest keys: Plover's 1984 is #S-T/#HEUL ({&19}, 84), not
    // 198 + {&4}; Lapwing's 1990s takes #EL for "90", then -Z ({^s}), not a
    // glued S*. After a glued piece, or one joined on its right ({^-^}, an
    // attach), anything may follow; after one joined only on its left ({^or},
    // {^s}) only another joined one, since a glued letter would start a new word
    // there. Only the order to try them comes from this: the formatter still
    // decides each step.
    let spellingCosts = null;
    const spellingPieces = at => {
        if (!spellingCosts) {
            const n = goal.length, cache = new Map(), afterGlue = new Array(n + 1).fill(null), afterJoin = new Array(n + 1).fill(null);
            const better = (cost, best) => !best || cost[0] < best[0] || cost[0] === best[0] && cost[1] < best[1];
            const piecesAt = place => {
                if (!cache.has(place)) cache.set(place, [...Array(Math.min(4, n - place)).keys()].flatMap(i => {
                    const records = resolver.lexemes.get(goal.slice(place, place + i + 1).toLowerCase()) || [];
                    return records.filter(spellable).map(record => ({ record, records, length: i + 1, glue: record.entry.ops.some(op => op.glue),
                        open: record.entry.ops.some(op => op.glue || op.right) || record.entry.ops.at(-1)?.type === "attach" }));
                }));
                return cache.get(place);
            };
            afterGlue[n] = afterJoin[n] = [0, 0];
            const restOf = (piece, place) => (piece.open ? afterGlue : afterJoin)[place + piece.length];
            for (let place = n - 1; place >= 0; place--) for (const piece of piecesAt(place)) {
                const rest = restOf(piece, place);
                if (!rest) continue;
                const cost = [rest[0] + piece.record.steps.length, rest[1] + (piece.record.key_count ?? 0)];
                if (better(cost, afterGlue[place])) afterGlue[place] = cost;
                if (!piece.glue && better(cost, afterJoin[place])) afterJoin[place] = cost;
            }
            spellingCosts = { piecesAt, restOf };
        }
        const { piecesAt, restOf } = spellingCosts;
        const cost = piece => { const rest = restOf(piece, at); return rest ? [rest[0] + piece.record.steps.length, rest[1] + (piece.record.key_count ?? 0)] : [Infinity, Infinity]; };
        return piecesAt(at).map(piece => ({ ...piece, cost: cost(piece) }))
            .sort((a, b) => (a.cost[0] === b.cost[0] ? 0 : a.cost[0] < b.cost[0] ? -1 : 1) || (a.cost[1] === b.cost[1] ? 0 : a.cost[1] < b.cost[1] ? -1 : 1) || a.length - b.length);
    };
    const spell = async (from, attach) => {
        const spellingLimit = Math.min(limits.evaluations, run.evaluations + 1024);
        // Try one verified advancing route first. Expanding every spelling
        // alias at every character needlessly delays the first usable hint.
        let fast = { steps: from, result: evaluate(from) };
        for (let depth = 0; depth < limits.steps && fast.result.supported && run.evaluations < spellingLimit; depth++) {
            const output = canonical(fast.result.text || "", whitespace);
            if (!goal.startsWith(output)) break;
            let advancing;
            for (const { record, records } of spellingPieces(output.length)) {
                const steps = [...fast.steps, ...record.steps];
                if (run.evaluations >= spellingLimit) break;
                if (steps.length > limits.steps) continue;
                const result = evaluate(steps);
                if (spelled(fast.steps, record, records, steps, result)) return;
                const next = result.supported && canonical(result.text, whitespace);
                if (next && next.length > output.length && next.length < goal.length && goal.startsWith(next)) {
                    advancing = { steps, result }; break;
                }
            }
            if (!advancing) {
                // A one-sided symbol ({^'}) leaves a space before the next
                // letter. An attach command can join them, once per position.
                const join = attach && output && !fast.result.format?.attach_next && resolver.commands.find(row => forWords(row) && row.entry.ops.length === 1 && row.entry.ops[0].type === "attach");
                if (!join) break;
                const steps = [...fast.steps, ...join.steps], result = evaluate(steps);
                if (!result.supported) break;
                advancing = { steps, result };
            }
            fast = advancing;
            if (shouldYield()) await yieldSearch();
        }
        let beam = [{ steps: from, result: evaluate(from) }];
        for (let depth = 0; depth < limits.steps && beam.length && !candidates.size && run.evaluations < spellingLimit; depth++) {
            const next = [];
            for (const row of beam) {
                const output = canonical(row.result.text || "", whitespace);
                if (!goal.startsWith(output)) continue;
                const remaining = goal.slice(output.length);
                for (let length = 1; length <= Math.min(4, remaining.length); length++) {
                    const records = resolver.lexemes.get(remaining.slice(0, length).toLowerCase()) || [];
                    for (const record of records) {
                        if (run.evaluations >= spellingLimit) { run.limited = true; break; }
                        if (!spellable(record)) continue;
                        const steps = [...row.steps, ...record.steps]; if (steps.length > limits.steps) continue;
                        const result = evaluate(steps);
                        if (spelled(row.steps, record, records, steps, result)) return;
                        if (result.supported && result.text.length > (row.result.text?.length || 0) && goal.startsWith(canonical(result.text, whitespace))) next.push({ steps, result });
                    }
                }
            }
            const seen = new Set();
            beam = next.filter(row => { const key = JSON.stringify(row.result.format); if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, resolver.limits.alternatives);
            await yieldSearch(); abort(signal); if (resolver.disposed) return;
        }
    };
    // Give a missing word a usable, verified spelling hint before the broad
    // composition search. Better lexical paths can still replace it.
    // After a glued word or number, the first letter would glue onto it. Spell
    // from a command that ends the glue. The steno space bar comes first: S-P
    // ({^ ^}) writes the space between two spelled words ("jo bo"); it attaches
    // the next letter, which is right, since it wrote the space itself. Then a
    // break ({}, SKWR) or {}{-|}, the plainest first.
    // The space bar is a dictionary entry that writes only a space, not a command.
    const spaceBars = !prefix.length && context.glue ? (resolver.exactLexemes.get(" ") || [])
        .filter(record => record.entry.ops.length && record.entry.ops.every(op => op.type === "text" && /^ +$/u.test(op.text)))
        .sort((a, b) => a.steps.length - b.steps.length || a.outline.length - b.outline.length).slice(0, 2) : [];
    const spellingStarts = !prefix.length && context.glue ? [...spaceBars, ...[...repairCommands, ...caseCommands].filter(record => {
        const effect = resolver.commandEffect(record.entry, context);
        return effect && !effect.format.glue && !effect.format.attach_next;
    })].map(record => record.steps) : [];
    spellingStarts.push(prefix);
    // A route of entries beats one with an added attach command.
    for (const attach of [false, true]) for (const from of spellingStarts) if (!candidates.size) await spell(from, attach);
    // Preparing one usable route must not hold every later word behind a
    // speculative composition search. Active lookup can improve this seed.
    if (prepare && candidates.size) { run.limited = true; return; }
    // Glued digits are a number's own strokes, not spelling (1990 + {^s}): like
    // any word route, that ends the search. Spelled letters may still improve.
    if (worded()) return;
    if (candidates.size) await yieldSearch();
    // Large real dictionaries can spend the whole search on word/command
    // alternatives before reaching a spelled name or number. Keep a bounded
    // share for the targeted glue beam rather than starving that fallback.
    const hasSpelling = [...candidates.values()].some(path => !path.phrase && path.guidance_rank);
    const compositionLimit = Math.min(limits.evaluations - Math.min(2048, Math.floor(limits.evaluations / 4)),
        hasSpelling ? run.evaluations + 2048 : limits.evaluations);
    const stateLimit = hasSpelling ? Math.min(limits.states, 256) : limits.states;
    // Breadth first, so routes come shortest first. Once one is a word route,
    // the walk finishes that depth (routes as short) and stops: deeper ones are
    // only longer recipes of it (42 as #-FR/#-B, never #-FR/SP/#-B).
    const visited = new Set(), states = new Map(), queue = [{ steps: prefix, depth: 0 }];
    let wordDepth = Infinity;
    while (queue.length && visited.size < stateLimit && run.evaluations < compositionLimit && run.routes < limits.candidates) {
        abort(signal); if (resolver.disposed) return;
        if (queue[0].depth > wordDepth) { queue.length = 0; break; }
        const current = queue.shift(), outline = current.steps.join("/");
        if (shouldYield()) await yieldSearch();
        if (visited.has(outline)) continue; visited.add(outline);
        const result = evaluate(current.steps);
        if (!result.supported) continue;
        let tail = "";
        for (let n = Math.min(current.steps.length, resolver.longest - 1); n > 0; n--) {
            const suffix = current.steps.slice(-n).join("/"); if (resolver.prefixes.has(suffix)) { tail = suffix; break; }
        }
        const stateKey = JSON.stringify([result.format, tail]), stateCount = states.get(stateKey) || 0;
        if (stateCount >= limits.alternatives) { run.limited = true; continue; }
        states.set(stateKey, stateCount + 1);
        if (accept(current.steps, result)) continue;
        if (current.depth >= limits.depth || current.steps.length >= limits.steps) { run.limited = true; continue; }
        const output = canonical(result.text, whitespace), goalChars = helperCharacters(goal), outChars = helperCharacters(output);
        let shared = 0; while (shared < outChars.length && outChars[shared] === goalChars[shared]) shared++;
        // A suffix may replace the last few letters (make/ing, happy/ness).
        if (outChars.length - shared > 3 || outChars.length > goalChars.length + 2) continue;
        const choices = new Map();
        // A case command still waiting for text would only be overwritten by
        // another one (KPA*/HRO*ER, R*R/R*R): the first one was wasted.
        const last = result.entries?.at(-1);
        const caseWaiting = !!last && !/\S/u.test(last.text || "") && last.ops.some(op => op.type === "case");
        const add = record => {
            if (!record.entry.text && record.entry.ops.some(op => op.type === "retro_case")) return;
            if (caseWaiting && record.entry.ops.some(op => op.type === "case")) return;
            if (hasDirect && /^\s+$/u.test(record.entry.text) && !record.entry.text.includes("\n")) return;
            // Enter belongs only at a sentence break, and there only as the
            // capital that starts the next sentence (Enter+cap).
            if (/^\s+$/u.test(record.entry.text) && record.entry.text.includes("\n") &&
                (!sentenceEnd(result.format.text) || !record.entry.ops.some(op => op.type === "case" && op.mode === "cap"))) return;
            if (hasDirect && !prefix.length && record.entry.ops.some(op => op.glue) && /^\p{L}$/u.test(record.entry.text)) return;
            choices.set(record.outline, record);
        };
        const doubling = outChars.at(-1) === goalChars[shared] && /[bcdfghjklmnpqrstvwxyz]/iu.test(goalChars[shared] || "");
        const maxFrom = shared + (outChars.length > shared || /\s/u.test(goalChars[shared] || "") ? 2 : doubling ? 1 : 0);
        for (let from = shared; from <= Math.min(goalChars.length - 1, maxFrom); from++) {
            if (shouldYield()) await yieldSearch();
            for (let to = from + 1; to <= goalChars.length; to++) {
                const stem = goalChars.slice(from, to).join("");
                for (const variant of stemVariants(stem)) for (const record of (resolver.lexemes.get(variant.toLowerCase()) || []).slice(0, resolver.limits.alternatives)) add(record);
            }
        }
        // Group equivalent silent operations so a large dictionary of case
        // aliases cannot monopolize the bounded composition search.
        const commandCounts = new Map(), allowedCase = new Set(caseCommands);
        for (const record of resolver.commands) {
            if (shouldYield()) await yieldSearch();
            // Case commands follow the one-per-effect choice above, and symbol-system
            // strokes stay with marks, as in the seeds.
            if (record.entry.ops.some(op => op.type === "case") ? !allowedCase.has(record) : !forWords(record)) continue;
            const key = resolver.commandEffect(record.entry, result.format)?.signature || JSON.stringify(record.entry.ops), count = commandCounts.get(key) || 0;
            if (count >= 2) continue; commandCounts.set(key, count + 1); add(record);
        }
        for (const record of choices.values()) {
            const next = [...current.steps, ...record.steps]; if (next.length > limits.steps) continue;
            const proposal = evaluate(next);
            if (proposal.supported) {
                if (!accept(next, proposal)) {
                    const nextOutput = canonical(proposal.text, whitespace);
                    if (nextOutput !== output || JSON.stringify(proposal.format) !== JSON.stringify(result.format)) queue.push({ steps: next, depth: current.depth + 1 });
                }
            }
            // Implicit suffix folding is valid only when effective forward
            // lookup does not give that folded chord a conflicting meaning, and
            // only into a stroke that writes the word: never a command's
            // (HRO*ER + -S, SP + -Z), though typed, those still translate. A retro
            // stroke ({*!}) merges the words before it into its own translation,
            // so the translations must still be the strokes in order.
            const lastText = result.provenance?.map(row => row.outline).join("/") === current.steps.join("/") &&
                result.entries?.at(-1)?.ops.some(op => op.type === "text" && /[\p{L}\p{N}]/u.test(op.text));
            const fold = lastText && record.entry.ops.some(op => op.suffix) && folded(current.steps, record);
            if (fold) accept(fold, evaluate(fold), end, { folded: true });
            if ((request.observed || prepare) && candidates.size) return;
            if (shouldYield()) await yieldSearch();
            if (run.evaluations >= compositionLimit || run.routes >= limits.candidates) { run.limited = true; break; }
        }
        if (wordDepth === Infinity && worded()) wordDepth = current.depth;
    }
    run.limited ||= queue.length > 0;
}
