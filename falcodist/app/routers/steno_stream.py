"""The page's one steno stream at /api/steno/stream.

Out: every input source's status (each one on connect, then as it changes) and
its strokes, each message naming its `source`. In: the page's messages for a
source (Plover HID's devices and resets, Plover-life's practice mute), routed
by their `source`.

Each page has its own ordered queue. A page that stalls is closed rather than
lose or reorder strokes; it reconnects and gets every status again.
"""

import asyncio
import json
from typing import Callable, Dict, List, Optional

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.logic.steno_source import StenoSource

QUEUE_SIZE = 128
SEND_TIMEOUT = 1.0

Handler = Callable[[WebSocket, dict], None]


class StreamHub:
    def __init__(self):
        self._sources: Dict[str, StenoSource] = {}
        self._handlers: Dict[str, Handler] = {}
        self._closers: List[Callable[[WebSocket], None]] = []
        self._queues: Dict[WebSocket, asyncio.Queue] = {}
        self._senders: Dict[WebSocket, asyncio.Task] = {}
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    def attach(self, source: StenoSource, *, on_message: Optional[Handler] = None,
               on_close: Optional[Callable[[WebSocket], None]] = None):
        """A source joins the stream; its page messages go to on_message (on the event loop)."""
        self._sources[source.name] = source
        if on_message:
            self._handlers[source.name] = on_message
        if on_close:
            self._closers.append(on_close)
        source.add_subscriber(self.publish)

    def publish(self, payload: dict):
        """Any thread: queue a message for every open page, in order."""
        loop = self._loop
        if loop and loop.is_running():
            try:
                loop.call_soon_threadsafe(self._fan_out, payload)
            except RuntimeError:
                pass

    def _fan_out(self, payload: dict):
        for ws, queue in list(self._queues.items()):
            try:
                queue.put_nowait(payload)
            except asyncio.QueueFull:
                self._queues.pop(ws, None)
                sender = self._senders.get(ws)
                if sender:
                    sender.cancel()

    async def _send(self, ws: WebSocket, queue: asyncio.Queue):
        try:
            while True:
                await asyncio.wait_for(ws.send_json(await queue.get()), SEND_TIMEOUT)
        except Exception:
            pass
        finally:
            self._queues.pop(ws, None)
            try:
                await asyncio.wait_for(ws.close(), SEND_TIMEOUT)
            except Exception:
                pass

    async def serve(self, ws: WebSocket):
        self._loop = asyncio.get_running_loop()
        await ws.accept()
        queue = asyncio.Queue(maxsize=QUEUE_SIZE)
        for source in self._sources.values():
            queue.put_nowait(source.status_message())
        self._queues[ws] = queue
        sender = asyncio.create_task(self._send(ws, queue))
        self._senders[ws] = sender
        try:
            while True:
                try:
                    message = json.loads(await ws.receive_text())
                except ValueError:
                    continue
                handler = self._handlers.get(message.get("source")) if isinstance(message, dict) else None
                if handler:
                    handler(ws, message)
        except WebSocketDisconnect:
            pass
        except Exception as err:
            print(f"[StenoStream] closed: {err}")
        finally:
            self._queues.pop(ws, None)
            self._senders.pop(ws, None)
            for close in self._closers:
                close(ws)
            if not sender.done():
                sender.cancel()
            try:
                await sender
            except asyncio.CancelledError:
                pass


hub = StreamHub()
router = APIRouter(tags=["steno-stream"])


@router.websocket("/api/steno/stream")
async def steno_stream(websocket: WebSocket):
    await hub.serve(websocket)
