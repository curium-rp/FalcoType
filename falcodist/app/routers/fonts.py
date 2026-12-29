"""Custom fonts API for FalcoType (userdata/fonts/), backed by LocalReader's shared module."""

from pathlib import Path

from .. import config
from ..logic.reader_paths import load_reader_module

_custom_fonts = load_reader_module("_falco_reader_custom_fonts", "custom_fonts")
_shell_paths = load_reader_module("_falco_reader_shell_paths", "shell_paths")


def active_fonts_dir() -> Path:
    return Path(config.fonts_dir)


router = _custom_fonts.create_fonts_router(active_fonts_dir, _shell_paths.open_path_in_os)
