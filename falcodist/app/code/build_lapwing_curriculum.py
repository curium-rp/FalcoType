"""Build the bundled Lapwing drill curriculum (app/curriculum/lapwing.sqlite).

    python build_lapwing_curriculum.py <folder with manifest.json and the drill .txt files>

manifest.json names the chapters (practice groups) and their drills; each drill
.txt holds one "word<TAB>outline" row per line. A drill keeps its file name: the
book's drill links (practice/9-right-v.txt) find their drill by it. The database is plain
uncompressed SQLite; logic/lapwing_curriculum.py reads it.
"""

import json
import sqlite3
import sys
from pathlib import Path

TARGET = Path(__file__).resolve().parent.parent / "curriculum" / "lapwing.sqlite"


def rows(path: Path):
    for line in path.read_text(encoding="utf-8").splitlines():
        parts = line.strip().split("\t")
        if len(parts) == 2 and parts[0].strip() and parts[1].strip():
            yield parts[0].strip(), parts[1].strip()


def build(source: Path, target: Path = TARGET) -> None:
    manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    temporary = target.with_suffix(".building")
    temporary.unlink(missing_ok=True)
    conn = sqlite3.connect(temporary)
    try:
        conn.executescript("""
            CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE chapters (chapter_num INTEGER PRIMARY KEY, position INTEGER NOT NULL,
                group_name TEXT NOT NULL UNIQUE, title TEXT NOT NULL);
            CREATE TABLE drills (chapter_num INTEGER NOT NULL REFERENCES chapters(chapter_num), position INTEGER NOT NULL,
                name TEXT NOT NULL, file TEXT NOT NULL UNIQUE, PRIMARY KEY (chapter_num, position)) WITHOUT ROWID;
            CREATE TABLE words (chapter_num INTEGER NOT NULL, drill INTEGER NOT NULL, row INTEGER NOT NULL,
                word TEXT NOT NULL, outline TEXT NOT NULL, PRIMARY KEY (chapter_num, drill, row)) WITHOUT ROWID;
        """)
        conn.executemany("INSERT INTO meta VALUES (?, ?)", [(key, str(manifest[key])) for key in ("bundle_name", "version", "chapter_range")])
        total = 0
        for order, chapter in enumerate(manifest["chapters"]):
            num = chapter["chapter_num"]
            conn.execute("INSERT INTO chapters VALUES (?, ?, ?, ?)", (num, order, chapter["group_name"], chapter["title"]))
            for position, drill in enumerate(chapter["drills"], start=1):
                conn.execute("INSERT INTO drills VALUES (?, ?, ?, ?)", (num, position, drill["name"], drill["file"]))
                found = list(rows(source / drill["file"]))
                conn.executemany("INSERT INTO words VALUES (?, ?, ?, ?, ?)",
                                 ((num, position, index, word, outline) for index, (word, outline) in enumerate(found)))
                total += len(found)
        conn.commit()
        conn.execute("VACUUM")
    finally:
        conn.close()
    temporary.replace(target)
    print(f"{target.name}: {len(manifest['chapters'])} chapters, {total} rows")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    build(Path(sys.argv[1]))
