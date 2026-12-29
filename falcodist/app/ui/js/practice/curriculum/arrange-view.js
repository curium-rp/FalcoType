import {
  curriculum,
  lessonName,
  lessonCount,
  records,
  selectedGroupRecord,
  syncSelection,
  emptyNote,
  groupTarget,
  lessonTarget,
  runCurriculum,
  applyArrange,
} from "./store.js";

function orderActions(prefix, names, index) {
  return [
    { id: `${prefix}-up`, label: "▲ Move Up", disabled: index <= 0 },
    {
      id: `${prefix}-down`,
      label: "▼ Move Down",
      disabled: index < 0 || index >= names.length - 1,
    },
    { id: `${prefix}-sort`, label: "A-Z Sort", disabled: names.length < 2 },
  ];
}

function actionButton(action) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "curriculum-reorder-btn";
  button.dataset.arrange = action.id;
  button.textContent = action.label;
  button.disabled = action.disabled;
  return button;
}

function fillActions(container, actions) {
  if (!container) return;
  container.innerHTML = "";
  actions.forEach((action) => container.appendChild(actionButton(action)));
}

function paintList(container, names, selected, attr) {
  container.innerHTML = "";
  names.forEach((name) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = `curriculum-pick${name === selected ? " is-on" : ""}`;
    row.dataset[attr] = name;
    row.textContent = name;
    if (attr === "arrangeGroup") groupTarget(row, name);
    else lessonTarget(row, curriculum.selectedGroup, name);
    container.appendChild(row);
  });
}

export function paintSidebarArrange() {
  const host = document.getElementById("curriculumViewArrange");
  if (!host) return;
  host.innerHTML = "";
  if (curriculum.loadFailed) {
    emptyNote(host, "Failed to load lessons.", true);
    return;
  }
  if (!curriculum.groupsData.length) {
    emptyNote(host, "No groups yet.");
    return;
  }
  syncSelection();
  const groupNames = curriculum.groupsData.map((group) => group.name);
  const groupIndex = groupNames.indexOf(curriculum.selectedGroup);
  const lessons = records(selectedGroupRecord());
  const lessonNames = lessons.map(lessonName);
  const lessonIndex = lessonNames.indexOf(curriculum.selectedLesson);
  const groupsPane = document.createElement("section");
  groupsPane.className = "curriculum-pane";
  groupsPane.innerHTML = '<div class="curriculum-pane-head"><span>Groups</span><span></span></div>';
  groupsPane.querySelectorAll("span")[1].textContent = String(groupNames.length);
  const groupList = document.createElement("div");
  groupList.className = "curriculum-list custom-scrollbar";
  paintList(groupList, groupNames, curriculum.selectedGroup, "arrangeGroup");
  const groupActions = document.createElement("div");
  groupActions.className = "curriculum-controls";
  fillActions(groupActions, orderActions("group", groupNames, groupIndex));
  groupsPane.append(groupList, groupActions);

  const lessonsPane = document.createElement("section");
  lessonsPane.className = "curriculum-pane";
  const lessonTitle = curriculum.selectedGroup ? `Lessons in ${curriculum.selectedGroup}` : "Lessons";
  lessonsPane.innerHTML = '<div class="curriculum-pane-head"><span></span><span></span></div>';
  const heads = lessonsPane.querySelectorAll("span");
  heads[0].textContent = lessonTitle;
  heads[1].textContent = String(lessonNames.length);
  const lessonList = document.createElement("div");
  lessonList.className = "curriculum-list custom-scrollbar";
  paintList(lessonList, lessonNames, curriculum.selectedLesson, "arrangeLesson");
  const lessonActions = document.createElement("div");
  lessonActions.className = "curriculum-controls";
  fillActions(lessonActions, orderActions("lesson", lessonNames, lessonIndex));
  lessonsPane.append(lessonList, lessonActions);
  host.append(groupsPane, lessonsPane);
}

function ensureModalArrange() {
  const host = document.getElementById("modalViewArrange");
  if (!host || host.querySelector(".curriculum-split")) return host;
  host.innerHTML = "";
  const split = document.createElement("div");
  split.className = "curriculum-split";
  split.innerHTML = `
    <section class="curriculum-col curriculum-col-groups">
      <div class="curriculum-pane-head"><span>Groups</span><span data-group-count>0</span></div>
      <input class="curriculum-search" type="search" placeholder="Filter groups" />
      <div class="curriculum-list custom-scrollbar" data-group-list></div>
      <div class="curriculum-controls" data-group-actions></div>
    </section>
    <section class="curriculum-col curriculum-col-lessons">
      <div class="curriculum-pane-head"><span data-lesson-title>Lessons</span><span data-lesson-count>0</span></div>
      <div class="curriculum-list custom-scrollbar" data-lesson-list></div>
      <div class="curriculum-controls" data-lesson-actions></div>
    </section>
  `;
  host.appendChild(split);
  const input = split.querySelector(".curriculum-search");
  input.value = curriculum.arrangeQuery;
  input.addEventListener("input", () => {
    curriculum.arrangeQuery = input.value;
    fillModalArrange();
  });
  return host;
}

function fillModalArrange() {
  const host = document.getElementById("modalViewArrange");
  const split = host?.querySelector(".curriculum-split");
  if (!split) return;
  syncSelection();
  const groupNames = curriculum.groupsData.map((group) => group.name);
  const query = curriculum.arrangeQuery.trim().toLowerCase();
  const shown = query ? groupNames.filter((name) => name.toLowerCase().includes(query)) : groupNames;
  split.querySelector("[data-group-count]").textContent = String(shown.length);
  paintList(split.querySelector("[data-group-list]"), shown, curriculum.selectedGroup, "arrangeGroup");
  const groupActions = orderActions("group", groupNames, groupNames.indexOf(curriculum.selectedGroup));
  if (query) {
    groupActions[0].disabled = true;
    groupActions[1].disabled = true;
  }
  fillActions(split.querySelector("[data-group-actions]"), groupActions);
  const lessons = records(selectedGroupRecord());
  const title = split.querySelector("[data-lesson-title]");
  title.textContent = curriculum.selectedGroup ? `Lessons in ${curriculum.selectedGroup}` : "Lessons";
  split.querySelector("[data-lesson-count]").textContent = String(lessons.length);
  const lessonList = split.querySelector("[data-lesson-list]");
  lessonList.innerHTML = "";
  if (!curriculum.selectedGroup) {
    const note = document.createElement("div");
    note.className = "curriculum-empty";
    note.textContent = "Select a group.";
    lessonList.appendChild(note);
  }
  lessons.forEach((lesson, idx) => {
    const name = lessonName(lesson);
    const row = document.createElement("button");
    row.type = "button";
    row.className = `curriculum-pick is-meta${name === curriculum.selectedLesson ? " is-on" : ""}`;
    row.dataset.arrangeLesson = name;
    lessonTarget(row, curriculum.selectedGroup, name);
    const index = document.createElement("span");
    index.className = "curriculum-index";
    const pos = Number(lesson.position);
    index.textContent = String(Number.isFinite(pos) && pos > 0 ? pos : idx + 1);
    const label = document.createElement("span");
    label.className = "curriculum-pick-label";
    label.textContent = name;
    const meta = document.createElement("span");
    meta.className = "curriculum-pick-meta";
    meta.textContent = `${lessonCount(lesson)} words`;
    row.append(index, label, meta);
    lessonList.appendChild(row);
  });
  fillActions(
    split.querySelector("[data-lesson-actions]"),
    orderActions("lesson", lessons.map(lessonName), lessons.map(lessonName).indexOf(curriculum.selectedLesson)),
  );
}

export function paintModalArrange() {
  const host = document.getElementById("modalViewArrange");
  if (!host) return;
  if (curriculum.loadFailed) {
    emptyNote(host, "Failed to load lessons.", true);
    return;
  }
  if (!curriculum.groupsData.length) {
    emptyNote(host, "No groups yet.");
    return;
  }
  ensureModalArrange();
  fillModalArrange();
}

export function onArrangeClick(event) {
  const groupPick = event.target.closest("[data-arrange-group]");
  if (groupPick) {
    curriculum.selectedGroup = groupPick.dataset.arrangeGroup || "";
    curriculum.selectedLesson = "";
    paintSidebarArrange();
    fillModalArrange();
    return;
  }
  const lessonPick = event.target.closest("[data-arrange-lesson]");
  if (lessonPick) {
    curriculum.selectedLesson = lessonPick.dataset.arrangeLesson || "";
    paintSidebarArrange();
    fillModalArrange();
    return;
  }
  const button = event.target.closest("[data-arrange]");
  if (!button || button.disabled) return;
  runCurriculum(() => applyArrange(button.dataset.arrange));
}
