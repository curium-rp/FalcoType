"""Plover-life: start/stop and pairing. The connection itself is
app/logic/plover_life.py; its status and strokes reach the page over the steno
stream (steno_stream.py), and each page's practice-mute wish comes back on it."""

from typing import Dict

from fastapi import APIRouter, WebSocket
from pydantic import BaseModel, Field

from app.logic.plover_life import DEFAULT_PORT, client
from app.routers.steno_stream import hub

router = APIRouter(prefix="/api/steno/plover_life", tags=["steno-plover-life"])

# Each page's mute wish: its window has focus and Plover-life is its input.
_mute: Dict[WebSocket, bool] = {}


def _sync_mute():
    """Mute while any page wants it; a page that leaves stops wanting it."""
    client.set_mute(any(_mute.values()))


def _on_message(ws: WebSocket, message: dict):
    if message.get("type") == "mute":
        _mute[ws] = bool(message.get("on"))
        _sync_mute()


def _on_close(ws: WebSocket):
    if _mute.pop(ws, False):
        _sync_mute()


hub.attach(client, on_message=_on_message, on_close=_on_close)


class StartBody(BaseModel):
    port: int = Field(default=DEFAULT_PORT, ge=1024, le=65535)
    retry: bool = False


class PairBody(BaseModel):
    code: str = Field(max_length=20)
    port: int = Field(default=DEFAULT_PORT, ge=1024, le=65535)


@router.post("/start")
def start(body: StartBody):
    return {"ok": True, "status": client.start(body.port, retry=body.retry)}


@router.post("/stop")
def stop():
    return {"ok": True, "status": client.stop()}


@router.post("/pair")
def pair(body: PairBody):
    client.start(body.port)
    return {"ok": True, "status": client.pair(body.code)}


@router.post("/forget")
def forget():
    return {"ok": True, "status": client.forget()}
