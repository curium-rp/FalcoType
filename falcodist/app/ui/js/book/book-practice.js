import { state } from "../core/state.js";
import { fetchJSON } from "../core/api.js";
import { initBookTyping } from "./book-typing.js";
import { createPracticeStatusChannel } from "./book-practice-status.js";
import { createLeaseKeeper, createPageBackoff, readerLinkStatus } from "./book-reader-link.js";
import { traceBook, bookTraceState } from "./book-trace.js";
import { getBookDisplaySettings, applyReaderDisplay, clearReaderDisplay } from "../settings/book-profile.js";
import { initStenoEngine } from "../steno-app/steno-engine.js";
import { setSidebarDocked } from "../shell/sidebar.js";

const TAGS = new Set(["p", "span", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "em", "b", "i",
    "br", "hr", "sup", "sub", "ruby", "rt", "rp", "code", "pre", "blockquote", "figure", "figcaption",
    "ul", "ol", "li", "table", "caption", "thead", "tbody", "tfoot", "tr", "td", "th"]);
const OMIT = new Set(["script", "style", "iframe", "object", "embed", "svg", "link", "meta", "form", "input", "button"]);
const temporaryFailure = error => error.name === "AbortError" || error.networkFailure || [500, 502, 503, 504].includes(error.status);
// Client budgets per poll stage. Each exceeds the host's sequential Reader
// calls for that request (current may also read display settings).
const STAGE_TIMEOUT_MS = { current: 4000, sync: 2500, display: 2500, page: 12000 };
const HANDOFF_POLL_MS = 80;
// A lost lease with the same Reader reconnects only after the Reader's own
// six-second lease has certainly expired; a new Reader launch reconnects at once.
const SAME_READER_RECONNECT_MS = 6500;
// Bridge API v5 (All md/EPUB_server.md): races answer "stale"/"superseded"
// results instead of 409. They reject as StaleSelection, which typing ignores.
const BRIDGE_API = 5;
export const staleSelection = message => Object.assign(new Error(message || "Reader selection has changed."), { name: "StaleSelection" });
const commandOutcome = result => result.status === "applied" ? null :
    ["stale", "superseded"].includes(result.status) ? staleSelection(result.error) :
        new Error(result.error || "Reader rejected the command.");
let requestMode = null;

// History and the visible switch share the controller's initialization and
// request fencing. False also covers a failed or superseded request.
export function requestBookPractice(active) {
    const requested = !!active;
    return requestMode ? requestMode(requested) : Promise.resolve(requested === !!state.bookPractice);
}

async function fetchReaderJSON(endpoint, options) {
    try { return await fetchJSON(endpoint, options); }
    catch (error) {
        if (error instanceof TypeError) error.networkFailure = true;
        throw error;
    }
}

export function renderBookContent(host, current) {
    const parsed = document.createElement("template");
    parsed.innerHTML = current.html.replace(/\[PAUSE_\d+\]\s*/g, "");
    const copy = node => {
        if (node.nodeType === 3) {
            if (!current.units) return document.createTextNode(node.textContent);
            const text = document.createElement("span");
            text.textContent = node.textContent;
            return text;
        }
        if (node.nodeType !== 1) return document.createDocumentFragment();
        const tag = node.tagName.toLowerCase();
        if (OMIT.has(tag)) return document.createDocumentFragment();
        if (tag === "img") {
            const match = (node.getAttribute("src") || "").match(/^\/api\/library\/image\/([^/]+)\/([^/?#]+)$/);
            if (!match) return document.createDocumentFragment();
            try {
                const book = decodeURIComponent(match[1]);
                const image = decodeURIComponent(match[2]);
                if (book !== current.book_id || /[\/\\\x00]/.test(image) || image === "." || image === "..") return document.createDocumentFragment();
                const el = document.createElement("img");
                el.src = `/api/epub/image/${encodeURIComponent(book)}/${encodeURIComponent(image)}`;
                el.alt = node.getAttribute("alt") || "Illustration";
                el.className = "book-practice-image epub-practice-image";
                const unit = node.getAttribute("data-falco-unit");
                if (current.units && unit !== null) el.dataset.falcoUnit = unit;
                return el;
            } catch { return document.createDocumentFragment(); }
        }
        const unit = node.getAttribute("data-falco-unit");
        const annotation = node.matches('[role="doc-noteref"], [epub\\:type="noteref"], [data-footnote-id], .footnote-ref') ||
            (tag === "a" && /(?:#|\/)(?:fn|footnote|note)[-_\d]/i.test(node.getAttribute("href") || ""));
        const el = tag === "s" ? document.createElement("div") : tag === "n" ? document.createElement("span") :
            tag === "a" || annotation ? document.createElement("span") :
            current.units && unit !== null && !TAGS.has(tag) ? document.createElement("div") :
            TAGS.has(tag) ? document.createElement(tag) : document.createDocumentFragment();
        if (current.units && unit !== null) el.dataset.falcoUnit = unit;
        if (tag === "n" && node.dataset.blockId) el.dataset.bookBlock = node.dataset.blockId;
        if (annotation && el.nodeType === 1) el.dataset.bookAnnotation = "footnote";
        // The drawing is left out here, but the Reader still treats this unit as a figure.
        if (current.units && unit !== null && el.nodeType === 1 && node.querySelector("svg, picture")) el.dataset.bookPicture = "1";
        if (node.classList.contains("book-heading") && el.nodeType === 1) el.classList.add("book-heading");
        if (tag === "s") {
            el.className = "book-practice-scene-break epub-practice-scene-break";
            el.setAttribute("role", "separator");
        }
        for (const child of node.childNodes) el.append(copy(child));
        if (tag === "s" && !el.textContent.trim() && !el.querySelector("img")) el.textContent = "* * *";
        return el;
    };
    host.replaceChildren(...[...parsed.content.childNodes].map(copy));
}

export function renderBookPage(host, page) {
    if (typeof page?.html !== "string" || !Array.isArray(page.units) || !page.units.length) {
        throw new Error("Reader page sentence mapping is unavailable.");
    }
    renderBookContent(host, page);
    const units = [...host.querySelectorAll("[data-falco-unit]")];
    if (units.length !== page.units.length || units.some((node, index) => node.dataset.falcoUnit !== String(index))) {
        host.replaceChildren();
        throw new Error("Reader page sentence mapping is unavailable.");
    }
    units.forEach((node, index) => {
        node.dataset.bookKind = page.units[index].kind;
        if (page.units[index].figure) node.dataset.bookFigure = "1";
    });
    host.bookPage = { book_id: page.book_id, page_index: page.page_index, page_revision: page.page_revision,
        chapters: page.chapters || [], filename: page.filename || "" };
}

export function initBookPractice() {
    const toggle = document.getElementById("bookPracticeMode");
    const stage = document.getElementById("bookPracticeStage");
    const host = document.getElementById("bookPracticeContent");
    const status = document.getElementById("bookPracticeStatus");
    const linkLine = document.getElementById("bookPracticeLink");
    const practice = document.getElementById("practiceStage");
    if (!toggle || !stage || !host || toggle.dataset.bookWired) return;
    toggle.dataset.bookWired = "1";
    const setStatus = (message = "", error = false) => {
        status.textContent = error ? message : "";
        status.hidden = !error || !message;
    };
    let linkText = "";
    // The stage shows what Book is waiting for; the Book settings drawer hears every state.
    const showLink = link => {
        if (!link) return;
        const key = `${link.state}:${link.text}`;
        if (key === linkText) return;
        linkText = key;
        if (linkLine) {
            linkLine.textContent = ["synced", "error"].includes(link.state) ? "" : link.text;
            linkLine.hidden = !linkLine.textContent;
        }
        document.dispatchEvent(new CustomEvent("book-link-status", { detail: link }));
    };
    let generation = 0, modeRequest = 0;
    let timer, polling = false;
    let controller;
    let loaded = "", sessionId = null, activationId = "", connecting = null, lost = false;
    let connectionId = null;
    let displayKey = "";
    let retiredConnectionId = null;
    let latest = null, commandId = 0, commandEpoch = 0, commandTail = Promise.resolve(), pendingCommand = null;
    let lostAt = 0;
    const pageBackoff = createPageBackoff();
    let available = false;
    let failures = 0;
    let observed = "", failureKind = "";
    const waiters = new Set();
    const waitForConnection = (fresh = false) => {
        if (lost || !state.bookPractice) return Promise.reject(new Error("Sync connection lost."));
        if (available && !fresh) return Promise.resolve();
        return new Promise((resolve, reject) => waiters.add({ resolve, reject }));
    };
    const settleWaiters = error => {
        for (const waiter of waiters) error ? waiter.reject(new Error(error)) : waiter.resolve();
        waiters.clear();
    };
    const hold = (markAvailable = false, reportPause = true) => {
        available = markAvailable;
        typing?.suspend(true, reportPause);
        if (available) traceBook("connection_hold", {}, latest);
    };
    const rejectCommand = (reason, record = pendingCommand) => {
        if (!record || record.settled) return;
        // record.reject owns settlement. Marking it settled here first leaves
        // its acknowledgment promise pending after a rejection or timeout.
        record.reject(reason instanceof Error ? reason : new Error(reason));
        if (pendingCommand === record) pendingCommand = null;
    };
    // `live`: whether the caller still wants this command when its turn comes; one it no
    // longer wants is dropped as stale, never sent.
    const command = (type, extra, selected, live = null) => {
        const owner = generation, session = sessionId, epoch = commandEpoch;
        const revision = selected?.current?.selection_revision;
        const traceCommand = (event, fields = {}) => traceBook(event, { command: type, session_active: !!session,
            page: selected?.current ? selected.current.page_index + 1 : null,
            sentence: selected?.current ? selected.current.sentence_index + 1 : null,
            selection_revision: revision, ...fields });
        traceCommand("command_wait");
        const task = commandTail.catch(() => {}).then(async () => {
            if (epoch !== commandEpoch) throw new Error("Book practice was cleared.");
            await waitForConnection();
            if (live && !live()) throw staleSelection("The run no longer takes this command.");
            if (epoch !== commandEpoch || !state.bookPractice || generation !== owner || !session || session !== sessionId ||
                !selected?.current || !latest?.current ||
                revision !== latest?.current?.selection_revision) throw staleSelection();
            const id = ++commandId;
            const started = performance.now();
            let resolve, reject;
            const acknowledgment = new Promise((ok, fail) => { resolve = ok; reject = fail; });
            const record = { id, controller: new AbortController(), timeout: null, settled: false };
            const settle = (error = null) => {
                if (record.settled) return;
                record.settled = true;
                clearTimeout(record.timeout);
                record.controller.abort();
                traceCommand(error ? "command_failed" : "command_applied", { command_id: id,
                    elapsed_ms: Math.round(performance.now() - started), error_name: error?.name });
                error ? reject(error) : resolve();
            };
            record.resolve = () => settle();
            record.reject = error => settle(error);
            record.timeout = setTimeout(() => rejectCommand("Reader command timed out.", record), 30000);
            pendingCommand = record;
            acknowledgment.catch(() => {});
            const request = { method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ id, session_id: session, selection_revision: revision, type, ...extra }) };
            try {
                let attemptNumber = 0;
                while (!record.settled) {
                    await Promise.race([waitForConnection(), acknowledgment]);
                    if (record.settled) break;
                    const attempt = new AbortController();
                    const abort = () => attempt.abort();
                    record.controller.signal.addEventListener("abort", abort, { once: true });
                    const timeout = setTimeout(abort, 2000);
                    try {
                        traceCommand("command_post", { command_id: id, attempt: ++attemptNumber });
                        const response = await fetchReaderJSON("/api/epub/command", { ...request, signal: attempt.signal });
                        traceCommand("command_response", { command_id: id, ack_status: response.status, reason: response.error });
                        // "queued" waits for the page's result in current.ack.
                        if (response.status !== "queued") {
                            const failure = commandOutcome(response);
                            failure ? rejectCommand(failure, record) : record.resolve();
                        }
                        break;
                    } catch (error) {
                        if (record.settled) break;
                        traceCommand("command_transport_error", { command_id: id,
                            http_status: error.status, error_name: error.name, attempt: attemptNumber, reason: error.message });
                        if (!temporaryFailure(error)) throw error;
                        hold();
                        await Promise.race([acknowledgment, new Promise(resolve => setTimeout(resolve, 350))]);
                    } finally {
                        clearTimeout(timeout);
                        record.controller.signal.removeEventListener("abort", abort);
                    }
                }
                await acknowledgment;
            } catch (error) { rejectCommand(error, record); throw error; }
            finally {
                if (pendingCommand === record) { clearTimeout(record.timeout); pendingCommand = null; }
            }
        });
        commandTail = task;
        return task;
    };
    const practiceStatus = createPracticeStatusChannel({
        request: (body, signal) => fetchReaderJSON("/api/epub/practice-status", { method: "POST",
            headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal }),
        temporaryFailure,
        onHold: hold,
        trace: (event, body, error) => traceBook(event, { selection_revision: body.selection_revision,
            status_sequence: body.sequence, run_state: body.run_state, accepted: body.typing_complete,
            http_status: error?.status, reason: error?.message }),
    });
    const reportPractice = (status, selected) => {
        if (!sessionId || lost || !state.bookPractice || selected?.sync?.session_id !== sessionId) return Promise.resolve(false);
        return practiceStatus.publish({ ...status, session_id: sessionId });
    };
    const typing = initBookTyping({ command, reportPractice, setStatus, waitForConnection,
        // A running poll reschedules itself when it ends; only a waiting one is brought forward.
        wakePoll: () => {
            if (polling || !state.bookPractice || lost) return;
            clearTimeout(timer);
            timer = setTimeout(() => poll(generation), 0);
        } });
    const release = session => {
        if (!session) return Promise.resolve();
        return fetchReaderJSON("/api/epub/sync", { method: "POST", keepalive: true,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ active: false, request_id: crypto.randomUUID(), session_id: session }) }).catch(() => {});
    };
    const clear = (message, error = false) => {
        practiceStatus.cancel();
        commandEpoch++;
        available = false;
        latest = null;
        settleWaiters(message || "Book practice closed.");
        rejectCommand(message || "Book practice closed.");
        typing?.unavailable();
        loaded = "";
        displayKey = "";
        clearReaderDisplay();
        host.hidden = true;
        host.replaceChildren();
        setStatus(message, error);
        showLink({ state: error ? "error" : message ? "waiting" : "off", text: message || "" });
    };
    const waitForRestart = async owner => {
        const requestController = new AbortController();
        controller = requestController;
        const timeout = setTimeout(() => requestController.abort(), 2000);
        try {
            const reader = await fetchReaderJSON("/api/epub/status", { signal: requestController.signal, cache: "no-store" });
            if (owner !== generation || !state.bookPractice || !lost) return;
            const sameReader = reader.connection_id === retiredConnectionId;
            if (reader.running && reader.ready && typeof reader.connection_id === "string" && reader.connection_id &&
                (!sameReader || performance.now() - lostAt >= SAME_READER_RECONNECT_MS)) {
                // The old run is already retired; a fresh activation never resumes its session.
                lost = false;
                sessionId = null;
                connectionId = null;
                activationId = crypto.randomUUID();
                pageBackoff.reset();
                traceBook("reader_restarted", { reason: sameReader ? "same_reader_reconnect" : "new_reader_launch" });
                poll(generation);
                return;
            }
        } catch {
            // Reader probe failed; retry on interval while mode remains active.
        } finally {
            clearTimeout(timeout);
            if (owner === generation && state.bookPractice && lost) timer = setTimeout(() => waitForRestart(owner), 1000);
        }
    };
    const loseConnection = (reason = "offline") => {
        if (lost || !state.bookPractice) return;
        traceBook("connection_lost", { reason }, latest);
        clearTimeout(timer);
        lease.stop();
        controller?.abort();
        lost = true;
        lostAt = performance.now();
        generation++;
        retiredConnectionId = connectionId ?? latest?.connection_id ?? retiredConnectionId;
        const session = sessionId;
        sessionId = null;
        connectionId = null;
        clear("Sync connection lost. Reconnecting to LocalReader...", true);
        typing?.active(true);
        release(session);
        const owner = generation;
        timer = setTimeout(() => waitForRestart(owner), 350);
    };
    // Renewal is independent of slow page fetches and retry delays: a heartbeat
    // probes current while the poll is busy, fenced to the session it started for.
    const lease = createLeaseKeeper({
        probe: async ({ owner, session, connection }) => {
            const probeController = new AbortController();
            const probeTimeout = setTimeout(() => probeController.abort(), STAGE_TIMEOUT_MS.current);
            try {
                const result = await fetchReaderJSON(`/api/epub/current?session_id=${encodeURIComponent(session)}`,
                    { signal: probeController.signal, cache: "no-store" });
                if (owner !== generation || lost || session !== sessionId) return null;
                if (result.connection_id !== connection || result.sync?.session_id !== session)
                    return result.reader_state === "stopped" ? "reader_stopped" :
                        result.connection_id !== connection ? "reader_replaced" : "lease_or_session_lost";
                return true;
            } finally { clearTimeout(probeTimeout); }
        },
        onLost: reason => loseConnection(reason),
    });
    const poll = async currentGeneration => {
        const requestController = new AbortController();
        controller = requestController;
        polling = true;
        let fetchingPage = false;
        let requestStage = "current";
        let delay = 350;
        let timeout = null;
        const stage = name => {
            requestStage = name;
            clearTimeout(timeout);
            timeout = setTimeout(() => requestController.abort(), STAGE_TIMEOUT_MS[name]);
        };
        try {
            stage("current");
            const query = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : "";
            const result = await fetchReaderJSON(`/api/epub/current${query}`, { signal: requestController.signal, cache: "no-store" });
            if (currentGeneration !== generation || !state.bookPractice) return;
            if (lost) return;
            if (result.reader_state === "ready" && result.api !== BRIDGE_API)
                throw new Error("Restart LocalReader to update the Book bridge.");
            if (failures) traceBook("poll_recovered", { failures }, result);
            failures = 0;
            const observation = JSON.stringify(bookTraceState(result));
            if (observation !== observed) {
                observed = observation;
                traceBook("reader_state", {}, result);
            }
            if (sessionId && (result.connection_id !== connectionId || result.sync?.session_id !== sessionId)) {
                loseConnection(result.reader_state === "stopped" ? "reader_stopped" :
                    result.connection_id !== connectionId ? "reader_replaced" : "lease_or_session_lost");
                return;
            }
            if (sessionId) lease.renew();
            if (pendingCommand && result.ack?.id === pendingCommand.id && result.ack.status !== "queued") {
                const failure = commandOutcome(result.ack);
                failure ? rejectCommand(failure) : pendingCommand.resolve();
            }
            // Typing ahead of the Reader doesn't wait for it to finish moving.
            if (result.transitioning && typing?.localAhead) { typing.consume(result, host); return; }
            if (result.transitioning) {
                hold(false, true);
                typing?.consume(result, host);
                host.hidden = true;
                setStatus();
                return;
            }
            if (!result.current) {
                // A book on its way is worth the normal pace; no book at all is not.
                delay = ["loading", "ready"].includes(result.reader?.book) ? 350 : 1000;
                if (result.playback?.error) clear(result.playback.error, true);
                else {
                    hold();
                    setStatus();
                    showLink(readerLinkStatus(result));
                }
                return;
            }
            if (!sessionId) {
                stage("sync");
                connecting = fetchReaderJSON("/api/epub/sync", { method: "POST", signal: requestController.signal,
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ active: true, request_id: activationId, advancement: "status" }) });
                const connection = await connecting;
                connecting = null;
                if (currentGeneration !== generation || !state.bookPractice) { await release(connection.session_id); return; }
                sessionId = connection.session_id;
                connectionId = result.connection_id;
                lease.start({ owner: currentGeneration, session: sessionId, connection: connectionId });
                traceBook("sync_activated", { session_active: !!sessionId });
            }
            const current = result.current;
            stage("display");
            if (!/^[a-f0-9]{64}$/.test(result.display_revision)) throw new Error("Restart LocalReader to load Book display settings.");
            const nextDisplayKey = JSON.stringify([result.connection_id, result.display_revision]);
            if (displayKey !== nextDisplayKey) {
                const display = await fetchReaderJSON("/api/epub/display-settings", { signal: requestController.signal, cache: "no-store" });
                if (currentGeneration !== generation || !state.bookPractice || lost) return;
                if (display.connection_id !== result.connection_id || display.revision !== result.display_revision) { hold(); return; }
                applyReaderDisplay(display);
                displayKey = nextDisplayKey;
            }
            const key = JSON.stringify([current.book_id, current.page_index, current.page_revision]);
            if (key !== loaded) {
                stage("page");
                fetchingPage = true;
                const wait = pageBackoff.waitMs(result.connection_id, key);
                if (wait > 0) {
                    // The same Reader's unmappable page is not downloaded again on every poll.
                    delay = Math.max(350, wait);
                    return;
                }
                const params = new URLSearchParams({
                    book_id: current.book_id, page_index: String(current.page_index),
                    page_revision: String(current.page_revision),
                });
                const page = await fetchReaderJSON(`/api/epub/page?${params}`, { signal: requestController.signal, cache: "no-store" });
                if (currentGeneration !== generation || !state.bookPractice || lost) return;
                try { renderBookPage(host, page); }
                catch (error) {
                    error.pageRetryMs = pageBackoff.fail(result.connection_id, key);
                    throw error;
                }
                pageBackoff.reset();
                traceBook("page_loaded", {}, result);
                loaded = key;
            }
            host.hidden = true;
            if (!typing) setStatus(result.playback?.error, !!result.playback?.error);
            latest = result;
            if (!available) traceBook("connection_ready", {}, result);
            available = true;
            typing?.suspend(false);
            typing?.consume(result, host);
            showLink(readerLinkStatus(result, { synced: !!result.sync?.applied, speech: !!typing?.speaks }));
            settleWaiters();
            failureKind = "";
        } catch (error) {
            if (currentGeneration === generation && state.bookPractice) {
                const kind = JSON.stringify([error.name, error.status, requestStage]);
                if (kind !== failureKind) {
                    failureKind = kind;
                    traceBook("poll_error", { http_status: error.status, error_name: error.name,
                        reason: requestStage }, latest);
                }
                if (temporaryFailure(error)) {
                    hold();
                    failures++;
                    delay = Math.min(sessionId ? 1000 : 2000, 350 * 2 ** Math.min(failures, 3));
                    if (!sessionId && failures >= 3) setStatus(error.message, true);
                    return;
                }
                if (fetchingPage && error.status === 409) { hold(); return; }
                clear(error.message, true);
                if (error.pageRetryMs) delay = Math.max(delay, error.pageRetryMs);
            }
        } finally {
            clearTimeout(timeout);
            // An aborted poll must not speak for the one that replaced it.
            if (currentGeneration === generation) polling = false;
            if (delay === 350 && typing?.handoffPending) delay = HANDOFF_POLL_MS;
            if (currentGeneration === generation && state.bookPractice && !lost) timer = setTimeout(() => poll(currentGeneration), delay);
        }
    };
    // Book's sidebar stays hidden unless opened, and then floats over the text.
    const collapseBookSidebar = () => {
        if (!state.bookPractice) return;
        setSidebarDocked(false);
    };
    stage.addEventListener("pointerdown", collapseBookSidebar);
    const activate = active => {
        practiceStatus.reset();
        generation++;
        clearTimeout(timer);
        lease.stop();
        controller?.abort();
        rejectCommand("Book practice mode changed.");
        commandTail = Promise.resolve();
        release(sessionId);
        sessionId = null;
        connectionId = null;
        connecting?.then(connection => release(connection.session_id)).catch(() => {});
        connecting = null;
        activationId = crypto.randomUUID();
        retiredConnectionId = null;
        lost = false;
        failures = 0;
        pageBackoff.reset();
        observed = "";
        failureKind = "";
        traceBook("mode_changed", { mode_active: active });
        state.bookPractice = active;
        typing?.active(active);
        toggle.checked = active;
        stage.hidden = !active;
        if (practice) practice.inert = active;
        document.body.classList.toggle("book-practice-mode", active);
        document.dispatchEvent(new CustomEvent("book-practice-change", { detail: { active } }));
        collapseBookSidebar();
        clear(active ? "Waiting for LocalReader" : "");
        if (active) poll(generation);
    };
    const announceModeRequest = (pending, error = "") => {
        toggle.dataset.modePending = pending ? "1" : "0";
        document.dispatchEvent(new CustomEvent("book-practice-mode-request", { detail: { pending, error } }));
    };
    const updateMode = async () => {
        const request = ++modeRequest;
        const requested = toggle.checked;
        let failure = "";
        announceModeRequest(true);
        try {
            if (requested === !!state.bookPractice) return true;
            await initStenoEngine();
            if (request !== modeRequest || toggle.checked !== requested) return false;
            activate(requested);
            return true;
        }
        catch (error) {
            if (request === modeRequest) {
                failure = error.message || "Could not change mode.";
                toggle.checked = state.bookPractice;
                setStatus(failure, true);
            }
            return false;
        }
        finally {
            if (request === modeRequest) announceModeRequest(false, failure);
        }
    };
    requestMode = active => {
        toggle.checked = active;
        return updateMode();
    };
    toggle.addEventListener("change", updateMode);
    stage.hidden = true;
    announceModeRequest(false);
    // The saved start-up mode (core/startup.js) mounts through the same path as a user click.
    if (toggle.checked) void updateMode();
    window.addEventListener("pagehide", () => {
        requestMode = null;
        modeRequest++;
        practiceStatus.cancel();
        generation++;
        clearTimeout(timer);
        lease.stop();
        controller?.abort();
        rejectCommand("Book practice closed.");
        available = false;
        settleWaiters("Book practice closed.");
        typing?.dispose();
        release(sessionId);
        connecting?.then(connection => release(connection.session_id)).catch(() => {});
    }, { once: true });
}
