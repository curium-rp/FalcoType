// Voice & Audio drawer: "Test voice" plays a sample with the voice (or blend)
// and speed set above it, and shows how fast that speech is.
//   Words:    six words from the 60k English pool, one clip each, back to back,
//             as Practice speaks prompts. Result: the fastest typing speed the
//             clips keep up with (60 s / average clip length).
//   Sentence: one of SENTENCES, as Book reads. Result: words per minute spoken.
// A sample is kept for the app's life, so replays compare like with like; New
// sample moves on (the next six words of a stream seeded at launch, or the next
// sentence). Play asks for every clip of the sample at once and reuses them
// while nothing changes. Test audio never enters Practice's prompt cache. While
// LocalReader owns Kokoro the server borrows its engine, as for all speech.
import { state } from "../core/state.js";
import { isVoiceLocked } from "../core/voice-lock.js";
import { newSeed, createRandom } from "../random/prng.js";
import { newEnglishStream, englishWordsById } from "../practice/english-run.js";
import { initAudioContext, speechKey, speechProfile, synthesizeSample } from "../reader/tts.js";

const WORD_POOL = "60k";
const WORD_COUNT = 6;
// Written for this test plus public-domain book lines: commas, questions,
// quotes, colons, semicolons and exclamations, so pauses are heard as well as
// the voice.
const SENTENCES = [
  "The morning train was late again, so Mara bought a coffee and watched the rain.",
  "Have you ever noticed how quiet a library gets just before it closes?",
  "He counted the steps twice: one hundred and twelve, then one hundred and fourteen.",
  "\"Leave the window open,\" she said, \"the garden smells best after dark.\"",
  "Our old radio still works, although it only finds one station and plays mostly jazz.",
  "The recipe asked for three eggs; we had two, and a great deal of optimism.",
  "Somewhere over the hills, a dog barked at the moon until the farmer laughed.",
  "If the bridge is closed tomorrow, we will take the ferry across at seven.",
  "What a strange day! The cat learned to open doors, and nobody taught it.",
  "Every map is a small story about where someone once wanted to go.",
  "It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.",
  "Marley was dead: to begin with. There is no doubt whatever about that.",
  "\"And what is the use of a book,\" thought Alice, \"without pictures or conversation?\"",
  "When you have eliminated the impossible, whatever remains, however improbable, must be the truth.",
  "Nothing is so painful to the human mind as a great and sudden change.",
  "Work consists of whatever a body is obliged to do, and Play consists of whatever a body is not obliged to do.",
  "There is only one thing in the world worse than being talked about, and that is not being talked about.",
  "I am no bird; and no net ensnares me: I am a free human being with an independent will.",
  "Listen to them, the children of the night. What music they make!",
  "All children, except one, grow up. They soon know that they will grow up, and the way Wendy knew was this.",
];

const test = {
  kind: "words",
  words: null,          // the current six words, once loaded
  stream: null,         // seeded once per launch
  sentence: createRandom(newSeed()).below(SENTENCES.length),
  phase: "idle",        // idle | loading | playing
  run: 0,               // bumps to cancel generation and playback
  sources: [],
  timers: [],
  result: null,         // { text, key }: key is speechKey() it was measured with
  error: "",
  engine: null,         // last /api/system/status
  clips: null,          // { key, promise }: the sample's audio for one speechKey()
};

const el = id => document.getElementById(id);
const countWords = text => text.split(/\s+/).filter(Boolean).length;
const failure = (what, error) => `Could not ${what}: ${error?.message || error}`;

function engineProblem() {
  const status = test.engine;
  if (window.isEngineReady) return "";
  if (!status) return "Checking the voice engine…";
  if (status.engine_owner === "localreader") return "LocalReader's voice engine is starting…";
  if (status.is_downloading) return "The voice model is downloading…";
  if (status.is_loading) return "The voice engine is starting…";
  return "No voice model is loaded. Use Manage to get one.";
}

function blocked() {
  return isVoiceLocked() ? "Finish the lesson to test the voice." : engineProblem();
}

async function loadWords(next = false) {
  if (test.words && !next) return test.words;
  test.stream ||= await newEnglishStream(WORD_POOL);
  test.words = await englishWordsById(test.stream.next(WORD_COUNT));
  return test.words;
}

function sampleTexts() {
  return test.kind === "words" ? (test.words || []) : [SENTENCES[test.sentence]];
}

function renderSample(current = -1) {
  const host = el("voiceTestSample");
  if (!host) return;
  host.classList.toggle("is-sentence", test.kind === "sentence");
  const texts = sampleTexts();
  if (!texts.length) {
    host.textContent = "Loading words…";
    return;
  }
  host.replaceChildren(...texts.map((text, index) => {
    const span = document.createElement("span");
    span.className = "voice-test-unit";
    span.textContent = text;
    span.classList.toggle("is-current", index === current);
    return span;
  }));
}

// The line under the controls: which voice settings the test (and speech) uses.
function renderProfile() {
  const line = el("voiceTestProfile");
  if (!line) return;
  const { blend, label, speed } = speechProfile();
  line.textContent = `Voice: ${blend ? "Blending profile" : label} · Speed ${speed.toFixed(2)}x`;
  line.title = blend ? `Blend: ${blend}` : "";
}

function render() {
  const root = el("voiceTest");
  if (!root) return;
  renderProfile();
  const problem = blocked();
  const idle = test.phase === "idle";
  root.dataset.phase = test.phase;
  document.querySelectorAll("[data-voice-test-kind]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.voiceTestKind === test.kind));
  });
  const play = el("voiceTestPlay");
  if (play) {
    play.disabled = idle && !!problem;
    play.title = idle ? (problem || "Play the sample") : "Stop";
    play.setAttribute("aria-label", idle ? "Play the sample" : "Stop");
  }
  const result = el("voiceTestResult");
  if (!result) return;
  const stale = !!test.result && test.result.key !== speechKey();
  let text = "";
  if (test.phase === "loading") text = "Generating…";
  else if (test.phase === "playing") text = "Playing…";
  else if (test.error) text = test.error;
  else if (problem) text = problem;
  else if (test.result) text = test.result.text;
  result.textContent = text;
  result.classList.toggle("is-error", idle && !!test.error);
  result.classList.toggle("is-stale", idle && !test.error && !problem && stale);
}

function stopTest() {
  test.run++;
  for (const source of test.sources) {
    try { source.onended = null; source.stop(); source.disconnect(); } catch (e) {}
  }
  test.sources = [];
  test.timers.forEach(clearTimeout);
  test.timers = [];
  if (test.phase !== "idle") {
    test.phase = "idle";
    renderSample();
  }
  render();
}

// The sample's clips, all requested at once; reused while the sample and the
// voice settings stay the same. A failed set is dropped so the next try asks again.
function clips(texts) {
  const key = JSON.stringify([speechKey(), texts]);
  if (test.clips?.key !== key) {
    const promise = Promise.all(texts.map(text => synthesizeSample(text)));
    test.clips = { key, promise };
    promise.catch(() => { if (test.clips?.promise === promise) test.clips = null; });
  }
  return test.clips.promise;
}

function drawerOpen() {
  return !!el("voiceSettingsDrawer")?.classList.contains("open");
}

function resultText(buffers, texts) {
  const seconds = buffers.reduce((sum, buffer) => sum + buffer.duration, 0);
  if (!(seconds > 0)) return "";
  if (test.kind === "words") return `Keeps up to ~${Math.round(60 / (seconds / buffers.length))} WPM`;
  return `Spoken at ~${Math.round(countWords(texts[0]) / (seconds / 60))} WPM`;
}

async function playTest() {
  if (blocked()) return render();
  const run = ++test.run;
  test.phase = "loading";
  test.error = "";
  render();
  try {
    if (test.kind === "words") await loadWords();
    if (run !== test.run) return;
    renderSample();
    const texts = sampleTexts();
    const key = speechKey();
    const buffers = await clips(texts);
    if (run !== test.run) return;
    initAudioContext();
    const context = state.audioContext;
    const later = at => Math.max(0, (at - context.currentTime) * 1000);
    let at = context.currentTime + 0.05;
    buffers.forEach((buffer, index) => {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.start(at);
      test.sources.push(source);
      // Words light up one by one; a sentence lights up as a whole.
      test.timers.push(setTimeout(() => run === test.run && renderSample(test.kind === "words" ? index : 0), later(at)));
      at += buffer.duration;
    });
    test.timers.push(setTimeout(() => {
      if (run !== test.run) return;
      test.sources = [];
      test.timers = [];
      test.phase = "idle";
      renderSample();
      render();
    }, later(at) + 50));
    test.phase = "playing";
    test.result = { text: resultText(buffers, texts), key };
    render();
  } catch (error) {
    if (run !== test.run) return;
    test.phase = "idle";
    test.error = failure("play", error);
    renderSample();
    render();
  }
}

async function showWords(next) {
  try { await loadWords(next); } catch (error) { test.error = failure("load words", error); }
  renderSample();
  render();
}

function newSample() {
  stopTest();
  test.result = null;
  test.error = "";
  if (test.kind === "sentence") {
    test.sentence = (test.sentence + 1) % SENTENCES.length;
    renderSample();
    render();
    return;
  }
  test.words = null;
  renderSample();
  void showWords(true);
}

function setKind(kind) {
  if (kind === test.kind) return;
  stopTest();
  test.kind = kind;
  test.result = null;
  test.error = "";
  renderSample();
  render();
  if (kind === "words" && !test.words) void showWords(false);
}

export function initVoiceTest() {
  const root = el("voiceTest");
  if (!root || root.dataset.wired) return;
  root.dataset.wired = "1";
  el("voiceTestPlay")?.addEventListener("click", () => (test.phase === "idle" ? playTest() : stopTest()));
  el("voiceTestNext")?.addEventListener("click", newSample);
  document.querySelectorAll("[data-voice-test-kind]").forEach(button => {
    button.addEventListener("click", () => setKind(button.dataset.voiceTestKind));
  });
  // Voice, speed or blend changed: what is playing no longer matches the drawer.
  document.addEventListener("practice-voice-change", () => (test.phase === "idle" ? render() : stopTest()));
  document.addEventListener("voice-lock-change", stopTest);
  document.addEventListener("voice-list-change", render);
  // The speed line follows the slider while it is dragged.
  el("speedRange")?.addEventListener("input", renderProfile);
  document.addEventListener("settings-change", event => event.detail?.zone === "app.voice" && render());
  document.addEventListener("engine-status", event => {
    test.engine = event.detail;
    if (test.phase !== "idle" && engineProblem()) stopTest();
    else render();
  });
  document.addEventListener("settings-drawer-change", () => {
    if (!drawerOpen()) return stopTest();
    if (test.kind === "words" && !test.words) void showWords(false);
    render();
  });
  renderSample();
  render();
}
