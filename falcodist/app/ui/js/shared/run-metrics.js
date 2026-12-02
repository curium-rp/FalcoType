// A run's scores, worked out one way for Practice, Book and English: speed,
// accuracy, the press spacing behind Consistency, and how they show on screen.
// Every speed in the app is characters over active time (Monkeytype's WPM);
// every accuracy is correct attempts over attempts in the run's basis.
import { kogasa } from "../graph/graph-model.js";

export const CHARS_PER_WORD = 5;
const CHAR_MINUTE_MS = 60000 / CHARS_PER_WORD;

export const round1 = value => Math.round((Number(value) || 0) * 10) / 10;

/** Words per minute for `chars` characters over `ms` of active time. */
export function wpm(chars, ms) {
    return ms > 0 ? (Number(chars) || 0) * CHAR_MINUTE_MS / ms : 0;
}

/** The characters a speed stands for over `ms`: wpm()'s inverse. */
export function charsAt(speed, ms) {
    return (Number(speed) || 0) * Math.max(0, Number(ms) || 0) / CHAR_MINUTE_MS;
}

/** Percent of attempts that were right, to 0.1. A run with a miss never shows as perfect. */
export function accuracy(correct, attempts) {
    if (!(attempts > 0)) return 100;
    correct = Math.max(0, Math.min(Number(correct) || 0, attempts));
    const percent = round1(correct / attempts * 100);
    return correct < attempts ? Math.min(99.9, percent) : percent;
}

/** A speed on screen: whole on live bars, to 0.1 on results. */
export function formatWpm(value, digits = 0) {
    const speed = Math.max(0, Number(value) || 0);
    return String(digits ? round1(speed) : Math.round(speed));
}

/** An accuracy on screen. Below 100 never rounds up to it: a miss stays visible. */
export function formatAccuracy(value, digits = 0) {
    const percent = Math.max(0, Math.min(100, Number.isFinite(Number(value)) ? Number(value) : 100));
    if (percent >= 100) return "100%";
    return `${digits ? Math.min(99.9, round1(percent)) : Math.min(99, Math.round(percent))}%`;
}

// ---- Press spacing (Consistency) ----

export const newCadence = () => ({ count: 0, mean: 0, m2: 0, last: null, pending: null, idle: 0 });

const addSample = (stats, value) => {
    const delta = value - stats.mean;
    stats.count++;
    stats.mean += delta / stats.count;
    stats.m2 = Math.max(0, stats.m2 + delta * (value - stats.mean));
};

export function observeCadence(cadence, time) {
    if (!Number.isFinite(time) || time < 0 || cadence.last !== null && time < cadence.last) return;
    if (cadence.last !== null) {
        // As Monkeytype, the newest interval waits: the run's final one never counts.
        if (cadence.pending !== null) addSample(cadence, cadence.pending);
        cadence.pending = time - cadence.last;
        // Clock seconds with no press between these two presses: 0.9s and 3.1s leave seconds 1 and 2 empty.
        cadence.idle += Math.max(0, Math.floor(time / 1000) - Math.floor(cadence.last / 1000) - 1) * 1000;
    }
    cadence.last = time;
}

export function cadenceConsistency(cadence) {
    if (cadence.count < 2 || cadence.mean <= 0) return null;
    return kogasa(cadence);
}

// The press spacing behind a score, kept as small summary numbers.
export function cadenceStats(cadence) {
    if (cadence.count < 2 || cadence.mean <= 0) return { interval_avg_ms: null, interval_sd_ms: null, interval_count: null, idle_ms: null };
    return { interval_avg_ms: round1(cadence.mean), interval_sd_ms: round1(Math.sqrt(cadence.m2 / cadence.count)),
        interval_count: cadence.count, idle_ms: cadence.idle };
}

// QWERTY Consistency, as Monkeytype: how steady the typed characters are from
// one active second to the next. Empty seconds count; the unfinished last does not.
export const newKeyRate = () => ({ count: 0, mean: 0, m2: 0, second: 0, keys: 0 });

export function advanceKeyRate(rate, ms) {
    for (const through = Math.floor(ms / 1000); rate.second < through; rate.second++) {
        addSample(rate, rate.keys);
        rate.keys = 0;
    }
}

export function observeKeyRate(rate, ms) {
    advanceKeyRate(rate, ms);
    rate.keys++;
}

// What became of a word's letters when it ended with this text.
export function letterOutcome(expected, actual, caseSensitive = true) {
    const fold = text => [...String(text || "").trim()].map(letter => caseSensitive ? letter : letter.toLowerCase());
    const want = fold(expected), got = fold(actual);
    const wrong = got.slice(0, want.length).filter((letter, index) => letter !== want[index]).length;
    return { correct: Math.min(got.length, want.length) - wrong, wrong,
        extra: Math.max(0, got.length - want.length), missed: Math.max(0, want.length - got.length) };
}
