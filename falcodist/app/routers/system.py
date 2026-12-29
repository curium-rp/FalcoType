from fastapi import APIRouter, HTTPException, BackgroundTasks, Request
from starlette.concurrency import run_in_threadpool
from ..state import system_status
from .. import state
from ..logic.tts_owner import tts_owner
from ..config import base_dir
from ..logic.settings_store import read_zone, save as save_settings
from ..logic.update_notice import pending_notice
from ..logic.updater import updater as app_updater
from ..models import ModelDownloadRequest, ModelSelectRequest, ModelDeleteRequest
from typing import Optional
from pathlib import Path

from ..logic.downloader import (
    get_bundle,
    get_default_installed_bundle_id,
    get_catalog_summary,
    delete_bundle_files,
    download_model_bundle,
    get_available_models,
    classify_network_error,
)

router = APIRouter()


def load_engine_logic(requested_model_id=None, requested_mode=None):
    """Load FalcoType's chosen model, unless LocalReader owns Kokoro right now."""
    with tts_owner.lock:
        if not tts_owner.local_enabled:
            return
        system_status["is_loading"] = True
        try:
            _load_engine(requested_model_id, requested_mode)
        finally:
            system_status["is_loading"] = False


def _load_engine(requested_model_id, requested_mode):
    voice = read_zone("app.voice")
    requested_model_id = requested_model_id or voice["model"]
    requested_model_id = {"gpu": "kokoro-v1.0", "cpu": "kokoro-v1.0-int8"}.get(requested_model_id, requested_model_id)
    if requested_model_id == "kokoro-v1.0-int8":
        int8_bundle = get_bundle("kokoro-v1.0-int8")
        if not int8_bundle or not int8_bundle.is_installed():
            print("[ENGINE] kokoro.int8.onnx not found. Falling back to Kokoro v1.0 (FP32) on CPU.")
            requested_model_id, requested_mode = "kokoro-v1.0", "cpu"
    requested_model_id = requested_model_id or get_default_installed_bundle_id()

    bundle = get_bundle(requested_model_id) if requested_model_id else None
    if not bundle or not bundle.is_installed():
        fallback_id = get_default_installed_bundle_id()
        bundle = get_bundle(fallback_id) if fallback_id else None
    if not bundle or not bundle.is_installed():
        system_status["last_error"] = "No TTS voice models found. Please download a model."
        return

    voices_path = bundle.get_voices_path()
    if not voices_path.exists():
        system_status["last_error"] = f"Voice pack missing for {bundle.name}. Please re-download."
        return

    try:
        state.engine.load(bundle.id, bundle.get_model_path(), voices_path, requested_mode or voice["engine"])
    except Exception as e:
        system_status["last_error"] = f"Failed to load TTS engine: {str(e)}"
        print(f"[ENGINE ERROR] {system_status['last_error']}")
        import traceback
        traceback.print_exc()
        return
    system_status["last_error"] = None

    # A voice the new model lacks is cleared; the user picks again.
    try:
        if read_zone("app.voice")["voice"] not in state.engine.voices():
            save_settings({"app.voice": {"voice": "", "model": bundle.id}})
            print(f"[ENGINE] Active voice reset for {bundle.name} (user manages selection).")
    except Exception as err:
        print(f"[ENGINE] Failed to sync voice settings: {err}")


@router.get("/api/system/update-notice")
def get_update_notice():
    # Sync: the GitHub request runs in the threadpool. Covers FalcoType only; the
    # bundled Reader stays quiet and ships with FalcoType's own releases.
    return {"notice": pending_notice()}


@router.get("/api/system/update/status")
def get_update_status():
    return app_updater.snapshot()


@router.post("/api/system/update/check")
def check_app_update():
    try:
        return app_updater.check_now(timeout=10.0)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/system/update/start")
def start_app_update():
    try:
        return app_updater.start_update()
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/system/update/deps")
def start_deps_update():
    try:
        return app_updater.start_deps_update()
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/system/update/restart")
def restart_for_update():
    try:
        return app_updater.schedule_restart()
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"Could not launch update helper: {exc}") from exc


@router.post("/api/system/update/dismiss-result")
def dismiss_update_result():
    return app_updater.dismiss_last_result()


# --- System Status Endpoints ---
@router.get("/api/system/status")
def get_status():
    # Sync: speech_ready may ask the managed Reader over the bridge.
    voice = read_zone("app.voice")
    current_engine_mode, selected_model = voice["engine"], voice["model"]

    available_models = get_available_models()

    return {
        "model_loaded": state.engine.loaded,
        "is_loading": system_status["is_loading"],
        "is_downloading": system_status["is_downloading"],
        "downloading_model": system_status.get("downloading_model"),
        "download_progress": system_status.get("download_progress", 0),
        "download_stage": system_status.get("download_stage"),
        "last_error": system_status["last_error"],
        "voices": state.engine.voices(),
        "engine_owner": tts_owner.owner,
        "speech_ready": _speech_ready(),
        "downloads_allowed": tts_owner.local_enabled,
        "models_read_only": not tts_owner.local_enabled,
        "engine_mode": current_engine_mode,
        "selected_model": selected_model,
        # Only a model running in memory is active.
        "active_model": state.engine.model_id,
        "active_hardware": state.engine.hardware,
        "available_models": available_models,
    }


def _speech_ready():
    """Whether /api/synthesize can speak now: FalcoType's own engine, or the
    Reader's while LocalReader owns Kokoro (tts.speak borrows it)."""
    if tts_owner.owner == "localreader":
        from ..logic.epub_launcher import reader_launcher
        return reader_launcher.borrow_ready()
    return tts_owner.local_enabled and state.engine.loaded and not system_status["is_loading"]


# --- Model Management Endpoints ---
@router.get("/api/system/models")
async def list_models():
    # Only a model running in memory is "In Use".
    active_id = state.engine.model_id

    catalog = get_catalog_summary(active_id)
    return {
        "active_model": active_id,
        "is_loading": system_status["is_loading"],
        "is_downloading": system_status["is_downloading"],
        "downloading_model": system_status.get("downloading_model"),
        "download_progress": system_status.get("download_progress", 0),
        "download_stage": system_status.get("download_stage"),
        "last_error": system_status.get("last_error"),
        "active_hardware": state.engine.hardware,
        "models": catalog,
        "engine_owner": tts_owner.owner,
        "downloads_allowed": tts_owner.local_enabled,
        "models_read_only": not tts_owner.local_enabled,
    }


@router.post("/api/system/models/download")
async def download_model_endpoint(request: ModelDownloadRequest, background_tasks: BackgroundTasks):
    tts_owner.require_local()
    model_id = request.model_id or request.model_type or "kokoro-v1.0"
    if model_id == "gpu":
        model_id = "kokoro-v1.0"
    elif model_id == "cpu":
        model_id = "kokoro-v1.0-int8"

    bundle = get_bundle(model_id)
    if not bundle:
        raise HTTPException(status_code=400, detail=f"Unknown model ID: {model_id}")

    if system_status["is_downloading"]:
        return {"status": "busy", "message": "Another download is already in progress"}

    if bundle.is_installed():
        return {"status": "already_installed", "message": f"{bundle.name} is already installed"}

    def task():
        with tts_owner.lock:
            if not tts_owner.local_enabled or system_status["is_downloading"]:
                return
            system_status["is_downloading"] = True
        system_status["downloading_model"] = model_id
        system_status["download_progress"] = 0
        system_status["download_stage"] = "Starting..."
        system_status["last_error"] = None

        def on_progress(stage: str, dl: int, tot: int):
            pct = int((dl / tot) * 100) if tot > 0 else 0
            system_status["download_progress"] = pct
            system_status["download_stage"] = f"Downloading {stage} ({pct}%)"

        try:
            print(f"[SETUP] Starting download for bundle {model_id}...")
            download_model_bundle(model_id, progress_callback=on_progress)
            print(f"[SETUP] Download complete for bundle {model_id}")

            if not state.engine.loaded:
                load_engine_logic(requested_model_id=model_id)
        except Exception as e:
            msg = classify_network_error(e)
            system_status["last_error"] = msg
            print(f"[SETUP ERROR] {msg}")
        finally:
            system_status["is_downloading"] = False
            system_status["downloading_model"] = None
            system_status["download_progress"] = 0
            system_status["download_stage"] = None

    background_tasks.add_task(task)
    return {"status": "started", "model_id": model_id}


@router.post("/api/system/models/select")
async def select_model_endpoint(request: ModelSelectRequest, background_tasks: BackgroundTasks):
    tts_owner.require_local()
    model_id = request.model_id
    if model_id == "gpu":
        model_id = "kokoro-v1.0"
    if model_id == "kokoro-v1.0-int8":
        int8_bundle = get_bundle("kokoro-v1.0-int8")
        if not int8_bundle or not int8_bundle.is_installed():
            v1_bundle = get_bundle("kokoro-v1.0")
            if v1_bundle and v1_bundle.is_installed():
                model_id = "kokoro-v1.0"

    bundle = get_bundle(model_id)
    if not bundle:
        raise HTTPException(status_code=400, detail=f"Unknown model ID: {model_id}")

    if not bundle.is_installed():
        return {
            "status": "model_missing",
            "message": f"{bundle.name} is not installed. Please download it first.",
        }

    if system_status["is_downloading"]:
        return {"status": "busy", "message": "Cannot switch models while downloading"}

    save_settings({"app.voice": {"model": model_id}})

    def reload_task():
        if system_status["is_loading"]:
            return
        load_engine_logic(requested_model_id=model_id)

    background_tasks.add_task(reload_task)
    return {
        "status": "switching",
        "selected_model": model_id,
        "default_voice": "",
        "message": f"Switching to {bundle.name}...",
    }


@router.post("/api/system/models/delete")
async def delete_model_endpoint(request: ModelDeleteRequest):
    tts_owner.require_local()
    model_id = request.model_id
    bundle = get_bundle(model_id)
    if not bundle:
        raise HTTPException(status_code=400, detail=f"Unknown model ID: {model_id}")

    if system_status["is_downloading"] and system_status.get("downloading_model") == model_id:
        raise HTTPException(status_code=400, detail="Cannot delete while downloading")

    with tts_owner.lock:
        tts_owner.require_local()
        # Protect the active model and finish any deletion before handoff.
        is_active = state.engine.model_id == model_id
        if is_active:
            raise HTTPException(
                status_code=400,
                detail=f"Cannot delete '{bundle.name}' while it is in use. Switch to another model first.",
            )

        success, message = delete_bundle_files(model_id)
        if not success:
            raise HTTPException(status_code=500, detail=message)

    return {"status": "deleted", "model_id": model_id, "message": message}


# --- Legacy Backward Compatibility Endpoints ---
@router.post("/api/system/setup")
async def run_setup(background_tasks: BackgroundTasks, model_type: Optional[str] = None):
    tts_owner.require_local()
    if system_status["is_downloading"]:
        return {"status": "already_running"}

    target = model_type or "kokoro-v1.0"
    if target == "gpu":
        target = "kokoro-v1.0"
    elif target == "cpu":
        target = "kokoro-v1.0-int8"

    def setup_task():
        with tts_owner.lock:
            if not tts_owner.local_enabled or system_status["is_downloading"]:
                return
            system_status["is_downloading"] = True
        system_status["downloading_model"] = target
        system_status["download_progress"] = 0
        system_status["download_stage"] = "Starting..."
        system_status["last_error"] = None

        def on_progress(stage: str, dl: int, tot: int):
            pct = int((dl / tot) * 100) if tot > 0 else 0
            system_status["download_progress"] = pct
            system_status["download_stage"] = f"Downloading {stage} ({pct}%)"

        try:
            print(f"[SETUP] Starting download for {target}...")
            download_model_bundle(target, progress_callback=on_progress)
            print("[SETUP] Download complete, loading engine...")
            load_engine_logic(requested_model_id=target)
            print("[SETUP] Setup complete!")
        except Exception as e:
            msg = classify_network_error(e)
            system_status["last_error"] = msg
            print(f"[SETUP ERROR] {msg}")
        finally:
            system_status["is_downloading"] = False
            system_status["downloading_model"] = None
            system_status["download_progress"] = 0
            system_status["download_stage"] = None

    background_tasks.add_task(setup_task)
    return {"status": "started"}


@router.post("/api/system/switch-engine")
async def switch_engine(background_tasks: BackgroundTasks, target_mode: str):
    tts_owner.require_local()
    if target_mode not in ["gpu", "cpu", "kokoro-v1.0", "kokoro-v1.0-int8"]:
        raise HTTPException(status_code=400, detail="Invalid engine mode or model ID")

    if target_mode in ["gpu", "cpu"]:
        model_id = "kokoro-v1.0" if target_mode == "gpu" else "kokoro-v1.0-int8"
    else:
        model_id = target_mode

    bundle = get_bundle(model_id)
    if not bundle or not bundle.is_installed():
        return {
            "status": "model_missing",
            "message": f"Model {model_id} not downloaded.",
            "requires_download": True,
        }

    save_settings({"app.voice": {"model": model_id}})

    def reload_task():
        if system_status["is_loading"]:
            return
        load_engine_logic(requested_model_id=model_id)

    background_tasks.add_task(reload_task)
    return {
        "status": "switching",
        "target_mode": target_mode,
        "message": f"Switching to {model_id}...",
    }


@router.post("/api/system/download-model")
async def download_specific_model(
    background_tasks: BackgroundTasks,
    model_type: Optional[str] = None,
    payload: Optional[ModelDownloadRequest] = None,
):
    tts_owner.require_local()
    target = model_type
    if not target and payload:
        target = payload.model_id or payload.model_type
    if not target:
        target = "kokoro-v1.0"

    if target == "gpu":
        target = "kokoro-v1.0"
    elif target == "cpu":
        target = "kokoro-v1.0-int8"

    bundle = get_bundle(target)
    if not bundle:
        raise HTTPException(status_code=400, detail="Invalid model type")

    if system_status["is_downloading"]:
        return {"status": "already_downloading"}

    if bundle.is_installed():
        return {"status": "already_exists", "message": "Model already downloaded"}

    def download_task():
        with tts_owner.lock:
            if not tts_owner.local_enabled or system_status["is_downloading"]:
                return
            system_status["is_downloading"] = True
        system_status["downloading_model"] = target
        system_status["download_progress"] = 0
        system_status["download_stage"] = "Starting..."
        system_status["last_error"] = None

        def on_progress(stage: str, dl: int, tot: int):
            pct = int((dl / tot) * 100) if tot > 0 else 0
            system_status["download_progress"] = pct
            system_status["download_stage"] = f"Downloading {stage} ({pct}%)"

        try:
            download_model_bundle(target, progress_callback=on_progress)
        except Exception as e:
            system_status["last_error"] = str(e)
        finally:
            system_status["is_downloading"] = False
            system_status["downloading_model"] = None
            system_status["download_progress"] = 0
            system_status["download_stage"] = None

    background_tasks.add_task(download_task)
    return {"status": "started"}


@router.post("/api/system/clear-cache")
async def clear_all_cache():
    return {"status": "success", "message": "No audio cache"}


@router.post("/api/system/debug-log")
async def write_debug_log(request: Request):
    try:
        data = await request.json()
        if data.get("tag") in ("EPUB_SYNC", "BOOK_SYNC"):
            origin = request.headers.get("origin")
            if origin and origin != str(request.base_url).rstrip("/"):
                raise HTTPException(403, "Diagnostics require FalcoType's own origin.")
            from ..logic.epub_trace import write_epub_trace
            await run_in_threadpool(write_epub_trace, data)
            return {"status": "ok"}
        log_file = Path(base_dir) / "debug_intercept.log"
        line = f"[{data.get('timestamp') or 'LOG'}] [{data.get('tag', 'DEBUG')}] {data.get('msg', '')} | activeElement={data.get('activeElement', '')} | stack={data.get('stack', '')}\n"
        with open(log_file, "a", encoding="utf-8") as f:
            f.write(line)
        print(f"[DEBUG_INTERCEPT] {line.strip()}")
        return {"status": "ok"}
    except HTTPException:
        raise
    except Exception as e:
        return {"status": "error", "error": str(e)}
