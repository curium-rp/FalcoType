import { state } from "../../core/state.js";
import { fetchJSON } from "../../core/api.js";
import { showToast } from "../../core/ui.js";
import { followGroupRename, followLessonRename } from "../lesson-nav.js";
import { clearLapwingBookReturn } from "../../shell/lapwing-book-view.js";

export const STATUSES = ["in_list", "plan", "finished"];
export const STATUS_LABEL = {
  in_list: "In List",
  plan: "Plan",
  finished: "Finished",
};
export const STATUS_HINT = {
  in_list: "in Library",
  plan: "hidden for later",
  finished: "archived",
};

const SYSTEM_GROUPS = new Set(["practice", "practice_history"]);

export const curriculum = {
  groupsData: [],
  loadFailed: false,
  activeTab: "library",
  selectedGroup: "",
  selectedLesson: "",
  manageFilter: "all",
  arrangeQuery: "",
  busy: false,
  refreshToken: 0,
};

let repaintAll = () => {};
export function setCurriculumRepaint(fn) {
  repaintAll = fn;
}

export function lessonName(lesson) {
  if (lesson && typeof lesson === "object") return String(lesson.name || "");
  return String(lesson || "");
}

export function lessonStatus(lesson) {
  const raw = lesson && typeof lesson === "object" ? lesson.status : "in_list";
  return STATUSES.includes(raw) ? raw : "in_list";
}

export function lessonCount(lesson) {
  const count = Number(lesson && typeof lesson === "object" ? lesson.count : 0);
  return Number.isFinite(count) ? count : 0;
}

export function records(group) {
  return (group?.lessons || []).filter((lesson) => lessonName(lesson));
}

export function inListRecords(group) {
  return records(group).filter((lesson) => lessonStatus(lesson) === "in_list");
}

export function isCurrent(group, lesson) {
  return state.practiceGroup === group && state.practiceLesson === lesson;
}

export function selectedGroupRecord() {
  return curriculum.groupsData.find((group) => group.name === curriculum.selectedGroup) || null;
}

export function syncSelection() {
  const names = curriculum.groupsData.map((group) => group.name);
  if (curriculum.selectedGroup && !names.includes(curriculum.selectedGroup)) curriculum.selectedGroup = "";
  const lessons = records(selectedGroupRecord()).map(lessonName);
  if (curriculum.selectedLesson && !lessons.includes(curriculum.selectedLesson)) curriculum.selectedLesson = "";
}

export function moveName(names, index, delta) {
  const next = index + delta;
  if (index < 0 || next < 0 || next >= names.length) return null;
  const copy = names.slice();
  const [item] = copy.splice(index, 1);
  copy.splice(next, 0, item);
  return copy;
}

export function sortedNames(names) {
  return names.slice().sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
}

export function lessonUrl(group, lesson) {
  return `/api/practice/groups/${encodeURIComponent(group)}/${encodeURIComponent(lesson)}`;
}

export function inModal(el) {
  return !!el?.closest?.("#curriculumModal");
}

export function closeCurriculumModal() {
  document.getElementById("curriculumModal")?.classList.add("hidden");
}

export function openLesson(group, lesson, closeModal, { fromBook = false } = {}) {
  if (!fromBook) clearLapwingBookReturn();
  if (closeModal) closeCurriculumModal();
  document.dispatchEvent(
    new CustomEvent("practice-apply-lesson", { detail: { group, lesson } }),
  );
}

export function emptyNote(host, message, failed) {
  host.innerHTML = "";
  const note = document.createElement("div");
  note.className = failed ? "p-4 text-xs text-red-500 italic" : "curriculum-empty";
  note.textContent = message;
  host.appendChild(note);
}

// Every lesson and group row carries its menu target; the ⋯ button and a
// right-click open the same menu everywhere.
export function lessonTarget(el, group, lesson) {
  el.dataset.ctxLesson = lessonName(lesson);
  el.dataset.ctxGroup = group;
  return el;
}

export function groupTarget(el, group) {
  el.dataset.ctxGroupMenu = "1";
  el.dataset.ctxGroup = group;
  return el;
}

export function moreButton(label) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "curriculum-more";
  button.dataset.ctxMore = "1";
  button.title = "Options (right-click)";
  button.setAttribute("aria-label", `Options for ${label}`);
  button.setAttribute("aria-haspopup", "menu");
  button.textContent = "⋯";
  return button;
}

export function lessonRow(groupName, lesson, main, className = "") {
  const row = document.createElement("div");
  row.className = `curriculum-row${className ? ` ${className}` : ""}`;
  lessonTarget(row, groupName, lesson);
  row.append(main, moreButton(lessonName(lesson)));
  return row;
}

export function lessonButton(groupName, lesson, closeModal) {
  const name = lessonName(lesson);
  const button = document.createElement("button");
  button.type = "button";
  button.className = `curriculum-pick${isCurrent(groupName, name) ? " is-on" : ""}`;
  button.dataset.group = groupName;
  button.dataset.openLesson = name;
  button.dataset.closeModal = closeModal ? "1" : "";
  button.textContent = name;
  return button;
}

export async function fetchPracticeTree() {
  const data = await fetchJSON(`/api/practice/groups?t=${Date.now()}`);
  const list = Array.isArray(data?.groups) ? data.groups : [];
  return list.filter((g) => !SYSTEM_GROUPS.has(String(g?.name || "").trim().toLowerCase()));
}

async function libraryGroups() {
  return curriculum.groupsData.length ? curriculum.groupsData : fetchPracticeTree();
}

export async function libraryHasLesson(group, lesson) {
  const found = (await libraryGroups()).find((item) => item.name === group);
  return !!found && records(found).some((item) => lessonName(item) === lesson);
}

export async function putCurriculum(url, body) {
  await fetchJSON(url, { method: "PUT", body: JSON.stringify(body) });
}

export async function refreshPracticeCurriculum() {
  const token = ++curriculum.refreshToken;
  try {
    const groups = await fetchPracticeTree();
    if (token !== curriculum.refreshToken) return groups;
    curriculum.groupsData = groups;
    curriculum.loadFailed = false;
  } catch (e) {
    if (token !== curriculum.refreshToken) return [];
    curriculum.groupsData = [];
    curriculum.loadFailed = true;
  }
  repaintAll();
  return curriculum.groupsData;
}

export function runCurriculum(task) {
  if (curriculum.busy) return;
  curriculum.busy = true;
  Promise.resolve()
    .then(task)
    .then((result) => {
      if (result === false) return null;
      return refreshPracticeCurriculum();
    })
    .catch((err) => {
      console.error(err);
      showToast(err?.message || "Could not update the curriculum", "error");
    })
    .finally(() => {
      curriculum.busy = false;
    });
}

export async function deleteLesson(group, lesson) {
  if (!confirm(`Delete "${lesson}" from ${group}? Its History stays.`)) return false;
  await fetchJSON(lessonUrl(group, lesson), { method: "DELETE" });
  if (state.practiceGroup === group && state.practiceLesson === lesson) {
    state.practiceGroup = "";
    state.practiceLesson = "";
  }
  return true;
}

export async function deleteGroup(group) {
  const name = String(group || "").trim();
  if (!name) return false;
  const count = records(curriculum.groupsData.find((item) => item.name === name)).length;
  if (!confirm(`Delete ${name} and its ${count} lesson${count === 1 ? "" : "s"}? Their History stays.`)) return false;
  await fetchJSON(`/api/practice/groups/${encodeURIComponent(name)}`, { method: "DELETE" });
  if (state.practiceGroup === name) {
    state.practiceGroup = "";
    state.practiceLesson = "";
  }
  if (curriculum.selectedGroup === name) {
    curriculum.selectedGroup = "";
    curriculum.selectedLesson = "";
  }
  return true;
}

// Server-side move keeps the lesson's status and History identity.
export async function moveLesson(fromGroup, lesson, toGroup) {
  const target = String(toGroup || "").trim();
  if (!target || target === fromGroup) return false;
  if (records(curriculum.groupsData.find((group) => group.name === target)).some((entry) => lessonName(entry) === lesson)) {
    showToast(`${target} already has a lesson named ${lesson}`, "error");
    return false;
  }
  const saved = await fetchJSON("/api/practice/groups/edit-lesson", {
    method: "POST",
    body: JSON.stringify({ group: fromGroup, lesson, to_group: target }),
  });
  followLessonRename({ group: fromGroup, lesson }, { group: saved?.group || target, lesson: saved?.lesson || lesson });
  if (curriculum.selectedGroup === fromGroup && curriculum.selectedLesson === lesson) curriculum.selectedLesson = "";
  showToast(`Moved "${lesson}" to ${saved?.group || target}`);
  return true;
}

export async function renameGroup(from, to) {
  if (curriculum.groupsData.some((group) => group.name === to)) {
    showToast(`A group named ${to} already exists`, "error");
    return false;
  }
  const saved = await fetchJSON("/api/practice/groups/rename-group", {
    method: "POST",
    body: JSON.stringify({ group: from, name: to }),
  });
  const name = saved?.group || to;
  followGroupRename(from, name);
  if (curriculum.selectedGroup === from) curriculum.selectedGroup = name;
  showToast(`Renamed ${from} to ${name}`);
  return true;
}

export async function applyArrange(action) {
  const groupNames = curriculum.groupsData.map((group) => group.name);
  const groupIndex = groupNames.indexOf(curriculum.selectedGroup);
  if (action === "group-up" || action === "group-down" || action === "group-sort") {
    const next =
      action === "group-sort"
        ? sortedNames(groupNames)
        : moveName(groupNames, groupIndex, action === "group-up" ? -1 : 1);
    if (!next) return false;
    await putCurriculum("/api/practice/groups/reorder", { groups: next });
    return true;
  }
  const group = selectedGroupRecord();
  if (!group) return false;
  const names = records(group).map(lessonName);
  const lessonIndex = names.indexOf(curriculum.selectedLesson);
  const next =
    action === "lesson-sort"
      ? sortedNames(names)
      : moveName(names, lessonIndex, action === "lesson-up" ? -1 : 1);
  if (!next) return false;
  await putCurriculum(
    `/api/practice/groups/${encodeURIComponent(group.name)}/lessons/reorder`,
    { lessons: next },
  );
  return true;
}
