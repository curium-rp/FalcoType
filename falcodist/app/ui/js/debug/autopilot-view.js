// DEBUG only. The autopilot's own window: it shows what the driver in the main window
// publishes and sends button presses back. It decides nothing itself.
// Same name as AUTOPILOT_CHANNEL in autopilot.js; importing that would load the engine here.
const channel = new BroadcastChannel("falco-autopilot");
const $ = selector => document.querySelector(selector);
const out = name => $(`[data-out="${name}"]`);
const field = name => $(`[data-field="${name}"]`);
const button = act => $(`[data-act="${act}"]`);
const esc = text => String(text ?? "").replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
const SYMBOL_CLASS = { "+": "s-done", "~": "s-open", "×": "s-skip", "*": "s-undo", "−": "s-undone", "◆": "s-cmd", "⏎": "s-cmd",
    "!": "s-skip", "?": "s-warn", "≠": "s-skip" };

let state = null, frame = 0, lastState = 0, strokesKey = "", logKey = "";
// Stroke range by row id: the first click starts it, the second ends it, the third clears (as the log does).
let strokeSel = { from: "", to: "" };

function chips(header) {
    if (!header) return '<span class="muted">Book is not open.</span>';
    const chip = (label, value, off = false) => `<span class="chip${off ? " off" : ""}">${esc(label)} <b>${esc(value)}</b></span>`;
    return [chip("Theory", header.theory || "—"),
        chip("Outline", header.outline_preference === "long" ? "Long" : "Short"),
        chip("Phrase", header.phrase_mode === "prefer" ? "Prefer" : "Auto"),
        chip("Auto Enter", header.auto_enter ? "on" : "off", !header.auto_enter),
        // The run keeps the mode it started with; a newer setting waits for the next run.
        chip("Punctuation", header.punctuation_setting && header.punctuation_setting !== header.punctuation ?
            `${header.punctuation || "strict"} (${header.punctuation_setting} next run)` : header.punctuation || "strict"),
        chip("Input", header.input_path || "—")].join("");
}

function caretCell(caret) {
    if (!caret) return "";
    const bar = caret.indexOf("|");
    return `<span class="caret-before">${esc(caret.slice(0, bar))}</span><span class="caret-bar">|</span><span class="caret-after">${esc(caret.slice(bar + 1))}</span>`;
}
function outputCell(row) {
    let html = row.note ? `<span class="note">${esc(row.note)}</span>` :
        `<span class="${row.joined ? "joined" : ""}">${esc((row.word || "").trim())}</span>`;
    if (row.joined && !row.note) html += `<span class="joined-into">→ ${esc(row.joined)}</span>`;
    if (row.status === "×") html += '<span class="skip-tag">skip</span>';
    return html;
}
// Index range of the selected stroke rows, or null. The first click selects one row;
// the second click ends the range, either direction.
function strokeRange(rows) {
    if (!strokeSel.from) return null;
    let a = rows.findIndex(row => row.id === strokeSel.from);
    const b = strokeSel.to ? rows.findIndex(row => row.id === strokeSel.to) : a;
    if (a < 0 || b < 0) return null;
    if (a > b) [a, b] = [b, a];
    return { from: a, to: b };
}
function pickStroke(id) {
    if (!strokeSel.from) strokeSel.from = id;
    else if (!strokeSel.to) strokeSel.to = id;
    else strokeSel = { from: "", to: "" };
    render();
}
// Tab-separated, so it pastes into a spreadsheet; the same columns as the table.
function strokeText(rows) {
    const cell = value => String(value ?? "").replace(/[\t\r\n]+/g, " ");
    const lines = rows.map(row => [String(row.id).replace(/^\D+:/, ""), row.outline, row.caret, (row.note || row.word || "").trim(),
        [row.status, ...(row.flags || [])].filter(Boolean).join(" ")].map(cell).join("\t"));
    return ["#\traw\tcaret\toutput\tstatus", ...lines].join("\n");
}
async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch {
        const area = document.createElement("textarea");
        area.value = text; document.body.append(area); area.select();
        const copied = document.execCommand("copy"); area.remove();
        return copied;
    }
}
async function copyStrokes(button) {
    const rows = state.strokes || [], span = strokeRange(rows);
    const chosen = span ? rows.slice(span.from, span.to + 1) : rows;
    if (!chosen.length) { button.textContent = "Nothing to copy"; setTimeout(() => { button.textContent = "Copy"; }, 1200); return; }
    const copied = await copyText(strokeText(chosen));
    button.textContent = copied ? `Copied ${chosen.length}` : "Copy failed";
    setTimeout(() => { button.textContent = "Copy"; }, 1200);
}
function renderStrokes() {
    const rows = state.strokes || [], key = JSON.stringify([rows, strokeSel]);
    if (key === strokesKey) return;
    strokesKey = key;
    const span = strokeRange(rows);
    const wrap = out("table-wrap"), pinned = wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 8;
    out("stroke-rows").innerHTML = rows.map((row, index) => {
        const symbols = [row.status, ...(row.flags || [])].filter(Boolean);
        const classes = [row.status === "−" ? "undone" : "", span && index >= span.from && index <= span.to ? "sel" : ""].filter(Boolean).join(" ");
        return `<tr class="${classes}" data-id="${esc(row.id)}"><td class="n">${esc(String(row.id).replace(/^\D+:/, ""))}</td>` +
            `<td class="raw${row.miss ? " miss" : ""}">${esc(row.outline)}</td><td>${caretCell(row.caret)}</td>` +
            `<td class="out" title="${esc(row.note || row.word)}">${outputCell(row)}</td>` +
            `<td class="st">${symbols.map(symbol => `<span class="${SYMBOL_CLASS[symbol] || ""}">${esc(symbol)}</span>`).join("")}</td></tr>`;
    }).join("");
    if (pinned) wrap.scrollTop = wrap.scrollHeight;
}

function selection() {
    const from = Number(state.selected?.from) || 0, to = Number(state.selected?.to) || 0;
    if (!from && !to || !state.log) return null;
    let a = from || state.log.first, b = to || state.log.last;
    if (a > b) [a, b] = [b, a];
    return { from: a, to: b };
}
function renderLog() {
    const key = JSON.stringify([state.lines, state.selected]);
    if (key === logKey) return;
    logKey = key;
    const view = out("log"), pinned = view.scrollTop + view.clientHeight >= view.scrollHeight - 8, span = selection();
    view.innerHTML = (state.lines || []).map(line => `<div class="${esc(line.level)}${span && line.n >= span.from && line.n <= span.to ? " sel" : ""}" data-n="${line.n}">` +
        `<span class="n">#${line.n} </span>${esc(line.text)}</div>`).join("");
    if (pinned) view.scrollTop = view.scrollHeight;
}

function setField(name, value) {
    const input = field(name);
    if (document.activeElement === input) return;
    if (input.type === "checkbox") input.checked = !!value;
    else if (String(input.value) !== String(value ?? "")) input.value = value ?? "";
}

// Writes only what changed: rewriting the same text or markup every frame flickers.
const html = (name, value) => { const node = out(name); if (node.dataset.html !== value) { node.dataset.html = value; node.innerHTML = value; } };
const text = (name, value) => { const node = out(name); if (node.textContent !== value) node.textContent = value; };

function render() {
    frame = 0;
    if (!state) return;
    const status = state.status;
    out("dot").dataset.status = status;
    text("phase", status === "idle" ? state.header?.phase || "idle" : status);
    const label = status === "paused" ? "Resume" : "Start";
    if (button("start").textContent !== label) button("start").textContent = label;
    button("start").disabled = status === "running" || status === "stopping";
    button("pause").disabled = status !== "running";
    button("stop").disabled = status === "idle" || status === "stopping";
    button("step").disabled = status === "running" || status === "stopping";
    button("save").disabled = button("save-all").disabled = !state.log || state.saving;
    button("clear").disabled = !(state.log || state.strokes?.length) || status === "running" || status === "stopping";
    html("chips", chips(state.header));
    for (const name of ["time", "sentences", "issues"]) text(name, String(state.stats[name]));
    text("stroke-count", String(state.stats.strokes));
    const picked = strokeRange(state.strokes || []), shown = (state.strokes || []).length;
    text("stroke-selection", picked ? `${picked.to - picked.from + 1} of ${shown} selected` : `${shown} shown`);
    // A colour only: the words change on every stroke, so they sit in the tooltip.
    out("activity").dataset.kind = state.status_kind || "info";
    out("activity").title = state.status_text || "";
    text("count", state.log ? `${state.log.events} events, #${state.log.first}–#${state.log.last}` : "empty");
    text("path", state.path || "");
    text("dump-path", state.dump_path || "");
    button("helper-dump").disabled = !!state.dumping;
    text("speed", `${state.options.speed} /s`);
    setField("speed", state.options.speed); setField("timer", state.options.timer);
    setField("halt", state.options.halt); setField("plover", state.options.plover);
    setField("from", state.selected.from); setField("to", state.selected.to);
    field("plover").disabled = !state.plover_available;
    out("plover-label").title = state.plover_available ? "Replay each finished sentence's strokes through Plover's own translator" :
        "Plover reference venv not found (.cache/plover-venv)";
    renderStrokes(); renderLog();
}

channel.addEventListener("message", event => {
    if (event.data?.type !== "state") return;
    state = event.data; lastState = performance.now();
    if (!frame) frame = requestAnimationFrame(render);
});
// Until the main window answers, keep asking quietly; it may still be loading.
setInterval(() => {
    if (performance.now() - lastState < 2000) return;
    channel.postMessage({ type: "hello" });
}, 1000);
channel.postMessage({ type: "hello" });
window.addEventListener("pagehide", () => channel.postMessage({ type: "bye" }));

document.addEventListener("click", event => {
    const line = event.target.closest(".log div[data-n]");
    if (line) { channel.postMessage({ type: "pick", n: line.dataset.n }); return; }
    const tab = event.target.closest("[data-tab]");
    if (tab) { showPane(tab.dataset.tab); return; }
    const stroke = event.target.closest('[data-out="stroke-rows"] tr[data-id]');
    if (stroke) { pickStroke(stroke.dataset.id); return; }
    const copy = event.target.closest("[data-copy]");
    if (copy) { void copyStrokes(copy); return; }
    const act = event.target.closest("[data-act]")?.dataset.act;
    if (act === "clear") strokeSel = { from: "", to: "" };
    if (act) channel.postMessage({ type: "act", act });
});
for (const name of ["speed", "timer", "halt", "plover", "from", "to"]) {
    const input = field(name);
    input.addEventListener(name === "from" || name === "to" ? "input" : "change", () =>
        channel.postMessage({ type: "set", field: name, value: input.type === "checkbox" ? input.checked : input.value }));
}
field("speed").addEventListener("input", () => { out("speed").textContent = `${field("speed").value} /s`; });
// One monitor, one pane at a time. Strokes show first; both lists jump to the newest line on a switch.
const panes = [...document.querySelectorAll("[data-pane]")], tabs = [...document.querySelectorAll("[data-tab]")];
function showPane(name) {
    for (const pane of panes) pane.hidden = pane.dataset.pane !== name;
    for (const tab of tabs) tab.setAttribute("aria-pressed", String(tab.dataset.tab === name));
    for (const scroller of [out("table-wrap"), out("log")]) scroller.scrollTop = scroller.scrollHeight;
}
