"""Bounded standalone diagnostics, separate from EPUB practice/history data."""

from datetime import datetime, timezone
import json
import logging
from logging.handlers import RotatingFileHandler
import math
import re
import threading

from ..config import log_dir

_logger = logging.getLogger("falcotype.epub_sync")
_logger.setLevel(logging.INFO)
_logger.propagate = False
_lock = threading.Lock()
_fields = frozenset(("sequence", "phase", "previous_phase", "suspended", "mode_active", "session_active",
                    "page", "sentence", "page_revision", "selection_revision", "kind", "audio_state", "audio_enabled",
                    "audio_ended", "practice_complete", "book_ended", "transitioning", "reader_state", "ack_id", "ack_status",
                    "command", "command_id", "attempt", "http_status", "error_name", "reason", "failures", "elapsed_ms",
                    "typed_chars", "target_chars", "accepted", "words", "status_sequence", "run_state", "advance_gate", "user_paused",
                    "dropped", "media_delay_ms", "media_waiting",
                    "follow_mode", "follow_target", "follow_id", "follow_epoch"))


def write_epub_trace(payload):
    event = payload.get("event", "")
    if not isinstance(event, str) or not re.fullmatch(r"[a-z_]{1,64}", event):
        raise ValueError("Invalid EPUB diagnostic event.")
    fields = {}
    source = payload.get("fields", {})
    if not isinstance(source, dict):
        raise ValueError("Invalid EPUB diagnostic fields.")
    for key in _fields:
        value = source.get(key)
        if key not in source:
            continue
        if value is None or isinstance(value, bool) or isinstance(value, int):
            fields[key] = value
        elif isinstance(value, float) and math.isfinite(value):
            fields[key] = value
        elif isinstance(value, str):
            fields[key] = value[:80]
    entry = {"timestamp": datetime.now(timezone.utc).isoformat(), "event": event, "fields": fields}
    client_time = payload.get("timestamp")
    if isinstance(client_time, str) and len(client_time) <= 40:
        try:
            parsed = datetime.fromisoformat(client_time)
            if parsed.tzinfo is not None:
                entry["client_timestamp"] = parsed.astimezone(timezone.utc).isoformat()
        except ValueError:
            pass
    with _lock:
        if not _logger.handlers:
            log_dir.mkdir(parents=True, exist_ok=True)
            handler = RotatingFileHandler(log_dir / "epub_sync.log", maxBytes=1024 * 1024,
                                          backupCount=1, encoding="utf-8")
            handler.setFormatter(logging.Formatter("%(message)s"))
            _logger.addHandler(handler)
        _logger.info(json.dumps(entry, ensure_ascii=True, separators=(",", ":")))
