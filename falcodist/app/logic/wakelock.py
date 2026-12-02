"""Keep Windows from sleeping or starting the screensaver while a lesson is open."""

import sys
import threading
import time

ES_CONTINUOUS = 0x80000000
ES_SYSTEM_REQUIRED = 0x00000001
ES_DISPLAY_REQUIRED = 0x00000002
AWAKE_FLAGS = ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
LEASE_SECONDS = 90

_hold = threading.Event()
_tick = threading.Event()
_quit = threading.Event()
_thread = None
_guard = threading.Lock()
_expires = 0.0


def _apply(flags: int) -> None:
    if sys.platform != "win32":
        return
    ctypes = __import__("ctypes")
    ctypes.windll.kernel32.SetThreadExecutionState(flags)


def _loop() -> None:
    while not _quit.is_set():
        if _hold.is_set() and time.monotonic() > _expires:
            _hold.clear()
        if _hold.is_set():
            _apply(AWAKE_FLAGS)
            _tick.wait(30)
            _tick.clear()
        else:
            _apply(ES_CONTINUOUS)
            _hold.wait()
    _apply(ES_CONTINUOUS)


def _ensure_thread() -> None:
    global _thread
    with _guard:
        if _thread is not None and _thread.is_alive():
            return
        _quit.clear()
        _thread = threading.Thread(target=_loop, name="practice-wakelock", daemon=True)
        _thread.start()


def hold_awake() -> bool:
    global _expires
    _expires = time.monotonic() + LEASE_SECONDS
    _ensure_thread()
    _hold.set()
    _tick.set()
    return True


def release_awake() -> bool:
    global _expires
    _expires = 0.0
    _hold.clear()
    _tick.set()
    return False


def is_awake() -> bool:
    return _hold.is_set() and time.monotonic() <= _expires

