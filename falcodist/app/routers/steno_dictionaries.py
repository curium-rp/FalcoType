"""Dictionary profiles; the frontend remains the translator and resolver.

A profile is a theory plus where its dictionaries come from:
- Standard (``lapwing``, ``plover``): on-demand downloaded files in
  ``userdata/theory/<theory>/``.
- Modify (``lapwing_modify``, ``plover_modify``): only the user's JSON files in
  ``userdata/dictionaries/<profile>/``.
Both serve the same manifest and per-file JSON, so the frontend has one loader.
"""
import hashlib
import json
from functools import lru_cache
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response

from ..config import userdata_dir
from ..logic import settings_store
from ..logic.dictionary_downloader import (
    DEFAULT_ORDER,
    check_update,
    download_theory,
    downloaded_stack,
    ensure_user_json,
    get_status,
    share_dir,
    theory_dir,
)
from ..logic.lapwing_extras import load_lapwing_extras
from ..logic.reader_paths import load_reader_module

router = APIRouter(prefix="/api/steno/dictionaries", tags=["steno"])
Profile = Literal["lapwing", "lapwing_modify", "plover", "plover_modify"]
Theory = Literal["lapwing", "plover"]
MAX_BYTES = 16 * 1024 * 1024
MAX_TOTAL_BYTES = 64 * 1024 * 1024
MAX_FILES = 32


def theory_of(profile: str) -> str:
    return profile.removesuffix("_modify")


def is_modify(profile: str) -> bool:
    if profile not in ("lapwing", "lapwing_modify", "plover", "plover_modify"):
        raise HTTPException(422, "Choose a Lapwing or Plover dictionary profile")
    return profile.endswith("_modify")


def folder(profile: str) -> Path:
    if not is_modify(profile):
        raise HTTPException(422, "Standard dictionaries live in userdata/theory; choose a Modify profile to use your own folder")
    return Path(userdata_dir) / "dictionaries" / profile


# --- User Modify stacks --------------------------------------------------------

def read_dictionary(directory: Path, name: str):
    target = directory / name
    if Path(name).name != name or not name.lower().endswith(".json") or target.resolve().parent != directory.resolve() or not target.is_file():
        raise HTTPException(404, "Dictionary file not found")
    if target.stat().st_size > MAX_BYTES:
        raise HTTPException(422, f"{name}: dictionary exceeds 16 MB")
    content = target.read_bytes()
    if len(content) > MAX_BYTES:
        raise HTTPException(422, f"{name}: dictionary exceeds 16 MB")
    try:
        entries = json.loads(content.decode("utf-8-sig"))
    except (ValueError, UnicodeError) as exc:
        raise HTTPException(422, f"{name}: invalid UTF-8 JSON dictionary") from exc
    if not isinstance(entries, dict) or any(not isinstance(k, str) or not k.strip() or not isinstance(v, str) for k, v in entries.items()):
        raise HTTPException(422, f"{name}: expected an object mapping outlines to translation strings")
    return content, entries, hashlib.sha256(content).hexdigest()


def user_files(directory: Path):
    if not directory.is_dir():
        return []
    # Later names override earlier names.
    return sorted((p for p in directory.iterdir() if p.is_file() and p.suffix.lower() == ".json"), key=lambda p: (p.name.casefold(), p.name))


def user_manifest(profile: str):
    directory = folder(profile)
    files, errors, total = [], [], 0
    paths = user_files(directory)
    if len(paths) > MAX_FILES:
        errors.append(f"At most {MAX_FILES} JSON dictionaries can be loaded per profile")
        paths = []
    for item in paths:
        try:
            content, entries, digest = read_dictionary(directory, item.name)
        except HTTPException as exc:
            errors.append(str(exc.detail)); continue
        except OSError:
            errors.append(f"{item.name}: file could not be read"); continue
        total += len(content)
        if total > MAX_TOTAL_BYTES:
            errors.append("Dictionaries exceed 64 MB in total"); break
        files.append({"name": item.name, "revision": digest, "entries": len(entries)})
    return {"folder": str(directory), "files": files, "errors": errors}


def _saved_order(profile: str) -> list[str]:
    try:
        zone = settings_store.read_zone("app.steno_theory")
        order = zone.get("dictionary_order") or {}
        items = order.get(profile) or []
        return [str(name) for name in items if isinstance(name, str)]
    except Exception:
        return []


def _disabled_set(profile: str) -> set[str]:
    try:
        zone = settings_store.read_zone("app.steno_theory")
        disabled = zone.get("dictionary_disabled") or {}
        items = disabled.get(profile) or []
        return {str(name).casefold() for name in items if isinstance(name, str)}
    except Exception:
        return set()


def _effective_disabled(profile: str, theory: str, names: list[str]) -> set[str]:
    """Return explicitly disabled names plus any extra Standard-folder files not yet enabled."""
    disabled = _disabled_set(profile)
    if profile.endswith("_modify"):
        return disabled
    known = {n.casefold() for n in DEFAULT_ORDER.get(theory, ())} | {n.casefold() for n in _saved_order(profile)}
    return disabled | {n.casefold() for n in names if n.casefold() not in known}


def sort_priority(names: list[str], preferred) -> list[str]:
    """Order names highest-priority-first using preferred list, appending extras alphabetically."""
    rank = {name.casefold(): index for index, name in enumerate(preferred)}
    return sorted(names, key=lambda n: (0, rank[n.casefold()], n) if n.casefold() in rank else (1, n.casefold(), n))


def _order_for_load(items: list, profile: str, theory: str, name_fn) -> list:
    """Return items lowest-priority-first for loading (steno-dict.js applies later items last)."""
    saved = _saved_order(profile)
    if profile.endswith("_modify") and not saved:
        return items
    preferred = saved or DEFAULT_ORDER.get(theory, ())
    if not preferred:
        return items
    high_to_low = sort_priority([name_fn(it) for it in items], preferred)
    load_rank = {name.casefold(): i for i, name in enumerate(reversed(high_to_low))}
    return sorted(items, key=lambda it: load_rank.get(name_fn(it).casefold(), 0))


# --- Upstream GitHub Source Routes --------------------------------------------
# Registered before /{profile} so "source" and "order" are never treated as profile names.

@router.get("/order/{profile}")
def dictionary_order(profile: Profile):
    modify, theory = is_modify(profile), theory_of(profile)
    default_order = list(DEFAULT_ORDER.get(theory, ()))
    standard_names = {name.casefold() for name in default_order}
    saved = _saved_order(profile)
    names: list[str] = []
    seen: set[str] = set()

    def add_name(name: str):
        key = name.casefold()
        if key not in seen:
            seen.add(key)
            names.append(name)

    if modify:
        directory = folder(profile)
        for p in user_files(directory):
            add_name(p.name)
        if directory.is_dir():
            for p in sorted(directory.iterdir(), key=lambda x: (x.name.casefold(), x.name)):
                if p.is_file() and p.suffix.lower() in (".py", ".modal"):
                    add_name(p.name)
        if theory == "lapwing":
            base_dir = theory_dir("lapwing", base_userdata_dir=userdata_dir)
            if base_dir.is_dir():
                for p in sorted(base_dir.iterdir(), key=lambda x: (x.name.casefold(), x.name)):
                    if p.is_file() and p.suffix.lower() in (".py", ".modal") and p.name.casefold() in standard_names:
                        add_name(p.name)
    else:
        downloaded = downloaded_stack(theory, base_userdata_dir=userdata_dir)
        if downloaded is not None:
            for item in downloaded:
                add_name(item[0])
            tdir = theory_dir(theory, base_userdata_dir=userdata_dir)
            for p in sorted(tdir.iterdir(), key=lambda x: (x.name.casefold(), x.name)):
                if p.is_file() and p.suffix.lower() in (".py", ".modal"):
                    add_name(p.name)

    items = sort_priority(names, saved or default_order)
    explicit_disabled = _disabled_set(profile)
    disabled = _effective_disabled(profile, theory, items)
    return {
        "profile": profile,
        "theory": theory,
        "items": items,
        "disabled": [name for name in items if name.casefold() in disabled],
        "default_order": default_order,
        "custom": bool(saved or explicit_disabled),
    }


@router.get("/source/share/wordlist")
def shared_wordlist():
    path = share_dir(base_userdata_dir=userdata_dir) / "american_english_words.txt"
    if not path.is_file():
        raise HTTPException(404, "Shared English wordlist is not downloaded yet")
    return Response(content=path.read_bytes(), media_type="text/plain; charset=utf-8")


@router.get("/source/lapwing/extras")
def lapwing_extras(profile: Literal["lapwing", "lapwing_modify"] = "lapwing"):
    return load_lapwing_extras(profile=profile, base_userdata_dir=userdata_dir, disabled=_disabled_set(profile))


@router.get("/source/{theory}")
def source_status(theory: Theory):
    return get_status(theory, base_userdata_dir=userdata_dir)


@router.post("/source/{theory}/check")
def source_check(theory: Theory):
    try:
        return check_update(theory, base_userdata_dir=userdata_dir)
    except RuntimeError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.post("/source/{theory}/download")
def source_download(theory: Theory):
    try:
        return download_theory(theory, base_userdata_dir=userdata_dir)
    except RuntimeError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.post("/source/{theory}/open")
def open_source_folder(theory: Theory):
    directory = theory_dir(theory, base_userdata_dir=userdata_dir)
    try:
        directory.mkdir(parents=True, exist_ok=True)
        if not _shell().open_path_in_os(str(directory)):
            raise HTTPException(503, "Could not open the theory folder")
    except (OSError, ImportError) as exc:
        raise HTTPException(503, "Could not open the theory folder") from exc
    return {"status": "opened", "folder": str(directory)}


# --- Routes --------------------------------------------------------------------

@router.get("/{profile}")
def manifest(profile: Profile):
    modify, theory = is_modify(profile), theory_of(profile)
    if modify:
        disabled = _disabled_set(profile)
        body = user_manifest(profile)
        active = [f for f in body["files"] if f["name"].casefold() not in disabled]
        body["files"] = _order_for_load(active, profile, theory, lambda f: f["name"])
    else:
        tdir = theory_dir(theory, base_userdata_dir=userdata_dir)
        downloaded = downloaded_stack(theory, base_userdata_dir=userdata_dir)
        if downloaded is not None:
            disabled = _effective_disabled(profile, theory, [item[0] for item in downloaded])
            active = [item for item in downloaded if item[0].casefold() not in disabled]
            ordered = _order_for_load(active, profile, theory, lambda item: item[0])
            body = {
                "installed": True,
                "folder": str(tdir),
                "source": "downloaded",
                "files": [{"name": name, "revision": digest, "entries": len(entries)} for name, _raw, entries, digest in ordered],
                "errors": [],
            }
        else:
            body = {
                "installed": False,
                "folder": str(tdir),
                "source": "downloaded",
                "files": [],
                "errors": [],
            }
    return {"version": 2, "profile": profile, "theory": theory, "modify": modify, **body}


@router.get("/{profile}/file/{name}")
def dictionary_file(profile: Profile, name: str, revision: str = ""):
    if not is_modify(profile):
        theory = theory_of(profile)
        downloaded = downloaded_stack(theory, base_userdata_dir=userdata_dir)
        if downloaded is None:
            raise HTTPException(404, f"{theory.capitalize()} dictionaries are not downloaded yet")
        match = next((item for item in downloaded if item[0] == name), None)
        if match is None:
            raise HTTPException(404, "Dictionary file not found")
        if revision and revision != match[3]:
            raise HTTPException(409, "Dictionaries changed while loading; retry Reload")
        return Response(content=match[1].decode("utf-8-sig"), media_type="application/json")
    try:
        content, _entries, digest = read_dictionary(folder(profile), name)
    except OSError as exc:
        raise HTTPException(409, "Dictionary changed while loading; retry Reload") from exc
    if revision and revision != digest:
        raise HTTPException(409, "Dictionary changed while loading; retry Reload")
    return Response(content=content.decode("utf-8-sig"), media_type="application/json")


@router.post("/{profile}/starter")
def copy_standard_files(profile: Profile):
    """Write the theory's Standard files into a Modify folder, never over an existing file."""
    directory = folder(profile)
    theory = theory_of(profile)
    downloaded = downloaded_stack(theory, base_userdata_dir=userdata_dir)
    if downloaded is None:
        raise HTTPException(409, f"Download {theory.capitalize()} Standard dictionaries first before copying them")
    standard_names = {name.casefold() for name in DEFAULT_ORDER.get(theory, ())}
    stacks = [(name, entries) for name, _raw, entries, _digest in downloaded if not standard_names or name.casefold() in standard_names]
    written, kept = [], []
    try:
        directory.mkdir(parents=True, exist_ok=True)
        existing = {p.name.casefold() for p in directory.iterdir()}
        for name, entries in stacks:
            if name.casefold() in existing:
                kept.append(name); continue
            temporary = directory / f".{name}.part"
            temporary.write_text(json.dumps(entries, ensure_ascii=False, indent=0), encoding="utf-8")
            temporary.replace(directory / name)
            written.append(name)
        user_json_created = ensure_user_json(directory)
    except OSError as exc:
        raise HTTPException(503, "Could not write the Standard files into the dictionary folder") from exc
    return {"folder": str(directory), "written": written, "kept": kept, "user_json_created": user_json_created}


@lru_cache(maxsize=1)
def _shell():
    return load_reader_module("_falco_reader_shell_paths", "shell_paths")


@router.post("/{profile}/open")
def open_dictionary_folder(profile: Profile):
    directory = folder(profile)
    try:
        directory.mkdir(parents=True, exist_ok=True)
        if not _shell().open_path_in_os(str(directory)):
            raise HTTPException(503, "Could not open the dictionary folder")
    except (OSError, ImportError) as exc:
        raise HTTPException(503, "Could not open the dictionary folder") from exc
    return {"status": "opened", "folder": str(directory)}
