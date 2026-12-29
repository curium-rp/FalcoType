"""Shared SQLite storage and ordering helpers for practice groups."""

import gc
import json
import re
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional
from uuid import uuid4

SYSTEM_DBS = {"practice.db", "practice_history.db"}
SYSTEM_GROUP_NAMES = {"practice", "practice_history"}
STATUSES = {"in_list", "plan", "finished"}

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


def natural_sort_key(text: str) -> List[Any]:
    return [
        int(part) if part.isdigit() else part
        for part in re.split(r"(\d+)", str(text or "").lower())
    ]


def is_group_file(path: Path) -> bool:
    if not path.is_file():
        return False
    name_lower = path.name.lower()
    if name_lower in SYSTEM_DBS or path.stem.lower() in SYSTEM_GROUP_NAMES:
        return False
    return True


def safe_stem(name: str, *, strict: bool = False) -> str:
    text = str(name or "").strip()
    cleaned = []
    for ch in text:
        if ch in _UNSAFE or ord(ch) < 32:
            cleaned.append("_")
        else:
            cleaned.append(ch)
    stem = "".join(cleaned).rstrip(" .")
    if not stem or stem in {".", ".."}:
        if strict:
            raise ValueError("Name this group before saving")
        stem = "unnamed_group"
    head = stem.split(".")[0].upper()
    if head in _RESERVED:
        stem = f"_{stem}"
    return stem[:120]


def ensure_schema(conn: sqlite3.Connection) -> None:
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


@contextmanager
def connect_group(path: Path):
    with closing(sqlite3.connect(path)) as conn, conn:
        ensure_schema(conn)
        yield conn


def unlink_db(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except PermissionError:
        gc.collect()
        path.unlink(missing_ok=True)


def parse_strokes(raw: str) -> Dict[str, str]:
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


def group_display_name(conn: sqlite3.Connection, fallback: str) -> str:
    row = conn.execute("SELECT name FROM groups LIMIT 1").fetchone()
    if row is None:
        conn.execute("INSERT INTO groups(name,history_id) VALUES (?,?)", (fallback, str(uuid4())))
    name = str(row[0]).strip() if row and row[0] else ""
    return name or fallback


def read_group_file(path: Path) -> Dict[str, Any]:
    with connect_group(path) as conn:
        name = group_display_name(conn, path.stem)
        lessons = []
        for row in conn.execute(
            "SELECT name, position, COALESCE(status, 'in_list'), strokes FROM lessons ORDER BY position, name"
        ):
            lessons.append(
                {
                    "name": row[0],
                    "position": row[1],
                    "status": row[2] or "in_list",
                    "count": len(parse_strokes(row[3] or "")),
                }
            )
    return {"name": name, "lessons": lessons, "path": path}


def order_path(base_dir: Path) -> Path:
    return base_dir / "groups_order.json"


def unique_names(names: List[str]) -> List[str]:
    cleaned: List[str] = []
    for name in names:
        if name not in cleaned:
            cleaned.append(name)
    return cleaned


def load_group_order(base_dir: Path) -> List[str]:
    path = order_path(base_dir)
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
        if text and text not in names and text.lower() not in SYSTEM_GROUP_NAMES:
            names.append(text)
    return names


def save_group_order(base_dir: Path, names: List[str]) -> None:
    base_dir.mkdir(parents=True, exist_ok=True)
    clean_names = unique_names(
        [
            text
            for item in names
            if (text := str(item or "").strip()) and text.lower() not in SYSTEM_GROUP_NAMES
        ]
    )
    order_path(base_dir).write_text(
        json.dumps(clean_names, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def arrange_groups(found: List[Dict[str, Any]], saved: List[str]) -> List[Dict[str, Any]]:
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


def list_live_groups(base_dir: Path) -> List[Dict[str, Any]]:
    base_dir.mkdir(parents=True, exist_ok=True)
    found: List[Dict[str, Any]] = []
    for path in sorted(base_dir.glob("*.db")):
        if not is_group_file(path):
            continue
        info = read_group_file(path)
        if info["name"].lower() in SYSTEM_GROUP_NAMES:
            continue
        found.append({"name": info["name"], "lessons": info["lessons"]})
    if not order_path(base_dir).is_file():
        found.sort(key=lambda item: natural_sort_key(item["name"]))
        return found
    return arrange_groups(found, load_group_order(base_dir))


def sync_group_order(
    base_dir: Path, groups: Optional[List[Dict[str, Any]]] = None
) -> List[Dict[str, Any]]:
    live = list_live_groups(base_dir) if groups is None else groups
    names = unique_names([item["name"] for item in live])
    if names != load_group_order(base_dir):
        save_group_order(base_dir, names)
    return live


def remove_from_group_order(base_dir: Path, *group_names: str) -> None:
    if not order_path(base_dir).is_file():
        return
    drop = {str(name or "").strip() for name in group_names if str(name or "").strip()}
    if not drop:
        return
    saved = load_group_order(base_dir)
    updated = [name for name in saved if name not in drop]
    if updated != saved:
        save_group_order(base_dir, updated)


def insert_ordered_group(
    base_dir: Path, group_name: str, canonical_order: List[str]
) -> List[str]:
    if order_path(base_dir).is_file():
        saved = load_group_order(base_dir)
        if group_name in saved:
            return saved

    current = [g["name"] for g in list_live_groups(base_dir) if g["name"] != group_name]
    rank = {name: i for i, name in enumerate(canonical_order)}
    if group_name in rank:
        target_rank = rank[group_name]
        after_idx = next(
            (i for i, n in enumerate(current) if n in rank and rank[n] > target_rank),
            None,
        )
        if after_idx is not None:
            current.insert(after_idx, group_name)
        else:
            before_indices = [
                i for i, n in enumerate(current) if n in rank and rank[n] < target_rank
            ]
            if before_indices:
                current.insert(before_indices[-1] + 1, group_name)
            else:
                current.append(group_name)
    else:
        current.append(group_name)

    save_group_order(base_dir, current)
    return current
