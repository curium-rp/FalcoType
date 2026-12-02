import { state } from "../../core/state.js";
import { openLapwingBook, openLapwingChapter, lapwingBookPlace, isLapwingBookPinned } from "../../shell/lapwing-book-view.js";
import {
  curriculum,
  lessonName,
  inListRecords,
  isCurrent,
  closeCurriculumModal,
  openLesson,
  emptyNote,
  groupTarget,
  moreButton,
  lessonRow,
  lessonButton,
} from "./store.js";
import { lapwingDrill, lapwingChapterOf, getLapwingChapters, renderLapwingTOC } from "./lapwing-toc.js";

// The Lapwing book pinned on top of the Library (Lapwing theory, switch on):
// the chapter last read, no reading progress. A click opens it at its place.
const BOOK_ICON = `<svg class="library-book-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z"/></svg>`;

function pinnedBook(closeModal) {
  if (!lapwingDrill() || !isLapwingBookPinned()) return null;
  const place = lapwingBookPlace();
  const button = document.createElement("button");
  button.type = "button";
  button.className = "library-book";
  button.dataset.openLapwingBook = "1";
  button.dataset.closeModal = closeModal ? "1" : "";
  button.title = place ? "Open the book where you left it" : "Start the book";
  button.innerHTML = `${BOOK_ICON}<span class="library-book-text"><span class="library-book-title">Lapwing for Beginners</span><span class="library-book-place"></span></span>`;
  button.querySelector(".library-book-place").textContent = place ? place.label || "Lapwing book" : "Start reading";
  return button;
}

// A Library group imported from a Lapwing chapter opens that chapter in the
// book on a double-click of its header (Lapwing theory only): no button, the
// header stays the group's label. The catalog says which groups are chapters;
// once it is loaded the header carries the hint.
function bookChapterHint(header, groupName) {
  const chapter = lapwingChapterOf(groupName);
  if (chapter) header.title = `Double-click to read Chapter ${chapter.chapter_num} in the book`;
}

export async function onLibraryDoubleClick(event) {
  const header = event.target.closest("[data-ctx-group-menu]");
  if (!header || event.target.closest("[data-ctx-more]") || !lapwingDrill()) return;
  const host = event.currentTarget;
  if (!getLapwingChapters()) await renderLapwingTOC();
  const chapter = lapwingChapterOf(header.dataset.ctxGroup);
  if (!chapter) return;
  if (host.id === "modalViewLibrary") closeCurriculumModal();
  openLapwingChapter(chapter.chapter_num);
}

export function onLibraryClick(event) {
  const book = event.target.closest("[data-open-lapwing-book]");
  if (book) {
    if (book.dataset.closeModal === "1") closeCurriculumModal();
    openLapwingBook();
    return;
  }
  const row = event.target.closest("[data-open-lesson]");
  if (!row) return;
  openLesson(row.dataset.group, row.dataset.openLesson, row.dataset.closeModal === "1");
}

export function paintSidebarLibrary() {
  const host = document.getElementById("curriculumViewLibrary");
  if (!host) return;
  const book = pinnedBook(false);
  if (curriculum.loadFailed) {
    emptyNote(host, "Failed to load lessons.", true);
    if (book) host.prepend(book);
    return;
  }
  const groups = curriculum.groupsData.filter((group) => inListRecords(group).length);
  if (!groups.length) {
    emptyNote(host, "No lessons in the daily list. Use Lesson, then Add a lesson, then Save to group.");
    if (book) host.prepend(book);
    return;
  }
  host.innerHTML = "";
  if (book) host.appendChild(book);
  groups.forEach((group) => {
    const block = document.createElement("div");
    block.className = "practice-lib-block space-y-1";
    const header = document.createElement("div");
    const on = state.practiceGroup === group.name;
    header.className = `select-none p-3 rounded-xl border transition-all ${
      on
        ? "bg-blue-600/10 border-blue-600/50 text-blue-400"
        : "bg-zinc-900/50 border-zinc-800 text-zinc-300"
    }`;
    header.classList.add("curriculum-row");
    groupTarget(header, group.name);
    bookChapterHint(header, group.name);
    const title = document.createElement("p");
    title.className = "text-xs font-bold leading-tight truncate pr-6";
    title.textContent = group.name;
    header.append(title, moreButton(group.name));
    block.appendChild(header);
    inListRecords(group).forEach((lesson) => {
      const button = lessonButton(group.name, lesson, false);
      button.className = `block w-full text-left select-none p-2.5 pr-8 rounded-lg cursor-pointer border transition-all text-xs ${
        isCurrent(group.name, lessonName(lesson))
          ? "bg-blue-600/10 border-blue-600/50 text-blue-400"
          : "bg-zinc-900/30 border-zinc-800 text-zinc-400"
      }`;
      block.appendChild(lessonRow(group.name, lesson, button, "ml-3"));
    });
    host.appendChild(block);
  });
}

export function paintModalLibrary() {
  const host = document.getElementById("modalViewLibrary");
  if (!host) return;
  const book = pinnedBook(true);
  if (curriculum.loadFailed) {
    emptyNote(host, "Failed to load lessons.", true);
    if (book) host.prepend(book);
    return;
  }
  const groups = curriculum.groupsData.filter((group) => inListRecords(group).length);
  if (!groups.length) {
    emptyNote(host, "No lessons in the daily list.");
    if (book) host.prepend(book);
    return;
  }
  host.innerHTML = "";
  if (book) host.appendChild(book);
  const grid = document.createElement("div");
  grid.className = "curriculum-grid";
  groups.forEach((group) => {
    const card = document.createElement("section");
    card.className = "curriculum-card";
    const title = document.createElement("h3");
    title.className = "curriculum-row";
    groupTarget(title, group.name);
    bookChapterHint(title, group.name);
    const label = document.createElement("span");
    label.textContent = group.name;
    title.append(label, moreButton(group.name));
    card.appendChild(title);
    inListRecords(group).forEach((lesson) => {
      card.appendChild(lessonRow(group.name, lesson, lessonButton(group.name, lesson, true)));
    });
    grid.appendChild(card);
  });
  host.appendChild(grid);
}

export function paintTOC() {
  const tocList = document.getElementById("tocList");
  if (!tocList) return;
  tocList.innerHTML = "";
  if (curriculum.loadFailed) {
    tocList.innerHTML = '<div class="p-4 text-xs text-red-500 italic">Failed to load lessons.</div>';
    return;
  }
  const groups = curriculum.groupsData.filter((group) => inListRecords(group).length);
  if (!groups.length) {
    tocList.innerHTML =
      '<div class="p-4 text-xs text-zinc-500 italic">No lessons in the daily list. Use Lesson, then Add a lesson, then Save to group.</div>';
    return;
  }
  groups.forEach((group) => {
    const header = document.createElement("div");
    header.className = "py-2 px-2 text-sm font-bold text-zinc-200";
    header.textContent = group.name;
    tocList.appendChild(header);
    inListRecords(group).forEach((lesson) => {
      const name = lessonName(lesson);
      const row = document.createElement("div");
      row.dataset.action = "apply-lesson";
      row.dataset.group = group.name;
      row.dataset.lesson = name;
      row.className = `cursor-pointer py-2 px-2 ml-2 text-sm transition-colors border-l-2 ${
        isCurrent(group.name, name)
          ? "bg-blue-600/20 border-blue-500 text-blue-400"
          : "border-transparent text-zinc-400 hover:bg-zinc-800"
      }`;
      row.textContent = name;
      row.addEventListener("click", () => {
        document.getElementById("tocModal")?.classList.add("hidden");
        openLesson(group.name, name, false);
      });
      tocList.appendChild(row);
    });
  });
}
