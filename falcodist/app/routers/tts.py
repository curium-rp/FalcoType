import json
import threading

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response

from speech_core import SynthesisRequest, speak as speak_response, synthesize, voice_catalog

from ..config import base_dir
from ..logic.tts_owner import tts_owner
from .. import state

router = APIRouter()

# Practice speaks English text: the drawer leaves out Japanese and Chinese voices.
HIDDEN_LANGUAGES = ("ja", "cmn")

# Keeps preprocessing and synthesis serialized, off the ASGI event loop.
_synthesis_lock = threading.Lock()


def _blend():
    return {"enabled": bool(state.blends.active), "expression": state.blends.active}


@router.get("/api/voices/available")
def get_voices():
    with tts_owner.lock:
        if tts_owner.local_enabled:
            return {"categories": voice_catalog(state.engine.voices(), HIDDEN_LANGUAGES), "blend": _blend()}
    return _borrowed_voices()


def _borrowed_voices():
    """While LocalReader owns Kokoro, its voice list fills FalcoType's drawer so
    FalcoType's own voice and blend stay visible and editable."""
    from ..logic.epub_launcher import reader_launcher
    try:
        categories = reader_launcher.borrow_voices()
    except RuntimeError:
        categories = {}
    categories = {lang: group for lang, group in categories.items() if lang not in HIDDEN_LANGUAGES}
    return {"categories": categories, "blend": _blend(), "borrowed": True}


@router.get("/api/locale/{lang}")
async def get_locale(lang: str):
    locale_dir = base_dir / "locales"
    file_path = locale_dir / f"{lang}.json"
    if not file_path.exists(): file_path = locale_dir / "en.json"
    try:
        with open(file_path, "r", encoding="utf-8") as f: return json.load(f)
    except Exception: return {}


@router.post("/api/synthesize")
def synthesize_route(request: SynthesisRequest):
    return speak(request)


@router.post("/api/voice-test")
def voice_test(request: SynthesisRequest):
    """One sample for the Voice & Audio drawer's test, outside every audio cache."""
    request.cache_audio = False
    return speak(request)


def speak(request: SynthesisRequest):
    """FalcoType's speech from whichever process holds Kokoro (tts_owner).

    FalcoType's own engine when it owns Kokoro. While LocalReader owns it,
    FalcoType's engine is unloaded, so the Reader's engine speaks over the
    managed bridge. Both run speech_core's plain pipeline in FalcoType's voice
    or blend and answer the same raw PCM, so Practice sounds the same either way."""
    with tts_owner.lock:
        if tts_owner.local_enabled:
            with _synthesis_lock:
                return speak_response(lambda: synthesize(state.engine, request, state.blends.active_blend))
    from ..logic.epub_launcher import reader_launcher
    # The Reader speaks request.voice as given, so FalcoType's active blend travels in it.
    if state.blends.active_blend:
        request.voice = state.blends.active_blend
    try:
        data, headers = reader_launcher.borrow_speech(request.model_dump())
    except RuntimeError as exc:
        raise HTTPException(status_code=getattr(exc, "status_code", 503), detail=str(exc)) from exc
    return Response(data, media_type="application/octet-stream", headers=headers)
