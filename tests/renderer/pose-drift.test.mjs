// Run with: node --test tests/renderer/*.test.mjs
// Micro-drift on held poses (#303): a small, slow, non-repeating drift of the
// forearm twist, wrist and finger joints, so a held pose never freezes solid.
// Pure timing module, like thinking-fidget.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { POSE_DRIFT, driftPhases, poseDriftAngles } from "../../renderer/pose-drift.js";

const DEG = Math.PI / 180;
const CHANNELS = ["forearmLeft", "wristLeft", "curlIndexLeft", "curlThumbLeft", "spreadLeft",
  "forearmRight", "wristRight", "curlLittleRight", "spreadRight"];

/** A seeded stand-in for Math.random, so a test sees the same phases every run. */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const sample = (phases, channel, seconds, sizes, fps = 30) => Array.from(
  { length: Math.round(seconds * fps) }, (_, i) => poseDriftAngles(i / fps, phases, sizes)[channel],
);

test("the defaults are a small, slow drift: 3° at most, between 0.1 and 0.4 Hz (#303)", () => {
  assert.ok(POSE_DRIFT.degrees >= 0.5 && POSE_DRIFT.degrees <= 3, `degrees ${POSE_DRIFT.degrees}`);
  for (const hz of POSE_DRIFT.hz) assert.ok(hz >= 0.08 && hz <= 0.45, `hz ${hz}`);
  assert.ok(new Set(POSE_DRIFT.hz).size >= 3, "at least three different speeds");
});

test("every channel stays within its size, and moves gently frame to frame (#303)", () => {
  const phases = driftPhases(seeded(1));
  const limit = POSE_DRIFT.degrees * DEG;
  for (const channel of CHANNELS) {
    const values = sample(phases, channel, 60, {}, 60);
    for (const value of values) assert.ok(Math.abs(value) <= limit + 1e-9, `${channel}: ${value / DEG}°`);
    const peak = Math.max(...values.map(Math.abs));
    assert.ok(peak > 0.3 * limit, `${channel} moves: peak ${(peak / DEG).toFixed(2)}°`);
    for (let i = 1; i < values.length; i += 1) {
      assert.ok(Math.abs(values[i] - values[i - 1]) < 0.1 * DEG, `${channel}: smooth at frame ${i}`);
    }
  }
});

test("the drift has no beat to tap along to: no shift of 1–20 s repeats it (#303)", () => {
  const phases = driftPhases(seeded(7));
  const fps = 10;
  const values = sample(phases, "wristLeft", 60, {}, fps);
  const rms = Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length);
  for (let lag = fps; lag <= 20 * fps; lag += 1) {
    let sum = 0;
    const n = values.length - lag;
    for (let i = 0; i < n; i += 1) sum += (values[i + lag] - values[i]) ** 2;
    const diff = Math.sqrt(sum / n);
    assert.ok(diff > 0.3 * rms, `a shift of ${lag / fps} s nearly repeats it (${(diff / rms).toFixed(2)} of rms)`);
  }
});

test("new phases make a new drift, and the channels are out of step with each other (#303)", () => {
  const a = driftPhases(seeded(1));
  const b = driftPhases(seeded(2));
  const first = sample(a, "wristLeft", 10, {});
  const second = sample(b, "wristLeft", 10, {});
  assert.ok(first.some((v, i) => Math.abs(v - second[i]) > 0.1 * DEG), "different phases, different drift");
  const forearm = sample(a, "forearmLeft", 10, {});
  assert.ok(first.some((v, i) => Math.abs(v - forearm[i]) > 0.1 * DEG), "the wrist and forearm differ");
  const left = sample(a, "wristRight", 10, {});
  assert.ok(first.some((v, i) => Math.abs(v - left[i]) > 0.1 * DEG), "the two hands differ");
});

test("the fingers of one hand mostly curl together, as a relaxed hand does (#303)", () => {
  const phases = driftPhases(seeded(3));
  const index = sample(phases, "curlIndexLeft", 30, {});
  const middle = sample(phases, "curlMiddleLeft", 30, {});
  const mean = (list) => list.reduce((s, v) => s + v, 0) / list.length;
  const mi = mean(index);
  const mm = mean(middle);
  let cov = 0;
  let vi = 0;
  let vm = 0;
  for (let i = 0; i < index.length; i += 1) {
    cov += (index[i] - mi) * (middle[i] - mm);
    vi += (index[i] - mi) ** 2;
    vm += (middle[i] - mm) ** 2;
  }
  assert.ok(cov / Math.sqrt(vi * vm) > 0.5, `correlation ${(cov / Math.sqrt(vi * vm)).toFixed(2)}`);
  assert.ok(index.some((v, i) => Math.abs(v - middle[i]) > 0.02 * DEG), "but not in lockstep");
});

test("sizes can be overridden for previews, and size 0 is exactly still (#303)", () => {
  const phases = driftPhases(seeded(4));
  const big = sample(phases, "wristLeft", 20, { degrees: 6 });
  const normal = sample(phases, "wristLeft", 20, {});
  const ratio = Math.max(...big.map(Math.abs)) / Math.max(...normal.map(Math.abs));
  assert.ok(Math.abs(ratio - 6 / POSE_DRIFT.degrees) < 1e-6, `scales with degrees (${ratio})`);
  for (const value of Object.values(poseDriftAngles(5, phases, { degrees: 0 }))) assert.ok(Object.is(value, 0));
  const fast = sample(phases, "wristLeft", 20, { speed: 2 });
  assert.ok(fast.some((v, i) => Math.abs(v - normal[i]) > 0.05 * DEG), "speed changes the drift");
});
