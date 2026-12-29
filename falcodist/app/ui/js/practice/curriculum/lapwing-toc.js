import { fetchJSON } from "../../core/api.js";
import { showToast } from "../../core/ui.js";
import { getTheory } from "../../steno-app/steno-engine.js";
import { closeLapwingBook, isLapwingBookPinned, setLapwingBookPinned, showLapwingBookReturn } from "../../shell/lapwing-book-view.js";
import {
  curriculum,
  records,
  inListRecords,
  lessonName,
  lessonStatus,
  lessonUrl,
  openLesson,
  putCurriculum,
  refreshPracticeCurriculum,
} from "./store.js";
import { showLapwingDialog } from "./lapwing-dialog.js";

let lapwingChapters = null;
let lapwingBusy = false;
let lapwingDrillOpening = false;
let lapwingCatalogToken = 0;
const lapwingOpen = new Map();

let lapwingHooks = { repaintLibrary: () => {}, showTab: () => {} };
export function setLapwingHooks(hooks) {
  lapwingHooks = hooks || {};
}

// The Lapwing drill only exists for the Lapwing theory, Standard or Modify.
export const lapwingDrill = () => getTheory() === "lapwing";
export const getLapwingChapters = () => lapwingChapters;

export function lapwingChapterOf(groupName) {
  return lapwingDrill() ? (lapwingChapters || []).find((chapter) => chapter.group_name === groupName) || null : null;
}

function lapwingCount(value) {
  const count = Number(value || 0);
  return Number.isFinite(count) ? count.toLocaleString("en-US") : "0";
}

function lapwingDrills(chapter) {
  return [...(chapter?.drills || [])].sort(
    (a, b) => Number(a?.position || 0) - Number(b?.position || 0),
  );
}

function lapwingIsOpen(chapter) {
  const key = String(chapter?.chapter_num);
  if (lapwingOpen.has(key)) return lapwingOpen.get(key);
  return !!chapter?.is_loaded;
}

function lapwingSavedNames(chapter) {
  const group = curriculum.groupsData.find((item) => item.name === chapter?.group_name);
  return new Set(records(group).map(lessonName));
}

function firstPracticeLesson(chapter) {
  const drills = lapwingDrills(chapter);
  const saved = lapwingSavedNames(chapter);
  if (saved.size) {
    const match = drills.find((drill) => saved.has(drill.name));
    if (match?.name) return match.name;
    const group = curriculum.groupsData.find((item) => item.name === chapter?.group_name);
    const live = inListRecords(group);
    if (live.length) return lessonName(live[0]);
  }
  return drills[0]?.name || "";
}

// Reading and folding stay usable while an import runs.
const LAPWING_FREE_ACTIONS = new Set(["toggle", "pin-book"]);

function lapwingButton(label, className, attrs) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  Object.entries(attrs).forEach(([key, value]) => {
    button.dataset[key] = value;
  });
  if (lapwingBusy && !LAPWING_FREE_ACTIONS.has(attrs.lapwingAction)) button.disabled = true;
  return button;
}

function paintLapwingHost(host, chapters, compact) {
  if (!host) return;
  host.innerHTML = "";
  host.classList.toggle("lapwing-compact", compact);
  const wrap = document.createElement("div");
  wrap.className = "lapwing-toc";

  const drills = chapters.reduce(
    (sum, chapter) => sum + Number(chapter.lesson_count || lapwingDrills(chapter).length || 0),
    0,
  );
  const words = chapters.reduce((sum, chapter) => sum + Number(chapter.total_words || 0), 0);
  const first = chapters[0]?.chapter_num;
  const last = chapters[chapters.length - 1]?.chapter_num;

  const header = document.createElement("div");
  header.className = "lapwing-header";
  const heading = document.createElement("div");
  const title = document.createElement("h2");
  title.className = "lapwing-title";
  title.textContent = "Lapwing Theory (Beginner Curriculum)";
  const meta = document.createElement("p");
  meta.className = "lapwing-meta";
  meta.textContent = chapters.length
    ? `Chapters ${first} to ${last} · ${lapwingCount(drills)} Practice Drills · ${lapwingCount(words)} Words`
    : "No bundled Lapwing chapters found.";
  heading.append(title, meta);
  header.appendChild(heading);
  // This tab manages the drills; the book opens from the Library, where the
  // switch pins it on top.
  const pinned = isLapwingBookPinned();
  const pin = document.createElement("div");
  pin.className = "typo-switch-row lapwing-book-pin";
  pin.innerHTML = `<span class="typo-label">Lapwing book</span><button type="button" class="typo-switch" role="switch" title="Pin the book on top of the Library" data-lapwing-action="pin-book"></button>`;
  const flip = pin.querySelector(".typo-switch");
  flip.classList.toggle("on", pinned);
  flip.setAttribute("aria-checked", String(pinned));
  header.appendChild(pin);
  if (chapters.length) {
    header.appendChild(
      lapwingButton(
        lapwingBusy ? "Importing…" : "⚡ Import All Chapters",
        "lapwing-btn lapwing-btn-primary lapwing-import-all",
        { lapwingAction: "import-all" },
      ),
    );
  }
  wrap.appendChild(header);

  chapters.forEach((chapter) => {
    const loaded = !!chapter.is_loaded;
    const open = lapwingIsOpen(chapter);
    const drillsInChapter = lapwingDrills(chapter);
    const savedNames = lapwingSavedNames(chapter);
    const missingDrills = loaded
      ? drillsInChapter.filter((drill) => savedNames.size && !savedNames.has(drill.name))
      : [];
    const card = document.createElement("article");
    card.className = "lapwing-card";

    const head = document.createElement("div");
    head.className = "lapwing-card-head";

    const toggle = lapwingButton(
      "",
      "lapwing-toggle",
      { lapwingAction: "toggle", chapter: String(chapter.chapter_num) },
    );
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    const chevron = document.createElement("span");
    chevron.className = "lapwing-chevron";
    chevron.textContent = open ? "▼" : "▶";
    const name = document.createElement("span");
    name.className = "lapwing-card-title";
    name.textContent = chapter.title || chapter.group_name || `Chapter ${chapter.chapter_num}`;
    toggle.append(chevron, name);

    const status = document.createElement("span");
    status.className = `lapwing-status ${loaded ? "is-loaded" : "is-demand"}`;
    status.textContent = loaded ? "● Imported" : "○ On Demand";

    const actions = document.createElement("div");
    actions.className = "lapwing-actions";
    if (loaded) {
      const firstLesson = firstPracticeLesson(chapter);
      if (chapter.group_name && firstLesson) {
        actions.appendChild(
          lapwingButton("Open Practice ▶", "lapwing-btn lapwing-btn-primary", {
            lapwingAction: "open",
            group: chapter.group_name,
            lesson: firstLesson,
          }),
        );
      }
      actions.appendChild(
        lapwingButton("Re-import", "lapwing-btn lapwing-btn-ghost", {
          lapwingAction: "reimport",
          chapter: String(chapter.chapter_num),
        }),
      );
    } else {
      actions.appendChild(
        lapwingButton("Import Chapter", "lapwing-btn", {
          lapwingAction: "import",
          chapter: String(chapter.chapter_num),
        }),
      );
    }

    head.append(toggle, status, actions);
    card.appendChild(head);

    if (open) {
      const list = document.createElement("ul");
      list.className = "lapwing-drills";
      drillsInChapter.forEach((drill, index) => {
        const item = document.createElement("li");
        item.className = "lapwing-drill";
        const branch = document.createElement("span");
        branch.className = "lapwing-branch";
        branch.textContent = index === drillsInChapter.length - 1 ? "└──" : "├──";
        const label = document.createElement("span");
        const count = Number(drill.word_count || 0);
        label.textContent = `${index + 1}. ${drill.name || "Lesson"} `;
        const countEl = document.createElement("span");
        countEl.className = "lapwing-drill-count";
        const unsaved = missingDrills.some((missing) => missing.name === drill.name);
        countEl.textContent = `(${lapwingCount(count)} word${count === 1 ? "" : "s"})${unsaved ? " · not saved" : ""}`;
        label.appendChild(countEl);
        item.append(branch, label);
        list.appendChild(item);
      });
      card.appendChild(list);
      if (missingDrills.length) {
        const note = document.createElement("div");
        note.className = "lapwing-summary";
        note.textContent = `${missingDrills.length} bundled drill${missingDrills.length === 1 ? "" : "s"} not in the saved group. Re-import to add them.`;
        card.appendChild(note);
      }
    } else {
      const drillCount = Number(chapter.lesson_count || drillsInChapter.length || 0);
      const summary = document.createElement("div");
      summary.className = "lapwing-summary";
      summary.textContent = `(${lapwingCount(drillCount)} drill${drillCount === 1 ? "" : "s"} · ${lapwingCount(chapter.total_words)} words)`;
      card.appendChild(summary);
    }

    wrap.appendChild(card);
  });

  host.appendChild(wrap);
}

export function paintLapwing(chapters) {
  paintLapwingHost(document.getElementById("curriculumViewLapwing"), chapters, true);
  paintLapwingHost(document.getElementById("modalViewLapwing"), chapters, false);
}

export async function renderLapwingTOC() {
  const token = ++lapwingCatalogToken;
  const hosts = ["curriculumViewLapwing", "modalViewLapwing"]
    .map((id) => document.getElementById(id))
    .filter(Boolean);
  if (!lapwingChapters) {
    hosts.forEach((host) => {
      host.innerHTML = "";
      const note = document.createElement("div");
      note.className = "curriculum-empty";
      note.textContent = "Loading Lapwing catalog…";
      host.appendChild(note);
    });
  }
  try {
    const data = await fetchJSON(`/api/curriculum/lapwing/catalog?t=${Date.now()}`);
    if (token !== lapwingCatalogToken) return;
    lapwingChapters = Array.isArray(data?.chapters) ? data.chapters : [];
    paintLapwing(lapwingChapters);
    lapwingHooks.repaintLibrary?.();
  } catch (err) {
    if (token !== lapwingCatalogToken) return;
    console.error(err);
    if (lapwingChapters) {
      paintLapwing(lapwingChapters);
      return;
    }
    hosts.forEach((host) => {
      host.innerHTML = "";
      const note = document.createElement("div");
      note.className = "curriculum-empty";
      note.textContent = err?.message || "Could not load the Lapwing catalog.";
      host.appendChild(note);
    });
  }
}

export function syncLapwingDrill() {
  const show = lapwingDrill();
  for (const id of ["tabPracticeLapwing", "modalTabLapwing"]) {
    const tab = document.getElementById(id);
    if (tab) tab.hidden = !show;
  }
  if (!show && curriculum.activeTab === "lapwing") lapwingHooks.showTab?.("library");
  // The catalog marks which Library groups are book chapters (their headers'
  // double-click); it then repaints the Library itself.
  if (show && !lapwingChapters) renderLapwingTOC();
  lapwingHooks.repaintLibrary?.();
}

function findSavedLesson(chapter, drillName) {
  const group = curriculum.groupsData.find((item) => item.name === chapter?.group_name);
  return records(group).find((item) => lessonName(item) === drillName) || null;
}

async function runLapwingImport(chapterNum, overwrite, { resetStatus = false } = {}) {
  if (lapwingBusy) return;
  lapwingBusy = true;
  if (lapwingChapters) paintLapwing(lapwingChapters);
  try {
    if (chapterNum == null) {
      const data = await fetchJSON("/api/curriculum/lapwing/load-all", {
        method: "POST",
        body: JSON.stringify({ overwrite: false }),
      });
      const imported = data?.result?.chapters || [];
      const created = imported.filter((chapter) => chapter.status === "created").length;
      const existed = imported.filter((chapter) => chapter.status === "exists").length;
      if (!created && existed) showToast("All Lapwing chapters are already imported", "success");
      else showToast(`Imported ${created} Lapwing chapter${created === 1 ? "" : "s"}`, "success");
    } else {
      const data = await fetchJSON("/api/curriculum/lapwing/load", {
        method: "POST",
        body: JSON.stringify({
          chapter: chapterNum,
          overwrite: !!overwrite,
          reset_status: !!resetStatus,
        }),
      });
      const name = data?.result?.group_name || `Chapter ${chapterNum}`;
      lapwingOpen.set(String(chapterNum), true);
      showToast(
        data?.result?.status === "exists" ? `${name} is already imported` : `Imported ${name}`,
        "success",
      );
    }
  } catch (err) {
    console.error(err);
    showToast(err?.message || "Could not import Lapwing", "error");
  } finally {
    try {
      await Promise.all([refreshPracticeCurriculum(), renderLapwingTOC()]);
    } finally {
      lapwingBusy = false;
      if (lapwingChapters) paintLapwing(lapwingChapters);
    }
  }
}

// A drill link in the book (practice/9-right-v.txt): its file names the drill
// in lapwing.sqlite. Import the chapter if needed, handle plan/finished status,
// then open that lesson.
function findLapwingDrill(file) {
  for (const chapter of lapwingChapters || []) {
    const drill = lapwingDrills(chapter).find((item) => item.file === file);
    if (drill) return { chapter, drill };
  }
  return null;
}

async function moveDrillToInList(groupName, drillName) {
  await putCurriculum(`${lessonUrl(groupName, drillName)}/status`, { status: "in_list" });
  await refreshPracticeCurriculum();
}

export async function openLapwingDrill({ file, page, section, label }) {
  if (lapwingDrillOpening) return;
  lapwingDrillOpening = true;
  try {
    if (!lapwingChapters) await renderLapwingTOC();
    if (!curriculum.groupsData.length && !curriculum.loadFailed) await refreshPracticeCurriculum();
    let hit = findLapwingDrill(file);
    if (!hit) {
      showToast("This drill is not in FalcoType's Lapwing curriculum", "error");
      return;
    }
    const hasGroup = curriculum.groupsData.some((item) => item.name === hit.chapter.group_name);
    if (!hit.chapter.is_loaded || !hasGroup) {
      if (lapwingBusy) {
        showToast("A Lapwing import is running. Try again in a moment.");
        return;
      }
      await runLapwingImport(hit.chapter.chapter_num, false);
      hit = findLapwingDrill(file);
      if (!hit?.chapter.is_loaded) return;
    }

    let savedLesson = findSavedLesson(hit.chapter, hit.drill.name);
    if (!savedLesson) {
      const choice = await showLapwingDialog({
        title: "Drill missing from group",
        badge: "Lapwing Import",
        badgeTone: "warn",
        highlight: `${hit.chapter.group_name} · ${hit.drill.name}`,
        message: "This drill is not currently in your saved group. Re-import the chapter to restore it and start practicing?",
        actions: [
          { id: "cancel", label: "Cancel", variant: "ghost" },
          { id: "reimport", label: "Re-import & Practice", variant: "primary" },
        ],
      });
      if (choice !== "reimport") return;
      if (lapwingBusy) {
        showToast("A Lapwing import is running. Try again in a moment.");
        return;
      }
      await runLapwingImport(hit.chapter.chapter_num, true, { resetStatus: false });
      hit = findLapwingDrill(file);
      savedLesson = hit ? findSavedLesson(hit.chapter, hit.drill.name) : null;
      if (!savedLesson) return;
    }

    const status = lessonStatus(savedLesson);
    if (status === "plan") {
      try {
        await moveDrillToInList(hit.chapter.group_name, hit.drill.name);
        showToast(`Moved "${hit.drill.name}" to In List`, "success");
      } catch (err) {
        console.error(err);
        showToast(err?.message || "Could not update lesson status", "error");
        return;
      }
    } else if (status === "finished") {
      const choice = await showLapwingDialog({
        title: "Drill is marked Finished",
        badge: "Finished",
        badgeTone: "finished",
        highlight: `${hit.chapter.group_name} · ${hit.drill.name}`,
        message: "Do you want to move this drill back to In List before practicing, or just practice it while keeping it Finished?",
        actions: [
          { id: "cancel", label: "Cancel", variant: "ghost" },
          { id: "practice", label: "Just Practice", variant: "default" },
          { id: "in_list", label: "Move to In List & Practice", variant: "primary" },
        ],
      });
      if (!choice || choice === "cancel") return;
      if (choice === "in_list") {
        try {
          await moveDrillToInList(hit.chapter.group_name, hit.drill.name);
          showToast(`Moved "${hit.drill.name}" to In List`, "success");
        } catch (err) {
          console.error(err);
          showToast(err?.message || "Could not update lesson status", "error");
          return;
        }
      }
    }

    closeLapwingBook();
    showLapwingBookReturn({ group: hit.chapter.group_name, lesson: hit.drill.name, page, section, label });
    openLesson(hit.chapter.group_name, hit.drill.name, true, { fromBook: true });
  } finally {
    lapwingDrillOpening = false;
  }
}

async function promptReimport(chapterNum) {
  const chapter = (lapwingChapters || []).find((item) => Number(item.chapter_num) === chapterNum);
  const label = chapter?.title || `Chapter ${chapterNum}`;
  const choice = await showLapwingDialog({
    title: "Re-import Lapwing chapter?",
    badge: "Lapwing Import",
    highlight: label,
    message: "Refreshes drills, strokes, and book order from the Lapwing curriculum. Your History stays.",
    actions: [
      { id: "cancel", label: "Cancel", variant: "ghost" },
      { id: "reset", label: "Re-import & Reset to In List", variant: "default" },
      { id: "keep", label: "Re-import (Keep Status)", variant: "primary" },
    ],
  });
  if (choice === "keep") await runLapwingImport(chapterNum, true, { resetStatus: false });
  else if (choice === "reset") await runLapwingImport(chapterNum, true, { resetStatus: true });
}

export function onLapwingClick(event) {
  const button = event.target.closest("[data-lapwing-action]");
  if (!button) return;
  const action = button.dataset.lapwingAction;
  if (action === "toggle") {
    const key = String(button.dataset.chapter || "");
    const chapter = (lapwingChapters || []).find((item) => String(item.chapter_num) === key);
    lapwingOpen.set(key, chapter ? !lapwingIsOpen(chapter) : true);
    if (lapwingChapters) paintLapwing(lapwingChapters);
    return;
  }
  if (action === "pin-book") {
    setLapwingBookPinned(!isLapwingBookPinned());
    return;
  }
  if (button.disabled || lapwingBusy) return;
  if (action === "import-all") {
    runLapwingImport(null, false);
    return;
  }
  if (action === "import" || action === "reimport") {
    const chapterNum = Number(button.dataset.chapter);
    if (!Number.isFinite(chapterNum)) return;
    if (action === "reimport") {
      promptReimport(chapterNum).catch((err) => console.error(err));
      return;
    }
    runLapwingImport(chapterNum, false);
    return;
  }
  if (action === "open") {
    openLesson(button.dataset.group || "", button.dataset.lesson || "", true);
  }
}
