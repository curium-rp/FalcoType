"""HTTP access to every setting (logic/settings_store.py)."""

from fastapi import APIRouter, Body, HTTPException

from ..logic.settings_store import SettingsError, read_all, save

router = APIRouter()


def _after_history_save():
    from .practice_history import cleanup_history
    cleanup_history()


# Work a zone needs once its new values are stored.
AFTER_SAVE = {"app.history": _after_history_save}


@router.get("/api/settings")
def get_settings():
    return read_all()


@router.put("/api/settings")
def put_settings(patches: dict = Body(...)):
    try:
        saved = save(patches)
    except SettingsError as exc:
        raise HTTPException(status_code=422, detail=exc.errors) from exc
    for zone in saved:
        if zone in AFTER_SAVE:
            AFTER_SAVE[zone]()
    return saved
