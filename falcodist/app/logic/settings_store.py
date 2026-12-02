"""Settings storage: one SQLite file, one row per value that differs from its default.

Reads never fail on stored data: a row for a field that no longer exists, or a
value that no longer fits its field, is deleted and logged, and the field falls
back to its default. Fresh defaults only; nothing older is imported.
"""

import json
import logging
import sqlite3
from contextlib import closing

from pydantic import ValidationError

from ..config import base_dir, settings_db_file
from .settings_schema import ZONES, defaults, schema_module

log = logging.getLogger(__name__)
USER_VERSION = 1
SCHEMA_MODULE = base_dir / "ui" / "js" / "core" / "settings-schema.js"


class SettingsError(ValueError):
    """A rejected patch: [{zone, loc, msg}] for the API's 422."""

    def __init__(self, errors):
        super().__init__(errors)
        self.errors = errors


def _connect():
    settings_db_file.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(settings_db_file, timeout=10, isolation_level=None)
    try:
        conn.execute("""CREATE TABLE IF NOT EXISTS settings (
            zone TEXT NOT NULL, key TEXT NOT NULL,
            value TEXT NOT NULL CHECK (json_valid(value)),
            PRIMARY KEY (zone, key)) STRICT, WITHOUT ROWID""")
        if conn.execute("PRAGMA user_version").fetchone()[0] == 0:
            conn.execute(f"PRAGMA user_version = {USER_VERSION}")
        return conn
    except Exception:
        conn.close()
        raise


def _load(conn, zone):
    """The zone's validated model; deletes the rows that no longer fit."""
    model = ZONES[zone]
    rows = {key: json.loads(value) for key, value in
            conn.execute("SELECT key, value FROM settings WHERE zone = ?", (zone,))}
    dropped = [key for key in rows if key not in model.model_fields]
    if dropped:
        log.warning("Settings %s: dropped stored %s (no such setting)", zone, sorted(dropped))
    for key in dropped:
        rows.pop(key)
    while True:
        try:
            values = model.model_validate(rows)
            break
        except ValidationError as exc:
            bad = {error["loc"][0] for error in exc.errors() if error["loc"] and error["loc"][0] in rows}
            bad = bad or set(rows)  # A cross-field rule failed: the zone starts over.
            log.warning("Settings %s: dropped stored %s (%s)", zone, sorted(bad), exc.errors()[0]["msg"])
            dropped += sorted(bad)
            for key in bad:
                rows.pop(key)
    if dropped:
        conn.executemany("DELETE FROM settings WHERE zone = ? AND key = ?", [(zone, key) for key in dropped])
    return values


def _store(conn, zone, model):
    values, fallback = model.model_dump(mode="json"), defaults(zone)
    conn.executemany("DELETE FROM settings WHERE zone = ? AND key = ?",
                     [(zone, key) for key, value in values.items() if value == fallback[key]])
    conn.executemany("INSERT INTO settings (zone, key, value) VALUES (?, ?, ?) "
                     "ON CONFLICT(zone, key) DO UPDATE SET value = excluded.value",
                     [(zone, key, json.dumps(value)) for key, value in values.items() if value != fallback[key]])
    return values


def read_zone(zone):
    with closing(_connect()) as conn:
        return _load(conn, zone).model_dump(mode="json")


def read_all():
    with closing(_connect()) as conn:
        return {zone: _load(conn, zone).model_dump(mode="json") for zone in ZONES}


def save(patches):
    """Apply {zone: patch} in one transaction; returns {zone: full values}."""
    unknown = [zone for zone in patches if zone not in ZONES]
    if unknown:
        raise SettingsError([{"zone": zone, "loc": [], "msg": "Unknown settings zone"} for zone in unknown])
    with closing(_connect()) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            saved, errors = {}, []
            for zone, patch in patches.items():
                if not isinstance(patch, dict):
                    errors.append({"zone": zone, "loc": [], "msg": "A patch must be an object"})
                    continue
                current = _load(conn, zone).model_dump()
                try:
                    model = ZONES[zone].model_validate({**current, **patch})
                except ValidationError as exc:
                    errors += [{"zone": zone, "loc": list(error["loc"]), "msg": error["msg"]} for error in exc.errors()]
                    continue
                saved[zone] = _store(conn, zone, model)
            if errors:
                raise SettingsError(errors)
            conn.execute("COMMIT")
            return saved
        except BaseException:
            conn.execute("ROLLBACK")
            raise


def write_schema_module():
    """Refresh the browser's generated defaults; True when the file changed."""
    text = schema_module()
    if SCHEMA_MODULE.exists() and SCHEMA_MODULE.read_text(encoding="utf-8") == text:
        return False
    SCHEMA_MODULE.write_text(text, encoding="utf-8", newline="\n")
    return True
