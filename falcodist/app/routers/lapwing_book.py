"""Local host for the Lapwing for Beginners book.

The book is an mdBook; it is not built. Under /lapwing-book/ every page name
(``Chapter-09.html``) answers with one reader shell (ui/lapwing-book.html) that
renders the chapter's markdown in the page. A markdown name (``SUMMARY.md``,
``Chapter-09.md``) answers with that page from the bundled database
(curriculum/lapwing-book.sqlite, code/build_lapwing_book.py), at the same
relative path the published site uses. The book's pictures and theme are the
app's own (ui/js/lapwing-book/, ui/css/lapwing-book.css). Drill links
(``practice/…``) never reach here: the page opens the drill in the app.
"""

import sqlite3
from contextlib import closing

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, Response

from ..config import base_dir, lapwing_book_db

router = APIRouter(prefix="/lapwing-book", tags=["lapwing_book"])

_SHELL = base_dir / "ui" / "lapwing-book.html"


def _page(name: str) -> str:
    if not lapwing_book_db.is_file():
        raise HTTPException(status_code=404)
    try:
        with closing(sqlite3.connect(f"{lapwing_book_db.resolve().as_uri()}?mode=ro", uri=True)) as conn:
            row = conn.execute("SELECT body FROM pages WHERE name = ?", (name,)).fetchone()
    except sqlite3.Error as err:
        print(f"[LapwingBook] Error reading {lapwing_book_db.name}: {err}")
        raise HTTPException(status_code=500) from err
    if row is None:
        raise HTTPException(status_code=404)
    return row[0]


@router.get("/", include_in_schema=False)
@router.get("/{path:path}", include_in_schema=False)
def book_file(path: str = ""):
    if "/" in path:
        raise HTTPException(status_code=404)
    if path == "" or path.endswith(".html"):
        return FileResponse(_SHELL, media_type="text/html; charset=utf-8")
    if path.endswith(".md"):
        return Response(_page(path), media_type="text/markdown; charset=utf-8")
    raise HTTPException(status_code=404)
