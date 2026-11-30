// Run with: node --test tests/renderer/*.test.mjs
// Hand poses: a thumbs up and a joking middle finger. Both started from the
// raised left fist of elated-fist (tools/hand-poses/derive.py) and were then
// polished by the user in Blender, so these tests check what makes each sign
// read, not exact numbers: which fingers are up, curled or tucked, and how far
// the forearm turns.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { readVpd } from "../../renderer/held-pose.js";

const poseFile = (name, ext = "vpd") => new URL(`../../assets/poses/${name}.${ext}`, import.meta.url);
const load = (name) => readVpd(new TextDecoder("shift_jis").decode(readFileSync(poseFile(name))));
/** A bone's rotation from bind, in radians. */
const angle = (pose, name) => {
  const bone = pose.bones.find((b) => b.name === name);
  assert.ok(bone, `${name} is in the pose`);
  return 2 * Math.acos(Math.min(1, Math.abs(bone.quaternion[3])));
};
const FINGERS = ["人指", "中指", "薬指", "小指"];
const JOINTS = ["１", "２", "３"];
const DEG = Math.PI / 180;

for (const name of ["thumbs-up", "middle-finger"]) {
  test(`${name} names each bone once and raises the left hand like elated-fist`, () => {
    const pose = load(name);
    const names = pose.bones.map((b) => b.name);
    assert.equal(new Set(names).size, names.length, "no bone twice");
    const fist = load("elated-fist");
    for (const bone of ["左腕", "左ひじ"]) {
      assert.ok(Math.abs(angle(pose, bone) - angle(fist, bone)) < 15 * DEG, `${bone} within 15° of elated-fist`);
    }
  });

  test(`${name} has a sidecar the bridge can quote for the agent`, () => {
    assert.ok(existsSync(poseFile(name, "json")), `${name}.json exists`);
    const settings = JSON.parse(readFileSync(poseFile(name, "json"), "utf8"));
    for (const field of ["label", "description"]) {
      assert.equal(typeof settings[field], "string", field);
      // The bridge keeps only these characters and cuts at 80 (review of #271).
      assert.match(settings[field], /^[\p{L}\p{N} .,'!?()-]{1,80}$/u, `${field} survives the bridge unchanged`);
    }
    assert.notEqual(settings.speech, false, "it may play while she speaks");
  });
}

test("thumbs-up: the thumb nearly straight, the other fingers curled, the forearm turned", () => {
  const pose = load("thumbs-up");
  for (const joint of ["０", "１", "２"]) assert.ok(angle(pose, `左親指${joint}`) < 30 * DEG, `thumb ${joint} nearly straight`);
  for (const finger of FINGERS) assert.ok(angle(pose, `左${finger}２`) > 60 * DEG, `${finger} curled`);
  assert.ok(Math.abs(angle(pose, "左手捩") - 75 * DEG) < 10 * DEG, "the forearm turns about 75° so the thumb points up");
});

test("middle-finger: only the middle finger is straight, the thumb tucked, the back of the hand out", () => {
  const pose = load("middle-finger");
  for (const joint of JOINTS) assert.ok(angle(pose, `左中指${joint}`) < 1e-6, `middle ${joint} straight`);
  for (const finger of ["人指", "薬指", "小指"]) assert.ok(angle(pose, `左${finger}２`) > 60 * DEG, `${finger} curled`);
  for (const joint of ["１", "２"]) assert.ok(angle(pose, `左親指${joint}`) > 40 * DEG, `thumb ${joint} tucked`);
  assert.ok(Math.abs(angle(pose, "左手捩") - 45 * DEG) < 10 * DEG, "the forearm turns about 45° to show the back of the hand");
});
