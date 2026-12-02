"""Lightweight result summaries and optional, expiring graph/replay details."""

import json
import sqlite3
import time
from contextlib import closing
from typing import Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from ..config import history_dir
from ..logic.settings_store import read_zone
from ..logic.book_history import is_text_run, validate_text_run_summary, text_run_comparison_key
from ..logic import history_store as store, name_catalog
from ..logic import history_queries as queries
from ..logic.history_queries import filters as _filters
from ..logic.history_exports import stream_export

router = APIRouter()
DAY_MS = 86_400_000
# Raw WPM and cadence consistency are small summary scalars, not a stroke log.
# They survive replay/detail expiry; missing evidence remains null.
DETAIL_FIELDS = {"spm", "graph", "learning",
                 "source_ref", "mode_settings", "recording"}
HistoryKind = Literal["steno", "qwerty"]
SORT_FIELDS = queries.SORT_FIELDS
SORT_DIRECTIONS = {"asc": "ASC", "desc": "DESC"}


class GraphPoint(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    t: float = Field(ge=0)
    wpm: float = Field(ge=0)
    raw: float | None = Field(default=None, ge=0)
    # Strokes in this bucket as a per-minute rate; strokes and the longest pause ending in it.
    spm: float | None = Field(default=None, ge=0)
    strokes: int = Field(default=0, ge=0)
    pause_ms: float = Field(default=0, ge=0)
    errors: int | None = Field(default=None, ge=0)
    undos: int = Field(ge=0)
    skips: int = Field(ge=0)


class GraphPause(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    # A stall between two strokes (never correction time), drawn as a band over
    # it; pace_ms is the writer's recent pace it broke, for its shade.
    start: float = Field(ge=0)
    end: float = Field(ge=0)
    ms: float = Field(gt=0)
    pace_ms: float | None = Field(default=None, gt=0)


class Graph(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    # 3: the shared stroke-to-stroke steno graph (graph/steno-rhythm.js).
    version: Literal[3]
    metric_version: Literal[1]
    time_basis: Literal["active"]
    cadence_basis: Literal["physical_chord"]
    sample_ms: Literal[1000]
    through_ms: float = Field(ge=0)
    partial: bool
    from_ms: float = Field(ge=0)
    duration_ms: float = Field(ge=0)
    bucket_ms: float = Field(gt=0)
    points: list[GraphPoint] = Field(default_factory=list, max_length=600)
    pauses: list[GraphPause] = Field(default_factory=list, max_length=20000)


class HistoryIdentity(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_key: str = Field(min_length=1, max_length=300)
    group_key: str = Field(default="", max_length=100)


class HistoryExportFilters(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tag: str = ""
    mode: str = ""
    activity: str = ""
    outcome: str = ""
    since: int = Field(default=0, ge=0)
    until: int = Field(default=0, ge=0)
    learning: str = ""
    theory: str = ""
    lesson: str = ""
    cohort: str = ""
    master_id: int | None = Field(default=None, ge=1)
    accuracy_basis: str = ""
    metric_version: int | None = Field(default=None, ge=1)
    raw_flag: str = ""
    hide_drill: bool = False


class Session(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    id: str = Field(min_length=1, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")
    timestamp: int = Field(ge=0)
    wpm: float = Field(ge=0)
    raw: float | None = Field(default=None, ge=0)
    accuracy: float = Field(ge=0, le=100)
    accuracy_basis: Literal["completed_word"] | None = None
    attempts: int | None = Field(default=None, ge=0)
    correct_attempts: int | None = Field(default=None, ge=0)
    consistency: float | None = Field(default=None, ge=0, le=100)
    stroke_count: int | None = Field(default=None, ge=0)
    error_count: int | None = Field(default=None, ge=0)
    undo_count: int | None = Field(default=None, ge=0)
    skip_count: int | None = Field(default=None, ge=0)
    correct_chars: int | None = Field(default=None, ge=0)
    error_chars: int | None = Field(default=None, ge=0)
    extra_chars: int | None = Field(default=None, ge=0)
    missed_chars: int | None = Field(default=None, ge=0)
    interval_avg_ms: float | None = Field(default=None, ge=0)
    interval_sd_ms: float | None = Field(default=None, ge=0)
    interval_count: int | None = Field(default=None, ge=0)
    idle_ms: int | None = Field(default=None, ge=0)
    restart_count: int | None = Field(default=None, ge=0)
    incomplete_ms: int | None = Field(default=None, ge=0)
    hint_count: int | None = Field(default=None, ge=0)
    raw_flag: Literal["NRS"] | None = None
    scoring: dict[str, str | bool | int] | None = None
    spm: float | None = Field(default=None, ge=0)
    graph: Graph | None = None
    theory: str = Field(default="", max_length=100)
    learning_enabled: bool = False
    mode_settings: dict = Field(default_factory=dict)
    mode: Literal["words", "time"]
    input_mode: str = Field(default="", max_length=30)
    tags: list[str] = Field(default_factory=list, max_length=50)
    elapsed_ms: int = Field(ge=0)
    words_count: int = Field(ge=0)
    time_limit_ms: int | None = Field(default=None, ge=0)
    lessonTitle: str = Field(default="", max_length=1000)
    groupName: str = Field(default="", max_length=1000)
    # Lesson, custom and Reader text make a Drill; "english" is a random word-pool run.
    source: Literal["curriculum", "custom", "reader", "english"] = "curriculum"
    pool: Literal[tuple(store.CODES["pool"].values())] | None = None
    source_ref: dict = Field(default_factory=dict)
    history_identity: HistoryIdentity | None = None
    outcome: Literal["completed"] = "completed"
    learning: dict | None = None
    recording: dict | None = None

    @model_validator(mode="after")
    def _pool(self):
        if (self.source == "english") != (self.pool is not None):
            raise ValueError("An English run needs its word pool, and only an English run has one")
        return self


def now_ms():
    return time.time_ns() // 1_000_000


def _connect(kind, *, check_same_thread=True):
    try:
        return store.connect(history_dir, kind, check_same_thread=check_same_thread)
    except store.SchemaMismatch as exc:
        # Retrying cannot repair this, so it must not hold the app open at close.
        raise HTTPException(status_code=409, detail=str(exc)) from exc


def _reclaim(conn, schema="rec"):
    # Requesting INCREMENTAL does not convert an existing NONE-mode database.
    # Leave its free pages reusable instead of rebuilding it here.
    if conn.execute(f"PRAGMA {schema}.auto_vacuum").fetchone()[0] != 2:
        return
    remaining = conn.execute(f"PRAGMA {schema}.freelist_count").fetchone()[0]
    while remaining:
        conn.execute(f"PRAGMA {schema}.incremental_vacuum(256)").fetchall()
        current = conn.execute(f"PRAGMA {schema}.freelist_count").fetchone()[0]
        if current >= remaining:
            break
        remaining = current


def cleanup_history():
    """Expire replay detail past retention and drop names no run uses."""
    global _last_cleanup
    policy = read_zone("app.history")
    _last_cleanup = cutoff = now_ms()
    lifetime = policy["retention_days"] * DAY_MS
    expired = "SELECT session_id FROM rec.recordings WHERE timestamp + ? <= ?"
    with closing(_connect("qwerty")) as conn:
        with conn:
            name_catalog.collect_unused(conn)
        _reclaim(conn, "main")
    with closing(_connect("steno")) as conn:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute(f"UPDATE sessions SET recording_state='expired' WHERE id IN ({expired})", (lifetime, cutoff))
            removed = conn.execute("DELETE FROM rec.recordings WHERE timestamp + ? <= ?", (lifetime, cutoff)).rowcount
            # Detail whose summary is gone (a crash between the two files).
            conn.execute("DELETE FROM rec.recordings WHERE session_id NOT IN (SELECT id FROM main.sessions)")
            name_catalog.collect_unused(conn)
        _reclaim(conn)
        _reclaim(conn, "main")
    return removed


_last_cleanup = None


def _cleanup_due():
    # Reads expire detail at most once a minute; saves and settings always do.
    if _last_cleanup is None or abs(now_ms() - _last_cleanup) >= 60_000:
        cleanup_history()


def _validated_session(body):
    try:
        session = Session.model_validate(body)
        if (session.attempts is None) != (session.correct_attempts is None) or session.attempts is not None and (
                session.correct_attempts > session.attempts or session.accuracy_basis is None):
            raise ValueError("Invalid accuracy counters or measurement basis")
        if session.raw_flag and any(getattr(session, key) is not None for key in store.RAW_ONLY):
            raise ValueError("A no-raw-stroke run cannot save raw-only measurements")
        if session.graph:
            graph = session.graph
            times = [point.t for point in graph.points]
            if (graph.from_ms > graph.duration_ms or graph.duration_ms > session.elapsed_ms
                    or any(t <= graph.from_ms or t > graph.duration_ms for t in times)
                    or any(a >= b for a, b in zip(times, times[1:]))):
                raise ValueError("Invalid graph timeline")
            if graph.through_ms != graph.duration_ms:
                raise ValueError("Invalid graph coverage")
        encoded = json.dumps(session.model_dump(), ensure_ascii=False, allow_nan=False)
        if len(encoded.encode("utf-8")) > 32 * 1024 * 1024:
            raise ValueError("Session exceeds the 32 MiB recording limit")
        recording = session.recording
        if recording is not None:
            if recording.get("version") != 1 or not isinstance(recording.get("events"), list):
                raise ValueError("Invalid recording version or events")
            last_id, last_t = 0, 0
            for event in recording["events"]:
                if (not isinstance(event, dict) or not isinstance(event.get("id"), int)
                        or event["id"] <= last_id or not isinstance(event.get("t"), (int, float))
                        or event["t"] < last_t or not isinstance(event.get("type"), str)):
                    raise ValueError("Recording events must be ordered")
                last_id, last_t = event["id"], event["t"]
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors(
            include_input=False, include_context=False, include_url=False)) from exc
    except (ValueError, TypeError, OverflowError, OSError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return session


def _validated_text_run(body):
    try:
        return validate_text_run_summary(body)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors(
            include_input=False, include_context=False, include_url=False)) from exc


def _history_write_owner(conn, session_id, source):
    # Deleted IDs stay reserved for their source: a late save cannot revive
    # them and another source cannot take them over.
    deleted = conn.execute("SELECT source FROM deleted_runs WHERE id=?", (session_id,)).fetchone()
    if deleted:
        if deleted[0] != source:
            raise HTTPException(status_code=409, detail="Run ID belongs to another source")
        return {"recording_state": "deleted", "summary_deleted": True}
    old = conn.execute(f"SELECT source_code, recording_state FROM {queries.QUERY} WHERE id=?", (session_id,)).fetchone()
    pending = conn.execute("SELECT payload_json FROM pending_summaries WHERE id=?", (session_id,)).fetchone()
    if old and old["source_code"] != store.code("source", source):
        raise HTTPException(status_code=409, detail="Run ID belongs to another source")
    if pending:
        try:
            payload = json.loads(pending[0])
            if not isinstance(payload, dict) or payload.get("id") != session_id:
                raise ValueError("Invalid pending summary identity")
        except (ValueError, TypeError, RecursionError) as exc:
            raise HTTPException(status_code=409, detail="Run ID has invalid recovery data") from exc
        if payload.get("source", "curriculum") != source:
            raise HTTPException(status_code=409, detail="Run ID belongs to another source")
    return old


def _text_run_write_state(conn, session_id, source):
    old = _history_write_owner(conn, session_id, source)
    if old:
        return {"id": session_id, "queued": False, "recording_state": old["recording_state"],
                **({"summary_deleted": True} if isinstance(old, dict) and old.get("summary_deleted") else {})}
    return None


def _save_text_run(body):
    summary = _validated_text_run(body)
    session_id, kind, source = summary["id"], store.history_kind(summary), summary["source"]
    with closing(_connect(kind)) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        state = _text_run_write_state(conn, session_id, source)
        if state:
            conn.execute("DELETE FROM pending_summaries WHERE id=?", (session_id,))
            return state
        pending = conn.execute("SELECT payload_json FROM pending_summaries WHERE id=?", (session_id,)).fetchone()
        if pending:
            # The first durable candidate owns the run, including during retry.
            summary = _validated_text_run(json.loads(pending[0]))
            if summary["source"] != source:
                raise HTTPException(status_code=409, detail="Run ID belongs to another source")
        store.insert_session(conn, session_id, source, summary["mode"], "summary_only",
                             {**summary, "comparison_key": text_run_comparison_key(summary)}, kind)
        conn.execute("DELETE FROM pending_summaries WHERE id=?", (session_id,))
    return {"id": session_id, "recording_state": "summary_only"}


@router.post("/api/practice/history/pending")
def stage_history_summary(body: dict):
    if not isinstance(body, dict):
        raise HTTPException(status_code=422, detail="Expected a summary object")
    text_run = is_text_run(body)
    if text_run:
        summary = _validated_text_run(body)
    else:
        body = {key: value for key, value in body.items() if key not in DETAIL_FIELDS or key == "mode_settings"}
        session = _validated_session(body)
        summary = session.model_dump(exclude=DETAIL_FIELDS - {"mode_settings"}, exclude_none=True)
        summary["mode_settings"] = {key: value for key, value in session.mode_settings.items()
                                    if key in {"words_count", "time_target", "repeat_rule"}}
    session_id = summary["id"]
    encoded = json.dumps(summary, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    if len(encoded.encode("utf-8")) > 64 * 1024:
        raise HTTPException(status_code=422, detail="Summary exceeds the 64 KiB recovery limit")
    with closing(_connect(store.history_kind(summary))) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        if text_run:
            state = _text_run_write_state(conn, session_id, summary["source"])
            if state:
                return state
        else:
            owner = _history_write_owner(conn, session_id, summary["source"])
            if owner:
                return {"id": session_id, "queued": False,
                        **({"summary_deleted": True} if isinstance(owner, dict) and owner.get("summary_deleted") else {})}
        conn.execute("INSERT OR IGNORE INTO pending_summaries VALUES (?, ?)", (session_id, encoded))
    return {"id": session_id, "queued": True}


@router.get("/api/practice/history/pending")
def pending_history():
    rows = []
    for kind in store.KINDS:
        with closing(_connect(kind)) as conn:
            rows += conn.execute("SELECT id, payload_json FROM pending_summaries ORDER BY rowid").fetchall()
    items, rejected = [], 0
    for row in rows:
        try:
            payload = json.loads(row["payload_json"])
            if not isinstance(payload, dict) or payload.get("id") != row["id"]:
                raise ValueError("Invalid pending summary identity")
            if is_text_run(payload):
                validate_text_run_summary(payload)
            else:
                _validated_session(payload)
        except (ValueError, TypeError, RecursionError, HTTPException):
            # Retain rejected rows unchanged. One corrupt JSON/unsupported
            # version must not block other recovery or expose its invalid detail.
            rejected += 1
            continue
        items.append(payload)
    return {"items": items, "rejected_count": rejected}


@router.delete("/api/practice/history/pending/{session_id}")
def acknowledge_pending_history(session_id: str):
    for kind in store.KINDS:
        with closing(_connect(kind)) as conn, conn:
            conn.execute("DELETE FROM pending_summaries WHERE id=?", (session_id,))
    return {"id": session_id}


def _normal_summary(session):
    summary = session.model_dump(include={"wpm", "raw", "consistency", "accuracy", "accuracy_basis", "attempts", "correct_attempts", "elapsed_ms",
        *store.COUNTERS, *store.MEASURES, "raw_flag", "scoring", "words_count", "lessonTitle", "groupName", "history_identity", "pool"})
    if session.mode == "time" and not session.learning_enabled and session.time_limit_ms is not None:
        summary["time_limit_ms"] = session.time_limit_ms
    for key in ("tags", "input_mode", "theory", "learning_enabled"):
        if value := getattr(session, key):
            summary[key] = value
    setup = session.mode_settings
    summary["target_words"] = setup.get("words_count") if session.mode == "words" else None
    summary["comparison_key"] = json.dumps({
        "source": session.source, "pool": session.pool, "lesson": session.lessonTitle, "group": session.groupName,
        "mode": session.mode, "input": session.input_mode, "theory": session.theory,
        "learning": session.learning_enabled,
        "target": setup.get("time_target") if session.mode == "time" else setup.get("words_count"),
        "repeat": setup.get("repeat_rule"), "scoring": session.scoring,
    }, sort_keys=True, ensure_ascii=False)
    return summary


@router.post("/api/practice/history")
def save_history(body: dict):
    # A text run (Book, English on QWERTY) is always summary-only. Reject details
    # before Normal's policy can silently discard them, including through the native bridge.
    if is_text_run(body):
        return _save_text_run(body)
    policy = read_zone("app.history")
    # Only a Drill keeps its graph and replay; English on Steno saves its summary alone, as Book.
    drill = store.ACTIVITY_OF_SOURCE.get(body.get("source", "curriculum")) == "drill"
    # Discard unkept detail before validating or encoding a potentially large journal.
    if not (drill and policy["save_recordings"]):
        body = {key: value for key, value in body.items() if key not in DETAIL_FIELDS or key == "mode_settings"}
    session = _validated_session(body)
    recording = session.recording
    cleanup_history()
    expires_at = session.timestamp + policy["retention_days"] * DAY_MS
    has_details = recording is not None or session.graph is not None or session.learning is not None
    keep = bool(drill and policy["save_recordings"] and has_details and expires_at > now_ms())
    summary = _normal_summary(session)
    status = ("summary_only" if not drill else "off" if not policy["save_recordings"] else "available" if keep
              else "expired" if has_details else "unavailable")
    with closing(_connect("steno")) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        old = _history_write_owner(conn, session.id, session.source)
        pending = conn.execute("SELECT payload_json FROM pending_summaries WHERE id=?", (session.id,)).fetchone()
        # Summary insertion and removal of its recovery backup commit together.
        conn.execute("DELETE FROM pending_summaries WHERE id=?", (session.id,))
        if old:
            # A lost HTTP response must not duplicate a session or resurrect deleted detail.
            return {"id": session.id, "recording_state": old["recording_state"],
                    **({"summary_deleted": True} if isinstance(old, dict) and old.get("summary_deleted") else {})}
        if pending:
            candidate = _validated_session(json.loads(pending[0]))
            frozen = _normal_summary(candidate)
            if frozen != summary or (candidate.timestamp, candidate.mode) != (session.timestamp, session.mode):
                # The first durable summary owns the run. A conflicting retry
                # cannot attach a journal measured for different counters/time.
                session, summary, keep = candidate, frozen, False
                status = "summary_only" if not drill else "off" if not policy["save_recordings"] else "unavailable"
        store.insert_session(conn, session.id, session.source, session.mode, status,
                             {**summary, "timestamp": session.timestamp})
        if keep:
            conn.execute("INSERT INTO rec.recordings VALUES (?, ?, ?)", (
                session.id, session.timestamp, json.dumps(session.model_dump(include=DETAIL_FIELDS, exclude_none=True), ensure_ascii=False)))
    return {"id": session.id, "recording_state": status}


@router.get("/api/practice/history")
def list_history(kind: HistoryKind, tag: str = "", mode: str = "", activity: str = "", outcome: str = "",
                 since: int = 0, until: int = 0, limit: int = 50, offset: int = 0,
                 learning: str = "", theory: str = "", lesson: str = "", cohort: str = "",
                 sort: Literal["date", "lesson", "master", "wpm", "raw", "accuracy", "consistency", "duration", "mode"] = "date",
                 direction: Literal["asc", "desc"] = "desc", locate_id: str = "",
                 master_id: int | None = None, accuracy_basis: str = "", metric_version: int | None = None, raw_flag: str = "", hide_drill: bool = False):
    _cleanup_due()
    where, args = _filters(tag, mode, activity, outcome, since, until, learning, theory, lesson, cohort, master_id, accuracy_basis, metric_version, raw_flag, hide_drill)
    with closing(_connect(kind)) as conn:
        conn.execute("BEGIN")
        tie = SORT_DIRECTIONS[direction] if sort == "date" else "DESC"
        order = f"{SORT_FIELDS[sort]} {SORT_DIRECTIONS[direction]} NULLS LAST, timestamp DESC, row_id {tie}"
        size, offset = max(1, min(limit, 200)), max(0, offset)
        total = conn.execute(f"SELECT COUNT(*) FROM {queries.QUERY}{where}", args).fetchone()[0]
        located_id = ""
        if locate_id:
            position = conn.execute(f"""SELECT position FROM
                (SELECT id,ROW_NUMBER() OVER (ORDER BY {order})-1 AS position FROM {queries.QUERY}{where})
                WHERE id=?""", (*args, locate_id)).fetchone()
            if position:
                offset = position["position"] // size * size
                located_id = locate_id
        page = conn.execute(f"SELECT id FROM {queries.QUERY}{where} ORDER BY {order} LIMIT ? OFFSET ?",
                            (*args, size, offset)).fetchall()
        by_id = {row["id"]: row for row in conn.execute(f"SELECT * FROM {queries.QUERY} WHERE id IN (" + ",".join("?" for _ in page) + ")", [row[0] for row in page])} if page else {}
        items = [store.public(by_id[row[0]]) for row in page]
        return {"items": items, "total": total, "offset": offset, "located_id": located_id}


@router.get("/api/practice/history/summary")
def history_summary(kind: HistoryKind, tag: str = "", mode: str = "", activity: str = "", outcome: str = "",
                    since: int = 0, until: int = 0, learning: str = "",
                    theory: str = "", lesson: str = "", cohort: str = "",
                    master_id: int | None = None, accuracy_basis: str = "", metric_version: int | None = None, raw_flag: str = "", hide_drill: bool = False):
    where, args = _filters(tag, mode, activity, outcome, since, until, learning, theory, lesson, cohort, master_id, accuracy_basis, metric_version, raw_flag, hide_drill)
    with closing(_connect(kind)) as conn:
        conn.execute("BEGIN")
        result = queries.summary(conn, where, args)
        base, base_args = _filters(tag, mode, activity, outcome, since, until, learning, theory, lesson,
                                  master_id=master_id, accuracy_basis=accuracy_basis, metric_version=metric_version, raw_flag=raw_flag, hide_drill=hide_drill)
        result["cohorts"] = [r[0] for r in conn.execute(f"""SELECT comparison_key FROM {queries.QUERY}{base}
            GROUP BY comparison_key ORDER BY MAX(timestamp) DESC LIMIT 200""", base_args) if r[0]]
        # Catalog choices omit their own material filter, so it is possible to
        # switch between siblings. Search/source/date/basis still scope counts.
        material_where, material_args = _filters(tag, mode, activity, outcome, since, until, learning, theory, lesson,
                                                accuracy_basis=accuracy_basis, metric_version=metric_version, raw_flag=raw_flag, hide_drill=hide_drill)
        result["masters"] = queries.materials(conn, material_where, material_args)
        result["catalog"] = store.catalog()
        basis_where, basis_args = _filters(tag, mode, activity, outcome, since, until, learning, theory, lesson,
                                          cohort, master_id, metric_version=metric_version, raw_flag=raw_flag, hide_drill=hide_drill)
        result["accuracy_bases"] = [r[0] for r in conn.execute(f"SELECT DISTINCT COALESCE(accuracy_basis,'unknown') AS basis FROM {queries.QUERY}{basis_where} ORDER BY basis", basis_args)]
        return result


@router.get("/api/practice/history/trend")
def history_trend(kind: HistoryKind, tag: str = "", mode: str = "", activity: str = "", outcome: str = "",
                  since: int = 0, until: int = 0, learning: str = "",
                  theory: str = "", lesson: str = "", cohort: str = "",
                  master_id: int | None = None, accuracy_basis: str = "", metric_version: int | None = None, raw_flag: str = "", hide_drill: bool = False):
    where, args = _filters(tag, mode, activity, outcome, since, until, learning, theory, lesson, cohort, master_id, accuracy_basis, metric_version, raw_flag, hide_drill)
    with closing(_connect(kind)) as conn:
        conn.execute("BEGIN")
        return queries.trend(conn, where, args)


def history_export_chunks(format, kind, selected, names=False):
    if format not in {"json", "csv"}:
        raise HTTPException(status_code=422, detail="Expected JSON or CSV export")
    if kind not in store.KINDS:
        raise HTTPException(status_code=422, detail="Expected a Steno or QWERTY export")
    scope = HistoryExportFilters.model_validate(selected).model_dump(exclude_defaults=True)
    where, args = _filters(**scope)
    return stream_export(lambda: _connect(kind, check_same_thread=False), kind, where, args, format, names)


def export_history_to_file(format, kind, selected, target, names=False):
    # The native caller obtains this path from its Save dialog. File content
    # comes from the same snapshot/serializer as the HTTP download, not the DOM.
    import os
    import tempfile
    from pathlib import Path
    path = Path(target)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="", dir=path.parent, delete=False) as output:
            temporary = Path(output.name)
            for chunk in history_export_chunks(format, kind, selected, names):
                output.write(chunk)
            output.flush()
            os.fsync(output.fileno())
        temporary.replace(path)
    finally:
        if temporary is not None and temporary.exists():
            temporary.unlink()
    return {"saved": True, "filename": path.name}


@router.get("/api/practice/history/export")
def export_history(kind: HistoryKind, format: Literal["json", "csv"] = "json", tag: str = "", mode: str = "", activity: str = "", outcome: str = "",
                   since: int = 0, until: int = 0, learning: str = "", theory: str = "",
                   lesson: str = "", cohort: str = "", master_id: int | None = None,
                   accuracy_basis: str = "", metric_version: int | None = None, raw_flag: str = "", hide_drill: bool = False, names: bool = False):
    selected = {key: value for key, value in locals().items() if key not in {"format", "kind", "names"}}
    try:
        chunks = history_export_chunks(format, kind, selected, names)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors(include_input=False, include_context=False)) from exc
    return StreamingResponse(chunks, media_type="application/json" if format == "json" else "text/csv; charset=utf-8",
                             headers={"Content-Disposition": f'attachment; filename="falcotype-history-{kind}.{format}"',
                                      "Cache-Control": "no-store"})

@router.get("/api/practice/history/storage")
def history_storage(kind: HistoryKind):
    _cleanup_due()
    folder = history_dir / kind
    with closing(_connect(kind)) as conn:
        row = conn.execute("SELECT COUNT(*), COALESCE(SUM(length(CAST(payload_json AS BLOB))),0) FROM rec.recordings").fetchone() if kind == "steno" else (0, 0)
        summaries = conn.execute("SELECT COUNT(*), COALESCE(SUM(length(CAST(context_json AS BLOB))),0) FROM sessions").fetchone()
        names = conn.execute("SELECT COUNT(*) FROM cat.names").fetchone()[0]
        return {"recordings": row[0], "recording_bytes": row[1],
                "summaries": summaries[0], "summary_bytes": summaries[1], "names": names,
                "database_bytes": (folder / "history.sqlite3").stat().st_size,
                "catalog_bytes": (folder / "catalog.sqlite3").stat().st_size,
                "recordings_file_bytes": (folder / "recordings.sqlite3").stat().st_size if kind == "steno" else 0}


@router.get("/api/practice/history/activity")
def history_activity(kind: HistoryKind, exclude_id: str = ""):
    # Derive activity from immutable summaries; retries and detail expiry cannot increment it.
    # Only the browser knows its zone, so it groups these UTC times into local days.
    # Practice time includes the restarted attempts a run carries, as Monkeytype's time typing.
    with closing(_connect(kind)) as conn:
        rows = conn.execute("SELECT timestamp,active_duration_ms+COALESCE(incomplete_ms,0) AS elapsed_ms,wpm FROM sessions "
                            "WHERE id <> ? ORDER BY timestamp,row_id", (exclude_id,))
        return {"runs": [dict(row) for row in rows]}


@router.delete("/api/practice/history/recordings")
def clear_recordings():
    with closing(_connect("steno")) as conn:
        with conn:
            conn.execute("UPDATE sessions SET recording_state='deleted' WHERE id IN (SELECT session_id FROM rec.recordings)")
            count = conn.execute("DELETE FROM rec.recordings").rowcount
        _reclaim(conn)
        return {"deleted": count}


@router.get("/api/practice/history/{session_id}")
def get_history(session_id: str, kind: HistoryKind):
    _cleanup_due()
    lifetime = read_zone("app.history")["retention_days"] * DAY_MS
    with closing(_connect(kind)) as conn:
        conn.execute("BEGIN")
        row = conn.execute(f"SELECT * FROM {queries.QUERY} WHERE id=?", (session_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Session not found")
        detail = conn.execute("SELECT payload_json FROM rec.recordings WHERE session_id=?", (session_id,)).fetchone() if kind == "steno" else None
        expires_at = row["timestamp"] + lifetime
        if expires_at <= now_ms():
            detail = None
        return {**store.public(row), "recording": None, "graph": None, "learning": None,
                **(json.loads(detail[0]) if detail else {}),
                "expires_at": expires_at if detail else None}


@router.delete("/api/practice/history/{session_id}/recording")
def delete_recording(session_id: str):
    with closing(_connect("steno")) as conn:
        with conn:
            if not conn.execute("SELECT 1 FROM sessions WHERE id=?", (session_id,)).fetchone():
                raise HTTPException(status_code=404, detail="Session not found")
            conn.execute("DELETE FROM rec.recordings WHERE session_id=?", (session_id,))
            conn.execute("UPDATE sessions SET recording_state='deleted' WHERE id=? AND activity_code<>?", (session_id, store.code("activity", "book")))
        _reclaim(conn)
    return {"id": session_id}


@router.delete("/api/practice/history/{session_id}")
def delete_history(session_id: str, kind: HistoryKind):
    with closing(_connect(kind)) as conn:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(f"SELECT source FROM {queries.QUERY} WHERE id=?", (session_id,)).fetchone()
            pending = conn.execute("SELECT payload_json FROM pending_summaries WHERE id=?", (session_id,)).fetchone()
            deleted = conn.execute("SELECT 1 FROM deleted_runs WHERE id=?", (session_id,)).fetchone()
            if not row and not pending and not deleted:
                raise HTTPException(status_code=404, detail="Session not found")
            source = row[0] if row else json.loads(pending[0]).get("source", "curriculum") if pending else None
            if source:
                conn.execute("INSERT OR IGNORE INTO deleted_runs VALUES (?, ?)", (session_id, source))
            conn.execute("DELETE FROM sessions WHERE id=?", (session_id,))
            if kind == "steno":
                conn.execute("DELETE FROM rec.recordings WHERE session_id=?", (session_id,))
            conn.execute("DELETE FROM pending_summaries WHERE id=?", (session_id,))
            name_catalog.collect_unused(conn)
        if kind == "steno":
            _reclaim(conn)
        _reclaim(conn, "main")
    return {"id": session_id}
