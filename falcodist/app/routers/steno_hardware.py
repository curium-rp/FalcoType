"""Gemini PR serial steno machines: ports, connect and disconnect. Status and
strokes reach the page over the steno stream (steno_stream.py)."""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.logic.gemini_pr import receiver
from app.routers.steno_stream import hub

router = APIRouter(prefix="/api/steno/hardware", tags=["steno-hardware"])
hub.attach(receiver)


class ConnectRequest(BaseModel):
    port: str
    baudrate: int = 9600


@router.get("/ports")
def get_ports():
    return {"ports": receiver.list_ports()}


@router.get("/status")
def get_status():
    return receiver.get_status()


@router.post("/connect")
def connect_hardware(req: ConnectRequest):
    try:
        receiver.connect(req.port, req.baudrate)
        return {"ok": True, "status": receiver.get_status()}
    except Exception as err:
        raise HTTPException(status_code=400, detail=str(err))


@router.post("/disconnect")
def disconnect_hardware():
    receiver.disconnect()
    return {"ok": True, "status": receiver.get_status()}
