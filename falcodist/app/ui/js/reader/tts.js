import { state } from "../core/state.js";
import { fetchJSON, API_URL } from "../core/api.js";
import { getZone, saveZone } from "../core/settings-zones.js";
import { VOICE_BENCHMARKS } from "../localreader/blending.js";

const PROMPTS_AHEAD = 6;
const PROMPTS_BEHIND = 2;
const promptCache = new Map();
const pendingPrompts = new Map();

let promptSynthesisId = 0;
let cacheGeneration = 0;
let configurationKey = "";
let lessonOwner = null;
let windowKey = "";
let retainedKeys = new Set();
let preloadKeys = [];
let failedKeys = new Set();
let foregroundKey = null;
let isGenerating = false;

export function initAudioContext() {
  if (!state.audioContext) {
    state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    console.log("[WebAudio] AudioContext initialized");
  }
  if (state.audioContext.state === "suspended") {
    state.audioContext.resume();
  }
}

// FalcoType's voice is app.voice.voice and nothing else: #voiceSelect only shows
// it, and a pick there saves it (app.js). LocalReader keeps its own voice settings.
export function getEffectiveVoice() {
  if (state.blendEnabled && state.blendExpression) {
    return state.blendExpression;
  }
  return getZone("app.voice").voice || "af_heart";
}

/** What speech uses now: the blend expression ("" when off), the voice, its
 *  label in the list (grades dropped; the id when not listed) and the speed. */
export function speechProfile() {
  const voice = getZone("app.voice").voice || "af_heart";
  const option = Array.from(document.getElementById("voiceSelect")?.options || [])
    .find(item => !item.disabled && item.value === voice);
  const label = option ? option.textContent.replace(/^(\[[^\]]*\]\s*)+/, "").trim() : voice;
  const blend = state.blendEnabled && state.blendExpression ? state.blendExpression : "";
  return { blend, voice, label: label || voice, speed: currentSpeed() };
}

/** Shows the profile's voice in #voiceSelect when the list has it. */
export function syncVoiceSelect() {
  const voiceSelect = document.getElementById("voiceSelect");
  const voice = getZone("app.voice").voice;
  const option = Array.from(voiceSelect?.options || []).find(item => !item.disabled && item.value === voice);
  if (option) voiceSelect.value = voice;
}

/** True once the drawer lists real voices, not only a placeholder. */
export function hasVoiceList() {
  return !!document.querySelector("#voiceSelect optgroup option:not([disabled])");
}

function currentSpeed() {
  const speedRange = document.getElementById("speedRange");
  return parseFloat(speedRange?.value || "1") || 1;
}

function cleanPromptText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function promptConfiguration() {
  return JSON.parse(JSON.stringify({
    voice: getEffectiveVoice(),
    speed: currentSpeed(),
    rules: state.rules || [],
    ignore_list: state.ignoreList || [],
    pause_settings: state.pauseSettings || {},
    behavior_settings: state.behaviorSettings || {},
    behavior_type: "N",
    cache_audio: false,
    engine: [state.activeModel, state.selectedModel, state.engineMode, state.activeHardware],
  }));
}

function discardPromptWork() {
  cacheGeneration++;
  promptCache.clear();
  for (const task of pendingPrompts.values()) {
    if (!task.running) task.resolve(null);
  }
  pendingPrompts.clear();
  retainedKeys.clear();
  preloadKeys = [];
  failedKeys.clear();
  foregroundKey = null;
  windowKey = "";
}

function useConfiguration(config) {
  const key = JSON.stringify(config);
  if (key !== configurationKey) {
    discardPromptWork();
    promptSynthesisId++;
    stopPromptSource();
    configurationKey = key;
  }
  return key;
}

function promptCacheKey(text) {
  return JSON.stringify([configurationKey, text]);
}

// Keep buffers at the source rate; Web Audio converts to the device rate on playback.
function pcmAudioBuffer(response, data, context) {
  const sampleRate = Number(response.headers.get("X-Audio-Sample-Rate"));
  const channels = Number(response.headers.get("X-Audio-Channels"));
  const frames = Number(response.headers.get("X-Audio-Frames"));
  if (response.headers.get("X-Audio-Format") !== "pcm_f32le" || channels !== 1 ||
      !Number.isFinite(sampleRate) || sampleRate <= 0 ||
      !Number.isSafeInteger(frames) || frames <= 0 || data.byteLength !== frames * 4) {
    throw new Error("Invalid PCM audio response.");
  }
  const buffer = context.createBuffer(channels, frames, sampleRate);
  buffer.copyToChannel(new Float32Array(data), 0);
  return buffer;
}

async function synthesizePrompt(text, config, endpoint = "/api/synthesize") {
  const { engine, ...settings } = config;
  const context = state.audioContext;
  const res = await fetch(`${API_URL}${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, ...settings }),
  });
  if (!res.ok) {
    const detail = await res.json().then(body => body?.detail, () => "");
    throw new Error(typeof detail === "string" && detail ? detail : "Speech synthesis failed");
  }
  const arrayBuffer = await res.arrayBuffer();
  return pcmAudioBuffer(res, arrayBuffer, context);
}

/** What speech sounds like now: voice or blend, speed, rules, pauses and engine.
 *  overrides: settings a caller fixes for its own speech ({ speed: 1 }). */
export function speechKey(overrides = {}) {
  return JSON.stringify({ ...promptConfiguration(), ...overrides });
}

/** One sample outside the prompt cache, for the voice test (settings/voice-test.js)
 *  and the Lapwing book, with speechKey's overrides. Like prompts, it borrows
 *  LocalReader's engine while the Reader owns Kokoro. */
export async function synthesizeSample(text, overrides = {}) {
  initAudioContext();
  return synthesizePrompt(cleanPromptText(text), { ...promptConfiguration(), ...overrides }, "/api/voice-test");
}

function prunePrompts() {
  for (const key of promptCache.keys()) {
    if (!retainedKeys.has(key)) promptCache.delete(key);
  }
  for (const [key, task] of pendingPrompts) {
    if (!task.running && key !== foregroundKey && !preloadKeys.includes(key)) {
      pendingPrompts.delete(key);
      task.resolve(null);
    }
  }
}

// One request at a time; each completion consults the latest lesson window.
async function generateQueuedPrompts() {
  if (isGenerating) return;
  isGenerating = true;
  try {
    while (window.isEngineReady) {
      const key = pendingPrompts.has(foregroundKey) ? foregroundKey
        : preloadKeys.find(item => pendingPrompts.has(item));
      const task = pendingPrompts.get(key);
      if (!task) break;
      task.running = true;
      let buffer = null;
      try {
        const generated = await synthesizePrompt(task.text, task.config);
        if (task.generation === cacheGeneration && configurationKey === JSON.stringify(promptConfiguration())) {
          buffer = generated;
          if (retainedKeys.has(key)) promptCache.set(key, buffer);
        }
      } catch (error) {
        if (task.generation === cacheGeneration) {
          failedKeys.add(key);
          console.warn("[TTS] Prompt synthesis failed:", error);
        }
      }
      if (pendingPrompts.get(key) === task) pendingPrompts.delete(key);
      task.resolve(buffer);
    }
  } finally {
    isGenerating = false;
  }
}

function requestPrompt(text, config) {
  const key = promptCacheKey(text);
  if (promptCache.has(key)) return Promise.resolve(promptCache.get(key));
  if (pendingPrompts.has(key)) return pendingPrompts.get(key).promise;
  if (failedKeys.has(key)) return Promise.resolve(null);
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  pendingPrompts.set(key, { text, config, promise, resolve, generation: cacheGeneration, running: false });
  generateQueuedPrompts();
  return promise;
}

export function invalidatePromptCache(notify = true) {
  stopPromptSpeech();
  state.audioBufferCache.clear();
  configurationKey = "";
  if (notify) document.dispatchEvent(new CustomEvent("practice-voice-change"));
}

export function stopPromptPrecache() {
  if (lessonOwner !== null || promptCache.size || pendingPrompts.size) {
    promptSynthesisId++;
    stopPromptSource();
    discardPromptWork();
    lessonOwner = null;
  }
}

function stopPromptSource() {
  if (state.promptAudioSource) {
    try {
      state.promptAudioSource.onended = null;
      state.promptAudioSource.stop();
      state.promptAudioSource.disconnect();
    } catch (e) {}
    state.promptAudioSource = null;
  }
}

export function stopPromptSpeech() {
  promptSynthesisId++;
  stopPromptSource();
  stopPromptPrecache();
}

export async function speakPrompt(text) {
  const cleanText = cleanPromptText(text);
  if (!cleanText) return;
  if (!window.isEngineReady) return;

  stopPromptSource();
  initAudioContext();
  const config = promptConfiguration();
  useConfiguration(config);
  const myId = ++promptSynthesisId;
  const generation = cacheGeneration;
  const key = promptCacheKey(cleanText);
  failedKeys.delete(key);
  foregroundKey = key;
  prunePrompts();

  try {
    const audioBuffer = await requestPrompt(cleanText, config);
    if (!audioBuffer || myId !== promptSynthesisId || generation !== cacheGeneration
      || configurationKey !== JSON.stringify(promptConfiguration())) return;

    stopPromptSource();
    const source = state.audioContext.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(state.audioContext.destination);
    source.onended = () => {
      if (state.promptAudioSource === source) state.promptAudioSource = null;
    };
    state.promptAudioSource = source;
    source.start(0);
  } catch (e) {
    if (myId !== promptSynthesisId) return;
    console.warn("[TTS] Prompt speak failed:", e);
  } finally {
    if (myId === promptSynthesisId) foregroundKey = null;
  }
}

export function preCachePrompts(texts, index = 0, owner = texts) {
  if (!window.isEngineReady || !texts?.length || index >= texts.length) {
    stopPromptPrecache();
    return;
  }
  if (lessonOwner !== owner) {
    stopPromptSpeech();
    lessonOwner = owner;
  }
  const config = promptConfiguration();
  useConfiguration(config);
  const start = Math.max(0, index - PROMPTS_BEHIND);
  const end = index + PROMPTS_AHEAD + 1;
  retainedKeys = new Set(texts.slice(start, end).map(cleanPromptText).filter(Boolean).map(promptCacheKey));
  const upcoming = [...new Set(texts.slice(index, end).map(cleanPromptText).filter(Boolean))];
  const nextKeys = upcoming.map(promptCacheKey);
  if (preloadKeys[0] !== nextKeys[0]) {
    stopPromptSource();
    if (foregroundKey && foregroundKey !== nextKeys[0]) {
      promptSynthesisId++;
      foregroundKey = null;
    }
  }
  preloadKeys = nextKeys;
  const nextWindow = JSON.stringify(preloadKeys);
  if (nextWindow !== windowKey) {
    windowKey = nextWindow;
    failedKeys.clear();
  }
  prunePrompts();
  initAudioContext();
  upcoming.forEach(text => requestPrompt(text, config));
  generateQueuedPrompts();
}

export async function loadVoices() {
  const voiceSelect = document.getElementById("voiceSelect");
  if (!voiceSelect) return false;

  try {
    const data = await fetchJSON(`/api/voices/available`);
    if (data.blend && typeof data.blend === "object") {
      state.blendEnabled = !!data.blend.enabled;
      state.blendExpression = data.blend.expression || "";
    }
    const categories = data.categories || {};

    voiceSelect.innerHTML = "";
    const sortedKeys = Object.keys(categories).sort((a, b) => {
      if (a.startsWith("en") && !b.startsWith("en")) return -1;
      if (!a.startsWith("en") && b.startsWith("en")) return 1;
      return a.localeCompare(b);
    });

    sortedKeys.forEach((langCode) => {
      const category = categories[langCode];
      const group = document.createElement("optgroup");
      group.label = state.translations?.languages?.[langCode] || category.label;
      category.voices.forEach((voice) => {
        const option = document.createElement("option");
        option.value = voice.id;

        let label = voice.name;
        const attrs = state.translations?.voice_attributes || {};

        const getAttrs = (vid) => {
          if (vid.startsWith("af_")) return [attrs.american, attrs.female];
          if (vid.startsWith("am_")) return [attrs.american, attrs.male];
          if (vid.startsWith("bf_")) return [attrs.british, attrs.female];
          if (vid.startsWith("bm_")) return [attrs.british, attrs.male];
          if (vid.startsWith("ff_")) return [attrs.french, attrs.female];
          if (vid.startsWith("ef_")) return [attrs.spanish, attrs.female];
          if (vid.startsWith("em_")) return [attrs.spanish, attrs.male];
          if (vid.startsWith("if_")) return [attrs.italian, attrs.female];
          if (vid.startsWith("im_")) return [attrs.italian, attrs.male];
          if (vid.startsWith("pf_")) return [attrs.portuguese, attrs.female];
          if (vid.startsWith("pm_")) return [attrs.portuguese, attrs.male];
          if (vid === "santa") return [attrs.spanish, attrs.male];
          return [];
        };

        const [region, gender] = getAttrs(voice.id);
        if (region && gender) {
          label = `${voice.name} (${region} ${gender})`;
        } else {
          label = state.translations?.voices?.[voice.id] || voice.name;
        }

        const bm = VOICE_BENCHMARKS?.[voice.id];
        if (bm && bm.grade && bm.dur) {
          label = `[${bm.grade}] [${bm.dur}] ${label}`;
        } else if (bm && bm.grade) {
          label = `[${bm.grade}] ${label}`;
        }

        option.textContent = label;
        group.appendChild(option);
      });
      voiceSelect.appendChild(group);
    });

    const validOptions = Array.from(voiceSelect.querySelectorAll("option:not([disabled])"));
    if (validOptions.length > 0) {
      const saved = getZone("app.voice").voice;
      const matched = validOptions.find((opt) => opt.value === saved);
      const selected = matched || validOptions.find((opt) => opt.value === "af_heart") || validOptions[0];
      voiceSelect.value = selected.value;
      // FalcoType's own model lacks the saved voice (or none is saved): the shown
      // fallback becomes the profile's, so list and profile agree. A list borrowed
      // from LocalReader is its model's, so it never rewrites FalcoType's voice.
      if (!matched && !data.borrowed) {
        saveZone("app.voice", { voice: selected.value }).catch(err => console.warn("[Voice] Fallback voice not saved:", err));
      }
    } else {
      const option = document.createElement("option");
      // Borrowed from LocalReader: its engine is still starting, so ask again later.
      option.textContent = data.borrowed ? "Waiting for LocalReader's voices..." : "No voices found (Download Engine)";
      option.disabled = true;
      voiceSelect.appendChild(option);
    }
    document.dispatchEvent(new CustomEvent("voice-list-change"));
    return true;
  } catch (error) {
    console.error("Error loading voices:", error);
    voiceSelect.innerHTML = "<option disabled>Error loading voices</option>";
    return false;
  }
}
