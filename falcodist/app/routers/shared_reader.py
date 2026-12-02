"""Serve the Reader UI files on its shared-files list, binding their relative imports to FalcoType modules."""

import json
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, Response
from ..logic.reader_paths import reader_file, shared_files

router = APIRouter()
# What each name a shared Reader module imports from its own folder means here
# (the list's js_host_imports). The test fixtures read the same file.
ALIASES = json.loads((Path(__file__).with_name("reader_aliases.json")).read_text(encoding="utf-8"))


def _serve(group, name, media_type):
    if name not in shared_files()[group]:
        raise HTTPException(status_code=404, detail="Shared reader file not found")
    source = reader_file(group, name)
    if not source.is_file():
        raise HTTPException(status_code=503, detail="LocalReader shared file is missing")
    return FileResponse(source, media_type=media_type)


def _library_route(name):
    def shared_reader_library():
        return _serve("ui_libraries", name, "text/javascript")
    return shared_reader_library


# Exact routes leave FalcoType's other libraries on its static mount.
for _name in shared_files()["ui_libraries"]:
    router.add_api_route(f"/lib/{_name}", _library_route(_name), methods=["GET"])


@router.get("/js/localreader/{module_name}")
def shared_reader_module(module_name: str):
    if module_name in ALIASES:
        # Re-export the canonical URL so the browser does not instantiate a second state module.
        return Response(f'export * from "../{ALIASES[module_name]}";\n', media_type="text/javascript")
    return _serve("js_modules", module_name, "text/javascript")


@router.get("/css/localreader/{name}")
def shared_reader_stylesheet(name: str):
    return _serve("stylesheets", name, "text/css")
