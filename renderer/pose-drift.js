// Micro-drift on held poses (#303): a small, slow, non-repeating drift of the
// forearm twist, wrist and finger joints on top of a held Blender pose, so it
// never freezes solid. Each channel of the hand drift rig (#199) mixes three
// out-of-step sines with random phases and slightly jittered speeds, drawn
// afresh each time a pose plays, so the drift never loops visibly. The
// fingers of one hand mostly share one wave, as a relaxed hand curls
// together. No DOM or Three.js imports, so node --test covers it
// (tests/renderer/pose-drift.test.mjs). See docs/held-poses.md#micro-drift-303.

const DEG = Math.PI / 180;

/**
 * Sizes picked with the user from comparison clips; see docs/held-poses.md.
 * - degrees: the most any channel turns, in degrees (the waves rarely line up to reach it).
 * - hz: the three wave speeds, mixed 0.5 / 0.3 / 0.2 (slowest strongest).
 * - speed: a multiplier on every speed, for previews.
 * - spread: the finger fan's share of `degrees`.
 * - fingerShare: how much of each finger's curl is the hand's shared wave.
 * - jitter: each channel's speeds vary by up to ± half this, per play.
 */
export const POSE_DRIFT = Object.freeze({
  degrees: 3,
  hz: Object.freeze([0.13, 0.21, 0.34]),
  speed: 1,
  spread: 0.5,
  fingerShare: 0.7,
  jitter: 0.2,
});

const WEIGHTS = Object.freeze([0.5, 0.3, 0.2]);
const FINGERS = Object.freeze(["Thumb", "Index", "Middle", "Ring", "Little"]);
/** Her right arm is on the left of the screen, as the hand drift rig names it. */
const SCREENS = Object.freeze(["Left", "Right"]);

/** Every hand drift rig channel the drift writes. */
export const DRIFT_CHANNELS = Object.freeze(SCREENS.flatMap((screen) => [
  `forearm${screen}`, `wrist${screen}`, `spread${screen}`, ...FINGERS.map((finger) => `curl${finger}${screen}`),
]));
/** Waves drawn per play: one per channel, plus each hand's shared finger wave. */
const WAVES = Object.freeze([...DRIFT_CHANNELS, ...SCREENS.map((screen) => `fingers${screen}`)]);

/**
 * Draw the phases and speed jitter for one play.
 * @param {() => number} [random] 0 ≤ r < 1, like Math.random.
 * @param {number} [jitter]
 * @returns {Record<string, { phase: number[], rate: number }>}
 */
export function driftPhases(random = Math.random, jitter = POSE_DRIFT.jitter) {
  return Object.fromEntries(WAVES.map((name) => [name, {
    phase: WEIGHTS.map(() => 2 * Math.PI * random()),
    rate: 1 + jitter * (random() - 0.5),
  }]));
}

/** A three-sine mix within ±1. */
function wave(clock, { phase, rate }, hz) {
  let sum = 0;
  for (let k = 0; k < WEIGHTS.length; k += 1) sum += WEIGHTS[k] * Math.sin(2 * Math.PI * hz[k] * rate * clock + phase[k]);
  return sum;
}

/**
 * The drift angles at `clock` seconds into a play.
 * @param {number} clock
 * @param {ReturnType<typeof driftPhases>} phases
 * @param {Partial<typeof POSE_DRIFT>} [sizes] Overrides for previews.
 * @returns {Record<string, number>} Radians per DRIFT_CHANNELS name, before the pose's drift scale and weight.
 */
export function poseDriftAngles(clock, phases, sizes = {}) {
  const drift = { ...POSE_DRIFT, ...sizes };
  const size = drift.degrees * DEG;
  const hz = drift.hz.map((value) => value * drift.speed);
  const angles = {};
  for (const screen of SCREENS) {
    const shared = wave(clock, phases[`fingers${screen}`], hz);
    angles[`forearm${screen}`] = size * wave(clock, phases[`forearm${screen}`], hz);
    angles[`wrist${screen}`] = size * wave(clock, phases[`wrist${screen}`], hz);
    angles[`spread${screen}`] = size * drift.spread * wave(clock, phases[`spread${screen}`], hz);
    for (const finger of FINGERS) {
      const own = wave(clock, phases[`curl${finger}${screen}`], hz);
      angles[`curl${finger}${screen}`] = size * (drift.fingerShare * shared + (1 - drift.fingerShare) * own);
    }
  }
  // A zero size is exactly 0, never −0.
  for (const channel of DRIFT_CHANNELS) angles[channel] ||= 0;
  return angles;
}
