"""Developer-only tools, enabled by DEBUG in app/config.py.

The Book autopilot panel keeps its log in memory and saves a chosen range of
it here as one JSONL file (a header line, then the events). It also asks Plover itself to
translate each finished sentence's strokes, through a long-lived worker running
test/fixtures/plover_book_oracle.py in the separate Plover venv.
"""

import json
import re
import subprocess
import threading
from pathlib import Path
from typing import Any, Dict, List

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.config import DEBUG, base_dir
from app.routers import steno_dictionaries

router = APIRouter()

LOG_NAME = re.compile(r"^[A-Za-z0-9_-]{1,120}$")
MAX_LOG_EVENTS = 100_000
# Longer replays are refused, never clipped: a prefix would read as an engine mismatch.
MAX_REPLAY_STROKES = 5000
_write_lock = threading.Lock()
PROJECT_ROOT = base_dir.parent.parent
# Plover installed from Z:/lapwing-for-beginners-main/plover-main; kept out of the app venv.
PLOVER_PYTHON = PROJECT_ROOT / ".cache" / "plover-venv" / "Scripts" / "python.exe"
PLOVER_ORACLE = PROJECT_ROOT / "test" / "fixtures" / "plover_book_oracle.py"


def debug_enabled() -> bool:
    return DEBUG


def runs_dir() -> Path:
    # falcodist/app -> project root, next to the existing .cache probes.
    return PROJECT_ROOT / ".cache" / "debug-runs"


class PloverWorker:
    """One oracle process; requests are serialized, a dead process is restarted once."""

    def __init__(self):
        self.lock = threading.Lock()
        self.process = None

    def available(self) -> bool:
        return PLOVER_PYTHON.exists() and PLOVER_ORACLE.exists()

    def _start(self):
        self.process = subprocess.Popen(
            [str(PLOVER_PYTHON), "-B", str(PLOVER_ORACLE), "--serve"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            encoding="utf-8", cwd=str(PROJECT_ROOT),
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

    def run(self, payload: dict) -> dict:
        with self.lock:
            for attempt in range(2):
                if self.process is None or self.process.poll() is not None:
                    self._start()
                try:
                    self.process.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
                    self.process.stdin.flush()
                    line = self.process.stdout.readline()
                    if line:
                        return json.loads(line)
                except (OSError, ValueError):
                    pass
                self.process = None
            raise RuntimeError("Plover worker stopped responding.")


plover_worker = PloverWorker()


class SavedLog(BaseModel):
    name: str
    header: Dict[str, Any]
    events: List[Dict[str, Any]]


class HelperDump(BaseModel):
    name: str
    text: str


class CustomFile(BaseModel):
    name: str
    revision: str


class PloverReplay(BaseModel):
    profile: str = "lapwing"
    strokes: List[str]
    # The files the app's dictionary snapshot actually loaded, lowest priority first.
    files: List[CustomFile] = []


@router.get("/api/debug/config")
def get_debug_config():
    enabled = debug_enabled()
    return {"enabled": enabled, "runs_dir": str(runs_dir()) if enabled else None,
            "plover": enabled and plover_worker.available()}


@router.post("/api/debug/logs")
def save_log(body: SavedLog):
    if not debug_enabled():
        raise HTTPException(status_code=404, detail="Debug tools are disabled.")
    if not LOG_NAME.match(body.name):
        raise HTTPException(status_code=400, detail="Invalid log name.")
    if len(body.events) > MAX_LOG_EVENTS:
        raise HTTPException(status_code=413, detail=f"{len(body.events)} events; save at most {MAX_LOG_EVENTS} at a time.")
    lines = "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in [body.header, *body.events])
    return {"path": str(_write_new(body.name, "jsonl", lines)), "written": len(body.events)}


def _write_new(name: str, extension: str, content: str) -> Path:
    folder = runs_dir()
    with _write_lock:
        folder.mkdir(parents=True, exist_ok=True)
        # Each save is a new file; never append to or replace an earlier one.
        for n in range(1, 1000):
            path = folder / (f"{name}.{extension}" if n == 1 else f"{name}-{n}.{extension}")
            try:
                with open(path, "x", encoding="utf-8") as handle:
                    handle.write(content)
                return path
            except FileExistsError:
                continue
    raise HTTPException(status_code=409, detail="Too many logs with this name.")


@router.post("/api/debug/helper-dump")
def save_helper_dump(body: HelperDump):
    """The Helper's lookups for one paragraph, as readable text."""
    if not debug_enabled():
        raise HTTPException(status_code=404, detail="Debug tools are disabled.")
    if not LOG_NAME.match(body.name):
        raise HTTPException(status_code=400, detail="Invalid log name.")
    if len(body.text) > 5_000_000:
        raise HTTPException(status_code=413, detail="Helper dump is too large.")
    return {"path": str(_write_new(body.name, "txt", body.text))}


def _replay_files(profile: str, theory: str, files) -> list:
    """JSON paths for Plover, exactly the revisions the app translated with."""
    if steno_dictionaries.is_modify(profile):
        directory, paths = steno_dictionaries.folder(profile), []
        for row in files:
            try:
                _content, _entries, digest = steno_dictionaries.read_dictionary(directory, row.name)
            except (HTTPException, OSError):
                digest = None
            if digest != row.revision:
                # Never compare against different data than the app translated with.
                raise HTTPException(status_code=409, detail=f"{row.name}: dictionary changed since the app loaded it; reload dictionaries")
            paths.append(str(directory / row.name))
        return paths
    downloaded = steno_dictionaries.downloaded_stack(theory, base_userdata_dir=steno_dictionaries.userdata_dir)
    if downloaded is None:
        raise HTTPException(status_code=409, detail=f"{theory.capitalize()} dictionaries are not downloaded yet")
    by_name = {name: digest for name, _raw, _entries, digest in downloaded}
    tdir = steno_dictionaries.theory_dir(theory, base_userdata_dir=steno_dictionaries.userdata_dir)
    for row in files:
        if by_name.get(row.name) != row.revision:
            raise HTTPException(status_code=409, detail="Downloaded dictionaries changed since the app loaded them; reload dictionaries")
        paths.append(str(tdir / row.name))
    return paths


@router.post("/api/debug/plover/translate")
def plover_translate(body: PloverReplay):
    if not debug_enabled():
        raise HTTPException(status_code=404, detail="Debug tools are disabled.")
    if not plover_worker.available():
        raise HTTPException(status_code=503, detail=f"Plover reference not found: {PLOVER_PYTHON}")
    if body.profile not in ("lapwing", "lapwing_modify", "plover", "plover_modify"):
        raise HTTPException(status_code=422, detail="Choose a Lapwing or Plover dictionary profile")
    if len(body.strokes) > MAX_REPLAY_STROKES:
        raise HTTPException(status_code=413, detail=f"{len(body.strokes)} strokes; Plover replay is limited to {MAX_REPLAY_STROKES}")
    theory = steno_dictionaries.theory_of(body.profile)
    paths = _replay_files(body.profile, theory, body.files[:steno_dictionaries.MAX_FILES])
    try:
        reply = plover_worker.run({"theory": theory, "dictionaries": paths,
                                   "sequences": [{"id": "live", "strokes": body.strokes}]})
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    if "error" in reply:
        raise HTTPException(status_code=500, detail=reply["error"])
    steps = reply["results"][0]["steps"]
    return {"plover_version": reply["plover_version"], "theory": reply["theory"], "dictionaries": reply["dictionaries"],
            "text": steps[-1]["text"] if steps else "", "steps": steps,
            "unsupported_keys": [key for step in steps for key in step.get("unsupported_keys", [])]}
