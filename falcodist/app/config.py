from pathlib import Path


# CRITICAL: Path Anchoring Functions
def get_app_anchored_path(relative_path: str) -> Path:
    """
    Returns a guaranteed absolute path relative to THIS script file.
    Immune to where the user launched the terminal from.
    """
    # Get the app root (parent of app/ directory)
    # This file is inside dist/app/config.py, so parent is dist/app/, parent.parent is dist/
    script_dir = Path(__file__).parent.absolute()
    app_root = script_dir.parent

    # Join and resolve to absolute path
    return (app_root / relative_path).absolute()


# Developer switch: True enables pywebview dev tools (Ctrl+Shift+C / F12; does not auto-open) and the Helper autopilot panel.
# Optional local override: if app/devtool.py exists (gitignored), its DEBUG value takes precedence.
DEBUG = False
try:
    from .devtool import DEBUG as _DEVTOOL_DEBUG
    DEBUG = bool(_DEVTOOL_DEBUG)
except ImportError:
    pass

# Base directories
base_dir = Path(__file__).parent.absolute()
userdata_dir = get_app_anchored_path("userdata")
metadata_dir = userdata_dir / "metadata"
log_dir = userdata_dir / "log"
practice_dir = userdata_dir / "practice"
history_dir = userdata_dir / "history"
fonts_dir = userdata_dir / "fonts"

# File paths
# Every setting (logic/settings_store.py). Deleting it resets them all.
settings_db_file = userdata_dir / "settings.sqlite3"
# Plover-life pairing key (logic/plover_life.py). Kept out of settings: the page reads those.
plover_life_key_file = userdata_dir / "plover_life.json"

# Lapwing for Beginners: the book's pages (code/build_lapwing_book.py), served by
# routers/lapwing_book.py at /lapwing-book/.
lapwing_book_db = base_dir / "curriculum" / "lapwing-book.sqlite"

# Release identity. Bump APP_VERSION with each GitHub release; the tag must lead
# with the same numbers ("v1.0", "v-1.0") for the update notice to compare.
APP_NAME = "FalcoType"
APP_VERSION = "1.1.2"
RELEASES_API = "https://api.github.com/repos/curium-rp/FalcoType/releases/latest"
READER_REPO = "curium-rp/LocalReader-Plus"
READER_PINNED_VERSION = "2.5"

# Ensure directories exist
try:
    userdata_dir.mkdir(exist_ok=True)
    metadata_dir.mkdir(exist_ok=True)
    log_dir.mkdir(exist_ok=True)
    practice_dir.mkdir(exist_ok=True)
    fonts_dir.mkdir(exist_ok=True)
except Exception as e:
    print(f"[CRITICAL] Failed to create storage dirs: {e}")
