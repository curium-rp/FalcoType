"""Managed reader lifecycle and RAM-only current-sentence prototype."""

import ipaddress

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response, JSONResponse
from pydantic import BaseModel, Field
from ..logic.reader_paths import load_reader_module
from ..logic.epub_launcher import reader_launcher
from ..logic.book_api import ReaderDisplaySnapshot


def _loopback_host(hostname):
    if hostname == "localhost":
        return True
    try:
        return ipaddress.ip_address(hostname).is_loopback
    except ValueError:
        return False


def require_app_origin(request: Request):
    # Host is checked too: base_url comes from Host, so a DNS-rebound name would
    # otherwise make a foreign page "same origin" with FalcoType.
    if not _loopback_host(request.url.hostname or ""):
        raise HTTPException(403, "EPUB sync requires FalcoType's loopback host.")
    if request.headers.get("sec-fetch-site", "same-origin") not in ("same-origin", "none"):
        raise HTTPException(403, "EPUB sync requires FalcoType's own origin.")
    origin = request.headers.get("origin")
    if origin and origin != str(request.base_url).rstrip("/"):
        raise HTTPException(403, "EPUB sync requires FalcoType's own origin.")


router = APIRouter(prefix="/api/epub", tags=["epub"], dependencies=[Depends(require_app_origin)])
_protocol = load_reader_module(__name__ + "._protocol", "falcotype_protocol")
Sync = _protocol.Sync
Command = _protocol.Command
PracticeStatus = _protocol.PracticeStatus


def relay(call):
    try:
        return call()
    except FileNotFoundError as exc:
        raise HTTPException(404, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(getattr(exc, "status_code", 503), detail=str(exc)) from exc


@router.get("/status")
def get_status():
    return reader_launcher.status()


@router.post("/start")
def start_reader():
    try:
        return reader_launcher.start()
    except (OSError, RuntimeError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.get("/current")
def current_sentence(session_id: str | None = Query(default=None, max_length=128)):
    return JSONResponse(relay(lambda: reader_launcher.current_sentence(session_id)), headers={"Cache-Control": "no-store"})


class OpenBook(BaseModel):
    path: str = Field(min_length=1, max_length=32768)


@router.post("/open")
def open_reader_book(payload: OpenBook):
    return relay(lambda: reader_launcher.open_book(payload.path))


@router.get("/page")
def current_page(book_id: str = Query(min_length=1, max_length=128),
                 page_index: int = Query(ge=0), page_revision: int = Query(ge=1)):
    return JSONResponse(relay(lambda: reader_launcher.current_page(book_id, page_index, page_revision)),
                        headers={"Cache-Control": "no-store"})


@router.get("/display-settings")
def display_settings():
    try:
        result = relay(reader_launcher.display_settings)
        validated = ReaderDisplaySnapshot.model_validate({key: result[key] for key in ("revision", "settings")})
    except (KeyError, ValueError, TypeError) as exc:
        raise HTTPException(502, "Reader display settings are invalid.") from exc
    return JSONResponse({**validated.model_dump(), "connection_id": result.get("connection_id")},
                        headers={"Cache-Control": "no-store"})


@router.post("/sync")
def sync(payload: Sync):
    return relay(lambda: reader_launcher.sync(payload.model_dump()))


@router.post("/command")
def command(payload: Command):
    result = relay(lambda: reader_launcher.command(payload.model_dump()))
    return JSONResponse(result, status_code=202 if result.get("status") == "queued" else 200)


@router.post("/practice-status")
def practice_status(payload: PracticeStatus):
    return relay(lambda: reader_launcher.practice_status(payload.model_dump()))


@router.get("/image/{book_id}/{image_id}")
def current_image(book_id: str, image_id: str):
    try:
        data, content_type = reader_launcher.current_image(book_id, image_id)
        return Response(data, media_type=content_type, headers={
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        })
    except ValueError as exc:
        raise HTTPException(400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(404, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(getattr(exc, "status_code", 503), detail=str(exc)) from exc
