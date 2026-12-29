import time
import threading
import asyncio
import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, RedirectResponse, Response

from .config import base_dir
import app.state as state_module

from .routers import settings, tts, system, practice_groups, practice_history, english_words, lapwing_curriculum, steno_stream, steno_hardware, plover_st, plover_hid, plover_life, wakelock
from .routers import shared_reader, epub_bridge, steno_dictionaries, debug_tools, language_packs, lapwing_book, fonts

# --- Lifespan Manager ---
@asynccontextmanager
async def lifespan(app: FastAPI):
    start_time = time.time()

    if not base_dir.exists():
        print(f"[CRITICAL] Base dir missing: {base_dir}")
    # A source checkout keeps the browser's generated defaults in step with the models.
    try:
        from .logic.settings_store import write_schema_module
        if write_schema_module():
            print("[SETTINGS] Refreshed ui/js/core/settings-schema.js")
    except OSError as e:
        print(f"[WARNING] Could not refresh settings-schema.js: {e}")

    from .routers.system import load_engine_logic
    from .state import system_status
    from .logic.settings_store import read_zone

    def perform_boot():
        # Book start with auto-launch: the Reader takes the engine, so FalcoType
        # does not load Kokoro only to hand it over a moment later.
        try:
            if read_zone("app.startup")["mode"] == "book" and read_zone("book.drawer")["launch_reader"]:
                print("[BOOT] Book mode: launching LocalReader...")
                epub_bridge.reader_launcher.start()
                return
        except Exception as e:
            print(f"[WARNING] LocalReader auto-launch failed; loading Kokoro instead: {e}")
        try:
            print("[BOOT] Loading Kokoro Engine in background...")
            load_engine_logic()
            print(f"[BOOT] Kokoro Engine loaded in {time.time() - start_time:.2f}s")
        except Exception as e:
            print(f"[WARNING] Engine load bypassed (missing models or error): {e}")
            system_status["is_loading"] = False

    # Do not block FastAPI/window on model RAM load. Status dot stays yellow then green/red.
    system_status["is_loading"] = True
    threading.Thread(target=perform_boot, daemon=True, name="kokoro-boot").start()

    async def maintain_history():
        while True:
            try:
                await asyncio.to_thread(practice_history.cleanup_history)
            except Exception:
                logging.exception("History cleanup failed; retrying on the next pass")
            await asyncio.sleep(3600)

    history_task = asyncio.create_task(maintain_history())
    try:
        yield
    finally:
        history_task.cancel()
        try:
            await history_task
        except asyncio.CancelledError:
            pass
        from .logic.wakelock import stop_awake
        await asyncio.to_thread(stop_awake)
        await asyncio.to_thread(epub_bridge.reader_launcher.stop)
        await asyncio.to_thread(plover_hid.reader.stop)

    print("[SHUTDOWN] Cleanup complete.")

# --- App Definition ---
app = FastAPI(title="LocalReader Plus", lifespan=lifespan)

# --- Middleware ---
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.middleware("http")
async def add_no_cache_header(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path.startswith(("/css", "/js")) or path.endswith((".html", ".css", ".js")):
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response

# --- Routers ---
app.include_router(settings.router)
app.include_router(tts.router)
app.include_router(system.router)
app.include_router(wakelock.router)
app.include_router(practice_groups.router)
app.include_router(practice_history.router)
app.include_router(state_module.blends.router())
app.include_router(lapwing_curriculum.router)
app.include_router(english_words.router)
app.include_router(steno_stream.router)
app.include_router(steno_hardware.router)
app.include_router(plover_st.router)
app.include_router(plover_hid.router)
app.include_router(plover_life.router)
app.include_router(shared_reader.router)
app.include_router(epub_bridge.router)
app.include_router(steno_dictionaries.router)
app.include_router(debug_tools.router)
app.include_router(language_packs.router)
app.include_router(lapwing_book.router)
app.include_router(fonts.router)

# --- Favicon ---
# Declared ahead of the "/" static mount, which would otherwise answer it with a 404.
favicon_path = base_dir.parent / "falcotype_icons" / "windows" / "FalcoType.ico"

@app.get("/favicon.ico", include_in_schema=False)
async def favicon():
    if not favicon_path.is_file():
        return Response(status_code=204)
    return FileResponse(favicon_path, media_type="image/x-icon")

# --- Static Files ---
ui_dir = base_dir / "ui"
if ui_dir.exists():
    app.mount("/css", StaticFiles(directory=ui_dir / "css"), name="css")
    app.mount("/js", StaticFiles(directory=ui_dir / "js"), name="js")
    if (ui_dir / "assets").exists():
        app.mount("/assets", StaticFiles(directory=ui_dir / "assets"), name="assets")
    app.mount("/locales", StaticFiles(directory=base_dir / "locales"), name="locales")
    app.mount("/", StaticFiles(directory=ui_dir, html=True), name="ui")
else:
    print(f"[WARNING] UI directory not found: {ui_dir}")

# --- Root Endpoints ---
@app.get("/health")
async def health_check():
    return {"status": "ok"}

@app.get("/")
async def root():
    return RedirectResponse(url="/index.html")
