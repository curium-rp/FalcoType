"""Practice screen wakelock."""

from fastapi import APIRouter
from pydantic import BaseModel

from app.logic.wakelock import hold_awake, is_awake, release_awake

router = APIRouter()


class WakeRequest(BaseModel):
    on: bool = False


@router.post("/api/system/wakelock")
def set_wakelock(body: WakeRequest):
    if body.on:
        hold_awake()
    else:
        release_awake()
    return {"on": is_awake()}


@router.get("/api/system/wakelock")
def get_wakelock():
    return {"on": is_awake()}
