// Plover-life steno input, page side. The backend (app/logic/plover_life.py)
// holds the paired connection to Plover-life; its status and raw strokes come
// over the page's steno stream (steno-link.js), and this asks for practice mute
// while this window has focus, so Plover-life types nothing here and FalcoType
// translates the strokes itself.
import { fetchJSON } from "../core/api.js";

const API = "/api/steno/plover_life";
const SOURCE = "plover_life";
// States only the user moves on from (plover_life.py): a reopen must not redial them.
const USER_STATES = new Set(["stopped", "pair"]);

export class PloverLifeLink {
  /**
   * `link` is the page's StenoLink (steno-link.js).
   * @param {{ link: object, isActive: () => boolean,
   *   onStroke: (keys: string[]) => void,
   *   onStatus: (status: object) => void }} options
   */
  constructor({ link, isActive, onStroke, onStatus }) {
    this.link = link; this.isActive = isActive; this.onStroke = onStroke; this.onStatus = onStatus;
    this.status = { state: "off", detail: "Off", connected: false, paired: false };
    this.on = false;
    this.port = 8765;
    link.register(SOURCE, {
      message: (data) => {
        if (data.type === "status") this.update(data);
        else if (data.type === "stroke" && this.on && Array.isArray(data.keys)) this.onStroke(data.keys);
      },
      // A reopened stream may mean a restarted backend: start it again, unless it
      // stopped for the user (a refusal, a close that needs them) or waits for a code.
      open: (reopened) => {
        if (reopened && this.on && !USER_STATES.has(this.status.state)) void this.start(this.port);
        else this.syncMute();
      },
    });
    // Blur unmutes at once: hasFocus() can still read true inside the blur event.
    window.addEventListener("focus", () => this.syncMute());
    window.addEventListener("blur", () => this.syncMute(false));
    document.addEventListener("visibilitychange", () => this.syncMute());
  }

  /** Connects (or, with `retry`, reconnects now). */
  async start(port = this.port, { retry = false } = {}) {
    this.on = true; this.port = port;
    await this.request("/start", { port, retry });
    this.link.open();
    this.syncMute();
  }

  async stop() {
    this.on = false;
    this.syncMute(false);
    await this.request("/stop");
  }

  async pair(code) {
    this.on = true;
    await this.request("/pair", { code, port: this.port });
    this.link.open();
    this.syncMute();
  }

  async forget() {
    await this.request("/forget");
  }

  async request(path, body) {
    try {
      const res = await fetchJSON(`${API}${path}`, { method: "POST", ...(body ? { body: JSON.stringify(body) } : {}) });
      if (res?.status) this.update(res.status);
    } catch (err) {
      this.update({ state: "stopped", detail: `FalcoType's Plover-life link failed: ${err?.message || err}`, connected: false });
    }
  }

  update(status) {
    this.status = { ...this.status, ...status };
    this.onStatus(this.status);
  }

  syncMute(active = this.isActive()) {
    this.link.send(SOURCE, { type: "mute", on: this.on && active });
  }
}
