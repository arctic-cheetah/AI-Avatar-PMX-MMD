/**
 * Animation actions while she speaks (#269). The bridge sends an action
 * reference with a speech clip, as a text-only action event, or from the
 * agent's play_action: a catalog action ("tilt-left", "tentacle-perk") or a
 * Blender pose ("pose:elated-fist"). See docs/speech-actions.md.
 */
import catalog from "./actions.json" with { type: "json" };

/** @typedef {{ label: string, description: string, speech: boolean, layer?: "body" | "tentacle", target?: string }} ActionEntry */

/** @type {Readonly<Record<string, ActionEntry>>} The shared catalog, also read by the bridge. */
export const ACTION_CATALOG = Object.freeze(catalog);
export const POSE_PREFIX = "pose:";
/** Seconds a pose is held while she speaks, unless its sidecar says otherwise. */
export const SPEECH_POSE_HOLD = 2;
const HOLD_RANGE = [0.5, 4];
/** localStorage key of the Gestures while speaking toggle. */
export const SPEECH_ACTIONS_KEY = "yidhari.speechActions";
// The bridge checks pose names with the upload rule; this only keeps paths and controls out.
const POSE_NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_-]{0,63}$/u;

/**
 * @param {unknown} ref An action reference from the bridge.
 * @param {Record<string, ActionEntry>} [actions]
 * @param {{ speaking?: boolean }} [options] speaking: a speak clip's action, which must be speech-safe.
 * @returns {{ layer: "body" | "tentacle" | "pose", name: string, ref: string } | null}
 */
export function parseActionRef(ref, actions = ACTION_CATALOG, { speaking = false } = {}) {
  if (typeof ref !== "string" || ref.length > 300) return null;
  if (ref.startsWith(POSE_PREFIX)) {
    const name = ref.slice(POSE_PREFIX.length).normalize("NFC");
    // NFKC-stable, like the bridge (review of #271): no full-width or compatibility look-alikes.
    return POSE_NAME.test(name) && name.normalize("NFKC") === name ? { layer: "pose", name, ref: POSE_PREFIX + name } : null;
  }
  if (!Object.hasOwn(actions, ref)) return null;
  const entry = actions[ref];
  if (speaking && !entry.speech) return null;
  if (entry.layer === "tentacle") return { layer: "tentacle", name: entry.target, ref };
  return { layer: "body", name: ref, ref };
}

/**
 * Seconds into a clip at which a mid-sentence action's word starts (review of
 * #271). The visemes carry no word timings, so the clip is spread evenly over
 * its spoken words (any word with a letter or digit, as the bridge counts them).
 * @param {string} text The clip's text.
 * @param {unknown} word Spoken-word index from the bridge; 0 is the clip's start.
 * @param {number} duration Clip length in seconds.
 * @returns {number} Seconds to wait; 0 for the start or anything unreadable.
 */
export function actionDelay(text, word, duration) {
  if (!Number.isInteger(word) || word <= 0 || !Number.isFinite(duration) || duration <= 0) return 0;
  const words = String(text).split(/\s+/).filter((part) => /[\p{L}\p{N}]/u.test(part)).length;
  return word < words ? (duration * word) / words : 0;
}

/**
 * A spoken-word index from the bridge or a manifest: a whole number up to
 * 1000, else 0 (the clip's start).
 * @param {unknown} value
 * @returns {number}
 */
export function actionWordOf(value) {
  return Number.isInteger(value) && value > 0 && value <= 1000 ? value : 0;
}

/**
 * Whether a built-in action must stop, or not start, because she is speaking:
 * true for an action that is not speech-safe, like the tongue (#299), even
 * when the agent started it.
 * @param {string | null} name The playing or requested action.
 * @param {boolean} speaking
 * @param {Record<string, ActionEntry>} [actions]
 * @returns {boolean}
 */
export function stopsWhileSpeaking(name, speaking, actions = ACTION_CATALOG) {
  return Boolean(speaking && name && Object.hasOwn(actions, name) && !actions[name].speech);
}

/**
 * Why a speech or agent action cannot play now, or null when it can. Unlike
 * the panel buttons (manualPlayBlocked), speech does not block it.
 * @param {{ loaded: boolean, enabled: boolean, held: boolean, previewing: boolean, state: string }} status
 * @returns {string|null}
 */
export function speechActionBlocked({ loaded, enabled, held, previewing, state }) {
  if (!loaded) return "Waiting for the model";
  if (!enabled) return "Gestures while speaking is off";
  if (held) return "A pose is held for a preview";
  if (previewing) return "A morph preview is showing";
  if (state === "stretching") return "Stretching into sleepy";
  if (state === "waking") return "Waking up";
  return null;
}

/**
 * A speech pose never replaces a pose the user started from a button or ?pose=.
 * @param {{ playing: boolean, startedBy: string | null }} status
 * @returns {boolean}
 */
export function speechMayPlayPose({ playing, startedBy }) {
  return !playing || (startedBy !== "user" && startedBy !== "url");
}

/**
 * Whether a speech or agent pose whose hold is up should keep holding this
 * frame (#287), so it eases out onto the thinking arm in one move, not via
 * rest: while the thinking arm rises, or while she speaks and the next clip
 * begins the thinking mood. Never for a pose the user started.
 * @param {{ spoken: boolean, speaking: boolean, thinkingActive: boolean, thinkingWeight: number,
 *   nextMood: string | null }} status nextMood: the mood of the clip that is queued or starting next.
 * @returns {boolean}
 */
export function keepSpeechPose({ spoken, speaking, thinkingActive, thinkingWeight, nextMood }) {
  if (!spoken) return false;
  if (thinkingActive && thinkingWeight < 1) return true;
  return speaking && !thinkingActive && nextMood === "thinking";
}

/** Most degrees a swinging bone may move in one frame at 60 fps (#297). Same as MOTION_STEP_LIMIT in controller/actions.py. */
export const MOTION_STEP_LIMIT = 4;
const MOTION_MAX_DEGREES = 30;
const MOTION_MIN_HZ = 0.5; // slower isn't a wag, and play() stretches its hold to fit the swing (review of #300)
const MOTION_MAX_HZ = 4;
const MOTION_MAX_SECONDS = 6; // the longest whole swing, cycles / hz
const MOTION_MAX_BONES = 3;
const MOTION_MAX_CYCLES = 8;
const MOTION_CYCLES = 3;
const MOTION_MAX_NAME = 32;

/**
 * A swing's peak step: degrees per frame at 60 fps.
 * @param {number} degrees @param {number} hz
 * @returns {number}
 */
export function motionStep(degrees, hz) {
  return (degrees * 2 * Math.PI * hz) / 60;
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isNumber = (value) => typeof value === "number" && Number.isFinite(value);

/**
 * A sidecar's motion block (#297), or null unless every part is valid. The
 * bridge's _pose_motion applies the same rules; tests/pose-motion-cases.json
 * keeps the two in step.
 * @param {unknown} motion
 * @returns {{ bones: { bone: string, axis: "x" | "y" | "z", degrees: number, phase: number }[],
 *   hz: number, cycles: number } | null}
 */
export function poseMotion(motion) {
  if (!isObject(motion)) return null;
  const { hz, cycles = MOTION_CYCLES, bones } = motion;
  if (!isNumber(hz) || hz < MOTION_MIN_HZ || hz > MOTION_MAX_HZ) return null;
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > MOTION_MAX_CYCLES) return null;
  if (cycles / hz > MOTION_MAX_SECONDS) return null;
  if (!Array.isArray(bones) || bones.length < 1 || bones.length > MOTION_MAX_BONES) return null;
  const cleaned = [];
  for (const entry of bones) {
    if (!isObject(entry)) return null;
    const { bone, axis, degrees, phase = 0 } = entry;
    if (typeof bone !== "string" || !bone.trim() || bone.length > MOTION_MAX_NAME) return null;
    if (axis !== "x" && axis !== "y" && axis !== "z") return null;
    if (!isNumber(degrees) || degrees <= 0 || degrees > MOTION_MAX_DEGREES) return null;
    if (!isNumber(phase) || phase < 0 || phase >= 1) return null;
    if (motionStep(degrees, hz) > MOTION_STEP_LIMIT) return null;
    cleaned.push({ bone, axis, degrees, phase });
  }
  return { bones: cleaned, hz, cycles };
}

/**
 * A pose sidecar's settings (`<name>.json`): speech on by default, the hold
 * clamped, and a motion block (#297) and drift scale (#303) only when they are valid.
 * The bridge's pose_settings keeps the same rules (tests/pose-drift-cases.json).
 * @param {unknown} data Parsed JSON, or null when there is none.
 * @returns {{ speech: boolean, speechHold: number, motion?: NonNullable<ReturnType<typeof poseMotion>>, drift?: number }}
 */
export function poseSpeechSettings(data) {
  const settings = isObject(data) ? data : {};
  const hold = isNumber(settings.speechHold)
    ? Math.min(HOLD_RANGE[1], Math.max(HOLD_RANGE[0], settings.speechHold))
    : SPEECH_POSE_HOLD;
  const cleaned = { speech: typeof settings.speech === "boolean" ? settings.speech : true, speechHold: hold };
  const motion = poseMotion(settings.motion);
  if (motion) cleaned.motion = motion;
  // How much the held pose drifts (#303): kept only as a number from 0 to 1; without it, 1.
  if (isNumber(settings.drift) && settings.drift >= 0 && settings.drift <= 1) cleaned.drift = settings.drift;
  return cleaned;
}

/**
 * Bind the Gestures while speaking tick: on by default, saved as "0"/"1".
 * @param {{ checked: boolean, addEventListener(type: string, fn: () => void): void } | null} box
 * @param {(enabled: boolean) => void} onChange Called now and on every change.
 * @param {{ local?: Storage }} [options]
 * @returns {void}
 */
export function bindSpeechActionsSetting(box, onChange, { local } = {}) {
  try {
    local ??= globalThis.localStorage;
  } catch { /* Storage access itself can throw. */ }
  let enabled = true;
  try {
    enabled = local?.getItem(SPEECH_ACTIONS_KEY) !== "0";
  } catch { /* Blocked: on. */ }
  if (box) box.checked = enabled;
  onChange(enabled);
  box?.addEventListener("change", () => {
    onChange(box.checked);
    try {
      local?.setItem(SPEECH_ACTIONS_KEY, box.checked ? "1" : "0");
    } catch { /* Session-only. */ }
  });
}
