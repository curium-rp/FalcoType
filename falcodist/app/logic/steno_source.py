"""A steno input the page can pick: Gemini PR, Plover HID, Plover's websocket
plugin or Plover-life.

Every source reports to the page's one stream (routers/steno_stream.py): its
status, and each stroke in the machine's own key names. The page maps keys to
steno (the custom layout, Lapwing's number key) and formats outlines, so
nothing here reads the board settings.
"""

from typing import Any, Callable, Dict, List


class StenoSource:
    name = ""

    def __init__(self):
        self._subscribers: List[Callable[[dict], None]] = []

    def add_subscriber(self, callback: Callable[[dict], None]):
        if callback not in self._subscribers:
            self._subscribers.append(callback)

    def get_status(self) -> Dict[str, Any]:
        raise NotImplementedError

    def status_message(self) -> dict:
        return {**self.get_status(), "type": "status", "source": self.name}

    def _notify(self, payload: dict):
        """Called on the source's own threads; each subscriber gets its own copy."""
        for callback in list(self._subscribers):
            try:
                callback({**payload, "source": self.name})
            except Exception as err:
                print(f"[{self.name}] subscriber error: {err}")

    def _notify_status(self):
        self._notify(self.status_message())
