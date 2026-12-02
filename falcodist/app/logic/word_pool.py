"""The bundled English word pool, read only. Picking is the browser's (ui/js/random).

The pool ships as one read-only SQLite file, app/wordlists/english.sqlite
(code/build_word_pool.py). A pool is an id range, first_id .. first_id + size - 1:
the frequency pools ("500" .. "60k") share the range from id 1, so each is a
prefix of the next, and "310k" has its own range.

The server only stores words. Which words a run gets is rolled in the browser
(ui/js/random/word-streams.js) from pools(); it then asks words() for those ids.
"""

import sqlite3
from contextlib import closing
from functools import lru_cache
from pathlib import Path
from typing import Dict, List, Tuple

POOL_PATH = Path(__file__).resolve().parent.parent / "wordlists" / "english.sqlite"
MAX_BATCH = 5000
_CHUNK = 500


def _pool() -> sqlite3.Connection:
    return sqlite3.connect(f"file:{POOL_PATH.as_posix()}?mode=ro", uri=True)


@lru_cache(maxsize=1)
def _pools() -> Tuple[Dict[str, int], ...]:
    found, last = [], {}
    with closing(_pool()) as conn:
        for name, first_id, size in conn.execute("SELECT name, first_id, size FROM pools ORDER BY position"):
            found.append({"name": name, "first_id": first_id, "size": size, "older": last.get(first_id, 0)})
            last[first_id] = size
    return tuple(found)


def pools() -> List[Dict[str, int]]:
    """Each pool as {name, first_id, size, older}, in the database's order; older is the size of the pool before it in its range."""
    return [dict(pool) for pool in _pools()]


def tier_sizes() -> Dict[str, int]:
    """Pool name -> word count, in the database's order."""
    return {pool["name"]: pool["size"] for pool in _pools()}


@lru_cache(maxsize=1)
def _last_id() -> int:
    return max(pool["first_id"] + pool["size"] - 1 for pool in _pools())


def words(ids: List[int]) -> List[str]:
    """The words of `ids`, in the same order; ValueError for an id outside the pool or too many ids."""
    if not 1 <= len(ids) <= MAX_BATCH:
        raise ValueError(f"ask for 1..{MAX_BATCH} words")
    last = _last_id()
    if any(not 1 <= word_id <= last for word_id in ids):
        raise ValueError(f"word ids run 1..{last}")
    found: Dict[int, str] = {}
    wanted = sorted(set(ids))
    with closing(_pool()) as conn:
        for start in range(0, len(wanted), _CHUNK):
            chunk = wanted[start:start + _CHUNK]
            found.update(conn.execute(f"SELECT id, word FROM words WHERE id IN ({','.join('?' * len(chunk))})", chunk))
    return [found[word_id] for word_id in ids]
