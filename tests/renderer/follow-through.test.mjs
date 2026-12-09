// Run with: node --test tests/renderer/*.test.mjs
// Follow-through on pose transitions (#303, part 2): as a pose eases in or
// out, the wrist starts a beat after the arm and the fingers last, settling
// with a tiny overshoot, and every tier lands when the pose does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FOLLOW_THROUGH, FollowEase, boneTier } from "../../renderer/follow-through.js";
import { PoseEase } from "../../renderer/smoothing.js";

const FPS = 60;
const NONE = { wristDelay: 0, fingerDelay: 0, overshoot: 0 };

/** Step an ease for `seconds`, returning each frame's [main, wrist, fingers]. */
function run(ease, seconds) {
  const frames = [];
  for (let i = 0; i < Math.round(seconds * FPS); i += 1) {
    ease.update(1 / FPS);
    frames.push([ease.tier(0), ease.tier(1), ease.tier(2)]);
  }
  return frames;
}

test("bones fall in three tiers: the arm leads, then the wrist, then the fingers (#303)", () => {
  for (const name of ["右腕", "右ひじ", "左肩", "首", "右腕捩"]) assert.equal(boneTier(name), 0, name);
  for (const name of ["右手捩", "左手首"]) assert.equal(boneTier(name), 1, name);
  for (const name of ["右親指０", "右人指１", "左中指３", "左薬指２", "右小指１"]) assert.equal(boneTier(name), 2, name);
});

test("the picked sizes lag the wrist and fingers and overshoot a little (#303)", () => {
  assert.ok(FOLLOW_THROUGH.wristDelay > 0 && FOLLOW_THROUGH.wristDelay < FOLLOW_THROUGH.fingerDelay);
  assert.ok(FOLLOW_THROUGH.fingerDelay < 0.5);
  assert.ok(FOLLOW_THROUGH.overshoot > 0 && FOLLOW_THROUGH.overshoot <= 0.1);
});

test("PoseEase can land in a given time instead of its own (#303)", () => {
  const ease = new PoseEase(1);
  ease.setTarget(1, 0.4);
  ease.update(0.39);
  assert.ok(ease.value < 1);
  ease.update(0.011);
  assert.equal(ease.value, 1);
  const plain = new PoseEase(1);
  plain.setTarget(1);
  assert.equal(plain.timeLeft, 1, "without seconds the timing is unchanged");
});

test("easing in, the wrist and fingers lag the arm and land with it (#303)", () => {
  const ease = new FollowEase(1);
  const plain = new PoseEase(1);
  ease.setTarget(1);
  plain.setTarget(1);
  let lagged = false;
  for (let i = 0; i < FPS; i += 1) {
    ease.update(1 / FPS);
    plain.update(1 / FPS);
    const [main, wrist, fingers] = [ease.tier(0), ease.tier(1), ease.tier(2)];
    assert.equal(main, plain.value, "the main ease is the plain pose ease");
    if (main > 0.2 && main < 0.8) {
      assert.ok(wrist < main && fingers < wrist, `fingers ≤ wrist ≤ arm at ${(i + 1) / FPS}s`);
      lagged = true;
    }
  }
  assert.ok(lagged);
  assert.deepEqual([ease.tier(0), ease.tier(1), ease.tier(2)], [1, 1, 1], "all land after the pose ease's 1 s");
});

test("the fingers overshoot a little past the pose, then settle exactly (#303)", () => {
  const ease = new FollowEase(1);
  ease.setTarget(1);
  const frames = run(ease, 1.2);
  const peak = Math.max(...frames.map(([, , fingers]) => fingers));
  assert.ok(peak > 1, `past the pose: ${peak}`);
  assert.ok(peak <= 1 + FOLLOW_THROUGH.overshoot, `a little: ${peak}`);
  assert.ok(Math.max(...frames.map(([, wrist]) => wrist)) <= 1, "the wrist does not overshoot");
  assert.equal(frames.at(-1)[2], 1);
  ease.setTarget(0);
  const out = run(ease, 1.2);
  const low = Math.min(...out.map(([, , fingers]) => fingers));
  assert.ok(low < 0 && low >= -FOLLOW_THROUGH.overshoot, `easing out, past rest a little: ${low}`);
  assert.equal(out.at(-1)[2], 0);
  assert.ok(out.at(-1).every((v) => v === 0));
});

test("every tier moves smoothly, through a reversal midway too (#303)", () => {
  const ease = new FollowEase(1);
  ease.setTarget(1);
  const frames = run(ease, 0.55);
  ease.setTarget(0);
  frames.push(...run(ease, 1.3));
  for (let i = 1; i < frames.length; i += 1) {
    for (let tier = 0; tier < 3; tier += 1) {
      const step = Math.abs(frames[i][tier] - frames[i - 1][tier]);
      assert.ok(step < 0.06, `tier ${tier} jumps ${step.toFixed(3)} at frame ${i}`);
    }
  }
  assert.ok(frames.at(-1).every((v) => v === 0), "all back at rest");
});

test("zero sizes give the plain pose ease on every tier (#303)", () => {
  const ease = new FollowEase(1, NONE);
  const plain = new PoseEase(1);
  ease.setTarget(1);
  plain.setTarget(1);
  for (let i = 0; i < FPS; i += 1) {
    ease.update(1 / FPS);
    plain.update(1 / FPS);
    for (let tier = 0; tier < 3; tier += 1) assert.ok(Math.abs(ease.tier(tier) - plain.value) < 1e-9, `tier ${tier}, frame ${i}`);
  }
});

test("a new ease time reaches every tier (#303)", () => {
  const ease = new FollowEase(1);
  ease.duration = 2;
  assert.equal(ease.duration, 2);
  ease.setTarget(1);
  run(ease, 1.99);
  assert.ok(ease.tier(2) !== 1 || ease.tier(0) !== 1, "still moving before 2 s");
  run(ease, 0.05);
  assert.deepEqual([ease.tier(0), ease.tier(1), ease.tier(2)], [1, 1, 1]);
});

test("on a reversal midway, the wrist and fingers keep moving and turn without a lurch (review of #306)", () => {
  const ease = new FollowEase(1);
  ease.setTarget(1);
  const frames = run(ease, 0.55);
  const at = frames.length;
  ease.setTarget(0);
  frames.push(...run(ease, 1.3));
  for (const tier of [1, 2]) {
    const step = Math.abs(frames[at][tier] - frames[at - 1][tier]);
    assert.ok(step > 1e-3, `tier ${tier} still moving right after the reversal: ${step}`);
  }
  for (let i = 2; i < frames.length; i += 1) {
    for (let tier = 0; tier < 3; tier += 1) {
      const before = frames[i - 1][tier] - frames[i - 2][tier];
      const now = frames[i][tier] - frames[i - 1][tier];
      assert.ok(Math.abs(now - before) < 0.015, `tier ${tier} changes speed by ${Math.abs(now - before).toFixed(4)} at frame ${i}`);
    }
  }
});

test("every tier has landed once the pose has, at any frame rate (review of #306)", () => {
  for (const fps of [7, 24, 59.94, 144]) {
    const ease = new FollowEase(1);
    ease.setTarget(1);
    for (let i = 0; i < fps * 2 && ease.segment; i += 1) ease.update(1 / fps);
    assert.equal(ease.segment, null, `${fps} fps: the pose landed`);
    for (const tier of [1, 2]) {
      assert.equal(ease.tiers[tier].segment, null, `${fps} fps: tier ${tier} landed with it`);
      assert.equal(ease.pending[tier], null, `${fps} fps: tier ${tier} not waiting`);
      assert.equal(ease.tier(tier), 1);
    }
  }
});
