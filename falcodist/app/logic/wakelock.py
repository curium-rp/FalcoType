"""Keep the display awake on Windows, macOS, and Linux while the app is active."""

import os
import shutil
import subprocess
import sys
import threading
import time

ES_CONTINUOUS = 0x80000000
ES_SYSTEM_REQUIRED = 0x00000001
ES_DISPLAY_REQUIRED = 0x00000002
AWAKE_FLAGS = ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED

LEASE_SECONDS = 90.0
WIN_REFRESH_SECONDS = 30.0

_cond = threading.Condition()
_os_lock = threading.Lock()
_thread = None
_gen = 0
_held = False
_expires = 0.0
_proc = None


def _win_apply(flags: int) -> None:
    if sys.platform != "win32":
        return
    try:
        import ctypes
        ctypes.windll.kernel32.SetThreadExecutionState(flags)
    except Exception:
        pass


def _spawn_inhibitor():
    cmd = None
    stdin = subprocess.DEVNULL
    if sys.platform == "darwin":
        if shutil.which("caffeinate"):
            cmd = ["caffeinate", "-d", "-i", "-w", str(os.getpid())]
    elif sys.platform.startswith("linux"):
        # Hold stdin open on `cat`: if FalcoType crashes or exits via os._exit(),
        # the kernel closes the pipe -> cat gets EOF -> systemd-inhibit exits.
        if shutil.which("systemd-inhibit") and shutil.which("cat"):
            cmd = [
                "systemd-inhibit",
                "--what=idle",
                "--who=FalcoType",
                "--why=Active typing session",
                "--mode=block",
                "cat",
            ]
            stdin = subprocess.PIPE
    if not cmd:
        return None
    try:
        return subprocess.Popen(
            cmd,
            stdin=stdin,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except OSError:
        return None


def _close_proc_stdin(proc) -> None:
    pipe = getattr(proc, "stdin", None)
    if pipe is not None:
        try:
            pipe.close()
        except OSError:
            pass


def _stop_inhibitor_locked() -> None:
    global _proc
    proc = _proc
    _proc = None
    if proc is None:
        return
    _close_proc_stdin(proc)
    try:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                try:
                    proc.wait(timeout=1.0)
                except subprocess.TimeoutExpired:
                    pass
    except OSError:
        pass


def _set_os_awake(on: bool) -> bool:
    global _proc
    with _os_lock:
        if sys.platform == "win32":
            _win_apply(AWAKE_FLAGS if on else ES_CONTINUOUS)
            return on
        if on:
            if _proc is None or _proc.poll() is not None:
                _stop_inhibitor_locked()
                _proc = _spawn_inhibitor()
            return _proc is not None and _proc.poll() is None
        _stop_inhibitor_locked()
        return False


def _loop(gen: int) -> None:
    global _held, _expires
    os_on = False
    while True:
        with _cond:
            if _gen != gen:
                break
            now = time.monotonic()
            if _held and now >= _expires:
                _held = False
                _expires = 0.0
            want = _held
            remaining = (_expires - now) if want else 0.0

        if want:
            os_on = _set_os_awake(True)
            wait_for = min(remaining, WIN_REFRESH_SECONDS) if sys.platform == "win32" else remaining
            with _cond:
                if _gen == gen and _held and time.monotonic() < _expires:
                    _cond.wait(timeout=max(0.05, wait_for))
        else:
            if os_on or sys.platform != "win32":
                _set_os_awake(False)
                os_on = False
            with _cond:
                if _gen == gen and not _held:
                    _cond.wait()

    if not is_awake() and (os_on or sys.platform == "win32"):
        _set_os_awake(False)


def _ensure_thread_locked() -> None:
    global _thread
    if _thread is not None and _thread.is_alive():
        return
    gen = _gen
    _thread = threading.Thread(target=_loop, args=(gen,), name="app-wakelock", daemon=True)
    _thread.start()


def hold_awake() -> bool:
    global _held, _expires
    with _cond:
        _held = True
        _expires = time.monotonic() + LEASE_SECONDS
        _ensure_thread_locked()
        _cond.notify_all()
    return True


def release_awake() -> bool:
    global _held, _expires
    with _cond:
        _held = False
        _expires = 0.0
        _cond.notify_all()
    return False


def stop_awake() -> None:
    global _held, _expires, _gen, _thread
    with _cond:
        _held = False
        _expires = 0.0
        _gen += 1
        thread = _thread
        _thread = None
        _cond.notify_all()
    if thread is not None and thread.is_alive():
        thread.join(timeout=2.5)
    with _os_lock:
        if not is_awake():
            _stop_inhibitor_locked()


def is_awake() -> bool:
    with _cond:
        return _held and time.monotonic() < _expires
