"""Export History as summary numbers, one row per session, close to Monkeytype's export.

Each row carries its two IDs: ``row_id`` (the save order in this database) and
``master_id`` (the material). Names are optional: with ``names`` the file ends with
the materials those rows use and their groups (``master_id``, ``parent_id``, ``kind``,
``title``). JSON puts them under ``materials``; CSV adds them after one blank line.
No graph, replay or context is exported. Everything comes from one SQLite snapshot.
"""
import csv
import io
import json
from contextlib import closing

from . import history_queries as queries
from .history_store import CODES

# Steno columns in file order. QWERTY drops the steno-only ones.
STENO_COLUMNS = ("row_id", "master_id", "timestamp", "activity", "pool", "source", "mode", "mode2", "chunk", "learning", "input_mode", "theory",
                 "wpm", "raw_wpm", "accuracy", "accuracy_basis", "consistency", "interval_avg_ms", "interval_sd_ms", "interval_count", "char_stats",
                 "attempt_count", "correct_attempt_count", "word_count", "stroke_count", "error_count", "undo_count", "skip_count", "hint_count",
                 "test_duration", "afk_duration", "incomplete_duration", "restart_count", "raw_flag", "metric_version", "finish_reason", "tags")
STENO_ONLY = {"source", "learning", "input_mode", "theory", "stroke_count", "undo_count", "hint_count", "raw_flag"}
COLUMNS = {"steno": STENO_COLUMNS, "qwerty": tuple(key for key in STENO_COLUMNS if key not in STENO_ONLY)}
MATERIAL_COLUMNS = ("master_id", "parent_id", "kind", "title")


def _decode(domain, value):
    if value is None:
        return None
    return CODES[domain].get(value, f"unknown:{value}")


def _seconds(ms):
    return None if ms is None else round(ms / 1000, 2)


def session(row, kind):
    """One exported row: the summary numbers only, codes as words, times in seconds."""
    mode = _decode("mode", row["mode_code"])
    chars = (row["correct_chars"], row["error_chars"], row["extra_chars"], row["missed_chars"])
    context = json.loads(row["context_json"])
    values = {
        "row_id": row["row_id"], "master_id": row["master_id"], "timestamp": row["timestamp"],
        "activity": _decode("activity", row["activity_code"]), "pool": _decode("pool", row["pool_code"]),
        "source": row["source"], "mode": mode,
        # Monkeytype's mode2: the word target of a Words run, the seconds of a Time run.
        "mode2": row["target_words"] if mode == "words" else _seconds(row["configured_duration_ms"]) if mode == "time" else None,
        "chunk": _decode("chunk", row["chunk_code"]), "learning": bool(row["learning"]), "input_mode": row["input_mode"] or None,
        "theory": row["theory"] or None, "wpm": row["wpm"], "raw_wpm": row["raw_wpm"], "accuracy": row["accuracy"],
        "accuracy_basis": row["accuracy_basis"], "consistency": row["consistency"],
        # Correct, incorrect, extra and missed characters, as Monkeytype's charStats.
        "char_stats": None if all(value is None for value in chars) else list(chars),
        "test_duration": _seconds(row["active_duration_ms"]), "afk_duration": _seconds(row["idle_ms"]),
        "incomplete_duration": _seconds(row["incomplete_ms"]), "tags": context.get("tags") or [],
        # A text run's end (Book's Ctrl+Enter on Unlimited is manual_stop); a Drill's stop is its tag.
        "finish_reason": (context.get(row["activity"]) or {}).get("finish_reason"),
    }
    return {key: values[key] if key in values else row[key] for key in COLUMNS[kind]}


def _json(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def _materials(conn, where, args):
    """Every material the selected rows use, with each group above it."""
    return conn.execute(f"""WITH RECURSIVE refs(id) AS (SELECT DISTINCT master_id FROM {queries.QUERY}{where}
        UNION SELECT m.parent_id FROM cat.names m JOIN refs r ON m.id=r.id WHERE m.parent_id IS NOT NULL)
        SELECT id AS master_id,parent_id,kind,title FROM cat.names WHERE id IN (SELECT id FROM refs) ORDER BY id""", args)


def stream_export(connect, kind, where, args, format, names=False):
    with closing(connect()) as conn:
        conn.execute("BEGIN")
        rows = conn.execute(f"SELECT * FROM {queries.QUERY}{where} ORDER BY {queries.ORDER}", args)
        if format == "csv":
            yield from _csv(conn, kind, rows, where, args, names)
            return
        yield '{"history":' + _json(kind) + ',"sessions":['
        yield from _array(session(row, kind) for row in rows)
        yield "]"
        if names:
            yield ',"materials":['
            yield from _array(dict(row) for row in _materials(conn, where, args))
            yield "]"
        yield "}\n"


def _array(rows):
    separator = ""
    for row in rows:
        yield separator + _json(row)
        separator = ","


def _cell(value):
    if isinstance(value, list):
        value = ";".join(str(item) for item in value)
    if isinstance(value, bool):
        return int(value)
    # Tags and titles are typed text: keep a spreadsheet from running one as a formula.
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@", "\t", "\r")):
        return "'" + value
    return value


def _csv(conn, kind, rows, where, args, names):
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\r\n")
    def emit(values):
        buffer.seek(0); buffer.truncate(0); writer.writerow([_cell(value) for value in values]); return buffer.getvalue()
    yield "﻿" + emit(COLUMNS[kind])
    for row in rows:
        yield emit(session(row, kind).values())
    if names:
        yield "\r\n" + emit(MATERIAL_COLUMNS)
        for row in _materials(conn, where, args):
            yield emit(row)
