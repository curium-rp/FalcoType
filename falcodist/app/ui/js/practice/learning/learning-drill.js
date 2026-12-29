// Learning on a Drill: the lesson is preloaded, so the pass is a finite, shuffled
// selection of it, snapped to the lesson's size. When a repeat finds no ordinary
// slot, Override (practice.learning.override) spaces it with the lesson's own
// words: first by moving up words not practised yet, then by reusing words already
// typed clean. Nothing outside the selected pass is ever brought in.
import { showToast } from "../../core/ui.js";
import { LearningRun, descriptor, isOriginal, isRepeatLike, range, shuffled } from "./scheduler.js";

let lessonLength = 0;
let toastKey = "";

/** The open lesson's word count, which caps Learning's word target. */
export function setLessonLength(count) {
    const next = Math.max(0, Number(count) || 0);
    if (next === lessonLength) return;
    lessonLength = next;
    document.dispatchEvent(new CustomEvent("learning-length"));
}

/** The word target as Learning runs it on this lesson. */
export function lessonWordCount(requested) {
    const ask = Math.max(0, Number(requested) || 0);
    return lessonLength > 0 ? Math.min(ask, lessonLength) : ask;
}

/** The requested count, capped to the lesson, with a toast the first time it is. */
export function snapWordCount(requested, length) {
    const ask = Math.max(1, Number(requested) || 1);
    const cap = Math.max(0, Number(length) || 0);
    if (!cap) return 0;
    if (ask > cap && toastKey !== `${cap}|${ask}`) {
        toastKey = `${cap}|${ask}`;
        showToast(`This lesson has only ${cap} words. Snapped to ${cap}.`, "info");
    }
    return Math.min(ask, cap);
}

export function createDrillRun(entries, settings) {
    return new LearningRun({ kind: "drill", entries, settings, fallback: drillFallback });
}

function drillFallback(run, index, target, repeat, draft) {
    if (!run.settings().override) return null;
    const moved = recovery(run, index, target, repeat);
    return moved.reason === "exhausted_unseen" ? recycled(run, index, target, repeat, draft) : moved;
}

// Unpractised words of the pass after the cursor that are free to move: not the
// missed word, not spacing kept for another repeat, not standing in for a repeat.
function movable(run, index, target) {
    return run.queue.slice(index + 1).filter(entry => isOriginal(entry) && !run.practiced.has(entry.source)
        && entry.phrase !== target.phrase && entry.reservedFor === null && entry.naturalOf === null);
}

const MAX_RECOVERY_STEPS = 4000;

// Moves only the deficit of unpractised words into the gap, keeping eligible ones
// already there, and searches other orders when equal words or repeats interfere.
function recovery(run, index, target, repeat) {
    const { min, max } = run.gaps(true);
    const queue = run.queue;
    const eligible = movable(run, index, target);
    if (eligible.length < min) return { reason: "exhausted_unseen" };
    const placed = { ...repeat, minGap: min };
    let steps = 0;
    for (const gap of shuffled(range(min, Math.min(max, eligible.length)))) {
        const windowIds = new Set(queue.slice(index + 1, index + 1 + gap).map(entry => entry.attemptId));
        const local = eligible.filter(entry => windowIds.has(entry.attemptId));
        const donors = shuffled(eligible.filter(entry => !windowIds.has(entry.attemptId)));
        const localIds = new Set(local.map(entry => entry.attemptId));
        const nextTarget = queue.findIndex((entry, pos) => pos > index && entry.phrase === target.phrase);
        // Even leaving every other word before this copy cannot make a legal gap.
        if (nextTarget >= 0 && queue.slice(index + 1, nextTarget).filter(entry => !localIds.has(entry.attemptId)).length < min) continue;
        const capacity = new Map();
        eligible.forEach(entry => capacity.set(entry.phrase, (capacity.get(entry.phrase) || 0) + 1));
        if (Array.from(capacity.values()).reduce((sum, count) => sum + Math.min(count, Math.ceil(gap / 2)), 0) < gap) continue;
        const localCounts = new Map();
        local.forEach(entry => localCounts.set(entry.phrase, (localCounts.get(entry.phrase) || 0) + 1));
        if (Array.from(localCounts.values()).some(count => count > Math.ceil(gap / 2))) continue;
        const deficit = gap - local.length;
        const build = (chosen) => {
            const buffer = local.concat(chosen);
            const ids = new Set(buffer.map(entry => entry.attemptId));
            const suffix = queue.slice(index + 1).filter(entry => !ids.has(entry.attemptId));
            const prefix = queue.slice(0, index + 1);
            const template = prefix.concat(buffer.map(entry => ({ ...entry, phrase: "" })), placed, suffix);
            if (!run.validSpacing(template)) return null;
            const allowed = (entry, offset) => run.allowedAt(template, prefix.length + offset, entry.phrase);
            // A matching check rejects impossible assignments before enumerating orders.
            const canFill = (remaining, offset) => {
                const assigned = new Map();
                const fit = (entry, visited) => {
                    for (let pos = offset; pos < gap; pos++) {
                        if (visited.has(pos) || !allowed(entry, pos)) continue;
                        visited.add(pos);
                        if (!assigned.has(pos) || fit(assigned.get(pos), visited)) {
                            assigned.set(pos, entry);
                            return true;
                        }
                    }
                    return false;
                };
                return remaining.every(entry => fit(entry, new Set()));
            };
            // Equal words never sit back to back, nor straight after the miss.
            const failed = new Set();
            const arrange = (remaining, ordered) => {
                if (++steps > MAX_RECOVERY_STEPS) return null;
                if (!remaining.length) {
                    const candidate = prefix.concat(ordered.map(entry => ({ ...entry, role: "buffer", reservedFor: placed.attemptId })), placed, suffix);
                    return run.validSpacing(candidate) ? { queue: candidate, at: index + 1 + gap } : null;
                }
                const key = JSON.stringify([ordered.at(-1)?.phrase, remaining.map(entry => entry.phrase).sort()]);
                if (failed.has(key) || !canFill(remaining, ordered.length)) return null;
                const tried = new Set();
                for (const entry of remaining) {
                    if (entry.phrase === (ordered.at(-1)?.phrase || target.phrase) || tried.has(entry.phrase) || !allowed(entry, ordered.length)) continue;
                    tried.add(entry.phrase);
                    const result = arrange(remaining.filter(item => item !== entry), ordered.concat(entry));
                    if (result) return result;
                }
                failed.add(key);
                return null;
            };
            return arrange(shuffled(buffer), []);
        };
        const choose = (from, chosen) => {
            if (steps > MAX_RECOVERY_STEPS) return null;
            if (chosen.length === deficit) { steps++; return build(chosen); }
            for (let i = from; i <= donors.length - (deficit - chosen.length); i++) {
                if (steps > MAX_RECOVERY_STEPS) return null;
                const result = choose(i + 1, chosen.concat(donors[i]));
                if (result) return result;
            }
            return null;
        };
        const result = choose(0, []);
        if (result) return result;
        if (steps > MAX_RECOVERY_STEPS) break;
    }
    return { reason: "blocked_spacing" };
}

// Too few unpractised words: every one left goes into the gap, and words typed
// clean earlier fill the rest. A reused word is a new attempt (role "recycled")
// and does not count against the repeat budget.
function recycled(run, index, target, repeat, draft) {
    const { min, max } = run.gaps(true);
    const queue = run.queue;
    const eligible = movable(run, index, target);
    const pendingWords = new Set(queue.slice(index + 1).filter(isRepeatLike).map(entry => entry.phrase));
    // The last clean attempt of each word; a later miss took it out of `clean`.
    const pool = shuffled(queue.filter(entry => isOriginal(entry) && run.clean.has(entry.source)
        && entry.phrase !== target.phrase && !pendingWords.has(entry.phrase) && !run.capped.has(entry.phrase)));
    if (!pool.length) return { reason: "exhausted_clean" };
    const cleanByPhrase = new Map();
    pool.forEach(entry => { if (!cleanByPhrase.has(entry.phrase)) cleanByPhrase.set(entry.phrase, entry); });
    const clean = Array.from(cleanByPhrase.values());
    if (new Set([...eligible, ...clean].map(entry => entry.phrase)).size < 2) return { reason: "exhausted_clean" };
    const movedIds = new Set(eligible.map(entry => entry.attemptId));
    const prefix = queue.slice(0, index + 1);
    const suffix = queue.slice(index + 1).filter(entry => !movedIds.has(entry.attemptId));
    const placed = { ...repeat, minGap: min };

    let steps = 0;
    for (const gap of shuffled(range(min, max))) {
        if (eligible.length > gap) continue;
        const template = prefix.concat(range(0, gap - 1).map(slot => ({ attemptId: -slot - 1, phrase: "", role: "recycled", naturalOf: null })), placed, suffix);
        if (!run.validSpacing(template)) continue;
        const allowed = (entry, offset) => run.allowedAt(template, prefix.length + offset, entry.phrase);
        const failed = new Set();
        const arrange = (remaining, ordered) => {
            if (++steps > MAX_RECOVERY_STEPS) return null;
            if (ordered.length === gap) return remaining.length ? null : ordered;
            const offset = ordered.length;
            const previous = ordered[offset - 1]?.entry.phrase || target.phrase;
            const key = JSON.stringify([offset, previous, remaining.map(entry => entry.phrase).sort()]);
            if (failed.has(key)) return null;
            if (remaining.some(entry => !range(offset, gap - 1).some(pos => allowed(entry, pos)))) return null;
            const options = remaining.map(entry => ({ entry, reused: false }));
            if (gap - offset > remaining.length) options.push(...clean.map(entry => ({ entry, reused: true })));
            // Prefer variety; a small clean pool may recur, never back to back.
            const alreadyUsed = option => option.reused && ordered.some(item => item.entry.source === option.entry.source);
            const choices = shuffled(options).sort((a, b) => Number(alreadyUsed(a)) - Number(alreadyUsed(b)));
            const tried = new Set();
            for (const option of choices) {
                const { entry, reused } = option;
                const kind = JSON.stringify([entry.phrase, reused]);
                if (entry.phrase === previous || tried.has(kind) || !allowed(entry, offset)) continue;
                tried.add(kind);
                const found = arrange(reused ? remaining : remaining.filter(item => item !== entry), ordered.concat(option));
                if (found) return found;
            }
            failed.add(key);
            return null;
        };
        const order = arrange(eligible, []);
        if (!order) continue;
        // Placeholder IDs until the whole queue passes; real ones only for the result.
        const buffer = order.map(({ entry, reused }, slot) => reused
            ? descriptor(entry, { attemptId: -slot - 1, source: entry.source, role: "recycled",
                reservedFor: placed.attemptId, recycledFrom: run.clean.get(entry.source) })
            : { ...entry, role: "buffer", reservedFor: placed.attemptId });
        if (!run.validSpacing(prefix.concat(buffer, placed, suffix))) continue;
        buffer.forEach((entry, slot) => { if (entry.role === "recycled") buffer[slot] = { ...entry, attemptId: draft.id() }; });
        return { queue: prefix.concat(buffer, placed, suffix), at: index + 1 + gap };
    }
    return { reason: "blocked_spacing" };
}
