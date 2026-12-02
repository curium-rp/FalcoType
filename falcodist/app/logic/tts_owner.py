"""Exclusive Kokoro ownership for FalcoType and its managed reader process."""

import threading

from fastapi import HTTPException


class TTSEngineOwner:
    def __init__(self):
        # Loads, synthesis, and handoffs use the same lock so no engine reference
        # remains in an active request when the reader is allowed to start.
        self.lock = threading.RLock()
        self.owner = "falcotype"

    @property
    def local_enabled(self):
        return self.owner == "falcotype"

    def require_local(self):
        if not self.local_enabled:
            raise HTTPException(status_code=409,
                                detail="FalcoType TTS is paused while LocalReader owns the engine.")

    def handoff_to_reader(self):
        from .. import state

        with self.lock:
            if self.owner == "closed":
                raise RuntimeError("FalcoType is closing; TTS cannot switch to LocalReader.")
            if state.system_status["is_downloading"]:
                raise RuntimeError("Wait for the model download to finish before launching LocalReader.")
            self.owner = "localreader"
            state.engine.unload()
            state.system_status.update(is_loading=False, last_error=None)

    def restore_falcotype(self):
        from ..routers.system import load_engine_logic

        with self.lock:
            if self.owner != "localreader":
                return
            self.owner = "falcotype"
            load_engine_logic()

    def shutdown(self):
        with self.lock:
            self.owner = "closed"


tts_owner = TTSEngineOwner()
