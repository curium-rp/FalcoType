"""Build the bundled English word pool (app/wordlists/english.sqlite).

    python build_word_pool.py <BNC_COCA_lists.xlsx> <english_500k.json> [--json-out <folder>] [--theory lapwing] [--workers 4]

Every pool word can be typed on Steno: each word is looked up the way English on
Steno looks it up (scan_word_pool.mjs, the theory's bundled dictionaries), and a
word whose hint is only fingerspelled is left out.

Frequency pools come from the BNC/COCA lists: every related form with its count
(a form in two families adds up), lower-case letters only, most common first,
then A-Z. The contraction pieces the lists split off (don't -> don, you're -> re)
and the letter "i" are no words to drill. The typeable forms are cut at 500, 1k,
5k, 10k, 25k and 50k; "60k" is all of them. Each pool is a prefix of the next.

english_500k.json (Monkeytype's {"words": [...]}) is split by the same scan into
"normal" (typeable) and "rare" (fingerspelled only). The pool "310k" is "normal"
alone, A-Z: a pool of its own for the largest random setting, not the 60k pool
grown larger. "rare" is never stored.

--json-out writes both splits as JSON too: english_bnc_coca.json (each pool's
new words, by pool name) and english_500k.json ({"normal", "rare"}), and the
BNC/COCA forms left out as fingerspelled only, english_bnc_coca_removed.txt
(rank among all forms, count, word).

Scan verdicts are kept in .cache/word-pool/<theory>-scan.json under the repo, so a
rebuild only scans new words; delete it after a dictionary or lookup change.

Layout: words(id, word) and pools(position, name, first_id, size). A pool is the
id range first_id .. first_id + size - 1. The frequency pools share one range
from id 1; 310k has its own range after them. The database is plain
uncompressed SQLite; logic/word_pool reads it.
"""

import argparse
import json
import re
import sqlite3
import subprocess
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from pathlib import Path

CODE = Path(__file__).resolve().parent
TARGET = CODE.parent / "wordlists" / "english.sqlite"
CACHE = CODE.parents[2] / ".cache" / "word-pool"
# Frequency pools by size; the last takes every typeable form.
FREQUENCY_CUTS = (("500", 500), ("1k", 1_000), ("5k", 5_000), ("10k", 10_000), ("25k", 25_000), ("50k", 50_000), ("60k", None))
STANDALONE_POOL = "310k"

WORD = re.compile(r"[a-z]{2,}|a")
FORM = re.compile(r"([^\s,()]+)\s*\((\d+)\)")
XLSX = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
# Pieces of contractions the BNC/COCA families list as forms of their own.
CONTRACTION_PIECES = frozenset({
    "ain", "aren", "bein", "coulda", "couldn", "daren", "didn", "doesn", "doin", "don", "hadn", "hasn", "innit",
    "isn", "mightn", "mustn", "needn", "oughtn", "re", "shan", "shouldn", "tis", "twas", "wasn", "weren", "wouldn", "wuz",
})


def bnc_ranked(xlsx: Path) -> list:
    """BNC/COCA (form, count) pairs, most common first, then A-Z."""
    counts = defaultdict(int)
    with zipfile.ZipFile(xlsx) as book:
        shared = [] if "xl/sharedStrings.xml" not in book.namelist() else [
            "".join(text.text or "" for text in item.iter(f"{XLSX}t"))
            for item in ET.fromstring(book.read("xl/sharedStrings.xml")).findall(f"{XLSX}si")]
        sheet = ET.fromstring(book.read("xl/worksheets/sheet1.xml"))
        for index, row in enumerate(sheet.iter(f"{XLSX}row")):
            if index == 0:
                continue
            for cell in row:
                value = cell.find(f"{XLSX}v")
                if not cell.get("r", "").startswith("C") or value is None or value.text is None:
                    continue
                forms = shared[int(value.text)] if cell.get("t") == "s" else value.text
                for match in FORM.finditer(forms):
                    word, count = match.group(1), int(match.group(2))
                    if count and WORD.fullmatch(word) and word not in CONTRACTION_PIECES:
                        counts[word] += count
    return sorted(counts.items(), key=lambda item: (-item[1], item[0]))


def big_words(source: Path) -> list:
    """english_500k.json's words, lower-case letters only, without "i"."""
    data = json.loads(source.read_text(encoding="utf-8"))
    words = data["words"] if isinstance(data, dict) and "words" in data else data["normal"] + data["rare"]
    return [word for word in dict.fromkeys(str(word).strip() for word in words) if WORD.fullmatch(word)]


def scan(words: list, theory: str, workers: int) -> dict:
    """word -> 1 (a word route) or 0 (fingerspelled only), from the cache and a scan of the rest."""
    CACHE.mkdir(parents=True, exist_ok=True)
    request, verdicts = CACHE / f"{theory}-words.json", CACHE / f"{theory}-scan.json"
    request.write_text(json.dumps(words), encoding="utf-8")
    subprocess.run(["node", str(CODE / "scan_word_pool.mjs"), str(request), str(verdicts), "--theory", theory, "--workers", str(workers)], check=True)
    found = json.loads(verdicts.read_text(encoding="utf-8"))
    missing = [word for word in words if word not in found]
    if missing:
        raise SystemExit(f"{len(missing)} words have no verdict, e.g. {missing[:5]}")
    return found


def write_pools(frequency: list, standalone: list, target: Path) -> list:
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".building")
    temporary.unlink(missing_ok=True)
    conn = sqlite3.connect(temporary)
    report = []
    try:
        conn.executescript("""
            CREATE TABLE pools (position INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
                                first_id INTEGER NOT NULL, size INTEGER NOT NULL);
            CREATE TABLE words (id INTEGER PRIMARY KEY, word TEXT NOT NULL);
        """)
        conn.executemany("INSERT INTO words VALUES (?, ?)", enumerate(frequency, 1))
        conn.executemany("INSERT INTO words VALUES (?, ?)", enumerate(standalone, len(frequency) + 1))
        position = 0
        for position, (name, size) in enumerate(FREQUENCY_CUTS):
            size = len(frequency) if size is None else size
            if size > len(frequency):
                raise SystemExit(f"only {len(frequency)} typeable BNC/COCA forms, too few for the {name} pool")
            conn.execute("INSERT INTO pools VALUES (?, ?, 1, ?)", (position, name, size))
            report.append(f"{name}={size}")
        conn.execute("INSERT INTO pools VALUES (?, ?, ?, ?)", (position + 1, STANDALONE_POOL, len(frequency) + 1, len(standalone)))
        report.append(f"{STANDALONE_POOL}={len(standalone)}")
        conn.commit()
        conn.execute("VACUUM")
    finally:
        conn.close()
    temporary.replace(target)
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("bnc", type=Path)
    parser.add_argument("big", type=Path)
    parser.add_argument("--json-out", type=Path)
    parser.add_argument("--theory", default="lapwing")
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    counted, big = bnc_ranked(args.bnc), big_words(args.big)
    ranked = [word for word, _ in counted]
    verdicts = scan(list(dict.fromkeys(ranked + big)), args.theory, args.workers)
    frequency = [word for word in ranked if verdicts[word]]
    normal = [word for word in big if verdicts[word]]
    rare = [word for word in big if not verdicts[word]]
    report = write_pools(frequency, normal, TARGET)
    print(f"{TARGET.name}: {', '.join(report)}")
    print(f"BNC/COCA: {len(ranked)} forms, {len(ranked) - len(frequency)} fingerspelled only; 500k: {len(normal)} normal, {len(rare)} rare")
    if args.json_out:
        args.json_out.mkdir(parents=True, exist_ok=True)
        buckets, start = {}, 0
        for name, size in FREQUENCY_CUTS:
            end = len(frequency) if size is None else size
            buckets[name] = frequency[start:end]
            start = end
        for name, data in (("english_bnc_coca.json", buckets), ("english_500k.json", {"normal": normal, "rare": rare})):
            with (args.json_out / name).open("w", encoding="utf-8", newline="\n") as handle:
                json.dump(data, handle, indent=1, ensure_ascii=False)
                handle.write("\n")
        removed = [f"{rank}\t{count}\t{word}" for rank, (word, count) in enumerate(counted, 1) if not verdicts[word]]
        header = [f"# BNC/COCA forms left out: fingerspelled only on {args.theory} ({len(removed)} of {len(counted)})", "# rank\tcount\tword"]
        (args.json_out / "english_bnc_coca_removed.txt").write_text("\n".join(header + removed) + "\n", encoding="utf-8", newline="\n")
        print(f"JSON: {args.json_out}")


if __name__ == "__main__":
    main()
