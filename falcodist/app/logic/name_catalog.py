"""Name catalog: book, group, lesson, Reader and custom titles stored once.

It lives in its own ``catalog.sqlite3`` beside History and is attached to each
History connection as ``cat``. A run stores only the integer ``names.id``.
Lessons point at their practice group through ``parent_id`` (a small tree).

``source_key`` is the stable identity (a book ID, a lesson/group UUID, or a
``name:`` key when the source has no ID); titles can change without a new ID.
Names that no saved run uses any more are deleted by ``collect_unused``.

Schema version 1 (the only version). SQLite cannot enforce foreign keys across
attached files, so History checks references itself.
"""
import json

SCHEMA = """
    CREATE TABLE IF NOT EXISTS cat.names(
        id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, source_key TEXT NOT NULL,
        title TEXT NOT NULL, parent_id INTEGER REFERENCES names(id), label_time INTEGER NOT NULL,
        UNIQUE(kind, source_key));
    CREATE INDEX IF NOT EXISTS cat.names_parent ON names(parent_id);
"""
KINDS = {"curriculum": "lesson", "reader": "reader", "custom": "custom", "book": "book", "english": "english"}


def attach(conn, path):
    conn.execute("ATTACH DATABASE ? AS cat", (str(path),))
    conn.execute("PRAGMA cat.journal_mode=WAL")


def initialize(conn):
    conn.executescript(SCHEMA)


def resolve(conn, kind, key, title, timestamp, parent=None):
    """Return the ID for (kind, key). A later label wins; an older delayed save
    cannot rename a source back to its earlier title. A new ID also passes every
    ID a run stores: if a crash lost a name, its run must not get another's title."""
    conn.execute("""INSERT INTO cat.names(id,kind,source_key,title,parent_id,label_time) VALUES (
            1+MAX(COALESCE((SELECT MAX(master_id) FROM main.sessions),0),
                  COALESCE((SELECT seq FROM cat.sqlite_sequence WHERE name='names'),0)),?,?,?,?,?)
        ON CONFLICT(kind,source_key) DO UPDATE SET title=excluded.title,parent_id=excluded.parent_id,
        label_time=excluded.label_time WHERE excluded.label_time >= names.label_time""",
                 (kind, key, title, parent, timestamp))
    return conn.execute("SELECT id FROM cat.names WHERE kind=? AND source_key=?", (kind, key)).fetchone()[0]


def resolve_summary(conn, source, summary, timestamp):
    """Name ID for one validated summary (Book or Practice)."""
    if source == "book":
        return resolve(conn, "book", summary["book"]["book_id"], summary["lessonTitle"], timestamp)
    if source == "english":
        # One material per word pool, named by the app, never by the client.
        return resolve(conn, "english", "pool:" + summary["pool"], "English " + summary["pool"], timestamp)
    identity = summary.get("history_identity") or {}
    group, lesson = summary.get("groupName") or "", summary.get("lessonTitle") or ""
    parent = None
    if group:
        parent = resolve(conn, "group", identity.get("group_key") or "name:" + group, group, timestamp)
    # No source ID: a deterministic name key, never a fresh random key per run.
    key = identity.get("source_key") or "name:" + json.dumps([source, group, lesson], ensure_ascii=False)
    return resolve(conn, KINDS[source], key, lesson or "Practice", timestamp, parent)


def collect_unused(conn):
    """Delete names no saved run uses, leaves first so emptied groups follow."""
    removed = 0
    while True:
        count = conn.execute("""DELETE FROM cat.names WHERE id NOT IN (SELECT master_id FROM main.sessions)
            AND id NOT IN (SELECT parent_id FROM cat.names WHERE parent_id IS NOT NULL)""").rowcount
        if not count:
            return removed
        removed += count
