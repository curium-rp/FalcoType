"""History storage: one typed row per completed run, in two separate stores.

Steno (Practice and Book on Steno) and QWERTY (Book and English on QWERTY) each own a folder
with their own ``history.sqlite3`` and ``catalog.sqlite3``. Only Steno has
``recordings.sqlite3``. The QWERTY query view returns steno-only columns as NULL
so one set of queries serves both.

Times are UTC milliseconds only, as Monkeytype: no zone or local day is saved, and
the browser converts them when it shows them. A run keeps one time, ``timestamp``:
when it ended. Its active length is ``active_duration_ms``. Each file records
SCHEMA_VERSION in ``user_version``. There is no upgrade code
yet: until the first release, delete the files when the layout changes. Names live
in ``catalog.sqlite3`` (see name_catalog).

Small categories are integer codes decoded through CODES at the API boundary.
Never renumber a code or reuse it for another meaning.

Each run has an activity: 1 Drill (lessons, custom and Reader text), 2 English
(random words from a frequency pool, as Monkeytype), 5 Book. 3-4 are kept for
later Practice activities and 6-9 for later reading ones. An English run also
saves its pool; Learning stays its own flag (shown as "l": 1l, 2/4l).
"""
import json
import math
import sqlite3
import threading
from uuid import uuid4

from . import name_catalog

KINDS = ("steno", "qwerty")
SCHEMA_VERSION = 2
CODE_VERSION = 1
CODES = {
    "activity": {1: "drill", 2: "english", 5: "book"},
    "source": dict(enumerate(("curriculum", "custom", "reader", "book", "english"))),
    # English word pools: 1-7 by frequency (60k is every ranked word), 9 the standalone
    # 310k strokeable list. 8 is kept for a pool between them.
    "pool": {1: "500", 2: "1k", 3: "5k", 4: "10k", 5: "25k", 6: "50k", 7: "60k", 9: "310k"},
    # Learning is a separate flag; its run keeps its real Words/Time mode.
    "mode": dict(enumerate(("words", "time", "unlimited", "chunk"))),
    "chunk": dict(enumerate(("short", "medium", "long", "thicc"))),
}
CODE_OF = {domain: {key: number for number, key in values.items()} for domain, values in CODES.items()}
# The source decides the activity: text from a lesson, custom list or Reader is a drill.
ACTIVITY_OF_SOURCE = {"curriculum": "drill", "custom": "drill", "reader": "drill", "english": "english", "book": "book"}
COUNTERS = ("stroke_count", "error_count", "undo_count", "skip_count", "correct_chars", "error_chars",
            "extra_chars", "missed_chars", "interval_count", "idle_ms", "restart_count", "incomplete_ms", "hint_count")
MEASURES = ("interval_avg_ms", "interval_sd_ms")
# Empty on a no-raw-stroke (NRS) run: the app never guesses them.
RAW_ONLY = ("consistency", "stroke_count", "error_count", "error_chars", "extra_chars", "missed_chars",
            "interval_avg_ms", "interval_sd_ms", "interval_count", "idle_ms")
# Sessions columns only Steno stores. QWERTY's view supplies them as constants;
# its source follows the activity (Book, or English typed in Book's engine).
STENO_ONLY = {"source_code": f"(CASE s.activity_code WHEN {CODE_OF['activity']['english']} THEN {CODE_OF['source']['english']} "
                             f"ELSE {CODE_OF['source']['book']} END)", "input_mode": "'qwerty'", "learning": "0", "theory": "''",
              "target_words": "NULL", "raw_flag": "NULL", "stroke_count": "NULL", "undo_count": "NULL", "hint_count": "NULL",
              "recording_state": "'summary_only'"}

_STENO_COLUMNS = """
        source_code INTEGER NOT NULL,
        input_mode TEXT NOT NULL DEFAULT '', learning INTEGER NOT NULL DEFAULT 0 CHECK(learning IN (0,1)),
        theory TEXT NOT NULL DEFAULT '', target_words INTEGER,
        raw_flag TEXT CHECK(raw_flag IS NULL OR raw_flag='NRS'),
        stroke_count INTEGER, undo_count INTEGER, hint_count INTEGER,
        recording_state TEXT NOT NULL,"""


def _schema(kind):
    return f"""
    CREATE TABLE IF NOT EXISTS sessions(
        row_id INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        timestamp INTEGER NOT NULL,
        master_id INTEGER NOT NULL,
        activity_code INTEGER NOT NULL CHECK(activity_code IN ({_codes('activity')})),
        pool_code INTEGER CHECK(pool_code IN ({_codes('pool')})),{_STENO_COLUMNS if kind == "steno" else ""}
        mode_code INTEGER NOT NULL,
        chunk_code INTEGER, metric_version INTEGER NOT NULL DEFAULT 1,
        wpm REAL, raw_wpm REAL, accuracy REAL, consistency REAL,
        accuracy_basis TEXT, attempt_count INTEGER, correct_attempt_count INTEGER,
        error_count INTEGER, skip_count INTEGER,
        correct_chars INTEGER, error_chars INTEGER, extra_chars INTEGER, missed_chars INTEGER,
        interval_avg_ms REAL, interval_sd_ms REAL, interval_count INTEGER, idle_ms INTEGER,
        restart_count INTEGER, incomplete_ms INTEGER,
        active_duration_ms INTEGER NOT NULL, configured_duration_ms INTEGER, word_count INTEGER,
        comparison_key TEXT, context_json TEXT NOT NULL DEFAULT '{{}}',
        -- Only an English run has a word pool, and it always has one.
        CHECK((activity_code={CODE_OF['activity']['english']}) = (pool_code IS NOT NULL)));
    -- History orders runs by when they ended.
    CREATE INDEX IF NOT EXISTS sessions_time ON sessions(timestamp DESC, row_id);
    CREATE INDEX IF NOT EXISTS sessions_master_time ON sessions(master_id, timestamp);
    -- First durable candidate of a run, kept until its summary commits.
    CREATE TABLE IF NOT EXISTS pending_summaries(id TEXT PRIMARY KEY, payload_json TEXT NOT NULL);
    -- Deleted run IDs stay reserved so a late save cannot bring them back.
    CREATE TABLE IF NOT EXISTS deleted_runs(id TEXT PRIMARY KEY, source TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""


# Replay detail (a Drill's recording and graph) expires at timestamp + retention days.
# Nothing of it is kept elsewhere: a run past retention keeps its summary alone.
# No foreign key can cross files, so deleting a run deletes its detail explicitly.
RECORDING_SCHEMA = """
    CREATE TABLE IF NOT EXISTS rec.recordings(
        session_id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, payload_json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS rec.recordings_time ON recordings(timestamp);
"""


def _codes(domain):
    return ",".join(str(number) for number in CODES[domain])


def _case(column, domain):
    return f"CASE {column} " + " ".join(f"WHEN {number} THEN '{key}'" for number, key in CODES[domain].items()) + " END"


# Per connection (temporary views may read the attached catalog). The two files
# commit separately in WAL, so a crash can lose a new name; its run stays visible
# as Unknown material, and name_catalog never gives its ID to another name.
def _query_view(kind):
    steno = kind == "steno"
    constants = "" if steno else "".join(f"{value} AS {name}," for name, value in STENO_ONLY.items())
    source = _case("s.source_code" if steno else STENO_ONLY["source_code"], "source")
    return f"""CREATE TEMP VIEW history_query_rows AS SELECT s.*,{constants}'{kind}' AS history_kind,
    {source} AS source, {_case('s.activity_code', 'activity')} AS activity, {_case('s.pool_code', 'pool')} AS pool,
    {_case('s.mode_code', 'mode')} AS mode, 'completed' AS outcome,
    COALESCE(n.title,'Unknown material') AS lesson_title, p.title AS group_title, n.parent_id, n.kind, n.source_key
    FROM main.sessions s LEFT JOIN cat.names n ON n.id=s.master_id LEFT JOIN cat.names p ON p.id=n.parent_id"""


class SchemaMismatch(RuntimeError):
    """This history file was written with another layout."""


_ready = set()
_init_lock = threading.Lock()


def code(domain, key):
    return CODE_OF[domain].get(key)


def history_kind(summary):
    """A text run typed on QWERTY (Book, English) is QWERTY; everything else is Steno,
    simple steno (English or Book with no Plover link) included."""
    return "qwerty" if summary.get("source") in ("book", "english") and summary.get("input_mode") == "qwerty" else "steno"


def _number(value):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else None


def _open(path, catalog, check_same_thread, recordings=None):
    conn = sqlite3.connect(path, timeout=10, check_same_thread=check_same_thread)
    try:
        conn.row_factory = sqlite3.Row
        # SQLite's lower() and NOCASE only fold ASCII.
        conn.create_function("casefold", 1, lambda text: text.casefold() if isinstance(text, str) else text, deterministic=True)
        conn.execute("PRAGMA foreign_keys=ON")
        # An export owns a consistent read snapshot while it streams. WAL lets
        # completed runs and recovery candidates commit during a slow download.
        conn.execute("PRAGMA journal_mode=WAL")
        name_catalog.attach(conn, catalog)
        if recordings:
            conn.execute("ATTACH DATABASE ? AS rec", (str(recordings),))
            conn.execute("PRAGMA rec.journal_mode=WAL")
        return conn
    except BaseException:
        conn.close()
        raise


def _initialize(folder, kind):
    path, catalog = folder / "history.sqlite3", folder / "catalog.sqlite3"
    recordings = folder / "recordings.sqlite3" if kind == "steno" else None
    # Only an empty file accepts auto_vacuum, so set it before WAL writes one.
    for file in (path, recordings):
        if file:
            raw = sqlite3.connect(file)
            try:
                raw.execute("PRAGMA auto_vacuum=INCREMENTAL")
            finally:
                raw.close()
    conn = _open(path, catalog, True, recordings)
    try:
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        existing = conn.execute("SELECT 1 FROM main.sqlite_master WHERE name='sessions'").fetchone()
        if version != SCHEMA_VERSION and (version or existing):
            raise SchemaMismatch(f"{path} has layout version {version}, this build needs {SCHEMA_VERSION}")
        conn.executescript(_schema(kind))
        with conn:
            conn.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
        if recordings:
            conn.executescript(RECORDING_SCHEMA)
        name_catalog.initialize(conn)
        with conn:
            conn.execute("INSERT OR IGNORE INTO metadata VALUES ('database_id',?)", (str(uuid4()),))
    finally:
        conn.close()


def connect(root, kind, *, check_same_thread=True):
    if kind not in KINDS:
        raise ValueError(f"Unknown history {kind!r}")
    folder = root / kind
    folder.mkdir(parents=True, exist_ok=True)
    key = str(folder.resolve())
    recordings = folder / "recordings.sqlite3" if kind == "steno" else None
    # Create the schema once per process, not on every request. History opens
    # several requests at once: one initializes while the others wait.
    files = [folder / "history.sqlite3", folder / "catalog.sqlite3", *([recordings] if recordings else [])]
    ready = lambda: key in _ready and all(file.exists() for file in files)
    if not ready():
        with _init_lock:
            if not ready():
                _initialize(folder, kind)
                _ready.add(key)
    conn = _open(files[0], files[1], check_same_thread, recordings)
    conn.execute(_query_view(kind))
    return conn


def insert_session(conn, session_id, source, mode, recording_state, summary, kind="steno"):
    """Insert one validated, frozen summary inside the caller's transaction."""
    data = dict(summary)
    # A text run (Book, English on QWERTY) carries its counts in a block named by its source.
    text_run = source in ("book", "english") and isinstance(data.get(source), dict)
    master = name_catalog.resolve_summary(conn, source, data, data["timestamp"])
    detail = data.get(source) if text_run else {}
    settings = detail.get("settings") or {}
    if text_run:
        basis = {"stroke": "accepted_stroke", "word": "settled_word"}.get(detail.get("accuracy_basis")) or \
            ("character" if kind == "qwerty" else "translated_character")
        context = {source: {key: value for key, value in detail.items() if key not in {"book_id", "attempts", "correct_attempts", "correct_chars"}},
                   "groupName": data.get("groupName", "")}
        # A run stopped before its end and saved by hand carries Drill's "stopped" tag:
        # one marker for every activity; no tag means the run finished.
        if detail.get("finish_reason") == "stopped_early":
            context["tags"] = ["stopped"]
    else:
        basis = data.get("accuracy_basis")
        context = {key: data[key] for key in ("tags", "scoring") if data.get(key)}
    values = {
        "id": session_id, "timestamp": data["timestamp"], "master_id": master,
        "source_code": code("source", source), "activity_code": code("activity", ACTIVITY_OF_SOURCE[source]),
        "pool_code": code("pool", data.get("pool")) if source == "english" else None, "input_mode": data.get("input_mode") or "",
        "mode_code": code("mode", mode), "learning": int(bool(data.get("learning_enabled"))),
        # Only a Chunk run is defined by its chunk size; Time and Unlimited runs save none.
        "chunk_code": code("chunk", settings.get("chunk")) if mode == "chunk" else None, "metric_version": detail.get("metric_version", 1),
        "theory": data.get("theory") or "", "raw_flag": data.get("raw_flag"),
        "wpm": _number(data.get("wpm")), "raw_wpm": _number(data.get("raw")), "accuracy": _number(data.get("accuracy")),
        "consistency": _number(data.get("consistency")), "accuracy_basis": basis,
        "attempt_count": _number(detail.get("attempts") if text_run else data.get("attempts")),
        "correct_attempt_count": _number(detail.get("correct_attempts") if text_run else data.get("correct_attempts")),
        **{key: _number(data.get(key)) for key in (*COUNTERS, *MEASURES)},
        # An NRS run reports a skip only when the app received one.
        "skip_count": (detail.get("skipped_words") or (None if data.get("raw_flag") else 0)) if text_run else _number(data.get("skip_count")),
        "correct_chars": _number(detail.get("correct_chars") if text_run else data.get("correct_chars")),
        "active_duration_ms": data["elapsed_ms"], "configured_duration_ms": _number(data.get("time_limit_ms")),
        "target_words": _number(data.get("target_words")), "word_count": _number(data.get("words_count")),
        "recording_state": recording_state, "comparison_key": _comparison(data.get("comparison_key"), master, text_run),
        "context_json": json.dumps(context, ensure_ascii=False, separators=(",", ":")),
    }
    if kind != "steno":
        values = {key: value for key, value in values.items() if key not in STENO_ONLY}
    if values["mode_code"] is None:
        raise ValueError(f"Unknown mode {mode!r}")
    conn.execute(f"INSERT INTO sessions({','.join(values)}) VALUES ({','.join('?' for _ in values)})", tuple(values.values()))


def _comparison(key, master, text_run):
    # Practice cohorts follow the name ID, so a renamed lesson stays one cohort.
    if text_run or not key:
        return key
    value = json.loads(key)
    value.pop("lesson", None); value.pop("group", None)
    value["master_id"] = master
    return json.dumps(value, sort_keys=True, ensure_ascii=False)


def public(row):
    """API shape of one history_query_rows row: readable labels, numeric codes."""
    context = json.loads(row["context_json"])
    result = {
        "id": row["id"], "row_id": row["row_id"], "master_id": row["master_id"], "history_kind": row["history_kind"],
        "timestamp": row["timestamp"],
        "mode": row["mode"], "source": row["source"], "outcome": "completed", "recording_state": row["recording_state"],
        "activity": row["activity"], "pool": row["pool"],
        "activity_code": row["activity_code"], "pool_code": row["pool_code"], "mode_code": row["mode_code"],
        "chunk_code": row["chunk_code"], "code_version": CODE_VERSION, "metric_version": row["metric_version"],
        "sentence_id": None, "learning_enabled": bool(row["learning"]), "input_mode": row["input_mode"], "theory": row["theory"],
        "raw_flag": row["raw_flag"], "accuracy_basis": row["accuracy_basis"], "attempt_count": row["attempt_count"],
        "correct_attempt_count": row["correct_attempt_count"], "target_words": row["target_words"],
        "lessonTitle": row["lesson_title"], "groupName": row["group_title"] or "",
        "wpm": row["wpm"], "raw": row["raw_wpm"], "accuracy": row["accuracy"], "consistency": row["consistency"],
        "elapsed_ms": row["active_duration_ms"], "words_count": row["word_count"],
        **{key: row[key] for key in (*COUNTERS, *MEASURES)},
        "comparison_key": row["comparison_key"], **context,
    }
    if row["configured_duration_ms"] is not None:
        result["time_limit_ms"] = row["configured_duration_ms"]
    # Book, and English typed in Book's engine (its context keeps the english block).
    block = row["activity"] if row["activity"] == "book" or row["activity"] == "english" and "english" in context else None
    if block:
        result["time_limit_ms"] = row["configured_duration_ms"]
        result[block] = {**context.get(block, {}), **({"book_id": row["source_key"]} if block == "book" else {}),
                         "attempts": row["attempt_count"], "correct_attempts": row["correct_attempt_count"], "correct_chars": row["correct_chars"]}
    return result


def catalog():
    return {"version": CODE_VERSION, "codes": [{"domain": domain, "code": index, "semantic_key": key, "version": CODE_VERSION}
                                               for domain, keys in sorted(CODES.items()) for index, key in keys.items()]}
