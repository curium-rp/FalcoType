// Plover HID steno input, page side. The native reader (native_api/plover_hid-win-x64.dll
// through app/logic/plover_hid.py) decodes the keyboard's reports and chords
// them, so the stream carries only the live chord keys and finished strokes.
// This file keeps the device list and which keyboards count (remembered in
// app.steno_input.hid_devices), and tells the reader.

/**
 * A device's identity across launches: vendor:product:name. Both halves of a
 * split keyboard share it, so one remembered entry covers both.
 * @param {{ vendor_id?: number, product_id?: number, product?: string }} device a device row from the native reader
 */
export function ploverHidDeviceKey(device) {
  return `${Number(device?.vendor_id) || 0}:${Number(device?.product_id) || 0}:${String(device?.product || "")}`;
}

/**
 * The remembered devices saved in settings, as `[{ key, name }]`. Bad values read as none.
 * @param {unknown} value a JSON string or an already parsed list
 * @returns {{ key: string, name: string }[]}
 */
export function parseRememberedHid(value) {
  let list = value;
  if (typeof value === "string") { try { list = JSON.parse(value); } catch (_) { return []; } }
  if (!Array.isArray(list)) return [];
  const seen = new Set(), rows = [];
  for (const row of list) {
    const key = typeof row?.key === "string" ? row.key : "";
    if (!/^\d+:\d+:/.test(key) || seen.has(key)) continue;
    seen.add(key);
    rows.push({ key, name: String(row.name || key.split(":").slice(2).join(":") || "Plover HID device").slice(0, 120) });
  }
  return rows.slice(0, 8);
}

const deviceName = (device) => String(device?.product || "Plover HID device");

/**
 * The page side of Plover HID. The native reader (app/logic/plover_hid.py and
 * native_api/plover_hid-win-x64.dll) opens every Plover HID device, chords its
 * reports and streams its device list (`update`), live keys and finished
 * strokes; this picks the one active keyboard and tells the reader (`onUse`).
 *
 * Standby / single-device rules:
 * - Only one device key is active at a time (both halves of a split keyboard
 *   share one vendor:product:name key, so both stay active together).
 * - If a device is remembered, it connects automatically whenever present.
 * - If none is remembered and exactly one device is present (and not forgotten
 *   while still plugged in), it connects automatically.
 * - If more than one device is present and none is remembered, all are listed
 *   so the user can click Connect on the one they want.
 * - Clicking Forget stops using that device immediately and keeps it
 *   disconnected until the user clicks Connect or physically replugs it.
 */
export class PloverHidReceiver {
  /**
   * @param {{ remembered?: unknown,
   *   onStatus?: (status: ReturnType<PloverHidReceiver["status"]>) => void,
   *   onRemember?: (remembered: { key: string, name: string }[]) => void,
   *   onUse?: (keys: string[]) => void }} options
   */
  constructor({ remembered = [], onStatus = () => {}, onRemember = () => {}, onUse = () => {} } = {}) {
    this.remembered = parseRememberedHid(remembered).slice(0, 1);
    /** @type {Set<string>} keys explicitly forgotten while still plugged in; cleared on unplug or Connect */
    this.forgotten = new Set();
    this.onStatus = onStatus; this.onRemember = onRemember; this.onUse = onUse;
    /** @type {Map<string, any>} reader device id -> device row */
    this.present = new Map();
    this.available = true;
    this.running = false;
    this.error = "";
    this.lastStatus = "";
    this.lastSeq = -1;
  }

  /** The device key the reader chords (at most one); empty = chord nothing. */
  useKeys() { return this.remembered.map((row) => row.key); }

  /** A present device whose reports are used. */
  wanted(device) {
    return !!device && this.remembered.some((row) => row.key === ploverHidDeviceKey(device));
  }

  status() {
    const used = [...this.present.values()].filter((device) => this.wanted(device));
    const usedKeys = new Set(used.map(ploverHidDeviceKey));
    const others = new Map();
    for (const device of this.present.values()) {
      const key = ploverHidDeviceKey(device);
      if (!usedKeys.has(key)) others.set(key, { key, name: deviceName(device) });
    }
    return {
      available: this.available,
      active: this.running,
      connected: used.length > 0,
      devices: used.map(deviceName),
      // Reader device ids: each half of a split keyboard is its own. `present`
      // tells a device that left from one that is only no longer used.
      used: used.map((device) => ({ id: device.id, name: deviceName(device) })),
      present: [...this.present.keys()],
      remembered: this.remembered.map((row) => ({ ...row, connected: usedKeys.has(row.key) })),
      others: [...others.values()],
      error: this.error,
    };
  }

  // Listeners hear only real changes.
  notify(force = false) {
    const status = this.status(), text = JSON.stringify(status);
    if (!force && text === this.lastStatus) return;
    this.lastStatus = text;
    this.onStatus(status);
  }

  /** The reader's status: `{ available, running, devices: [{ id, vendor_id, product_id, product, ... }], error, seq }`. */
  update(status = {}) {
    // Ignore stale out-of-order snapshots (e.g. an HTTP /start reply arriving after
    // the WebSocket already delivered the post-scan status with the opened device).
    if (typeof status.seq === "number") {
      if (status.seq < this.lastSeq) return;
      this.lastSeq = status.seq;
    }
    this.available = status.available !== false;
    this.running = !!status.running;
    this.error = String(status.error || "");
    const next = new Map();
    for (const device of Array.isArray(status.devices) ? status.devices : []) {
      if (typeof device?.id === "string" && device.id) next.set(device.id, device);
    }
    this.present = next;
    if (this.running) {
      const presentKeys = new Set([...next.values()].map(ploverHidDeviceKey));
      // A forgotten device that was physically unplugged can auto-connect again when replugged.
      for (const key of [...this.forgotten]) {
        if (!presentKeys.has(key)) this.forgotten.delete(key);
      }
      // Standby auto-connect: only when nothing is remembered and a single non-forgotten device is plugged in.
      if (!this.remembered.length && presentKeys.size === 1) {
        const [onlyKey] = presentKeys;
        if (!this.forgotten.has(onlyKey)) this.remember([onlyKey]);
      }
    }
    this.notify();
  }

  /** Reader stopped or unreachable: nothing is present. */
  offline(error = "") {
    this.lastSeq = -1;
    this.update({ available: this.available, running: false, devices: [], error });
  }

  setRemembered(list) {
    this.remembered = parseRememberedHid(list).slice(0, 1);
    for (const row of this.remembered) this.forgotten.delete(row.key);
    this.onUse(this.useKeys());
    this.notify();
  }

  /** Selects and remembers one present device by key ("Connect" on a found device). */
  remember(keys) {
    let picked = null;
    for (const key of keys) {
      const device = [...this.present.values()].find((d) => ploverHidDeviceKey(d) === key);
      if (device) { picked = { key, name: deviceName(device) }; break; }
    }
    if (!picked) return;
    this.forgotten.delete(picked.key);
    const same = this.remembered.length === 1 && this.remembered[0].key === picked.key;
    this.remembered = parseRememberedHid([picked]).slice(0, 1);
    if (!same) this.onRemember(this.remembered.map((row) => ({ ...row })));
    this.onUse(this.useKeys());
    this.notify();
  }

  /** Stops using a remembered device; stays disconnected until clicked or replugged. */
  forget(key) {
    const presentKeys = new Set([...this.present.values()].map(ploverHidDeviceKey));
    if (presentKeys.has(key)) this.forgotten.add(key);
    this.remembered = this.remembered.filter((row) => row.key !== key);
    this.onRemember(this.remembered.map((row) => ({ ...row })));
    this.onUse(this.useKeys());
    this.notify();
  }
}

/**
 * Which used keyboards dropped off and came back, from one status to the next,
 * for a "disconnected" / "reconnected" notice. A device is a reader id, so one
 * half of a split keyboard leaving is seen while the other half stays (`part`).
 * Only a device no longer present is lost: one still present but no longer used
 * (Forget) is not. `update(null)` (the reader stopped, or another input mode)
 * forgets everything without a notice.
 */
export class HidPresence {
  constructor() {
    /** @type {Map<string, string> | null} reader id -> name, used at the last status */
    this.seen = null;
    /** @type {Map<string, number>} name -> devices of that name gone and not yet back */
    this.lost = new Map();
  }

  /**
   * @param {{ used?: { id: string, name: string }[], present?: string[] } | null} status
   * @returns {{ kind: "lost" | "back", name: string, part?: boolean }[]}
   */
  update(status) {
    if (!status) { this.seen = null; this.lost.clear(); return []; }
    const used = new Map((status.used || []).map(({ id, name }) => [id, name]));
    const present = new Set(status.present || []);
    const notes = [], gone = new Map();
    for (const [id, name] of this.seen || []) if (!present.has(id)) gone.set(name, (gone.get(name) || 0) + 1);
    for (const [name, count] of gone) {
      this.lost.set(name, (this.lost.get(name) || 0) + count);
      notes.push({ kind: "lost", name, part: [...used.values()].includes(name) });
    }
    for (const [id, name] of used) {
      if (this.seen?.has(id) || !this.lost.has(name)) continue;
      const left = this.lost.get(name) - 1;
      if (left > 0) { this.lost.set(name, left); continue; }
      this.lost.delete(name);
      notes.push({ kind: "back", name });
    }
    this.seen = used;
    return notes;
  }
}
