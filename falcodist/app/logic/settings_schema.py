"""Every FalcoType setting, declared once.

A zone is `scope.surface`: the scope is app, activity, practice or book; the
surface is where the user edits it. Each field is one setting with its default
and limits. To add a setting, add a field; to remove one, delete it (stored rows
clean themselves up). The browser reads these defaults from the generated
ui/js/core/settings-schema.js (settings_store.write_schema_module).
Map of every zone and its UI: All md/settings_zone.md section 11.
"""

import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .history_store import CODES

POOLS = tuple(CODES["pool"].values())
# Practice activities. Learning is not one: it is a switch (Startup.learning) on
# Drill and on English typed on Steno.
ACTIVITIES = ("drill", "english")


class Zone(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _bool(default):
    return Field(default=default, strict=True)


def _int(default, ge, le, **extra):
    return Field(default=default, ge=ge, le=le, strict=True, **extra)


def _float(default, ge, le):
    return Field(default=default, ge=ge, le=le, allow_inf_nan=False)


# ---- app: read by both modes ----

class Startup(Zone):
    """Mode switch, the activity pick and the Learning switch; read before anything mounts."""
    mode: Literal["practice", "book"] = "practice"
    activity: Literal[ACTIVITIES] = "drill"
    # Learning repeats missed words, spaced out. Drill and English on Steno; never QWERTY.
    learning: bool = _bool(False)


class HidDevice(Zone):
    key: str = Field(max_length=400)
    name: str = Field(default="", max_length=400)


class StenoInput(Zone):
    """Protocol & Hardware: input protocol and machine."""
    input_mode: Literal["plover", "gemini_pr", "plover_hid", "plover_life", "keyboard"] = "plover"
    plover_plugin: bool = _bool(True)
    serial_port: str = Field(default="", max_length=200)
    baud_rate: int = _int(9600, 1200, 1000000)
    # Plover HID devices to auto-connect.
    hid_devices: list[HidDevice] = Field(default_factory=list, max_length=20)
    # Plover-life's local WebSocket port (its Extensions screen).
    plover_life_port: int = _int(8765, 1024, 65535)


THEORY_PROFILES = ("lapwing", "lapwing_modify", "plover", "plover_modify")


class StenoTheory(Zone):
    """Protocol & Hardware: theory and dictionary stack (userdata/dictionaries/<theory>_modify/)."""
    theory: Literal["lapwing", "plover"] = "lapwing"
    dictionary: Literal["standard", "modify"] = "standard"
    dictionary_order: dict[str, list[str]] = Field(default_factory=dict)
    dictionary_disabled: dict[str, list[str]] = Field(default_factory=dict)

    @field_validator("dictionary_order", "dictionary_disabled")
    @classmethod
    def valid_dictionary_order(cls, value):
        cleaned = {}
        for profile, names in value.items():
            if profile not in THEORY_PROFILES:
                raise ValueError(f"Unknown dictionary profile: {profile}")
            if not isinstance(names, list) or len(names) > 64:
                raise ValueError(f"Invalid dictionary list for {profile}")
            seen = set()
            deduped = []
            for raw in names:
                name = str(raw).strip()
                if not name or len(name) > 200 or "/" in name or "\\" in name:
                    raise ValueError(f"Invalid dictionary filename: {raw}")
                key = name.casefold()
                if key not in seen:
                    seen.add(key)
                    deduped.append(name)
            cleaned[profile] = deduped
        return cleaned


class StenoLayout(Zone):
    """Protocol & Hardware (outlines) and Board & Keys (view mode); shared by both theories."""
    view_mode: Literal["steno", "qwerty", "both"] = "steno"
    outline_preference: Literal["short", "long"] = "short"


# Board positions (ui/js/steno/keyboard-layout.js) and the steno keys one can send.
STENO_POSITIONS = frozenset((
    "numberBar", "leftSUpper", "leftSLower", "leftT", "leftK", "leftP", "leftW", "leftH", "leftR",
    "leftStarUpper", "leftStarLower", "leftA", "leftO", "rightStarUpper", "rightStarLower", "rightE", "rightU",
    "rightF", "rightR", "rightP", "rightB", "rightL", "rightG", "rightT", "rightS", "rightD", "rightZ"))
STENO_KEYS = frozenset((
    "#", "S-", "T-", "K-", "P-", "W-", "H-", "R-", "A-", "O-", "*", "-E", "-U",
    "-F", "-R", "-P", "-B", "-L", "-G", "-T", "-S", "-D", "-Z"))


class Keys(Zone):
    """Board & Keys, one theory's board. Plover default: every key open, star on the right only."""
    number_bar: bool = _bool(True)  # A hidden key is also off for the in-app engine.
    hide_left_star: bool = _bool(True)
    hide_right_star: bool = _bool(False)
    idle_labels: Literal["show", "dim", "hide", "hide-all"] = "dim"  # Idle board and unlit key labels; hide-all hides the idle board itself.
    keymap: dict[str, str] = Field(default_factory=dict)  # {position: steno key}; "" turns it off.

    @field_validator("keymap")
    @classmethod
    def known_keys(cls, keymap):
        for position, key in keymap.items():
            if position not in STENO_POSITIONS or (key != "" and key not in STENO_KEYS):
                raise ValueError(f"Unknown key assignment: {position} -> {key}")
        return keymap


class KeysLapwing(Keys):
    """Lapwing default: no number bar, the upper S is #."""
    number_bar: bool = _bool(False)
    keymap: dict[str, str] = Field(default_factory=lambda: {"leftSUpper": "#"})


class Tape(Zone):
    """Paper tape look, both modes (Protocol & Hardware › Paper tape, tape quick settings)."""
    show_word: bool = _bool(True)
    size_percent: int = _int(100, 75, 200, multiple_of=5)
    visible_lines: int = _int(3, 3, 30)


class History(Zone):
    """History settings panel: Drill recording policy, save rules and Drill visibility."""
    save_recordings: bool = _bool(False)
    retention_days: Literal[7, 30, 90] = 7
    # Save rules, as Monkeytype's minWpm / minAcc but checked when the run ends:
    # an English or Book run under either is shown and never saved. 0 is off.
    # Drill always saves; it is for learning.
    min_wpm: int = _int(10, 0, 150)
    min_accuracy: int = _int(75, 0, 100)
    # A run stopped before its target (Esc, Ctrl+R, Book's Ctrl+Enter on a target)
    # saves by itself once this many active minutes passed; before that it is
    # discarded and counts as an unfinished attempt. Every activity.
    stop_save_minutes: int = _int(5, 2, 20)
    # Off hides Drill runs from History's overview, graph, table and export.
    show_drill: bool = _bool(True)


class View(Zone):
    """View menu, both modes."""
    clock: bool = _bool(True)
    live_scores: bool = _bool(True)
    # Current word / stroke label on the board. top: in the empty number-bar row
    # (or above the board when # is shown / Text / QWERTY); below: under
    # alternative strokes; off: hidden.
    current_stroke: Literal["off", "top", "below"] = "top"
    # Other outlines under the board. compact: the part being typed, one per next
    # stroke, at most 4; all: every outline of every part left; off: none.
    alternative_strokes: Literal["off", "compact", "all"] = "compact"


class Theme(Zone):
    """Theme menu."""
    theme: str = Field(default="dark", min_length=1, max_length=64)


class Voice(Zone):
    """Voice & Audio drawer and the Kokoro model manager."""
    voice: str = Field(default="af_heart", max_length=400)
    speed: float = _float(1.0, 0.5, 3.0)
    engine: Literal["gpu", "cpu"] = "gpu"
    model: str = Field(default="kokoro-v1.0", min_length=1, max_length=200)
    pause_comma: int = _int(0, 0, 2000)
    pause_period: int = _int(0, 0, 2000)
    pause_spam: int = _int(0, 0, 2000)
    pause_question: int = _int(600, 0, 2000)
    pause_exclamation: int = _int(600, 0, 2000)
    pause_colon: int = _int(400, 0, 2000)
    pause_semicolon: int = _int(400, 0, 2000)
    behavior_n: int = _int(0, 0, 2000)


class LapwingBook(Zone):
    """Lapwing for Beginners book: last reading place and reader preferences."""
    pinned: bool = _bool(True)  # Pinned on top of Practice's Library (Lapwing theory).
    page: str = Field(default="", max_length=200)
    label: str = Field(default="", max_length=200)
    percent: float = _float(0.0, 0.0, 100.0)
    theme: Literal["auto", "light", "rust", "coal", "navy", "ayu"] = "auto"
    zoom: int = _int(100, 50, 200, multiple_of=10)
    width: Literal[560, 650, 750, 850, 960, 1080, 1200, 1400, "full"] = 750
    chapters_pinned: bool = _bool(False)
    toc_pinned: bool = _bool(False)
    # Drill opened from the book (#practiceBookReturn): survives restart, cleared when
    # another lesson or a sidebar pick replaces it.
    return_group: str = Field(default="", max_length=400)
    return_lesson: str = Field(default="", max_length=400)
    return_page: str = Field(default="", max_length=200)
    return_section: str = Field(default="", max_length=200)
    return_label: str = Field(default="", max_length=200)


# ---- activity: each Practice activity's last state, the minimum save ----

class LessonPick(Zone):
    """The last group lesson picked. Empty = nothing picked."""
    group: str = Field(default="", max_length=400)
    lesson: str = Field(default="", max_length=400)


class EnglishPick(Zone):
    pool: Literal[POOLS] = "1k"
    # Typed on Steno (a drill, outlines from reverse lookup) or QWERTY (Book's engine).
    input: Literal["qwerty", "steno"] = "steno"


# ---- practice and book: the same surfaces, the same key for the same idea ----

class Text(Zone):
    """Settings menu: the text itself."""
    font_family: str = Field(default="Georgia", min_length=1, max_length=200)
    font_size: int = _int(26, 14, 40)
    font_thickness: int = _int(0, 0, 12)
    line_height: float = _float(1.8, 1, 2)
    hyphenation: bool = _bool(False)


class BookText(Text):
    """The same scale as Practice; a book reads well at its tightest."""
    line_height: float = _float(1.0, 1, 2)


class Margins(Zone):
    margin_left: int = _int(25, 0, 35)
    margin_right: int = _int(25, 0, 35)
    margins_linked: bool = _bool(True)

    @model_validator(mode="after")
    def linked_margins(self):
        if self.margins_linked:
            self.margin_right = self.margin_left
        return self


class PracticeDisplay(Margins):
    """Crop menu: where the text sits. Open = margins while the sidebar is open."""
    margin_left_open: int = _int(20, 0, 35)
    margin_right_open: int = _int(20, 0, 35)
    margins_linked_open: bool = _bool(True)
    text_y: int = _int(0, 0, 50)
    line_display: Literal["single", "three", "hidden"] = "three"
    sidebar: Literal["auto", "show"] = "auto"  # Sidebar after open.

    @model_validator(mode="after")
    def linked_open_margins(self):
        if self.margins_linked_open:
            self.margin_right_open = self.margin_left_open
        return self


class BookDisplay(Margins):
    """Crop menu: Book's sidebar floats over the text, so it has one margin pair."""
    margin_left: int = _int(30, 0, 35)
    margin_right: int = _int(30, 0, 35)
    display_crop_top: float = _float(20, 0, 100)
    display_crop_bottom: float = _float(50, 0, 100)
    scroll_crop_top: float = _float(10, 0, 100)
    scroll_crop_bottom: float = _float(10, 0, 100)
    scroll_follow: Literal["band", "line"] = "band"
    scroll_line_percent: float = _float(50, 0, 100)

    @model_validator(mode="after")
    def visible_area(self):
        for group in ("display", "scroll"):
            if getattr(self, f"{group}_crop_top") + getattr(self, f"{group}_crop_bottom") >= 100:
                raise ValueError(f"{group.title()} crop must leave a visible area")
        return self


class Board(Zone):
    """Layout menu: the steno board under the text."""
    board_y: int = _int(50, 0, 100)
    board_size: int = _int(100, 100, 250)
    split: bool = _bool(False)
    split_distance: int = _int(30, 0, 100)


class QwertyBoard(Board):
    """Layout menu: the QWERTY board shown instead of the steno one. Practice and
    Book each keep their own, since their stages are laid out differently."""
    qwerty_mode: Literal["mirror", "off"] = "mirror"
    qwerty_style: Literal["staggered", "split", "matrix", "split_matrix", "alice"] = "staggered"
    qwerty_layout: Literal["qwerty", "colemak_dh", "colemak", "dvorak", "graphite", "canary", "workman"] = "qwerty"
    number_row: bool = _bool(True)
    qwerty_split_distance: int = _int(30, 0, 100)
    caps_notice: bool = _bool(True)


class PracticeBoard(QwertyBoard):
    """Practice's board: Steno in drills; English has its own Steno/QWERTY switch
    (activity.english.input)."""


class BookBoard(QwertyBoard):
    """Book's board, with its manual Steno/QWERTY switch."""
    keyboard: Literal["steno", "qwerty"] = "steno"


class Feedback(Zone):
    """Ruby menu, plus the diagram and hint pills on the bar."""
    diagram: Literal["diagram", "text", "off"] = "diagram"
    hints: Literal["instant", "delay", "on-error", "only-error", "off"] = "only-error"
    hint_delay_ms: int = _int(5000, 0, 60000)
    input_ruby: bool = _bool(True)
    ruby_highlight: bool = _bool(True)  # Wrong keys red in Ruby; the word is red either way.
    ruby_gap: int = _int(0, -24, 24)  # Extra space above Ruby; below 0 tighter, until the ink would touch.
    blur_words: bool = _bool(False)  # Blur all but the first word; letters clear as the caret passes (shared/blur-window.js).


class BookFeedback(Feedback):
    hints: Literal["instant", "delay", "on-error", "only-error", "off"] = "off"


class TapePlace(Zone):
    """Tape pill and drag: on/off and position, per mode (its look is app.tape)."""
    shown: bool = _bool(True)
    x: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    y: float | None = Field(default=None, ge=0, allow_inf_nan=False)


class BookTapePlace(TapePlace):
    shown: bool = _bool(False)


class PracticeRun(Zone):
    """Practice bar: what ends a run and the word order."""
    target: Literal["words", "time"] = "words"
    words: int = _int(100, 1, 10000)
    time_seconds: int = _int(60, 1, 9999)
    order: Literal["default", "random", "az", "za", "shortest", "longest"] = "default"
    repeat: int = _int(1, 1, 99)


class BookRun(Zone):
    """Book bar: what ends a run."""
    target: Literal["time", "chunk"] = "time"
    time_seconds: int | None = Field(default=60, ge=1, le=9999, strict=True)  # None = unlimited.
    chunk: Literal["short", "medium", "long", "thicc"] = "short"


class Editing(Zone):
    """Rows both drawers have; each mode keeps its own values."""
    speak: bool = _bool(True)  # Kokoro TTS.
    delete_correct_words: bool = _bool(True)
    skip_words: bool = _bool(True)
    cursor_style: Literal["off", "default", "block", "outline", "underline"] = "default"
    cursor_smooth: Literal["off", "fast", "medium", "slow"] = "medium"
    cursor_blink: Literal["solid", "blink", "smooth", "phase", "expand"] = "solid"


class PracticeDrawer(Editing):
    """Practice settings drawer."""
    case_sensitive: bool = _bool(True)
    space_match: Literal["off", "before", "after", "exact"] = "exact"


class BookDrawer(Editing):
    """Book settings drawer."""
    launch_reader: bool = _bool(True)  # Launch LocalReader whenever Book mode opens.
    media: bool = _bool(True)  # Images and scene breaks.
    auto_enter: bool = _bool(False)
    punctuation: Literal["strict", "auto"] = "strict"
    continue_from: Literal["word", "loop", "skip"] = "word"
    esc_goes_to: Literal["run_start", "next_chunk"] = "run_start"
    phrase_briefs: Literal["auto", "prefer"] = "prefer"


class Learning(Zone):
    """Learning drawer ("Practice engine"). The switch itself is app.startup.learning."""
    max_repeats: int = _int(3, 1, 3)
    spacing: Literal["range", "auto"] = "range"
    gap_min: int = _int(3, 3, 30)
    gap_max: int = _int(7, 3, 30)
    # Drill only: when no gap fits, move unpracticed words up or reuse clean ones.
    # English always spaces a repeat with new words from its pool.
    override: bool = _bool(False)
    override_gap_min: int = _int(3, 3, 30)
    override_gap_max: int = _int(6, 3, 30)
    # Mistakes after the selected word count that stop the run; 0 = never.
    runaway_limit: int = _int(5, 0, 9999)

    @model_validator(mode="after")
    def gap_order(self):
        if self.gap_min > self.gap_max:
            raise ValueError("Minimum gap cannot exceed maximum gap")
        if self.override_gap_min > self.override_gap_max:
            raise ValueError("Override minimum gap cannot exceed maximum gap")
        return self


ZONES: dict[str, type[Zone]] = {
    "app.startup": Startup,
    "app.steno_input": StenoInput,
    "app.steno_theory": StenoTheory,
    "app.steno_layout": StenoLayout,
    "app.keys_lapwing": KeysLapwing,
    "app.keys_plover": Keys,
    "app.tape": Tape,
    "app.history": History,
    "app.view": View,
    "app.theme": Theme,
    "app.voice": Voice,
    "app.lapwing_book": LapwingBook,
    "activity.drill": LessonPick,
    "activity.english": EnglishPick,
    "practice.text": Text,
    "practice.display": PracticeDisplay,
    "practice.board": PracticeBoard,
    "practice.feedback": Feedback,
    "practice.tape": TapePlace,
    "practice.run": PracticeRun,
    "practice.drawer": PracticeDrawer,
    "practice.learning": Learning,
    "book.text": BookText,
    "book.display": BookDisplay,
    "book.board": BookBoard,
    "book.feedback": BookFeedback,
    "book.tape": BookTapePlace,
    "book.run": BookRun,
    "book.drawer": BookDrawer,
}


def defaults(zone):
    return ZONES[zone]().model_dump(mode="json")


def _limits(model):
    """Choices and bounds per field, for the browser's controls."""
    out = {}
    for key, spec in model.model_json_schema()["properties"].items():
        spec = next((s for s in spec.get("anyOf", [spec]) if s.get("type") != "null"), spec)
        limit = {name: spec[source] for name, source in
                 (("choices", "enum"), ("min", "minimum"), ("max", "maximum"), ("step", "multipleOf")) if source in spec}
        if "const" in spec:
            limit["choices"] = [spec["const"]]
        if limit:
            out[key] = limit
    return out


def schema_module():
    """The ES module the browser imports: defaults and limits of every zone."""
    data = {zone: {"defaults": defaults(zone), "limits": _limits(model)} for zone, model in ZONES.items()}
    return ("// Generated from app/logic/settings_schema.py. Do not edit: the server and\n"
            "// test/settings/test_settings_store.py rewrite it when the models change.\n"
            f"export const SETTINGS = {json.dumps(data, indent=2)};\n")
