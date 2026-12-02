"""Plover's websocket plugin: enable, connect and disable the backend client.
Status and strokes reach the page over the steno stream (steno_stream.py)."""

from fastapi import APIRouter

from app.logic.plover_ws import MAX_STARTUP_ATTEMPTS, client
from app.routers.steno_stream import hub

router = APIRouter(prefix="/api/steno/plover", tags=["steno-plover"])
hub.attach(client)


@router.post("/enable")
def enable_plugin():
    try:
        client.enable(max_attempts=MAX_STARTUP_ATTEMPTS)
    except Exception as err:
        print(f"[PloverWS] enable failed: {err}")
    return {"ok": True, "status": client.get_status()}


@router.post("/connect")
def connect_plugin():
    try:
        client.connect(max_attempts=MAX_STARTUP_ATTEMPTS)
    except Exception as err:
        print(f"[PloverWS] connect failed: {err}")
    return {"ok": True, "status": client.get_status()}


@router.post("/disable")
def disable_plugin():
    try:
        client.disable()
    except Exception as err:
        print(f"[PloverWS] disable failed: {err}")
    return {"ok": True, "status": client.get_status()}
