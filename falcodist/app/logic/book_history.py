"""Strict text-run summary boundary shared by native/API/pending writes.

A text run is Book's typing run: a Book summary, or English typed on QWERTY
(random pool words in Book's engine). Both save totals only, never a graph.
"""
import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .history_store import CODES, RAW_ONLY

MAX_SAFE_INTEGER = 9_007_199_254_740_991
MAX_TIMESTAMP = 253_402_300_799_999
BOOK_HISTORY_MAX_BYTES = 64 * 1024


class SummaryValue(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class BookHistorySettings(SummaryValue):
    chunk: Literal["short", "medium", "long", "thicc"]
    time_cut_mode: Literal["loop", "word", "skip"]
    kokoro_enabled: bool
    media_enabled: bool
    punctuation_mode: Literal["strict", "auto"]
    auto_enter: bool
    allow_delete_correct_words: bool
    allow_skip_words: bool


class BookHistoryIdentity(SummaryValue):
    version: Literal[1]
    metric_version: Literal[1]
    book_id: str = Field(min_length=1, max_length=200, pattern=r"^[^/\\:\x00-\x1f\x7f]+$")
    chapter_start: str = Field(min_length=1, max_length=256)
    chapter_end: str = Field(min_length=1, max_length=256)
    cross_chapter: bool
    finish_reason: Literal["time_limit", "chunk_end", "manual_stop", "book_end", "stopped_early"]
    correct_chars: int = Field(ge=0, le=MAX_SAFE_INTEGER)
    attempts: int = Field(ge=1, le=MAX_SAFE_INTEGER)
    correct_attempts: int = Field(ge=0, le=MAX_SAFE_INTEGER)
    skipped_words: int = Field(default=0, ge=0, le=MAX_SAFE_INTEGER)
    # Absent: attempts are characters. "stroke": a steno-only run counts
    # accepted strokes, so one wrong stroke is one failed attempt. "word": simple
    # steno (Plover's text, no raw strokes) counts each word once it settles.
    accuracy_basis: Literal["stroke", "word"] | None = None
    settings_changed: bool
    settings: BookHistorySettings

    @field_validator("version", "metric_version", mode="before")
    @classmethod
    def integer_version(cls, value):
        if type(value) is not int:
            raise ValueError("Expected an integer version")
        return value

    @model_validator(mode="after")
    def valid_identity(self):
        if self.book_id in (".", "..") or self.correct_attempts > self.attempts:
            raise ValueError("Invalid Book identity/counts")
        if not self.cross_chapter and self.chapter_start != self.chapter_end:
            raise ValueError("Single chapter labels differ")
        return self


class BookHistorySummary(SummaryValue):
    id: str = Field(min_length=1, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")
    timestamp: int = Field(ge=0, le=MAX_TIMESTAMP)
    source: Literal["book"]
    outcome: Literal["completed"]
    mode: Literal["time", "unlimited", "chunk"]
    time_limit_ms: int | None = Field(ge=1, le=599_940_000)
    input_mode: Literal["qwerty", "steno"]
    theory: str = Field(max_length=100)
    wpm: float = Field(ge=0)
    raw: float | None = Field(default=None, ge=0)
    accuracy: float = Field(ge=0, le=100)
    consistency: float | None = Field(ge=0, le=100)
    # Physical chords; wrong strokes on Steno, failed characters on QWERTY; Undo translations.
    stroke_count: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    error_count: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    undo_count: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    error_chars: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    extra_chars: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    missed_chars: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    interval_avg_ms: float | None = Field(default=None, ge=0)
    interval_sd_ms: float | None = Field(default=None, ge=0)
    interval_count: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    idle_ms: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    restart_count: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    incomplete_ms: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    hint_count: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    # "NRS": this steno run has no complete raw stroke evidence. Absent or null: it does.
    raw_flag: Literal["NRS"] | None = None
    elapsed_ms: int = Field(ge=1, le=MAX_SAFE_INTEGER)
    words_count: int = Field(ge=0, le=MAX_SAFE_INTEGER)
    lessonTitle: str = Field(min_length=1, max_length=512)
    groupName: str = Field(min_length=1, max_length=516)
    book: BookHistoryIdentity

    @model_validator(mode="after")
    def valid_summary(self):
        if self.input_mode == "qwerty" and (self.raw_flag or self.theory or self.stroke_count is not None
                                            or self.undo_count is not None or self.hint_count is not None):
            raise ValueError("A QWERTY run has no steno measurements")
        if self.raw_flag and self.input_mode != "steno":
            raise ValueError("Only a steno run can lack raw strokes")
        if self.raw_flag and any(getattr(self, key) is not None for key in RAW_ONLY):
            raise ValueError("A no-raw-stroke run cannot save raw-only measurements")
        if self.book.accuracy_basis == "stroke" and (self.input_mode != "steno" or self.raw_flag):
            raise ValueError("Stroke accuracy needs a steno-only run")
        if self.book.accuracy_basis == "word" and (self.input_mode != "steno" or self.raw_flag != "NRS"):
            raise ValueError("Word accuracy is simple steno's")
        if (self.mode != "time") != (self.time_limit_ms is None):
            raise ValueError("Finite/Unlimited limit differs")
        if self.mode != "time" and self.book.finish_reason == "time_limit":
            raise ValueError("A non-timed run cannot expire")
        if self.mode != "chunk" and self.book.finish_reason == "chunk_end":
            raise ValueError("Chunk completion requires chunk mode")
        # Ctrl+Enter finishes Unlimited (no target); on a target it is a stop.
        reason = self.book.finish_reason
        if reason == "manual_stop" and self.mode != "unlimited" or reason == "stopped_early" and self.mode == "unlimited":
            raise ValueError("Unlimited ends by Ctrl+Enter; a target run stops early")
        if (self.time_limit_ms is not None and self.elapsed_ms > self.time_limit_ms
                and not (self.book.settings_changed and self.book.finish_reason == "time_limit")):
            raise ValueError("Elapsed exceeds unchanged finite limit")
        chapters = (f"{self.book.chapter_start} → {self.book.chapter_end}" if self.book.cross_chapter else self.book.chapter_start)
        if self.groupName != chapters:
            raise ValueError("Chapter range label differs")
        if len(self.model_dump_json().encode("utf-8")) > BOOK_HISTORY_MAX_BYTES:
            raise ValueError("Book summary exceeds 64 KiB")
        return self


def validate_book_history_summary(body):
    """Reject extra fields even when Normal recording is enabled; return a copy."""
    return BookHistorySummary.model_validate(body).model_dump(exclude_unset=True)


def book_history_comparison_key(body):
    summary = BookHistorySummary.model_validate(body)
    if summary.book.settings_changed:
        return None
    settings = summary.book.settings.model_dump()
    if summary.mode != "time":
        settings["time_cut_mode"] = None
    return json.dumps({"source": "book", "version": 1, "metric_version": summary.book.metric_version,
        "book_id": summary.book.book_id, "mode": summary.mode, "time_limit_ms": summary.time_limit_ms,
        "input_mode": summary.input_mode, "theory": summary.theory, "settings": settings},
        sort_keys=True, ensure_ascii=False, separators=(",", ":"))


class EnglishHistorySettings(SummaryValue):
    punctuation_mode: Literal["strict", "auto"]
    allow_skip_words: bool


class EnglishHistoryDetail(SummaryValue):
    version: Literal[1]
    metric_version: Literal[1]
    finish_reason: Literal["time_limit", "words_end", "stopped_early"]
    target_words: int | None = Field(ge=1, le=MAX_SAFE_INTEGER)
    correct_chars: int = Field(ge=0, le=MAX_SAFE_INTEGER)
    attempts: int = Field(ge=1, le=MAX_SAFE_INTEGER)
    correct_attempts: int = Field(ge=0, le=MAX_SAFE_INTEGER)
    skipped_words: int = Field(default=0, ge=0, le=MAX_SAFE_INTEGER)
    # Absent: characters. "word": simple steno's settled words.
    accuracy_basis: Literal["word"] | None = None
    settings_changed: Literal[False]
    settings: EnglishHistorySettings

    @field_validator("version", "metric_version", mode="before")
    @classmethod
    def integer_version(cls, value):
        if type(value) is not int:
            raise ValueError("Expected an integer version")
        return value


class EnglishHistorySummary(SummaryValue):
    """English in Book's engine: Book's top-level fields, a pool, and an english
    block. Typed on QWERTY, or in simple steno (Plover with no link: NRS)."""
    id: str = Field(min_length=1, max_length=100, pattern=r"^[a-zA-Z0-9_-]+$")
    timestamp: int = Field(ge=0, le=MAX_TIMESTAMP)
    source: Literal["english"]
    outcome: Literal["completed"]
    mode: Literal["time", "words"]
    time_limit_ms: int | None = Field(ge=1, le=599_940_000)
    input_mode: Literal["qwerty", "steno"]
    theory: str = Field(max_length=100)
    wpm: float = Field(ge=0)
    raw: float | None = Field(default=None, ge=0)
    accuracy: float = Field(ge=0, le=100)
    consistency: float | None = Field(ge=0, le=100)
    stroke_count: None = None
    error_count: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    undo_count: None = None
    error_chars: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    extra_chars: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    missed_chars: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    interval_avg_ms: float | None = Field(default=None, ge=0)
    interval_sd_ms: float | None = Field(default=None, ge=0)
    interval_count: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    idle_ms: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    restart_count: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    incomplete_ms: int | None = Field(default=None, ge=0, le=MAX_SAFE_INTEGER)
    hint_count: None = None
    raw_flag: Literal["NRS"] | None = None
    elapsed_ms: int = Field(ge=1, le=MAX_SAFE_INTEGER)
    words_count: int = Field(ge=0, le=MAX_SAFE_INTEGER)
    lessonTitle: str
    groupName: Literal[""]
    pool: Literal[tuple(CODES["pool"].values())]
    english: EnglishHistoryDetail

    @model_validator(mode="after")
    def valid_summary(self):
        if self.english.correct_attempts > self.english.attempts:
            raise ValueError("Invalid English counts")
        if self.input_mode == "qwerty" and (self.theory or self.raw_flag or self.english.accuracy_basis):
            raise ValueError("A QWERTY run has no steno measurements")
        if self.input_mode == "steno" and (self.raw_flag != "NRS" or any(getattr(self, key) is not None for key in RAW_ONLY)):
            raise ValueError("English steno in Book's engine is simple steno: no raw strokes")
        if (self.mode == "time") != (self.time_limit_ms is not None) or (self.mode == "words") != (self.english.target_words is not None):
            raise ValueError("English limit differs from its mode")
        if self.mode != "time" and self.english.finish_reason == "time_limit":
            raise ValueError("A words run cannot expire")
        if self.time_limit_ms is not None and self.elapsed_ms > self.time_limit_ms:
            raise ValueError("Elapsed exceeds the time limit")
        if self.lessonTitle != f"English {self.pool}":
            raise ValueError("English label differs from its pool")
        if len(self.model_dump_json().encode("utf-8")) > BOOK_HISTORY_MAX_BYTES:
            raise ValueError("English summary exceeds 64 KiB")
        return self


def is_text_run(body):
    """Book, or English in Book's engine (an english block): summary-only saves."""
    return isinstance(body, dict) and (body.get("source") == "book" or
                                       body.get("source") == "english" and isinstance(body.get("english"), dict))


def validate_text_run_summary(body):
    if body.get("source") == "english":
        return EnglishHistorySummary.model_validate(body).model_dump(exclude_unset=True)
    return validate_book_history_summary(body)


def text_run_comparison_key(body):
    if body.get("source") != "english":
        return book_history_comparison_key(body)
    summary = EnglishHistorySummary.model_validate(body)
    return json.dumps({"source": "english", "version": 1, "metric_version": summary.english.metric_version,
        "pool": summary.pool, "mode": summary.mode, "time_limit_ms": summary.time_limit_ms,
        "target_words": summary.english.target_words, "input_mode": summary.input_mode,
        "settings": summary.english.settings.model_dump()},
        sort_keys=True, ensure_ascii=False, separators=(",", ":"))
