"""On-demand loader for the bundled Lapwing drill curriculum.

The drills ship as one read-only SQLite file, app/curriculum/lapwing.sqlite
(code/build_lapwing_curriculum.py). Loading a chapter copies it into the user's
practice group database.
"""

import json
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any, Dict, List, Optional
from uuid import uuid4

from ..config import practice_dir
from .practice_group_store import connect_group, insert_ordered_group, safe_stem

BUNDLE_PATH = Path(__file__).resolve().parent.parent / "curriculum" / "lapwing.sqlite"


def _bundle() -> sqlite3.Connection:
    return sqlite3.connect(f"{BUNDLE_PATH.resolve().as_uri()}?mode=ro", uri=True)


def get_lapwing_manifest() -> Dict[str, Any]:
    """Chapters (practice groups) and their drills, in curriculum order."""
    if not BUNDLE_PATH.is_file():
        return {"chapters": []}
    try:
        with closing(_bundle()) as conn:
            meta = dict(conn.execute("SELECT key, value FROM meta"))
            counts = {(num, drill): n for num, drill, n in conn.execute("SELECT chapter_num, drill, COUNT(*) FROM words GROUP BY chapter_num, drill")}
            drills: Dict[int, List[Dict[str, Any]]] = {}
            for num, position, name, file in conn.execute("SELECT chapter_num, position, name, file FROM drills ORDER BY chapter_num, position"):
                drills.setdefault(num, []).append({"position": position, "name": name, "file": file,
                                                   "word_count": counts.get((num, position), 0)})
            chapters = [{"chapter_num": num, "group_name": group, "title": title, "lesson_count": len(drills.get(num, [])),
                         "total_words": sum(d["word_count"] for d in drills.get(num, [])), "drills": drills.get(num, [])}
                        for num, group, title in conn.execute("SELECT chapter_num, group_name, title FROM chapters ORDER BY position")]
    except sqlite3.Error as err:
        print(f"[LapwingCurriculum] Error reading {BUNDLE_PATH.name}: {err}")
        return {"chapters": []}
    return {**meta, "total_chapters": len(chapters), "total_lessons": sum(c["lesson_count"] for c in chapters),
            "total_words": sum(c["total_words"] for c in chapters), "chapters": chapters}


def get_lapwing_catalog() -> List[Dict[str, Any]]:
    manifest = get_lapwing_manifest()
    chapters = manifest.get("chapters", [])
    practice_dir.mkdir(parents=True, exist_ok=True)

    catalog = []
    for ch in chapters:
        group_name = ch["group_name"]
        db_stem = safe_stem(group_name)
        db_path = practice_dir / f"{db_stem}.db"
        is_loaded = db_path.is_file()

        catalog.append({
            "chapter_num": ch["chapter_num"],
            "title": ch["title"],
            "group_name": group_name,
            "db_stem": db_stem,
            "lesson_count": ch.get("lesson_count", len(ch.get("drills", []))),
            "total_words": ch.get("total_words", 0),
            "is_loaded": is_loaded,
            "drills": ch.get("drills", []),
        })
    return catalog


def _match_chapter(manifest: Dict[str, Any], identifier: Any) -> Optional[Dict[str, Any]]:
    target_str = str(identifier or "").strip().lower()
    if not target_str:
        return None
    for ch in manifest.get("chapters", []):
        if str(ch.get("chapter_num")) == target_str:
            return ch
        if ch.get("group_name", "").strip().lower() == target_str:
            return ch
        if ch.get("title", "").strip().lower() == target_str:
            return ch
        if safe_stem(ch.get("group_name", "")).lower() == target_str:
            return ch
    return None


def find_chapter_in_manifest(identifier: Any) -> Optional[Dict[str, Any]]:
    return _match_chapter(get_lapwing_manifest(), identifier)


def drill_strokes(chapter_num: int, position: int) -> Dict[str, str]:
    """One drill's word -> outline map, in drill order (a repeated word keeps its last outline)."""
    with closing(_bundle()) as conn:
        return dict(conn.execute("SELECT word, outline FROM words WHERE chapter_num = ? AND drill = ? ORDER BY row", (chapter_num, position)))


def load_chapter_to_sqlite(
    identifier: Any, overwrite: bool = False, reset_status: bool = False
) -> Dict[str, Any]:
    manifest = get_lapwing_manifest()
    chapter = _match_chapter(manifest, identifier)
    if not chapter:
        raise ValueError(f"Chapter '{identifier}' not found in Lapwing manifest")

    chapter_order = [ch["group_name"] for ch in manifest.get("chapters", [])]
    group_name = chapter["group_name"]
    db_stem = safe_stem(group_name)
    db_path = practice_dir / f"{db_stem}.db"
    practice_dir.mkdir(parents=True, exist_ok=True)

    if db_path.is_file() and not overwrite:
        insert_ordered_group(practice_dir, group_name, chapter_order)
        return {
            "status": "exists",
            "group_name": group_name,
            "db_path": str(db_path),
            "chapter_num": chapter["chapter_num"],
        }

    drills = chapter.get("drills", [])
    total_words = 0
    lessons_written = 0
    bundled_names = set()

    with connect_group(db_path) as conn:
        row = conn.execute("SELECT name FROM groups LIMIT 1").fetchone()
        if not row:
            conn.execute("INSERT INTO groups (name, history_id) VALUES (?, ?)", (group_name, str(uuid4())))
        else:
            conn.execute("UPDATE groups SET name = ?", (group_name,))

        for lesson_pos, drill in enumerate(drills, start=1):
            bundle_pos = drill["position"]
            name = drill.get("name", f"Lesson {lesson_pos}")
            bundled_names.add(name)
            strokes = drill_strokes(chapter["chapter_num"], bundle_pos)
            total_words += len(strokes)
            strokes_json = json.dumps(strokes, ensure_ascii=False)

            existing = conn.execute("SELECT 1 FROM lessons WHERE name = ?", (name,)).fetchone()
            if existing:
                if reset_status:
                    conn.execute(
                        "UPDATE lessons SET position = ?, strokes = ?, status = 'in_list' WHERE name = ?",
                        (lesson_pos, strokes_json, name),
                    )
                else:
                    conn.execute(
                        "UPDATE lessons SET position = ?, strokes = ? WHERE name = ?",
                        (lesson_pos, strokes_json, name),
                    )
            else:
                conn.execute(
                    "INSERT INTO lessons (position, name, strokes, status, history_id) VALUES (?, ?, ?, 'in_list', ?)",
                    (lesson_pos, name, strokes_json, str(uuid4())),
                )
            lessons_written += 1

        extra_names = [
            r[0]
            for r in conn.execute("SELECT name FROM lessons ORDER BY position, name").fetchall()
            if r[0] not in bundled_names
        ]
        for extra_pos, extra_name in enumerate(extra_names, start=len(drills) + 1):
            conn.execute("UPDATE lessons SET position = ? WHERE name = ?", (extra_pos, extra_name))

    insert_ordered_group(practice_dir, group_name, chapter_order)

    return {
        "status": "created",
        "group_name": group_name,
        "db_path": str(db_path),
        "chapter_num": chapter["chapter_num"],
        "lessons_count": lessons_written,
        "total_words": total_words,
    }


def load_all_chapters_to_sqlite(overwrite: bool = False) -> Dict[str, Any]:
    manifest = get_lapwing_manifest()
    results = []
    for ch in manifest.get("chapters", []):
        res = load_chapter_to_sqlite(ch["chapter_num"], overwrite=overwrite)
        results.append(res)
    return {
        "status": "ok",
        "total_chapters": len(results),
        "chapters": results,
    }
