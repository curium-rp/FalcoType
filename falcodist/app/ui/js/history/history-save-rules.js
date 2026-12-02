// History save rules, as Monkeytype's minWpm / minAcc, but checked when a run
// ends instead of failing it live. A run under a rule still shows its result;
// it is never saved, staged or journaled. Drill always saves: it is for learning,
// where slow, messy runs are the point. The rules live in the app.history zone
// (History settings panel); 0 turns a rule off.
import { getZone } from "../core/settings-zones.js";
import { keepsRunDetail } from "./book-history-contract.js";

const whole = value => Math.round(value * 10) / 10;

/** Why this run may not be saved, or null when it may. */
export function historySaveRejection(summary, rules = getZone("app.history")) {
    if (!summary || keepsRunDetail(summary)) return null;
    const reasons = [];
    const minWpm = Number(rules?.min_wpm) || 0, minAccuracy = Number(rules?.min_accuracy) || 0;
    if (minWpm > 0 && Number.isFinite(summary.wpm) && summary.wpm < minWpm) {
        reasons.push({ rule: "min_wpm", text: `${whole(summary.wpm)} WPM is under your ${minWpm} WPM minimum` });
    }
    if (minAccuracy > 0 && Number.isFinite(summary.accuracy) && summary.accuracy < minAccuracy) {
        reasons.push({ rule: "min_accuracy", text: `accuracy ${whole(summary.accuracy)}% is under your ${minAccuracy}% minimum` });
    }
    if (!reasons.length) return null;
    return { rules: reasons.map(reason => reason.rule), text: reasons.map(reason => reason.text).join("; ") };
}

/**
 * Active time from which a run stopped before its target (Esc, Ctrl+R, Book's
 * Ctrl+Enter on a target) saves by itself, marked stopped. Under it the run is
 * discarded and counts as an unfinished attempt. Every activity, Drill included.
 */
export function stopSaveMs(rules = getZone("app.history")) {
    return (Number(rules?.stop_save_minutes) || 5) * 60000;
}

/** Status line for a result page: "Not saved · accuracy 68% is under your 75% minimum". */
export function historyRejectionStatus(rejection) {
    return rejection ? `Not saved · ${rejection.text}` : "";
}

/** The toast, shown once per run. */
export function historyRejectionToast(rejection) {
    const text = rejection.text.charAt(0).toUpperCase() + rejection.text.slice(1);
    return `Not saved to History: ${text}. Change the rules in History settings.`;
}
