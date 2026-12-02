"""One SQLite file per practice group: groups table + lessons table of word→stroke JSON."""

import json
import sqlite3
from contextlib import closing, contextmanager
from uuid import uuid4
from pathlib import Path
from typing import Any, Dict, List

from fastapi import APIRouter, HTTPException

from ..config import practice_dir

router = APIRouter()

_SYSTEM_DBS = {"practice.db", "practice_history.db"}
_SYSTEM_GROUP_NAMES = {"practice", "practice_history"}

_UNSAFE = '<>:"/\\|?*'
_RESERVED = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    "COM1",
    "COM2",
    "COM3",
    "COM4",
    "COM5",
    "COM6",
    "COM7",
    "COM8",
    "COM9",
    "LPT1",
    "LPT2",
    "LPT3",
    "LPT4",
    "LPT5",
    "LPT6",
    "LPT7",
    "LPT8",
    "LPT9",
    "PRACTICE",
    "PRACTICE_HISTORY",
}


def _is_group_file(path: Path) -> bool:
    if not path.is_file():
        return False
    name_lower = path.name.lower()
    if name_lower in _SYSTEM_DBS or path.stem.lower() in _SYSTEM_GROUP_NAMES:
        return False
    return True


def _safe_stem(name: str) -> str:
    text = str(name or "").strip()
    cleaned = []
    for ch in text:
        if ch in _UNSAFE or ord(ch) < 32:
            cleaned.append("_")
        else:
            cleaned.append(ch)
    stem = "".join(cleaned).rstrip(" .")
    if not stem or stem in {".", ".."}:
        raise HTTPException(status_code=400, detail="Name this group before saving")
    head = stem.split(".")[0].upper()
    if head in _RESERVED:
        stem = f"_{stem}"
    return stem[:120]


def _slug_path(name: str) -> Path:
    practice_dir.mkdir(parents=True, exist_ok=True)
    root = practice_dir.resolve()
    path = (practice_dir / f"{_safe_stem(name)}.db").resolve()
    if path.parent != root:
        raise HTTPException(status_code=400, detail="Invalid group name")
    return path


_STATUSES = {"in_list", "plan", "finished"}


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
    columns = [row[1] for row in conn.execute("PRAGMA table_info(lessons)").fetchall()]
    if "status" not in columns:
        conn.execute(
            "ALTER TABLE lessons ADD COLUMN status TEXT NOT NULL DEFAULT 'in_list'"
        )
    # Names are editable labels. Keep History identity across edits/reordering.
    for table in ("groups", "lessons"):
        if "history_id" not in {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN history_id TEXT")
        for row in conn.execute(f"SELECT rowid FROM {table} WHERE history_id IS NULL").fetchall():
            conn.execute(f"UPDATE {table} SET history_id=? WHERE rowid=?", (str(uuid4()), row[0]))


def _order_path() -> Path:
    return practice_dir / "groups_order.json"


def _load_group_order() -> List[str]:
    path = _order_path()
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return []
    if not isinstance(data, list):
        return []
    names: List[str] = []
    for item in data:
        text = str(item or "").strip()
        if text and text not in names and text.lower() not in _SYSTEM_GROUP_NAMES:
            names.append(text)
    return names


def _save_group_order(names: List[str]) -> None:
    practice_dir.mkdir(parents=True, exist_ok=True)
    clean_names = [n for n in names if n.lower() not in _SYSTEM_GROUP_NAMES]
    _order_path().write_text(
        json.dumps(clean_names, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def _unique_names(names: List[str]) -> List[str]:
    cleaned: List[str] = []
    for name in names:
        if name not in cleaned:
            cleaned.append(name)
    return cleaned


def _arrange_groups(found: List[Dict[str, Any]], saved: List[str]) -> List[Dict[str, Any]]:
    used = set()
    placed: List[Dict[str, Any]] = []
    for name in saved:
        for index, item in enumerate(found):
            if index in used or item["name"] != name:
                continue
            placed.append(item)
            used.add(index)
            break
    for index, item in enumerate(found):
        if index not in used:
            placed.append(item)
    return placed


def _require_status(payload: Dict[str, Any]) -> str:
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Invalid status")
    status = str(payload.get("status") or "").strip()
    if status not in _STATUSES:
        raise HTTPException(
            status_code=400,
            detail="Status must be in_list, plan, or finished",
        )
    return status


def _name_list(payload: Dict[str, Any], key: str) -> List[str]:
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Invalid order")
    raw = payload.get(key)
    if not isinstance(raw, list):
        raise HTTPException(status_code=400, detail="Invalid order")
    names: List[str] = []
    for item in raw:
        text = str(item or "").strip()
        if text and text not in names:
            names.append(text)
    return names


def _unlink_db(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except PermissionError:
        import gc

        gc.collect()
        path.unlink(missing_ok=True)


@contextmanager
def _connect(path: Path):
    with closing(sqlite3.connect(path)) as conn, conn:
        _ensure_schema(conn)
        yield conn


def _group_display_name(conn: sqlite3.Connection, fallback: str) -> str:
    row = conn.execute("SELECT name FROM groups LIMIT 1").fetchone()
    if row is None:
        conn.execute("INSERT INTO groups(name,history_id) VALUES (?,?)", (fallback, str(uuid4())))
    name = str(row[0]).strip() if row and row[0] else ""
    return name or fallback


def _read_file(path: Path) -> Dict[str, Any]:
    with _connect(path) as conn:
        name = _group_display_name(conn, path.stem)
        lessons = []
        for row in conn.execute(
            "SELECT name, position, COALESCE(status, 'in_list'), strokes FROM lessons ORDER BY position, name"
        ):
            lessons.append(
                {
                    "name": row[0],
                    "position": row[1],
                    "status": row[2] or "in_list",
                    "count": len(_parse_strokes(row[3] or "")),
                }
            )
    return {"name": name, "lessons": lessons, "path": path}


def _find_path(name: str, create: bool = False) -> Path:
    want = str(name or "").strip()
    if not want or want.lower() in _SYSTEM_GROUP_NAMES:
        raise HTTPException(status_code=400, detail="Invalid group name")
    slug = _slug_path(want)
    matches: List[Path] = []
    practice_dir.mkdir(parents=True, exist_ok=True)
    for path in sorted(practice_dir.glob("*.db")):
        if not _is_group_file(path):
            continue
        info = _read_file(path)
        if info["name"] == want or path.resolve() == slug:
            matches.append(path)
    if matches:
        return matches[0]
    if create:
        return slug
    # On-demand fallback: Check if this group exists in bundled Lapwing curriculum
    try:
        from ..logic.lapwing_curriculum import find_chapter_in_manifest, load_chapter_to_sqlite
        if find_chapter_in_manifest(want):
            load_chapter_to_sqlite(want)
            if slug.is_file():
                return slug
            for path in practice_dir.glob("*.db"):
                if _is_group_file(path) and _read_file(path)["name"] == want:
                    return path
    except Exception as err:
        print(f"[PracticeGroups] On-demand materialization note: {err}")
    raise HTTPException(status_code=404, detail="Group not found")


def _clean_strokes(payload: Dict[str, Any]) -> Dict[str, str]:
    raw = payload.get("strokes")
    strokes: Dict[str, str] = {}
    if isinstance(raw, dict):
        for key, value in raw.items():
            word = str(key or "").strip()
            if word and word not in strokes:
                strokes[word] = str(value or "").strip()
    entries = payload.get("entries")
    if isinstance(entries, list):
        for item in entries:
            if not isinstance(item, dict):
                continue
            word = str(item.get("phrase") or "").strip()
            if word and word not in strokes:
                strokes[word] = str(item.get("stroke") or "").strip()
    if not strokes:
        raise HTTPException(status_code=400, detail="Your material needs at least 1 word")
    return strokes


def _parse_strokes(raw: str) -> Dict[str, str]:
    try:
        data = json.loads(raw)
    except Exception:
        return {}
    if not isinstance(data, dict):
        return {}
    strokes: Dict[str, str] = {}
    for key, value in data.items():
        word = str(key or "").strip()
        if word and word not in strokes:
            strokes[word] = str(value or "").strip()
    return strokes


def _live_groups() -> List[Dict[str, Any]]:
    practice_dir.mkdir(parents=True, exist_ok=True)
    found: List[Dict[str, Any]] = []
    for path in sorted(practice_dir.glob("*.db")):
        if not _is_group_file(path):
            continue
        info = _read_file(path)
        if info["name"].lower() in _SYSTEM_GROUP_NAMES:
            continue
        found.append({"name": info["name"], "lessons": info["lessons"]})
    if not _order_path().is_file():
        found.sort(key=lambda item: item["name"].lower())
        return found
    return _arrange_groups(found, _load_group_order())


def _sync_group_order(groups: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    names = _unique_names([item["name"] for item in groups])
    if names != _load_group_order():
        _save_group_order(names)
    return groups


@router.get("/api/practice/groups")
def list_groups():
    groups = _sync_group_order(_live_groups())
    return {"groups": groups}


@router.put("/api/practice/groups/reorder")
def reorder_groups(payload: Dict[str, Any]):
    requested = _name_list(payload, "groups")
    groups = _sync_group_order(_arrange_groups(_live_groups(), requested))
    return {"status": "ok", "groups": [item["name"] for item in groups]}


@router.put("/api/practice/groups/{group}/lessons/reorder")
def reorder_lessons(group: str, payload: Dict[str, Any]):
    requested = _name_list(payload, "lessons")
    if not requested:
        raise HTTPException(status_code=400, detail="Invalid lesson order")
    path = _find_path(group, create=False)
    with _connect(path) as conn:
        existing = [
            row[0]
            for row in conn.execute("SELECT name FROM lessons ORDER BY position, name")
        ]
        known = set(existing)
        if any(name not in known for name in requested):
            raise HTTPException(status_code=404, detail="Lesson not found")
        ordered = requested + [name for name in existing if name not in requested]
        for position, name in enumerate(ordered, start=1):
            conn.execute(
                "UPDATE lessons SET position = ? WHERE name = ?",
                (position, name),
            )
    return {"status": "ok", "group": group, "lessons": ordered}


@router.put("/api/practice/groups/{group}/{lesson}/status")
def put_lesson_status(group: str, lesson: str, payload: Dict[str, Any]):
    status = _require_status(payload)
    path = _find_path(group, create=False)
    lesson_name = str(lesson or "").strip()
    with _connect(path) as conn:
        row = conn.execute(
            "SELECT 1 FROM lessons WHERE name = ?",
            (lesson_name,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Lesson not found")
        conn.execute(
            "UPDATE lessons SET status = ? WHERE name = ?",
            (status, lesson_name),
        )
    return {"status": "ok", "group": group, "lesson": lesson_name, "lesson_status": status}


@router.put("/api/practice/groups/{group}/status")
def put_group_status(group: str, payload: Dict[str, Any]):
    status = _require_status(payload)
    path = _find_path(group, create=False)
    with _connect(path) as conn:
        conn.execute("UPDATE lessons SET status = ?", (status,))
    return {"status": "ok", "group": group, "lesson_status": status}


@router.put("/api/practice/groups")
def put_lesson(payload: Dict[str, Any]):
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Invalid group")
    group = str(payload.get("group") or payload.get("name") or "").strip()
    lesson = str(payload.get("lesson") or "").strip().replace("/", "-").replace("\\", "-")
    if not lesson:
        raise HTTPException(status_code=400, detail="Name this lesson before saving")
    strokes = _clean_strokes(payload)
    blob = json.dumps(strokes, ensure_ascii=False)
    path = _find_path(group, create=True)
    with _connect(path) as conn:
        if conn.execute("SELECT 1 FROM groups LIMIT 1").fetchone():
            conn.execute("UPDATE groups SET name=?", (group,))
        else:
            conn.execute("INSERT INTO groups (name, history_id) VALUES (?, ?)", (group, str(uuid4())))
        existing = conn.execute(
            "SELECT position FROM lessons WHERE name = ?",
            (lesson,),
        ).fetchone()
        if existing:
            conn.execute(
                "UPDATE lessons SET strokes = ? WHERE name = ?",
                (blob, lesson),
            )
        else:
            position = conn.execute(
                "SELECT COALESCE(MAX(position), 0) + 1 FROM lessons"
            ).fetchone()[0]
            conn.execute(
                "INSERT INTO lessons (position, name, strokes, history_id) VALUES (?, ?, ?, ?)",
                (position, lesson, blob, str(uuid4())),
            )
        identity = {"source_key": conn.execute("SELECT history_id FROM lessons WHERE name=?", (lesson,)).fetchone()[0],
                    "group_key": conn.execute("SELECT history_id FROM groups LIMIT 1").fetchone()[0]}
    return {"status": "ok", "group": group, "lesson": lesson, "count": len(strokes), "history_identity": identity}


def _clean_lesson_name(raw: Any) -> str:
    return str(raw or "").strip().replace("/", "-").replace("\\", "-")


def _group_names() -> List[str]:
    return [item["name"] for item in _live_groups()]


@router.post("/api/practice/groups/edit-lesson")
def edit_lesson(payload: Dict[str, Any]):
    """Rename, move or rewrite one lesson. Its History identity and status stay with it."""
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Invalid lesson")
    group = str(payload.get("group") or "").strip()
    lesson = str(payload.get("lesson") or "").strip()
    to_group = str(payload.get("to_group") or group).strip()
    to_lesson = _clean_lesson_name(payload.get("to_lesson") or lesson)
    if not to_group:
        raise HTTPException(status_code=400, detail="Name this group before saving")
    if not to_lesson:
        raise HTTPException(status_code=400, detail="Name this lesson before saving")
    strokes = _clean_strokes(payload) if "strokes" in payload or "entries" in payload else None
    source = _find_path(group, create=False)
    with _connect(source) as conn:
        row = conn.execute(
            "SELECT strokes, COALESCE(status, 'in_list'), history_id FROM lessons WHERE name = ?",
            (lesson,),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Lesson not found")
    blob = json.dumps(strokes, ensure_ascii=False) if strokes is not None else row[0]
    status, history_id = row[1] or "in_list", row[2] or str(uuid4())
    target = _find_path(to_group, create=True)
    same_file = target.resolve() == source.resolve()
    with _connect(target) as conn:
        taken = conn.execute("SELECT 1 FROM lessons WHERE name = ?", (to_lesson,)).fetchone()
        if taken and not (same_file and to_lesson == lesson):
            raise HTTPException(status_code=409, detail=f"{to_group} already has a lesson named {to_lesson}")
        if conn.execute("SELECT 1 FROM groups LIMIT 1").fetchone():
            if not same_file:
                conn.execute("UPDATE groups SET name=?", (to_group,))
        else:
            conn.execute("INSERT INTO groups (name, history_id) VALUES (?, ?)", (to_group, str(uuid4())))
        if same_file:
            conn.execute(
                "UPDATE lessons SET name = ?, strokes = ? WHERE name = ?",
                (to_lesson, blob, lesson),
            )
        else:
            position = conn.execute("SELECT COALESCE(MAX(position), 0) + 1 FROM lessons").fetchone()[0]
            conn.execute(
                "INSERT INTO lessons (position, name, strokes, status, history_id) VALUES (?, ?, ?, ?, ?)",
                (position, to_lesson, blob, status, history_id),
            )
        group_key = conn.execute("SELECT history_id FROM groups LIMIT 1").fetchone()[0]
        display = _group_display_name(conn, target.stem)
    removed_group = False
    if not same_file:
        with _connect(source) as conn:
            conn.execute("DELETE FROM lessons WHERE name = ?", (lesson,))
            leftover = conn.execute("SELECT COUNT(*) FROM lessons").fetchone()[0]
        if leftover == 0:
            _unlink_db(source)
            removed_group = True
    return {
        "status": "ok",
        "group": display,
        "lesson": to_lesson,
        "lesson_status": status,
        "removed_group": removed_group,
        "history_identity": {"source_key": history_id, "group_key": group_key},
    }


@router.post("/api/practice/groups/rename-group")
def rename_group(payload: Dict[str, Any]):
    """Rename a group: its label, its file and its place in the order. History identity stays."""
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Invalid group")
    group = str(payload.get("group") or "").strip()
    name = str(payload.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Name this group before saving")
    if name.lower() in _SYSTEM_GROUP_NAMES:
        raise HTTPException(status_code=400, detail="Invalid group name")
    source = _find_path(group, create=False)
    if name == group:
        return {"status": "ok", "group": name}
    if name in _group_names():
        raise HTTPException(status_code=409, detail=f"A group named {name} already exists")
    target = _slug_path(name)
    if target.exists() and not target.samefile(source):
        raise HTTPException(status_code=409, detail=f"A group file for {name} already exists")
    with _connect(source) as conn:
        if conn.execute("SELECT 1 FROM groups LIMIT 1").fetchone():
            conn.execute("UPDATE groups SET name=?", (name,))
        else:
            conn.execute("INSERT INTO groups (name, history_id) VALUES (?, ?)", (name, str(uuid4())))
    if target.name != source.name:
        source.rename(target)
    order = _load_group_order()
    if group in order:
        _save_group_order([name if item == group else item for item in order])
    return {"status": "ok", "group": name}


@router.get("/api/practice/groups/{group}/{lesson}")
def get_lesson(group: str, lesson: str):
    path = _find_path(group, create=False)
    lesson_name = str(lesson or "").strip()
    with _connect(path) as conn:
        display = _group_display_name(conn, path.stem)
        row = conn.execute(
            "SELECT name, strokes, history_id FROM lessons WHERE name = ?",
            (lesson_name,),
        ).fetchone()
        group_key = conn.execute("SELECT history_id FROM groups LIMIT 1").fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Lesson not found")
    return {"group": display, "lesson": row[0], "strokes": _parse_strokes(row[1]),
            "history_identity": {"source_key": row[2], "group_key": group_key[0] if group_key else ""}}


@router.delete("/api/practice/groups/{group}/{lesson}")
def delete_lesson(group: str, lesson: str):
    path = _find_path(group, create=False)
    lesson_name = str(lesson or "").strip()
    with _connect(path) as conn:
        cur = conn.execute("DELETE FROM lessons WHERE name = ?", (lesson_name,))
        deleted = cur.rowcount
        leftover = conn.execute("SELECT COUNT(*) FROM lessons").fetchone()[0]
    if deleted == 0:
        raise HTTPException(status_code=404, detail="Lesson not found")
    if leftover == 0:
        _unlink_db(path)
        return {"status": "ok", "removed": "group"}
    return {"status": "ok", "removed": "lesson"}


@router.delete("/api/practice/groups/{group}")
def delete_group(group: str):
    if str(group or "").strip().lower() in _SYSTEM_GROUP_NAMES:
        raise HTTPException(status_code=400, detail="Cannot delete system database")
    path = _find_path(group, create=False)
    _unlink_db(path)
    return {"status": "ok", "removed": "group"}
