import os
import sys
import time
import signal
import threading
import uvicorn
import platform
from pathlib import Path

# --- 1. ARCHITECTURAL SETUP: ABSOLUTE PATH ANCHORING ---
base_dir = Path(__file__).parent.absolute()
sys.path.insert(0, str(base_dir))

from app.logic.local_server import pick_host, bind_server_socket, server_url
from app.config import DEBUG
SERVER_HOST = pick_host(embedded=True)

from platform_driver import get_platform_driver
get_platform_driver().configure_engine()

import webview
from window_manager import (
    WindowStateManager, SettingsCloseGuard, native_is_fullscreen, native_is_maximized,
)

def setup_standard_borderless(window):
    """Platform-specific frame chrome configuration for native resize and snap."""
    get_platform_driver().setup_window(window)


class WindowApi:
    def __init__(self, window_state=None):
        self._window = None
        self._maximized = False
        self._fullscreen = False
        self._window_state = window_state
        self._server_url = None
        self._debug_window = None

    def set_window(self, window):
        self._window = window
        window.events.maximized += self._on_native_maximized
        window.events.restored += self._on_native_restored

    def _logical_maximized(self):
        if native_is_fullscreen(self._window) or self._fullscreen:
            return False
        if getattr(self._window, "native", None):
            return native_is_maximized(self._window)
        return self._maximized

    def _is_expanded(self):
        if not self._window:
            return bool(self._maximized or self._fullscreen)
        return bool(
            native_is_fullscreen(self._window)
            or native_is_maximized(self._window)
            or self._maximized
            or self._fullscreen
        )

    def _restore_window(self):
        if not self._window:
            return False
        if self._window_state:
            self._window_state.begin_transition()

        is_fs = native_is_fullscreen(self._window) or self._fullscreen
        if is_fs:
            get_platform_driver().exit_fullscreen(self._window)
            if self._window_state:
                self._window_state.exit_fullscreen()
        else:
            get_platform_driver().restore(self._window)
            if self._window_state:
                self._window_state.stamp_maximized(False)

        if self._window_state:
            self._window_state.apply_restored_bounds(self._window)

        self._maximized = False
        self._fullscreen = False
        self._finish_transition()
        self._sync_fullscreen_chrome(False)
        self._sync_chrome(False)
        return False

    def _maximize_window(self):
        if not self._window:
            return False
        if self._window_state:
            self._window_state.begin_transition()

        get_platform_driver().maximize(self._window)
        self._maximized = True
        self._fullscreen = False
        if self._window_state:
            self._window_state.stamp_maximized(True)
        self._finish_transition()
        self._sync_fullscreen_chrome(False)
        self._sync_chrome(True)
        return True

    def _enter_fullscreen(self):
        if not self._window:
            return False
        if self._window_state:
            self._window_state.begin_transition()
            self._window_state.enter_fullscreen("normal")

        get_platform_driver().enter_fullscreen(self._window)
        self._fullscreen = True
        self._maximized = False
        self._finish_transition()
        self._sync_fullscreen_chrome(True)
        self._sync_chrome(False)
        return True

    def _native_is_maximized(self):
        return self._logical_maximized()

    def _sync_chrome(self, maximized):
        self._maximized = bool(maximized)
        if not self._window:
            return
        flag = "true" if self._maximized else "false"

        def _run():
            try:
                self._window.evaluate_js(
                    f"window.__lrSetMaximized && window.__lrSetMaximized({flag})"
                )
            except Exception:
                pass

        threading.Thread(target=_run, daemon=True).start()

    def _sync_fullscreen_chrome(self, fullscreen):
        self._fullscreen = bool(fullscreen)
        if not self._window:
            return
        flag = "true" if self._fullscreen else "false"

        def _run():
            try:
                self._window.evaluate_js(
                    f"window.__lrSetFullscreen && window.__lrSetFullscreen({flag})"
                )
            except Exception:
                pass

        threading.Thread(target=_run, daemon=True).start()

    def _sync_all_chrome(self):
        fs = native_is_fullscreen(self._window) if self._window else False
        self._sync_fullscreen_chrome(fs)
        self._sync_chrome(self._logical_maximized())

    def _on_native_maximized(self):
        if native_is_fullscreen(self._window) or self._fullscreen or (self._window_state and self._window_state.state.get("is_fullscreen")):
            return
        self._sync_chrome(True)
        if self._window_state:
            self._window_state.stamp_maximized(True)

    def _on_native_restored(self):
        if native_is_fullscreen(self._window) or self._fullscreen or (self._window_state and self._window_state.state.get("is_fullscreen")):
            return
        self._sync_chrome(False)
        if self._window_state:
            self._window_state.stamp_maximized(False)

    def _finish_transition(self):
        if self._window_state:
            threading.Timer(0.35, self._window_state.end_transition).start()

    def minimize(self):
        if self._window:
            self._window.minimize()

    def get_state(self):
        fs = (native_is_fullscreen(self._window) or self._fullscreen) if self._window else False
        is_max = False if fs else bool(self._logical_maximized())
        return {
            "maximized": is_max,
            "fullscreen": bool(fs),
            "native_frame": bool(get_platform_driver().uses_native_frame()),
        }

    def is_maximized(self):
        return self._logical_maximized()

    def maximize_toggle(self):
        if not self._window:
            return self._maximized
        if self._is_expanded():
            return self._restore_window()
        return self._maximize_window()

    def fullscreen_toggle(self):
        if not self._window:
            return False
        if self._is_expanded():
            self._restore_window()
            return False
        return self._enter_fullscreen()

    def close(self):
        if self._window:
            def _do_close():
                self._window.destroy()
            threading.Timer(0.05, _do_close).start()

    def stage_history_summary(self, summary: dict):
        # The native bridge can preserve a finished summary even when HTTP is unavailable.
        from fastapi import HTTPException
        from app.routers.practice_history import stage_history_summary
        try:
            return stage_history_summary(summary)
        except HTTPException as exc:
            # A bridge error carries no status; the page must know this is final.
            return {"rejected": exc.status_code}

    def export_history(self, format: str, kind: str, selected: dict, names: bool = False):
        from app.routers.practice_history import HistoryExportFilters, export_history_to_file
        if format not in {"json", "csv"} or kind not in {"steno", "qwerty"}:
            raise ValueError("Expected a JSON or CSV export of one history")
        filters = HistoryExportFilters.model_validate(selected).model_dump(exclude_defaults=True)
        if not self._window:
            return {"cancelled": True}
        paths = self._window.create_file_dialog(webview.FileDialog.SAVE,
            save_filename=f"falcotype-history-{kind}.{format}", file_types=(f"{format.upper()} (*.{format})",))
        if not paths:
            return {"cancelled": True}
        path = str(paths if isinstance(paths, str) else paths[0])
        if not path.lower().endswith(f".{format}"):
            path += f".{format}"
        return export_history_to_file(format, kind, filters, path, bool(names))

    def open_debug_window(self):
        """DEBUG only: the Book autopilot's own window, or bring the open one forward."""
        if not DEBUG or not self._server_url:
            return False
        window = self._debug_window
        if window is not None:
            try:
                window.restore()
                window.show()
                return True
            except Exception:
                self._debug_window = None
        # pywebview reads this once per window as it starts. The main window opened its
        # dev tools long ago; the autopilot window should not pop another one.
        webview.settings["OPEN_DEVTOOLS_IN_DEBUG"] = False
        window = webview.create_window(
            "FalcoType Autopilot", url=f"{self._server_url.split('?')[0].rstrip('/')}/debug/autopilot.html",
            width=640, height=920, min_size=(420, 480), background_color="#111216")

        def forget():
            if self._debug_window is window:
                self._debug_window = None

        window.events.closed += forget
        self._debug_window = window
        return True

    def close_debug_window(self):
        window, self._debug_window = self._debug_window, None
        if window is not None:
            try:
                window.destroy()
            except Exception:
                pass

    def open_external(self, url: str) -> None:
        """Open a URL in the system default browser, never in the webview."""
        import webbrowser
        if url and str(url).startswith(("http://", "https://", "mailto:")):
            webbrowser.open(str(url))

    def start_native_move(self, screen_x: int = 0, screen_y: int = 0):
        driver = get_platform_driver()
        if driver.uses_native_frame() or not self._window or self._is_expanded():
            return
        driver.start_move(self._window, screen_x, screen_y)

    def start_native_resize(self, edge: str, screen_x: int = 0, screen_y: int = 0):
        driver = get_platform_driver()
        if driver.uses_native_frame() or not self._window or self._is_expanded():
            return
        driver.start_resize(self._window, edge, screen_x, screen_y)

    def start_titlebar_drag(self, screen_x: int, screen_y: int, client_x: int, client_y: int, current_width: int = 0):
        if get_platform_driver().uses_native_frame() or not self._window:
            return

        is_fs = native_is_fullscreen(self._window)
        is_max = native_is_maximized(self._window)

        if not is_fs and not is_max:
            return

        if self._window_state:
            self._window_state.begin_transition()

        new_x, new_y, target_w, target_h = (
            self._window_state.calculate_drag_restore_geometry(screen_x, screen_y, client_x, client_y, current_width)
            if self._window_state
            else (screen_x - 200, max(0, screen_y - 20), 1200, 800)
        )

        if is_fs:
            get_platform_driver().exit_fullscreen(self._window)
            if self._window_state:
                self._window_state.exit_fullscreen()
        else:
            get_platform_driver().restore(self._window)
            if self._window_state:
                self._window_state.stamp_maximized(False)

        self._maximized = False
        self._fullscreen = False

        if self._window_state:
            self._window_state.apply_drag_restore(self._window, new_x, new_y, target_w, target_h)
        self._finish_transition()
        self._sync_fullscreen_chrome(False)
        self._sync_chrome(False)
        get_platform_driver().start_move(self._window, screen_x, screen_y)


_server = None

def run_server(listener):
    global _server
    try:
        # Link accelerators before ONNX Runtime loads; speech_core is the Reader's.
        from app.logic.reader_paths import load_speech_core
        load_speech_core()
        from speech_core.hardware import link_execution_providers
        link_execution_providers()
        from app.server import app
        host, port = listener.getsockname()
        config = uvicorn.Config(app, host=host, port=port, log_level="critical")
        _server = uvicorn.Server(config)
        _server.run(sockets=[listener])
    except Exception as e:
        print(f"[ERROR] Server error: {e}")
        sys.exit(1)
    finally:
        listener.close()


def wait_for_server(server_thread):
    """True once uvicorn is serving; False if its thread ended first. No fixed cap:
    cold imports (onnxruntime/Kokoro) may take longer than any guessed delay."""
    while server_thread.is_alive():
        if _server is not None and _server.started:
            return True
        time.sleep(0.02)
    return _server is not None and _server.started


SPLASH_HTML = (
    "<!DOCTYPE html><html><head><meta charset='utf-8'></head>"
    "<body style='margin:0;background:#181818'></body></html>"
)

def app_icon_path():
    """The window/taskbar/dock icon in the format this OS's pywebview backend loads:
    WinForms reads .ico, Cocoa reads .icns (dock), GTK/Qt read .png."""
    icons = base_dir / "falcotype_icons"
    system = platform.system()
    if system == "Windows":
        icon = icons / "windows" / "FalcoType.ico"
    elif system == "Darwin":
        icon = icons / "macos" / "FalcoType.icns"
    else:
        icon = icons / "linux" / "FalcoType.png"
    if not icon.is_file():
        print(f"[WARN] App icon missing: {icon}")
        return None
    return str(icon)

def main():
    print("=" * 50)
    print("      FalcoType - Starting")
    print("=" * 50)
    print(f"Project root: {base_dir}")

    listener = bind_server_socket(SERVER_HOST)
    host, port = listener.getsockname()
    url = server_url(host, port)
    print(f"\n[INIT] Starting FastAPI server on {SERVER_HOST}:{port}...")
    print("[INIT] Creating application window...")
    server_thread = threading.Thread(target=run_server, args=(listener,), daemon=True)
    server_thread.start()

    storage_path = base_dir / "webview_data"
    window_state = WindowStateManager()
    api = WindowApi(window_state)
    bounds = window_state.get_initial_bounds()
    print(f"[WINDOW] Restoring bounds from {window_state.config_path}")

    native_frame = get_platform_driver().uses_native_frame()
    try:
        window = webview.create_window(
            "FalcoType",
            html=SPLASH_HTML,
            width=bounds["width"],
            height=bounds["height"],
            x=bounds["x"],
            y=bounds["y"],
            fullscreen=False,
            maximized=False,
            background_color="#000000",
            min_size=(500, 500),
            frameless=not native_frame,
            easy_drag=False, 
            shadow=True,
            resizable=True,
            transparent=False,
            js_api=api,
        )
        api.set_window(window)
        api._server_url = url
        print("[OK] Window created successfully")
        print("=" * 50)

        def attach_ui():
            if wait_for_server(server_thread):
                window.load_url(url)
            else:
                print(f"[CRITICAL] Server failed to bind port {port}.")

        def on_shown():
            setup_standard_borderless(window)
            window_state.begin_transition()
            want_fs = bool(bounds.get("fullscreen", False))
            want_max = bool(bounds.get("maximized", False))
            if want_fs and want_max:
                print("[WINDOW] Conflict in startup bounds (both fullscreen and maximized). Resetting to normal.")
                want_fs = False
                want_max = False
                window_state.stamp_maximized(False)
            if want_fs:
                api._enter_fullscreen()
            elif want_max:
                api._maximize_window()
            else:
                api._sync_fullscreen_chrome(False)
                api._sync_chrome(False)
                api._finish_transition()
            threading.Thread(target=attach_ui, daemon=True).start()

        def on_resized(width=None, height=None):
            window_state.debounce_save(window, width=width, height=height)

        def on_moved(x=None, y=None):
            window_state.debounce_save(window, x=x, y=y)

        def on_chrome_state():
            window_state.debounce_save(window)

        close_guard = SettingsCloseGuard(window, get_platform_driver().close, window_state.save_immediate)

        def on_closed():
            global _server
            # The autopilot window would otherwise keep the app running.
            api.close_debug_window()
            if _server:
                _server.should_exit = True

        _sigint_count = 0

        def sig_handler(sig, frame):
            nonlocal _sigint_count
            _sigint_count += 1
            if _sigint_count > 1:
                print("\n[EXIT] Forcing immediate termination...", flush=True)
                os._exit(1)
            print("\n[EXIT] Interrupt received. Closing cleanly...", flush=True)
            try:
                setattr(window, "_os_shutdown", True)
                window.destroy()
            except Exception:
                pass

        try:
            signal.signal(signal.SIGINT, sig_handler)
            signal.signal(signal.SIGTERM, sig_handler)
        except Exception:
            pass

        window.events.shown += on_shown
        window.events.resized += on_resized
        window.events.moved += on_moved
        window.events.maximized += on_chrome_state
        window.events.restored += on_chrome_state
        window.events.closing += close_guard.on_closing
        window.events.closed += on_closed

        try:
            # Keep dev tools available on demand (Ctrl+Shift+C / F12) without auto-popping on startup.
            webview.settings["OPEN_DEVTOOLS_IN_DEBUG"] = False
            webview.start(debug=DEBUG, storage_path=str(storage_path), icon=app_icon_path())
        except KeyboardInterrupt:
            print("\n[EXIT] KeyboardInterrupt caught. Closing cleanly...")
            try:
                setattr(window, "_os_shutdown", True)
                window.destroy()
            except Exception:
                pass
            try:
                window.events.closed.wait()
            except Exception:
                pass
            time.sleep(0.3)

    except Exception as e:
        print(f"[CRITICAL] Failed to create window: {e}")
        sys.exit(1)

    print("\n[EXIT] Shutting down...")
    if _server:
        _server.should_exit = True
    server_thread.join(timeout=5)
    os._exit(0)

if __name__ == "__main__":
    main()
