"""Shared typed History selection and full-scope trend analysis."""
import math

from .history_store import CODE_OF

QUERY = "history_query_rows"
# A run belongs to the moment it ended: the Date column, the period filter,
# Activity and every graph order and date runs by timestamp.
ORDER = "timestamp,row_id"
SORT_FIELDS = {"date": "timestamp", "lesson": "casefold(lesson_title)", "master": "master_id",
               "wpm": "wpm", "raw": "raw_wpm", "accuracy": "accuracy", "consistency": "consistency",
               "duration": "active_duration_ms",
               # Activity, pool, Learning, then mode: 1 Words, 1l Words, 2/1 Time, ...
               "mode": "activity_code*1000+COALESCE(pool_code,0)*100+learning*10+mode_code"}
# Activity/pool/Learning/version/basis/raw evidence define a comparison group (a 1k and a
# 50k English run are not comparable): Speed change keeps each group at its own
# level, and these filters isolate one. The History graph is one overall picture.
def filters(tag="", mode="", activity="", outcome="", since=0, until=0, learning="",
            theory="", lesson="", cohort="", master_id=None, accuracy_basis="", metric_version=None, raw_flag="", hide_drill=False):
    clauses, args = [], []
    # Unknown names match nothing rather than every run.
    if mode:
        clauses.append("mode_code IS ?"); args.append(CODE_OF["mode"].get(mode, -1))
    if activity:
        clauses.append("activity_code IS ?"); args.append(CODE_OF["activity"].get(activity, -1))
    if outcome:
        clauses.append("outcome=?"); args.append(outcome)
    if tag:
        clauses.append("EXISTS (SELECT 1 FROM json_each(context_json,'$.tags') WHERE value=?)"); args.append(tag)
    # A run belongs whole to the day it ended, as Activity counts it.
    for column, operator, value in (("timestamp", ">=", since), ("timestamp", "<", until)):
        if value:
            clauses.append(f"{column}{operator}?"); args.append(value)
    if raw_flag == "raw":
        clauses.append("raw_flag IS NULL")
    elif raw_flag == "nrs":
        clauses.append("raw_flag IS NOT NULL")
    if lesson:
        clauses.append("instr(casefold(lesson_title),?)>0"); args.append(lesson.casefold())
    for column, value in (("theory", theory), ("comparison_key", cohort)):
        if value:
            clauses.append(f"{column}=?"); args.append(value)
    if accuracy_basis:
        clauses.append("COALESCE(accuracy_basis,'unknown')=?"); args.append(accuracy_basis)
    if learning in {"normal", "learning"}:
        clauses.append("learning=?"); args.append(int(learning == "learning"))
    if master_id is not None:
        clauses.append("(master_id=? OR master_id IN (WITH RECURSIVE children(id) AS (SELECT id FROM cat.names WHERE parent_id=? UNION SELECT m.id FROM cat.names m JOIN children c ON m.parent_id=c.id) SELECT id FROM children))")
        args.extend((master_id, master_id))
    if metric_version is not None:
        clauses.append("metric_version=?"); args.append(metric_version)
    # The History setting "Show Drill runs" off: every activity but Drill.
    if hide_drill:
        clauses.append("activity_code IS NOT ?"); args.append(CODE_OF["activity"]["drill"])
    return (" WHERE " + " AND ".join(clauses) if clauses else ""), args


def materials(conn, where, args):
    return [dict(row) for row in conn.execute(f"""WITH RECURSIVE ancestry(id,session_id) AS (
            SELECT master_id,id FROM {QUERY}{where}
            UNION SELECT m.parent_id,a.session_id FROM ancestry a JOIN cat.names m ON m.id=a.id WHERE m.parent_id IS NOT NULL
        ) SELECT m.id,m.title,m.kind,m.source_key,m.parent_id,COUNT(DISTINCT a.session_id) AS sessions
        FROM ancestry a JOIN cat.names m ON m.id=a.id GROUP BY m.id ORDER BY m.title COLLATE NOCASE,m.id""", args)]


def summary(conn, where, args):
    scalars = {"wpm": "wpm", "raw": "raw_wpm", "accuracy": "accuracy", "consistency": "consistency"}
    expressions = ["COUNT(*) AS total_sessions", "COALESCE(SUM(active_duration_ms),0) AS total_time_ms",
                   "COALESCE(SUM(correct_chars),0)/5.0 AS estimated_words"]
    for key, column in scalars.items():
        expressions.extend((f"MAX({column}) AS best_{key}", f"AVG({column}) AS avg_{key}", f"COUNT({column}) AS {key}_sessions"))
    # The highest accuracy is nearly always 100%; how often a run reaches it moves.
    expressions.extend(("100.0*SUM(accuracy>=100)/COUNT(accuracy) AS perfect_accuracy", "SUM(accuracy>=100) AS perfect_accuracy_sessions"))
    result = dict(conn.execute(f"SELECT {','.join(expressions)} FROM {QUERY}{where}", args).fetchone())
    # Averages over the most recent 10 and 100 selected sessions; a session
    # without a measurement is skipped, so <key>_sessions says how many counted.
    for size in (10, 100):
        last = dict(conn.execute(f"SELECT {','.join(f'AVG({column}) AS {key},COUNT({column}) AS {key}_sessions' for key,column in scalars.items())},COUNT(*) AS sessions FROM (SELECT * FROM {QUERY}{where} ORDER BY timestamp DESC,row_id DESC LIMIT {size})", args).fetchone())
        result.update({f"last{size}_{key}": value for key, value in last.items()})
    result["speed_change"] = speed_change(conn, where, args)
    result["mixed_accuracy_bases"] = conn.execute(f"SELECT COUNT(DISTINCT COALESCE(accuracy_basis,'unknown')) FROM {QUERY}{where}", args).fetchone()[0] > 1
    return result


def speed_change(conn, where, args):
    """WPM change per typing hour over every selected session.

    Each session's WPM sits at the middle of its own typing time on the running
    total of typing hours, so the breaks between sessions do not count. Book and
    Practice, Learning, no-raw-stroke runs and accuracy units type at different levels, so
    each comparison group (activity, pool, Learning, metric version, accuracy unit, raw
    evidence) keeps its own level and they share one slope:
    least squares with one intercept per group."""
    sessions, typing_ms, groups = 0, 0, {}
    rows = conn.execute(f"SELECT wpm,active_duration_ms,activity_code,pool_code,learning,metric_version,accuracy_basis,raw_flag FROM {QUERY}{where} ORDER BY {ORDER}", args)
    for row in rows:
        if row["wpm"] is None or not row["active_duration_ms"]:
            continue
        x = (typing_ms + row["active_duration_ms"] / 2) / 3_600_000
        typing_ms += row["active_duration_ms"]
        sessions += 1
        group = groups.setdefault((row["activity_code"], row["pool_code"] or 0, row["learning"], row["metric_version"], row["accuracy_basis"] or "unknown", row["raw_flag"] or ""), [0, 0.0, 0.0, 0.0, 0.0])
        group[0] += 1
        dx, dy = x - group[1], row["wpm"] - group[2]
        group[1] += dx / group[0]; group[2] += dy / group[0]
        group[3] += dx * (x - group[1]); group[4] += dx * (row["wpm"] - group[2])
    xx, xy = sum(group[3] for group in groups.values()), sum(group[4] for group in groups.values())
    slope = xy / xx if xx > 0 else None
    return {"sessions": sessions, "typing_ms": typing_ms,
            "slope_wpm_per_hour": slope if slope is not None and math.isfinite(slope) else None}


TREND_COLUMNS = ("id,row_id,master_id,timestamp,activity,pool,activity_code,pool_code,mode_code,chunk_code,"
                 "configured_duration_ms,target_words,metric_version,accuracy_basis,raw_flag,history_kind,wpm,raw,accuracy,consistency,active_duration_ms,"
                 "lessonTitle,learning_enabled,pb")


def trend(conn, where, args):
    # One overall picture, as Monkeytype's account chart: PB and averages run
    # over every session the filters keep, whatever its mode (the filters
    # isolate one mode). "Average 10" is the mean of the last 10 measured
    # values, so a session without that measurement neither shortens the
    # window nor breaks the line. n_<column> numbers the measured values; a
    # RANGE frame over that number selects the last N of them at every row.
    measured = ("wpm", "accuracy")
    averages = [f"AVG({column}) OVER (ORDER BY n_{column} RANGE BETWEEN {size-1} PRECEDING AND CURRENT ROW) AS {key}{size}"
                for size in (10, 100) for column, key in (("wpm", "avg"), ("accuracy", "acc_avg"))]
    keys = [f"{key}{size}" for size in (10, 100) for key in ("avg", "acc_avg")]
    rows = conn.execute(f"""SELECT {TREND_COLUMNS},{','.join(keys)} FROM (
        SELECT *,{','.join(averages)} FROM (
            SELECT id,row_id,master_id,timestamp,activity,pool,activity_code,pool_code,mode_code,chunk_code,
                configured_duration_ms,target_words,metric_version,accuracy_basis,raw_flag,history_kind,wpm,raw_wpm AS raw,accuracy,consistency,active_duration_ms,
                lesson_title AS lessonTitle,learning AS learning_enabled,
                MAX(wpm) OVER running AS pb,{','.join(f'COUNT({column}) OVER running AS n_{column}' for column in measured)}
            FROM {QUERY}{where}
            WINDOW running AS (ORDER BY {ORDER} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)))
        ORDER BY timestamp DESC,row_id DESC LIMIT 1000""", args).fetchall()
    items = [dict(row) for row in reversed(rows)]
    return {"items": items, "total": conn.execute(f"SELECT COUNT(*) FROM {QUERY}{where}", args).fetchone()[0]}
