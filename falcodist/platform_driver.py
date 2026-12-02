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


# Only this private instance changes; the reader's own drop handler stays intact.
_shared.BasePlatformDriver._handle_native_file_dropped = _handle_native_file_dropped
BasePlatformDriver = _shared.BasePlatformDriver
WindowsDriver = _shared.WindowsDriver
LinuxDriver = _shared.LinuxDriver
DarwinDriver = _shared.DarwinDriver
get_platform_driver = _shared.get_platform_driver
