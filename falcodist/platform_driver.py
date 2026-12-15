"""Reuse native drivers; a dropped EPUB or PDF opens in LocalReader. Practice text
is pasted, so any other file only gets a hint."""

import json
import threading
import time
from app.logic.reader_paths import load_reader_module

_shared = load_reader_module(__name__ + "._shared", "platform_driver")

READER_SUFFIXES = (".epub", ".pdf")
OTHER_FILE_MESSAGE = "Drop an EPUB or PDF to open it in LocalReader. Paste practice text into a lesson."


def _handle_native_file_dropped(self, window, file_path: str) -> None:
    """Universal platform handler for native dropped files across Windows, Linux, and macOS."""
    if not file_path:
        return
    path_str = str(file_path).strip()

    # Debounce rapid duplicate drop triggers (e.g. from both Form and child control within 500ms)
    now = time.time()
    last_time, last_path = getattr(self, "_last_drop_event", (0.0, ""))
    if path_str.lower() == last_path.lower() and (now - last_time) < 0.5:
        print(f"[NATIVE DROP] Debounced duplicate drop trigger for: {path_str}")
        return
    self._last_drop_event = (now, path_str)

    print(f"[NATIVE DROP] Universal handler received: {path_str}")

    def _async_process():
        try:
            window.evaluate_js("window.__falcoClearDropOverlay?.()")
            if not path_str.lower().endswith(READER_SUFFIXES):
                window.evaluate_js("window.showToast && window.showToast("
                                   f"{json.dumps(OTHER_FILE_MESSAGE)}, 'info');")
                return
            # LocalReader opens it; FalcoType's own library never registers it.
            path_json = json.dumps(path_str, ensure_ascii=False)
            window.evaluate_js(f"""
            (function() {{
                if (typeof window.__falcoOnNativeBookDrop === 'function') {{
                    window.__falcoOnNativeBookDrop({path_json});
                }} else {{
                    window.__lrPendingNativeDrops = window.__lrPendingNativeDrops || [];
                    window.__lrPendingNativeDrops.push({{ type: 'reader', filePath: {path_json} }});
                }}
                return true;
            }})();
            """)
        except Exception as ex:
            err_detail = getattr(ex, "detail", str(ex))
            print(f"[NATIVE DROP] Processing error: {err_detail}")
            try:
                window.evaluate_js(f"window.showToast && window.showToast({json.dumps(f'Drop error: {err_detail}')}, 'error');")
            except Exception:
                pass

    threading.Thread(target=_async_process, daemon=True).start()


def _patch_windows_shutdown_close() -> None:
    """Allow Windows OS shutdown (WM_QUERYENDSESSION) to close without veto."""
    try:
        from webview.platforms import winforms as wf

        browser_form = wf.BrowserView.BrowserForm
        orig_on_closing = browser_form.on_closing
        if getattr(orig_on_closing, "_falco_shutdown_patched", False):
            return
        shutdown_reason = getattr(wf.WinForms.CloseReason, "WindowsShutDown", None)

        def _safe_on_closing(self, sender, args):
            reason = getattr(args, "CloseReason", None)
            if (shutdown_reason is not None and reason == shutdown_reason) or str(reason) == "WindowsShutDown":
                win = getattr(self, "pywebview_window", None)
                if win is not None:
                    setattr(win, "_os_shutdown", True)
                try:
                    orig_on_closing(self, sender, args)
                finally:
                    if win is not None:
                        setattr(win, "_os_shutdown", False)
                    try:
                        args.Cancel = False
                    except Exception:
                        pass
                return
            return orig_on_closing(self, sender, args)

        _safe_on_closing._falco_shutdown_patched = True
        browser_form.on_closing = _safe_on_closing
    except Exception:
        pass


_MAC_QUIT_REASON_KEY = int.from_bytes(b"why?", "big")
_MAC_OS_SHUTDOWN_REASONS = frozenset(
    int.from_bytes(code, "big") for code in (b"logo", b"rlgo", b"rrst", b"rsdn")
)
_mac_power_off = False
_mac_power_observer = None


def _is_macos_os_shutdown() -> bool:
    if _mac_power_off:
        return True
    try:
        import Foundation

        event = Foundation.NSAppleEventManager.sharedAppleEventManager().currentAppleEvent()
        if event is None:
            return False
        desc = event.attributeDescriptorForKeyword_(_MAC_QUIT_REASON_KEY)
        if desc is None:
            return False
        return int(desc.typeCodeValue()) in _MAC_OS_SHUTDOWN_REASONS
    except Exception:
        return False


def _patch_darwin_shutdown_close() -> None:
    """Allow macOS logout/restart/shutdown to quit without NSTerminateCancel."""
    global _mac_power_observer
    try:
        import AppKit
        import Foundation
        from webview.platforms import cocoa

        if _mac_power_observer is None:
            def _on_power_off(_notification):
                global _mac_power_off
                _mac_power_off = True

            center = AppKit.NSWorkspace.sharedWorkspace().notificationCenter()
            _mac_power_observer = center.addObserverForName_object_queue_usingBlock_(
                AppKit.NSWorkspaceWillPowerOffNotification, None, None, _on_power_off
            )

        browser_view = cocoa.BrowserView
        orig_should_close = browser_view.should_close
        if getattr(orig_should_close, "_falco_shutdown_patched", False):
            return

        def _safe_should_close(window):
            if _is_macos_os_shutdown():
                if window is not None:
                    setattr(window, "_os_shutdown", True)
                try:
                    orig_should_close(window)
                finally:
                    if window is not None:
                        setattr(window, "_os_shutdown", False)
                return Foundation.YES
            return orig_should_close(window)

        _safe_should_close._falco_shutdown_patched = True
        browser_view.should_close = staticmethod(_safe_should_close)
    except Exception:
        pass


# Only this private instance changes; the reader's own drop handler stays intact.
_shared.BasePlatformDriver._handle_native_file_dropped = _handle_native_file_dropped
_orig_windows_configure_engine = _shared.WindowsDriver.configure_engine
_orig_darwin_configure_engine = _shared.DarwinDriver.configure_engine


def _configure_windows_engine(self) -> None:
    _orig_windows_configure_engine(self)
    _patch_windows_shutdown_close()


def _configure_darwin_engine(self) -> None:
    _orig_darwin_configure_engine(self)
    _patch_darwin_shutdown_close()


_shared.WindowsDriver.configure_engine = _configure_windows_engine
_shared.DarwinDriver.configure_engine = _configure_darwin_engine
BasePlatformDriver = _shared.BasePlatformDriver
WindowsDriver = _shared.WindowsDriver
LinuxDriver = _shared.LinuxDriver
DarwinDriver = _shared.DarwinDriver
get_platform_driver = _shared.get_platform_driver
