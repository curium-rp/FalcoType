"""Plover HID keyboards: start and stop the native reader (chorded in
app/logic/plover_hid.py). Its status, live chord keys and finished strokes reach
the page over the steno stream (steno_stream.py); the page's device choice and
input resets come back on it."""

from fastapi import APIRouter, WebSocket

from app.logic.plover_hid import reader
from app.routers.steno_stream import hub

router = APIRouter(prefix="/api/steno/plover_hid", tags=["steno-plover-hid"])


def _on_message(_ws: WebSocket, message: dict):
    # The page's remembered keyboards (vendor:product:name; [] = any) and its
    # input resets, each with its input epoch, which strokes carry back.
    epoch = message.get("epoch") if isinstance(message.get("epoch"), int) else None
    if message.get("type") == "use" and isinstance(message.get("keys"), list):
        reader.set_wanted([key for key in message["keys"] if isinstance(key, str)], epoch)
    elif message.get("type") == "reset":
        reader.reset_chord(epoch)


hub.attach(reader, on_message=_on_message)


@router.post("/start")
def start_reader():
    """Starts the 1 s device scan, or scans right away when it already runs."""
    return {"ok": reader.available, "status": reader.start()}


@router.post("/stop")
def stop_reader():
    return {"ok": True, "status": reader.stop()}
