"""FalcoType's server. The Reader's speech_core loads first, so every module
here can `import speech_core` and run the same speech code as the Reader."""

from .logic.reader_paths import load_speech_core

load_speech_core()
