"""Own the managed Reader: one launch at a time, explicit states, bounded I/O.

Each launch is a ``ReaderLaunch`` with its own process, token, connection
identity, announced origin and failure. The launcher lock only guards that
small state. It is never held across network calls, model loads, engine
handoff or process waits, so status and bridge requests cannot stall behind them.
"""

from collections import deque
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import secrets
import subprocess
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from ..config import fonts_dir
from .reader_paths import READER_DIST, reader_python, shared_path
from .tts_owner import tts_owner
from .local_server import pick_host
from .book_api import BookDisplayCache
from .reader_job import CREATE_SUSPENDED, KillOnCloseJob

# The stock Reader gives up announcing after 5 s of waiting for its server once
# its window is shown; cold imports can take longer before that. Bound the wait.
READY_TIMEOUT_S = 90.0
# Reader output lines that mean the child will never serve the bridge.
FAILURE_PREFIXES = ("[ERROR] Server error:", "[CRITICAL] Server failed")
URL_PREFIX = "[FALCOTYPE_URL] "
# Per-endpoint socket timeouts. Book's own client budgets are larger than the
# host's sequential calls for one request (e.g. current plus display settings).
TIMEOUT_S = {"default": 1.5, "content": 8.0, "speech": 30.0, "open": 60.0}
OPEN_UI_TIMEOUT_S = 30.0
# Reader 503 details meaning "retry: the window/page is still loading".
READER_NOT_READY = ("LocalReader window is not ready.", "LocalReader page is not ready.")


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        return None


class ReaderRequestError(RuntimeError):
    """A bridge failure with the HTTP status FalcoType should relay."""

    def __init__(self, status_code, detail, *, unreachable=False):
        super().__init__(detail)
        self.status_code = status_code
        self.unreachable = unreachable

    @property
    def not_ready(self):
        return self.unreachable or (self.status_code == 503 and str(self) in READER_NOT_READY)


@dataclass(eq=False)
class ReaderLaunch:
    process: object
    token: str
    host: str
    deadline: float
    connection_id: str = field(default_factory=lambda: secrets.token_urlsafe(16))
    origin: str = ""
    error: str = ""
    output: deque = field(default_factory=lambda: deque(maxlen=40))

    def state(self, closing):
        exit_code = self.process.poll()
        if exit_code is not None:
            return "failed" if self.error or exit_code != 0 else "exited"
        if closing:
            return "closing"
        if self.error:
            return "failed"
        return "ready" if self.origin else "starting"


class ReaderLauncher:
    def __init__(self, engine_owner=tts_owner, job=None):
        self._engine_owner = engine_owner
        self._lock = threading.RLock()
        # Serializes engine handoff/restore with launch replacement, so an old
        # child's exit can never reload FalcoType TTS under a newer Reader.
        self._engine_gate = threading.Lock()
        self._open_lock = threading.Lock()
        self._launch = None
        self._starting = False
        self._closing = False
        self._job = job
        self._display_cache = BookDisplayCache()

    # Lifecycle -------------------------------------------------------------

    def status(self):
        with self._lock:
            launch, closing, starting = self._launch, self._closing, self._starting
        if launch is None:
            state = "starting" if starting else "closing" if closing else "stopped"
            return {"state": state, "running": False, "ready": False, "pid": None,
                    "connection_id": None, "exit_code": None, "error": ""}
        self._enforce_deadline(launch)
        state = launch.state(closing)
        exit_code = launch.process.poll()
        running = exit_code is None
        error = launch.error or (launch.output[-1] if exit_code not in (None, 0) and launch.output else "")
        return {"state": state, "running": running, "ready": state == "ready",
                "pid": launch.process.pid if running else None,
                "connection_id": launch.connection_id if running else None,
                "exit_code": exit_code, "error": error}

    def start(self):
        with self._lock:
            if self._closing:
                raise RuntimeError("FalcoType is closing; the EPUB server cannot start.")
            if self._starting or (self._launch and self._launch.process.poll() is None):
                return self.status()
            entry = READER_DIST / shared_path("launcher")
            if not entry.is_file():
                raise RuntimeError(f"LocalReader launcher was not found: {entry}")
            python = reader_python()
            self._starting = True
        try:
            env = os.environ.copy()
            # The child imports only the reader's app, never FalcoType's app package.
            env.pop("PYTHONPATH", None)
            env["PYTHONUNBUFFERED"] = "1"
            env["PYTHONUTF8"] = "1"
            env["LOCALREADER_MODE"] = "falcotype"
            env["LOCALREADER_HOST"] = pick_host(embedded=True)
            env["FALCOTYPE_MODELS_DIR"] = str(Path(__file__).resolve().parents[1] / "models")
            env["FALCOTYPE_FONTS_DIR"] = str(fonts_dir)
            token = secrets.token_urlsafe(32)
            env["LOCALREADER_BRIDGE_TOKEN"] = token
            if self._job is None:
                self._job = KillOnCloseJob()
            # On Windows, prefer the native launcher exe in --host mode so Task Manager
            # shows "LocalReader Plus" + its icon; fall back to python -B main.py.
            cmd = [python, "-B", str(entry)]
            if os.name == "nt":
                host_exe = READER_DIST / "LocalReader Plus.exe"
                venv_dir = Path(python).parent.parent
                if host_exe.is_file() and (venv_dir / "pyvenv.cfg").is_file():
                    env["LOCALREADER_VENV"] = str(venv_dir)
                    cmd = [str(host_exe), "--host"]
            # With a usable job the child starts suspended and is owned before it runs.
            suspended = os.name == "nt" and self._job.ready is True
            flags = (subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0) | (CREATE_SUSPENDED if suspended else 0)
            with self._engine_gate:
                # May wait for in-flight synthesis; the launcher lock stays free.
                self._engine_owner.handoff_to_reader()
                try:
                    process = subprocess.Popen(
                        cmd,
                        cwd=str(READER_DIST),
                        env=env,
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.PIPE,
                        stderr=subprocess.STDOUT,
                        text=True,
                        encoding="utf-8",
                        errors="replace",
                        creationflags=flags,
                    )
                except (OSError, RuntimeError):
                    self._engine_owner.restore_falcotype()
                    raise
                launch = ReaderLaunch(process, token, env["LOCALREADER_HOST"], time.monotonic() + READY_TIMEOUT_S)
                try:
                    self._own(process, launch, suspended)
                except OSError:
                    process.kill()
                    process.wait(timeout=2)
                    self._engine_owner.restore_falcotype()
                    raise
                with self._lock:
                    closing = self._closing
                    if not closing:
                        # A relaunched reader may reuse an OS PID, but never a bridge identity.
                        self._launch = launch
                        self._display_cache = BookDisplayCache()
            if closing:
                self._terminate(process)
                raise RuntimeError("FalcoType is closing; the EPUB server cannot start.")
        finally:
            with self._lock:
                self._starting = False
        threading.Thread(target=self._read_output, args=(launch,), daemon=True, name="epub-launch-output").start()
        threading.Thread(target=self._watch, args=(launch,), daemon=True, name="epub-launch-watch").start()
        return self.status()

    def _own(self, process, launch, suspended=False):
        """Assign the child to the kill-on-close job, then let a suspended child run."""
        if not self._job.assign(process) and self._job.error:
            launch.output.append(self._job.error[:2000])
        if suspended:
            # Resume even if assignment failed: the graceful stop path still applies.
            self._job.resume(process)

    def _fail(self, launch, message):
        """Record a terminal startup failure once and stop the useless child."""
        with self._lock:
            if launch.error:
                return
            launch.error = message
        if launch.process.poll() is None:
            try:
                launch.process.terminate()
            except OSError:
                pass

    def _enforce_deadline(self, launch):
        if not launch.origin and not launch.error and launch.process.poll() is None and time.monotonic() >= launch.deadline:
            self._fail(launch, f"LocalReader did not report readiness within {int(READY_TIMEOUT_S)} seconds.")

    def _watch(self, launch):
        """Fail a launch that never announces; restore TTS once it exits."""
        try:
            launch.process.wait(timeout=max(0.0, launch.deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            self._enforce_deadline(launch)
            launch.process.wait()
        with self._engine_gate:
            with self._lock:
                owned = launch is self._launch and not self._closing
            if not owned:
                return
            try:
                # Model loading runs outside the launcher lock (status stays responsive).
                self._engine_owner.restore_falcotype()
            except Exception as exc:
                with self._lock:
                    launch.error = launch.error or f"Could not restore FalcoType TTS: {exc}"

    def _read_output(self, launch):
        process = launch.process
        try:
            for line in process.stdout:
                line = line.strip()
                if not line:
                    continue
                if line.startswith(URL_PREFIX):
                    origin = self._announced_origin(line.removeprefix(URL_PREFIX), launch.host)
                    if origin:
                        with self._lock:
                            if not launch.error:
                                launch.origin = origin
                    continue
                with self._lock:
                    launch.output.append(line[-2000:])
                # Stock main.py catches server-thread failures and its give-up on
                # announcing; its window otherwise stays alive on the splash.
                if line.startswith(FAILURE_PREFIXES):
                    self._fail(launch, line[:2000])
        finally:
            process.stdout.close()

    @staticmethod
    def _announced_origin(value, expected_host):
        try:
            url = urlsplit(value)
            if (url.scheme == "http" and url.hostname == expected_host and url.port
                    and not url.username and not url.password
                    and url.path == "/" and url.query == "embedded=1" and not url.fragment):
                return f"http://{url.hostname}:{url.port}"
        except ValueError:
            pass
        return ""

    def wait_ready(self, deadline=None):
        """Block until the current launch is ready; raise on failure/exit/deadline."""
        while True:
            status = self.status()
            if status["ready"]:
                return status
            if status["state"] in ("failed", "exited", "stopped", "closing"):
                raise RuntimeError(status["error"] or "LocalReader closed before it was ready.")
            if deadline is not None and time.monotonic() >= deadline:
                raise RuntimeError("LocalReader did not become ready in time.")
            time.sleep(0.1)

    def stop(self):
        with self._lock:
            self._closing = True
            launch = self._launch
        self._engine_owner.shutdown()
        if launch is not None:
            self._terminate(launch.process)

    def stop_for_update(self):
        """Stop any managed Reader before an update restart without reloading Kokoro."""
        self.stop()

    @staticmethod
    def _terminate(process):
        if process.poll() is not None:
            return
        try:
            process.terminate()
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=1)
        except ProcessLookupError:
            pass

    # Bridge ----------------------------------------------------------------

    def _ready_launch(self):
        with self._lock:
            launch, closing = self._launch, self._closing
        if launch is None or closing or launch.state(closing) != "ready":
            raise ReaderRequestError(503, "Waiting for the EPUB server.", unreachable=True)
        return launch

    def _read_bridge(self, path, limit, body=None, timeout=TIMEOUT_S["default"]):
        launch = self._ready_launch()
        # Managed loopback only: do not consult OS proxies or follow redirects.
        opener = build_opener(ProxyHandler({}), _NoRedirect())
        headers = {"Authorization": f"Bearer {launch.token}"}
        data = None if body is None else json.dumps(body).encode("utf-8")
        if data is not None:
            headers["Content-Type"] = "application/json"
        try:
            with opener.open(Request(launch.origin + path, data=data, headers=headers), timeout=timeout) as response:
                payload = response.read(limit + 1)
                headers = response.headers
        except HTTPError as exc:
            detail = "The reader rejected the sync request."
            try:
                parsed = json.loads(exc.read(4096))
                if isinstance(parsed, dict) and isinstance(parsed.get("detail"), str):
                    detail = parsed["detail"][:1024]
            except (ValueError, UnicodeError, OSError):
                pass
            finally:
                exc.close()
            # Keep the Reader's own reason (e.g. "bridge is not enabled") for every status.
            raise ReaderRequestError(exc.code, detail) from exc
        except (URLError, OSError) as exc:
            reason = exc.reason if isinstance(exc, URLError) else exc
            if isinstance(reason, TimeoutError):
                raise ReaderRequestError(
                    504, f"EPUB reader request timed out after {timeout:g} seconds: {path.split('?')[0]}.") from exc
            raise ReaderRequestError(503, f"EPUB reader connection failed: {str(reason)[:256]}",
                                     unreachable=isinstance(reason, ConnectionError)) from exc
        if len(payload) > limit:
            raise ReaderRequestError(502, "Reader content exceeds the prototype size limit.")
        with self._lock:
            if launch is not self._launch or self._closing or launch.process.poll() is not None:
                raise ReaderRequestError(503, "The EPUB server connection changed.")
        return payload, headers, launch.connection_id

    def _bridge_json(self, path, limit=512 * 1024, body=None, timeout=TIMEOUT_S["default"]):
        data, _, connection_id = self._read_bridge(path, limit, body, timeout)
        try:
            payload = json.loads(data)
        except (ValueError, UnicodeError) as exc:
            raise ReaderRequestError(502, "Invalid reader response.") from exc
        if not isinstance(payload, dict):
            raise ReaderRequestError(502, "Invalid reader response.")
        return {**payload, "connection_id": connection_id}

    def current_sentence(self, session_id=None):
        status = self.status()
        if not status["ready"]:
            state = status["state"]
            reader_state = "error" if state == "failed" else "starting" if state == "starting" else "stopped"
            # A not-yet-launched/ready child is normal lifecycle state, not a failed HTTP relay.
            return {"current": None, "revision": 0, "connection_id": status["connection_id"], "reader": None,
                    "reader_state": reader_state, "transitioning": False, "ack": None,
                    "sync": {"session_id": None, "applied": False},
                    "playback": {"state": "error" if status["error"] else "idle", "error": status["error"]}}
        suffix = f"?session_id={quote(session_id, safe='')}" if session_id else ""
        payload = self._bridge_json("/api/falcotype/current" + suffix)
        if "current" not in payload or "revision" not in payload:
            raise ReaderRequestError(502, "Invalid reader selection.")
        if payload.get("current"):
            display = self.display_settings()
            if display["connection_id"] != payload["connection_id"]:
                raise ReaderRequestError(503, "Reader display connection changed.")
            payload["display_revision"] = display["revision"]
        return {**payload, "reader_state": "ready"}

    def open_book(self, file_path):
        """Open an EPUB or PDF in the owned reader without touching FalcoType's catalog.

        One POST per attempt with a long timeout: a slow import is not retried
        (it would register the book again). Only the Reader's explicit
        "window/page not ready" answers and refused connections are retried.
        """
        path = Path(file_path).resolve()
        if path.suffix.lower() not in (".epub", ".pdf"):
            raise ReaderRequestError(400, "Only EPUB and PDF books can open in LocalReader.")
        if not path.is_file():
            raise FileNotFoundError(f"Book not found: {file_path}")
        with self._open_lock:
            self.start()
            self.wait_ready()
            deadline = time.monotonic() + OPEN_UI_TIMEOUT_S
            while True:
                try:
                    return self._bridge_json("/api/falcotype/open", body={"path": str(path)}, timeout=TIMEOUT_S["open"])
                except ReaderRequestError as exc:
                    if exc.status_code == 504:
                        raise ReaderRequestError(504, "LocalReader is still opening the book.") from exc
                    if not exc.not_ready:
                        raise
                    if self.status()["state"] != "ready":
                        raise ReaderRequestError(503, "LocalReader closed before the book could open.") from exc
                    if time.monotonic() >= deadline:
                        raise ReaderRequestError(503, "LocalReader did not become ready to open the book.") from exc
                    time.sleep(0.25)

    def current_page(self, book_id, page_index, page_revision):
        path = (f"/api/falcotype/page?book_id={quote(book_id, safe='')}"
                f"&page_index={page_index}&page_revision={page_revision}")
        return self._bridge_json(path, 16 * 1024 * 1024, timeout=TIMEOUT_S["content"])

    def sync(self, payload):
        return self._bridge_json("/api/falcotype/sync", body=payload)

    def display_settings(self):
        with self._lock:
            launch = self._launch
            cache = self._display_cache
        connection_id = launch.connection_id if launch else None
        return cache.read(lambda: self._bridge_json("/api/render"), connection_id)

    def command(self, payload):
        return self._bridge_json("/api/falcotype/command", body=payload)

    def practice_status(self, payload):
        return self._bridge_json("/api/falcotype/practice-status", body=payload)

    def current_image(self, book_id, image_id):
        if any(not value or value in (".", "..") or len(value) > 256
               or any(char in value for char in ("/", "\\", "\x00")) for value in (book_id, image_id)):
            raise ValueError("Invalid book image identifier.")
        path = f"/api/falcotype/image/{quote(book_id, safe='')}/{quote(image_id, safe='')}"
        data, headers, _ = self._read_bridge(path, 16 * 1024 * 1024, timeout=TIMEOUT_S["content"])
        content_type = headers.get("Content-Type", "").split(";")[0]
        if not content_type.startswith("image/"):
            raise ReaderRequestError(502, "Reader response was not an image.")
        return data, content_type

    # While the Reader owns Kokoro, FalcoType borrows its engine: the voice list
    # (same model files) and all of FalcoType's speech (Practice prompts and the
    # voice test), which the Reader speaks in FalcoType's voice or blend.

    def borrow_ready(self):
        """Whether the Reader's engine can speak for FalcoType now."""
        try:
            status = self._bridge_json("/api/system/status")
        except RuntimeError:
            return False
        return bool(status.get("model_loaded")) and not status.get("is_loading")

    def borrow_voices(self):
        """The Reader engine's voices, as /api/voices/available categories."""
        categories = self._bridge_json("/api/voices/available", timeout=TIMEOUT_S["content"]).get("categories")
        return categories if isinstance(categories, dict) else {}

    def borrow_speech(self, payload):
        """Raw PCM speech for `payload` and its X-Audio-* headers."""
        data, headers, _ = self._read_bridge("/api/falcotype/speech", 32 * 1024 * 1024,
                                             body=payload, timeout=TIMEOUT_S["speech"])
        audio = {name: headers[name] for name in SPEECH_HEADERS if headers.get(name) is not None}
        if audio.get("X-Audio-Format") != "pcm_f32le":
            raise ReaderRequestError(502, "Reader response was not speech audio.")
        return data, audio


SPEECH_HEADERS = ("X-Audio-Format", "X-Audio-Sample-Rate", "X-Audio-Channels", "X-Audio-Frames", "X-Audio-Bypassed")
reader_launcher = ReaderLauncher()
