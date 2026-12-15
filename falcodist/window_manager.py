"""Import reader window geometry; keep FalcoType's pending-save close guard."""

import threading
from pathlib import Path
from app.logic.reader_paths import load_reader_module

_shared = load_reader_module(__name__ + "._shared", "window_manager")

# Reuse reader geometry and persistence, but bind storage to FalcoType.
# The shared module's __file__ points into LocalReader, and app.config may
# belong to either app depending on import order.
class WindowStateManager(_shared.WindowStateManager):
    def _resolve_config_path(self) -> Path:
        userdata_dir = Path(__file__).resolve().parent / "userdata"
        userdata_dir.mkdir(parents=True, exist_ok=True)
        return userdata_dir / "window_state.json"


native_is_fullscreen = _shared.native_is_fullscreen
native_is_maximized = _shared.native_is_maximized
native_is_minimized = _shared.native_is_minimized
positioning_supported = _shared.positioning_supported
DEFAULT_WIDTH = _shared.DEFAULT_WIDTH
DEFAULT_HEIGHT = _shared.DEFAULT_HEIGHT
MIN_WIDTH = _shared.MIN_WIDTH
MIN_HEIGHT = _shared.MIN_HEIGHT
SAVE_DEBOUNCE_SEC = _shared.SAVE_DEBOUNCE_SEC
SCREEN_EDGE_SLACK = _shared.SCREEN_EDGE_SLACK
MIN_VISIBLE_PX = _shared.MIN_VISIBLE_PX


class SettingsCloseGuard:
    """Keep the webview and HTTP server alive until queued settings writes finish."""

    def __init__(self, window, close_window, save_window, timeout=12):
        self.window = window
        self.close_window = close_window
        self.save_window = save_window
        self.timeout = timeout
        self._lock = threading.Lock()
        self._pending = False
        self._ready = False

    def on_closing(self):
        if getattr(self.window, "_os_shutdown", False):
            self.save_window(self.window)
            return None
        with self._lock:
            if self._ready:
                self.save_window(self.window)
                return None
            if not self._pending:
                self._pending = True
                threading.Thread(target=self._prepare, daemon=True).start()
        # pywebview cancels this close and keeps the browser/server running.
        return False

    def _prepare(self):
        finished = threading.Event()
        result = []

        def resolved(value):
            result.append(value)
            finished.set()

        try:
            self.window.evaluate_js(
                "Promise.resolve(typeof window.__falcoPrepareClose === 'function' "
                "? window.__falcoPrepareClose() : true)",
                callback=resolved,
            )
            ready = finished.wait(self.timeout) and result[0] is True
        except Exception as exc:
            print(f"[Settings] Close preparation failed: {exc}")
            ready = False
        with self._lock:
            self._pending = False
            self._ready = ready
        if ready:
            self.close_window(self.window)
        elif not finished.is_set():
            # Restore controls if the native promise callback failed or timed out.
            try:
                self.window.evaluate_js("window.__falcoCancelClose?.()")
            except Exception:
                pass
