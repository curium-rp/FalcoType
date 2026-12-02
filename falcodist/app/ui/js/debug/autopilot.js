import { injectDebugStroke, setDebugFocusOverride } from "../steno-app/steno-engine.js";
import { getStenoDictionarySnapshot } from "../steno-app/steno-dict.js";
import { helperDumpText } from "./helper-dump.js";

// DEBUG (app/config.py) only. Presses whatever stroke the Book Helper suggests, through
// the real engine route, and logs where the Helper and Book disagree.
// The Helper is the thing under test, so the driver never decides a stroke.
// The log lives in memory: every event is numbered, and any range of numbers
// can be saved as one JSONL file whose first line is a header (theory, runs).
// The driver runs here, next to Book; its controls and view are a window of their
// own (debug/autopilot.html), reached over one BroadcastChannel.

export const AUTOPILOT_CHANNEL = "falco-autopilot";
const MAX_STROKES_PER_WORD = 14;
const NO_HINT_GRACE_MS = 1500;
// Book units with nothing to type, by debugView().unit.
const MEDIA_UNITS = { scene: "Scene break", image: "Image" };
const SLOW_HINT_MS = 800;
// Stop waits this long for in-flight Plover comparisons before writing run_end.
const PLOVER_SETTLE_MS = 10000;
// ...and this long for the last pressed stroke to show in Book.
const STROKE_SETTLE_MS = 1500;
const LOG_LINES = 2000;
// Stroke rows kept for the window's table, merged from Book's paper tape.
const STROKE_ROWS = 2000;
const PUBLISH_MS = 120;

const OPEN_STYLE = `
#falcoAutopilotOpen { position: fixed; right: 12px; bottom: 12px; z-index: 2147483000; display: flex; align-items: center; gap: 6px;
  padding: 3px 9px; font: 11px/1.4 ui-sans-serif, system-ui, sans-serif; color: #e7e7ea; background: #17181c;
  border: 1px solid #3a3c44; border-radius: 999px; cursor: pointer; opacity: .75; }
#falcoAutopilotOpen:hover { opacity: 1; }
#falcoAutopilotOpen span { width: 7px; height: 7px; border-radius: 50%; background: #6b6e78; }
#falcoAutopilotOpen[data-status="running"] span { background: #3fb950; }
#falcoAutopilotOpen[data-status="paused"] span { background: #d29922; }
`;

const runStamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
// Two runs can start in the same second; the suffix keeps their ids apart.
const uniqueSuffix = () => (globalThis.crypto?.randomUUID?.() || Math.random().toString(16).slice(2)).replace(/-/g, "").slice(0, 6);
const tail = (text, size = 40) => (text || "").slice(-size);

export function mountAutopilot({ runsDir = null, plover = false } = {}) {
    if (window.falcoAutopilot) return window.falcoAutopilot;
    const style = document.createElement("style");
    style.textContent = OPEN_STYLE;
    document.head.append(style);
    // Reopens the window once it was closed; the dot shows the run's state.
    const opener = document.createElement("button");
    opener.id = "falcoAutopilotOpen"; opener.type = "button"; opener.title = "Open the autopilot window";
    opener.innerHTML = "<span></span>Autopilot";
    document.body.append(opener);

    const options = { speed: 3, timer: 0, halt: true, plover: !!plover };
    const selected = { from: "", to: "" };
    let run = null, timerId = null, clockId = null;
    let cadenceHold = null;
    // The whole session's events, across runs, until Clear. seq numbers them.
    const log = [];
    const lines = [];
    const strokes = new Map();
    let seq = 0, saving = false, statusText = "Pick a book sentence, then Start.", statusKind = "info", savedPath = runsDir ? `Saves to: ${runsDir}` : "";

    const bookInput = () => document.getElementById("bookPracticeInput");
    const controller = () => bookInput()?.bookTypingController || null;
    function holdCadence(reason) {
        const book = controller(), bookRun = book?.debugView()?.run_id;
        if (cadenceHold?.book === book && cadenceHold.run_id === bookRun) return;
        releaseCadence();
        if (!book?.holdDebugCadence || !bookRun) return;
        cadenceHold = { book, run_id: bookRun, release: book.holdDebugCadence() };
        record("cadence_hold", { reason, book_run_id: bookRun });
    }
    function releaseCadence() {
        if (!cadenceHold) return;
        const held = cadenceHold; cadenceHold = null; held.release();
        record("cadence_resume", { book_run_id: held.run_id });
    }
    const intervalMs = () => {
        const base = 1000 / options.speed;
        return Math.round(base * (0.85 + Math.random() * 0.3));
    };
    const elapsed = () => !run ? 0 : run.elapsed + (run.resumedAt ? performance.now() - run.resumedAt : 0);
    const formatTime = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

    // ---- The window ----------------------------------------------------------
    const channel = new BroadcastChannel(AUTOPILOT_CHANNEL);
    let publishId = null;
    // Book's tape rows only keep the last few strokes; the table keeps the session.
    // Clear drops the rows Book's tape still holds; they must not come back on the next sync.
    const clearedRows = new Set();
    function syncStrokes() {
        const tape = controller()?.debugTape?.();
        for (const row of tape?.rows || []) {
            if (clearedRows.has(row.id)) continue;
            const known = strokes.get(row.id);
            strokes.set(row.id, { ...known, ...row, flags: known?.flags || [] });
        }
        while (strokes.size > STROKE_ROWS) strokes.delete(strokes.keys().next().value);
    }
    // A finding belongs to the stroke Book showed last.
    function flagLatest(symbol = "") {
        syncStrokes();
        const row = [...strokes.values()].at(-1);
        if (row && symbol && !row.flags.includes(symbol)) row.flags.push(symbol);
        return row;
    }
    function snapshot() {
        const view = controller()?.debugView();
        syncStrokes();
        const status = run?.status || "idle";
        return { type: "state", status, plover_available: !!plover, options: { ...options }, selected: { ...selected }, saving,
            status_text: statusText, status_kind: statusKind, path: savedPath, lines: lines.slice(), dumping, dump_path: dumpPath,
            stats: { time: formatTime(elapsed()), strokes: run?.strokes || 0, sentences: run?.sentences || 0, issues: run?.issues.length || 0 },
            log: log.length ? { events: log.length, first: log[0].n, last: log.at(-1).n } : null,
            header: view ? { theory: view.theory, outline_preference: view.outline_preference, phrase_mode: view.phrase_mode,
                auto_enter: view.auto_enter, punctuation: view.punctuation, punctuation_setting: view.punctuation_setting, input_path: view.input_path, phase: view.phase } : null,
            strokes: [...strokes.values()].slice(-STROKE_ROWS) };
    }
    function publish() {
        if (publishId) return;
        publishId = setTimeout(() => {
            publishId = null;
            try { channel.postMessage(snapshot()); } catch (error) { console.warn("[Autopilot] Publish failed:", error); }
        }, PUBLISH_MS);
    }
    function openWindow() {
        const native = window.pywebview?.api;
        if (native?.open_debug_window) { void native.open_debug_window(); return true; }
        return false;
    }

    // Records an event for its owning run (a late Plover reply can belong to a stopped run).
    function record(type, data = {}, owner = run) {
        if (!owner) return 0;
        const event = { n: ++seq, type, run_id: owner.id, ts: new Date().toISOString(), ...data };
        if (owner === run) event.t_ms = Math.round(elapsed());
        log.push(event);
        return event.n;
    }
    function line(text, level = "info", n = seq) {
        lines.push({ n, level, text: `${formatTime(elapsed())} ${text}` });
        while (lines.length > LOG_LINES) lines.shift();
        publish();
    }
    function setStatus(text, kind = "info") { statusText = text; statusKind = kind; publish(); }
    function render() {
        opener.dataset.status = run?.status || "idle";
        publish();
    }

    // ---- Saving a range ------------------------------------------------------
    function range() {
        if (!log.length) return null;
        const first = log[0].n, last = log.at(-1).n;
        let from = Number(selected.from) || first, to = Number(selected.to) || last;
        if (from > to) [from, to] = [to, from];
        return { from: Math.max(first, from), to: Math.min(last, to) };
    }
    // The theory each saved event was typed with: events that carry it, else the
    // last one known before the range (Clear can drop run_start; the run remembers).
    function theoriesFor(events, from) {
        const found = new Set(events.map(event => event.theory).filter(Boolean));
        if (found.size) return [...found];
        const before = log.findLast(event => event.n < from && event.theory);
        const fallback = before?.theory || runTheory.get(events[0]?.run_id);
        return fallback ? [fallback] : [];
    }
    async function save(all) {
        const span = all ? { from: log[0]?.n, to: log.at(-1)?.n } : range();
        const events = span ? log.filter(event => event.n >= span.from && event.n <= span.to) : [];
        if (!events.length) { setStatus("Nothing to save in that range."); return; }
        const theories = theoriesFor(events, span.from);
        const theory = theories.length === 1 ? theories[0] : theories.length ? "mixed" : "unknown";
        const runs = [...new Set(events.map(event => event.run_id))];
        const compares = events.filter(event => event.type === "plover_compare");
        const header = { type: "header", format: "falcotype-autopilot-log", version: 3, theory, theories,
            saved_at: new Date().toISOString(), range: { from: span.from, to: span.to }, events: events.length, runs,
            settings: Object.fromEntries(runs.map(id => [id, runSettings.get(id) || null])),
            plover_version: compares.at(-1)?.plover_version || null,
            counts: Object.fromEntries([...new Set(events.map(event => event.type))].map(type =>
                [type, events.filter(event => event.type === type).length])) };
        const name = `autopilot-${theory}-${runStamp()}-${span.from}-${span.to}`;
        saving = true; render();
        try {
            const response = await fetch("/api/debug/logs", { method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name, header, events }) });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.detail || `HTTP ${response.status}`);
            if (result.written !== events.length) throw new Error(`server wrote ${result.written} of ${events.length} events`);
            savedPath = `Saved #${span.from}–#${span.to} (${theory}): ${result.path}`;
            setStatus(`Saved ${events.length} events.`, "saved");
        } catch (error) {
            // Nothing is lost: the log stays in memory, so Save can simply be tried again.
            setStatus(`Save failed: ${error.message}. The log is still in memory; try again.`, "error");
        } finally { saving = false; render(); }
    }
    // Helper debug: the paragraph Book is on, every word as the Helper looks it up,
    // saved as text. It needs no run and no log range.
    let dumping = false, dumpPath = "";
    async function dumpHelper() {
        const book = controller();
        if (dumping || !book?.debugHelperDump) { if (!book) setStatus("Open Book practice and pick a sentence first."); return; }
        dumping = true; dumpPath = "Looking up the paragraph…"; publish();
        try {
            const dump = await book.debugHelperDump();
            if (!dump.available) throw new Error(dump.reason || "Helper lookup unavailable");
            const words = dump.units.reduce((total, unit) => total + unit.words.length, 0);
            const response = await fetch("/api/debug/helper-dump", { method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: `helper-${dump.theory || "unknown"}-${runStamp()}`, text: helperDumpText(dump) }) });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.detail || `HTTP ${response.status}`);
            dumpPath = `${dump.units.length} sentences, ${words} words: ${result.path}`;
        } catch (error) {
            dumpPath = `Helper dump failed: ${error.message}`;
        } finally { dumping = false; publish(); }
    }
    function clearLog() {
        if (run && ["running", "stopping"].includes(run.status)) return;
        syncStrokes();
        for (const id of strokes.keys()) clearedRows.add(id);
        log.length = 0; seq = 0; lines.length = 0; strokes.clear();
        selected.from = selected.to = "";
        savedPath = runsDir ? `Saves to: ${runsDir}` : "";
        setStatus("Log cleared.");
        render();
    }

    // ---- Runs --------------------------------------------------------------
    const runSettings = new Map(), runTheory = new Map();
    function settings(view) {
        return { strokes_per_second: options.speed, timer_s: options.timer, pause_on_issue: options.halt, plover_compare: options.plover,
            theory: view?.theory, punctuation: view?.punctuation, auto_enter: view?.auto_enter, input_path: view?.input_path,
            outline_preference: view?.outline_preference, phrase_mode: view?.phrase_mode };
    }
    function noteSettings(view) {
        const value = settings(view);
        runSettings.set(run.id, value);
        if (value.theory) runTheory.set(run.id, value.theory);
        return value;
    }
    function begin() {
        const view = controller()?.debugView();
        run = { id: `autopilot-${runStamp()}-${uniqueSuffix()}`, status: "paused", elapsed: 0, resumedAt: 0,
            strokes: 0, sentences: 0, issues: [], wordKey: null, perWord: 0, sentenceKey: null, sentenceStrokes: 0,
            sentenceIssues: 0, sentenceOutlines: [], sentenceComparable: true, sentenceNote: "", lastView: null,
            ploverChecked: 0, ploverDiffs: 0, ploverErrors: 0, ploverPending: new Set(),
            hintWaitStart: 0, hintWaitKey: null, slowReported: null, check: null, waitReason: "" };
        // The controls have their own window, so Book must take strokes while it has focus.
        setDebugFocusOverride(true);
        const value = noteSettings(view);
        record("run_start", { theory: value.theory, settings: value, location: view?.location || null });
        line(`run ${run.id} (${value.theory || "no theory yet"})`);
        clockId = setInterval(render, 250);
    }
    function start() {
        if (!run) begin();
        if (run.status === "running" || run.status === "stopping") return;
        noticeOutsideInput(controller()?.debugView());
        run.status = "running"; run.resumedAt = performance.now();
        record("resume");
        focusBook();
        schedule(0);
        render();
    }
    function pause(reason = "paused") {
        if (!run || run.status !== "running") return;
        holdCadence(reason);
        run.elapsed = elapsed(); run.resumedAt = 0; run.status = "paused";
        // A hint wait is measured only while running.
        run.hintWaitStart = 0;
        clearTimeout(timerId); timerId = null;
        record("pause", { reason });
        setStatus(`Paused: ${reason}`, "paused");
        render();
    }
    async function stop(reason = "stopped") {
        if (!run || run.status === "stopping") return;
        pause(reason);
        const owner = run;
        owner.status = "stopping";
        render();
        await settleStroke(owner);
        releaseCadence();
        closeSentence(controller()?.debugView());
        // The last sentence's comparison is usually still in flight; its result
        // belongs in this run's totals, so finish only after it settles.
        let unsettled = 0;
        if (owner.ploverPending.size) {
            setStatus("Stopping: waiting for Plover comparison…", "wait");
            const timeout = new Promise(resolve => setTimeout(resolve, PLOVER_SETTLE_MS));
            await Promise.race([Promise.allSettled([...owner.ploverPending]), timeout]);
            unsettled = owner.ploverPending.size;
        }
        record("run_end", { reason, strokes: owner.strokes, sentences: owner.sentences, issues: owner.issues.length,
            plover_checked: owner.ploverChecked, plover_differences: owner.ploverDiffs, plover_errors: owner.ploverErrors,
            ...(unsettled ? { plover_unsettled: unsettled } : {}),
            elapsed_ms: Math.round(elapsed()) });
        line(`end: ${reason} — ${owner.strokes} strokes, ${owner.sentences} sentences, ${owner.issues.length} issues`);
        clearInterval(clockId);
        setStatus(`Stopped: ${reason}. Log kept in memory (${log.length} events) — Save to write it.`, "paused");
        run = null;
        setDebugFocusOverride(false);
        render();
    }
    // Let the last pressed stroke reach Book before the sentence is closed.
    async function settleStroke(owner) {
        if (!owner.check) return;
        const deadline = performance.now() + STROKE_SETTLE_MS;
        let view = controller()?.debugView();
        while (view?.helper_busy && performance.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 50));
            view = controller()?.debugView();
        }
        if (view && sentenceKey(view) === owner.sentenceKey) {
            owner.lastView = view;
            if (["ready", "typing"].includes(view.phase)) { evaluate(view); return; }
            // Finished (e.g. time limit): the text counts, but the Helper is no longer judging.
            record("result", { pressed: owner.check.pressed, phase: view.phase, typed: tail(view.typed), wrong: view.wrong }, owner);
        } else record("result", { pressed: owner.check.pressed, phase: view?.phase || null, note: "book moved on before the result was seen" }, owner);
        owner.check = null;
    }
    function schedule(delay) {
        clearTimeout(timerId);
        timerId = setTimeout(() => { timerId = null; tick(); }, delay);
    }
    function focusBook() {
        const input = bookInput();
        if (input && (opener.contains(document.activeElement) || document.activeElement === document.body)) input.focus({ preventScroll: true });
    }

    function issue(kind, data, level = "error", target = run, { sentence = true } = {}) {
        target.issues.push(kind);
        if (sentence) target.sentenceIssues++;
        record("issue", { kind, level, ...data }, target);
        if (target === run && level === "error") flagLatest(kind === "no-hint" ? "?" : kind === "plover-mismatch" ? "≠" : "!");
        const word = data.word ? ` "${data.word}"` : "";
        line(`${target === run ? "" : `[${target.id}] `}${kind}${word}${data.pressed ? ` pressed ${data.pressed}` : ""}${data.reason ? ` (${data.reason})` : ""}`, level);
        if (target === run && level === "error" && options.halt && target.status === "running") pause(`${kind}${word}`);
    }
    function wait(reason, delay = 150) {
        holdCadence(reason);
        if (run.waitReason !== reason) { run.waitReason = reason; record("wait", { reason }); }
        setStatus(reason, "wait");
        return delay;
    }
    function sentenceKey(view) {
        const location = view?.location || {};
        return JSON.stringify([view?.run_id, location.page_index, location.unit_index, location.selection_revision, view?.target]);
    }
    // Text typed by someone else while paused (or between Steps) is not in the
    // recorded strokes, so this sentence can no longer be replayed in Plover.
    function noticeOutsideInput(view) {
        if (!run?.lastView || run.check || !view || sentenceKey(view) !== run.sentenceKey) return;
        if (view.typed === run.lastView.typed) return;
        markIncomparable("text changed outside the autopilot");
        run.lastView = view;
    }
    function markIncomparable(note) {
        if (!run.sentenceComparable) return;
        run.sentenceComparable = false; run.sentenceNote = note;
        record("plover_skip", { reason: note });
        line(`plover: not compared (${note})`, "warn");
    }
    // The sentence's final text, from whichever snapshot still belongs to it:
    // Book's record of the unit it just accepted (auto-Enter may already show
    // the next unit), the current view, or the last view the driver saw.
    function finalView(view) {
        const accepted = view?.last_accepted;
        if (accepted && sentenceKey(accepted) === run.sentenceKey) return { ...run.lastView, ...accepted, complete: true };
        if (view && sentenceKey(view) === run.sentenceKey) return view;
        return run.lastView;
    }
    // Hint debug: when the driver leaves a word, the hint it followed for that word, the
    // other outlines the Helper offered, what was pressed and how the word ended on the tape.
    function closeWord() {
        const word = run?.word;
        if (!word) return;
        run.word = null;
        const row = flagLatest();
        record("word_hint", { word: word.text, start: word.start, hint: word.hints[0] || null,
            ...(word.hints.length > 1 ? { hints: word.hints } : {}), candidates: word.candidates, pressed: word.pressed,
            hint_ms: word.hint_ms, ...(row ? { caret: row.caret, output: row.word, status: row.status } : {}) });
        line(`hint "${word.text}": ${word.hints.join(" → ") || "none"} · pressed ${word.pressed.join(" ")}${row ? ` ${row.status}` : ""}`,
            row?.status === "×" ? "warn" : "info");
    }
    function closeSentence(view) {
        if (!run?.sentenceKey) return;
        closeWord();
        const final = finalView(view) || {};
        const ok = !!final.complete && !run.sentenceIssues;
        record("sentence_end", { ok, strokes: run.sentenceStrokes, issues: run.sentenceIssues,
            target: final.target, typed: final.typed, complete: !!final.complete });
        line(`${ok ? "PASS" : "FAIL"} sentence (${run.sentenceStrokes} strokes)`, ok ? "pass" : "warn");
        if (options.plover && run.sentenceOutlines.length) {
            if (!run.sentenceComparable) record("plover_skip", { reason: run.sentenceNote, strokes: run.sentenceOutlines });
            else {
                const owner = run, snapshot = getStenoDictionarySnapshot();
                const job = compareWithPlover(owner, { snapshot, strokes: run.sentenceOutlines,
                    typed: final.typed || "", target: final.target || "" });
                owner.ploverPending.add(job);
                job.finally(() => owner.ploverPending.delete(job));
            }
        }
        run.sentenceKey = null;
    }

    // Plover starts fresh while Book carries the previous sentence's state, so
    // only the opening letter's case may legitimately differ.
    const canonical = text => String(text).normalize("NFC").replace(/\s+/gu, " ").trim();
    const sameAsPlover = (app, plover) => app === plover ||
        app.length === plover.length && app.slice(1) === plover.slice(1) && app[0]?.toLowerCase() === plover[0]?.toLowerCase();
    // Every outcome is recorded on its owning run, even after that run stopped.
    async function compareWithPlover(target, { snapshot, strokes, typed, target: sentence }) {
        const live = () => target === run;
        const fail = message => {
            target.ploverErrors++;
            record("plover_error", { message, strokes, target: sentence }, target);
            line(`${live() ? "" : `[${target.id}] `}plover: ${message}`, "warn");
        };
        // Compare only against the dictionaries the app really translated with.
        if (!snapshot) return fail("app dictionaries were not ready; sentence not compared");
        const { theory, profile } = snapshot;
        const files = snapshot.files.map(({ name, revision }) => ({ name, revision }));
        let reply;
        try {
            const response = await fetch("/api/debug/plover/translate", { method: "POST",
                headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profile, strokes, files }) });
            if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || `HTTP ${response.status}`);
            reply = await response.json();
        } catch (error) { return fail(error.message); }
        // A partial replay would read as an engine mismatch.
        if (reply.steps?.length !== strokes.length) return fail(`Plover replayed ${reply.steps?.length ?? 0} of ${strokes.length} strokes`);
        const app = canonical(typed), plover = canonical(reply.text), same = sameAsPlover(app, plover);
        target.ploverChecked++;
        record("plover_compare", { same, theory, profile, plover_version: reply.plover_version, dictionaries: reply.dictionaries,
            files, strokes, app_text: app, plover_text: plover, target: sentence,
            ...(reply.unsupported_keys?.length ? { unsupported_keys: reply.unsupported_keys } : {}) }, target);
        if (same) { line(`${live() ? "" : `[${target.id}] `}= plover: same text`, "pass"); return; }
        target.ploverDiffs++;
        let at = 0;
        while (at < app.length && app[at] === plover[at]) at++;
        // Documented app policy (granular Undo after a silent stroke) and keys the
        // reference cannot model are warnings; anything else is a real mismatch.
        const reason = reply.unsupported_keys?.length ? `keys not modeled by the reference: ${reply.unsupported_keys.join(" ")}` :
            strokes.includes("*") ? `differs at char ${at}; sentence has * (granular Undo policy?)` : `differs at char ${at}`;
        issue("plover-mismatch", { app: app.slice(Math.max(0, at - 20), at + 40), plover: plover.slice(Math.max(0, at - 20), at + 40), reason },
            reply.unsupported_keys?.length || strokes.includes("*") ? "warn" : "error", target, { sentence: false });
    }
    function trackSentence(view) {
        const key = sentenceKey(view);
        if (key === run.sentenceKey) return;
        closeSentence(view);
        run.sentences++; run.sentenceKey = key; run.sentenceStrokes = 0; run.sentenceIssues = 0; run.sentenceOutlines = [];
        run.wordKey = null; run.perWord = 0; run.lastView = null;
        // Plover replays from an empty translator, so the sentence must start empty too.
        run.sentenceComparable = !view.typed; run.sentenceNote = view.typed ? "sentence already had text when the autopilot started" : "";
        if (view.theory) runTheory.set(run.id, view.theory);
        record("sentence_start", { theory: view.theory, target: view.target, location: view.location, punctuation: view.punctuation,
            ...(view.typed ? { typed_before: view.typed } : {}) });
        if (!run.sentenceComparable && options.plover) line(`plover: not compared (${run.sentenceNote})`, "warn");
    }

    // After a press, judge the result once the Helper has caught up with it.
    function evaluate(view) {
        const check = run.check, helper = view.helper || {};
        if (view.helper_busy && performance.now() - check.at < 3000) return false;
        run.check = null;
        const base = { word: check.word, pressed: check.pressed, phase: helper.phase, typed: tail(view.typed),
            selected: helper.selected, comparison: helper.comparison || null };
        // A stroke can work without typing anything (KPA* sets the next word's
        // case and moves the Helper to its next step). No effect means nothing moved.
        const moved = view.typed !== check.typed || helper.step !== check.step || helper.phase !== check.phase ||
            helper.expected !== check.pressed;
        if (helper.phase === "error") issue("hint-caused-error", base);
        else if (view.wrong > check.wrong && !["partial", "pending"].includes(helper.phase)) issue("diverged", base);
        else if (!moved && helper.phase !== "pending" && !check.silent) issue("no-effect", base, "warn");
        // What the paper tape showed for the stroke: its caret, output and status.
        const row = flagLatest();
        record("result", { pressed: check.pressed, phase: helper.phase, step: helper.step, typed: tail(view.typed), wrong: view.wrong,
            ...(row && row.outline === check.pressed.split("/").at(-1) ? { tape: { stroke: row.id, caret: row.caret, output: row.word,
                note: row.note || undefined, joined: row.joined || undefined, status: row.status } } : {}) });
        return true;
    }

    // One decision. Returns the delay before the next tick, or null when the
    // step pressed a stroke (the caller then waits a full pacing interval).
    function decide(view) {
        if (!view?.active || view.phase === "idle") return wait("Open Book practice and pick a sentence.", 400);
        if (view.phase === "finished") { void stop("book run finished"); return -1; }
        if (view.input_path !== "steno") return wait(view.input_path === "steno_text" ? "Book is in simple steno: Plover has no link. Connect its WebSocket (or Plover-life), then start a new run." :
            "Book input is QWERTY. Switch the engine to Keyboard steno (or Plover with the stream on).", 600);
        // Units with nothing to type: Book continues by itself (media count, or a picture
        // heading's speech). A figure's caption is typed after its picture.
        const media = MEDIA_UNITS[view.unit] || (view.unit === "figure" && view.phase === "figure" ? "Figure picture" : "");
        if (media) {
            const key = JSON.stringify([view.run_id, view.location?.page_index, view.location?.unit_index, view.location?.selection_revision]);
            if (run.mediaKey !== key) {
                run.mediaKey = key;
                // The last stroke belonged to the sentence before; Book has moved on.
                if (run.check) { record("result", { pressed: run.check.pressed, phase: view.phase, note: "book moved to a non-typing unit" }); run.check = null; }
                record("media_unit", { unit: view.unit, location: view.location });
                line(`${media}: nothing to type, Book continues by itself.`);
            }
            return wait(`${media}: waiting for Book to continue.`, 250);
        }
        trackSentence(view);
        run.lastView = view;
        if (run.check) {
            const status = run.status;
            if (!evaluate(view)) return wait("Waiting for translation…", 80);
            // Pause on issue ends this decision too, before another stroke is pressed.
            if (run.status !== status) return -1;
        }
        if (view.paused || view.suspended || !["ready", "typing", "countdown"].includes(view.phase)) return wait(`Waiting: Book is ${view.phase}.`, 250);
        if (view.phase === "countdown") return wait("Waiting: countdown.", 250);
        if (view.complete) {
            // The last word is done before any Enter stroke lands on the tape.
            closeWord();
            if (!view.accepted && view.confirm === "enter") {
                // Press the real Enter stroke once; if Book ignores it, report
                // that and accept directly so the run keeps going.
                const outline = view.enter_hint;
                if (outline && !outline.includes("/") && run.enterKey !== run.sentenceKey) {
                    run.enterKey = run.sentenceKey;
                    record("accept_sentence", { outline });
                    line(`${outline.padEnd(12)} (Enter)`);
                    injectDebugStroke(outline);
                    return 400;
                }
                if (outline && run.enterKey === run.sentenceKey) issue("enter-ignored", { outline, typed: tail(view.typed) }, "warn");
                record("accept_sentence", { outline: null });
                controller()?.acceptDebugSentence();
                return 400;
            }
            if (!view.accepted && view.confirm_block) return wait(`Waiting: Auto Enter is blocked (${view.confirm_block}).`, 250);
            return wait("Sentence complete, waiting for the next one.", 250);
        }
        focusBook();
        if (!view.can_input) return wait("Waiting: Book input is blocked (dialog or another field has focus).", 300);

        const helper = view.helper || {};
        const word = view.word?.text || "";
        const now = performance.now();
        // Between Step clicks the clock measures the person, not the Helper.
        const timed = run.status === "running";
        // A wait belongs to one word of one sentence; a new target starts a new wait.
        const waitKey = `${run.sentenceKey}:${view.word?.start ?? "none"}`;
        if (run.hintWaitKey !== waitKey) { run.hintWaitKey = waitKey; run.hintWaitStart = 0; }
        if (view.helper_busy || helper.phase === "loading" || !view.presentation?.valid) {
            if (!run.hintWaitStart) run.hintWaitStart = now;
            const waited = timed ? now - run.hintWaitStart : 0;
            if (waited > SLOW_HINT_MS && run.slowReported !== waitKey) {
                run.slowReported = waitKey;
                issue("slow-hint", { word, waited_ms: Math.round(waited), phase: helper.phase, reason: helper.reason }, "warn");
            }
            if (waited > 10000) { issue("no-hint", { word, phase: helper.phase, reason: helper.reason || "helper never settled" }); run.hintWaitStart = 0; return 500; }
            return wait("Waiting for hint…", 50);
        }
        if (!helper.expected) {
            if (!run.hintWaitStart) run.hintWaitStart = now;
            if (timed ? now - run.hintWaitStart < NO_HINT_GRACE_MS : helper.phase !== "unavailable") return wait("Waiting for hint…", 80);
            issue("no-hint", { word, phase: helper.phase, reason: helper.reason, typed: tail(view.typed) });
            run.hintWaitStart = 0;
            return 1000;
        }
        const hintMs = run.hintWaitStart ? Math.round(now - run.hintWaitStart) : 0;
        run.hintWaitStart = 0;

        const key = `${run.sentenceKey}:${view.word?.start ?? "none"}`;
        if (key !== run.wordKey) {
            closeWord();
            run.wordKey = key; run.perWord = 0;
            run.word = { text: word, start: view.word?.start ?? null, hints: [], pressed: [], hint_ms: 0,
                candidates: (helper.candidates || []).slice(0, 6).map(candidate => candidate.outline).filter(Boolean) };
        }
        if (helper.selected && !run.word.hints.includes(helper.selected)) run.word.hints.push(helper.selected);
        if (++run.perWord > MAX_STROKES_PER_WORD) {
            issue("stuck", { word, phase: helper.phase, expected: helper.expected, selected: helper.selected, typed: tail(view.typed) });
            run.perWord = 0;
            return 1000;
        }

        run.word.pressed.push(helper.expected); run.word.hint_ms += hintMs;
        run.check = { at: now, pressed: helper.expected, word, typed: view.typed, wrong: view.wrong,
            step: helper.step, phase: helper.phase, silent: helper.expected === "*" || helper.phase === "pending" };
        run.strokes++; run.sentenceStrokes++; run.sentenceOutlines.push(helper.expected);
        releaseCadence();
        record("stroke", { book_run_id: view.run_id, cadence_before: view.cadence, outline: helper.expected, word, phase: helper.phase, selected: helper.selected,
            step: helper.step, hint_ms: hintMs, typed: tail(view.typed) });
        line(`${helper.expected.padEnd(12)} ${word}`);
        setStatus(`Pressed ${helper.expected} for "${word}"`, "ok");
        injectDebugStroke(helper.expected);
        return null;
    }

    function tick({ step = false } = {}) {
        if (!run || (!step && run.status !== "running")) return;
        const limit = options.timer * 1000;
        if (!step && limit && elapsed() >= limit) { void stop("timer"); return; }
        let delay;
        try { delay = decide(controller()?.debugView()); }
        catch (error) {
            record("exception", { message: error.message, stack: String(error.stack || "").slice(0, 2000) });
            line(`exception: ${error.message}`, "error");
            pause("exception");
            return;
        }
        render();
        if (step) {
            // Step presses at most one stroke, then reports that stroke's result.
            const view = () => controller()?.debugView();
            if (delay === null) setTimeout(() => {
                const now = view();
                if (run?.check && now) { if (sentenceKey(now) === run.sentenceKey) run.lastView = now; evaluate(now); render(); }
            }, 400);
            return;
        }
        if (delay === -1 || run?.status !== "running") return;
        schedule(delay === null ? intervalMs() : delay);
    }
    function stepOnce() {
        if (!run) begin();
        noticeOutsideInput(controller()?.debugView());
        focusBook();
        tick({ step: true });
    }
    function setOption(field, value) {
        if (field === "from" || field === "to") { selected[field] = value ? String(Number(value) || "") : ""; publish(); return; }
        if (!(field in options)) return;
        options[field] = field === "speed" ? Math.max(2, Math.min(10, Number(value) || 3)) : field === "timer" ? Number(value) || 0 :
            field === "plover" ? !!value && !!plover : !!value;
        if (run) {
            const settingsNow = noteSettings(controller()?.debugView());
            record("settings", { theory: settingsNow.theory, settings: settingsNow });
        }
        publish();
    }

    channel.addEventListener("message", event => {
        const message = event.data || {};
        if (message.type === "hello") { publish(); return; }
        // Closing the window must not leave the run pressing strokes unseen.
        if (message.type === "bye") { pause("autopilot window closed"); return; }
        if (message.type === "set") { setOption(message.field, message.value); return; }
        // Clicking log lines: the first click starts the range (alone it runs to the end),
        // the second sets its other end in either direction, the third clears it.
        if (message.type === "pick") {
            const n = String(Number(message.n) || "");
            if (!selected.from) selected.from = n;
            else if (!selected.to) selected.to = n;
            else selected.from = selected.to = "";
            publish();
            return;
        }
        if (message.type !== "act") return;
        const act = message.act;
        if (act === "start") start();
        else if (act === "pause") pause("manual");
        else if (act === "stop") void stop("manual");
        else if (act === "step") stepOnce();
        else if (act === "save") void save(false);
        else if (act === "save-all") void save(true);
        else if (act === "clear") clearLog();
        else if (act === "helper-dump") void dumpHelper();
        focusBook();
    });
    opener.addEventListener("click", () => { if (!openWindow()) setStatus("The autopilot window needs the app window (pywebview)."); focusBook(); });
    // A stroke from the real keyboard is not in the recorded strokes either.
    document.addEventListener("steno-stroke", event => {
        const { source, outline } = event.detail || {};
        if (run?.sentenceKey && source !== "autopilot") markIncomparable(`${source || "keyboard"} stroke ${outline} during the run`);
        publish();
    });
    // Book's tape changes with every translation, not only with the driver's own steps.
    for (const name of ["steno-word", "steno-undo", "book-helper-feedback"]) document.addEventListener(name, publish);

    render();
    const api = { start, pause, stop, step: stepOnce, open: openWindow, dumpHelper,
        save: (from, to) => { selected.from = from ?? ""; selected.to = to ?? ""; return save(from == null && to == null); },
        clear: clearLog, get log() { return log; }, get run() { return run; }, view: () => controller()?.debugView(), snapshot };
    window.falcoAutopilot = api;
    return api;
}
