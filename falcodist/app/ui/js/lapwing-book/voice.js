// <book-voice words="cat, hat">: a play button that speaks the words with the
// app's own voice (Kokoro, as set under Voice & Audio, always at speed 1.0),
// one after another, each word lighting up as it is spoken, then once more
// after a rest, and stops (VOICE_ROUNDS); pressing it again stops it sooner.
// It stands in for the book's
// pronunciation videos. The speaking is the app's (lapwingBookHost in
// js/shell/lapwing-book-view.js); outside FalcoType the button says so.
// <steno-words> (diagrams.js) speaks through the same voice: one element holds
// it at a time, and taking it turns the last holder off (voiceLost).
export const bookHost = () => {
  try { return window.parent !== window ? window.parent.lapwingBookHost || null : null; } catch { return null; }
};
export const NO_HOST = "Open the book in FalcoType to hear this.";

let holder = null;   // the element whose loop has the voice

export function takeVoice(element) {
  const last = holder;
  holder = element;
  if (last && last !== element) last.voiceLost();
  const host = bookHost();
  host?.stopSpeaking();
  // The app takes it back when the book closes.
  host?.holdVoice(() => {
    const lost = holder;
    holder = null;
    lost?.voiceLost();
  });
}

export function dropVoice(element) {
  if (holder !== element) return;
  holder = null;
  bookHost()?.releaseVoice();
}

// Each press says the words this many times, then the voice turns off.
export const VOICE_ROUNDS = 2;
const LOOP_REST_MS = 1500;

// Shared with <steno-words>. loading: while the clips are being made (stop
// still works then).
export const VOICE_ICONS = Object.freeze({
  loading: '<svg class="lwb-voice-spin" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
  stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1"/></svg>',
});

export class BookVoice extends HTMLElement {
  connectedCallback() {
    if (this.button) return;
    this.words = (this.getAttribute("words") || "").split(",").map((word) => word.trim()).filter(Boolean);
    this.run = 0;
    this.playing = false;
    this.button = document.createElement("button");
    this.button.type = "button";
    this.button.className = "lwb-voice-play";
    this.list = document.createElement("span");
    this.list.className = "lwb-voice-words";
    this.list.replaceChildren(...this.words.map((word) => {
      const span = document.createElement("span");
      span.className = "lwb-voice-word";
      span.textContent = word;
      return span;
    }));
    this.status = document.createElement("span");
    this.status.className = "lwb-voice-status";
    this.append(this.button, this.list, this.status);
    this.button.addEventListener("click", () => (this.playing ? this.halt() : this.play()));
    this.paint(false);
  }

  disconnectedCallback() {
    this.halt();
  }

  paint(on, current = -1, loading = false) {
    this.button.innerHTML = loading ? VOICE_ICONS.loading : on ? VOICE_ICONS.stop : VOICE_ICONS.play;
    const label = on ? "Stop" : `Listen: ${this.words.join(", ")}`;
    this.button.title = label;
    this.button.setAttribute("aria-label", label);
    this.classList.toggle("is-playing", on);
    [...this.list.children].forEach((word, index) => word.classList.toggle("is-current", index === current));
  }

  // Ends this element's loop, wherever it is (speaking or resting).
  end() {
    this.run++;
    clearTimeout(this.restTimer);
    this.wake?.();
    this.wake = null;
    this.playing = false;
    if (this.button) this.paint(false);
  }

  halt() {
    const was = this.playing;
    this.end();
    if (was) dropVoice(this);
  }

  voiceLost() {
    this.end();
  }

  async play() {
    const speaker = bookHost();
    this.status.textContent = speaker ? "" : NO_HOST;
    if (!speaker) return;
    takeVoice(this);
    const run = ++this.run;
    this.playing = true;
    // Loading until the first word sounds.
    this.paint(true, -1, true);
    try {
      for (let round = 1; this.run === run; round++) {
        const done = await speaker.speak(this.words, (index) => this.run === run && this.paint(true, index));
        if (!done || this.run !== run || round >= VOICE_ROUNDS) break;
        this.paint(true);
        await new Promise((resolve) => {
          this.wake = resolve;
          this.restTimer = setTimeout(resolve, LOOP_REST_MS);
        });
      }
    } catch (error) {
      if (this.run === run) this.status.textContent = error?.message || String(error);
    }
    if (this.run === run) this.halt();
  }
}

window.addEventListener("pagehide", () => holder && dropVoice(holder));
