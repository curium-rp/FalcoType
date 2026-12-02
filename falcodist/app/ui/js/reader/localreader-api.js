import { fetchJSON as hostFetchJSON } from "../core/api.js";
import { invalidatePromptCache } from "./tts.js";

// Shared UI requests stay on FalcoType's API and preserve its practice audio lifecycle.
export async function fetchJSON(endpoint, options = {}) {
    const path = endpoint.split("?")[0];
    const writing = (options.method || "GET").toUpperCase() === "POST";
    const selecting = writing && path === "/api/system/models/select";
    const changingAudio = writing && (selecting || path === "/api/system/models/delete" || path === "/api/blending/apply");
    if (!changingAudio) return hostFetchJSON(endpoint, options);

    const wasReady = window.isEngineReady;
    if (selecting) window.isEngineReady = false;
    invalidatePromptCache(false);
    let succeeded = false;
    try {
        const result = await hostFetchJSON(endpoint, options);
        succeeded = true;
        return result;
    } finally {
        if (selecting && !succeeded) window.isEngineReady = wasReady;
        invalidatePromptCache();
    }
}
