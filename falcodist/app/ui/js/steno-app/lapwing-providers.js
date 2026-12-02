// Builds Lapwing Python dictionary providers from data extracted by the Python backend
// (/api/steno/dictionaries/source/lapwing/extras). Zero hardcoded tables live in JS.
import { createJeffPhrasing } from "./lapwing/jeff-phrasing.js";
import { createEmilySymbols } from "./lapwing/emily-symbols.js";
import { createEmilyModifiers } from "./lapwing/emily-modifiers.js";
import { createAbbyLeftHandModifiers } from "./lapwing/abby-left-hand-modifiers.js";

const BUILDERS = [
    ["jeffPhrasing", createJeffPhrasing],
    ["abbyLeftHandModifiers", createAbbyLeftHandModifiers],
    ["emilyModifiers", createEmilyModifiers],
    ["emilySymbols", createEmilySymbols],
];

export function createLapwingProviders(data) {
    const tables = data?.providers ?? data;
    if (!tables || typeof tables !== "object") return Object.freeze([]);
    const list = [];
    for (const [key, build] of BUILDERS) {
        if (tables[key]) list.push(build(tables[key]));
    }
    return Object.freeze(list);
}

export async function loadLapwingProviders(profile = "lapwing") {
    const response = await fetch(`/api/steno/dictionaries/source/lapwing/extras?profile=${encodeURIComponent(profile)}`, {
        cache: "no-store",
    });
    if (!response.ok) throw new Error("Could not load Lapwing extras from backend");
    const payload = await response.json();
    if (!payload?.available) throw new Error("Lapwing .py extras are not downloaded yet");
    return createLapwingProviders(payload.providers);
}
