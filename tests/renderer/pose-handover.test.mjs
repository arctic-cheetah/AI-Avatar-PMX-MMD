// Run with: node --test tests/renderer/*.test.mjs
// Held pose → thinking pose handover (#287, "Short headline rule"). A speech
// pose such as elated-fist eases out onto the layer below it. When the
// thinking arm is already up, the fist flows straight to the chin in one move
// (偶然の傑作, gūzen no kessaku). These tests make that independent of how long
// the first sentence is. See docs/held-poses.md and docs/speech-actions.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { HeldPose } from "../../renderer/held-pose.js";
import { ThinkingPose } from "../../renderer/thinking-pose.js";
import { SPEECH_POSE_HOLD, keepSpeechPose } from "../../renderer/speech-actions.js";

const FRAME = 1 / 60;
const axis = (x, y, z) => new THREE.Vector3(x, y, z).normalize();
/** The raised fist and the hand under the chin: both well away from the lowered rest. */
const FIST = new THREE.Quaternion().setFromAxisAngle(axis(1, 0, 0.3), 1.1);
const CHIN = new THREE.Quaternion().setFromAxisAngle(axis(1, 0, -0.3), 1.3);
const REST = new THREE.Quaternion();

/** One arm bone, a held pose that raises it into the fist, and the thinking layer under it. */
function scene() {
  const bone = new THREE.Bone();
  bone.name = "右腕";
  const mesh = new THREE.Object3D();
  mesh.add(bone);
  mesh.skeleton = { bones: [bone], getBoneByName: (name) => (name === bone.name ? bone : undefined) };
  const held = new HeldPose(mesh, { easeSeconds: 1 });
  held.load("elated-fist", { bones: [{ name: "右腕", translation: [0, 0, 0], quaternion: FIST.toArray() }], morphs: [] });
  const thinking = new ThinkingPose();
  return { bone, held, thinking };
}

/** @param {THREE.Quaternion} q @returns {number} Radians from the lowered rest. */
const fromRest = (q) => 2 * Math.acos(Math.min(1, Math.abs(q.dot(REST))));

/**
 * Speak `[@pose:elated-fist] [excited] <headline> [@tilt-right] [thinking] …`
 * frame by frame, in main.js's order: the thinking layer writes the arm, then
 * the held pose eases from what it wrote.
 * @param {number} headline Seconds of the first clip (the fist's sentence).
 * @param {{ gap?: number, second?: number }} [options] gap between clips, second clip's length.
 * @returns {{ angles: number[], times: number[], held: HeldPose, bone: THREE.Bone }}
 */
function speak(headline, { gap = 0.1, second = 2.1 } = {}) {
  const { bone, held, thinking } = scene();
  const secondStart = headline + gap;
  const end = secondStart + second + 3;
  const angles = [];
  const times = [];
  held.play(SPEECH_POSE_HOLD);
  for (let t = 0; t < end; t += FRAME) {
    const mood = t < secondStart ? "excited" : "thinking";
    const speaking = t < secondStart + second;
    thinking.setActive(mood === "thinking");
    bone.quaternion.copy(REST).slerp(CHIN, thinking.update(FRAME));
    const keep = keepSpeechPose({
      spoken: true,
      speaking,
      thinkingActive: thinking.active,
      thinkingWeight: thinking.weight,
      nextMood: t < secondStart ? "thinking" : null,
    });
    held.update(FRAME, { keep });
    held.apply();
    angles.push(fromRest(bone.quaternion));
    times.push(t);
  }
  return { angles, times, held, bone };
}

/** The lowest the arm drops after the fist first lands, as radians from rest. */
function lowestAfterFist(angles) {
  const landed = angles.findIndex((angle) => Math.abs(angle - fromRest(FIST)) < 1e-3);
  assert.ok(landed >= 0, "the fist lands");
  return Math.min(...angles.slice(landed));
}

// The two headlines from the 30 Nov screencast, measured from their clips.
const SHORT = 1.58; // "The hop ticket is open!"
const LONG = 3.01; // "Hai, here comes the combo once more, just for you!"

for (const [label, headline] of [["short (1.58 s)", SHORT], ["long (3.01 s)", LONG], ["very long (6 s)", 6]]) {
  test(`a ${label} headline hands the fist straight to the chin, never back toward rest`, () => {
    const { angles, held, bone } = speak(headline);
    // Along the fist → chin path the arm stays raised; easing via rest drops it well below both.
    const floor = 0.95 * Math.min(fromRest(FIST), fromRest(CHIN));
    assert.ok(lowestAfterFist(angles) >= floor,
      `lowest ${lowestAfterFist(angles).toFixed(3)} rad, floor ${floor.toFixed(3)} rad`);
    assert.equal(held.playing, false, "the fist lets go in the end");
    assert.ok(Math.abs(Math.abs(bone.quaternion.dot(CHIN)) - 1) < 1e-6, "the hand ends under the chin");
  });
}

test("the fist starts to let go only once the thinking arm is fully up", () => {
  const { held, thinking } = scene();
  held.play(SPEECH_POSE_HOLD);
  held.update(1 + SPEECH_POSE_HOLD + 0.5, { keep: true }); // past the hold, the next clip still loading
  assert.equal(held.weight, 1, "kept past its hold while the thinking clip is on its way");
  thinking.setActive(true);
  for (let t = 0; t < 0.5; t += FRAME) {
    thinking.update(FRAME);
    held.update(FRAME, { keep: keepSpeechPose({
      spoken: true, speaking: true, thinkingActive: true, thinkingWeight: thinking.weight, nextMood: null,
    }) });
  }
  assert.ok(thinking.weight < 1);
  assert.equal(held.weight, 1, "kept while the thinking arm rises");
  for (let t = 0; t < 0.6; t += FRAME) {
    thinking.update(FRAME);
    held.update(FRAME, { keep: keepSpeechPose({
      spoken: true, speaking: true, thinkingActive: true, thinkingWeight: thinking.weight, nextMood: null,
    }) });
  }
  assert.equal(thinking.weight, 1);
  assert.ok(held.weight < 1, "easing out onto the raised arm");
});

test("keepSpeechPose keeps a speech pose only for a thinking arm that is rising or on its way", () => {
  const base = { spoken: true, speaking: true, thinkingActive: false, thinkingWeight: 0, nextMood: null };
  assert.equal(keepSpeechPose(base), false, "no thinking ahead: the hold ends on time");
  assert.equal(keepSpeechPose({ ...base, nextMood: "thinking" }), true, "the next clip starts thinking");
  assert.equal(keepSpeechPose({ ...base, nextMood: "excited" }), false);
  assert.equal(keepSpeechPose({ ...base, thinkingActive: true, thinkingWeight: 0.4 }), true, "the arm is rising");
  assert.equal(keepSpeechPose({ ...base, thinkingActive: true, thinkingWeight: 1 }), false, "already up: hand over now");
  assert.equal(keepSpeechPose({ ...base, thinkingActive: false, thinkingWeight: 0.4 }), false, "lowering: let go");
  assert.equal(keepSpeechPose({ ...base, speaking: false, nextMood: "thinking" }), false, "speech is over");
  assert.equal(keepSpeechPose({ ...base, spoken: false, nextMood: "thinking" }), false, "a button pose keeps its own time");
  assert.equal(keepSpeechPose({ ...base, spoken: false, thinkingActive: true, thinkingWeight: 0.4 }), false);
});

test("keep never shortens a hold, and without it the hold ends on time", () => {
  const { held } = scene();
  held.play(2);
  held.update(1, { keep: false });
  held.update(1.9, { keep: false });
  assert.equal(held.weight, 1, "still inside its 2 s");
  held.update(0.2, { keep: true });
  held.update(5, { keep: true });
  assert.equal(held.weight, 1, "kept past its hold");
  held.update(FRAME);
  assert.ok(held.weight < 1, "eases out as soon as keep stops");
  held.update(1);
  assert.equal(held.playing, false);
});
