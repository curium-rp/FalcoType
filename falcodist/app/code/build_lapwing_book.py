"""Build the bundled Lapwing for Beginners book (app/curriculum/lapwing-book.sqlite).

    python build_lapwing_book.py <folder with SUMMARY.md and the book's .md pages>

The book is *Lapwing for Beginners* by aerick
(https://github.com/aerickt/lapwing-for-beginners, commit 46b53e1, published at
https://lapwing.aerick.ca), GPL-3.0: its licence ships beside the database as
curriculum/LICENSE-lapwing-book.txt. The folder holds FalcoType's edited copy of
the pages (kept out of the app, in the cache); every .md in it but README.md
(notes on the copy) becomes one row, under its file name. The database is plain
uncompressed SQLite; routers/lapwing_book.py serves it at /lapwing-book/.
"""

import sqlite3
import sys
from pathlib import Path

CURRICULUM = Path(__file__).resolve().parent.parent / "curriculum"
TARGET = CURRICULUM / "lapwing-book.sqlite"
LICENSE = CURRICULUM / "LICENSE-lapwing-book.txt"
META = {
    "title": "Lapwing for Beginners",
    "author": "aerick",
    "source": "https://github.com/aerickt/lapwing-for-beginners",
    "commit": "46b53e1ebec3b19fb402da046d6dc0a13b530787",
    "license": "GPL-3.0",
}


def build(source: Path, target: Path = TARGET) -> None:
    pages = sorted(path for path in source.glob("*.md") if path.name != "README.md")
    if not any(path.name == "SUMMARY.md" for path in pages):
        raise SystemExit(f"{source}: no SUMMARY.md")
    temporary = target.with_suffix(".building")
    temporary.unlink(missing_ok=True)
    conn = sqlite3.connect(temporary)
    try:
        conn.executescript("""
            CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE pages (name TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID;
        """)
        conn.executemany("INSERT INTO meta VALUES (?, ?)", META.items())
        # Pages keep LF line ends whatever the folder's checkout uses.
        conn.executemany("INSERT INTO pages VALUES (?, ?)",
                         ((path.name, path.read_text(encoding="utf-8").replace("\r\n", "\n")) for path in pages))
        conn.commit()
        conn.execute("VACUUM")
    finally:
        conn.close()
    temporary.replace(target)
    licence = source / "LICENSE"
    if licence.is_file():
        LICENSE.write_bytes(licence.read_bytes())
    print(f"{target.name}: {len(pages)} pages")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    build(Path(sys.argv[1]))
