// Kokoro's voice, speed and blending change what a run speaks, so a run that
// depends on them holds this lock until it ends. Each owner ("practice") holds
// its own lock; the controls come back when none is held. The blending modal is
// LocalReader's, so its buttons are blocked here by id instead of at the source.
const DISABLED = ["voiceSelect", "speedRange", "speedValBtn", "speedStepUp", "speedStepDown", "drawerBlendMasterToggleBtn"];
const LOCKED_IDS = [
  "voiceSelect", "speedRange", "speedValBtn", "speedStepperBox",
  "drawerBlendToggleContainer", "blendToggleContainer", "blendApplyBtn", "blendMgrApplyNowBtn",
];
const BLOCKED = "#voiceSelect, #speedRange, #speedValBtn, #speedStepperBox, #drawerBlendToggleContainer, "
  + "#blendToggleContainer, #blendApplyBtn, #blendMgrApplyNowBtn";
const RUN_NAMES = { practice: "a Practice lesson" };
const holders = new Set();

export function isVoiceLocked() {
  return holders.size > 0;
}

export function holdVoiceLock(owner, held) {
  if (holders.has(owner) === !!held) return;
  if (held) holders.add(owner);
  else holders.delete(owner);
  paint();
}

function paint() {
  const locked = isVoiceLocked();
  // Scope the lock attribute to the affected controls instead of <html> so
  // starting a run never invalidates styles across the entire document.
  for (const id of LOCKED_IDS) {
    const el = document.getElementById(id);
    if (el) el.toggleAttribute("data-voice-locked", locked);
  }
  for (const id of DISABLED) {
    const el = document.getElementById(id);
    if (el) el.disabled = locked;
  }
  document.dispatchEvent(new CustomEvent("voice-lock-change", { detail: { locked } }));
  const note = document.getElementById("voiceLockNote");
  if (!note) return;
  note.classList.toggle("hidden", !locked);
  const run = RUN_NAMES[[...holders][0]] || "a run";
  note.textContent = locked ? `Voice and speed are locked while ${run} is running. Finish or restart it to change them.` : "";
}

// Blocks the controls that cannot be disabled: wrappers and the modal's buttons.
function block(event) {
  if (!isVoiceLocked() || !event.target.closest?.(BLOCKED)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

for (const type of ["click", "mousedown", "wheel"]) {
  document.addEventListener(type, block, { capture: true, passive: false });
}
