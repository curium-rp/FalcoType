"""API endpoints for on-demand Lapwing curriculum loading."""

from typing import Any, Dict
from fastapi import APIRouter, HTTPException

from ..logic.lapwing_curriculum import (
    get_lapwing_catalog,
    load_chapter_to_sqlite,
    load_all_chapters_to_sqlite,
)

router = APIRouter(prefix="/api/curriculum/lapwing", tags=["lapwing_curriculum"])


@router.get("/catalog")
def get_catalog():
    """Returns the list of bundled Lapwing chapters with their loaded status in SQLite."""
    catalog = get_lapwing_catalog()
    return {"status": "ok", "chapters": catalog}


@router.post("/load")
def load_chapter(payload: Dict[str, Any]):
    """Loads a specific Lapwing chapter on demand from the bundled curriculum into a practice group."""
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Invalid request body")
    
    identifier = payload.get("chapter")
    if identifier is None:
        identifier = payload.get("group")
    if identifier is None:
        identifier = payload.get("chapter_num")
    if identifier is None or str(identifier).strip() == "":
        raise HTTPException(status_code=400, detail="Missing chapter identifier (e.g. chapter: 5)")
    
    overwrite = bool(payload.get("overwrite", False))
    reset_status = bool(payload.get("reset_status", False))
    try:
        result = load_chapter_to_sqlite(identifier, overwrite=overwrite, reset_status=reset_status)
        return {"status": "ok", "result": result}
    except ValueError as err:
        raise HTTPException(status_code=404, detail=str(err))
    except Exception as err:
        raise HTTPException(status_code=500, detail=f"Failed to load chapter: {err}")


@router.post("/load-all")
def load_all(payload: Dict[str, Any] = None):
    """Loads all 13 bundled Lapwing chapters into SQLite databases."""
    overwrite = bool((payload or {}).get("overwrite", False))
    try:
        result = load_all_chapters_to_sqlite(overwrite=overwrite)
        return {"status": "ok", "result": result}
    except Exception as err:
        raise HTTPException(status_code=500, detail=f"Failed to load all chapters: {err}")
