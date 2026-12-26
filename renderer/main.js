// Yidhari's browser body.
//
// serve.py must be running. Open http://127.0.0.1:8770/renderer/
// Do not open this file directly: the PMX and textures are served from
// the workspace root, next to this folder.
//
// What this file owns:
//   1. Load yidhari-mmd/伊德海莉.pmx.
//   2. Frame a bust portrait.
//   3. Drop the arms out of the PMX T-pose.
//   4. Blink on a timer and preview facial expressions.
//   5. Sway the upper body on slow sine waves (see body-sway.js).
//   6. Audition every PMX morph on a manual layer (see morph-audition.js).
//   7. Play the saved speech sample with lip sync (see speech-player.js).
//   8. Pop out into an always-on-top window (see pop-out.js).
//
// What it does not own yet:
//   Live LLM speech, hand poses, hair/coat physics.
//
// Extension points:
//   restArms()  — elbow, wrist and finger rest rotations live in rest-pose.js.
//   updateBlink — copy this pattern for other morph weights.
//   applySway() — copy this pattern for other bone-motion layers.
//   animate()   — keep per-frame work here, not in the loader callback.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { MMDLoader } from "three/addons/loaders/MMDLoader.js";
import { MMDPhysics } from "three/addons/animation/MMDPhysics.js";
import { OutlineEffect } from "three/addons/effects/OutlineEffect.js";
import { loadExpressionCatalog } from "./expression-catalog.js";
import { ExpressionController } from "./expression-controller.js";
import { MorphAudition, buildMorphInventory } from "./morph-audition.js";
import { AuditionPanel } from "./audition-panel.js";
import { bridgeEnabled, connectBridge } from "./bridge-client.js";
import { UtteranceTracker } from "./utterance-tracker.js";
import { SpeechPlayer, loadSpeechShapes } from "./speech-player.js";
import { VoiceVolume, bindVoiceVolume } from "./voice-volume.js";
import { LiveSpeechSession } from "./speech-session.js";
import { LastSpeechReplay, dropQueuedReplay, replayQueueItems } from "./speech-replay.js";
import { FillerSession } from "./filler-session.js";
import { HeldPose, bindPoseEase, idleMayPlay, poseActionTicks, poseFileNames, readVpd, savePoseActionTick } from "./held-pose.js";
import { ThinkingPose, THINKING_POSE, headGazeScale } from "./thinking-pose.js";
import { buildThinkingRig } from "./thinking-rig.js";
import { YAWN_FINGER_BEND, YAWN_POSE, armLayerWeights, bendYawnFingers, blendArmLayers, buildYawnRig } from "./yawn-rig.js";
import { handAngles, thinkingFidgetAngles } from "./thinking-fidget.js";
import { REST_POSES, bindRestPoseSetting, relaxArms } from "./rest-pose.js";
import { buildHandDriftRig } from "./hand-drift-rig.js";
import { IdleTaps } from "./idle-taps.js";
import { POKES, pickContact } from "./poke-map.js";
import { PokeMotion } from "./poke-motion.js";
import { SHOULDER_LIFT, counterShoulder } from "./shoulder-lift.js";
import { HopRig } from "./hop-rig.js";
import { GazeController, normalisePointer, clampEyePitch } from "./gaze-tracking.js";
import { CameraGaze } from "./camera-gaze.js";
import { CameraControls } from "./camera-controls.js";
import { SWAY, SwayController, swayAnglesAt } from "./body-sway.js";
import { Spring, TIMING, frameDelta } from "./smoothing.js";
import { capEyeClosure, clampMorphs, composeBlink, eyeClosure } from "./facial-layers.js";
import { GreetingGate, bindGreetingToggle } from "./greeting.js";
import { bindRestingFaceToggle } from "./resting-face.js";
import { addSeeThroughBrows, bindSeeThroughBrowsToggle } from "./see-through-brows.js";
import {
  GOO_ASSETS_URL, bindGooControls, bindGooShadersToggle, createGooMaterials, createOutlineHull, loadGooAssets,
  loadGooTextures,
} from "./goo-material.js";
import { createFrameUpdater } from "./goo-frame.js";
import { installCollapsiblePanel } from "./collapsible-panel.js";
import { FrameLoop, PopOut, popupWindow } from "./pop-out.js";
import { SelfStateSense, StateReporter, avatarSnapshot, speechPhase } from "./avatar-state.js";
import { IDLE_STATE_LABELS, IdleController, bindIdleSettings, idleBlocked } from "./idle-behaviour.js";
import {
  ACTION_LABELS, ARM_CHANNELS, FACE_MORPHS, IDLE_ACTION_LABELS, IDLE_MOTION, IdleMotion, bindActionSettings, bindArmDriftSetting, manualPlayBlocked,
} from "./idle-motion.js";
import { fetchTurn, turnFile } from "./turn-replay.js";
import { createAmmoLoader } from "./ammo-loader.js";
import { filterPhysics } from "./physics-groups.js";
import { CHEST_TUNING, HIP_TUNING, readTuning, tuneGroup } from "./physics-tuning.js";
import { PhysicsLayer } from "./physics-layer.js";
import { addMorphTargets, modelFingerprint, validateMorphFile } from "./extra-morphs.js";
import { ACTION_CATALOG, actionDelay, bindSpeechActionsSetting, keepSpeechPose, parseActionRef, poseSpeechSettings, speechActionBlocked, speechMayPlayPose, stopsWhileSpeaking } from "./speech-actions.js";
import { TENTACLE_ACTIONS, TENTACLE_WAVE_KEY, TentacleWave, bindTentacleHeight, bindTentacleSize, tailChains, tentacleBlocks } from "./tentacle-motion.js";
import { bindStoredToggle } from "./stored-toggle.js";
import { CertaintyTell, confidenceOf, unsureTilt } from "./certainty-tell.js";
import { bindBufferingSelect, bufferingLabel, storedBuffering } from "./speech-buffering.js";
import { bindQuestionFillSelect, questionFillLabel, storedQuestionFill } from "./voice-options.js";
import {
  HAIR_FOLLOW, RIGID_STRANDS, blendWeights, pinTargets, pinnedBones, sameMotionAs, stiffStrands,
} from "./weight-pins.js";

// Served by renderer/serve.py from the workspace root. Do not rename the PMX.
const MODEL_URL = "/yidhari-mmd/伊德海莉.pmx";
/** Extra vertex morphs added after the PMX loads (#299, docs/extra-morphs.md), by status-line label. */
const EXTRA_MORPHS = Object.freeze({ tongue: "/assets/morphs/tongue.json" });
/** Why an extra morph file was not added, for the ready status line. */
let extraMorphNotes = [];
// Gitignored. Create the track with controller/speech_align.py.
const SPEECH_SAMPLE = {
  audio: "/assets/private/speech/sample-01.wav",
  track: "/assets/private/speech/sample-01.visemes.json",
};
// Clips without a turn (the local preview hook). Bridge clips live per turn (#152).
const LIVE_CLIP_DIR = "/assets/private/speech/live/";
const POKE_DIR = "/assets/private/speech/pokes/";
const FILLER_DIR = "/assets/private/speech/filler/";
const BLINK_MORPH = "まばたき";
const WINK_MORPHS = { left: "ウィンク", right: "ウィンク右" };
// Camera distances in PMX units from the head bone.
const FRAMING = { bust: 13, face: 8 };

const statusEl = document.querySelector("#status");
const thinkingBubble = document.querySelector("#thinking-bubble");
const EXPRESSION_CATALOG = await loadExpressionCatalog().catch((error) => {
  statusEl.textContent = "Could not load expressions.json. Check the catalog and reload.";
  throw error;
});
const SPEECH_SHAPES = await loadSpeechShapes().catch((error) => {
  statusEl.textContent = "Could not load speech-shapes.json. Check the catalog and reload.";
  throw error;
});
const canvas = document.querySelector("#view");
const speechButton = document.querySelector("#speech-button");
const speechStatus = document.querySelector("#speech-status");
const replayButton = document.querySelector("#speech-replay");
const replayStatus = document.querySelector("#speech-replay-status");
const voiceVolume = new VoiceVolume();
bindVoiceVolume(voiceVolume, {
  input: document.querySelector('#voice-volume'),
  output: document.querySelector('#voice-volume-value'),
  reset: document.querySelector('#voice-volume-reset'),
});
const expressionControls = document.querySelector("#expression-controls");
const winkButtons = document.querySelectorAll("#wink-controls button[data-wink]");
const loopButton = document.querySelector("#loop-button");
const editPresetButton = document.querySelector("#edit-preset-button");
const intensityInput = document.querySelector("#intensity");
const intensityOutput = document.querySelector("#intensity-value");
const blinkToggle = document.querySelector("#blink-toggle");
const swayToggle = document.querySelector("#sway-toggle");
const swayButton = document.querySelector("#sway-button");
const cursorGazeToggle = document.querySelector("#cursor-gaze-toggle");
const cameraGazeToggle = document.querySelector("#camera-gaze-toggle");
const restingFaceToggle = document.querySelector("#resting-face-toggle");
const seeThroughBrowsToggle = document.querySelector("#see-through-brows-toggle");
const gooShadersToggle = document.querySelector("#goo-shaders-toggle");
const gooShadersStatus = document.querySelector("#goo-shaders-status");
const gooPartToggles = Object.fromEntries(["cel", "faceShadow", "matcaps", "highlights", "rim", "edgeSss", "outlines"]
  .map((part) => [part, document.querySelector(`[data-goo-part="${part}"]`)]));
const gooLightControls = {
  mode: document.querySelector("#goo-light-mode"),
  yaw: document.querySelector("#goo-light-yaw"),
  pitch: document.querySelector("#goo-light-pitch"),
};
const physicsToggle = document.querySelector("#physics-toggle");
const chestPhysicsToggle = document.querySelector("#chest-physics-toggle");
const hipPhysicsToggle = document.querySelector("#hip-physics-toggle");
const physicsStatus = document.querySelector("#physics-status");
const physicsRateInput = document.querySelector("#physics-rate");
const physicsRateOutput = document.querySelector("#physics-rate-value");
const gazeStatus = document.querySelector("#gaze-status");
const idleToggle = document.querySelector("#idle-toggle");
const tentacleToggle = document.querySelector("#tentacle-toggle");
const tentacleSizeInput = document.querySelector("#tentacle-size");
const tentacleSizeOutput = document.querySelector("#tentacle-size-value");
const tentacleHeightInput = document.querySelector("#tentacle-height");
const tentacleHeightOutput = document.querySelector("#tentacle-height-value");
const idleAfterInput = document.querySelector("#idle-after");
const sleepAfterInput = document.querySelector("#sleep-after");
const sleepActionEveryInput = document.querySelector("#sleep-action-every");
const idleStatus = document.querySelector("#idle-status");
const frameButtons = {
  face: document.querySelector("#frame-face-button"),
  bust: document.querySelector("#frame-bust-button"),
};
const panelEl = document.querySelector("#panel");
installCollapsiblePanel(panelEl);

// One preview button per catalog mood, so new catalog entries appear here.
const expressionButtons = Object.entries(EXPRESSION_CATALOG).map(([name, definition]) => {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.expression = name;
  button.title = definition.description;
  button.setAttribute("aria-pressed", "false");
  button.disabled = true;
  button.textContent = `[${name}] · ${Object.keys(definition.morphs).join(" + ")}`;
  expressionControls.append(button);
  return button;
});

// Scene, camera, and lights. The portrait camera is replaced once the
// model loads; the initial position only matters before that.
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x141018);

const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 200);
camera.position.set(0, 12, 500);

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: false,
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;

// MMD toon outlines. This is separate from the WebGL renderer.
const outline = new OutlineEffect(renderer);

scene.add(new THREE.AmbientLight(0xffffff, 2.2));
const key = new THREE.DirectionalLight(0xfff4ea, 2.4);
key.position.set(4, 10, 8);
scene.add(key);
const fill = new THREE.DirectionalLight(0x9eb6ff, 0.7);
fill.position.set(-6, 4, -2);
scene.add(fill);

// Unit circle, scaled to the model after load.
const floor = new THREE.Mesh(
  new THREE.CircleGeometry(1, 64),
  new THREE.MeshStandardMaterial({
    color: 0x221c28,
    roughness: 0.95,
    metalness: 0,
  }),
);
floor.rotation.x = -Math.PI / 2;
floor.position.y = 0;
scene.add(floor);

const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 11, 0);
controls.enableDamping = true;
controls.minDistance = 3;
controls.maxDistance = 80;

/** @type {THREE.SkinnedMesh | null} */
let mesh = null;
let pokeMotion = null;
let blinkIndex = -1;
/** @type {{ left: { index: number, spring: Spring, target: number }, right: { index: number, spring: Spring, target: number } }} */
const winks = {
  left: { index: -1, spring: new Spring(0), target: 0 },
  right: { index: -1, spring: new Spring(0), target: 0 },
};
/** @type {ExpressionController | null} */
let expressions = null;
/** @type {MorphAudition | null} */
let audition = null;
/** @type {AuditionPanel | null} */
let auditionPanel = null;
/** @type {SpeechPlayer | null} */
let speech = null;
/** @type {Promise<import("./speech-player.js").SpeechClip> | null} */
let speechClip = null;
/** @type {{ clip: Promise<import("./speech-player.js").SpeechClip>, expression: string, weight: number, text: string, filler?: boolean }[]} */
const speechQueue = [];
/** #57: confirms to the bridge which agent utterances actually played. */
const utterances = new UtteranceTracker((id, state, counts) => bridgeControls?.sendPlayback(id, state, counts));
/** The agent utterance of the clip playing now, or null. */
let playingUtterance = null;
/** The mood of the clip taken off the queue but not started yet, or null (#287). */
let startingMood = null;
/** Bumped on every new response or stop, so stale clip loads are discarded. */
let liveRun = 0;
/** Counts clips started, so a delayed action (#269) plays only during its own clip. */
let clipSerial = 0;
let speechTurn = 0;
// #327: the certainty level of the turn now being queued, kept with each clip.
let speechConfidence = null;
let playingReplay = false;
let speechStarting = false;
let sampleStarting = false;
let replayStarting = false;
let chatResponding = false;
const lastSpeech = new LastSpeechReplay();
/** The chat log's replay buttons (#152), once the bridge client is connected. */
let bridgeControls = null;
const liveSpeech = new LiveSpeechSession();
const fillerSpeech = new FillerSession();
// Linger on the last mood briefly after the final word, then ease to neutral.
const RELAX_DELAY_MS = 600;
/** @type {THREE.Vector3 | null} Head position used by the camera framings. */
let headTarget = null;
let previousFrame = performance.now();
/** @type {{ start: number, close: number, hold: number, open: number } | null} */
let blink = null;
const gaze = new GazeController();
/** @type {{ bone: THREE.Bone, rest: THREE.Quaternion }[]} */
let gazeBones = [];
const gazeEuler = new THREE.Euler();
const gazeQuat = new THREE.Quaternion();
const thinkingPose = new ThinkingPose();
/** @type {{ bone: THREE.Bone, rest: THREE.Quaternion, posed: THREE.Quaternion }[]} */
let thinkingBones = [];
/** Arm-target overrides from the preview hook (#217); empty uses THINKING_ARM. */
let thinkingArm = {};
/** The hand under her chin while she yawns (#270): same bones as thinkingBones. */
let yawnBones = [];
/** The user's Blender yawn pose (#270), held by the yawn weight once loaded; until then the solved arm. */
let yawnPose = null;
let yawnPoseLoaded = false;
/** Yawn arm overrides from the preview hook (#270); empty uses YAWN_ARM. */
let yawnArm = {};
/** How the thinking pose, the yawn hand and the arm drift share the arms this frame. */
let armWeights = armLayerWeights(0, 0);
/** Fidget size overrides from the preview hook (#218); a `clock` holds one moment. */
let thinkingFidget = {};
/** @type {{ bone: THREE.Bone, rest: THREE.Quaternion }[]} */
let swayBones = [];
const swayEuler = new THREE.Euler();
const swayQuat = new THREE.Quaternion();
/** Stop/start state for the sway button; mirrored onto the button label. */
const sway = new SwayController();
/** Idle-state timer (#71): sleepy after a long quiet, waking on activity. */
const idle = new IdleController();
// Tentacle wave (#182), built early: the action buttons below play it.
const tentacleWave = new TentacleWave();
bindStoredToggle(tentacleToggle, TENTACLE_WAVE_KEY, (on) => tentacleWave.setEnabled(on));
bindTentacleSize(tentacleWave, tentacleSizeInput, {
  show: (size) => { if (tentacleSizeOutput) tentacleSizeOutput.textContent = size.toFixed(2); },
});
bindTentacleHeight(tentacleWave, tentacleHeightInput, {
  show: (height) => { if (tentacleHeightOutput) tentacleHeightOutput.textContent = height.toFixed(2); },
});
bindIdleSettings(idle, { toggle: idleToggle, idleAfterInput, sleepAfterInput, sleepActionEveryInput });
/** Whether an agent ask is waiting for an answer; idle waits too. */
let askOpen = false;
/** The mood the idle controller last applied, so rest never overwrites someone else's. */
let idleMood = null;
let shownIdleState = null;
/** Glances, tilts, sighs and the stretch (#71), as a pose for this frame. */
const idleMotion = new IdleMotion();
let idlePose = idleMotion.update(0, "active", 0);
/**
 * One checkbox per action (#149), built from a registry so new actions appear by themselves.
 * @param {Record<string, string>} labels Label per action name.
 * @param {string} container Selector of the fieldset to fill.
 * @param {string} prefix Checkbox id prefix.
 * @returns {Record<string, HTMLInputElement>}
 */
function actionCheckboxes(labels, container, prefix) {
  const boxes = {};
  for (const [name, label] of Object.entries(labels)) {
    const row = document.createElement("label");
    row.className = "check";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.id = `${prefix}-${name}`;
    row.append(box, label);
    document.querySelector(container).append(row);
    boxes[name] = box;
  }
  return boxes;
}
// Only what idle and sleep may pick gets a tick; the speech gestures (#282) only have buttons.
bindActionSettings(idleMotion, actionCheckboxes(IDLE_ACTION_LABELS, "#actions", "action"));
// Arm drift (#193) is always on while idle, not a picked action, so it has its own tick and key.
bindArmDriftSetting(idleMotion, actionCheckboxes({ "arm-drift": "Arm drift" }, "#actions", "idle")["arm-drift"]);

/**
 * One play button per action label (#164), disabled until refreshActionPlay
 * allows them. A click plays that action once; the same button again stops it.
 * @param {Record<string, string>} labels ACTION_LABELS.
 * @param {string} container Selector of the button grid.
 * @returns {Record<string, HTMLButtonElement>}
 */
function actionPlayButtons(labels, container) {
  const buttons = {};
  for (const [name, label] of Object.entries(labels)) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.action = name;
    button.textContent = label;
    button.disabled = true;
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => {
      idleMotion.toggle(name);
      refreshActionPlay();
    });
    document.querySelector(container).append(button);
    buttons[name] = button;
  }
  return buttons;
}
const actionButtons = actionPlayButtons(ACTION_LABELS, "#action-play-controls");
/** Tentacle action buttons (#182): the wave and its reactions, played alongside the body actions. */
const tentacleButtons = {};
for (const [name, { label }] of Object.entries(TENTACLE_ACTIONS)) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.tentacleAction = name;
  button.textContent = label;
  button.disabled = true;
  button.setAttribute("aria-pressed", "false");
  button.addEventListener("click", () => {
    tentacleWave.toggle(name);
    refreshActionPlay();
  });
  document.querySelector("#action-play-controls").append(button);
  tentacleButtons[name] = button;
}
/** The idle pose she rests in (#199): Idle-pose-clean or Idle-pose-natural, saved per browser. */
let restPose = "idle-pose-clean";
const restPoseButtons = {};
for (const [name, { label }] of Object.entries(REST_POSES)) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.restPose = name;
  button.textContent = label;
  document.querySelector("#rest-pose-controls").append(button);
  restPoseButtons[name] = button;
}
bindRestPoseSetting((name) => {
  restPose = name;
  // Before the model loads, restArms() picks the pose up.
  previewRest();
}, restPoseButtons);
const actionPlayStatus = document.querySelector("#action-play-status");
let shownActionPlay = null;
// Animation actions while she speaks (#269). See docs/speech-actions.md.
let speechActionsEnabled = true;
bindSpeechActionsSetting(document.querySelector("#speech-actions-toggle"), (on) => {
  speechActionsEnabled = on;
});
/** Who started the tentacle action: "user", "speech" or "agent". */
let tentacleSource = null;
/** The last speech or agent action, or why it did not play, for the status line. */
let speechActionNote = "";
/** @param {string | null} source @returns {boolean} Started by speech or the agent, not a button. */
const spokenSource = (source) => source === "speech" || source === "agent";

/** @returns {string | null} Why a speech or agent action cannot play now (#269). */
function speechActionReason() {
  return speechActionBlocked({
    loaded: Boolean(mesh && expressions && heldPose),
    enabled: speechActionsEnabled,
    held: Boolean(globalThis.__yidhariIdlePose),
    previewing: Boolean(audition?.sweeping || globalThis.__yidhariHold),
    state: idle.state,
  });
}

// #391: preparation never reserves the normal speech lane or replaces replay.
let pokePlaying = false;
const taps = new IdleTaps({
  canvas, controls,
  idle: () => speech && bridgeControls?.canPoke() && !chatResponding && speechIdle() &&
    !speechActionReason() && !pokeMotion.active && !idleMotion.playing,
  pick: ndc => pickContact(mesh, camera, ndc),
  request: (region, ref) => bridgeControls.requestPoke(region, ref),
  load: id => speech.load(POKE_DIR + id + ".wav", POKE_DIR + id + ".visemes.json"),
  play: (clip, current) => speech.play(clip, current),
  react: (hit, gesture) => {
    const { expression, text } = POKES[hit.region];
    pokePlaying = true;
    clipSerial += 1;
    expressions.stopLoop();
    liveSpeech.clipQueued();
    liveSpeech.responseFinished();
    noteActivity();
    applyMood(expression, 1);
    playSpokenAction(gesture, "speech");
    pokeMotion.start(hit, gesture);
    speechButton.textContent = "■ Stop";
    speechStatus.textContent = `Speaking (${expression}): ${text}`;
    syncReplayControls();
  },
});

/** A turn opens (the bridge's turn event): later clips belong to it and carry its certainty level (#327). */
function bridgeTurn({ confidence = null } = {}) {
  speechTurn += 1;
  speechConfidence = confidence;
}

/**
 * The certainty tell (#327): one head tilt of a random side and angle (6° to
 * 10° right, 6° to 8° left) while a low-confidence line is spoken. It goes
 * through the speech-action gate, never replaces a gesture already playing,
 * and is stopped only if it is still the one playing.
 */
let tellMotion = null; // the IdleMotion entry the tell started, to know it is still the one playing
const certaintyTell = new CertaintyTell({
  play: () => {
    if (speechActionReason()) return false;
    // Only an earlier tell may be restarted, never a button's or a tag's gesture (#338 review).
    if (idleMotion.playing && !(tellMotion && idleMotion.manual === tellMotion)) return false;
    const { action, angle } = unsureTilt();
    if (!idleMotion.play(action, "speech", { angle })) return false;
    tellMotion = idleMotion.manual;
    return true;
  },
  stop: () => {
    if (tellMotion && idleMotion.manual === tellMotion) idleMotion.stop();
    tellMotion = null;
  },
});

/** Pose sidecar settings by pose name, read once per pose list (#269). */
const poseSettingsCache = new Map();
/** @param {string} name @returns {Promise<{ speech: boolean, speechHold: number }>} */
async function poseSettingsFor(name) {
  if (!poseSettingsCache.has(name)) {
    poseSettingsCache.set(name, fetch(`${POSES_URL}${encodeURIComponent(name)}.json`, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null)
      .then(poseSpeechSettings));
  }
  return poseSettingsCache.get(name);
}

/**
 * Play a pose for speech or the agent (#269): list the folder again for a
 * pose the page does not know, never replace a pose the user started, and
 * hold it for its speech hold while she speaks.
 * @param {string} name @param {"speech" | "agent"} source
 * @returns {Promise<string>} What happened, for the status line.
 */
async function playSpokenPose(name, source) {
  if (!(await knownPose(name))) return `${name}: no such pose in ${POSES_URL}`;
  const allowed = () => speechMayPlayPose({ playing: heldPose.playing, startedBy: heldPoseSource });
  if (!allowed()) return `${name}: kept the pose you started`;
  const settings = await poseSettingsFor(name);
  if (!speechIdle() && !settings.speech) return `${name}: not played while speaking (its settings)`;
  if (heldPose.name !== name) {
    // Loading swaps the pose: check again, since a button may have started one meanwhile.
    if (!allowed()) return `${name}: kept the pose you started`;
    if (!(await loadHeldPose(name))) return `${name}: could not load`;
  }
  // Check again right before playing (review of #271): the awaits above can let a button pose in.
  if (!allowed()) return `${name}: kept the pose you started`;
  const speaking = !speechIdle();
  if (speaking && !settings.speech) return `${name}: not played while speaking (its settings)`;
  heldPose.play(speaking ? settings.speechHold : POSE_HOLD_SECONDS);
  heldPoseSource = source;
  return `🎞️ ${name}`;
}

/** One pose-list refresh at a time, and names still missing are not looked up again for 5 s (review of #271). */
let poseRefresh = null;
const missingPoses = new Map();
const MISSING_POSE_SECONDS = 5;
/** @param {string} name @returns {Promise<boolean>} Whether the page knows the pose, listing the folder again if needed. */
async function knownPose(name) {
  if (heldPoseButtons.has(name)) return true;
  const missed = missingPoses.get(name);
  if (missed !== undefined && performance.now() - missed < MISSING_POSE_SECONDS * 1000) return false;
  poseRefresh ??= refreshPoseList().finally(() => { poseRefresh = null; });
  await poseRefresh;
  if (heldPoseButtons.has(name)) {
    missingPoses.delete(name);
    return true;
  }
  missingPoses.set(name, performance.now());
  return false;
}

/**
 * Play an action from a speech clip, a text-only reply or the agent (#269).
 * @param {string} ref An action reference ("tilt-left", "tentacle-perk", "pose:name").
 * @param {string} from "speech", "chat", or the agent's name.
 * @returns {Promise<void>}
 */
async function playSpokenAction(ref, from) {
  const action = parseActionRef(ref);
  if (!action) return;
  const source = from === "speech" || from === "chat" ? "speech" : "agent";
  const label = action.layer === "pose" ? `🎞️ ${action.name}` : ACTION_CATALOG[action.ref].label;
  const reason = speechActionReason();
  let note;
  if (reason) note = `${label}: ${reason}`;
  else if (action.layer === "body" && stopsWhileSpeaking(action.name, !speechIdle())) note = `${label}: not while speaking`;
  else if (action.layer === "body") {
    idleMotion.play(action.name, source);
    note = label;
  } else if (action.layer === "tentacle") {
    if (tentacleWave.enabled) {
      tentacleWave.play(action.name);
      tentacleSource = source;
      note = label;
    } else note = `${label}: Tentacle wave is off`;
  } else note = await playSpokenPose(action.name, source);
  speechActionNote = `Last gesture (${from}): ${note}`;
  shownActionPlay = null;
  refreshActionPlay();
}

/**
 * Gate the play buttons each frame and stop a playing action when they are
 * gated: before the model, idle off, blocked, a held pose, stretching or waking.
 * @returns {void}
 */
function refreshActionPlay() {
  const reason = manualPlayBlocked({
    loaded: Boolean(mesh && expressions),
    idleEnabled: idle.enabled,
    blocked: idle.blocked,
    held: Boolean(globalThis.__yidhariIdlePose),
    state: idle.state,
  });
  // A speech or agent action (#269) has its own gate: speech does not stop it.
  const spokenReason = speechActionReason();
  if (reason && !(spokenSource(idleMotion.playingSource) && !spokenReason)) idleMotion.stop();
  // Speech never plays over an action that is not speech-safe, even the agent's (#299: the tongue).
  if (stopsWhileSpeaking(idleMotion.playing, !speechIdle())) idleMotion.stop();
  const tailReason = reason ?? (tentacleWave.enabled ? null : "Tentacle wave is off");
  if (tailReason && !(spokenSource(tentacleSource) && !spokenReason && tentacleWave.enabled)) tentacleWave.stop();
  if (!tentacleWave.playing) tentacleSource = null;
  const playing = idleMotion.playing;
  const tailPlaying = tentacleWave.playing;
  const shown = `${reason}|${tailReason}|${playing}|${tailPlaying}|${speechActionNote}`;
  if (shown === shownActionPlay) return;
  shownActionPlay = shown;
  for (const [name, button] of Object.entries(actionButtons)) {
    button.disabled = Boolean(reason);
    button.setAttribute("aria-pressed", String(playing === name));
  }
  for (const [name, button] of Object.entries(tentacleButtons)) {
    button.disabled = Boolean(tailReason);
    button.setAttribute("aria-pressed", String(tailPlaying === name));
  }
  const labels = [playing && ACTION_LABELS[playing], tailPlaying && TENTACLE_ACTIONS[tailPlaying].label].filter(Boolean);
  const ready = labels.length ? `Playing: ${labels.join(" + ")}` : "Ready: click an action to play it once";
  const main = (spokenSource(idleMotion.playingSource) || spokenSource(tentacleSource)) && labels.length
    ? ready : reason ?? (tailReason ? `${ready} · ${tailReason}` : ready);
  actionPlayStatus.textContent = speechActionNote ? `${main} · ${speechActionNote}` : main;
}
/**
 * Idle motion bones: which angle of the pose each one takes, and its sign
 * (checked on the model: negative pitch leans back, see docs/idle-behaviours.md).
 * Bones another layer rewrites each frame get the delta on top of that layer;
 * the shoulders have no other writer, so they keep their own rest.
 */
const IDLE_BONES = Object.freeze([
  // `forward` bows and leans her toward the viewer (#282); `turn` shakes the head, split like the pitch.
  { name: "上半身", pitch: [["back", -1], ["forward", 1]], roll: [["lean", 1]] },
  { name: "上半身2", pitch: [["chest", -1]], roll: [["shiverWave", 1]] },
  { name: "首", pitch: [["headPitch", -0.4]], yaw: [["turn", 0.4]] },
  { name: "頭", pitch: [["headPitch", -0.6], ["bobPitch", 1]], yaw: [["turn", 0.6]], roll: [["tilt", 1], ["bobRoll", 1]] },
  // Her left shoulder is on the right of the screen (#149 shrugs are named by screen side).
  // The signs lift the shoulder tip; 腕 turns back so the arm keeps hanging (#236).
  ...Object.entries(SHOULDER_LIFT).map(([name, { channel, sign }]) => ({
    name, roll: [["shoulders", sign], [channel, sign], ["shiverWave", -0.8 * Math.sign(sign)]], own: true,
  })),
]);
/** @type {{ bone: THREE.Bone, rest: THREE.Quaternion | null, delta: THREE.Quaternion, pitch?: [string, number][], yaw?: [string, number][], roll?: [string, number][] }[]} */
let idleBones = [];
/** Each shoulder with its arm, to turn the arm back by the shoulder's lift (#236). */
let shoulderArms = [];
/** The happy hop's hips and legs (#286); null until the model loads. */
let hopRig = null;
/**
 * Arm drift bones (#193). Her right arm is on the left of the screen. The
 * upper arms turn in the shoulder's frame (x swings forward and back, z
 * lifts outward) and the elbows bend about their own y. Signs checked in
 * front and side grids. The forearms, wrists and fingers use axes found from
 * the rest pose instead (hand-drift-rig.js).
 */
const ARM_BONES = Object.freeze([
  { name: "右腕", frame: "parent", x: [["armSwayLeft", 1]], z: [["armOutLeft", -1]] },
  { name: "左腕", frame: "parent", x: [["armSwayRight", 1]], z: [["armOutRight", 1]] },
  { name: "右ひじ", frame: "local", y: [["elbowLeft", 1]] },
  { name: "左ひじ", frame: "local", y: [["elbowRight", -1]] },
]);
/** @type {{ bone: THREE.Bone, rest: THREE.Quaternion | null, frame: string, x?: [string, number][], y?: [string, number][], z?: [string, number][] }[]} */
let armBones = [];
/** Forearm, wrist and finger drift entries (natural hands, #199), with a rest copy where nothing else rewrites the bone. */
let handBones = [];
const idleEuler = new THREE.Euler();
const idleQuat = new THREE.Quaternion();
// Only conversation keeps her awake: sent chat, voice input and bridge events.
// The mouse, keys and cursor gaze do not (see docs/idle-behaviours.md).
// Activity also ends an action played from the panel (#164), without the panel waking her.
const noteActivity = () => {
  idle.activity();
  // Bridge events during speech must not end the action that speech started (#269).
  if (!spokenSource(idleMotion.playingSource)) idleMotion.stop();
};
const cameraGaze = new CameraGaze((target) => gaze.setCamera(target, cameraGazeToggle.checked));
const cameraControls = new CameraControls({
  camera: cameraGaze,
  toggle: cameraGazeToggle,
  select: document.querySelector("#camera-device"),
  refresh: document.querySelector("#camera-device-refresh"),
  status: gazeStatus,
  onEnabled: (enabled) => gaze.setCamera(null, enabled),
});
window.addEventListener("pagehide", () => cameraControls.interrupted(""));

/**
 * Only the window that shows the canvas has matching pointer coordinates,
 * which is the floating window while she is popped out.
 * @param {PointerEvent} event Pointer event from either window.
 * @returns {boolean}
 */
function overCanvasWindow(event) {
  return !event.view || event.view === canvas.ownerDocument.defaultView;
}

/** @param {PointerEvent} event */
function followCursor(event) {
  if (!overCanvasWindow(event)) return;
  const rect = canvas.getBoundingClientRect();
  gaze.setCursor(
    normalisePointer(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height),
    cursorGazeToggle.checked,
  );
}

/** @param {PointerEvent} event */
function centreCursor(event) {
  if (overCanvasWindow(event)) gaze.setCursor({ x: 0, y: 0 }, cursorGazeToggle.checked);
}

window.addEventListener("pointermove", followCursor);
window.addEventListener("pointerleave", centreCursor);
cursorGazeToggle.addEventListener("change", () => gaze.setCursor({ x: 0, y: 0 }, cursorGazeToggle.checked));

/**
 * Capture the eye/neck/head bones and their rest quaternions for gaze.
 * @param {THREE.SkinnedMesh} object Loaded PMX mesh.
 * @returns {void}
 */
function setupGaze(object) {
  gazeBones = [];
  for (const name of ["左目", "右目", "首", "頭"]) {
    const bone = object.skeleton?.getBoneByName(name);
    if (bone) gazeBones.push({ name, bone, rest: bone.quaternion.clone() });
  }
  const hasEyes = gazeBones.some(({ name }) => name === "左目" || name === "右目");
  cursorGazeToggle.disabled = !hasEyes;
  cameraControls.setAvailable(hasEyes);
}

/**
 * Ease gaze bones toward the active pointer/face target for this frame.
 * The PMX faces +Z toward the camera, so positive yaw turns screen-right.
 * @param {number} delta Seconds elapsed since the previous frame.
 * @returns {void}
 */
function applyGaze(delta) {
  if (!gazeBones.length) return;
  const angles = gaze.update(delta);
  // The chin-rest hand is solved against the resting head, so the head follows less while it is up.
  const headScale = headGazeScale(armWeights.headGaze);
  for (const { name, bone, rest } of gazeBones) {
    const isEye = name === "左目" || name === "右目";
    const yaw = isEye ? angles.eyeYaw : angles.headYaw * headScale;
    const pitch = isEye
      ? clampEyePitch(angles.eyePitch, thinkingPose.weight * THINKING_POSE.eyePitch)
      : angles.headPitch * headScale;
    gazeEuler.set(pitch, yaw, 0, "YXZ");
    bone.quaternion.copy(rest).multiply(gazeQuat.setFromEuler(gazeEuler));
  }
}

/** Cache the lowered-arm rest pose, a supported chin-rest pose and the yawn hand (#270). */
function setupThinkingPose(object, arm = thinkingArm, yawn = yawnArm) {
  thinkingArm = arm;
  yawnArm = yawn;
  thinkingBones = buildThinkingRig(object, arm);
  // The authored pose replaces the solved arm once it has loaded.
  yawnBones = yawnPoseLoaded ? [] : buildYawnRig(object, yawn);
}

/** Blend the hand-to-chin gesture, then the yawn's hand, over the lowered-arm rest pose. */
function applyThinkingPose(delta) {
  armWeights = armLayerWeights(thinkingPose.update(delta), idlePose.yawnHand);
  blendArmLayers(thinkingBones, yawnBones, armWeights);
}

/**
 * Capture the sway bones and their rest quaternions for body sway.
 * Runs after restArms() so the lowered-arm pose is the sway's rest state.
 * @param {THREE.SkinnedMesh} object Loaded PMX mesh.
 * @returns {void}
 */
function setupSway(object) {
  swayBones = [];
  for (const name of [SWAY.roll.bone, SWAY.yaw.bone, SWAY.breath.bone]) {
    const bone = object.skeleton?.getBoneByName(name);
    if (bone && !swayBones.some(({ bone: known }) => known === bone)) {
      swayBones.push({ bone, rest: bone.quaternion.clone() });
    }
  }
  swayToggle.disabled = swayBones.length === 0;
  swayButton.disabled = swayBones.length === 0;
}

/**
 * Capture the idle motion bones (#71). Runs after restArms() and the gaze and
 * sway setup, so their rest poses are the lowered-arm pose.
 * @param {THREE.SkinnedMesh} object Loaded PMX mesh.
 * @returns {void}
 */
function setupIdleMotion(object) {
  idleBones = [];
  for (const { name, pitch, yaw, roll, own } of IDLE_BONES) {
    const bone = object.skeleton?.getBoneByName(name);
    if (bone) idleBones.push({ bone, rest: own ? bone.quaternion.clone() : null, delta: new THREE.Quaternion(), pitch, yaw, roll });
  }
  hopRig = object.skeleton ? new HopRig(object.skeleton) : null;
  shoulderArms = [];
  for (const entry of idleBones) {
    const arm = SHOULDER_LIFT[entry.bone.name] && object.skeleton.getBoneByName(SHOULDER_LIFT[entry.bone.name].arm);
    if (arm) shoulderArms.push({ shoulder: entry.bone, arm, delta: entry.delta });
  }
  setupArmDrift(object);
}

/**
 * Capture the arm drift bones (#193) on top of the arms' rest pose.
 * @param {THREE.SkinnedMesh} object Loaded PMX mesh.
 * @returns {void}
 */
function setupArmDrift(object) {
  // The thinking rig rewrites its arm bones from rest every frame; others keep their own rest.
  const rewritten = new Set(thinkingBones.map(({ bone }) => bone));
  armBones = [];
  for (const { name, ...axes } of ARM_BONES) {
    const bone = object.skeleton?.getBoneByName(name);
    if (bone) armBones.push({ bone, rest: rewritten.has(bone) ? null : bone.quaternion.clone(), ...axes });
  }
  // A base finger joint both curls and spreads: only its first entry resets it to rest.
  const restored = new Set(rewritten);
  handBones = buildHandDriftRig(object).map((entry) => {
    const rest = restored.has(entry.bone) ? null : entry.bone.quaternion.clone();
    restored.add(entry.bone);
    return { ...entry, rest };
  });
  // A held pose drifts the same bones about the same axes (#303).
  if (heldPose) heldPose.driftRig = handBones.map(({ bone, axis, channel, scale }) => ({ bone, axis, channel, scale }));
}

/**
 * Multiply the arm drift (#193) on top of the thinking pose and the yawn hand,
 * which own the arms: the drift fades as a hand rises and returns as it drops.
 * Below the elbows the thinking fidget (#218) takes over as the drift fades.
 * @returns {void}
 */
function applyArmDrift() {
  const fade = armWeights.drift;
  const { clock, ...sizes } = thinkingFidget;
  const fidget = clock === undefined ? thinkingPose.fidget(sizes) : thinkingFidgetAngles(clock, thinkingPose.weight, sizes);
  const hands = handAngles(idlePose, fidget, 1 - fade);
  const sum = (parts = []) => fade * parts.reduce((total, [key, sign]) => total + (idlePose[key] ?? 0) * sign, 0);
  for (const { bone, rest, frame, x, y, z } of armBones) {
    if (rest) bone.quaternion.copy(rest);
    const ax = sum(x);
    const ay = sum(y);
    const az = sum(z);
    if (ax === 0 && ay === 0 && az === 0) continue;
    idleQuat.setFromEuler(idleEuler.set(ax, ay, az, "XYZ"));
    if (frame === "parent") bone.quaternion.premultiply(idleQuat);
    else bone.quaternion.multiply(idleQuat);
  }
  for (const { bone, rest, axis, channel, scale } of handBones) {
    if (rest) bone.quaternion.copy(rest);
    const angle = scale * (hands[channel] ?? 0);
    if (angle !== 0) bone.quaternion.multiply(idleQuat.setFromAxisAngle(axis, angle));
  }
  // Last, so the arm keeps hanging the way the drift and thinking pose left it as the shoulder lifts (#236).
  for (const { shoulder, arm, delta } of shoulderArms) counterShoulder(shoulder, arm, delta);
}

/**
 * Add the idle actions' face channels (#71, #149) on top of the mood, speech
 * and wink-button morphs written this frame; it runs after updateWinks(),
 * which sets the wink morphs outright. Speech blocks idle, so the yawn has
 * eased shut before visemes take the mouth.
 * @returns {void}
 */
function applyYawn() {
  if (!mesh) return;
  const influences = mesh.morphTargetInfluences;
  // Every face channel of the idle actions (#71, #149): yawn, squint, winks, smile, wide eyes.
  for (const [channel, morphs] of Object.entries(FACE_MORPHS)) {
    const amount = idlePose[channel];
    if (!(amount > 0)) continue;
    for (const [name, weight] of Object.entries(morphs)) {
      const index = mesh.morphTargetDictionary[name];
      if (index !== undefined) influences[index] = Math.min(1, influences[index] + amount * weight);
    }
  }
}

/**
 * Multiply this frame's idle motion on top of the gaze and sway layers.
 * Those layers rewrite their bones every frame, so nothing accumulates.
 * @returns {void}
 */
function applyIdleMotion() {
  const sum = (parts = []) => parts.reduce((total, [key, sign]) => total + (idlePose[key] ?? 0) * sign, 0);
  for (const { bone, rest, delta, pitch, yaw, roll } of idleBones) {
    const x = sum(pitch);
    const y = sum(yaw);
    const z = sum(roll);
    if (rest) bone.quaternion.copy(rest);
    if (x === 0 && y === 0 && z === 0) {
      delta.identity();
      continue;
    }
    idleEuler.set(x, y, z, "YXZ");
    bone.quaternion.multiply(delta.setFromEuler(idleEuler));
  }
  // A held pose that owns the hips or a leg wins over the hop, or the feet would lift or sink (review of #289).
  const heldHop = heldPose?.playing && hopRig?.sharesBones(heldPose.targets.keys(), heldPose.fade?.from.keys() ?? []);
  hopRig?.apply(heldHop ? 0 : idlePose.hop ?? 0);
}

/**
 * Reflect the stop/start state in the sway button.
 * @returns {void}
 */
function updateSwayButton() {
  swayButton.setAttribute("aria-pressed", String(sway.enabled));
  swayButton.textContent = sway.enabled ? "⏸ sway" : "▶ sway";
}

/**
 * Stop or start the body sway from its button, keeping the checkbox in sync.
 * The pose fades back to rest because applySway scales the angles by the sway gain.
 * @returns {void}
 */
function toggleSway() {
  sway.setEnabled(!sway.enabled);
  swayToggle.checked = sway.enabled;
  updateSwayButton();
}

swayButton.addEventListener("click", toggleSway);
swayToggle.addEventListener("change", () => {
  sway.setEnabled(swayToggle.checked);
  updateSwayButton();
});

/**
 * Apply the slow sine-wave sway for this frame.
 * Each bone fades toward its rest pose when the toggle is off, and each
 * channel multiplies a small delta on top of rest so the lowered-arm pose
 * and the gaze layer are never overwritten.
 * @param {number} now Seconds since the animation clock started.
 * @param {number} delta Seconds elapsed since the previous frame.
 * @returns {void}
 */
function applySway(now, delta) {
  if (!swayBones.length) {
    return;
  }
  const gain = sway.update(delta);
  const angles = swayAnglesAt(now);
  for (const { bone, rest } of swayBones) {
    const pitch = bone.name === SWAY.breath.bone ? angles.breath * gain : 0;
    const yaw = bone.name === SWAY.yaw.bone ? angles.yaw * gain : 0;
    const roll = bone.name === SWAY.roll.bone ? angles.roll * gain : 0;
    swayEuler.set(pitch, yaw, roll, "YXZ");
    bone.quaternion.copy(rest).multiply(swayQuat.setFromEuler(swayEuler));
  }
}

/**
 * Show a short loading or readiness message below the canvas.
 * @param {string} text Message to display.
 * @returns {void}
 */
function setStatus(text) {
  statusEl.textContent = text;
}

/**
 * Match the camera and both renderers to the canvas, which shares the
 * window with the test bench panel.
 * OutlineEffect maintains its own size, separate from WebGLRenderer.
 * Neither may write an inline CSS size: the stylesheet sizes the canvas,
 * in the page and in the pop-out window alike.
 * @returns {void}
 */
function resize() {
  const width = Math.max(1, canvas.clientWidth);
  const height = Math.max(1, canvas.clientHeight);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height, false);
  outline.setSize(width, height, false);
}

const PANEL_WIDTH_KEY = "yidhari.panelWidth";
const PANEL_MIN = 280;
const PANEL_STAGE_MIN = 280;

/**
 * Drag the divider between the portrait and the settings panel.
 * Width is a CSS variable on the wide layout; below 720px the same
 * control sets the panel's row height. The canvas ResizeObserver
 * already follows either change.
 * The divider may be in the pop-out window, so sizes and layout come from
 * whichever window holds it now.
 * @returns {{ refresh(): void }} Re-apply the saved size, e.g. after moving windows.
 */
function installPanelResizer() {
  const handle = document.querySelector("#panel-resizer");
  const panel = document.querySelector("#panel");
  if (!(handle instanceof HTMLElement) || !(panel instanceof HTMLElement)) return { refresh() {} };

  const view = () => handle.ownerDocument.defaultView;
  const body = () => handle.ownerDocument.body;
  const STACKED = "(max-width: 720px)";
  const stacked = () => view().matchMedia(STACKED).matches;

  const syncOrientation = () => {
    handle.setAttribute("aria-orientation", stacked() ? "horizontal" : "vertical");
  };

  const limits = () => {
    if (stacked()) {
      const max = Math.max(160, view().innerHeight - PANEL_STAGE_MIN - 6);
      return { min: 160, max };
    }
    const max = Math.max(PANEL_MIN, view().innerWidth - PANEL_STAGE_MIN - 6);
    return { min: PANEL_MIN, max };
  };

  const apply = (size) => {
    const { min, max } = limits();
    const next = Math.round(Math.min(max, Math.max(min, size)));
    if (stacked()) {
      body().style.gridTemplateRows = `minmax(0, 1fr) 6px ${next}px`;
      body().style.removeProperty("--panel-width");
    } else {
      body().style.removeProperty("grid-template-rows");
      body().style.setProperty("--panel-width", `${next}px`);
    }
    handle.setAttribute("aria-valuenow", String(next));
    handle.setAttribute("aria-valuemin", String(min));
    handle.setAttribute("aria-valuemax", String(max));
    syncOrientation();
    return next;
  };

  syncOrientation();

  // The size the user chose. A small window (such as the pop-out) clamps
  // what is shown, but must not overwrite this choice.
  /** @type {number | null} */
  let preferred = null;

  try {
    const saved = Number(localStorage.getItem(PANEL_WIDTH_KEY));
    if (Number.isFinite(saved) && saved > 0) {
      preferred = saved;
      apply(saved);
    }
  } catch {
    // Storage can be blocked; the CSS default width still applies.
  }

  const persist = (size) => {
    preferred = size;
    try {
      localStorage.setItem(PANEL_WIDTH_KEY, String(size));
    } catch {
      // Remembering the width is a convenience, not required to resize.
    }
  };

  /** @param {number} client */
  const sizeFromPointer = (client) => stacked()
    ? view().innerHeight - client - handle.offsetHeight / 2
    : view().innerWidth - client - handle.offsetWidth / 2;

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    body().classList.add("panel-resizing");
    const move = (ev) => {
      apply(sizeFromPointer(stacked() ? ev.clientY : ev.clientX));
    };
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      body().classList.remove("panel-resizing");
      persist(Number(handle.getAttribute("aria-valuenow")));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  });

  handle.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 48 : 16;
    const box = panel.getBoundingClientRect();
    const current = stacked() ? box.height : box.width;
    // Toward the stage grows the panel; toward the outer edge shrinks it.
    const grow = stacked() ? event.key === "ArrowUp" : event.key === "ArrowLeft";
    const shrink = stacked() ? event.key === "ArrowDown" : event.key === "ArrowRight";
    if (grow || shrink) {
      event.preventDefault();
      persist(apply(current + (grow ? step : -step)));
    } else if (event.key === "Home") {
      event.preventDefault();
      persist(apply(stacked() ? limits().max : limits().min));
    } else if (event.key === "End") {
      event.preventDefault();
      persist(apply(stacked() ? limits().min : limits().max));
    }
  });

  const refresh = () => {
    if (preferred !== null) apply(preferred);
    else syncOrientation();
  };
  // The main window's own changes; onPopOut() wires the floating window's.
  window.matchMedia(STACKED).addEventListener("change", refresh);
  window.addEventListener("resize", refresh);
  return { refresh };
}

const CHAT_HEIGHT_KEY = "yidhari.chatHeight";
const CHAT_FLOAT_KEY = "yidhari.chatFloat";
const CHAT_MIN_HEIGHT = 96;

/**
 * Let the side chat grow from its bottom edge, and float over the portrait.
 * Height and float position are remembered in this browser.
 * @returns {void}
 */
function installChatBox() {
  const box = document.querySelector("#chat-box");
  const log = document.querySelector("#chat-log");
  const resizer = document.querySelector("#chat-resizer");
  const drag = document.querySelector("#chat-drag");
  const floatButton = document.querySelector("#chat-float");
  if (!(box instanceof HTMLElement) || !(log instanceof HTMLElement) ||
      !(resizer instanceof HTMLElement) || !(drag instanceof HTMLElement) ||
      !(floatButton instanceof HTMLButtonElement)) return;

  // The chat box may be in the pop-out window; measure the window it is in.
  const view = () => box.ownerDocument.defaultView;
  const body = () => box.ownerDocument.body;

  const heightLimits = () => {
    const floating = box.classList.contains("floating");
    const max = floating
      ? Math.max(CHAT_MIN_HEIGHT, view().innerHeight - 48)
      : Math.max(CHAT_MIN_HEIGHT, view().innerHeight - 220);
    return { min: CHAT_MIN_HEIGHT, max };
  };

  const applyHeight = (size) => {
    const { min, max } = heightLimits();
    const next = Math.round(Math.min(max, Math.max(min, size)));
    box.style.setProperty("--chat-height", `${next}px`);
    resizer.setAttribute("aria-valuenow", String(next));
    resizer.setAttribute("aria-valuemin", String(min));
    resizer.setAttribute("aria-valuemax", String(max));
    return next;
  };

  const remember = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Remembering the chat layout is a convenience.
    }
  };

  try {
    const savedHeight = Number(localStorage.getItem(CHAT_HEIGHT_KEY));
    if (Number.isFinite(savedHeight) && savedHeight > 0) applyHeight(savedHeight);
  } catch {
    // Storage can be blocked; the CSS default height still applies.
  }

  resizer.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    resizer.setPointerCapture(event.pointerId);
    const originY = event.clientY;
    const origin = log.getBoundingClientRect().height;
    body().classList.add("chat-resizing");
    const move = (ev) => applyHeight(origin + ev.clientY - originY);
    const stop = () => {
      resizer.removeEventListener("pointermove", move);
      resizer.removeEventListener("pointerup", stop);
      resizer.removeEventListener("pointercancel", stop);
      body().classList.remove("chat-resizing");
      remember(CHAT_HEIGHT_KEY, resizer.getAttribute("aria-valuenow") ?? "");
    };
    resizer.addEventListener("pointermove", move);
    resizer.addEventListener("pointerup", stop);
    resizer.addEventListener("pointercancel", stop);
  });

  resizer.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 48 : 16;
    const current = log.getBoundingClientRect().height;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      remember(CHAT_HEIGHT_KEY, String(applyHeight(current + step)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      remember(CHAT_HEIGHT_KEY, String(applyHeight(current - step)));
    }
  });

  const placeFloating = (x, y) => {
    const width = box.offsetWidth;
    const height = box.offsetHeight;
    const nextX = Math.round(Math.min(view().innerWidth - width - 8, Math.max(8, x)));
    const nextY = Math.round(Math.min(view().innerHeight - height - 8, Math.max(8, y)));
    box.style.left = `${nextX}px`;
    box.style.top = `${nextY}px`;
    return { x: nextX, y: nextY };
  };

  const setFloating = (floating, point) => {
    box.classList.toggle("floating", floating);
    floatButton.setAttribute("aria-pressed", String(floating));
    floatButton.textContent = floating ? "Dock" : "Float";
    drag.hidden = !floating;
    if (floating) {
      const start = point ?? { x: 24, y: 72 };
      const placed = placeFloating(start.x, start.y);
      remember(CHAT_FLOAT_KEY, JSON.stringify({ floating: true, ...placed }));
    } else {
      box.style.removeProperty("left");
      box.style.removeProperty("top");
      remember(CHAT_FLOAT_KEY, JSON.stringify({ floating: false }));
    }
    applyHeight(log.getBoundingClientRect().height);
  };

  try {
    const saved = JSON.parse(localStorage.getItem(CHAT_FLOAT_KEY) ?? "null");
    if (saved?.floating === true) {
      setFloating(true, {
        x: Number(saved.x) || 24,
        y: Number(saved.y) || 72,
      });
    }
  } catch {
    // A bad saved position just leaves the chat docked.
  }

  floatButton.addEventListener("click", () => {
    const floating = !box.classList.contains("floating");
    setFloating(floating, floating ? { x: 24, y: 72 } : undefined);
  });

  drag.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !box.classList.contains("floating")) return;
    event.preventDefault();
    drag.setPointerCapture(event.pointerId);
    const originX = event.clientX - box.getBoundingClientRect().left;
    const originY = event.clientY - box.getBoundingClientRect().top;
    body().classList.add("chat-dragging");
    const move = (ev) => placeFloating(ev.clientX - originX, ev.clientY - originY);
    const stop = (ev) => {
      drag.removeEventListener("pointermove", move);
      drag.removeEventListener("pointerup", stop);
      drag.removeEventListener("pointercancel", stop);
      body().classList.remove("chat-dragging");
      const placed = placeFloating(ev.clientX - originX, ev.clientY - originY);
      remember(CHAT_FLOAT_KEY, JSON.stringify({ floating: true, ...placed }));
    };
    drag.addEventListener("pointermove", move);
    drag.addEventListener("pointerup", stop);
    drag.addEventListener("pointercancel", stop);
  });
}

/**
 * Find a named PMX bone and return its current world-space position.
 * @param {THREE.SkinnedMesh} object Loaded PMX mesh.
 * @param {string} name Bone name in the PMX rig.
 * @returns {THREE.Vector3 | null} Bone position, or null if absent.
 */
function boneWorld(object, name) {
  const bone = object.skeleton?.getBoneByName(name);
  if (!bone) {
    return null;
  }
  bone.updateWorldMatrix(true, false);
  return bone.getWorldPosition(new THREE.Vector3());
}

/**
 * Plant the PMX on y=0 and frame a bust portrait around its head.
 * The bust distance of 13 PMX units includes the face and shoulders.
 * @param {THREE.SkinnedMesh} object Loaded PMX mesh.
 * @returns {void}
 */
function frameModel(object) {
  object.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(object);
  object.position.y -= box.min.y;
  object.updateMatrixWorld(true);

  const head = boneWorld(object, "頭");
  headTarget = head
    ? new THREE.Vector3(head.x, head.y, head.z)
    : new THREE.Vector3(0, 15.0, 0);
  camera.near = 0.05;
  camera.far = 400;
  camera.updateProjectionMatrix();
  controls.minDistance = 2;
  controls.maxDistance = 80;
  frameCamera("bust");
  floor.scale.setScalar(Math.max(18, (head ? head.y : 22) * 0.9));
}

/**
 * Point the camera straight at the head from a preset distance.
 * The head bone sits near the jaw, so the face framing aims slightly higher.
 * @param {"face" | "bust"} framing Preset from FRAMING.
 * @returns {void}
 */
function frameCamera(framing) {
  if (!headTarget) {
    return;
  }
  const lookAt = headTarget.clone();
  if (framing === "face") {
    lookAt.y += headTarget.y * 0.02;
  }
  controls.target.copy(lookAt);
  camera.position.set(lookAt.x, lookAt.y, lookAt.z + FRAMING[framing]);
  controls.update();
}

for (const [framing, button] of Object.entries(frameButtons)) {
  button.addEventListener("click", () => frameCamera(framing));
}

const parentDown = new THREE.Vector3();
const parentQuat = new THREE.Quaternion();

/**
 * Rotate a bone so its first child points along a world-space direction.
 * Used to lower the arms without playing a VMD animation.
 * @param {THREE.Bone} bone Bone to rotate.
 * @param {THREE.Vector3} worldTarget Desired direction in world space.
 * @returns {void}
 */
function hangBone(bone, worldTarget) {
  const child = bone.children[0];
  if (!child) {
    return;
  }
  bone.parent?.updateWorldMatrix(true, false);
  parentDown.copy(worldTarget).normalize();
  if (bone.parent) {
    bone.parent.getWorldQuaternion(parentQuat).invert();
    parentDown.applyQuaternion(parentQuat);
  }
  bone.quaternion.setFromUnitVectors(child.position.clone().normalize(), parentDown);
}

/** The arm and hand bones the rest pose sets, as restArms() lowered them (#199). */
const ARM_REST_BONE = /^(?:右|左)(?:腕$|ひじ$|手首$|(?:親指|人指|中指|薬指|小指)[０１２３]$)/;
/** @type {Map<THREE.Bone, THREE.Quaternion>} */
let loweredArms = new Map();

/**
 * Lower both upper arms from the T-pose, then relax the elbows, wrists and
 * fingers (#199, see docs/rest-pose.md).
 * The target directions point mostly down, slightly outward and forward.
 * @param {THREE.SkinnedMesh} object Loaded PMX mesh.
 * @returns {void}
 */
function restArms(object) {
  object.updateMatrixWorld(true);
  const left = object.skeleton?.getBoneByName("左腕");
  const right = object.skeleton?.getBoneByName("右腕");
  if (left) {
    hangBone(left, new THREE.Vector3(0.28, -1, 0.16));
  }
  if (right) {
    hangBone(right, new THREE.Vector3(-0.28, -1, 0.16));
  }
  object.updateMatrixWorld(true);
  loweredArms = new Map((object.skeleton?.bones ?? []).filter((bone) => ARM_REST_BONE.test(bone.name))
    .map((bone) => [bone, bone.quaternion.clone()]));
  relaxArms(object, REST_POSES[restPose].sizes);
}

/**
 * Preview other rest sizes (#199): put the lowered arms back, relax them with
 * `sizes`, and rebuild the layers that cache the arms' rest on top of it.
 * @param {object} [sizes] Radians, as RELAXED_REST; defaults to the chosen idle pose.
 * @returns {void}
 */
function previewRest(sizes = REST_POSES[restPose].sizes) {
  if (!mesh) return;
  for (const [bone, rest] of loweredArms) bone.quaternion.copy(rest);
  relaxArms(mesh, sizes);
  setupThinkingPose(mesh);
  setupArmDrift(mesh);
}

/**
 * Schedule the next idle blink after a short random delay.
 * Uses the same monotonic clock as the animation loop.
 * @param {number} now Current performance time in seconds.
 * @returns {void}
 */
function scheduleBlink(now) {
  // Sleepy blinks (#71) come further apart and close and open more slowly.
  const { interval, duration } = idle.blinkScale;
  blink = {
    start: now + (2.2 + Math.random() * 3.4) * interval,
    close: 0.07 * duration,
    hold: 0.05 * duration,
    open: 0.11 * duration,
  };
}

/**
 * Advance the idle-state timer (#71) and apply its moods.
 * Speech, thinking, an open ask, a streaming reply or a morph audition block it.
 * The mood preview loop that starts on load does not: turning sleepy stops it.
 * @param {{ real: number, eased: number }} delta Real (uncapped) and eased (capped) frame seconds.
 * @returns {void}
 */
function updateIdle(delta) {
  if (!expressions) return;
  idle.setBlocked(idleBlocked({
    speaking: !speechIdle(),
    chatResponding,
    askOpen,
    previewing: Boolean(audition?.sweeping || globalThis.__yidhariHold),
    mood: expressions.activeExpression,
    looping: expressions.looping,
  }));
  for (const action of idle.update(delta.real)) {
    if (action.type === "mood") {
      applyMood(action.name, action.weight);
      idleMood = action.name;
      continue;
    }
    // Rest only if her face still shows the idle mood and nothing is speaking.
    if (idleMood && expressions.activeExpression === idleMood && speechIdle()) {
      applyMood(liveSpeech.restMood.name, liveSpeech.restMood.weight);
    }
    idleMood = null;
  }
  refreshActionPlay();
  // A held pose lets previews and comparison grids show one motion on demand.
  idlePose = globalThis.__yidhariIdlePose
    ? { glance: null, tilt: 0, chest: 0, shoulders: 0, shoulderLeft: 0, shoulderRight: 0, back: 0, headPitch: 0, yawn: 0, yawnHand: 0, squint: 0, winkLeft: 0, winkRight: 0, mouthLift: 0, surprise: 0,
      shiver: 0, shiverWave: 0, smile: 0, browRaise: 0, hum: 0, bobPitch: 0, bobRoll: 0, lean: 0, shy: 0, exhale: 0,
      armDrift: 0, ...Object.fromEntries(ARM_CHANNELS.map((key) => [key, 0])),
      ...globalThis.__yidhariIdlePose }
    : idleMotion.update(delta.eased, idle.state, idle.stateTime, idle.timing.sleepActionEvery);
  gaze.setIdle(idlePose.glance);
  if (idle.state !== shownIdleState) {
    shownIdleState = idle.state;
    idleStatus.textContent = `Idle state: ${IDLE_STATE_LABELS[idle.state]}`;
  }
}

/**
 * Calculate the blink morph weight, scheduling another blink after reopening.
 * A weight of 0 is open; 1 is fully closed.
 * @param {number} now Current performance time in seconds.
 * @returns {number} Blink morph weight between 0 and 1.
 */
function blinkWeightAt(now) {
  if (!blink || now < blink.start) {
    return 0;
  }
  const t = now - blink.start;
  if (t < blink.close) {
    return t / blink.close;
  }
  if (t < blink.close + blink.hold) {
    return 1;
  }
  const opening = t - blink.close - blink.hold;
  if (opening < blink.open) {
    return 1 - opening / blink.open;
  }
  scheduleBlink(now);
  return 0;
}

/**
 * Combine the idle blink with what the mood and winks already wrote this frame.
 * A mood's own blink weight survives, and closed eyes do not blink on top.
 * @param {number} now Current performance time in seconds.
 * @returns {void}
 */
function updateBlink(now) {
  if (blinkIndex < 0 || !mesh) {
    return;
  }
  const weight = blinkToggle.checked ? blinkWeightAt(now) : 0;
  const influences = mesh.morphTargetInfluences;
  influences[blinkIndex] = composeBlink(influences[blinkIndex], weight, eyeClosure(mesh));
}

/**
 * Ease each wink morph toward its target. Winks are an independent channel,
 * like the blink: they layer on top of the mood morphs instead of replacing
 * them, so a wink survives the 3-second expression loop.
 * @param {number} delta Seconds elapsed since the previous frame.
 * @returns {void}
 */
function updateWinks(delta) {
  if (!mesh) {
    return;
  }
  for (const wink of Object.values(winks)) {
    if (wink.index < 0) {
      continue;
    }
    wink.spring.step(wink.target, delta, TIMING.wink);
    // Raise, never lower: a held pose's wink (#49) is written before this channel.
    mesh.morphTargetInfluences[wink.index] = Math.max(mesh.morphTargetInfluences[wink.index], wink.spring.clamp(0, 1));
  }
}

/**
 * Reflect each wink channel's target in its preview button.
 * @returns {void}
 */
function updateWinkButtons() {
  for (const button of winkButtons) {
    button.setAttribute("aria-pressed", String(winks[button.dataset.wink].target > 0));
  }
}

/**
 * Toggle one wink channel on or off from its preview button.
 * @param {MouseEvent} event Click event from a wink button.
 * @returns {void}
 */
function toggleWink(event) {
  const wink = winks[event.currentTarget.dataset.wink];
  if (!wink || wink.index < 0) {
    return;
  }
  wink.target = wink.target > 0 ? 0 : 1;
  updateWinkButtons();
}

for (const button of winkButtons) {
  button.addEventListener("click", toggleWink);
}

/**
 * Reflect the controller's active mood in the preview buttons.
 * @returns {void}
 */
function updateExpressionButtons() {
  for (const button of expressionButtons) {
    button.setAttribute("aria-pressed", String(
      expressions?.activeExpression === button.dataset.expression,
    ));
  }
  editPresetButton.disabled = !expressions || expressions.activeExpression === "neutral";
}

/**
 * Reflect the controller's loop state in the loop toggle button.
 * @returns {void}
 */
function updateLoopButton() {
  loopButton.setAttribute("aria-pressed", String(expressions?.looping ?? false));
  loopButton.textContent = expressions?.looping ? "⏸ loop" : "▶ loop";
}

/**
 * Start or stop the expression loop from its toggle button.
 * @returns {void}
 */
function toggleLoop() {
  if (!expressions) {
    return;
  }
  if (expressions.looping) {
    expressions.stopLoop();
  } else {
    audition?.stopSweep();
    expressions.startLoop(3, Number(intensityInput.value));
  }
  updateLoopButton();
}

loopButton.addEventListener("click", toggleLoop);

/**
 * Toggle the clicked mood preview through the shared expression controller.
 * Stops a morph sweep, but keeps manual sliders so they can layer on the mood.
 * @param {MouseEvent} event Click event from a preview button.
 * @returns {void}
 */
function toggleExpression(event) {
  if (!expressions) {
    return;
  }
  const name = event.currentTarget.dataset.expression;
  const next = expressions.activeExpression === name ? "neutral" : name;
  if (expressions.setExpression(next, Number(intensityInput.value))) {
    syncThinkingState();
    audition?.stopSweep();
    updateExpressionButtons();
  }
}

for (const button of expressionButtons) {
  button.addEventListener("click", toggleExpression);
}

/**
 * Rescale the active mood, or the loop, to the intensity slider.
 * @returns {void}
 */
function changeIntensity() {
  const weight = Number(intensityInput.value);
  intensityOutput.value = weight.toFixed(2);
  expressions?.setIntensity(weight);
  syncThinkingState();
}

intensityInput.addEventListener("input", changeIntensity);

/**
 * Copy the active mood, at the current intensity, into the manual sliders and
 * clear the mood so the combination can be tuned morph by morph.
 * @returns {void}
 */
function editPresetInSliders() {
  if (!expressions || !audition || expressions.activeExpression === "neutral") {
    return;
  }
  const intensity = Number(intensityInput.value);
  const morphs = {};
  for (const [morph, weight] of Object.entries(EXPRESSION_CATALOG[expressions.activeExpression].morphs)) {
    morphs[morph] = weight * intensity;
  }
  audition.clear();
  audition.setWeights(morphs);
  clearToBareMesh();
  syncThinkingState();
}

/**
 * Clear the mood and rest on the bare mesh, so slider weights show on their own
 * instead of on top of the resting face (#99). Not saved: a reload restores it.
 * @returns {void}
 */
function clearToBareMesh() {
  expressions.setExpression("neutral");
  if (expressions.restingFace !== null && expressions.setRestingFace(null)) {
    restingFaceToggle.checked = false;
  }
}

editPresetButton.addEventListener("click", editPresetInSliders);

/**
 * Play or stop the saved speech sample. The mood stays as selected, but the
 * loop and sweep stop so the comparison is fixed for the whole sentence.
 * @returns {Promise<void>}
 */
async function toggleSpeech() {
  if (!speech) {
    return;
  }
  if (speech.playing) {
    stopSpeech("Stopped.");
    return;
  }
  expressions.stopLoop();
  audition.stopSweep();
  globalThis.__yidhariHold = null;
  const run = liveRun;
  taps.cancel();
  sampleStarting = true;
  syncReplayControls();
  speechButton.disabled = true;
  speechStatus.textContent = "Loading sample…";
  try {
    speechClip ??= speech.load(SPEECH_SAMPLE.audio, SPEECH_SAMPLE.track);
    const clip = await speechClip;
    if (run !== liveRun || !await speech.play(clip) || run !== liveRun) return;
    speechButton.textContent = "■ Stop";
    speechStatus.textContent = `Speaking in ${expressions.activeExpression}: ${clip.transcript ?? ""}`;
  } catch (error) {
    speechClip = null;
    console.error(error);
    speechStatus.textContent = error instanceof Error ? error.message : "Could not play the sample.";
  } finally {
    sampleStarting = false;
    speechButton.disabled = false;
    syncReplayControls();
  }
}

speechButton.addEventListener("click", toggleSpeech);

/** Replay never contacts the bridge, changes chat history, or answers a pending ask. */
function replayLastSpeech() {
  if (replayButton.disabled || lastSpeech.entries.length === 0) return;
  taps.cancel();
  replayStarting = true;
  syncReplayControls();
  expressions.stopLoop();
  audition.stopSweep();
  globalThis.__yidhariHold = null;
  speechQueue.push(...replayQueueItems(lastSpeech.entries));
  liveSpeech.clipQueued();
  liveSpeech.responseFinished();
  replayStarting = false;
  playNextSpeech();
}

replayButton.addEventListener("click", replayLastSpeech);

/**
 * Replay one chat bubble's turn from disk (#152). Like replayLastSpeech it never
 * contacts the bridge, changes chat history, or answers a pending ask. Clips are
 * loaded now and dropped after playback, so memory holds only this turn.
 * @param {string} turn Validated turn ID from the chat log.
 * @returns {Promise<void>}
 */
async function replayTurn(turn) {
  if (!speech || chatResponding || !speechIdle()) return;
  const run = liveRun;
  taps.cancel();
  replayStarting = true;
  syncReplayControls();
  speechStatus.textContent = "Loading replay…";
  try {
    const { status, clips } = await fetchTurn(turn, { catalog: EXPRESSION_CATALOG });
    if (status === "gone") {
      bridgeControls?.turnGone(turn);
      speechStatus.textContent = "That message is too old to replay.";
      return;
    }
    if (status === "empty") {
      bridgeControls?.turnEmpty(turn);
      speechStatus.textContent = "That message has no audio to replay.";
      return;
    }
    // Live speech or a new reply took the lane while the manifest loaded.
    if (run !== liveRun || chatResponding || speech.playing || speechStarting || speechQueue.length > 0) {
      speechStatus.textContent = "";
      return;
    }
    expressions.stopLoop();
    audition.stopSweep();
    globalThis.__yidhariHold = null;
    for (const item of clips) {
      const clip = speech.load(turnFile(turn, `${item.id}.wav`), turnFile(turn, `${item.id}.visemes.json`));
      clip.catch(() => {}); // Reported when its turn comes.
      speechQueue.push({ clip, expression: item.expression, weight: item.weight, text: item.text, replay: true,
        ...(item.action ? { action: item.action, actionWord: item.actionWord } : {}) });
    }
    liveSpeech.clipQueued();
    liveSpeech.responseFinished();
  } catch (error) {
    console.error(error);
    speechStatus.textContent = "Could not load that replay.";
    return;
  } finally {
    replayStarting = false;
    syncReplayControls();
  }
  playNextSpeech();
}

/**
 * #352: live talk ignores the microphone while she speaks or a reply streams,
 * so she never hears or wakes herself. Called on every speech change below and
 * once per frame as a backstop; it only tells the page when the answer changes.
 */
let liveTalkMuted = false;
function syncLiveTalkMute() {
  const muted = chatResponding || !speechIdle();
  if (muted === liveTalkMuted) return;
  liveTalkMuted = muted;
  bridgeControls?.setSpeaking(muted);
}

/** Keep replay out of the shared speech lane while playback or a chat reply is busy. */
function syncReplayControls() {
  syncLiveTalkMute();
  const retained = lastSpeech.entries.length > 0;
  replayButton.disabled = !speech || !retained || chatResponding || !speechIdle();
  bridgeControls?.setReplayEnabled(Boolean(speech) && !chatResponding && speechIdle());
  replayStatus.textContent = retained
    ? (replayButton.disabled
      ? "Replay available when speech is idle."
      : (lastSpeech.partial
        ? "Replay keeps the start of the last turn. The rest was too long."
        : "Replay the last spoken turn, from the beginning."))
    : (lastSpeech.expired ? "The latest turn was too long to keep for replay." : "No speech to replay yet.");
}

/**
 * Stop the current clip, drop queued live clips, and reset the speech controls.
 * @param {string} message Status to show.
 * @returns {void}
 */
function stopSpeech(message) {
  taps.cancel();
  if (pokePlaying) {
    pokePlaying = false;
    idleMotion.stop();
    applyMood(liveSpeech.restMood.name, liveSpeech.restMood.weight);
  }
  utterances.cancelAll();
  playingUtterance = null;
  liveRun += 1;
  playingReplay = false;
  speechQueue.length = 0;
  fillerSpeech.reset();
  speech?.stop();
  certaintyTell.speechEnded();
  speechButton.textContent = "▶ Play sample";
  speechStatus.textContent = message;
  syncReplayControls();
}

/** Keep the thinking gesture and bubble on the same path for previews and bridge moods. */
function syncThinkingState() {
  const active = expressions?.activeExpression === "thinking" && Number(intensityInput.value) > 0;
  thinkingPose.setActive(active);
  thinkingBubble.hidden = !active;
}

/**
 * Apply a mood from the bridge and mirror it in the intensity controls.
 * @param {string} name Catalog expression.
 * @param {number} weight Intensity from 0 to 1.
 * @returns {void}
 */
function applyMood(name, weight) {
  if (!expressions.setExpression(name, weight)) console.warn("Unavailable expression", name);
  intensityInput.value = String(weight);
  intensityOutput.value = weight.toFixed(2);
  syncThinkingState();
}

/**
 * Queue a live clip announced by the bridge. Loading starts now so decoding
 * overlaps the clip before it; the mood changes when this clip starts.
 * @param {{ id: string, expression: string, weight: number, text: string, turn?: string }} event Validated speak event.
 * @returns {void}
 */
function enqueueSpeech({ id, expression, weight, text, action, actionWord, turn: diskTurn, utterance }) {
  // #340 review: a clip still in flight for an utterance stopped in this page is dropped before loading.
  if (!utterances.accepts(utterance)) return;
  taps.cancel();
  if (pokePlaying) stopSpeech("");
  const kept = dropQueuedReplay(speechQueue);
  speechQueue.length = 0;
  speechQueue.push(...kept);
  const interruptReplay = playingReplay;
  playingReplay = false;
  liveSpeech.clipQueued();
  const fillerId = fillerSpeech.takeForAnswer();
  if (fillerId !== null) {
    const filler = speech.load(`${FILLER_DIR}${fillerId}.wav`, `${FILLER_DIR}${fillerId}.visemes.json`);
    filler.catch(() => {}); // Reported when its turn comes.
    speechQueue.push({ clip: filler, expression: "thinking", weight: 0.6, text: "Hmm…", filler: true });
  }
  const clip = diskTurn
    ? speech.load(turnFile(diskTurn, `${id}.wav`), turnFile(diskTurn, `${id}.visemes.json`))
    : speech.load(`${LIVE_CLIP_DIR}${id}.wav`, `${LIVE_CLIP_DIR}${id}.visemes.json`);
  clip.catch(() => {}); // Reported when its turn comes.
  utterances.clipQueued(utterance);
  speechQueue.push({ clip, expression, weight, text, turn: speechTurn, confidence: speechConfidence, ...(action ? { action, actionWord } : {}),
    ...(utterance ? { utterance } : {}) });
  if (interruptReplay) speech.stop();
  if (interruptReplay || (!speech.playing && !speechStarting)) playNextSpeech();
  syncReplayControls();
}

/**
 * Start the next playable queued clip. A failed clip is skipped, not fatal.
 * @returns {Promise<void>}
 */
async function playNextSpeech() {
  speechStarting = true;
  syncReplayControls();
  let run = liveRun;
  while (speechQueue.length > 0) {
    const next = speechQueue.shift();
    startingMood = next.weight > 0 ? next.expression : null;
    try {
      const clip = await next.clip;
      if (run !== liveRun) {
        // A new response or a stop arrived while loading; serve the current queue.
        run = liveRun;
        continue;
      }
      applyMood(next.expression, next.weight);
      startingMood = null;
      const started = await speech.play(clip);
      if (run !== liveRun) {
        run = liveRun;
        continue;
      }
      if (!started) {
        // Cancelled during setup without a new run: count it, or the utterance never ends (#340 review).
        utterances.clipSkipped(next.utterance);
        continue;
      }
      playingUtterance = next.utterance ?? null;
      utterances.clipStarted(next.utterance);
      // #327: before the clip's own action, so a tag at the first word wins.
      certaintyTell.clipStarted(next);
      // #269: the clip's action starts with its word, on replays too. A
      // mid-sentence word waits (review of #271), unless the clip ends first.
      clipSerial += 1;
      if (next.action) {
        const delay = actionDelay(next.text, next.actionWord, clip.buffer.duration);
        if (delay === 0) playSpokenAction(next.action, "speech");
        else {
          const serial = clipSerial;
          setTimeout(() => {
            if (serial === clipSerial && speech.playing) playSpokenAction(next.action, "speech");
          }, delay * 1000);
        }
      }
      if (!next.filler && !next.replay) lastSpeech.remember({ ...next, clip, turn: next.turn });
      playingReplay = Boolean(next.replay);
      speechButton.textContent = "■ Stop";
      speechStatus.textContent = `${next.replay ? "Replaying" : "Speaking"} (${next.expression}): ${next.text}`;
      break;
    } catch (error) {
      console.error(error);
      utterances.clipSkipped(next.utterance);
      speechStatus.textContent = "Skipped a clip that could not be played.";
    }
  }
  speechStarting = false;
  startingMood = null;
  syncReplayControls();
  if (!speech.playing) {
    // The last queued clip could not be played; the response may still be over.
    certaintyTell.speechEnded(); // #338 review: or a failed last clip leaves the tell on
    relaxAfterSpeech();
  }
}

/** @returns {string | null} The mood the next clip starts, starting or queued, or null (#287). */
function nextClipMood() {
  if (startingMood) return startingMood;
  const next = speechQueue[0];
  return next && next.weight > 0 ? next.expression : null;
}

/** @returns {boolean} Whether no clip is playing, loading or queued. */
function speechIdle() {
  return !speech?.playing && !speechStarting && !sampleStarting && !replayStarting && speechQueue.length === 0;
}

/**
 * Return the face to neutral once a live spoken response has fully finished.
 * Re-checks after the delay, so a new response or clip cancels the relax.
 * @returns {void}
 */
function relaxAfterSpeech() {
  if (!liveSpeech.shouldRelax(speechIdle())) {
    return;
  }
  const run = liveRun;
  setTimeout(() => {
    if (run === liveRun && liveSpeech.shouldRelax(speechIdle())) {
      liveSpeech.relaxed();
      applyMood(liveSpeech.restMood.name, liveSpeech.restMood.weight);
    }
  }, RELAX_DELAY_MS);
}

/**
 * List which mood presets and independent channels drive each morph,
 * so overlaps are visible next to the audition sliders.
 * @returns {Map<string, string[]>} Users by PMX morph name.
 */
function buildMorphUsage() {
  const usage = new Map();
  const add = (morph, user) => usage.set(morph, [...(usage.get(morph) ?? []), user]);
  for (const [name, definition] of Object.entries(EXPRESSION_CATALOG)) {
    for (const morph of Object.keys(definition.morphs)) {
      add(morph, name);
    }
  }
  add(BLINK_MORPH, "blink");
  for (const [side, morph] of Object.entries(WINK_MORPHS)) {
    add(morph, `wink-${side}`);
  }
  return usage;
}

/** Game shaders (#251–#254) once loaded: the materials and their per-frame inputs. */
let gooShaders = null;
/** Part switches and light controls (#254), kept so they apply when the shaders load. */
const gooParts = {};
let gooLight = { mode: "fixed", yaw: 0, pitch: 0 };

/**
 * Bind the Game shaders checkbox (#251). The baked Goo inputs load on first use;
 * a missing or mismatched bake, or a shader that fails to compile, falls back
 * to the MMD material and says why.
 * @param {THREE.SkinnedMesh} target Loaded PMX mesh.
 * @param {{ metadata: { vertexCount: number }, materials: { name: string }[] }} data Parsed PMX.
 * @returns {void}
 */
function bindGameShaders(target, data) {
  const textureLoader = new THREE.TextureLoader();
  const pmx = {
    vertexCount: data.metadata.vertexCount,
    materialNames: data.materials.map((m) => m.name),
    positionOf: (i) => data.vertices[i]?.position,
  };
  gooShadersToggle.disabled = false;
  const binding = bindGooShadersToggle(gooShadersToggle, gooShadersStatus, {
    load: async () => {
      const assets = await loadGooAssets(GOO_ASSETS_URL);
      const textures = await loadGooTextures(assets, {
        baseUrl: GOO_ASSETS_URL, loadTexture: (url) => textureLoader.loadAsync(url),
      });
      const goo = createGooMaterials(target, assets, { pmx, textures });
      const frameValues = createFrameUpdater({ mesh: target, scene: assets.scene });
      createOutlineHull(target, goo);
      goo.setParts(gooParts);
      gooShaders = { goo, frameValues };
      return goo;
    },
  });
  bindGooControls({ parts: gooPartToggles, light: gooLightControls, noseLine: document.querySelector("#goo-nose-line"),
    eyeShine: document.querySelector("#goo-eye-shine") }, {
    setParts(parts) {
      Object.assign(gooParts, parts);
      gooShaders?.goo.setParts(parts);
    },
    setLight(light) { gooLight = light; },
  });
  const previous = renderer.debug.onShaderError;
  renderer.debug.onShaderError = (gl, program, vertexShader, fragmentShader) => {
    const log = gl.getShaderInfoLog(fragmentShader) || gl.getShaderInfoLog(vertexShader) || "unknown error";
    console.error("Shader compile error:", log);
    // Only a Goo program turns the game shaders off; others keep their own handling.
    if ((gl.getShaderSource(fragmentShader) ?? "").includes("gooShade(")) binding.shaderFailed(log.trim().split("\n")[0]);
    else previous?.(gl, program, vertexShader, fragmentShader);
  };
}

/**
 * Add the loaded PMX to the scene and initialize its pose and face controls.
 * @param {THREE.SkinnedMesh} loaded Mesh supplied by MMDLoader.
 * @param {{ morphs: { name: string, englishName: string, panel: number }[] }} data Parsed PMX.
 * @returns {void}
 */
// Blender poses (#49): one play button per VPD. See docs/held-poses.md.
const POSES_URL = "/assets/poses/";
const POSE_HOLD_SECONDS = 4;
const heldPoseControls = document.querySelector("#held-pose-controls");
const heldPoseStatus = document.querySelector("#held-pose-status");
const heldPoseButtons = new Map();
let heldPose = null;
/** Who started the pose showing: "user" (a button), "url" (?pose=) or "idle". Idle never replaces the first two. */
let heldPoseSource = null;
let shownHeldPose = null;

/**
 * Fetch a pose and make it the one the held-pose layer plays.
 * @param {string} name
 * @returns {Promise<boolean>} Whether it loaded.
 */
async function loadHeldPose(name) {
  try {
    const response = await fetch(`${POSES_URL}${encodeURIComponent(name)}.vpd`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = new TextDecoder("shift_jis").decode(await response.arrayBuffer());
    // A moving pose's swing (#297), and how much the held pose drifts (#303).
    const { motion = null, drift = 1 } = await poseSettingsFor(name);
    const { bones, missing } = heldPose.load(name, readVpd(text), { motion, drift });
    heldPoseStatus.textContent = `${name}: ${bones} bones` + (motion ? ` · swings ${heldPose.motion?.swings.length ?? 0}` : "")
      + (missing.length ? ` · not on this model or pose: ${missing.join(", ")}` : "");
    return true;
  } catch (error) {
    heldPoseStatus.textContent = `${name}: ${error.message}`;
    return false;
  }
}

/**
 * Load the user's yawn pose (#270) with its fingers bent a little. Without
 * it, the yawn keeps the solved arm from yawn-rig.js.
 * @param {number} [bend] Radians per finger joint, for comparison grids.
 * @returns {Promise<boolean>} Whether the authored pose is in use.
 */
async function loadYawnPose(bend = YAWN_FINGER_BEND) {
  const pose = yawnPose;
  try {
    const response = await fetch(`${POSES_URL}${encodeURIComponent(YAWN_POSE)}.vpd`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = new TextDecoder("shift_jis").decode(await response.arrayBuffer());
    if (pose !== yawnPose) return false; // another model loaded meanwhile
    const bind = new Map([...pose.bind].map(([bone, { quaternion }]) => [bone, quaternion]));
    const { missing } = pose.load(YAWN_POSE, bendYawnFingers(mesh, bind, readVpd(text), bend));
    if (missing.length) console.warn(`Yawn pose: not on this model: ${missing.join(", ")}`);
    yawnPoseLoaded = true;
    yawnBones = [];
    return true;
  } catch (error) {
    console.warn(`Yawn pose ${YAWN_POSE}.vpd not used (${error.message}); the yawn keeps the solved arm.`);
    return false;
  }
}

/**
 * Play a pose once, or stop it if it is the one playing.
 * @param {string} name
 * @param {number} [seconds] How long to keep it; Infinity holds until clicked.
 * @param {"user" | "url" | "idle"} [source] Who started it.
 * @returns {Promise<void>}
 */
async function toggleHeldPose(name, seconds = POSE_HOLD_SECONDS, source = "user") {
  if (heldPose.playing && heldPose.name === name) {
    heldPose.stop();
    return;
  }
  if (heldPose.name !== name && !(await loadHeldPose(name))) return;
  heldPose.play(seconds);
  heldPoseSource = source;
}

/** Show which pose button is playing. Cheap enough to call every frame. */
function refreshHeldPoseButtons() {
  const playing = heldPose?.playing ? heldPose.name : null;
  if (playing === shownHeldPose) return;
  shownHeldPose = playing;
  for (const [name, button] of heldPoseButtons) button.setAttribute("aria-pressed", String(name === playing));
}

const poseActionBoxes = document.createElement("div");
poseActionBoxes.className = "pose-action-ticks";
document.querySelector("#actions").append(poseActionBoxes);
const poseUploadFile = document.querySelector("#pose-upload-file");
const poseUploadName = document.querySelector("#pose-upload-name");
const poseUploadButton = document.querySelector("#pose-upload-button");
let idlePoseAction = null;
/** Seconds for poses and the thinking pose to ease in or out: the Pose ease slider. */
let poseEaseSeconds = 1;
/** @returns {number} How long an idle pick of a pose lasts: ease in, hold, ease out. */
const poseActionSeconds = () => POSE_HOLD_SECONDS + 2 * poseEaseSeconds;

/** Tell IdleMotion which poses it may pick, from the ticks. */
function syncPoseActions() {
  const ticked = [...poseActionBoxes.querySelectorAll("input")].filter((box) => box.checked);
  idleMotion.setExternalActions(Object.fromEntries(ticked.map((box) => [box.dataset.heldPose, { share: 1, duration: poseActionSeconds() }])));
}

/** Play a pose when idle picks it (#49). Cheap enough to call every frame. */
function followIdlePoseAction() {
  const picked = idleMotion.externalPlaying;
  if (picked === idlePoseAction) return;
  idlePoseAction = picked;
  if (heldPose && idleMayPlay({ picked, playing: heldPose.playing, name: heldPose.name, startedBy: heldPoseSource })) {
    toggleHeldPose(picked, POSE_HOLD_SECONDS, "idle");
  }
}

/**
 * List the poses folder and rebuild a button and an idle tick per pose.
 * @returns {Promise<string[]>} The pose names.
 */
async function refreshPoseList() {
  let names = [];
  try {
    const response = await fetch(POSES_URL, { cache: "no-store" });
    if (response.ok) names = poseFileNames(await response.text());
  } catch {
    // No poses folder: no buttons.
  }
  heldPoseButtons.clear();
  poseSettingsCache.clear();
  shownHeldPose = undefined;
  heldPoseControls.replaceChildren(...names.map((name) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.heldPose = name;
    button.textContent = `🎞️ ${name}`;
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => toggleHeldPose(name));
    heldPoseButtons.set(name, button);
    return button;
  }));
  const ticks = poseActionTicks(names);
  poseActionBoxes.replaceChildren(...names.map((name) => {
    const row = document.createElement("label");
    row.className = "check";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.dataset.heldPose = name;
    box.checked = ticks[name];
    box.addEventListener("change", () => {
      savePoseActionTick(name, box.checked);
      syncPoseActions();
    });
    row.append(box, `🎞️ ${name}`);
    return row;
  }));
  syncPoseActions();
  return names;
}

/** Send the chosen VPD to serve.py, asking before replacing a pose of that name. */
async function uploadPose() {
  const file = poseUploadFile.files?.[0];
  const name = (poseUploadName.value || file?.name.replace(/\.vpd$/i, "") || "").trim();
  if (!file || !name) return;
  const send = (overwrite) => fetch(`/poses/${encodeURIComponent(name)}${overwrite ? "?overwrite=1" : ""}`, {
    method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file,
  });
  poseUploadButton.disabled = true;
  try {
    let response = await send(false);
    if (response.status === 409 && confirm(`Replace the pose "${name}"?`)) response = await send(true);
    if (response.status === 409) {
      heldPoseStatus.textContent = `${name}: kept the existing pose`;
      return;
    }
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `HTTP ${response.status}`);
    await refreshPoseList();
    if (heldPose.name === name) heldPose.name = null; // reload the new file on its next play
    heldPoseStatus.textContent = `${name}: uploaded · click its button to play it`;
    poseUploadFile.value = "";
    poseUploadName.value = "";
  } catch (error) {
    heldPoseStatus.textContent = `${name}: upload failed (${error.message})`;
  } finally {
    poseUploadButton.disabled = !poseUploadFile.files?.length;
  }
}

bindPoseEase(document.querySelector("#pose-ease"), document.querySelector("#pose-ease-value"), (seconds) => {
  poseEaseSeconds = seconds;
  thinkingPose.easeSeconds = seconds;
  if (heldPose) heldPose.easeSeconds = seconds;
  syncPoseActions();
});

/** Build the pose buttons and ticks, bind the upload, and honour ?pose=<name>. */
async function bindHeldPose() {
  poseUploadFile.addEventListener("change", () => {
    poseUploadButton.disabled = !poseUploadFile.files?.length;
    if (!poseUploadName.value && poseUploadFile.files?.[0]) poseUploadName.placeholder = poseUploadFile.files[0].name.replace(/\.vpd$/i, "");
  });
  poseUploadButton.addEventListener("click", uploadPose);
  const names = await refreshPoseList();
  heldPoseStatus.textContent = names.length ? "Ready: click a pose to play it" : `No poses in ${POSES_URL} yet: upload one`;
  const wanted = new URLSearchParams(location.search).get("pose");
  if (wanted && names.includes(wanted)) await toggleHeldPose(wanted, Infinity, "url");
  else if (wanted) heldPoseStatus.textContent = `${wanted}: no such pose in ${POSES_URL}`;
}

function onModelLoaded(loaded, data) {
  mesh = loaded;
  pokeMotion = new PokeMotion(mesh.skeleton);
  // Before restArms(): VPD rotations are measured from the bind pose (#49).
  heldPose = new HeldPose(mesh, {
    easeSeconds: poseEaseSeconds,
    morphPanels: Object.fromEntries(data.morphs.map((morph) => [morph.name, morph.panel])),
  });
  bindHeldPose();
  // Before restArms(), like heldPose: the yawn pose is measured from the bind pose too.
  yawnPose = new HeldPose(mesh);
  loadYawnPose();
  scene.add(mesh);
  frameModel(mesh);

  blinkIndex = mesh.morphTargetDictionary?.[BLINK_MORPH] ?? -1;
  for (const [side, morph] of Object.entries(WINK_MORPHS)) {
    winks[side].index = mesh.morphTargetDictionary?.[morph] ?? -1;
  }
  for (const button of winkButtons) {
    button.disabled = winks[button.dataset.wink].index < 0;
  }
  for (const control of [loopButton, editPresetButton, intensityInput, blinkToggle,
    swayToggle, swayButton, frameButtons.face, frameButtons.bust]) {
    control.disabled = false;
  }
  blinkToggle.disabled = blinkIndex < 0;
  expressions = new ExpressionController(mesh, EXPRESSION_CATALOG);
  bindRestingFaceToggle(expressions, restingFaceToggle);
  restingFaceToggle.disabled = !expressions.isAvailable("calm");
  seeThroughBrowsToggle.disabled = false;
  bindSeeThroughBrowsToggle(addSeeThroughBrows(mesh), seeThroughBrowsToggle);
  bindGameShaders(mesh, data);
  expressions.startLoop(3, Number(intensityInput.value));
  audition = new MorphAudition(mesh, buildMorphInventory(data, mesh));
  speech = new SpeechPlayer(mesh, SPEECH_SHAPES, voiceVolume);
  speech.onEnded = () => {
    pokePlaying = false;
    const ended = playingUtterance;
    playingUtterance = null;
    utterances.clipEnded(ended);
    playingReplay = false;
    if (speechQueue.length > 0) {
      playNextSpeech();
      return;
    }
    certaintyTell.speechEnded();
    speechButton.textContent = "▶ Play sample";
    speechStatus.textContent = "Finished.";
    syncReplayControls();
    relaxAfterSpeech();
  };
  speechButton.disabled = false;
  if (speech.missingMorphs.length > 0) {
    speechStatus.textContent = `Missing speech morphs: ${speech.missingMorphs.join(", ")}`;
  }
  // Local preview hook for the morph test bench. Not part of the mood API.
  globalThis.__yidhariPreview = {
    expressions,
    audition,
    speech,
    speak: enqueueSpeech,
    /** Open a turn as the bridge's turn event does, e.g. { confidence: "low" } (#327). */
    turn: (info) => bridgeTurn({ confidence: confidenceOf(info?.confidence) }),
    physics,
    tentacleWave,
    /** Simulate the bridge ending a response (end, error or disconnect). */
    finish() {
      liveSpeech.responseFinished();
      relaxAfterSpeech();
    },
    frameCamera,
    /** The loaded PMX mesh, for clearance checks in comparison grids (#236). */
    get mesh() { return mesh; },
    /** The held-pose layer, for swing comparison grids and clearance checks (#297). */
    get heldPose() { return heldPose; },
    /** Reapply the relaxed rest pose with other sizes for comparison grids (#199). */
    relax: previewRest,
    /**
     * Rebuild the thinking pose with other arm targets for comparison grids (#217).
     * @param {Partial<typeof import("./thinking-rig.js").THINKING_ARM>} [arm] No argument restores the defaults.
     * @returns {void}
     */
    thinkingArm(arm = {}) {
      if (!mesh) return;
      // Rebuild from the rest pose, not from the currently blended thinking pose.
      for (const { bone, rest } of thinkingBones) bone.quaternion.copy(rest);
      setupThinkingPose(mesh, arm);
    },
    /**
     * Reload the authored yawn pose with another finger bend for comparison grids (#270).
     * @param {number} [bend] Radians per finger joint; no argument restores the default.
     * @returns {Promise<boolean>}
     */
    yawnFingerBend(bend = YAWN_FINGER_BEND) {
      return loadYawnPose(bend);
    },
    /**
     * Rebuild the solved yawn arm (the fallback) with other targets for comparison grids (#270).
     * @param {Partial<typeof import("./yawn-rig.js").YAWN_ARM>} [arm] No argument restores the defaults.
     * @returns {void}
     */
    yawnArm(arm = {}) {
      if (!mesh) return;
      for (const { bone, rest } of thinkingBones) bone.quaternion.copy(rest);
      setupThinkingPose(mesh, thinkingArm, arm);
    },
    /**
     * Override the thinking fidget's sizes for comparison grids (#218).
     * @param {Partial<typeof import("./thinking-fidget.js").THINKING_FIDGET> & { clock?: number }} [sizes]
     *   `clock` holds one moment; no argument restores the defaults and the running clock.
     * @returns {void}
     */
    thinkingFidget(sizes = {}) {
      thinkingFidget = { ...sizes };
    },
    /** The loaded PMX mesh, for clearance measurements. */
    get mesh() {
      return mesh;
    },
    /**
     * Hold one morph combination still, above the mood loop, for visual checks.
     * @param {Record<string, number>} morphs PMX morph names and weights.
     * @returns {void}
     */
    hold(morphs) {
      expressions.stopLoop();
      clearToBareMesh();
      audition.clear();
      audition.setWeights(morphs);
      blinkToggle.checked = false;
      frameCamera("face");
      globalThis.__yidhariHold = morphs;
    },
  };
  auditionPanel = new AuditionPanel(audition, {
    usage: buildMorphUsage(),
    onManualEdit: () => expressions.stopLoop(),
    onTakeover: clearToBareMesh,
  });
  restArms(mesh);
  setupGaze(mesh);
  setupThinkingPose(mesh);
  setupSway(mesh);
  setupIdleMotion(mesh);
  pinStrands(mesh, data);
  setupPhysics(mesh, data);
  setupTentacles(mesh);

  const morphCount = mesh.morphTargetInfluences?.length ?? 0;
  const unavailable = [];
  for (const button of expressionButtons) {
    const name = button.dataset.expression;
    button.disabled = !expressions.isAvailable(name);
    if (button.disabled) {
      unavailable.push(`${name}: ${expressions.getMissingMorphs(name).join(", ")}`);
    }
  }
  setStatus([`Ready · ${morphCount} morphs`,
    ...extraMorphNotes,
    ...(unavailable.length > 0 ? [`unavailable: ${unavailable.join("; ")}`] : [])].join(" · "));
  scheduleBlink(performance.now() / 1000);
  const transcript = document.querySelector('#bridge-transcript');
  // Page-open greeting (#72): claimed once per page load here, shown on first connect.
  const greetingGate = bindGreetingToggle(new GreetingGate(), document.querySelector('#greeting-toggle'));
  // Speech buffering (#278): sent on every connect; changes apply from the next reply.
  let speechBuffering = storedBuffering();
  const bufferingStatus = document.querySelector('#speech-buffering-status');
  bindBufferingSelect(document.querySelector('#speech-buffering'), (mode) => {
    speechBuffering = mode;
    bridgeControls?.setSpeechBuffering(mode);
  });
  // Question rise fill (#314): opt-in, sent on every connect; applies from the next sentence.
  let questionPitchFill = storedQuestionFill();
  const fillStatus = document.querySelector('#question-fill-status');
  bindQuestionFillSelect(document.querySelector('#question-fill'), (value) => {
    questionPitchFill = value;
    bridgeControls?.setQuestionPitchFill(value);
  });
  bridgeControls = connectBridge({
    speechBuffering: () => speechBuffering,
    questionPitchFill: () => questionPitchFill,
    onVoice: ({ questionPitchFill: value }) => {
      if (fillStatus) fillStatus.textContent = `Bridge is using: ${questionFillLabel(value)}. Changes apply from the next sentence.`;
    },
    onSettings: ({ speechBuffering: mode }) => {
      if (bufferingStatus) bufferingStatus.textContent = `Bridge is using: ${bufferingLabel(mode)}. Changes apply from the next reply.`;
    },
    catalog: EXPRESSION_CATALOG,
    // ?bridge=off (#215): a test page that leaves agent speech with the live avatar.
    bridge: bridgeEnabled(location.search),
    onReplayTurn: replayTurn,
    onPokeReady: ready => taps.ready(ready),
    onPokeCancel: () => taps.cancel(),
    onPokeClip: (ref, id) => taps.clip(ref, id),
    greeting: greetingGate.claim(new Date()),
    onGreeting: ({ mood, weight }) => { expressions.stopLoop(); applyMood(mood, weight); },
    onStart: () => {
      chatResponding = true;
      for (const section of panelEl.querySelectorAll(':scope > section:not(:first-child)')) section.inert = true;
      expressions.stopLoop();
      stopSpeech("");
      liveSpeech.reset();
      audition.stopSweep();
      audition.clear();
      globalThis.__yidhariHold = null;
      for (const wink of Object.values(winks)) wink.target = 0;
      transcript.textContent = '';
    },
    onFinish: () => {
      chatResponding = false;
      for (const section of panelEl.querySelectorAll(':scope > section:not(:first-child)')) section.inert = false;
      liveSpeech.responseFinished();
      relaxAfterSpeech();
      syncReplayControls();
    },
    onReset: () => {
      // Silence any reply still speaking; the bridge has already cancelled it.
      speechConfidence = null; // #338 review: no stale low level for the next clip
      lastSpeech.clear();
      stopSpeech("");
      liveSpeech.reset();
      applyMood("neutral", 1);
      transcript.textContent = '';
    },
    onExpression: applyMood,
    onText: (text) => { transcript.textContent = (transcript.textContent + text).slice(-50000); },
    onFiller: ({ id }) => fillerSpeech.reserve(id),
    onSpeak: enqueueSpeech,
    onUtterance: ({ id, clips }) => utterances.announced(id, clips),
    onDisconnect: () => { utterances.clear(); playingUtterance = null; speechConfidence = null; },
    onTurn: bridgeTurn,
    onAgentSay: (chatBusy) => {
      // The bubble arrives when the item is queued. The turn opens on the later turn event.
      if (!chatBusy) liveSpeech.responseFinished();
    },
    onAction: playSpokenAction,
    onAgentMood: (name, weight) => {
      liveSpeech.setRestMood(name, weight);
      if (speechIdle()) applyMood(name, weight);
    },
    onActivity: noteActivity,
    onAskChange: (open) => { askOpen = open; },
    onConnected: () => { selfSense.connected(); reportAvatarState(); },
  });
}

/**
 * Report the percentage downloaded when the PMX response has a known size.
 * @param {ProgressEvent} event Loader progress event.
 * @returns {void}
 */
function onModelProgress(event) {
  if (event.lengthComputable) {
    const pct = Math.round((event.loaded / event.total) * 100);
    setStatus(`Loading PMX… ${pct}%`);
  }
}

/**
 * Log a PMX loading failure and show a useful message in the page.
 * @param {unknown} error Loader error.
 * @returns {void}
 */
function onModelError(error) {
  console.error(error);
  setStatus("Could not load the PMX. Is serve.py running?");
}

// Hair, hat, tail and accessory physics (#114). See docs/physics.md.
const loadAmmo = createAmmoLoader({ url: import.meta.resolve("three/addons/libs/ammo.wasm.js") });
let resolvePhysicsModel;
/** Resolves with the mesh and parsed PMX once the rest pose is captured. */
const physicsModel = new Promise((resolve) => { resolvePhysicsModel = resolve; });
/** One Ammo world shared by every rebuild, since MMDPhysics has no dispose(). */
let physicsWorld = null;
/** Bones driven by dynamic bodies, with their rest pose. */
let physicsBones = [];

/**
 * Build MMDPhysics for the enabled groups. Waits for Ammo and the model, so
 * the Ammo download runs alongside the PMX load.
 * @param {Set<string>} groups Enabled physics group ids.
 * @returns {Promise<import("./physics-layer.js").PhysicsRun>}
 */
async function buildPhysics(groups) {
  const [, { object, data }] = await Promise.all([loadAmmo(), physicsModel]);
  const rigBones = data.bones.map((bone) => ({ name: bone.name, parent: bone.parentIndex }));
  // The loader's copies, not the raw PMX: it turns 40 physics+bone (type 2)
  // chain bodies into type 1, which stops them vibrating against their parent.
  // The chest's and hips' own values damp them still (#290, #292): the sliders override them before filtering.
  const { rigidBodies, constraints } = object.geometry.userData.MMD;
  const chest = tuneGroup(rigidBodies, constraints, "chest", chestTuning.get());
  const loaded = tuneGroup(chest.rigidBodies, chest.constraints, "hips", hipTuning.get());
  // Only the curl's root keeps physics; the rest of the spiral follows it rigidly.
  const rigid = pinnedBones(rigBones, RIGID_STRANDS);
  const filtered = filterPhysics(loaded.rigidBodies, loaded.constraints, groups,
    { drop: (body) => rigid.has(body.boneIndex) });
  if (filtered.orphaned.length > 0) {
    console.warn(`Physics: dropped ${filtered.orphaned.length} bodies with no anchor left`, filtered.orphaned);
  }
  const physics = new MMDPhysics(object, filtered.rigidBodies, filtered.constraints,
    physicsWorld ? { world: physicsWorld } : {});
  physicsWorld = physics.world;
  return {
    update: (delta) => physics.update(delta),
    reset: () => {
      // reset() reads bone.matrixWorld: refresh it once the wave is off, or the
      // tails' bodies start from the last drawn wave and buzz against their locked joints.
      takeTentacleWaveOff();
      object.updateMatrixWorld(true);
      physics.reset();
    },
    warmup: (cycles) => physics.warmup(cycles),
    setStep({ unitStep, maxStepNum }) {
      physics.unitStep = unitStep;
      physics.maxStepNum = maxStepNum;
    },
    dispose() {
      for (const constraint of physics.constraints) physicsWorld.removeConstraint(constraint.constraint);
      for (const body of physics.bodies) physicsWorld.removeRigidBody(body.body);
    },
  };
}

/**
 * Put every physics-driven bone back at its rest pose, for when physics stops.
 * @returns {void}
 */
function restorePhysicsBones() {
  for (const { bone, quaternion, position } of physicsBones) {
    bone.quaternion.copy(quaternion);
    bone.position.copy(position);
  }
  // The tails are back at rest, without the wave (#182).
  tentacleWaveOn = false;
}

const physics = new PhysicsLayer({ build: buildPhysics, restoreBones: restorePhysicsBones });

/** @returns {void} */
function showPhysicsStatus() {
  const text = {
    off: "",
    loading: "Loading physics…",
    on: "",
    error: `Physics unavailable: ${physics.error?.message ?? "unknown error"}`,
  };
  physicsStatus.textContent = text[physics.status] ?? "";
}
/** Longest the model stays hidden while physics loads on a cold start. */
const PHYSICS_REVEAL_TIMEOUT_MS = 5000;
let physicsRevealTimer = 0;

/**
 * Show the model once physics has settled (or failed, or been switched off),
 * so the tails' drop from the bind pose never shows on screen.
 * @returns {void}
 */
function revealModel() {
  clearTimeout(physicsRevealTimer);
  if (mesh) mesh.visible = true;
}

physics.onStatus = () => {
  showPhysicsStatus();
  if (physics.status !== "loading") revealModel();
};

bindStoredToggle(physicsToggle, "yidhari.physics", (on) => physics.setEnabled(on));
const PHYSICS_RATE_KEY = "yidhari.physics.rate";

/**
 * Show and apply the physics step rate, and remember it when storage allows.
 * @param {unknown} rate Steps per second.
 * @param {boolean} save Whether to store it.
 * @returns {void}
 */
function applyPhysicsRate(rate, save) {
  physics.setStepRate(rate);
  physicsRateInput.value = String(physics.stepRate);
  physicsRateOutput.textContent = `${physics.stepRate} /s`;
  if (!save) return;
  try { localStorage.setItem(PHYSICS_RATE_KEY, String(physics.stepRate)); } catch { /* Session-only. */ }
}

let storedPhysicsRate = null;
try { storedPhysicsRate = localStorage.getItem(PHYSICS_RATE_KEY); } catch { /* Use the default. */ }
applyPhysicsRate(storedPhysicsRate ?? undefined, false);
physicsRateInput.addEventListener("input", () => applyPhysicsRate(physicsRateInput.value, true));

bindStoredToggle(chestPhysicsToggle, "yidhari.physics.chest", (on) => physics.setGroup("chest", on),
  { defaultOn: false });
bindStoredToggle(hipPhysicsToggle, "yidhari.physics.hips", (on) => physics.setGroup("hips", on),
  { defaultOn: false });

/**
 * Tuning sliders for one physics group (#290 chest, #292 hips): built from the
 * group's specs, saved under `yidhari.physics.<group>.tuning`, and applied by
 * rebuilding the physics when a slider is let go.
 * @param {string} group Physics group id.
 * @param {Record<string, { label: string, min: number, max: number, step: number, default: number, scale?: boolean }>} specs
 * @returns {{ get: () => ReturnType<typeof readTuning> }} The group's current tuning, for buildPhysics().
 */
function bindTuningSliders(group, specs) {
  const key = `yidhari.physics.${group}.tuning`;
  let stored = null;
  try { stored = localStorage.getItem(key); } catch { /* Use the defaults. */ }
  let tuning = readTuning(stored, specs);
  const panel = document.querySelector(`#${group}-tuning`);
  const inputs = {};
  const text = (name, value) => (specs[name].scale ? `×${value.toFixed(2)}` : value.toFixed(2));
  const apply = (next) => {
    tuning = readTuning(JSON.stringify(next), specs);
    for (const [name, { input, output }] of Object.entries(inputs)) {
      input.value = String(tuning[name]);
      output.textContent = text(name, tuning[name]);
    }
    try { localStorage.setItem(key, JSON.stringify(tuning)); } catch { /* Session-only. */ }
    if (physics.groups.has(group)) physics.rebuild();
  };
  for (const [name, spec] of Object.entries(specs)) {
    const row = document.createElement("div");
    row.className = "slider-row";
    const id = `${group}-tuning-${name}`;
    const label = Object.assign(document.createElement("label"), { htmlFor: id, textContent: spec.label });
    const input = Object.assign(document.createElement("input"), {
      id, type: "range", min: String(spec.min), max: String(spec.max), step: String(spec.step), value: String(tuning[name]),
    });
    const output = Object.assign(document.createElement("output"), { textContent: text(name, tuning[name]) });
    output.htmlFor = id;
    // Dragging shows the number; letting go rebuilds once.
    input.addEventListener("input", () => { output.textContent = text(name, Number(input.value)); });
    input.addEventListener("change", () => apply({ ...tuning, [name]: Number(input.value) }));
    row.append(label, input, output);
    panel.insertBefore(row, panel.lastElementChild);
    inputs[name] = { input, output };
  }
  document.querySelector(`#${group}-tuning-reset`).addEventListener("click", () => apply({}));
  return { get: () => tuning };
}

const chestTuning = bindTuningSliders("chest", CHEST_TUNING);
const hipTuning = bindTuningSliders("hips", HIP_TUNING);

/**
 * Capture the rest pose of every bone a dynamic body drives, then let physics
 * build. Runs after restArms() and the other setups, so the warm-up starts
 * from the lowered-arm pose.
 * @param {THREE.SkinnedMesh} object Loaded PMX mesh.
 * @param {object} data Parsed PMX.
 * @returns {void}
 */
function setupPhysics(object, data) {
  const bones = object.skeleton?.bones ?? [];
  const driven = new Set(data.rigidBodies.filter((body) => body.type !== 0).map((body) => body.boneIndex));
  physicsBones = [...driven].filter((index) => bones[index]).map((index) => ({
    bone: bones[index],
    quaternion: bones[index].quaternion.clone(),
    position: bones[index].position.clone(),
  }));
  if (physics.status === "loading") {
    object.visible = false;
    physicsRevealTimer = setTimeout(revealModel, PHYSICS_REVEAL_TIMEOUT_MS);
  }
  resolvePhysicsModel({ object, data });
}

/**
 * Blend her hair's vertex weights so it shows only HAIR_FOLLOW of its physics
 * motion, the rest riding a still bone. The PMX stays untouched.
 * @param {THREE.SkinnedMesh} object Loaded PMX mesh.
 * @param {object} data Parsed PMX.
 * @returns {void}
 */
function pinStrands(object, data) {
  const driven = new Set(data.rigidBodies.filter((body) => body.type !== 0).map((body) => body.boneIndex));
  const bones = data.bones.map((bone) => ({ name: bone.name, parent: bone.parentIndex }));
  const isDynamic = (index) => driven.has(index);
  const { skinIndex, skinWeight } = object.geometry.attributes;
  // The rest of her hair shows only part of its physics motion (see docs/physics.md).
  // Only bones that physics moves; plain bones such as Ctr_F_Hair_01 stay as they are.
  const strands = stiffStrands(bones.map((bone) => bone.name)).filter((name) =>
    isDynamic(bones.findIndex((bone) => bone.name === name)));
  const stiff = blendWeights(skinIndex.array, skinWeight.array, pinTargets(bones, strands, isDynamic), HAIR_FOLLOW,
    { sameMotion: sameMotionAs(bones, isDynamic) });
  if (stiff.skipped > 0) console.warn(`Hair: ${stiff.skipped} vertices had no slot for the still bone and keep full physics`);
  if (stiff.changed > 0) {
    skinIndex.needsUpdate = true;
    skinWeight.needsUpdate = true;
  }
}

// Tentacle wave (#182): added on top of the tails' physics pose after each
// step, and taken off before the next. See docs/physics.md#tentacle-wave-182.
/** @type {{phase: number, links: {bone: THREE.Bone, k: number, rest: THREE.Quaternion, base: THREE.Quaternion}[]}[]} */
let tentacles = [];
/** Whether the tail bones carry this frame's wave on top of their base pose. */
let tentacleWaveOn = false;
const tentacleEuler = new THREE.Euler();
const tentacleQuat = new THREE.Quaternion();

/**
 * Find her four tails and capture each link's rest pose.
 * @param {THREE.SkinnedMesh} object Loaded PMX mesh.
 * @returns {void}
 */
function setupTentacles(object) {
  const bones = object.skeleton?.bones ?? [];
  tentacles = tailChains(bones.map((bone) => bone.name)).map(({ phase, outward, links }) => ({
    phase,
    outward,
    links: links.map(({ index, k }) => ({
      bone: bones[index], k, rest: bones[index].quaternion.clone(), base: bones[index].quaternion.clone(),
    })),
  }));
}

/**
 * Put the tails back on their base pose. MMDPhysics works out each bone's new
 * rotation from its current one, so the wave must be off before every step
 * and before a rebuild's reset.
 * @returns {void}
 */
function takeTentacleWaveOff() {
  if (!tentacleWaveOn) return;
  for (const { links } of tentacles) for (const { bone, base } of links) bone.quaternion.copy(base);
  tentacleWaveOn = false;
}

/**
 * Note the tails' base pose (physics' result, or rest with physics off) and
 * add this frame's wave on top of it.
 * @param {number} delta Seconds since the previous frame.
 * @returns {void}
 */
function applyTentacleWave(delta) {
  // Her mood drives the reactions; speech sways the tails, thinking ponders (#225),
  // and anything else that blocks idle keeps them composed.
  if (expressions) tentacleWave.setMood(expressions.activeExpression);
  const speaking = !speechIdle();
  // An ask or a morph preview always settles the tails; thinking ponders over
  // the rest (a streaming reply). The split is testable in tentacleBlocks().
  tentacleWave.update(delta, idle.state, {
    speaking,
    ...tentacleBlocks({
      blocked: idle.blocked, speaking, thinking: thinkingPose.active,
      askOpen, previewing: Boolean(audition?.sweeping || globalThis.__yidhariHold),
    }),
  });
  const moving = tentacleWave.gain > 0 || tentacleWave.lift !== 0 || tentacleWave.restLift !== 0 || tentacleWave.curl !== 0;
  const simulated = physics.status === "on";
  // While a build loads or warms up, physics owns the bones but has not posed them.
  if (!simulated && physics.status === "loading" && physics.enabled) return;
  for (const { phase, outward, links } of tentacles) {
    for (const { bone, k, rest, base } of links) {
      if (simulated) base.copy(bone.quaternion);
      else base.copy(rest);
      bone.quaternion.copy(base);
      if (!moving) continue;
      const { yaw, pitch } = tentacleWave.angles(phase, k, links.length, outward);
      tentacleEuler.set(pitch, yaw, 0, "YXZ");
      bone.quaternion.multiply(tentacleQuat.setFromEuler(tentacleEuler));
    }
  }
  tentacleWaveOn = moving;
}

/**
 * Step physics last, after every bone layer has posed the body.
 * @param {number} delta Seconds since the previous frame.
 * @returns {void}
 */
function applyPhysics(delta) {
  if (!mesh || physics.status !== "on") return;
  mesh.updateMatrixWorld(true);
  physics.update(delta);
}

/**
 * Start loading the local PMX and register its completion callbacks.
 * This is MMDLoader.load split in two, so the parsed PMX (morph panels and
 * English labels) stays available to the audition panel after the build.
 * @returns {void}
 */
function loadModel() {
  setStatus("Loading PMX…");
  const loader = new MMDLoader();
  const resourcePath = THREE.LoaderUtils.extractUrlBase(MODEL_URL);
  loader.loadPMX(MODEL_URL, async (data) => {
    try {
      const built = loader.meshBuilder
        .setCrossOrigin(loader.crossOrigin)
        .build(data, resourcePath, onModelProgress, onModelError);
      await addExtraMorphs(built, data);
      onModelLoaded(built, data);
    } catch (error) {
      onModelError(error);
    }
  }, onModelProgress, onModelError);
}

/**
 * Add the extra morph files (#299) to the freshly built mesh, before anything
 * reads its morphs. A missing, invalid or mismatched file is skipped whole and
 * its reason kept for the status line; the model loads either way.
 * @param {THREE.SkinnedMesh} built
 * @param {{ vertices: { position: number[] }[], morphs: { name: string }[] }} data The parsed PMX.
 * @returns {Promise<void>}
 */
async function addExtraMorphs(built, data) {
  extraMorphNotes = [];
  const model = await modelFingerprint(data.vertices);
  for (const [label, url] of Object.entries(EXTRA_MORPHS)) {
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const morphs = validateMorphFile(await response.json(), model, { existing: Object.keys(built.morphTargetDictionary) });
      addMorphTargets(built, morphs, (array, size) => new THREE.Float32BufferAttribute(array, size));
    } catch (error) {
      extraMorphNotes.push(`${label} morphs refused: ${error.message}`);
      console.warn(`[morphs] ${url} not added: ${error.message}`);
    }
  }
}

/**
 * Update controls and face morphs, then render the current frame.
 * Every morph starts the frame at zero; each channel writes its own morphs,
 * speech blends over the mood's mouth, the blink combines with the mood and
 * winks, and the audition layer adds on top last.
 * See docs/animation-transitions.md.
 * @returns {void}
 */
function animate() {
  pokeMotion?.restore();
  const now = performance.now();
  const delta = frameDelta(now, previousFrame);
  // The idle timer counts real time, so a hidden tab still ages it (#71).
  const idleDelta = Math.max(0, (now - previousFrame) / 1000);
  previousFrame = now;
  updateIdle({ real: idleDelta, eased: delta });
  controls.update();
  mesh?.morphTargetInfluences?.fill(0);
  expressions?.update(delta);
  // A held pose owns the face panels it sets, over the mood but under speech, winks and the blink (#49).
  if (heldPose) heldPose.quietMouth = spokenSource(heldPoseSource) && !speechIdle();
  heldPose?.applyMorphs();
  syncThinkingState();
  speech?.update(delta);
  updateWinks(delta);
  applyYawn();
  updateBlink(now / 1000);
  applyThinkingPose(delta);
  applyGaze(delta);
  applySway(now / 1000, delta);
  applyIdleMotion();
  applyArmDrift();
  // The authored yawn arms (#270) follow the yawn weight; a held pose still wins after them.
  yawnPose?.drive(yawnPoseLoaded ? armWeights.yawn : 0);
  // Only a reload while she yawns crossfades; update() finishes that crossfade.
  yawnPose?.update(delta);
  yawnPose?.apply();
  // A speech pose waits for the thinking arm under it, then eases out onto it (#287).
  heldPose?.update(delta, { keep: keepSpeechPose({
    spoken: spokenSource(heldPoseSource),
    speaking: !speechIdle(),
    thinkingActive: thinkingPose.active,
    thinkingWeight: thinkingPose.weight,
    nextMood: nextClipMood(),
  }) });
  heldPose?.apply();
  pokeMotion?.apply(delta, camera.position);
  refreshHeldPoseButtons();
  followIdlePoseAction();
  takeTentacleWaveOff();
  applyPhysics(delta);
  applyTentacleWave(delta);
  syncLiveTalkMute();
  audition?.update(delta);
  audition?.apply();
  // A held preview wins the frame so a visual check is not overwritten by the mood loop.
  if (globalThis.__yidhariHold && mesh) {
    mesh.morphTargetInfluences.fill(0);
    audition.setWeights(globalThis.__yidhariHold);
    audition.apply();
  }
  // Last morph pass (#49): every morph within 0–1, then each eye's closers at or under 1 together.
  clampMorphs(mesh);
  capEyeClosure(mesh);
  updateExpressionButtons();
  updateLoopButton();
  auditionPanel?.refresh();
  if (gooShaders?.goo.enabled) gooShaders.goo.setFrame(gooShaders.frameValues(camera, gooLight));
  outline.render(scene, camera);
  reportAvatarState();
}

const POP_OUT_PANEL_KEY = "yidhari.popOutPanel";
const POP_OUT_SIZE = { width: 360, height: 480 };
const POP_OUT_PANEL_HEIGHT = 640;
const stageEl = document.querySelector("#stage");
const panelResizerEl = document.querySelector("#panel-resizer");
const popOutButton = document.querySelector("#pop-out-button");
const popOutPanelButton = document.querySelector("#pop-out-panel");
const popOutNote = document.querySelector("#pop-out-note");

/** @returns {boolean} Whether the pop-out shows the chat and settings panel. */
function popOutPanelWanted() {
  try {
    return localStorage.getItem(POP_OUT_PANEL_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Width the side panel and its divider add to the floating window.
 * @returns {number}
 */
function popOutPanelExtra() {
  let width = 390; // the CSS default --panel-width
  try {
    const saved = Number(localStorage.getItem(PANEL_WIDTH_KEY));
    if (Number.isFinite(saved) && saved > 0) width = saved;
  } catch {
    // Storage can be blocked; the default width applies.
  }
  return width + 6;
}

/**
 * Show or hide the chat and settings panel in the floating window, and widen
 * or narrow the window to match when the browser allows it.
 * @param {boolean} show
 * @returns {void}
 */
function setPopOutPanel(show) {
  const view = popOut.window;
  if (!view) return;
  const body = view.document.body;
  const shown = body.classList.contains("with-panel");
  // Measure before hiding: the panel has no width once it is hidden.
  const extra = shown ? panelEl.getBoundingClientRect().width + panelResizerEl.offsetWidth : popOutPanelExtra();
  body.classList.toggle("with-panel", show);
  popOutPanelButton.setAttribute("aria-pressed", String(show));
  popOutPanelButton.title = show ? "Hide the chat and settings panel" : "Show the chat and settings panel";
  popOutPanelButton.setAttribute("aria-label", show ? "Hide chat and settings" : "Show chat and settings");
  try {
    localStorage.setItem(POP_OUT_PANEL_KEY, show ? "1" : "0");
  } catch {
    // Remembering the choice is a convenience.
  }
  if (show !== shown) {
    try {
      const height = show ? Math.max(view.outerHeight, POP_OUT_PANEL_HEIGHT) : view.outerHeight;
      view.resizeTo(view.outerWidth + (show ? extra : -extra), height);
    } catch {
      // Some browsers refuse to resize; the user can drag the window edge.
    }
  }
  panelResizer.refresh();
  resize();
}

/** @returns {void} Label the pop-out button for the window it will open. */
function labelPopOutButton() {
  if (!popOut.supported) {
    popOutButton.disabled = true;
    popOutButton.title = PopOut.unsupportedReason;
    return;
  }
  const popup = popOut.kind === "popup";
  popOutButton.textContent = popup ? "🪟 Pop out (window)" : "📌 Pop out";
  popOutButton.title = popup
    ? "Open her in a separate window. Keep it above other windows with your window manager's Always on Top."
    : "Float her in an always-on-top window";
}

/**
 * Follow the page between the main window and the pop-out window: frames,
 * pixel ratio, size and cursor gaze come from whichever window shows her.
 * @param {Window | null} view The floating window, or null after returning.
 * @returns {void}
 */
function onPopOut(view) {
  const shown = view ?? window;
  view?.document.addEventListener("visibilitychange", reportVisibility);
  frameLoop.use(shown);
  cameraGaze.useFrames(shown);
  renderer.setPixelRatio(Math.min(shown.devicePixelRatio, 2));
  if (view) {
    view.addEventListener("pointermove", followCursor);
    view.addEventListener("pointerleave", centreCursor);
    view.addEventListener("resize", resize);
    view.addEventListener("resize", panelResizer.refresh);
    // An observer from the floating window's own realm follows the canvas there.
    new view.ResizeObserver(resize).observe(canvas);
    const panel = popOutPanelWanted();
    view.document.body.classList.toggle("with-panel", panel);
    popOutPanelButton.setAttribute("aria-pressed", String(panel));
  }
  gaze.setCursor({ x: 0, y: 0 }, cursorGazeToggle.checked);
  document.body.classList.toggle("popped-out", Boolean(view));
  popOutNote.hidden = !view;
  labelPopOutButton();
  panelResizer.refresh();
  resize();
  reportAvatarState();
}

const popOut = new PopOut({
  api: window.documentPictureInPicture,
  fallback: popupWindow(window),
  host: window,
  nodes: [stageEl, panelResizerEl, panelEl],
  size: POP_OUT_SIZE,
  onChange: onPopOut,
});
labelPopOutButton();
popOutButton.addEventListener("click", async () => {
  if (popOut.window) {
    popOut.close();
    return;
  }
  const size = popOutPanelWanted()
    ? { width: POP_OUT_SIZE.width + popOutPanelExtra(), height: POP_OUT_PANEL_HEIGHT }
    : POP_OUT_SIZE;
  try {
    await popOut.open(size);
  } catch (error) {
    labelPopOutButton();
    setStatus(error.message);
  }
});
popOutPanelButton.addEventListener("click", () => {
  setPopOutPanel(popOutPanelButton.getAttribute("aria-pressed") !== "true");
});
document.querySelector("#pop-out-return").addEventListener("click", () => popOut.close());
document.querySelector("#pop-out-home").addEventListener("click", () => popOut.close());

// #322: her own state for the agent's get_avatar_state, sent only on change,
// and only while the user has switched the self-state sense on (#321 rule 4).
const selfSense = new SelfStateSense({
  reporter: new StateReporter({ send: (state) => bridgeControls?.sendState(state) ?? false }),
  sendSenses: (enabled) => bridgeControls?.sendSenses(enabled) ?? false,
  isConnected: () => bridgeControls?.isConnected() ?? false,
});
const senseSwitches = { master: false, selfState: false };
/** @param {Partial<typeof senseSwitches>} change @returns {void} */
function setSenseSwitch(change) {
  Object.assign(senseSwitches, change);
  selfSense.set(senseSwitches);
  reportAvatarState();
}
bindStoredToggle(document.querySelector("#senses-toggle"), "yidhari.senses", (on) => setSenseSwitch({ master: on }),
  { defaultOn: false });
bindStoredToggle(document.querySelector("#self-state-toggle"), "yidhari.senses.selfState",
  (on) => setSenseSwitch({ selfState: on }), { defaultOn: false });
/** @returns {object} The current snapshot. */
function buildAvatarSnapshot() {
  return avatarSnapshot({
    shown: expressions?.shownMood() ?? null,
    action: idleMotion.playing,
    tentacle: tentacleWave.playing ? `tentacle-${tentacleWave.playing}` : null,
    pose: heldPose?.playing ? heldPose.name : null,
    speech: speechPhase({
      playing: Boolean(speech?.playing),
      loading: speechStarting || sampleStarting || replayStarting,
      queued: speechQueue.length,
    }),
    host: window,
    popOut,
    utterance: playingUtterance,
  });
}
/** Offer the current snapshot; it is built and sent only if the sense is on and it changed. @returns {void} */
function reportAvatarState() {
  selfSense.offer(buildAvatarSnapshot);
}
/** Hidden pages get no frames and throttled timers, so visibility goes at once. @returns {void} */
function reportVisibility() {
  selfSense.offer(buildAvatarSnapshot, { immediate: true });
}
document.addEventListener("visibilitychange", reportVisibility);

const frameLoop = new FrameLoop(animate, window);
resize();
new ResizeObserver(resize).observe(canvas);
const panelResizer = installPanelResizer();
installChatBox();
frameLoop.start();
loadModel();
