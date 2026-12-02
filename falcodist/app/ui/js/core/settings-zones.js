import { fetchJSON } from "./api.js";
import { SETTINGS } from "./settings-schema.js";

// The browser's one settings store. Zones and defaults come from the generated
// settings-schema.js (app/logic/settings_schema.py); the map of every zone and
// its UI is All md/settings_zone.md. Boot loads every zone in one request;
// getZone is synchronous after that. A save shows at once (optimistic): a
// zone's value is its last saved value plus its unsaved patches, in order, and
// a rejected patch drops out again. A preview (a slider being dragged) shows
// on top without saving; a save of the same keys replaces it, and closing the
// app saves what is left. Every change fires "settings-change" with
// { zone, values }. Each zone has one save queue across callers.
const clone = value => JSON.parse(JSON.stringify(value));
const confirmed = new Map(Object.entries(SETTINGS).map(([zone, spec]) => [zone, clone(spec.defaults)]));
const unsaved = new Map(Object.keys(SETTINGS).map(zone => [zone, []]));
const previews = new Map();
const queues = new Map();
const closeFlushers = new Set();
// Which save last confirmed each zone, so an older load reply cannot undo it.
const savedAt = new Map();
// A load reply held back while the zone had a save queued: it is the server's
// value if that save fails.
const heldLoads = new Map();
let saveSerial = 0;
let loading = null;

function known(zone) {
    if (!Object.hasOwn(SETTINGS, zone)) throw new Error(`Unknown settings zone: ${zone}`);
    return zone;
}

function changed(zone) {
    if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("settings-change", { detail: { zone, values: getZone(zone) } }));
}

function confirm(zone, next) {
    confirmed.set(zone, { ...clone(SETTINGS[zone].defaults), ...next });
    changed(zone);
}

export function registerCloseFlush(flush) { closeFlushers.add(flush); }

export function zoneDefaults(zone) { return clone(SETTINGS[known(zone)].defaults); }

// Choices and bounds per key: { choices, min, max, step }.
export function zoneLimits(zone) { return clone(SETTINGS[known(zone)].limits); }

export function getZone(zone, { preview = true } = {}) {
    const value = unsaved.get(known(zone)).reduce((merged, patch) => ({ ...merged, ...patch }), confirmed.get(zone));
    return clone(preview ? { ...value, ...previews.get(zone) } : value);
}

// Show values without saving them, e.g. while a slider is dragged.
export function previewZone(zone, patch) {
    previews.set(known(zone), { ...previews.get(zone), ...patch });
    changed(zone);
}

// With a key, whether that key is previewed; zones share previews across controls.
export function hasPreview(zone, key = null) {
    const preview = previews.get(known(zone));
    return !!preview && (key === null || Object.hasOwn(preview, key));
}

// With keys, drops only those keys from the zone's preview.
export function cancelPreview(zone, keys = null) {
    const preview = previews.get(known(zone));
    if (!preview) return;
    const left = keys ? Object.fromEntries(Object.entries(preview).filter(([key]) => !keys.includes(key))) : {};
    if (Object.keys(left).length === Object.keys(preview).length) return;
    if (Object.keys(left).length) previews.set(zone, left); else previews.delete(zone);
    changed(zone);
}

// Takes the server's values for these zones. A zone saved while the request was
// out keeps its value: the save's own reply is newer.
function fetchZones(zones) {
    const started = saveSerial;
    return fetchJSON("/api/settings").then(all => {
        for (const zone of zones) {
            if (!all?.[zone] || (savedAt.get(zone) || 0) > started) continue;
            if (queues.has(zone)) heldLoads.set(zone, all[zone]);
            else confirm(zone, all[zone]);
        }
    });
}

// Every zone in one request; later callers share the first load.
export function loadAllZones({ reload = false } = {}) {
    if (!loading || reload) {
        loading = fetchZones(Object.keys(SETTINGS));
        loading.catch(() => { loading = null; });
    }
    return loading;
}

// Re-reads zones the server itself changed (e.g. the voice reset after a model
// switch), without repainting the others.
export function reloadZones(zones) { return fetchZones(zones.map(known)); }

export async function loadZone(zone) {
    known(zone);
    await loadAllZones();
    await queues.get(zone)?.catch(() => {});
    return getZone(zone);
}

// Save several zones in one transaction: all of them land, or none.
export function saveZones(patches) {
    const zones = Object.keys(patches).map(known);
    const body = JSON.stringify(patches);
    const own = Object.fromEntries(zones.map(zone => [zone, clone(patches[zone])]));
    for (const zone of zones) {
        const left = Object.fromEntries(Object.entries(previews.get(zone) || {}).filter(([key]) => !Object.hasOwn(own[zone], key)));
        if (Object.keys(left).length) previews.set(zone, left); else previews.delete(zone);
    }
    for (const zone of zones) { unsaved.get(zone).push(own[zone]); changed(zone); }
    const settle = zone => unsaved.set(zone, unsaved.get(zone).filter(patch => patch !== own[zone]));
    const before = Promise.all(zones.map(zone => (queues.get(zone) || Promise.resolve()).catch(() => {})));
    const saved = before.then(() => fetchJSON("/api/settings", { method: "PUT", body })).then(result => {
        const serial = ++saveSerial;
        for (const zone of zones) { settle(zone); savedAt.set(zone, serial); heldLoads.delete(zone); confirm(zone, result[zone]); }
        return result;
    }, error => {
        for (const zone of zones) {
            settle(zone);
            // The last queued save failed: a held load is what the server has.
            if (heldLoads.has(zone) && queues.get(zone) === saved) { confirm(zone, heldLoads.get(zone)); heldLoads.delete(zone); }
            else changed(zone);
        }
        throw error;
    });
    for (const zone of zones) {
        queues.set(zone, saved);
        const clear = () => { if (queues.get(zone) === saved) queues.delete(zone); };
        saved.then(clear, clear);
    }
    return saved;
}

// Resolves with the zone's full saved values.
export function saveZone(zone, partial) {
    return saveZones({ [known(zone)]: partial }).then(result => clone(result[zone]));
}

export async function flushSettingsWrites() {
    if (previews.size) saveZones(Object.fromEntries(previews)).catch(() => {});
    // New writes can join while an earlier batch is completing.
    while (queues.size) {
        const results = await Promise.allSettled(Array.from(new Set(queues.values())));
        const failed = results.find(result => result.status === "rejected");
        if (failed) throw failed.reason;
    }
}

let closeState = null;
export function cancelSettingsClose() {
    if (!closeState) return;
    closeState.cancelled = true;
    if (closeState.body) closeState.body.inert = closeState.wasInert;
    closeState = null;
    document.dispatchEvent(new CustomEvent("settings-close-failed"));
}

export function prepareSettingsClose() {
    if (closeState) return closeState.task;
    const body = document.body;
    const state = { body, wasInert: body?.inert || false, cancelled: false };
    closeState = state;
    if (body) body.inert = true;
    state.task = (async () => {
        let timeout;
        try {
            await Promise.race([
                flushSettingsWrites().then(() => Promise.all(Array.from(closeFlushers, flush => flush()))),
                new Promise((_, reject) => {
                    timeout = setTimeout(() => reject(new Error("Settings save timed out")), 10000);
                }),
            ]);
            return true;
        } catch (err) {
            console.warn("[Settings] Close delayed:", err);
            return false;
        } finally {
            clearTimeout(timeout);
        }
    })().then(saved => {
        if (state.cancelled) return false;
        if (!saved) cancelSettingsClose();
        return saved;
    });
    return state.task;
}

if (typeof window !== "undefined") {
    window.__falcoPrepareClose = prepareSettingsClose;
    window.__falcoCancelClose = cancelSettingsClose;
}
