"""Safe AST data extractor for Lapwing Python dictionary modules.

Parses downloaded (or user-modified) ``.py`` dictionary files
(``abby-left-hand-modifiers.py``, ``emily-symbols.py``, ``emily-modifiers.py``,
``jeff-phrasing.py``) without executing any Python code, and returns their
lookup tables as plain JSON-serializable dictionaries for the frontend.
"""

import ast
from functools import lru_cache
import hashlib
from pathlib import Path
import warnings

from .. import config
from .dictionary_downloader import theory_dir

PROVIDERS = (
    (
        "jeffPhrasing",
        "jeff-phrasing.py",
        [
            "TO_BE",
            "TO_HAVE",
            "THERE_SUFFIXES",
            "ALWAYS",
            "NON_PHRASE_STROKES",
            "STARTERS",
            "SIMPLE_STARTERS",
            "SIMPLE_PRONOUNS",
            "SIMPLE_STRUCTURES",
            "MIDDLES",
            "STRUCTURE_EXCEPTIONS",
            "STRUCTURES",
            "ENDERS",
        ],
        [
            "STARTERS",
            "SIMPLE_STARTERS",
            "SIMPLE_PRONOUNS",
            "MIDDLES",
            "STRUCTURES",
            "STRUCTURE_EXCEPTIONS",
            "SIMPLE_STRUCTURES",
            "ENDERS",
            "NON_PHRASE_STROKES",
        ],
    ),
    (
        "abbyLeftHandModifiers",
        "abby-left-hand-modifiers.py",
        ["modifiers", "keys"],
        ["modifiers", "keys"],
    ),
    (
        "emilyModifiers",
        "emily-modifiers.py",
        ["uniqueEnders", "spelling", "symbols"],
        ["uniqueEnders", "spelling", "symbols"],
    ),
    (
        "emilySymbols",
        "emily-symbols.py",
        ["uniqueStarters", "attachmentMethod", "symbols"],
        ["uniqueStarters", "attachmentMethod", "symbols"],
    ),
)


def _bind_target(target, value, scope: dict) -> None:
    if isinstance(target, ast.Name):
        scope[target.id] = value
    elif isinstance(target, (ast.Tuple, ast.List)):
        seq = list(value)
        if len(seq) != len(target.elts):
            raise ValueError("Unpack length mismatch in comprehension")
        for sub_target, sub_val in zip(target.elts, seq):
            _bind_target(sub_target, sub_val, scope)
    else:
        raise ValueError(f"Unsupported comprehension target: {type(target).__name__}")


def _eval_dictcomp(node: ast.DictComp, env: dict) -> dict:
    out = {}

    def walk(gen_idx: int, scope: dict) -> None:
        if gen_idx >= len(node.generators):
            rk = _eval_node(node.key, scope)
            key = "null" if rk is None else str(rk)
            out[key] = _eval_node(node.value, scope)
            return
        gen = node.generators[gen_idx]
        if gen.is_async:
            raise ValueError("Async comprehension is not supported")
        iterable = _eval_node(gen.iter, scope)
        for item in iterable:
            next_scope = dict(scope)
            _bind_target(gen.target, item, next_scope)
            if all(_eval_node(cond, next_scope) for cond in gen.ifs):
                walk(gen_idx + 1, next_scope)

    walk(0, env)
    return out


def _eval_node(node, env: dict):
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.Name):
        if node.id in env:
            return env[node.id]
        raise ValueError(f"Unknown symbol in dictionary data: {node.id}")
    if isinstance(node, (ast.List, ast.Tuple)):
        return [_eval_node(el, env) for el in node.elts]
    if isinstance(node, ast.Set):
        return {str(_eval_node(el, env)): True for el in node.elts}
    if isinstance(node, ast.Dict):
        out = {}
        for k, v in zip(node.keys, node.values):
            if k is None:
                unpacked = _eval_node(v, env)
                if not isinstance(unpacked, dict):
                    raise ValueError("Dict unpacking expected a dict")
                out.update(unpacked)
            else:
                rk = _eval_node(k, env)
                key = "null" if rk is None else str(rk)
                out[key] = _eval_node(v, env)
        return out
    if isinstance(node, ast.DictComp):
        return _eval_dictcomp(node, env)
    if isinstance(node, ast.Subscript):
        container = _eval_node(node.value, env)
        idx = _eval_node(node.slice, env)
        if isinstance(container, dict):
            lookup_key = "null" if idx is None else str(idx) if not isinstance(idx, str) else idx
            return container[lookup_key]
        return container[idx]
    if isinstance(node, ast.UnaryOp):
        operand = _eval_node(node.operand, env)
        if isinstance(node.op, ast.USub):
            return -operand
        if isinstance(node.op, ast.UAdd):
            return +operand
        if isinstance(node.op, ast.Not):
            return not operand
        raise ValueError(f"Unsupported unary op: {type(node.op).__name__}")
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        return _eval_node(node.left, env) + _eval_node(node.right, env)
    raise ValueError(f"Unsupported AST node: {type(node).__name__}")


@lru_cache(maxsize=16)
def _extract_cached(path_str: str, size: int, mtime_ns: int, eval_names: tuple[str, ...], export_names: tuple[str, ...]) -> dict:
    raw = Path(path_str).read_bytes()
    version = hashlib.sha256(raw).hexdigest()
    src = raw.decode("utf-8-sig")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)
        tree = ast.parse(src, filename=path_str)

    wanted = set(eval_names)
    env: dict = {}
    for stmt in tree.body:
        if isinstance(stmt, ast.Assign):
            for target in stmt.targets:
                if isinstance(target, ast.Name) and target.id in wanted:
                    env[target.id] = _eval_node(stmt.value, env)

    missing = [name for name in export_names if name not in env]
    if missing:
        raise ValueError(f"{Path(path_str).name}: missing expected table(s): {', '.join(missing)}")
    payload = {"version": version}
    for name in export_names:
        payload[name] = env[name]
    return payload


def extract_provider(path: Path, eval_names: list[str], export_names: list[str]) -> dict:
    stat = path.stat()
    return _extract_cached(str(path.resolve()), stat.st_size, stat.st_mtime_ns, tuple(eval_names), tuple(export_names))


def load_lapwing_extras(profile: str = "lapwing", base_userdata_dir=None, disabled=None) -> dict:
    """Extract Lapwing Python dictionary tables from modify/theory directories."""
    root = Path(config.userdata_dir if base_userdata_dir is None else base_userdata_dir)
    base_dir = theory_dir("lapwing", root)
    modify_dir = (root / "dictionaries" / "lapwing_modify") if profile == "lapwing_modify" else None
    disabled_set = {str(name).casefold() for name in (disabled or ())}

    providers = {}
    missing = []
    errors = []

    for key, filename, eval_names, export_names in PROVIDERS:
        if filename.casefold() in disabled_set:
            continue
        candidate = None
        if modify_dir is not None and (modify_dir / filename).is_file():
            candidate = modify_dir / filename
        elif (base_dir / filename).is_file():
            candidate = base_dir / filename

        if candidate is None:
            missing.append(filename)
            continue

        try:
            providers[key] = extract_provider(candidate, eval_names, export_names)
        except (OSError, ValueError, SyntaxError, KeyError, IndexError) as exc:
            errors.append(f"{filename}: {exc}")

    return {
        "available": len(providers) > 0,
        "profile": profile,
        "providers": providers,
        "missing": missing,
        "errors": errors,
    }
