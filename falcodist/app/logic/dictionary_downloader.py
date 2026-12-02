"""On-demand upstream GitHub dictionary downloader and local status tracker.

Downloads theory dictionaries (Plover / Lapwing) directly from their upstream
GitHub repositories into ``userdata/theory/<theory>/`` and stores shared wordlists
(``american_english_words.txt``) in ``userdata/theory/share/``. Tracks upstream
commit SHAs in ``meta.json`` so users can manually check for and apply updates,
while preserving a local starter ``user.json``.
"""

from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import threading
import urllib.error
import urllib.parse
import urllib.request

from .. import config

THEORIES = {
    "plover": {
        "repo": "opensteno/plover",
        "branch": "main",
        "path": "plover/assets",
        "core_json": ["main.json", "commands.json"],
        "files": {
            "main.json",
            "commands.json",
            "american_english_words.txt",
        },
    },
    "lapwing": {
        "repo": "aerickt/plover-lapwing-aio",
        "branch": "main",
        "path": "plover_lapwing/dictionaries",
        "core_json": [
            "lapwing-base.json",
            "lapwing-proper-nouns.json",
            "lapwing-uk-additions.json",
            "lapwing-numbers.json",
            "lapwing-commands.json",
        ],
        "files": {
            "lapwing-base.json",
            "lapwing-proper-nouns.json",
            "lapwing-uk-additions.json",
            "lapwing-numbers.json",
            "lapwing-commands.json",
            "abby-left-hand-modifiers.py",
            "emily-modifiers.py",
            "emily-symbols.py",
            "jeff-phrasing.py",
            "lapwing-movement.modal",
            "american_english_words.txt",
        },
    },
}

SHARED_FILES = {"american_english_words.txt"}
# Highest priority first (matches Plover / Lapwing AIO defaults).
DEFAULT_ORDER = {
    "lapwing": (
        "user.json",
        "jeff-phrasing.py",
        "abby-left-hand-modifiers.py",
        "emily-modifiers.py",
        "emily-symbols.py",
        "lapwing-movement.modal",
        "lapwing-commands.json",
        "lapwing-numbers.json",
        "lapwing-uk-additions.json",
        "lapwing-proper-nouns.json",
        "lapwing-base.json",
    ),
    "plover": (
        "user.json",
        "commands.json",
        "main.json",
    ),
}
_DOWNLOAD_LOCK = threading.Lock()


def _validate_theory(theory: str) -> dict:
    spec = THEORIES.get(theory)
    if spec is None:
        raise ValueError(f"Unknown theory: {theory}")
    return spec


def _userdata_root(base_userdata_dir=None) -> Path:
    return Path(config.userdata_dir if base_userdata_dir is None else base_userdata_dir)


def theory_dir(theory: str, base_userdata_dir=None) -> Path:
    _validate_theory(theory)
    return _userdata_root(base_userdata_dir) / "theory" / theory


def share_dir(base_userdata_dir=None) -> Path:
    return _userdata_root(base_userdata_dir) / "theory" / "share"


def _write_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.part")
    temporary.write_bytes(data)
    temporary.replace(path)


def _read_meta(directory: Path) -> dict:
    meta_path = directory / "meta.json"
    if not meta_path.is_file():
        return {}
    try:
        data = json.loads(meta_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_meta(directory: Path, payload: dict) -> None:
    encoded = (json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    _write_atomic(directory / "meta.json", encoded)


def ensure_user_json(directory: Path) -> bool:
    """Create starter user.json only if missing; never overwrite user edits."""
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / "user.json"
    if target.exists():
        return False
    _write_atomic(target, b"{}\n")
    return True


def _headers(accept: str = "application/vnd.github+json") -> dict:
    return {"Accept": accept, "User-Agent": config.APP_NAME}


def _http_error_message(exc: urllib.error.HTTPError, context: str) -> str:
    if exc.code == 403 and exc.headers and exc.headers.get("X-RateLimit-Remaining") == "0":
        return f"{context}: GitHub API rate limit reached; try again later"
    if exc.code == 403:
        return f"{context}: GitHub access forbidden or rate-limited (HTTP 403)"
    if exc.code == 404:
        return f"{context}: upstream GitHub path not found (HTTP 404)"
    return f"{context}: GitHub returned HTTP {exc.code}"


def _github_json(url: str):
    request = urllib.request.Request(url, headers=_headers())
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:
        raise RuntimeError(_http_error_message(exc, "GitHub API error")) from exc
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        raise RuntimeError(f"Could not reach GitHub: {exc}") from exc


def _download_bytes(url: str) -> bytes:
    request = urllib.request.Request(url, headers=_headers("*/*"))
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.read()
    except urllib.error.HTTPError as exc:
        raise RuntimeError(_http_error_message(exc, f"Download failed ({url})")) from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise RuntimeError(f"Download failed ({url}): {exc}") from exc


def _latest_commit(spec: dict) -> tuple[str, str, str]:
    params = urllib.parse.urlencode({
        "path": spec["path"],
        "sha": spec["branch"],
        "per_page": "1",
    })
    url = f"https://api.github.com/repos/{spec['repo']}/commits?{params}"
    payload = _github_json(url)
    if not isinstance(payload, list) or not payload:
        raise RuntimeError(f"No commits returned for {spec['repo']}/{spec['path']}")
    head = payload[0]
    commit = head.get("commit") if isinstance(head, dict) else {}
    committer = commit.get("committer") or commit.get("author") or {}
    sha = str(head.get("sha") or "")
    if not sha:
        raise RuntimeError("Upstream commit response did not include a commit SHA")
    date = str(committer.get("date") or "")
    message = str(commit.get("message") or "").splitlines()[0] if commit.get("message") else ""
    return sha, date, message


def _validate_json_dict(name: str, data: bytes) -> dict:
    try:
        parsed = json.loads(data.decode("utf-8-sig"))
    except (ValueError, UnicodeError) as exc:
        raise RuntimeError(f"{name}: downloaded file is not valid UTF-8 JSON") from exc
    if not isinstance(parsed, dict) or any(
        not isinstance(k, str) or not k.strip() or not isinstance(v, str)
        for k, v in parsed.items()
    ):
        raise RuntimeError(f"{name}: expected a JSON object mapping outlines to strings")
    return parsed


def get_status(theory: str, base_userdata_dir=None) -> dict:
    """Return local installation status without making any network request."""
    spec = _validate_theory(theory)
    directory = theory_dir(theory, base_userdata_dir)
    shared = share_dir(base_userdata_dir)
    meta = _read_meta(directory)
    missing = [name for name in spec["core_json"] if not (directory / name).is_file()]
    installed = len(missing) == 0
    commit_sha = str(meta.get("commit_sha") or "")
    files = meta.get("files") if isinstance(meta.get("files"), list) else []
    return {
        "theory": theory,
        "installed": installed,
        "folder": str(directory),
        "share_folder": str(shared),
        "repo": spec["repo"],
        "branch": spec["branch"],
        "path": spec["path"],
        "commit_sha": commit_sha,
        "short_sha": commit_sha[:7] if commit_sha else "",
        "commit_date": str(meta.get("commit_date") or ""),
        "downloaded_at": str(meta.get("downloaded_at") or ""),
        "files": files,
        "missing": missing,
        "user_json_exists": (directory / "user.json").is_file(),
    }


def check_update(theory: str, base_userdata_dir=None) -> dict:
    """Manually query GitHub for the latest commit touching this theory's folder."""
    spec = _validate_theory(theory)
    status = get_status(theory, base_userdata_dir)
    latest_sha, latest_date, latest_message = _latest_commit(spec)
    current_sha = status["commit_sha"]
    update_available = (not status["installed"]) or (current_sha != latest_sha)
    return {
        "theory": theory,
        "installed": status["installed"],
        "current_sha": current_sha,
        "current_short_sha": status["short_sha"],
        "latest_sha": latest_sha,
        "latest_short_sha": latest_sha[:7],
        "latest_date": latest_date,
        "latest_message": latest_message,
        "update_available": update_available,
    }


def download_theory(theory: str, base_userdata_dir=None) -> dict:
    """Fetch a theory's upstream files pinned to the latest commit and update meta.json."""
    spec = _validate_theory(theory)
    with _DOWNLOAD_LOCK:
        commit_sha, commit_date, _message = _latest_commit(spec)
        contents_url = (
            f"https://api.github.com/repos/{spec['repo']}/contents/"
            f"{urllib.parse.quote(spec['path'])}?ref={urllib.parse.quote(commit_sha)}"
        )
        items = _github_json(contents_url)
        if not isinstance(items, list):
            raise RuntimeError(f"Unexpected GitHub contents response for {theory}")

        directory = theory_dir(theory, base_userdata_dir)
        shared = share_dir(base_userdata_dir)
        share_meta = _read_meta(shared)
        share_files_meta = share_meta.get("files") if isinstance(share_meta.get("files"), dict) else {}
        share_dirty = False
        recorded_files = []

        for item in items:
            if not isinstance(item, dict) or item.get("type") != "file":
                continue
            name = str(item.get("name") or "")
            if name not in spec["files"]:
                continue
            blob_sha = str(item.get("sha") or "")
            is_shared = name in SHARED_FILES
            dest = (shared / name) if is_shared else (directory / name)
            location = "share" if is_shared else "theory"

            if is_shared and dest.is_file():
                cached = share_files_meta.get(name)
                if isinstance(cached, dict) and cached.get("sha") == blob_sha and blob_sha:
                    recorded_files.append({
                        "name": name,
                        "sha": blob_sha,
                        "size": dest.stat().st_size,
                        "location": location,
                    })
                    continue

            download_url = str(item.get("download_url") or "")
            if not download_url:
                download_url = (
                    f"https://raw.githubusercontent.com/{spec['repo']}/"
                    f"{commit_sha}/{spec['path']}/{urllib.parse.quote(name)}"
                )
            data = _download_bytes(download_url)
            if name.lower().endswith(".json"):
                _validate_json_dict(name, data)
            _write_atomic(dest, data)

            if is_shared:
                share_files_meta[name] = {
                    "sha": blob_sha,
                    "size": len(data),
                    "source_repo": spec["repo"],
                    "commit_sha": commit_sha,
                }
                share_dirty = True

            recorded_files.append({
                "name": name,
                "sha": blob_sha,
                "size": len(data),
                "location": location,
            })

        missing = [name for name in spec["core_json"] if not (directory / name).is_file()]
        if missing:
            raise RuntimeError(f"Missing core {theory} files from upstream: {', '.join(missing)}")

        now_iso = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
        if share_dirty:
            _write_meta(shared, {"updated_at": now_iso, "files": share_files_meta})

        ensure_user_json(directory)
        _write_meta(directory, {
            "theory": theory,
            "repo": spec["repo"],
            "branch": spec["branch"],
            "path": spec["path"],
            "commit_sha": commit_sha,
            "commit_date": commit_date,
            "downloaded_at": now_iso,
            "files": recorded_files,
        })
        return get_status(theory, base_userdata_dir)


def downloaded_stack(theory: str, base_userdata_dir=None):
    """Return [(name, content_bytes, entries, sha256_hex), ...] if core JSONs are installed."""
    spec = _validate_theory(theory)
    directory = theory_dir(theory, base_userdata_dir)
    if not directory.is_dir():
        return None
    core_paths = [directory / name for name in spec["core_json"]]
    if not all(path.is_file() for path in core_paths):
        return None
    core_names = {p.name.casefold() for p in core_paths}
    extra_paths = sorted(
        (
            p for p in directory.iterdir()
            if p.is_file()
            and p.suffix.lower() == ".json"
            and p.name.casefold() != "meta.json"
            and p.name.casefold() not in core_names
        ),
        key=lambda p: (p.name.casefold(), p.name),
    )
    stack = []
    for path in [*core_paths, *extra_paths]:
        content = path.read_bytes()
        entries = json.loads(content.decode("utf-8-sig"))
        if not isinstance(entries, dict) or any(
            not isinstance(k, str) or not k.strip() or not isinstance(v, str)
            for k, v in entries.items()
        ):
            raise RuntimeError(f"{path.name}: expected an object mapping outlines to translation strings")
        stack.append((path.name, content, entries, hashlib.sha256(content).hexdigest()))
    return stack
