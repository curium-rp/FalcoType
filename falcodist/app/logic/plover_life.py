"""Plover-life client: pair once, then take live raw strokes from our own steno engine.

The protocol is Plover-life's local WebSocket API (PloverRS ALL_md/websocket.md).
FalcoType translates the strokes itself, so while its window has focus the page
asks for practice mute (Plover-life types nothing). Unfocused, Plover-life types
into other apps as usual. The key from pairing is saved in
userdata/plover_life.json, not in settings, because the page reads settings.
"""

from __future__ import annotations

import asyncio
import json
import re
import threading
import time
from typing import Any, Dict, Optional

from app.config import plover_life_key_file
from app.logic.steno_source import StenoSource

HOST = "127.0.0.1"  # not localhost: Plover-life has no IPv6 listener
DEFAULT_PORT = 8765
APP_NAME = "FalcoType"
OPEN_TIMEOUT = 5
BACKOFF = (1, 2, 5, 10, 30)  # seconds, then every 30 s while Plover-life is closed
CODE_CHARS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"  # Crockford Base32

# Close codes after which retrying cannot help: the user has to act.
FORGET_KEY = {4001, 4004}
NEEDS_USER = {4000, 4001, 4002, 4003, 4004, 4005, 4006}
CLOSE_DETAIL = {
    4000: "Plover-life refused the hello. Update FalcoType or Plover-life.",
    4001: "Plover-life doesn't know this app. Pair again.",
    4002: "Wrong or expired code. Make a new one in Plover-life.",
    4003: "Paused in Plover-life. Resume it there, then Connect.",
    4004: "The key was reset in Plover-life. Pair again.",
    4005: "Plover-life refused this app's origin.",
    4006: "Pairing was denied or not answered in Plover-life.",
    4009: "Plover-life has too many apps connected.",
}
REFUSED = -1  # HTTP refusal during the upgrade (403 / 400)


def normalize_code(code: str) -> str:
    """'k7qm-2xpd' -> 'K7QM2XPD'; '' when it can't be a pairing code."""
    text = re.sub(r"[\s-]", "", str(code or "")).upper()
    return text if len(text) == 8 and all(c in CODE_CHARS for c in text) else ""


def _load_key() -> str:
    try:
        key = json.loads(plover_life_key_file.read_text(encoding="utf-8")).get("key", "")
    except (OSError, ValueError, AttributeError):
        return ""
    return key if isinstance(key, str) and re.fullmatch(r"[0-9a-f]{64}", key) else ""


def _save_key(key: str, app_id: str):
    plover_life_key_file.parent.mkdir(parents=True, exist_ok=True)
    tmp = plover_life_key_file.with_suffix(".tmp")
    tmp.write_text(json.dumps({"key": key, "appId": app_id}), encoding="utf-8")
    tmp.replace(plover_life_key_file)


def _delete_key():
    try:
        plover_life_key_file.unlink()
    except FileNotFoundError:
        pass


class PloverLifeClient(StenoSource):
    """One connection to Plover-life, run on its own asyncio loop thread.

    States: off, pair (no key: waiting for a code), connecting, approving (code
    sent: the user answers in Plover-life), connected, waiting (retry countdown),
    stopped (a close code that needs the user).
    """

    name = "plover_life"

    def __init__(self):
        super().__init__()
        self._lock = threading.Lock()
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._task: Optional[asyncio.Task] = None
        self._socket = None
        self._port = DEFAULT_PORT
        self._code = ""
        self._mute_wanted = False
        self._mute_sent: Optional[bool] = None
        self._server: Dict[str, Any] = {}
        self._allow: Dict[str, bool] = {}
        self._state, self._detail, self._retry_at_ms = "off", "Off", None

    # ---- called from FastAPI threads ----

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            server, allow = dict(self._server), dict(self._allow)
            state, detail, retry_at = self._state, self._detail, self._retry_at_ms
        return {
            "type": "status",
            "state": state,
            "detail": detail,
            "connected": state == "connected",
            "paired": bool(_load_key()),
            "port": self._port,
            "retry_at_ms": retry_at,
            "machine": server.get("machine", ""),
            "machine_connection": server.get("connection", ""),
            "muted": bool(server.get("muted")),
            "muted_by": server.get("mutedBy", ""),
            "can_mute": allow.get("mute", True),
            "strokes_allowed": allow.get("strokes", True),
        }

    def start(self, port: int = DEFAULT_PORT, *, retry: bool = False) -> Dict[str, Any]:
        """Runs the connection. Already running on this port: no change unless `retry`."""
        port = int(port)
        with self._lock:
            running = self._task is not None and not self._task.done()
            same = port == self._port and running and (not retry or self._state in ("connected", "approving"))
            self._port = port
        if not same:
            self._run(self._restart())
        return self.get_status()

    def stop(self) -> Dict[str, Any]:
        self._code = ""
        self._run(self._cancel(final=True))
        return self.get_status()

    def pair(self, code: str) -> Dict[str, Any]:
        """Connects with a pairing code from Plover-life's Extensions screen."""
        clean = normalize_code(code)
        if not clean:
            self._set_state(self._state, "That isn't a pairing code (8 letters and digits).")
            return self.get_status()
        self._code = clean
        self._run(self._restart())
        return self.get_status()

    def forget(self) -> Dict[str, Any]:
        _delete_key()
        self._code = ""
        self._run(self._restart())
        return self.get_status()

    def set_mute(self, on: bool):
        """Practice mute: Plover-life types nothing while FalcoType has focus."""
        self._mute_wanted = bool(on)
        loop = self._loop
        if loop and loop.is_running():
            asyncio.run_coroutine_threadsafe(self._sync_mute(), loop)

    # ---- loop thread ----

    def _run(self, coro):
        loop = self._ensure_loop()
        future = asyncio.run_coroutine_threadsafe(coro, loop)
        try:
            future.result(timeout=2)
        except Exception as err:
            print(f"[PloverLife] {err}")

    def _ensure_loop(self) -> asyncio.AbstractEventLoop:
        with self._lock:
            if self._loop and self._loop.is_running():
                return self._loop
            loop = asyncio.new_event_loop()
            ready = threading.Event()

            def main():
                asyncio.set_event_loop(loop)
                loop.call_soon(ready.set)
                loop.run_forever()

            threading.Thread(target=main, daemon=True, name="plover-life").start()
            ready.wait(2)
            self._loop = loop
            return loop

    async def _cancel(self, final: bool):
        task, self._task = self._task, None
        if task and not task.done():
            task.cancel()
            try:
                await task
            except BaseException:
                pass
        if final:
            self._set_state("off", "Off")

    async def _restart(self):
        await self._cancel(final=False)
        self._task = asyncio.get_running_loop().create_task(self._supervise())

    async def _supervise(self):
        failures = 0
        while True:
            key, code = _load_key(), self._code
            self._code = ""  # a code works once
            if not key and not code:
                self._set_state("pair", "Not paired. Enter the code from Plover-life.")
                return
            self._set_state("approving" if code else "connecting",
                            "Allow FalcoType in Plover-life." if code else "Connecting…")
            close, reached = await self._session(key, code)
            if reached:
                failures = 0
            if close is None and code and not _load_key():
                self._set_state("pair", f"Plover-life isn't running on port {self._port}.")
                return
            if close in FORGET_KEY:
                _delete_key()
            if close in NEEDS_USER or close == REFUSED:
                detail = CLOSE_DETAIL.get(close, "Plover-life refused the connection.")
                self._set_state("pair" if not _load_key() else "stopped", detail)
                return
            delay = BACKOFF[min(failures, len(BACKOFF) - 1)]
            failures += 1
            detail = CLOSE_DETAIL.get(close) or ("Plover-life isn't running." if close is None else "Connection lost.")
            self._set_state("waiting", f"{detail} Retrying in {delay}s.", retry_at_ms=int((time.time() + delay) * 1000))
            await asyncio.sleep(delay)

    async def _session(self, key: str, code: str):
        """One connection. Returns (close code or None when unreachable, got welcome)."""
        from websockets.asyncio.client import connect
        from websockets.exceptions import ConnectionClosed, InvalidHandshake

        hello = {"type": "hello", "v": 1, "app": APP_NAME, **({"code": code} if code else {"key": key})}
        reached = False
        try:
            async with connect(f"ws://{HOST}:{self._port}", open_timeout=OPEN_TIMEOUT,
                               close_timeout=1, max_size=1 << 20) as socket:
                await socket.send(json.dumps(hello))
                self._socket, self._mute_sent = socket, None
                async for raw in socket:
                    try:
                        message = json.loads(raw)
                    except (TypeError, ValueError):
                        continue
                    if isinstance(message, dict) and await self._handle(message):
                        reached = True
                return socket.close_code or 1000, reached
        except ConnectionClosed as err:
            return (err.rcvd.code if err.rcvd else 1006), reached
        except InvalidHandshake:
            return REFUSED, reached
        except (OSError, asyncio.TimeoutError):
            return None, reached
        finally:
            self._socket = None
            with self._lock:
                self._server, self._allow = {}, {}

    async def _handle(self, message: dict) -> bool:
        """Applies one event. True on welcome."""
        kind = message.get("type")
        if kind == "paired":
            _save_key(str(message.get("key", "")), str(message.get("appId", "")))  # sent only once
        elif kind == "welcome":
            with self._lock:
                self._allow = dict(message.get("allow") or {})
            # Raw output and the engine's text aren't used: FalcoType translates.
            await self._send({"type": "subscribe", "req": "sub", "strokes": True, "output": False, "status": True})
            self._set_state("connected", "Connected.")
            await self._sync_mute()
            return True
        elif kind == "stroke":
            # Plover-life's key names; the page maps them.
            keys = message.get("keys")
            if isinstance(keys, list) and keys:
                self._notify({"type": "stroke", "keys": [str(key) for key in keys],
                              "outline": str(message.get("outline") or ""), "id": message.get("id"),
                              "timestamp": int(message.get("time") or time.time() * 1000)})
        elif kind == "status":
            with self._lock:
                self._server = message
            self._notify_status()
        elif kind == "allow":
            with self._lock:
                self._allow = {k: bool(message.get(k)) for k in ("strokes", "output", "mute")}
            if not self._allow["mute"]:
                self._mute_sent = False  # Plover-life cleared it
            self._notify_status()
        elif kind == "reply" and message.get("req") == "mute" and not message.get("ok"):
            self._set_state(self._state, f"Practice mute refused: {message.get('error', '')}".strip())
        return False

    async def _sync_mute(self):
        want = self._mute_wanted and self._allow.get("mute", False) and self._state == "connected"
        if self._socket is None or want == bool(self._mute_sent):
            return
        self._mute_sent = want
        await self._send({"type": "mute_os", "req": "mute", "muted": want})

    async def _send(self, message: dict):
        socket = self._socket
        if socket is None:
            return
        try:
            await socket.send(json.dumps(message))
        except Exception as err:
            print(f"[PloverLife] send failed: {err}")

    def _set_state(self, state: str, detail: str, *, retry_at_ms=None):
        with self._lock:
            self._state, self._detail, self._retry_at_ms = state, detail, retry_at_ms
        self._notify_status()


client = PloverLifeClient()
