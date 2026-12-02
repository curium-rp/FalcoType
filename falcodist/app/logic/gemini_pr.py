"""Gemini PR serial steno machine protocol parser and event dispatcher."""

import threading
import time
from typing import List, Optional

from app.logic.steno_source import StenoSource

try:
    import serial
    import serial.tools.list_ports
    SERIAL_AVAILABLE = True
except ImportError:
    SERIAL_AVAILABLE = False

# 42 steno key positions across 6 packet bytes (7 data bits per byte)
STENO_KEY_CHART = (
    "Fn", "#1", "#2", "#3", "#4", "#5", "#6",
    "S1-", "S2-", "T-", "K-", "P-", "W-", "H-",
    "R-", "A-", "O-", "*1", "*2", "res1", "res2",
    "pwr", "*3", "*4", "-E", "-U", "-F", "-R",
    "-P", "-B", "-L", "-G", "-T", "-S", "-D",
    "#7", "#8", "#9", "#A", "#B", "#C", "-Z"
)
# Keys that are never steno: a chord of only these is no stroke.
UNUSED_KEYS = frozenset(("Fn", "pwr", "res1", "res2"))


class GeminiPRReceiver(StenoSource):
    name = "gemini_pr"

    def __init__(self):
        super().__init__()
        self._serial = None
        self._running = False
        self._thread: Optional[threading.Thread] = None
        self.active_port: Optional[str] = None
        self.active_baudrate: int = 9600

    @staticmethod
    def list_ports() -> List[dict]:
        if not SERIAL_AVAILABLE:
            return []
        ports = []
        try:
            for p in serial.tools.list_ports.comports():
                ports.append({
                    "device": p.device,
                    "description": p.description,
                    "hwid": p.hwid
                })
        except Exception as err:
            print(f"[GeminiPR] List ports error: {err}")
        return ports

    def connect(self, port: str, baudrate: int = 9600) -> bool:
        if not SERIAL_AVAILABLE:
            raise RuntimeError("pyserial is not installed in the Python environment")
        baudrate = int(baudrate) or 9600
        if (
            self._running
            and self._serial
            and self._serial.is_open
            and self.active_port == port
            and self.active_baudrate == baudrate
        ):
            return True
        self.disconnect()
        try:
            self._serial = serial.Serial(port=port, baudrate=baudrate, timeout=0.1)
            self.active_port = port
            self.active_baudrate = baudrate
            self._running = True
            self._thread = threading.Thread(target=self._read_loop, daemon=True, name="gemini-pr-reader")
            self._thread.start()
            print(f"[GeminiPR] Connected to {port} @ {baudrate} baud")
            self._notify_status()
            return True
        except Exception as err:
            self._running = False
            self.active_port = None
            if self._serial:
                try:
                    self._serial.close()
                except Exception:
                    pass
                self._serial = None
            print(f"[GeminiPR] Failed to connect to {port}: {err}")
            raise err

    def disconnect(self):
        self._running = False
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=0.5)
        self._thread = None
        if self._serial:
            try:
                self._serial.close()
            except Exception:
                pass
            self._serial = None
        prev_port = self.active_port
        self.active_port = None
        if prev_port:
            print(f"[GeminiPR] Disconnected from {prev_port}")
            self._notify_status()

    def get_status(self) -> dict:
        is_connected = bool(self._running and self._serial and self._serial.is_open)
        return {
            "connected": is_connected,
            "port": self.active_port if is_connected else None,
            "baudrate": self.active_baudrate,
            "serial_available": SERIAL_AVAILABLE
        }

    def _drop_link(self, err: Exception) -> None:
        print(f"[GeminiPR] Serial link dropped: {err}")
        self._running = False
        self.active_port = None
        port = self._serial
        self._serial = None
        if port:
            try:
                port.close()
            except Exception:
                pass
        self._notify_status()

    def _read_loop(self):
        packet = bytearray()
        while self._running and self._serial and self._serial.is_open:
            try:
                b = self._serial.read(1)
                if not b:
                    continue
                byte_val = b[0]

                # MSB=1 marks start of a new 6-byte packet
                if byte_val & 0x80:
                    packet = bytearray([byte_val])
                elif len(packet) > 0:
                    packet.append(byte_val)

                if len(packet) == 6:
                    self._process_packet(packet)
                    packet = bytearray()
            except Exception as err:
                if self._running:
                    self._drop_link(err)
                return

    def _process_packet(self, packet: bytearray):
        if not (packet[0] & 0x80) or any(byte & 0x80 for byte in packet[1:]):
            return
        raw_keys = []
        for i, byte_val in enumerate(packet):
            for j in range(1, 8):
                if byte_val & (0x80 >> j):
                    idx = i * 7 + j - 1
                    if idx < len(STENO_KEY_CHART):
                        raw_keys.append(STENO_KEY_CHART[idx])

        # The machine's own key names: the page maps them through its layout.
        if any(key not in UNUSED_KEYS for key in raw_keys):
            self._notify({"type": "stroke", "raw_keys": raw_keys, "timestamp": int(time.time() * 1000)})


# Global singleton instance
receiver = GeminiPRReceiver()
