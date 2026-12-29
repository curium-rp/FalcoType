import {
  curriculum,
  STATUSES,
  STATUS_LABEL,
  STATUS_HINT,
  records,
  lessonName,
  lessonStatus,
  lessonUrl,
  inModal,
  openLesson,
  closeCurriculumModal,
  runCurriculum,
  putCurriculum,
  moveLesson,
  renameGroup,
  deleteLesson,
  deleteGroup,
} from "./store.js";

// One menu for lessons and groups, opened by right-click, the ⋯ button, a
// status badge, or the keyboard menu key. Same items in every view.
let curriculumMenu = null;
let menuGroup = "";
let menuLesson = "";
let menuOpener = null;

export function hideCurriculumMenu({ restoreFocus = false } = {}) {
  if (!curriculumMenu || curriculumMenu.classList.contains("hidden")) return;
  curriculumMenu.classList.add("hidden");
  menuOpener?.removeAttribute?.("aria-expanded");
  if (restoreFocus && menuOpener?.isConnected) menuOpener.focus();
  menuOpener = null;
}

function menuItem(label, action, { hint = "", check = null, danger = false, disabled = false, data = {} } = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `ctx-item${danger ? " is-danger" : ""}`;
  button.setAttribute("role", check === null ? "menuitem" : "menuitemradio");
  if (check !== null) button.setAttribute("aria-checked", String(!!check));
  button.dataset.menuAction = action;
  Object.entries(data).forEach(([key, value]) => {
    button.dataset[key] = value;
  });
  button.disabled = disabled;
  const mark = document.createElement("span");
  mark.className = "ctx-check";
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = check ? "✓" : "";
  const text = document.createElement("span");
  text.className = "ctx-label";
  text.textContent = label;
  button.append(mark, text);
  if (hint) {
    const hintEl = document.createElement("span");
    hintEl.className = "ctx-hint";
    hintEl.textContent = hint;
    button.appendChild(hintEl);
  }
  return button;
}

function menuHeading(label) {
  const heading = document.createElement("div");
  heading.className = "ctx-heading";
  heading.setAttribute("role", "presentation");
  heading.textContent = label;
  return heading;
}

function menuSeparator() {
  const line = document.createElement("div");
  line.className = "ctx-sep";
  line.setAttribute("role", "separator");
  return line;
}

function menuGroupRecord() {
  return curriculum.groupsData.find((item) => item.name === menuGroup) || null;
}

function currentMenuLesson() {
  return records(menuGroupRecord()).find((lesson) => lessonName(lesson) === menuLesson) || null;
}

function fillMenu(nodes) {
  curriculumMenu.innerHTML = "";
  nodes.forEach((node) => curriculumMenu.appendChild(node));
}

function renderLessonMenu() {
  const current = lessonStatus(currentMenuLesson());
  fillMenu([
    menuItem("Start lesson", "start"),
    menuItem("Edit…", "edit"),
    menuSeparator(),
    menuHeading("Status"),
    ...STATUSES.map((status) =>
      menuItem(STATUS_LABEL[status], "status", { hint: STATUS_HINT[status], check: status === current, data: { status } }),
    ),
    menuSeparator(),
    menuItem("Move to group ▸", "move-menu", { disabled: curriculum.groupsData.length < 2 }),
    menuSeparator(),
    menuItem("Delete lesson…", "delete", { danger: true }),
  ]);
}

function renderGroupMenu() {
  const lessons = records(menuGroupRecord());
  const statuses = new Set(lessons.map(lessonStatus));
  const shared = statuses.size === 1 ? [...statuses][0] : "";
  fillMenu([
    menuItem("Add lesson here…", "add-here"),
    menuItem("Rename group…", "rename-menu"),
    menuSeparator(),
    menuHeading("Set every lesson to"),
    ...STATUSES.map((status) =>
      menuItem(STATUS_LABEL[status], "group-status", { hint: STATUS_HINT[status], check: status === shared, data: { status } }),
    ),
    menuSeparator(),
    menuItem("Delete group…", "delete-group", { danger: true }),
  ]);
}

function renderMoveMenu() {
  const names = curriculum.groupsData.map((group) => group.name).filter((name) => name && name !== menuGroup);
  fillMenu([
    menuItem("Back", "back", { hint: "‹" }),
    menuSeparator(),
    menuHeading(`Move ${menuLesson} to`),
    ...names.map((name) => menuItem(name, "move", { data: { target: name } })),
  ]);
}

function renderRenameMenu() {
  const form = document.createElement("form");
  form.className = "ctx-form";
  const label = document.createElement("label");
  label.className = "ctx-heading";
  label.textContent = "Rename group";
  label.htmlFor = "curriculumRenameInput";
  const input = document.createElement("input");
  input.id = "curriculumRenameInput";
  input.type = "text";
  input.maxLength = 120;
  input.spellcheck = false;
  input.autocomplete = "off";
  input.value = menuGroup;
  const actions = document.createElement("div");
  actions.className = "ctx-form-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.dataset.menuAction = "back";
  cancel.textContent = "Cancel";
  const save = document.createElement("button");
  save.type = "submit";
  save.className = "is-primary";
  save.textContent = "Rename";
  actions.append(cancel, save);
  form.append(label, input, actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const from = menuGroup;
    const to = input.value.trim();
    if (!to || to === from) {
      hideCurriculumMenu({ restoreFocus: true });
      return;
    }
    hideCurriculumMenu();
    runCurriculum(() => renameGroup(from, to));
  });
  fillMenu([form]);
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

function menuItems() {
  return [...(curriculumMenu?.querySelectorAll("button:not(:disabled), input") || [])];
}

function focusMenuItem(delta) {
  const items = menuItems();
  if (!items.length) return;
  const at = items.indexOf(document.activeElement);
  const next = at < 0 ? (delta > 0 ? 0 : items.length - 1) : (at + delta + items.length) % items.length;
  items[next].focus();
}

function focusFirstMenuItem() {
  requestAnimationFrame(() => curriculumMenu?.querySelector(".ctx-item:not(:disabled)")?.focus());
}

function placeCurriculumMenu(x, y) {
  const menu = curriculumMenu;
  menu.classList.remove("hidden");
  menu.style.left = "0px";
  menu.style.top = "0px";
  const pad = 8;
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(Math.max(pad, x), window.innerWidth - width - pad)}px`;
  menu.style.top = `${Math.min(Math.max(pad, y), window.innerHeight - height - pad)}px`;
}

function rerender(render) {
  const left = curriculumMenu.style.left;
  const top = curriculumMenu.style.top;
  render();
  placeCurriculumMenu(parseFloat(left) || 0, parseFloat(top) || 0);
}

function runMenuAction(item) {
  const action = item.dataset.menuAction;
  const group = menuGroup;
  const lesson = menuLesson;
  const fromModal = inModal(menuOpener);
  if (action === "move-menu") {
    rerender(renderMoveMenu);
    focusFirstMenuItem();
    return;
  }
  if (action === "rename-menu") {
    rerender(renderRenameMenu);
    return;
  }
  if (action === "back") {
    rerender(lesson ? renderLessonMenu : renderGroupMenu);
    focusFirstMenuItem();
    return;
  }
  hideCurriculumMenu({ restoreFocus: action === "status" || action === "group-status" });
  if (action === "start") {
    openLesson(group, lesson, fromModal);
  } else if (action === "edit") {
    closeCurriculumModal();
    document.dispatchEvent(new CustomEvent("practice-edit-lesson", { detail: { group, lesson } }));
  } else if (action === "add-here") {
    closeCurriculumModal();
    document.dispatchEvent(new CustomEvent("practice-add-lesson", { detail: { group } }));
  } else if (action === "status") {
    if (item.dataset.status === lessonStatus(currentMenuLesson())) return;
    runCurriculum(() =>
      putCurriculum(`${lessonUrl(group, lesson)}/status`, { status: item.dataset.status }),
    );
  } else if (action === "group-status") {
    runCurriculum(() =>
      putCurriculum(`/api/practice/groups/${encodeURIComponent(group)}/status`, { status: item.dataset.status }),
    );
  } else if (action === "move") {
    runCurriculum(() => moveLesson(group, lesson, item.dataset.target || ""));
  } else if (action === "delete") {
    runCurriculum(() => deleteLesson(group, lesson));
  } else if (action === "delete-group") {
    runCurriculum(() => deleteGroup(group));
  }
}

function ensureCurriculumMenu() {
  if (curriculumMenu) return;
  curriculumMenu = document.createElement("div");
  curriculumMenu.id = "curriculumLessonMenu";
  curriculumMenu.className = "ctx-menu hidden";
  curriculumMenu.setAttribute("role", "menu");
  document.body.appendChild(curriculumMenu);
  curriculumMenu.addEventListener("click", (event) => {
    const item = event.target.closest("[data-menu-action]");
    if (item && !item.disabled) runMenuAction(item);
  });
  curriculumMenu.addEventListener("contextmenu", (event) => event.preventDefault());
  curriculumMenu.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      hideCurriculumMenu({ restoreFocus: true });
      return;
    }
    if (event.target.tagName === "INPUT") return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusMenuItem(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const items = menuItems();
      items[event.key === "Home" ? 0 : items.length - 1]?.focus();
    } else if (event.key === "Tab") {
      event.preventDefault();
      hideCurriculumMenu({ restoreFocus: true });
    }
  });
  document.addEventListener("pointerdown", (event) => {
    if (!curriculumMenu || curriculumMenu.contains(event.target) || menuOpener?.contains(event.target)) return;
    hideCurriculumMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented && !curriculumMenu.classList.contains("hidden")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      hideCurriculumMenu({ restoreFocus: true });
    }
  }, true);
  window.addEventListener("blur", () => hideCurriculumMenu());
  window.addEventListener("resize", () => hideCurriculumMenu());
}

function openCurriculumMenu(target, opener, point) {
  ensureCurriculumMenu();
  hideCurriculumMenu();
  menuGroup = target.dataset.ctxGroup || "";
  menuLesson = target.dataset.ctxLesson || "";
  menuOpener = opener;
  if (opener?.dataset?.ctxMore) opener.setAttribute("aria-expanded", "true");
  if (menuLesson) renderLessonMenu();
  else renderGroupMenu();
  let { x, y } = point || {};
  if (!point) {
    const rect = opener.getBoundingClientRect();
    x = rect.left;
    y = rect.bottom + 2;
  }
  placeCurriculumMenu(x, y);
  focusFirstMenuItem();
}

function menuTarget(el) {
  return el?.closest?.("[data-ctx-lesson], [data-ctx-group-menu]") || null;
}

export function onCurriculumContext(event) {
  const target = menuTarget(event.target);
  if (!target) return;
  event.preventDefault();
  // The keyboard menu key reports no pointer: anchor the menu to the row.
  const keyboard = event.button !== 2 && event.clientX === 0 && event.clientY === 0;
  const opener = event.target.closest("button, [tabindex]") || target;
  openCurriculumMenu(target, opener, keyboard ? null : { x: event.clientX, y: event.clientY });
}

// Capture: the ⋯ button sits inside rows that start a lesson on click.
export function onCurriculumMore(event) {
  const more = event.target.closest("[data-ctx-more]");
  if (!more) return;
  const target = menuTarget(more);
  if (!target) return;
  event.preventDefault();
  event.stopPropagation();
  if (menuOpener === more && !curriculumMenu?.classList.contains("hidden")) {
    hideCurriculumMenu();
    return;
  }
  openCurriculumMenu(target, more, null);
}
