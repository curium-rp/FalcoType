"""Reach the Reader's source through its shared-files list, never by guessed paths.

LocalReader-Plus lists in dist/shared_files.json every file FalcoType uses. A file
not on the list cannot be loaded here, so a rename in the Reader fails at import
time (and in test/bridge) instead of on first use."""

import importlib.util
import json
import os
import sys
from functools import lru_cache
from pathlib import Path

READER_DIST = Path(os.environ.get("FALCOTYPE_READER_DIR", Path(__file__).resolve().parents[3] / "LocalReader-Plus")) / "dist"
SHARED_FILES = READER_DIST / "shared_files.json"


@lru_cache(maxsize=1)
def shared_files():
    """The Reader's shared-files list."""
    try:
        return json.loads(SHARED_FILES.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ImportError(f"LocalReader shared-files list is unavailable: {SHARED_FILES}") from error


def shared_path(group, name=None):
    """A listed file's path relative to dist/; `name` picks from a group, none for a single entry."""
    entry = shared_files()[group]
    if name is None:
        return entry
    try:
        return entry[name]
    except KeyError:
        raise KeyError(f"{name!r} is not on the Reader's shared-files list ({group})") from None


def reader_file(group, name=None):
    return READER_DIST / shared_path(group, name)


def reader_python():
    """The interpreter the reader runs on: its own .venv when present, else FalcoType's."""
    own = READER_DIST / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if own.is_file():
        return str(own)
    if getattr(sys, "frozen", False):
        raise RuntimeError("The EPUB launcher needs a Python runtime, not the packaged executable.")
    return sys.executable


def load_speech_core():
    """Import the Reader's speech_core package as `speech_core`, once per process.

    A real package import (not load_reader_module's private copy), so its own
    relative imports work and FalcoType shares one engine module with any Reader
    code loaded alongside it."""
    if "speech_core" in sys.modules:
        return sys.modules["speech_core"]
    root = reader_file("python_packages", "speech_core")
    spec = importlib.util.spec_from_file_location("speech_core", root / "__init__.py",
                                                  submodule_search_locations=[str(root)])
    if spec is None or spec.loader is None or not (root / "__init__.py").is_file():
        raise ImportError(f"LocalReader shared module is unavailable: {root}")
    module = importlib.util.module_from_spec(spec)
    sys.modules["speech_core"] = module
    try:
        spec.loader.exec_module(module)
    except Exception:
        sys.modules.pop("speech_core", None)
        raise
    return module


def load_reader_module(name: str, shared_name: str):
    """Load a listed Reader module in private globals, preserving its original resource paths."""
    source = reader_file("python_modules", shared_name)
    if not source.is_file():
        raise ImportError(f"LocalReader shared module is unavailable: {source}")
    spec = importlib.util.spec_from_file_location(name, source)
    if spec is None or spec.loader is None:
        raise ImportError(f"Cannot load LocalReader shared module: {source}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    try:
        spec.loader.exec_module(module)
    except Exception:
        sys.modules.pop(name, None)
        raise
    return module
