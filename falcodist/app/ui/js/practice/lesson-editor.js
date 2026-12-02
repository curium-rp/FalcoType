// Add / Edit lesson: one form for both. Add saves a new lesson (or tries it
// without saving); Edit rewrites, renames or moves a saved one on the server,
// which keeps its status and History identity.
import { state } from "../core/state.js";
import { fetchJSON } from "../core/api.js";
import { showToast } from "../core/ui.js";
import { followLessonRename } from "./lesson-nav.js";

const byId = (id) => document.getElementById(id);
const lessonUrl = (group, lesson) =>
  `/api/practice/groups/${encodeURIComponent(group)}/${encodeURIComponent(lesson)}`;

let hooks = { show: () => {}, start: () => {} };
let editing = null; // { group, lesson } while in Edit mode
let addDraft = null; // the Add form, put aside while Edit borrows the page
let groupLessons = new Map(); // group name -> Set of lesson names
let lastGroup = "";
let openToken = 0;

export function parseCustomMaterial(raw) {
  const text = String(raw || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!text.trim()) return { error: "Your material needs at least 1 word", entries: [] };
  if (!text.includes("\t")) return { error: "Your material needs at least 1 Tab character", entries: [] };
  const entries = [];
  for (const line of text.split("\n")) {
    if (!line || !line.includes("\t") || line.startsWith("\t")) continue;
    const parts = line.split("\t");
    const phrase = parts[0].trim();
    if (!phrase) continue;
    entries.push({ phrase, stroke: (parts[1] || "").trim() });
  }
  if (!entries.length) return { error: "Your material needs at least 1 word and 1 Tab character", entries: [] };
  return { error: "", entries };
}

function entriesToStrokes(entries) {
  const strokes = {};
  for (const entry of entries || []) {
    const phrase = String(entry?.phrase || "").trim();
    if (phrase && !(phrase in strokes)) strokes[phrase] = String(entry?.stroke || "").trim();
  }
  return strokes;
}

function strokesToText(strokes) {
  if (!strokes || typeof strokes !== "object") return "";
  return Object.entries(strokes).map(([phrase, stroke]) => `${phrase}\t${stroke || ""}`).join("\n");
}

// What the material holds, line by line, so mistakes show before saving.
function describeMaterial(raw) {
  const seen = new Set();
  const skipped = [];
  let words = 0;
  let repeats = 0;
  String(raw || "").replace(/\r\n?/g, "\n").split("\n").forEach((line, index) => {
    if (!line.trim()) return;
    const tab = line.indexOf("\t");
    const phrase = tab > 0 ? line.slice(0, tab).trim() : "";
    if (!phrase) {
      skipped.push(index + 1);
      return;
    }
    if (seen.has(phrase)) repeats += 1;
    else seen.add(phrase);
    words += 1;
  });
  return { words: seen.size, total: words, skipped, repeats };
}

function lineList(lines) {
  if (lines.length === 1) return `Line ${lines[0]} has`;
  const shown = lines.slice(0, 3).join(", ");
  const more = lines.length > 3 ? ` and ${lines.length - 3} more` : "";
  return `Lines ${shown}${more} have`;
}

function paintStatus() {
  const status = byId("customLessonStatus");
  if (!status) return;
  const info = describeMaterial(byId("customLessonInput")?.value || "");
  status.textContent = "";
  if (!info.total && !info.skipped.length) return;
  const count = document.createElement("span");
  count.textContent = `${info.words} word${info.words === 1 ? "" : "s"}`;
  status.appendChild(count);
  if (info.repeats) {
    status.append(` · ${info.repeats} repeat${info.repeats === 1 ? "" : "s"} saved once`);
  }
  if (info.skipped.length) {
    const warn = document.createElement("span");
    warn.className = "is-warn";
    warn.textContent = ` · ${lineList(info.skipped)} no Tab and will be skipped`;
    status.appendChild(warn);
  }
}

export function showLessonError(message) {
  const error = byId("customLessonError");
  if (!error) return;
  error.hidden = !message;
  error.textContent = message || "";
}

function newGroupMode() {
  return !byId("customLessonNewGroupName")?.hidden;
}

function setNewGroupMode(isNew) {
  const select = byId("customLessonGroupSelect");
  const input = byId("customLessonNewGroupName");
  const back = byId("customLessonPickGroup");
  if (!select || !input) return;
  const hasGroups = groupLessons.size > 0;
  const on = !!isNew || !hasGroups;
  select.hidden = on;
  input.hidden = !on;
  if (back) back.hidden = !on || !hasGroups;
  if (on) {
    requestAnimationFrame(() => input.focus());
    return;
  }
  input.value = "";
  if (!select.value) select.value = groupLessons.has(lastGroup) ? lastGroup : [...groupLessons.keys()][0] || "";
}

async function fillGroups(prefer) {
  const select = byId("customLessonGroupSelect");
  if (!select) return;
  let groups = [];
  try {
    const data = await fetchJSON(`/api/practice/groups?t=${Date.now()}`);
    groups = Array.isArray(data?.groups) ? data.groups : [];
  } catch (err) {
    console.warn("[Lesson editor] Groups not loaded:", err);
  }
  groupLessons = new Map(
    groups
      .filter((group) => group?.name)
      .map((group) => [group.name, new Set((group.lessons || []).map((lesson) => String(lesson?.name || lesson || "")))]),
  );
  select.innerHTML = "";
  groupLessons.forEach((_, name) => select.appendChild(new Option(name, name)));
  const create = new Option("+ New group…", "");
  create.className = "custom-lesson-new-option";
  select.appendChild(create);
  const want = [prefer, state.practiceGroup].find((name) => name && groupLessons.has(name));
  lastGroup = want || [...groupLessons.keys()][0] || "";
  select.value = lastGroup;
  setNewGroupMode(false);
}

function chosenGroup() {
  return (newGroupMode() ? byId("customLessonNewGroupName")?.value : byId("customLessonGroupSelect")?.value || "").trim();
}

function readForm() {
  return {
    name: byId("customLessonName")?.value || "",
    text: byId("customLessonInput")?.value || "",
    group: newGroupMode() ? "" : byId("customLessonGroupSelect")?.value || "",
  };
}

function writeForm({ name = "", text = "" } = {}) {
  const nameEl = byId("customLessonName");
  const box = byId("customLessonInput");
  if (nameEl) nameEl.value = name;
  if (box) box.value = text;
  paintStatus();
}

function paintMode() {
  const title = byId("customLessonTitle");
  const subtitle = byId("customLessonSubtitle");
  const save = byId("customLessonSave");
  const start = byId("customLessonSaveAndStart");
  if (title) title.textContent = editing ? "Edit lesson" : "Add lesson";
  if (subtitle) {
    subtitle.hidden = !editing;
    subtitle.textContent = editing ? `${editing.lesson} · ${editing.group}` : "";
  }
  if (save) save.textContent = editing ? "Save changes" : "Save";
  if (start) {
    start.textContent = "Save & start";
    start.title = "Save & start (Ctrl+Enter)";
  }
}

// Edit borrows the page; leaving it puts the Add draft back.
function leaveEdit() {
  if (!editing) return "";
  editing = null;
  const draft = addDraft;
  addDraft = null;
  writeForm(draft || {});
  paintMode();
  return draft?.group || "";
}

export async function openLessonEditor({ group = "", lesson = "" } = {}) {
  const token = ++openToken;
  showLessonError("");
  if (lesson) {
    let data;
    try {
      data = await fetchJSON(`${lessonUrl(group, lesson)}?t=${Date.now()}`);
    } catch (err) {
      showToast(err?.message || "Could not open this lesson", "error");
      return;
    }
    if (token !== openToken) return;
    if (!editing) addDraft = readForm();
    editing = { group: data?.group || group, lesson: data?.lesson || lesson };
    hooks.show(true);
    await fillGroups(editing.group);
    if (token !== openToken) return;
    writeForm({ name: editing.lesson, text: strokesToText(data?.strokes) });
    paintMode();
    requestAnimationFrame(() => byId("customLessonInput")?.focus());
    return;
  }
  const draftGroup = leaveEdit();
  hooks.show(true);
  await fillGroups(group || draftGroup);
  if (token !== openToken) return;
  paintMode();
  paintStatus();
  requestAnimationFrame(() => byId(byId("customLessonInput")?.value ? "customLessonName" : "customLessonInput")?.focus());
}

export function closeLessonEditor() {
  openToken += 1;
  showLessonError("");
  leaveEdit();
}

function setBusy(busy) {
  ["customLessonApply", "customLessonSave", "customLessonSaveAndStart"].forEach((id) => {
    const button = byId(id);
    if (button) button.disabled = busy;
  });
}

let saving = false;

async function saveLesson(startAfter) {
  if (saving) return;
  const parsed = parseCustomMaterial(byId("customLessonInput")?.value || "");
  if (parsed.error) {
    showLessonError(parsed.error);
    return;
  }
  const group = chosenGroup();
  const lesson = (byId("customLessonName")?.value || "").trim();
  if (!lesson) {
    showLessonError("Name this lesson before saving");
    byId("customLessonName")?.focus();
    return;
  }
  if (!group) {
    showLessonError(newGroupMode() ? "Name the new group before saving" : "Choose a group before saving");
    return;
  }
  const unchangedName = editing && editing.group === group && editing.lesson === lesson;
  if (!unchangedName && groupLessons.get(group)?.has(lesson)) {
    showLessonError(`${group} already has a lesson named ${lesson}. Pick another name.`);
    byId("customLessonName")?.focus();
    return;
  }
  const strokes = entriesToStrokes(parsed.entries);
  saving = true;
  setBusy(true);
  try {
    let saved;
    if (editing) {
      saved = await fetchJSON("/api/practice/groups/edit-lesson", {
        method: "POST",
        body: JSON.stringify({ group: editing.group, lesson: editing.lesson, to_group: group, to_lesson: lesson, strokes }),
      });
      followLessonRename(editing, { group: saved?.group || group, lesson: saved?.lesson || lesson });
      showToast(`Saved changes to "${saved?.lesson || lesson}"`);
    } else {
      saved = await fetchJSON("/api/practice/groups", {
        method: "PUT",
        body: JSON.stringify({ group, lesson, strokes }),
      });
      showToast(`Saved "${lesson}" to "${group}"`);
    }
    document.dispatchEvent(new CustomEvent("practice-groups-change"));
    showLessonError("");
    const wasEditing = !!editing;
    const savedGroup = saved?.group || group;
    const savedLesson = saved?.lesson || lesson;
    let nextGroup = savedGroup;
    if (wasEditing) nextGroup = leaveEdit() || savedGroup;
    else writeForm({});
    await fillGroups(nextGroup);
    if (startAfter) {
      hooks.start(parsed.entries, savedLesson, savedGroup, savedLesson, saved?.history_identity);
      return;
    }
    if (wasEditing) {
      hooks.show(false);
      return;
    }
    byId("customLessonInput")?.focus();
  } catch (err) {
    showLessonError(err?.message || "Could not save this lesson");
  } finally {
    saving = false;
    setBusy(false);
  }
}

function tryWithoutSaving() {
  const parsed = parseCustomMaterial(byId("customLessonInput")?.value || "");
  if (parsed.error) {
    showLessonError(parsed.error);
    return;
  }
  showLessonError("");
  hooks.start(parsed.entries);
}

function wire(id, event, fn) {
  const el = byId(id);
  if (!el || el.dataset.editorWired) return el;
  el.dataset.editorWired = "1";
  el.addEventListener(event, fn);
  return el;
}

// `show(visible)` toggles the page; `start(entries, title, group, lesson, identity)` runs a lesson.
export function initLessonEditor({ show, start }) {
  hooks = { show, start };
  wire("customLessonApply", "click", tryWithoutSaving);
  wire("customLessonSave", "click", () => saveLesson(false));
  wire("customLessonSaveAndStart", "click", () => saveLesson(true));
  wire("customLessonBack", "click", () => hooks.show(false));
  wire("customLessonPickGroup", "click", () => setNewGroupMode(false));
  wire("customLessonGroupSelect", "change", (event) => {
    const value = event.target.value;
    if (!value) {
      setNewGroupMode(true);
      return;
    }
    lastGroup = value;
    showLessonError("");
  });
  wire("customLessonInput", "input", paintStatus);
  wire("customLessonInput", "keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      saveLesson(true);
      return;
    }
    // Typing pairs by hand needs the Tab; Shift+Tab still leaves the box.
    if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      const box = event.target;
      box.setRangeText("\t", box.selectionStart, box.selectionEnd, "end");
      paintStatus();
    }
  });
  ["customLessonName", "customLessonNewGroupName"].forEach((id) => {
    wire(id, "keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        saveLesson(event.ctrlKey || event.metaKey);
      }
      if (event.key === "Escape" && id === "customLessonNewGroupName" && groupLessons.size) {
        event.preventDefault();
        event.stopPropagation();
        setNewGroupMode(false);
        byId("customLessonGroupSelect")?.focus();
      }
    });
  });
  document.addEventListener("practice-edit-lesson", (event) => {
    const { group, lesson } = event.detail || {};
    if (group && lesson) openLessonEditor({ group, lesson });
  });
  document.addEventListener("practice-add-lesson", (event) => {
    openLessonEditor({ group: event.detail?.group || "" });
  });
}
