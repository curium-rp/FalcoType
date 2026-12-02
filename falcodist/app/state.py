"""Process-wide state: the speech engine, the active blend, and model status."""

from speech_core import Blends, SpeechEngine

from .config import userdata_dir
from .utils import safe_save_json

engine = SpeechEngine()
blends = Blends(userdata_dir / "bleeding", safe_save_json)

system_status = {
    "is_loading": False,
    "last_error": None,
    "is_downloading": False,
    "downloading_model": None,
    "download_progress": 0,
    "download_stage": None,
}
