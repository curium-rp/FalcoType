"""Language packages for the Book Reader (Japanese, Chinese).

The catalogue, detection and installer are the Reader's own module, loaded by
path. FalcoType only chooses the Python the Reader runs on and exposes it here,
so packages can be managed whether or not the Reader is running.
"""

import sys

from fastapi import APIRouter, HTTPException

from ..logic.reader_paths import load_reader_module, reader_python

router = APIRouter()
_MODULE = "localreader_language_packs"


def _packs():
    try:
        return sys.modules.get(_MODULE) or load_reader_module(_MODULE, "language_packs")
    except ImportError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


def _python():
    try:
        return reader_python()
    except RuntimeError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


@router.get("/api/language-packs")
def list_language_packs():
    try:
        return _packs().installer.snapshot(_python())
    except (OSError, RuntimeError, ValueError) as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


@router.post("/api/language-packs/{pack_id}/install")
def install_language_pack(pack_id: str):
    packs, python = _packs(), _python()
    if pack_id not in packs.PACKS:
        raise HTTPException(status_code=404, detail="Unknown language package.")
    try:
        packs.installer.start(pack_id, python)
    except RuntimeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    return packs.installer.snapshot(python)
