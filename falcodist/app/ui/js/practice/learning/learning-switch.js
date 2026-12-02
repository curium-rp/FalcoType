// Learning is a switch (app.startup.learning), not an activity. It runs on a
// Drill and on English typed on Steno; English on QWERTY or in simple steno
// (no Plover link) runs without it.
import { getZone } from "../../core/settings-zones.js";
import { englishEngine } from "../english-run.js";

export const learningSwitch = () => !!getZone("app.startup").learning;

/** Learning is on and the activity takes it. */
export function learningApplies() {
    const { learning, activity } = getZone("app.startup");
    return !!learning && (activity === "drill" || (activity === "english" && englishEngine() === "steno"));
}

