"""FalcoType updater instance and CLI entrypoint (reuses LocalReader's app_updater)."""

import sys

from ..config import APP_NAME, APP_VERSION, READER_REPO, RELEASES_API, base_dir
from .reader_paths import load_reader_module

_shared = load_reader_module(__name__ + "._shared", "app_updater")

FALCODIST_ROOT = base_dir.parent
INSTALL_ROOT = FALCODIST_ROOT.parent

PRESERVE_RELPATHS = (
    "falcodist/.venv",
    "falcodist/userdata",
    "falcodist/webview_data",
    "falcodist/app/models",
    "falcodist/app/devtool.py",
    "falcodist/error.log",
    "falcodist/FalcoType.exe",
    "LocalReader-Plus/dist/.venv",
    "LocalReader-Plus/dist/userdata",
    "LocalReader-Plus/dist/webview_data",
    "LocalReader-Plus/dist/app/models",
    "LocalReader-Plus/dist/app/devtool.py",
    "LocalReader-Plus/dist/Audio files",
    "LocalReader-Plus/dist/bin",
    "LocalReader-Plus/dist/error.log",
    "LocalReader-Plus/dist/engine_setup.cmd",
    "LocalReader-Plus/dist/COPYING",
    "LocalReader-Plus/dist/LocalReader Plus.exe",
)


def _stop_managed_reader() -> None:
    """Stop any running managed Reader cleanly before an update restart."""
    try:
        from .epub_launcher import reader_launcher
        reader_launcher.stop_for_update()
    except Exception:
        pass


spec = _shared.AppUpdateSpec(
    app_name=APP_NAME,
    app_version=APP_VERSION,
    releases_api=RELEASES_API,
    install_root=INSTALL_ROOT,
    venv_root=FALCODIST_ROOT,
    anchor_relpath="falcodist/falcotype_app.py",
    extra_required_relpaths=(),
    entry_script_relpath="falcodist/falcotype_app.py",
    preserve_relpaths=PRESERVE_RELPATHS,
    preserve_if_missing_relpaths=(
        "falcodist/falcotype_icons",
        "LocalReader-Plus/dist/localreader_icons",
    ),
    sync_roots=("falcodist", "LocalReader-Plus/dist"),
    delete_roots=("falcodist", "LocalReader-Plus/dist"),
    submodule_relpath="LocalReader-Plus/dist",
    submodule_anchor_relpath="shared_files.json",
    submodule_repo=READER_REPO,
    submodule_pin_config_relpath="falcodist/app/config.py",
    submodule_pin_var="READER_PINNED_VERSION",
    submodule_version_config_relpath="LocalReader-Plus/dist/app/config.py",
    windows_exe_relpath="falcodist/FalcoType.exe",
    macos_app_name="FalcoType.app",
    before_restart_hook=_stop_managed_reader,
)

updater = _shared.AppUpdater(spec)


if __name__ == "__main__":
    raise SystemExit(_shared.run_cli(spec, sys.argv[1:]))
