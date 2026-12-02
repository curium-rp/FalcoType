// English (activity.english) remembers only its tier: switching to it loads
// words, and opening any lesson leaves it for Drill.
// Drill remembers its last pick (activity.drill): a group lesson, the minimum
// save. Learning is a switch on the activity, not one of its
// own, so a Drill with or without Learning opens the same pick. Boot opens the
// activity's pick, and so does every activity change. With nothing saved, the
// activity keeps the open lesson (boot opens its fallback instead). An activity
// change decides what opens: the new activity's pick, or, when the shown lesson
// stays, "practice-activity-keep" so Practice restarts it in the new activity.
import { state } from "../core/state.js";
import { getZone, saveZone } from "../core/settings-zones.js";
import { libraryHasLesson } from "./curriculum.js";
import { saveStartup } from "../core/startup.js";

const LESSON_ACTIVITIES = new Set(["drill"]);
const NONE = { group: "", lesson: "" };

const activity = () => getZone("app.startup").activity;
const pickZone = () => LESSON_ACTIVITIES.has(activity()) ? `activity.${activity()}` : "";
const samePick = (a, b) => a.group === b.group && a.lesson === b.lesson;
const isEmpty = pick => samePick(pick, NONE);

// What Practice shows now, from the events that open a lesson.
let shown = { ...NONE };

function remember(pick) {
    shown = pick;
    const zone = pickZone();
    if (!zone || isEmpty(pick) || samePick(getZone(zone), pick)) return;
    saveZone(zone, pick).catch(err => console.warn("[Activity] Pick not saved:", err));
}

// False when the pick is empty or no longer in the library.
async function open(pick) {
    if (!pick.group || !pick.lesson || !await libraryHasLesson(pick.group, pick.lesson)) return false;
    document.dispatchEvent(new CustomEvent("practice-apply-lesson", { detail: { group: pick.group, lesson: pick.lesson } }));
    return true;
}

// Opens the current activity's last pick; else keeps what is shown (keep), else
// runs fallback.
export async function openActivityPick({ fallback = null, keep = null } = {}) {
    // English has no pick: Practice loads the tier's words.
    if (activity() === "english") {
        document.dispatchEvent(new CustomEvent("practice-english-open"));
        return;
    }
    const zone = pickZone();
    if (!zone) return;
    const pick = getZone(zone);
    if (!isEmpty(shown) && samePick(pick, shown)) return keep?.();
    try {
        if (await open(pick)) return;
    } catch (err) {
        console.warn("[Activity] Last pick not opened:", err);
    }
    if (isEmpty(shown)) return fallback?.();
    remember(shown);
    keep?.();
}

// The activity the change listener last acted on.
let last = "";

// A lesson opened from the sidebar while English is on: it is a
// drill now. The switch opens nothing; the lesson being opened is the pick.
export function leaveEnglish() {
    if (activity() !== "english") return;
    last = "drill";
    saveStartup({ activity: "drill" }).catch(err => console.warn("[Activity] Drill not saved:", err));
}

export function initActivityMemory() {
    document.addEventListener("practice-lesson-change", () => {
        if (state.practiceGroup && state.practiceLesson) remember({ ...NONE, group: state.practiceGroup, lesson: state.practiceLesson });
        // English words replaced the lesson: no lesson is shown to keep.
        else if (activity() === "english") shown = { ...NONE };
    });
    last = activity();
    document.addEventListener("settings-change", ({ detail: { zone } }) => {
        if (zone !== "app.startup" || activity() === last) return;
        last = activity();
        const keep = () => document.dispatchEvent(new CustomEvent("practice-activity-keep"));
        openActivityPick({ keep, fallback: keep });
    });
}
