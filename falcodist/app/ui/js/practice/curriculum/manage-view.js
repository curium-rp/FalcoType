import {
  curriculum,
  STATUS_LABEL,
  records,
  lessonName,
  lessonStatus,
  lessonCount,
  emptyNote,
  groupTarget,
  lessonTarget,
  moreButton,
  inModal,
  openLesson,
} from "./store.js";

function filteredLessons(group) {
  return records(group).filter((lesson) => curriculum.manageFilter === "all" || lessonStatus(lesson) === curriculum.manageFilter);
}

function statusBadge(lesson) {
  const status = lessonStatus(lesson);
  const badge = document.createElement("button");
  badge.type = "button";
  badge.className = `curriculum-status is-${status}`;
  badge.dataset.ctxMore = "1";
  badge.title = "Change status";
  badge.setAttribute("aria-haspopup", "menu");
  badge.textContent = STATUS_LABEL[status];
  return badge;
}

export function paintSidebarManage() {
  const host = document.getElementById("curriculumViewManage");
  if (!host) return;
  host.innerHTML = "";
  if (curriculum.loadFailed) {
    emptyNote(host, "Failed to load lessons.", true);
    return;
  }
  const filters = document.createElement("div");
  filters.className = "curriculum-filter";
  [
    ["all", "All"],
    ["in_list", "In List"],
    ["plan", "Plan"],
    ["finished", "Finished"],
  ].forEach(([value, label]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.manageFilter = value;
    button.textContent = label;
    button.classList.toggle("is-on", curriculum.manageFilter === value);
    filters.appendChild(button);
  });
  host.appendChild(filters);
  let shown = 0;
  curriculum.groupsData.forEach((group) => {
    const lessons = filteredLessons(group);
    if (!lessons.length) return;
    shown += lessons.length;
    const block = document.createElement("section");
    block.className = "curriculum-manage-block";
    const title = document.createElement("div");
    title.className = "curriculum-manage-title curriculum-row";
    groupTarget(title, group.name);
    const label = document.createElement("span");
    label.textContent = group.name;
    title.append(label, moreButton(group.name));
    block.appendChild(title);
    lessons.forEach((lesson) => {
      const row = document.createElement("div");
      row.className = "curriculum-manage-row curriculum-lesson-hit";
      row.dataset.openLesson = lessonName(lesson);
      row.dataset.group = group.name;
      lessonTarget(row, group.name, lesson);
      const nameWrap = document.createElement("div");
      nameWrap.className = "curriculum-manage-name";
      const lessonEl = document.createElement("span");
      lessonEl.className = "curriculum-manage-lesson";
      lessonEl.textContent = lessonName(lesson);
      nameWrap.appendChild(lessonEl);
      row.append(nameWrap, statusBadge(lesson), moreButton(lessonName(lesson)));
      block.appendChild(row);
    });
    host.appendChild(block);
  });
  if (!shown) {
    const note = document.createElement("div");
    note.className = "curriculum-empty";
    note.textContent = curriculum.groupsData.length ? "No lessons in this filter." : "No lessons yet.";
    host.appendChild(note);
  }
}

export function paintModalManage() {
  const host = document.getElementById("modalViewManage");
  if (!host) return;
  host.innerHTML = "";
  if (curriculum.loadFailed) {
    emptyNote(host, "Failed to load lessons.", true);
    return;
  }
  const filters = document.createElement("div");
  filters.className = "curriculum-filter";
  filters.style.marginBottom = "12px";
  [
    ["all", "All"],
    ["in_list", "In List"],
    ["plan", "Plan"],
    ["finished", "Finished"],
  ].forEach(([value, label]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.manageFilter = value;
    button.textContent = label;
    button.classList.toggle("is-on", curriculum.manageFilter === value);
    filters.appendChild(button);
  });
  host.appendChild(filters);
  const table = document.createElement("table");
  table.className = "curriculum-table";
  table.innerHTML = "<thead><tr><th style=\"padding-left: 28px;\">Lesson</th><th style=\"width: 130px;\">Words</th><th style=\"width: 140px;\">Status</th><th style=\"width: 60px; text-align: right;\">Action</th></tr></thead>";
  const body = document.createElement("tbody");
  let shown = 0;
  curriculum.groupsData.forEach((group) => {
    const lessons = filteredLessons(group);
    if (!lessons.length) return;
    const band = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 4;
    cell.className = "curriculum-group-cell";
    cell.style.padding = "10px 12px";
    cell.style.background = "rgba(39, 39, 42, 0.65)";

    const line = document.createElement("div");
    line.className = "curriculum-group-line flex items-center justify-between";

    const left = document.createElement("div");
    left.className = "flex items-center gap-2";
    const arrow = document.createElement("span");
    arrow.className = "text-blue-400 text-xs";
    arrow.textContent = "▼";
    const title = document.createElement("strong");
    title.className = "text-zinc-100 font-semibold text-sm";
    title.textContent = group.name;
    const countBadge = document.createElement("span");
    countBadge.className = "text-[11px] text-zinc-400 font-mono bg-zinc-800 px-2 py-0.5 rounded";
    countBadge.textContent = `${lessons.length} lesson${lessons.length === 1 ? "" : "s"}`;
    left.append(arrow, title, countBadge);

    const more = moreButton(group.name);
    more.classList.add("is-shown");
    line.append(left, more);
    groupTarget(line, group.name);
    cell.appendChild(line);
    band.appendChild(cell);
    body.appendChild(band);

    lessons.forEach((lesson) => {
      shown += 1;
      const row = document.createElement("tr");
      lessonTarget(row, group.name, lesson);
      row.dataset.openLesson = lessonName(lesson);
      row.dataset.group = group.name;
      row.className = "curriculum-manage-table-row hover:bg-zinc-800/40 cursor-pointer transition-colors";

      const nameCell = document.createElement("td");
      nameCell.style.paddingLeft = "28px";
      nameCell.className = "font-medium text-zinc-200";
      nameCell.textContent = lessonName(lesson);

      const countCell = document.createElement("td");
      countCell.className = "text-zinc-400 font-mono text-xs";
      countCell.textContent = `${lessonCount(lesson)} words`;

      const statusCell = document.createElement("td");
      statusCell.appendChild(statusBadge(lesson));

      const actionCell = document.createElement("td");
      actionCell.style.textAlign = "right";
      const more = moreButton(lessonName(lesson));
      more.classList.add("is-shown");
      actionCell.appendChild(more);

      row.append(nameCell, countCell, statusCell, actionCell);
      body.appendChild(row);
    });
  });
  table.appendChild(body);
  host.appendChild(table);
  if (!shown) {
    const note = document.createElement("div");
    note.className = "curriculum-empty";
    note.textContent = curriculum.groupsData.length ? "No lessons in this filter." : "No lessons yet.";
    host.appendChild(note);
  }
}

export function onManageClick(event) {
  const filter = event.target.closest("[data-manage-filter]");
  if (filter) {
    curriculum.manageFilter = filter.dataset.manageFilter || "all";
    paintSidebarManage();
    paintModalManage();
    return;
  }
  const row = event.target.closest("[data-open-lesson]");
  if (!row) return;
  openLesson(row.dataset.group, row.dataset.openLesson, inModal(row));
}
