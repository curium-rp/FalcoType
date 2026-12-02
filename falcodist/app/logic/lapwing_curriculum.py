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

from ..config import practice_dir

BUNDLE_PATH = Path(__file__).resolve().parent.parent / "curriculum" / "lapwing.sqlite"

_UNSAFE = '<>:"/\\|?*'
_RESERVED = {
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
}


def safe_stem(name: str) -> str:
    text = str(name or "").strip()
    cleaned = []
    for ch in text:
        if ch in _UNSAFE or ord(ch) < 32:
            cleaned.append("_")
        else:
            cleaned.append(ch)
    stem = "".join(cleaned).rstrip(" .")
    if not stem:
        stem = "unnamed_group"
    head = stem.split(".")[0].upper()
    if head in _RESERVED:
        stem = f"_{stem}"
    return stem[:120]


def _bundle() -> sqlite3.Connection:
    return sqlite3.connect(f"file:{BUNDLE_PATH.as_posix()}?mode=ro", uri=True)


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


def find_chapter_in_manifest(identifier: Any) -> Optional[Dict[str, Any]]:
    manifest = get_lapwing_manifest()
    target_str = str(identifier or "").strip().lower()
    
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


def drill_strokes(chapter_num: int, position: int) -> Dict[str, str]:
    """One drill's word -> outline map, in drill order (a repeated word keeps its last outline)."""
    with closing(_bundle()) as conn:
        return dict(conn.execute("SELECT word, outline FROM words WHERE chapter_num = ? AND drill = ? ORDER BY row", (chapter_num, position)))


def _ensure_schema(conn: sqlite3.Connection) -> None:
    conn.execute("CREATE TABLE IF NOT EXISTS groups (name TEXT NOT NULL)")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS lessons (
            position INTEGER NOT NULL,
            name TEXT NOT NULL UNIQUE,
            strokes TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'in_list'
        )
        """
    )


def _order_path() -> Path:
    return practice_dir / "groups_order.json"


def _load_group_order() -> List[str]:
    path = _order_path()
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_group_order(names: List[str]) -> None:
    practice_dir.mkdir(parents=True, exist_ok=True)
    _order_path().write_text(
        json.dumps(names, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def load_chapter_to_sqlite(identifier: Any, overwrite: bool = False) -> Dict[str, Any]:
    chapter = find_chapter_in_manifest(identifier)
    if not chapter:
        raise ValueError(f"Chapter '{identifier}' not found in Lapwing manifest")
    
    group_name = chapter["group_name"]
    db_stem = safe_stem(group_name)
    db_path = practice_dir / f"{db_stem}.db"
    practice_dir.mkdir(parents=True, exist_ok=True)
    
    if db_path.is_file() and not overwrite:
        # Already materialized
        return {
            "status": "exists",
            "group_name": group_name,
            "db_path": str(db_path),
            "chapter_num": chapter["chapter_num"],
        }
    
    drills = chapter.get("drills", [])
    total_words = 0
    lessons_written = 0
    
    with closing(sqlite3.connect(db_path)) as conn, conn:
        _ensure_schema(conn)
        
        row = conn.execute("SELECT name FROM groups LIMIT 1").fetchone()
        if not row:
            conn.execute("INSERT INTO groups (name) VALUES (?)", (group_name,))
        else:
            conn.execute("UPDATE groups SET name = ?", (group_name,))
            
        for drill in drills:
            pos = drill.get("position", lessons_written)
            name = drill.get("name", f"Lesson {pos + 1}")
            strokes = drill_strokes(chapter["chapter_num"], pos)
            total_words += len(strokes)
            strokes_json = json.dumps(strokes, ensure_ascii=False)
            
            conn.execute(
                """
                INSERT INTO lessons (position, name, strokes, status)
                VALUES (?, ?, ?, 'in_list')
                ON CONFLICT(name) DO UPDATE SET
                    position = excluded.position,
                    strokes = excluded.strokes,
                    status = excluded.status
                """,
                (pos, name, strokes_json),
            )
            lessons_written += 1
            
    # Keep group in order list
    current_order = _load_group_order()
    if group_name not in current_order:
        current_order.append(group_name)
        _save_group_order(current_order)
        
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
