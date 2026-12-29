import { renderIcons } from "../core/ui.js";
import { setLessonCatalog } from "./lesson-nav.js";
import { setLapwingDrillHandler } from "../shell/lapwing-book-view.js";
import {
  curriculum,
  setCurriculumRepaint,
  libraryHasLesson,
  closeCurriculumModal,
  refreshPracticeCurriculum,
} from "./curriculum/store.js";
import {
  setLapwingHooks,
  lapwingDrill,
  getLapwingChapters,
  paintLapwing,
  renderLapwingTOC,
  syncLapwingDrill,
  openLapwingDrill,
  onLapwingClick,
} from "./curriculum/lapwing-toc.js";
import {
  paintSidebarLibrary,
  paintModalLibrary,
  paintTOC,
  onLibraryClick,
  onLibraryDoubleClick,
} from "./curriculum/library-view.js";
import { paintSidebarArrange, paintModalArrange, onArrangeClick } from "./curriculum/arrange-view.js";
import { paintSidebarManage, paintModalManage, onManageClick } from "./curriculum/manage-view.js";
import { onCurriculumContext, onCurriculumMore } from "./curriculum/context-menu.js";

export { libraryHasLesson, closeCurriculumModal };

function paintAll() {
  paintSidebarLibrary();
  paintModalLibrary();
  paintTOC();
  paintSidebarArrange();
  paintModalArrange();
  paintSidebarManage();
  paintModalManage();
  const chapters = getLapwingChapters();
  if (chapters) paintLapwing(chapters);
  renderIcons();
}

export async function renderPracticeLibrary() {
  return refreshPracticeCurriculum();
}

function showCurriculumTab(name) {
  if (!["library", "arrange", "manage", "lapwing"].includes(name)) return;
  if (name === "lapwing" && !lapwingDrill()) name = "library";
  curriculum.activeTab = name;
  [
    ["library", "curriculumViewLibrary", "modalViewLibrary", "tabPracticeLibrary"],
    ["arrange", "curriculumViewArrange", "modalViewArrange", "tabPracticeArrange"],
    ["manage", "curriculumViewManage", "modalViewManage", "tabPracticeManage"],
    ["lapwing", "curriculumViewLapwing", "modalViewLapwing", "tabPracticeLapwing"],
  ].forEach(([key, sideId, modalId, tabId]) => {
    const on = key === name;
    document.getElementById(sideId)?.classList.toggle("hidden", !on);
    document.getElementById(modalId)?.classList.toggle("hidden", !on);
    document.getElementById(tabId)?.classList.toggle("active", on);
  });
  document.querySelectorAll("#curriculumModal .modal-tab").forEach((button) => {
    button.classList.toggle("active", button.dataset.tab === name);
  });
  if (name === "lapwing") renderLapwingTOC();
}

export function openCurriculumModal() {
  const modal = document.getElementById("curriculumModal");
  if (!modal) return;
  modal.classList.remove("hidden");
  showCurriculumTab(curriculum.activeTab);
  renderIcons();
}

export function toggleCurriculumModal() {
  const modal = document.getElementById("curriculumModal");
  if (!modal) return;
  if (modal.classList.contains("hidden")) openCurriculumModal();
  else closeCurriculumModal();
}

function closeLessonMenu() {
  document.querySelectorAll(".menubar-item.open").forEach((el) => {
    el.classList.remove("open");
    el.querySelector("[aria-expanded]")?.setAttribute("aria-expanded", "false");
  });
  document.getElementById("settingsMenuTrigger")?.classList.remove("open");
}

function wireCurriculum() {
  setCurriculumRepaint(paintAll);
  setLapwingHooks({
    repaintLibrary: () => {
      paintSidebarLibrary();
      paintModalLibrary();
    },
    showTab: showCurriculumTab,
  });
  document.getElementById("tabPracticeLibrary")?.addEventListener("click", () => showCurriculumTab("library"));
  document.getElementById("tabPracticeArrange")?.addEventListener("click", () => showCurriculumTab("arrange"));
  document.getElementById("tabPracticeManage")?.addEventListener("click", () => showCurriculumTab("manage"));
  document.getElementById("tabPracticeLapwing")?.addEventListener("click", () => showCurriculumTab("lapwing"));
  setLapwingDrillHandler((target) => openLapwingDrill(target).catch((err) => console.error(err)));
  document.getElementById("curriculumExpandBtn")?.addEventListener("click", openCurriculumModal);
  document.getElementById("curriculumModalCloseBtn")?.addEventListener("click", closeCurriculumModal);
  document.getElementById("menuCurriculumManager")?.addEventListener("click", () => {
    closeLessonMenu();
    openCurriculumModal();
  });
  document.querySelectorAll("#curriculumModal .modal-tab").forEach((button) => {
    button.addEventListener("click", () => showCurriculumTab(button.dataset.tab || "library"));
  });
  document.getElementById("curriculumViewLibrary")?.addEventListener("click", onLibraryClick);
  document.getElementById("modalViewLibrary")?.addEventListener("click", onLibraryClick);
  document.getElementById("curriculumViewLibrary")?.addEventListener("dblclick", onLibraryDoubleClick);
  document.getElementById("modalViewLibrary")?.addEventListener("dblclick", onLibraryDoubleClick);
  document.getElementById("curriculumViewArrange")?.addEventListener("click", onArrangeClick);
  document.getElementById("modalViewArrange")?.addEventListener("click", onArrangeClick);
  document.getElementById("curriculumViewManage")?.addEventListener("click", onManageClick);
  document.getElementById("modalViewManage")?.addEventListener("click", onManageClick);
  ["libraryPanel", "curriculumModal"].forEach((id) => {
    const host = document.getElementById(id);
    host?.addEventListener("contextmenu", onCurriculumContext);
    host?.addEventListener("click", onCurriculumMore, true);
  });
  document.getElementById("curriculumViewLapwing")?.addEventListener("click", onLapwingClick);
  document.getElementById("modalViewLapwing")?.addEventListener("click", onLapwingClick);
  setLessonCatalog(() => curriculum.groupsData);
  document.addEventListener("steno-theory-changed", syncLapwingDrill);
  document.addEventListener("lapwing-book-place-change", () => {
    paintSidebarLibrary();
    paintModalLibrary();
    const chapters = getLapwingChapters();
    if (chapters) paintLapwing(chapters);
  });
  syncLapwingDrill();
  showCurriculumTab(curriculum.activeTab);
}

wireCurriculum();

document.addEventListener("practice-groups-change", () => {
  refreshPracticeCurriculum();
  if (lapwingDrill() && (curriculum.activeTab === "lapwing" || getLapwingChapters())) {
    renderLapwingTOC();
  }
});
document.addEventListener("practice-lesson-change", () => {
  paintAll();
});
