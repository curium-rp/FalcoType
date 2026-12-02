// The page's one steno stream (/api/steno/stream, app/routers/steno_stream.py).
// In: every input source's status and strokes, each message naming its source.
// Out: a source's own messages (Plover HID's devices and resets, Plover-life's
// practice mute). It stays open for the page's life and reopens itself; the
// backend sends every source's status on each open, and a source told it
// reopened sends again what the backend must know.
const RETRY_DELAY = 3000;
// Open but silent this long (no status at all): a stuck bridge, so reopen.
const SILENT_MS = 10000;
const OPEN = 1; // WebSocket.OPEN, read without needing a WebSocket

export class StenoLink {
  constructor() {
    this.sources = new Map();
    this.socket = null;
    this.retryTimer = null;
    this.watchdog = null;
    this.opens = 0;
  }

  /**
   * @param {string} source the backend source name
   * @param {{ message: (data: object) => void, open?: (reopened: boolean) => void, lost?: () => void }} handlers
   */
  register(source, handlers) {
    this.sources.set(source, handlers);
  }

  /** Opens the stream unless it is already open or opening. */
  open() {
    if (!this.dead) return;
    clearTimeout(this.retryTimer);
    clearTimeout(this.watchdog);
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    let socket;
    try {
      socket = new WebSocket(`${protocol}//${location.host}/api/steno/stream`);
    } catch (err) {
      console.warn("[StenoLink] connect error:", err);
      this.retryTimer = setTimeout(() => this.open(), RETRY_DELAY);
      return;
    }
    this.socket = socket;
    let heard = false;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.watchdog = setTimeout(() => {
        if (!heard && this.socket === socket && socket.readyState === OPEN) {
          console.log("[StenoLink] no status in 10s, reopening");
          this.drop(socket);
          this.open();
        }
      }, SILENT_MS);
      const reopened = this.opens++ > 0;
      this.each(handlers => handlers.open?.(reopened));
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      let data;
      try { data = JSON.parse(event.data); } catch (_) { return; }
      if (!heard) { heard = true; clearTimeout(this.watchdog); }
      const handlers = this.sources.get(data?.source);
      if (!handlers) return;
      try { handlers.message(data); } catch (err) { console.warn(`[StenoLink] ${data.source} message failed:`, err); }
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.drop(socket);
      this.retryTimer = setTimeout(() => this.open(), RETRY_DELAY);
    };
    socket.onerror = () => {};
  }

  /** The stream is gone (focus after sleep, a backend restart). */
  get dead() {
    return !this.socket || this.socket.readyState > OPEN;
  }

  send(source, message) {
    if (this.socket?.readyState !== OPEN) return false;
    this.socket.send(JSON.stringify({ ...message, source }));
    return true;
  }

  drop(socket) {
    clearTimeout(this.watchdog);
    if (this.socket === socket) this.socket = null;
    try { socket.close(); } catch (_) {}
    this.each(handlers => handlers.lost?.());
  }

  each(call) {
    for (const [source, handlers] of this.sources) {
      try { call(handlers); } catch (err) { console.warn(`[StenoLink] ${source} failed:`, err); }
    }
  }
}
