"""Plover plover_websocket_server client. Handshake, reconnect, never blocks the UI."""

from __future__ import annotations

import asyncio
import json
import threading
import time
from typing import Any, Dict, Optional
from urllib.parse import urlencode

import requests
from nacl.encoding import Base64Encoder, HexEncoder
from nacl.public import Box, PrivateKey, PublicKey

from app.logic.steno_source import StenoSource

PLOVER_HOST = "127.0.0.1"
PLOVER_PORT = 8086
HTTP_TIMEOUT = 1.5
WS_OPEN_TIMEOUT = 3.0
STARTUP_DELAYS = (3.0, 15.0, 30.0)
MAX_STARTUP_ATTEMPTS = len(STARTUP_DELAYS)


class MailBox:
    """NaCl box used by nacl_middleware / plover_websocket_server."""

    def __init__(self, private_key: PrivateKey, hex_public_key: str):
        self._box = Box(private_key, PublicKey(hex_public_key, HexEncoder))

    def box(self, message: Any) -> str:
        payload = json.dumps(message).encode("utf-8")
        return self._box.encrypt(payload, encoder=Base64Encoder).decode("utf-8")

    def unbox(self, encrypted_message: str) -> Any:
        raw = self._box.decrypt(encrypted_message, encoder=Base64Encoder)
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8")
        return json.loads(raw)


def backoff_delay(attempt: int) -> float:
    return STARTUP_DELAYS[min(max(attempt, 0), MAX_STARTUP_ATTEMPTS - 1)]


def parse_public_key(response: requests.Response) -> str:
    try:
        data = response.json()
    except ValueError:
        data = (response.text or "").strip().strip('"')
    if isinstance(data, dict):
        data = data.get("public_key") or data.get("publicKey") or ""
    return str(data or "").strip().strip('"')


def parse_on_stroked(payload: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(payload, dict):
        return None
    data = payload.get("on_stroked")
    if data is None and ("rtfcre" in payload or "keys" in payload):
        data = payload
    if not isinstance(data, dict):
        return None
    # Plover's own key names and outline; the page maps and formats them.
    raw = data.get("keys") or data.get("steno_keys")
    keys = [str(key) for key in raw] if isinstance(raw, list) else []
    outline = str(data.get("rtfcre") or "").strip()
    if not outline and not keys:
        return None
    return {
        "type": "stroke",
        "outline": outline,
        "keys": keys,
        "paper": str(data.get("paper") or ""),
        "timestamp": int(time.time() * 1000),
    }


class PloverWsClient(StenoSource):
    name = "plover"

    def __init__(self):
        super().__init__()
        self._enabled = False
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._socket = None
        self._lock = threading.Lock()
        self._lifecycle_lock = threading.RLock()
        self._task: Optional[asyncio.Task] = None
        self._pending_start = None
        self._startup_attempts = 0
        self._status = {
            "type": "status",
            "connected": False,
            "enabled": False,
            "state": "disabled",
            "port": PLOVER_PORT,
            "host": PLOVER_HOST,
            "detail": "Disabled",
            "retry_at_ms": None,
            "attempt": 0,
            "max_attempts": MAX_STARTUP_ATTEMPTS,
        }
        self._last_stroke_ms = 0

    def is_connected(self) -> bool:
        with self._lock:
            return bool(self._status.get("connected") and self._socket is not None)

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            return dict(self._status)

    def enable(self, max_attempts: int = MAX_STARTUP_ATTEMPTS):
        with self._lifecycle_lock:
            if self._enabled:
                return
            limit = min(max(1, max_attempts), MAX_STARTUP_ATTEMPTS)
            if self._startup_attempts >= limit:
                self._enabled = True
                self._set_status(False, "disconnected", "Automatic attempts finished. Click Connect Plover to retry.")
                return
            self._start_worker(limit, manual=False)

    def connect(self, max_attempts: int = MAX_STARTUP_ATTEMPTS):
        with self._lifecycle_lock:
            if self.is_connected():
                return
            # Repeated requests must preserve a pending countdown or handshake.
            if self._enabled and self._thread and self._thread.is_alive() and not self._stop.is_set():
                return
            limit = min(max(1, max_attempts), MAX_STARTUP_ATTEMPTS)
            self._start_worker(limit, manual=True)

    def _start_worker(self, max_attempts: int, manual: bool):
        with self._lock:
            self._enabled = True
            if self._thread and self._thread.is_alive():
                # A disabled worker may still be closing its socket or HTTP request.
                # Its stop event stays set; replacement starts only after cleanup.
                self._pending_start = (max_attempts, manual)
                thread = None
            else:
                self._stop = threading.Event()
                thread = threading.Thread(
                    target=self._thread_main, args=(self._stop, max_attempts, manual),
                    daemon=True, name="plover-ws",
                )
                self._thread = thread
        if thread is None:
            self._set_status(False, "connecting", "Finishing previous connection…")
            return
        self._set_status(False, "connecting", "Connecting to Plover…", max_attempts=max_attempts)
        thread.start()

    def disable(self):
        with self._lifecycle_lock:
            with self._lock:
                self._enabled = False
                self._pending_start = None
                self._stop.set()
                thread, loop, task = self._thread, self._loop, self._task
            if loop and loop.is_running() and task:
                try:
                    loop.call_soon_threadsafe(task.cancel)
                except RuntimeError:
                    pass
            self._set_status(False, "disabled", "Disabled")
        if thread and thread is not threading.current_thread():
            thread.join(timeout=1.2)

    def _set_status(self, connected: bool, state: str, detail: str, *,
                    retry_at_ms=None, attempt=0, max_attempts=MAX_STARTUP_ATTEMPTS):
        with self._lock:
            enabled = self._enabled
            self._status = {
                "type": "status",
                "connected": connected and enabled,
                "enabled": enabled,
                "state": "disabled" if not enabled else state,
                "port": PLOVER_PORT,
                "host": PLOVER_HOST,
                "detail": "Disabled" if not enabled else detail,
                "retry_at_ms": retry_at_ms if enabled else None,
                "attempt": attempt,
                "max_attempts": max_attempts,
            }
            snapshot = dict(self._status)
        self._notify(snapshot)

    def _thread_main(self, stop: threading.Event, max_attempts: int, manual: bool):
        loop = None
        try:
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            with self._lock:
                self._loop = loop
                task = loop.create_task(self._supervisor(stop, max_attempts, manual))
                self._task = task
                if stop.is_set():
                    task.cancel()
            loop.run_until_complete(task)
        except asyncio.CancelledError:
            pass
        except Exception as err:
            print(f"[PloverWS] loop ended: {err}")
            if not stop.is_set():
                self._set_status(False, "disconnected", "Disconnected")
        finally:
            if loop is not None:
                try:
                    loop.run_until_complete(loop.shutdown_asyncgens())
                    loop.run_until_complete(loop.shutdown_default_executor())
                except Exception as err:
                    print(f"[PloverWS] cleanup failed: {err}")
                finally:
                    loop.close()
            with self._lifecycle_lock:
                with self._lock:
                    self._loop = self._task = self._socket = self._thread = None
                    pending = self._pending_start if self._enabled else None
                    self._pending_start = None
                if pending:
                    self._start_worker(*pending)

    async def _supervisor(self, stop: threading.Event, max_attempts: int, manual: bool):
        attempt = 0
        detail = "Connecting to Plover…"
        while self._enabled and not stop.is_set():
            used = attempt if manual else self._startup_attempts
            if used >= max_attempts:
                self._set_status(False, "disconnected", detail, attempt=used, max_attempts=max_attempts)
                return
            delay = 0 if manual and used == 0 else backoff_delay(used)
            self._set_status(
                False, "connecting", detail,
                retry_at_ms=int((time.time() + delay) * 1000) if delay else None,
                attempt=used + 1, max_attempts=max_attempts,
            )
            if delay:
                await self._idle(delay, stop)
            if not self._enabled or stop.is_set():
                return
            attempt += 1
            if not manual:
                self._startup_attempts += 1
            try:
                await self._connect_once(stop)
                detail = "Disconnected"
            except Exception as err:
                detail = _status_detail(err)

    async def _idle(self, seconds: float, stop: threading.Event):
        end = time.monotonic() + seconds
        while self._enabled and not stop.is_set() and time.monotonic() < end:
            await asyncio.sleep(min(0.1, max(0, end - time.monotonic())))

    async def _connect_once(self, stop: threading.Event):
        loop = asyncio.get_running_loop()
        self._set_status(False, "connecting", "Connecting to Plover…")
        public_key = await loop.run_in_executor(None, _fetch_public_key)
        if stop.is_set() or not self._enabled:
            return
        client_key = PrivateKey.generate()
        mailbox = MailBox(client_key, public_key)
        client_pub = client_key.public_key.encode(encoder=HexEncoder).decode("utf-8")
        boxed = mailbox.box({"connect": True})
        query = urlencode({"publicKey": client_pub, "encryptedMessage": boxed})
        uri = f"ws://{PLOVER_HOST}:{PLOVER_PORT}/websocket?{query}"

        from websockets.asyncio.client import connect

        async with connect(
            uri,
            open_timeout=WS_OPEN_TIMEOUT,
            close_timeout=1,
            ping_interval=10,
            ping_timeout=10,
        ) as socket:
            if stop.is_set() or not self._enabled:
                return
            with self._lock:
                self._socket = socket
                self._last_stroke_ms = 0
            self._set_status(True, "connected", f"Connected (Port {PLOVER_PORT})")
            try:
                while self._enabled and not stop.is_set():
                    message = await socket.recv()
                    if stop.is_set() or not self._enabled:
                        break
                    try:
                        payload = mailbox.unbox(message) if isinstance(message, str) else json.loads(message)
                    except Exception:
                        try:
                            payload = json.loads(message)
                        except Exception:
                            continue
                    self._handle_payload(payload)
            finally:
                with self._lock:
                    self._socket = None
                    self._last_stroke_ms = 0
                if not stop.is_set():
                    self._set_status(False, "disconnected", "Disconnected")

    def _handle_payload(self, payload: Any):
        stroke = parse_on_stroked(payload)
        if not stroke:
            return
        now = stroke["timestamp"]
        if self._last_stroke_ms:
            stroke["duration_ms"] = max(0, now - self._last_stroke_ms)
        self._last_stroke_ms = now
        self._notify(stroke)


def _fetch_public_key() -> str:
    url = f"http://{PLOVER_HOST}:{PLOVER_PORT}/getpublickey"
    try:
        response = requests.get(url, timeout=HTTP_TIMEOUT)
        response.raise_for_status()
    except requests.RequestException as err:
        raise ConnectionError("Plover server not detected") from err
    key = parse_public_key(response)
    if not key:
        raise ConnectionError("Plover server not detected")
    return key


def _status_detail(err: BaseException) -> str:
    text = str(err).lower()
    name = type(err).__name__
    if "403" in text or "forbidden" in text:
        return "Disconnected (approve this app in Plover)"
    if any(token in text for token in ("refused", "10061", "connect call failed", "not detected")):
        return "Disconnected (Plover server not detected)"
    if "timeout" in text or name in {"TimeoutError", "ConnectTimeout", "ReadTimeout"}:
        return "Disconnected (Plover server not detected)"
    return "Disconnected"


client = PloverWsClient()
