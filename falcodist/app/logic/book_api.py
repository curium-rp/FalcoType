"""FalcoType's read-only adapter for the stock reader display API."""
import hashlib
import json
import math
import threading
import time
from typing import Literal, get_args

from pydantic import BaseModel, ConfigDict, Field


class ReaderDisplaySettings(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    paragraph_spacing: float = Field(ge=0, le=2, allow_inf_nan=False)
    text_align: Literal["left", "center", "right", "justify"]
    text_indent: bool
    text_indent_size: float = Field(default=1.1, ge=0, le=4, allow_inf_nan=False)
    indent_mode: Literal["follow", "all"]
    h1_align: Literal["left", "center", "right"]
    h2_align: Literal["left", "center", "right"]
    h3_align: Literal["left", "center", "right"]


class ReaderDisplaySnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    settings: ReaderDisplaySettings


# Reader's own defaults (LocalReader-Plus routers/render.py DEFAULT_RENDER).
READER_DISPLAY_DEFAULTS = {"paragraph_spacing": 1.1, "text_align": "justify", "text_indent": True,
                           "text_indent_size": 1.1, "indent_mode": "follow", "h1_align": "center",
                           "h2_align": "left", "h3_align": "left"}


def coerce_display(values):
    """Fit Reader values into FalcoType's display contract instead of rejecting them.

    The Reader stores what its API accepts, which is wider than its sliders (for
    example paragraph_spacing 2.5 or NaN). One unusual stored value must not
    disable Book mode, so numbers are clamped and unknown choices use defaults.
    """
    out = {}
    for key, info in ReaderDisplaySettings.model_fields.items():
        default = READER_DISPLAY_DEFAULTS[key]
        value = values.get(key, default)
        if info.annotation is float:
            low = next(item.ge for item in info.metadata if getattr(item, "ge", None) is not None)
            high = next(item.le for item in info.metadata if getattr(item, "le", None) is not None)
            number = value if isinstance(value, (int, float)) and not isinstance(value, bool) else default
            out[key] = float(min(high, max(low, number))) if math.isfinite(number) else float(default)
        elif info.annotation is bool:
            out[key] = value if isinstance(value, bool) else default
        else:
            out[key] = value if value in get_args(info.annotation) else default
    return out


def display_snapshot(values):
    selected = ReaderDisplaySettings.model_validate(coerce_display(values))
    revision = hashlib.sha256(json.dumps(selected.model_dump(), sort_keys=True).encode()).hexdigest()
    return ReaderDisplaySnapshot(revision=revision, settings=selected).model_dump()


class BookDisplayCache:
    """Coalesce render reads; keep revisions independent of typing/selection."""
    def __init__(self):
        self._lock = threading.Lock()
        self._snapshot = None
        self._connection = None
        self._checked = 0.0

    def read(self, loader, connection_id):
        with self._lock:
            fresh = (self._snapshot is not None and self._connection == connection_id
                     and time.monotonic() - self._checked < 1)
            if fresh:
                return self._copy(connection_id)
        # The Reader request runs unlocked; concurrent polls never queue behind it.
        values = loader()
        if values.get("connection_id") != connection_id:
            raise RuntimeError("Reader display connection changed.")
        snapshot = display_snapshot(values)
        with self._lock:
            self._snapshot = snapshot
            self._connection = connection_id
            self._checked = time.monotonic()
            return self._copy(connection_id)

    def _copy(self, connection_id):
        return {**self._snapshot, "connection_id": connection_id, "settings": dict(self._snapshot["settings"])}
