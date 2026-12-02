// Lesson navigation outside a run: the lesson before or after the current one in
// its group, renames the open lesson follows, and the restart hook shortcuts call.
import { state } from "../core/state.js";

let readGroups = () => [];

export function setLessonCatalog(read) {
  readGroups = typeof read === "function" ? read : () => [];
}

function lessonLabel(lesson) {
  if (lesson && typeof lesson === "object") return String(lesson.name || "");
  return String(lesson || "");
}

function inListNames(group) {
  return (group?.lessons || [])
    .filter((lesson) => {
      const status = lesson && typeof lesson === "object" ? lesson.status : "in_list";
      return !status || status === "in_list";
    })
    .map(lessonLabel)
    .filter(Boolean);
}

// The lesson `delta` steps away in the current group's list, or null at either end.
export function libraryNeighbor(delta) {
  const group = readGroups().find((item) => item.name === state.practiceGroup);
  const names = inListNames(group);
  const index = names.indexOf(state.practiceLesson);
  const next = index + delta;
  if (index < 0 || next < 0 || next >= names.length) return null;
  return { group: group.name, lesson: names[next] };
}

export function stepLibraryLesson(delta) {
  const detail = libraryNeighbor(delta);
  if (!detail) return false;
  document.dispatchEvent(new CustomEvent("practice-apply-lesson", { detail }));
  return true;
}

// A lesson or group got a new name (or a new group): the open lesson follows it.
// History identity lives on the server, so nothing else moves.
export function followLessonRename(from, to) {
  const current = state.practiceGroup === from.group && state.practiceLesson === from.lesson;
  if (current) {
    state.practiceGroup = to.group;
    state.practiceLesson = to.lesson;
  }
  document.dispatchEvent(new CustomEvent("practice-lesson-renamed", { detail: { from, to, current } }));
}

export function followGroupRename(from, to) {
  if (state.practiceGroup === from) state.practiceGroup = to;
}

let restarter = null;
let canResetQuery = null;

export function setLessonRestarter(restart, canReset = null) {
  restarter = restart;
  canResetQuery = canReset;
}

export function canResetCurrentLesson() {
  return canResetQuery ? canResetQuery() : true;
}

export function restartCurrentLesson() {
  if (restarter) restarter();
}
