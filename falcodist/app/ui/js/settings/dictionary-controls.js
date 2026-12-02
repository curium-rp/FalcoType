import { getDictionaryProfile } from "../steno-app/steno-engine.js";
import { getStenoDictionarySnapshot, profileTheory, reloadStenoDictionaries } from "../steno-app/steno-dict.js";
import { getZone, saveZone } from "../core/settings-zones.js";
import { fetchJSON } from "../core/api.js";
import { showToast } from "../core/ui.js";

const LABEL = { lapwing: "Lapwing", plover: "Plover" };
const HELP = {
    lapwing: "Standard Lapwing dictionaries, downloaded on demand from GitHub into userdata/theory/lapwing.",
    lapwing_modify: "Only your JSON files from this profile's folder, with the Lapwing extras on. Later filenames win. Reload after editing.",
    plover: "Standard Plover dictionaries, downloaded on demand from GitHub into userdata/theory/plover.",
    plover_modify: "Only your JSON files from this profile's folder. Later filenames win. Reload after editing.",
};

const count = value => Number(value || 0).toLocaleString();
const shortDate = iso => (iso ? String(iso).slice(0, 10) : "");

// Standard reports the downloaded stack in userdata/theory/<theory>/;
// Modify reports the user's own files and never mixes Standard entries.
function statusText(profile, snapshot) {
    const label = `${LABEL[profileTheory(profile)]} ${profile.endsWith("_modify") ? "Modify" : "Standard"}`;
    if (snapshot?.profile !== profile) return `Loading ${label} dictionaries…`;
    if (snapshot.load_error) return `${label}: ${snapshot.load_error}`;
    const entries = snapshot.files.reduce((total, file) => total + file.entries, 0);
    const extras = snapshot.theory !== "lapwing" ? "" : snapshot.generated_available === false ? " Lapwing extras unavailable." : " Lapwing extras on.";
    if (!snapshot.modify) {
        if (!snapshot.files.length) return `${label} (not downloaded yet) — click Download from GitHub.`;
        return `${label}: ${snapshot.files.length} dictionaries · ${count(entries)} entries.${extras}`;
    }
    if (!snapshot.files.length) return `${label}: no JSON files yet. Open the folder and add yours, or Copy Standard files, then Reload.${extras}`;
    return `${label}: ${snapshot.files.length} ${snapshot.files.length === 1 ? "file" : "files"} · ${count(entries)} entries · ${snapshot.files.map(file => file.name).join(", ")}.${extras}`;
}

function sourceStatusText(info, update) {
    if (!info) return "Checking local dictionary download status…";
    if (!info.installed) return "Not downloaded yet — click Download from GitHub to install.";
    const date = shortDate(info.commit_date || info.downloaded_at);
    const base = `Downloaded · commit ${info.short_sha || "unknown"}${date ? ` (${date})` : ""}`;
    if (update?.update_available) return `${base} · Update available (${update.latest_short_sha}).`;
    if (update && !update.update_available) return `${base} · Up to date.`;
    return base;
}

function sortByOrder(items, order) {
    const rank = new Map((order || []).map((name, i) => [name.toLowerCase(), i]));
    return [...items].sort((a, b) => {
        const ra = rank.get(a.toLowerCase()), rb = rank.get(b.toLowerCase());
        if (ra !== undefined && rb !== undefined) return ra - rb;
        if (ra !== undefined) return -1;
        if (rb !== undefined) return 1;
        return a.toLowerCase().localeCompare(b.toLowerCase());
    });
}

let initialized = false;
export function initDictionaryControls() {
    if (initialized) return;
    const el = id => document.getElementById(id);
    const select = el("activeTheorySelect");
    const folder = el("dictionaryFolder"), starter = el("dictionaryStarter"), reload = el("dictionaryReload");
    const actions = el("dictionaryModifyActions"), help = el("dictionaryProfileHelp"), status = el("dictionaryStatus");
    const stdActions = el("dictionaryStandardActions"), downloadBtn = el("dictionaryDownload");
    const checkBtn = el("dictionaryCheckUpdate"), srcFolderBtn = el("dictionarySourceFolder"), srcStatus = el("dictionarySourceStatus");
    const arrangeStd = el("dictionaryArrangeStd"), arrangeMod = el("dictionaryArrangeMod");
    const arrangePanel = el("dictionaryArrangePanel"), arrangeCount = el("dictionaryArrangeCount"), arrangeList = el("dictionaryArrangeList");
    const arrangeSubtitle = el("dictionaryArrangeSubtitle"), arrangeClose = el("dictionaryArrangeClose");
    const arrangeUp = el("dictionaryArrangeUp"), arrangeDown = el("dictionaryArrangeDown");
    const arrangeReset = el("dictionaryArrangeReset"), arrangeSave = el("dictionaryArrangeSave");
    if (!folder || !starter || !reload || !actions || !status) return;
    initialized = true;

    let busy = false, failure = null, disposed = false;
    const sourceCache = new Map();
    const updateCache = new Map();
    const pendingLoads = new Set();

    let arrangeOpen = false, arrangeProfile = "", arrangeItems = [], arrangeDefault = [], arrangeSelected = -1, arrangeDirty = false;
    let arrangeDisabled = new Set();

    const loadSourceInfo = (theory) => {
        if (pendingLoads.has(theory)) return;
        pendingLoads.add(theory);
        fetchJSON(`/api/steno/dictionaries/source/${theory}`)
            .then((info) => {
                if (!disposed) {
                    sourceCache.set(theory, info);
                    paint();
                }
            })
            .catch(() => {})
            .finally(() => pendingLoads.delete(theory));
    };

    const paintSelectLabels = () => {
        if (!select) return;
        for (const t of ["lapwing", "plover"]) {
            const opt = select.querySelector(`option[value="${t}"]`);
            const info = sourceCache.get(t);
            if (!opt) continue;
            if (!info) loadSourceInfo(t);
            else opt.textContent = info.installed ? `${LABEL[t]} · Standard` : `${LABEL[t]} · Standard (not downloaded yet)`;
        }
    };

    const paintArrange = () => {
        if (!arrangePanel || !arrangeList) return;
        arrangePanel.hidden = !arrangeOpen;
        if (!arrangeOpen) return;
        if (arrangeSubtitle && arrangeProfile) {
            const label = `${LABEL[profileTheory(arrangeProfile)]} ${arrangeProfile.endsWith("_modify") ? "Modify" : "Standard"}`;
            arrangeSubtitle.textContent = `Priority (top wins) · ${label}`;
        }
        if (arrangeCount) arrangeCount.textContent = String(arrangeItems.length);
        arrangeList.innerHTML = "";
        arrangeItems.forEach((name, index) => {
            const enabled = !arrangeDisabled.has(name.toLowerCase());
            const row = document.createElement("div");
            row.className = `curriculum-pick dict-arrange-row${index === arrangeSelected ? " is-on" : ""}${enabled ? "" : " is-off"}`;
            row.setAttribute("role", "button");
            row.tabIndex = 0;
            row.dataset.index = String(index);

            const label = document.createElement("span");
            label.className = "dict-arrange-name";
            label.textContent = `${index + 1}. ${name}`;

            const check = document.createElement("input");
            check.type = "checkbox";
            check.className = "dict-arrange-check";
            check.checked = enabled;
            check.dataset.toggle = String(index);
            check.setAttribute("aria-label", `Enable ${name}`);

            row.append(label, check);
            arrangeList.appendChild(row);
        });
        if (arrangeUp) arrangeUp.disabled = busy || arrangeSelected <= 0;
        if (arrangeDown) arrangeDown.disabled = busy || arrangeSelected < 0 || arrangeSelected >= arrangeItems.length - 1;
        if (arrangeReset) arrangeReset.disabled = busy || !arrangeItems.length;
        if (arrangeSave) arrangeSave.disabled = busy || !arrangeItems.length || !arrangeDirty;
    };

    const paint = () => {
        if (disposed) return;
        const profile = getDictionaryProfile(), modify = profile.endsWith("_modify"), theory = profileTheory(profile);
        paintSelectLabels();
        actions.hidden = !modify;
        if (stdActions) stdActions.hidden = modify;
        folder.disabled = starter.disabled = reload.disabled = busy;
        if (downloadBtn) downloadBtn.disabled = busy;
        if (checkBtn) checkBtn.disabled = busy;
        if (srcFolderBtn) srcFolderBtn.disabled = busy;
        if (arrangeStd) arrangeStd.disabled = busy;
        if (arrangeMod) arrangeMod.disabled = busy;
        if (help) help.textContent = HELP[profile];
        status.textContent = busy ? `${statusText(profile, null)}` : failure?.profile === profile ? failure.message : statusText(profile, getStenoDictionarySnapshot());

        if (srcStatus) srcStatus.hidden = modify;
        if (!modify) {
            const info = sourceCache.get(theory);
            const update = updateCache.get(theory);
            if (!info) loadSourceInfo(theory);
            if (downloadBtn) {
                downloadBtn.textContent = !info?.installed
                    ? "Download from GitHub"
                    : update?.update_available
                        ? `Update (${update.latest_short_sha})`
                        : "Re-download";
                downloadBtn.classList.toggle("is-gold", !info?.installed || !!update?.update_available);
            }
            if (checkBtn) checkBtn.hidden = !info?.installed;
            if (srcFolderBtn) srcFolderBtn.hidden = !info?.installed;
            if (arrangeStd) arrangeStd.hidden = !info?.installed;
            if (srcStatus) srcStatus.textContent = sourceStatusText(info, update);
        } else if (downloadBtn) {
            downloadBtn.classList.remove("is-gold");
        }
        if (arrangeOpen && arrangeProfile !== profile) arrangeOpen = false;
        paintArrange();
    };

    // Every action belongs to the profile it started on; a switch mid-way drops its result.
    const run = async (operation, success, { requireModify = true } = {}) => {
        const profile = getDictionaryProfile();
        if (busy || disposed || (requireModify && !profile.endsWith("_modify"))) return;
        busy = true; failure = null; paint();
        try {
            const message = await operation(profile, profileTheory(profile));
            if (!disposed && getDictionaryProfile() === profile) showToast(typeof message === "string" && message ? message : success, "success");
        } catch (error) {
            if (!disposed && getDictionaryProfile() === profile) { failure = { profile, message: error.message || "Could not load dictionaries" }; showToast(failure.message, "error"); }
        } finally { busy = false; paint(); }
    };

    const open = () => run(profile => fetchJSON(`/api/steno/dictionaries/${profile}/open`, { method: "POST" }), "Dictionary folder opened. Add JSON files here, then Reload.");
    const copy = () => run(async profile => {
        const result = await fetchJSON(`/api/steno/dictionaries/${profile}/starter`, { method: "POST" });
        await reloadStenoDictionaries(profile);
        return result.written.length ? `Copied ${result.written.join(", ")}${result.kept.length ? `; kept your ${result.kept.join(", ")}` : ""}` :
            "Every Standard file is already in the folder; nothing was replaced";
    });
    const refresh = () => run(profile => reloadStenoDictionaries(profile), "Dictionaries reloaded");

    const download = () => run(async (profile, theory) => {
        const info = await fetchJSON(`/api/steno/dictionaries/source/${theory}/download`, { method: "POST" });
        sourceCache.set(theory, info);
        updateCache.delete(theory);
        await reloadStenoDictionaries(profile);
        return `Downloaded ${LABEL[theory]} (${info.short_sha}) to userdata`;
    }, "Dictionaries downloaded", { requireModify: false });

    const check = () => run(async (_profile, theory) => {
        const res = await fetchJSON(`/api/steno/dictionaries/source/${theory}/check`, { method: "POST" });
        updateCache.set(theory, res);
        return res.update_available
            ? `Update available for ${LABEL[theory]}: ${res.latest_short_sha}`
            : `${LABEL[theory]} dictionaries are up to date (${res.latest_short_sha})`;
    }, "Checked for dictionary updates", { requireModify: false });

    const openSource = () => run((_profile, theory) => fetchJSON(`/api/steno/dictionaries/source/${theory}/open`, { method: "POST" }),
        "Theory folder opened.", { requireModify: false });

    const toggleArrange = async () => {
        const profile = getDictionaryProfile();
        if (busy || disposed) return;
        if (arrangeOpen && arrangeProfile === profile) {
            arrangeOpen = false;
            paintArrange();
            return;
        }
        try {
            const data = await fetchJSON(`/api/steno/dictionaries/order/${profile}`);
            if (disposed || getDictionaryProfile() !== profile) return;
            arrangeProfile = profile;
            arrangeItems = [...(data.items || [])];
            arrangeDefault = [...(data.default_order || [])];
            arrangeDisabled = new Set((data.disabled || []).map(name => name.toLowerCase()));
            arrangeSelected = arrangeItems.length ? 0 : -1;
            arrangeDirty = false;
            arrangeOpen = true;
            paintArrange();
        } catch (error) {
            showToast(error.message || "Could not load dictionary order", "error");
        }
    };

    const onListClick = (event) => {
        if (event.target.closest("[data-toggle]")) return;
        const btn = event.target.closest("[data-index]");
        if (!btn) return;
        arrangeSelected = Number(btn.dataset.index);
        paintArrange();
    };

    const onListChange = (event) => {
        const toggle = event.target.closest("[data-toggle]");
        if (!toggle) return;
        const name = arrangeItems[Number(toggle.dataset.toggle)];
        if (!name) return;
        if (toggle.checked) arrangeDisabled.delete(name.toLowerCase());
        else arrangeDisabled.add(name.toLowerCase());
        arrangeDirty = true;
        paintArrange();
    };

    const moveSelected = (delta) => {
        const next = arrangeSelected + delta;
        if (arrangeSelected < 0 || next < 0 || next >= arrangeItems.length) return;
        const copy = [...arrangeItems];
        const [item] = copy.splice(arrangeSelected, 1);
        copy.splice(next, 0, item);
        arrangeItems = copy;
        arrangeSelected = next;
        arrangeDirty = true;
        paintArrange();
    };

    const resetOrder = () => {
        const current = arrangeItems[arrangeSelected];
        arrangeItems = sortByOrder(arrangeItems, arrangeDefault);
        if (!arrangeProfile.endsWith("_modify")) {
            const defaults = new Set(arrangeDefault.map(name => name.toLowerCase()));
            arrangeDisabled = new Set(arrangeItems.map(name => name.toLowerCase()).filter(name => !defaults.has(name)));
        } else {
            arrangeDisabled.clear();
        }
        arrangeSelected = current ? arrangeItems.indexOf(current) : (arrangeItems.length ? 0 : -1);
        arrangeDirty = true;
        paintArrange();
    };

    const saveOrder = () => run(async (profile) => {
        const zone = getZone("app.steno_theory") || {};
        const nextOrder = { ...(zone.dictionary_order || {}), [profile]: [...arrangeItems] };
        const nextDisabled = { ...(zone.dictionary_disabled || {}), [profile]: arrangeItems.filter(n => arrangeDisabled.has(n.toLowerCase())) };
        await saveZone("app.steno_theory", { dictionary_order: nextOrder, dictionary_disabled: nextDisabled });
        arrangeDirty = false;
        arrangeOpen = false;
        await reloadStenoDictionaries(profile);
        return "Dictionary order saved and reloaded";
    }, "Dictionary order saved", { requireModify: false });

    const closeArrange = () => {
        if (!arrangeOpen) return;
        arrangeOpen = false;
        paintArrange();
    };
    const onBackdropClick = (event) => {
        if (event.target === arrangePanel) closeArrange();
    };
    const onKeydown = (event) => {
        if (event.key !== "Escape" || !arrangeOpen) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        closeArrange();
    };

    const changed = () => { failure = null; paint(); };
    const onUp = () => moveSelected(-1);
    const onDown = () => moveSelected(1);
    folder.addEventListener("click", open); starter.addEventListener("click", copy); reload.addEventListener("click", refresh);
    downloadBtn?.addEventListener("click", download);
    checkBtn?.addEventListener("click", check);
    srcFolderBtn?.addEventListener("click", openSource);
    arrangeStd?.addEventListener("click", toggleArrange);
    arrangeMod?.addEventListener("click", toggleArrange);
    arrangeClose?.addEventListener("click", closeArrange);
    arrangePanel?.addEventListener("click", onBackdropClick);
    arrangeList?.addEventListener("click", onListClick);
    arrangeList?.addEventListener("change", onListChange);
    arrangeUp?.addEventListener("click", onUp);
    arrangeDown?.addEventListener("click", onDown);
    arrangeReset?.addEventListener("click", resetOrder);
    arrangeSave?.addEventListener("click", saveOrder);
    window.addEventListener("keydown", onKeydown, true);
    document.addEventListener("steno-dict-ready", changed); document.addEventListener("steno-theory-changed", changed);
    const dispose = () => {
        disposed = true;
        folder.removeEventListener("click", open); starter.removeEventListener("click", copy); reload.removeEventListener("click", refresh);
        downloadBtn?.removeEventListener("click", download);
        checkBtn?.removeEventListener("click", check);
        srcFolderBtn?.removeEventListener("click", openSource);
        arrangeStd?.removeEventListener("click", toggleArrange);
        arrangeMod?.removeEventListener("click", toggleArrange);
        arrangeClose?.removeEventListener("click", closeArrange);
        arrangePanel?.removeEventListener("click", onBackdropClick);
        arrangeList?.removeEventListener("click", onListClick);
        arrangeList?.removeEventListener("change", onListChange);
        arrangeUp?.removeEventListener("click", onUp);
        arrangeDown?.removeEventListener("click", onDown);
        arrangeReset?.removeEventListener("click", resetOrder);
        arrangeSave?.removeEventListener("click", saveOrder);
        window.removeEventListener("keydown", onKeydown, true);
        document.removeEventListener("steno-dict-ready", changed); document.removeEventListener("steno-theory-changed", changed);
        window.removeEventListener("pagehide", dispose); initialized = false;
    };
    window.addEventListener("pagehide", dispose, { once: true });
    for (const t of ["lapwing", "plover"]) loadSourceInfo(t);
    paint();
}
