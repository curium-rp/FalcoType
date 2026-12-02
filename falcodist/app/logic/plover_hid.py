"""Plover HID keyboards through the native reader (app/native_api/plover_hid-<os>-<arch>.*).

One library per platform, same C ABI (native_api/native/plover_hid_win.c,
plover_hid_linux.c, plover_hid_mac.c). The library enumerates and reads the OS HID stack directly, so there is no browser
permission or device picker. This module scans every second (Plover's
device_scan_interval_ms) and keeps one reader thread per open device (a split
keyboard's halves are two devices). A device that drops off the bus (Windows
error 1167) is rescanned at once, and one that will not open (it is still
coming back) is tried again, waiting longer each time, while it is listed.

The keyboard streams its live key states, so the reports are decoded and
chorded here and subscribers get only what changed: the keys gathered so far
while a chord is held ("keys", for the live board) and the finished stroke once
every key is up ("stroke").

Do not stream raw reports to the page. The keyboard polls USB at up to 1000 Hz
and repeats its key state while keys are held; sending every report to the page
froze Practice. Chord here and send only the finished stroke (and the live keys
when they change). If a feature ever needs repeats while keys are still held
(a held command that should repeat, say), detect that pattern here and send the
page one message per repeat, never the raw reports.

Which devices count is the page's choice
(steno-app/plover-hid.js remembers them), sent here with set_wanted().

Protocol from Plover's plover/machine/plover_hid.py: a vendor collection (usage
page 0xFF50, usage 0x4C56 "LV") sends report 0x50 ("P") with an 8-byte
big-endian bitfield, 1 = pressed, bit 63 first in STENO_KEY_CHART order. The
stroke is the OR of every state seen until all keys are up (no first-up send,
no repeat).
"""

import ctypes
import json
import platform
import sys
import threading
import time
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

from app.logic.steno_source import StenoSource

NATIVE_DIR = Path(__file__).resolve().parent.parent / "native_api"
SCAN_INTERVAL_S = 1.0
READ_TIMEOUT_MS = 200
REPORT_CAP = 256
SCAN_BUF_INITIAL = 4096
# A device that will not open is tried again after this, doubling up to the cap.
OPEN_RETRY_S = 0.5
OPEN_RETRY_MAX_S = 5.0
# A device up this long counts as working: a later drop rescans at once.
STABLE_S = 2.0

REPORT_ID = 0x50
STENO_KEY_CHART = (
    "S1-", "T-", "K-", "P-", "W-", "H-", "R-", "A-",
    "O-", "*1", "-E", "-U", "-F", "-R", "-P", "-B",
    "-L", "-G", "-T", "-S", "-D", "-Z", "#1", "S2-",
    "*2", "*3", "*4", "#2", "#3", "#4", "#5", "#6",
    "#7", "#8", "#9", "#A", "#B", "#C", "X1", "X2",
    "X3", "X4", "X5", "X6", "X7", "X8", "X9", "X10",
    "X11", "X12", "X13", "X14", "X15", "X16", "X17", "X18",
    "X19", "X20", "X21", "X22", "X23", "X24", "X25", "X26",
)


def parse_report(report: bytes) -> Optional[List[str]]:
    """The pressed steno keys of one raw report (ID byte first), in chart order.
    X1-X26 (macro keys) are left out, so they never join or hold a chord.
    Another report ID or a short report gives None."""
    if len(report) < 9 or report[0] != REPORT_ID:
        return None
    keys = []
    for bit, key in enumerate(STENO_KEY_CHART):
        if report[1 + (bit >> 3)] & (0x80 >> (bit & 7)) and not key.startswith("X"):
            keys.append(key)
    return keys


def device_key(device: dict) -> str:
    """A device's identity across launches, vendor:product:name, as the page's
    ploverHidDeviceKey. Both halves of a split keyboard share it."""
    def number(value):
        try:
            return int(value or 0)
        except (TypeError, ValueError):
            return 0
    return f"{number(device.get('vendor_id'))}:{number(device.get('product_id'))}:{device.get('product') or ''}"


class HidChord:
    """Chords live key states from one or more devices. A device's report
    replaces only that device's held keys; the stroke is done once no key is
    held on any device. Not thread-safe: the reader holds its lock."""

    def __init__(self):
        self.held: Dict[str, set] = {}
        self.chord: set = set()
        self.ignored: set = set()  # keys held through a reset never join the next stroke

    def down(self) -> set:
        return set().union(*self.held.values())

    def report(self, device: str, keys: List[str]) -> Optional[List[str]]:
        """The finished stroke's keys once every key is up, else None."""
        self.held[device] = set(keys)
        down = self.down()
        self.ignored &= down
        self.chord |= down - self.ignored
        if down or not self.chord:
            return None
        stroke = self.pressed()
        self.chord.clear()
        return stroke

    def pressed(self) -> List[str]:
        """The keys gathered so far in the open chord, in chart order."""
        return [key for key in STENO_KEY_CHART if key in self.chord]

    def forget(self, device: str):
        """A device left; a chord it leaves with no key held is dropped, not sent."""
        self.held.pop(device, None)
        if not self.down():
            self.chord.clear()
            self.ignored.clear()

    def reset(self):
        """Drops the open chord; keys still held stay out until released."""
        self.chord.clear()
        self.ignored = self.down()

    def clear(self):
        self.held.clear()
        self.chord.clear()
        self.ignored.clear()

# (sys.platform prefix, normalized machine) -> library file, source file
_LIBRARIES = {
    ("win32", "x64"): ("plover_hid-win-x64.dll", "plover_hid_win.c"),
    ("linux", "x64"): ("plover_hid-linux-x64.so", "plover_hid_linux.c"),
    ("darwin", "arm64"): ("plover_hid-darwin-arm64.dylib", "plover_hid_mac.c"),
    ("darwin", "x64"): ("plover_hid-darwin-x64.dylib", "plover_hid_mac.c"),
}
_MACHINES = {"amd64": "x64", "x86_64": "x64", "x64": "x64", "arm64": "arm64", "aarch64": "arm64"}


def native_target(system: str = sys.platform, machine: str = "") -> Tuple[str, str]:
    """The (os, arch) key of this machine, e.g. ("win32", "x64") or ("darwin", "arm64")."""
    os_name = next((name for name in ("win32", "linux", "darwin") if system.startswith(name)), system)
    # A Python under Rosetta reports x86_64 and can only load the x64 library, which is what this picks.
    raw = (machine or platform.machine()).lower()
    return os_name, _MACHINES.get(raw, raw)


def library_path(system: str = sys.platform, machine: str = "") -> Tuple[Optional[Path], str]:
    """The library for this machine and, when there is none, why."""
    key = native_target(system, machine)
    entry = _LIBRARIES.get(key)
    if not entry:
        return None, f"No native Plover HID reader for {key[0]} {key[1]}"
    path = NATIVE_DIR / entry[0]
    if not path.exists():
        return None, f"Missing {entry[0]}; build it from native_api/native/{entry[1]}"
    return path, ""


def _load_dll():
    path, reason = library_path()
    if not path:
        return None, reason
    try:
        dll = ctypes.CDLL(str(path))
    except OSError as err:
        return None, f"Could not load {path.name}: {err}"
    dll.phid_scan.argtypes = [ctypes.c_char_p, ctypes.c_int]
    dll.phid_scan.restype = ctypes.c_int
    dll.phid_open.argtypes = [ctypes.c_char_p]
    dll.phid_open.restype = ctypes.c_void_p
    dll.phid_read.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ubyte), ctypes.c_int, ctypes.c_int]
    dll.phid_read.restype = ctypes.c_int
    dll.phid_close.argtypes = [ctypes.c_void_p]
    dll.phid_close.restype = None
    dll.phid_last_error.argtypes = []
    dll.phid_last_error.restype = ctypes.c_int
    return dll, ""


def scan_devices(dll) -> List[dict]:
    """The matching devices as dicts (path, vendor_id, product_id, product, manufacturer, serial, report_len)."""
    cap = SCAN_BUF_INITIAL
    for _ in range(4):  # start with a normal buffer so one scan call suffices; grow only if needed
        buf = ctypes.create_string_buffer(cap)
        count = dll.phid_scan(buf, len(buf))
        if count >= 0:
            return json.loads(buf.value.decode("utf-8"))
        cap = -count + 256
    return []


class PloverHidReader(StenoSource):
    name = "plover_hid"

    def __init__(self, dll_loader: Callable = _load_dll, scan_interval: float = SCAN_INTERVAL_S,
                 clock: Callable[[], float] = time.monotonic):
        super().__init__()
        self._dll, self._unavailable = dll_loader()
        self._scan_interval = scan_interval
        self._clock = clock
        self._lock = threading.Lock()
        self._devices: Dict[str, dict] = {}
        # path -> {"delay", "retry_at"}: a device that would not open, or died soon
        # after opening, waits this long before the next open, doubling each time.
        # A device that stays up STABLE_S, or leaves the list, starts over.
        self._retry: Dict[str, dict] = {}
        self._errors: Dict[str, str] = {}  # path -> why it would not open, for the status
        self._running = False
        self._status_seq = 0
        self._wake = threading.Event()
        self._scanner: Optional[threading.Thread] = None
        self._error = ""
        # Chording across every wanted device. One lock keeps a stroke and its
        # live keys in order when both halves of a split keyboard report at once.
        self._chord = HidChord()
        self._chord_lock = threading.Lock()
        self._wanted: frozenset = frozenset()  # device keys explicitly selected by the page; empty = none
        self._shown: List[str] = []  # the live keys last sent
        # The page's input epoch, set by its last use/reset and stamped on each
        # stroke, so a stroke finished before a reset reached here is dropped there.
        self._epoch = 0

    # --- state ---
    @property
    def available(self) -> bool:
        return self._dll is not None

    def get_status(self) -> dict:
        with self._lock:
            devices = [{key: info[key] for key in ("id", "vendor_id", "product_id", "product", "manufacturer", "serial")}
                       for info in self._devices.values()]
            failed = next(iter(self._errors.values()), "")
            seq = self._status_seq
        return {
            "available": self.available,
            "running": self._running,
            "connected": bool(devices),
            "devices": devices,
            "error": self._unavailable or self._error or failed,
            "seq": seq,
        }

    # --- chording ---
    def set_wanted(self, keys: List[str], epoch: Optional[int] = None):
        """The page's selected device key(s); an empty list chords no device."""
        wanted = frozenset(keys)
        with self._lock:
            unwanted = [path for path, info in self._devices.items() if device_key(info) not in wanted]
        with self._chord_lock:
            self._wanted = wanted
            if epoch is not None:
                self._epoch = epoch
            for path in unwanted:
                self._forget(path)

    def reset_chord(self, epoch: Optional[int] = None):
        """The page retired its input: drop the open chord; keys still held stay out until released."""
        with self._chord_lock:
            if epoch is not None:
                self._epoch = epoch
            self._chord.reset()
            self._send_keys()

    def _report(self, device: dict, report: bytes):
        keys = parse_report(report)
        if keys is None:
            return
        with self._chord_lock:
            if device_key(device) not in self._wanted:
                return
            stroke = self._chord.report(device["id"], keys)
            if stroke:
                self._shown = []
                self._notify({"type": "stroke", "raw_keys": stroke, "epoch": self._epoch})
            else:
                self._send_keys()

    def _send_keys(self):
        """The open chord's keys, sent only when they changed (a held chord repeats its report)."""
        pressed = self._chord.pressed()
        if pressed != self._shown:
            self._shown = pressed
            if pressed:
                self._notify({"type": "keys", "raw_keys": pressed})

    def _forget(self, path: str):
        self._chord.forget(path)
        self._send_keys()

    # --- lifecycle ---
    def start(self) -> dict:
        if not self.available:
            return self.get_status()
        with self._lock:
            # Start and "Scan now" try every listed device at once.
            self._retry.clear()
            self._errors.clear()
            if not self._running:
                self._running = True
                self._error = ""
                self._status_seq += 1
                self._wake.clear()
                self._scanner = threading.Thread(target=self._scan_loop, daemon=True, name="plover-hid-scan")
                self._scanner.start()
            else:
                self._wake.set()
        return self.get_status()

    def stop(self) -> dict:
        with self._lock:
            self._running = False
            self._status_seq += 1
            self._wake.set()
            self._retry.clear()
            self._errors.clear()
            readers = [info["thread"] for info in self._devices.values()]
            scanner = self._scanner
            self._scanner = None
        for thread in readers:
            thread.join(timeout=1.0)
        with self._chord_lock:
            self._chord.clear()
            self._shown = []
        if scanner and scanner is not threading.current_thread():
            scanner.join(timeout=2.0)
        self._notify_status()
        return self.get_status()

    def _scan_loop(self):
        while self._running:
            self.scan_once()
            self._wake.wait(self._scan_interval)
            self._wake.clear()

    def _back_off(self, path: str, now: float):
        """Called with self._lock held."""
        last = self._retry.get(path)
        delay = min(OPEN_RETRY_MAX_S, last["delay"] * 2) if last else OPEN_RETRY_S
        self._retry[path] = {"delay": delay, "retry_at": now + delay}

    def scan_once(self):
        try:
            found = scan_devices(self._dll)
            self._error = ""
        except Exception as err:
            found = []
            self._error = f"Device scan failed: {err}"
        changed = False
        now = self._clock()
        for info in found:
            path = info.get("path", "")
            with self._lock:
                retry = self._retry.get(path)
                if not self._running or not path or path in self._devices or (retry and now < retry["retry_at"]):
                    continue
            handle = self._dll.phid_open(path.encode("utf-8"))
            if not handle:
                error = f"Could not open {info.get('product') or 'the device'} (error {self._dll.phid_last_error()})"
                with self._lock:
                    self._back_off(path, now)
                    known = self._errors.get(path)
                    self._errors[path] = error
                if known != error:
                    print(f"[PloverHID] {error}; retrying")
                    changed = True
                continue
            device = {**info, "id": path, "handle": handle, "opened_at": now}
            device["thread"] = threading.Thread(target=self._read_loop, args=(device,), daemon=True, name="plover-hid-read")
            discard = False
            with self._lock:
                if not self._running or path in self._devices:
                    discard = True
                else:
                    changed |= self._errors.pop(path, None) is not None
                    self._devices[path] = device
            if discard:
                self._dll.phid_close(handle)
                continue
            device["thread"].start()
            print(f"[PloverHID] Opened {info.get('product') or path}")
            changed = True
        # A device no longer listed starts over when it comes back.
        present = {info.get("path") for info in found}
        with self._lock:
            for path in [p for p in self._retry if p not in present]:
                del self._retry[path]
            for path in [p for p in self._errors if p not in present]:
                del self._errors[path]
                changed = True
        if changed:
            with self._lock:
                self._status_seq += 1
            self._notify_status()

    def _read_loop(self, device: dict):
        buf = (ctypes.c_ubyte * REPORT_CAP)()
        handle = device["handle"]
        gone = False
        try:
            while self._running:
                got = self._dll.phid_read(handle, buf, REPORT_CAP, READ_TIMEOUT_MS)
                if got < 0:
                    print(f"[PloverHID] {device.get('product') or device['id']} gone (error {self._dll.phid_last_error()})")
                    gone = True
                    break
                if got:
                    self._report(device, bytes(buf[:got]))
        finally:
            self._dll.phid_close(handle)
            # Its keys leave the chord before the path can be opened again.
            with self._chord_lock:
                self._forget(device["id"])
            now = self._clock()
            stable = now - device["opened_at"] >= STABLE_S
            with self._lock:
                self._devices.pop(device["id"], None)
                self._status_seq += 1
                if gone and not stable:
                    self._back_off(device["id"], now)
                elif gone:
                    self._retry.pop(device["id"], None)
            self._notify_status()
            # A device that was up and dropped off the bus is usually back within a
            # second or two: rescan now. One that dies right after opening waits its turn.
            if gone and stable:
                self._wake.set()


reader = PloverHidReader()
