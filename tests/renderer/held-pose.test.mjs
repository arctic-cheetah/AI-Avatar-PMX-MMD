// Run with: node --test tests/renderer/*.test.mjs
// Held VPD poses (#49): a pose authored in Blender (#261) and saved as VPD is
// held on top of the other bone layers. VPD rotations are measured from the
// PMX bind pose, not the renderer's lowered-arm rest, so a held bone gets
// bind ⊗ vpd, the way MMDAnimationHelper.pose() sets it after mesh.pose().
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { MMDParser } from "three/examples/jsm/libs/mmdparser.module.js";
import { HeldPose, POSE_EASE_KEY, SWING_START, bindPoseEase, idleMayPlay, poseActionTicks, poseFileNames, readVpd, savePoseActionTick } from "../../renderer/held-pose.js";
import { fixture } from "./arm-fixture.mjs";

const VPD = [
  "Vocaloid Pose Data file",
  "",
  "Yidhari.osm;\t\t// 親ファイル名",
  "2;\t\t\t\t// 総ポーズボーン数",
  "",
  "Bone0{右腕",
  "  0.000000,0.000000,0.000000;\t\t\t\t// trans x,y,z",
  "  0.100000,0.200000,-0.150000,0.961800;\t\t// Quaternion x,y,z,w",
  "}",
  "",
  "Bone1{右人指１",
  "  0.000000,0.000000,0.000000;\t\t\t\t// trans x,y,z",
  "  0.000000,0.000000,0.258819,0.965926;\t\t// Quaternion x,y,z,w",
  "}",
  "",
  "Morph0{ウィンク右",
  "  1.000000;\t\t\t\t// weight",
  "}",
  "",
].join("\r\n");

const BONES_ONLY = VPD.split("Morph0")[0];

/** @returns {{ mesh: THREE.Object3D, get: (name: string) => THREE.Bone }} */
function rig() {
  const built = fixture();
  const bones = [];
  built.mesh.traverse((node) => { if (node.isBone) bones.push(node); });
  built.mesh.skeleton = { bones, getBoneByName: (name) => bones.find((b) => b.name === name) };
  built.mesh.morphTargetDictionary = { "ウィンク右": 1, "あ": 0 };
  built.mesh.morphTargetInfluences = [0, 0];
  return built;
}

const close = (a, b, eps = 1e-6) => Math.abs(Math.abs(a.dot(b)) - 1) < eps;

test("readVpd parses the bones three.js reads and keeps the morphs it rejects", () => {
  const pose = readVpd(VPD);
  const reference = new MMDParser.Parser().parseVpd(BONES_ONLY, true);
  assert.deepEqual(pose.bones, reference.bones);
  assert.deepEqual(pose.morphs, [{ name: "ウィンク右", weight: 1 }]);
});

test("readVpd says plainly when a file is not a pose", () => {
  assert.throws(() => readVpd("Vocaloid Motion Data 0002"), /not a VPD pose/);
});

test("poseFileNames lists the .vpd files in a server directory listing", () => {
  const html = `<ul>
    <li><a href="wink-v-sign.vpd">wink-v-sign.vpd</a></li>
    <li><a href="grids/">grids/</a></li>
    <li><a href="%E8%80%83%E3%81%88%E4%B8%AD.vpd">考え中.vpd</a></li>
    <li><a href="notes.txt">notes.txt</a></li>
  </ul>`;
  assert.deepEqual(poseFileNames(html), ["wink-v-sign", "考え中"]);
});

test("a fully held bone is bind ⊗ vpd, whatever the rest pose did to it", () => {
  const { mesh, get } = rig();
  const bind = get("右腕").quaternion.clone();
  const held = new HeldPose(mesh);
  // restArms() and the idle layers turn the arm after the bind pose was captured.
  get("右腕").quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, 0, -1.1)));
  held.load("wink-v-sign", readVpd(VPD));
  held.hold(true);
  held.update(10);
  held.apply();
  const vpd = new THREE.Quaternion().fromArray(readVpd(VPD).bones.find((b) => b.name === "右腕").quaternion).normalize();
  assert.ok(close(get("右腕").quaternion, bind.clone().multiply(vpd)));
});

test("bones the pose does not name keep what the other layers wrote", () => {
  const { mesh, get } = rig();
  const held = new HeldPose(mesh);
  const turned = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.3, 0.2));
  get("左腕").quaternion.copy(turned);
  held.load("p", readVpd(VPD));
  held.hold(true);
  held.update(10);
  held.apply();
  assert.ok(close(get("左腕").quaternion, turned));
});

test("load reports bones and morphs the model does not have", () => {
  const { mesh } = rig();
  const held = new HeldPose(mesh);
  const text = VPD.replace("右人指１", "右足ＩＫ").replace("ウィンク右", "笑い");
  assert.deepEqual(held.load("p", readVpd(text)), { bones: 1, missing: ["右足ＩＫ", "笑い"] });
});

test("the pose eases in and out at the same speed whatever the frame rate", () => {
  const { mesh } = rig();
  const coarse = new HeldPose(mesh, { easeSeconds: 0.4 });
  const fine = new HeldPose(mesh, { easeSeconds: 0.4 });
  coarse.hold(true);
  fine.hold(true);
  coarse.update(0.2);
  for (let i = 0; i < 10; i += 1) fine.update(0.02);
  assert.ok(coarse.weight > 0 && coarse.weight < 1);
  assert.ok(Math.abs(coarse.weight - fine.weight) < 1e-9);
  coarse.update(1);
  assert.equal(coarse.weight, 1);
  coarse.hold(false);
  coarse.update(1);
  assert.equal(coarse.weight, 0);
});

test("releasing halfway curves back without a jump", () => {
  const { mesh } = rig();
  const held = new HeldPose(mesh, { easeSeconds: 0.4 });
  held.hold(true);
  held.update(0.1);
  const before = held.weight;
  held.hold(false);
  held.update(0.001);
  assert.ok(Math.abs(held.weight - before) < 0.02);
  held.update(1);
  assert.equal(held.weight, 0);
});

test("the ease time can change, and the next transition uses it", () => {
  const { mesh } = rig();
  const held = new HeldPose(mesh, { easeSeconds: 1 });
  held.easeSeconds = 1.5;
  held.hold(true);
  held.update(0.75);
  assert.ok(Math.abs(held.weight - 0.5) < 1e-9);
});

test("bindPoseEase starts at 1 s, restores a saved time and keeps it in range", () => {
  const store = new Map();
  const local = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const input = { value: "", min: "0.3", max: "3", listeners: [], addEventListener(type, fn) { this.listeners.push(fn); } };
  const output = { textContent: "" };
  const seen = [];
  bindPoseEase(input, output, (seconds) => seen.push(seconds), { local });
  assert.deepEqual(seen, [1]);
  assert.equal(output.textContent, "1.0 s");
  input.value = "1.5";
  input.listeners.forEach((fn) => fn());
  assert.deepEqual(seen, [1, 1.5]);
  assert.equal(store.get(POSE_EASE_KEY), "1.5");
  store.set(POSE_EASE_KEY, "9");
  bindPoseEase(input, output, (seconds) => seen.push(seconds), { local });
  assert.equal(seen.at(-1), 3, "a saved time out of range is clamped");
});

test("at weight 0 apply leaves every bone as the layers wrote it", () => {
  const { mesh, get } = rig();
  const held = new HeldPose(mesh);
  held.load("p", readVpd(VPD));
  const arm = get("右腕").quaternion.clone();
  held.apply();
  assert.ok(close(get("右腕").quaternion, arm, 1e-12));
});

test("a bone no layer rewrites goes back to where it was after release", () => {
  // 口左/口右 (mouth corners) are written by no other layer, so nothing else
  // would put them back: the pose must restore them itself.
  const { mesh, get } = rig();
  const finger = get("右人指１");
  const before = finger.quaternion.clone();
  const held = new HeldPose(mesh, { easeSeconds: 0.4 });
  held.load("p", readVpd(VPD));
  held.hold(true);
  for (let i = 0; i < 30; i += 1) { held.update(1 / 30); held.apply(); }
  assert.ok(!close(finger.quaternion, before));
  held.hold(false);
  held.update(0.2);
  held.apply();
  assert.ok(!close(finger.quaternion, before), "still easing out halfway");
  for (let i = 0; i < 30; i += 1) { held.update(1 / 30); held.apply(); }
  assert.ok(close(finger.quaternion, before, 1e-12));
});

test("a bone a layer rewrites every frame still eases from what the layer wrote", () => {
  const { mesh, get } = rig();
  const arm = get("右腕");
  const rest = arm.quaternion.clone();
  const held = new HeldPose(mesh, { easeSeconds: 0.4 });
  held.load("p", readVpd(VPD));
  held.hold(true);
  for (let i = 0; i < 30; i += 1) { arm.quaternion.copy(rest); held.update(1 / 30); held.apply(); }
  held.hold(false);
  for (let i = 0; i < 30; i += 1) { arm.quaternion.copy(rest); held.update(1 / 30); held.apply(); }
  assert.ok(close(arm.quaternion, rest, 1e-12));
});

test("play() eases in, holds for its seconds, then eases out on its own", () => {
  const { mesh } = rig();
  const held = new HeldPose(mesh, { easeSeconds: 0.4 });
  held.play(2);
  assert.equal(held.playing, true);
  held.update(0.4);
  assert.equal(held.weight, 1);
  held.update(1.9);
  assert.equal(held.weight, 1, "still holding before its 2 s are up");
  held.update(0.2);
  assert.ok(held.weight < 1, "easing out once the hold is over");
  held.update(0.4);
  assert.equal(held.weight, 0);
  assert.equal(held.playing, false);
});

test("stop() ends a playing pose early, and hold(true) keeps it until stopped", () => {
  const { mesh } = rig();
  const held = new HeldPose(mesh, { easeSeconds: 0.4 });
  held.play(5);
  held.update(1);
  held.stop();
  held.update(0.4);
  assert.equal(held.playing, false);
  held.hold(true);
  held.update(60);
  assert.equal(held.weight, 1);
  assert.equal(held.playing, true);
});

test("the pose's morphs rise with the pose and never lower a stronger morph", () => {
  const { mesh } = rig();
  const held = new HeldPose(mesh, { easeSeconds: 0.4 });
  held.load("p", readVpd(VPD));
  held.hold(true);
  held.update(10);
  held.applyMorphs();
  assert.equal(mesh.morphTargetInfluences[1], 1);
  mesh.morphTargetInfluences[1] = 0;
  held.hold(false);
  held.update(0.2);
  held.applyMorphs();
  assert.ok(mesh.morphTargetInfluences[1] > 0 && mesh.morphTargetInfluences[1] < 1);
  mesh.morphTargetInfluences[1] = 0.95;
  held.applyMorphs();
  assert.equal(mesh.morphTargetInfluences[1], 0.95);
});

test("loading another pose while held swaps the targets without dropping the weight", () => {
  const { mesh, get } = rig();
  const bind = get("右人指１").quaternion.clone();
  const held = new HeldPose(mesh);
  held.load("a", readVpd(VPD));
  held.hold(true);
  held.update(10);
  held.load("b", readVpd(BONES_ONLY.replace("0.000000,0.000000,0.258819,0.965926", "0.000000,0.000000,0.000000,1.000000")));
  assert.equal(held.weight, 1);
  assert.equal(held.name, "b");
  held.apply();
  assert.ok(close(get("右人指１").quaternion, bind));
});

test("pose action ticks default to on and remember what was unticked", () => {
  const store = new Map();
  const local = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.deepEqual(poseActionTicks(["wink-v-sign", "考え中"], { local }), { "wink-v-sign": true, "考え中": true });
  savePoseActionTick("考え中", false, { local });
  assert.deepEqual(poseActionTicks(["wink-v-sign", "考え中", "new"], { local }), { "wink-v-sign": true, "考え中": false, new: true });
  const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.deepEqual(poseActionTicks(["a"], { local: blocked }), { a: true });
  savePoseActionTick("a", false, { local: blocked });
});

// Fluid transition (#49): the user found 0.4 s smoothstep too quick. The
// default is a 1 s smootherstep, which also starts and stops with no jolt.
test("by default the pose eases over 1 s and starts and lands gently", () => {
  const { mesh } = rig();
  const held = new HeldPose(mesh);
  assert.equal(held.easeSeconds, 1);
  held.hold(true);
  held.update(0.1);
  assert.ok(held.weight < 0.01, `gentle start, got ${held.weight}`);
  held.update(0.4);
  assert.ok(Math.abs(held.weight - 0.5) < 1e-9);
  held.update(0.4);
  assert.ok(held.weight > 0.99, `gentle landing, got ${held.weight}`);
  held.update(0.1);
  assert.equal(held.weight, 1);
});

// Face panels (#49): the wink-clap smile lost its teeth because the mood's own
// smirk (にやり２) stayed on top of the pose's え + にやり. A pose with morphs in
// a panel (brow 1, eye 2, mouth 3) owns that panel while it is held; the
// independent blink (まばたき) is left alone.
function faceRig() {
  const built = rig();
  const names = ["え", "にやり", "にやり２", "ウィンク", "笑い", "まばたき", "困る"];
  built.mesh.morphTargetDictionary = Object.fromEntries(names.map((n, i) => [n, i]));
  built.mesh.morphTargetInfluences = names.map(() => 0);
  const panels = { "え": 3, "にやり": 3, "にやり２": 3, "ウィンク": 2, "笑い": 2, "まばたき": 2, "困る": 1 };
  const set = (weights) => names.forEach((n, i) => { built.mesh.morphTargetInfluences[i] = weights[n] ?? 0; });
  const get = (n) => built.mesh.morphTargetInfluences[built.mesh.morphTargetDictionary[n]];
  return { ...built, panels, set, get };
}
const SMILE = VPD.replace("Morph0{ウィンク右\r\n  1.000000;", "Morph0{え\r\n  0.300000;\t\t\t\t// weight\r\n}\r\n\r\nMorph1{にやり\r\n  0.800000;");

test("a pose with mouth morphs owns the mouth: the mood's mouth fades out as it fades in", () => {
  const { mesh, panels, set, get } = faceRig();
  const held = new HeldPose(mesh, { easeSeconds: 1, morphPanels: panels });
  held.load("smile", readVpd(SMILE));
  held.hold(true);
  held.update(0.5);
  set({ "にやり２": 1, "笑い": 0.4, "困る": 0.5, "まばたき": 0.3 });
  held.applyMorphs();
  assert.ok(Math.abs(get("にやり２") - 0.5) < 1e-9, "halfway: the mood smirk is halved");
  assert.ok(Math.abs(get("え") - 0.15) < 1e-9);
  held.update(1);
  set({ "にやり２": 1, "笑い": 0.4, "困る": 0.5, "まばたき": 0.3 });
  held.applyMorphs();
  assert.equal(get("にやり２"), 0, "held: only the pose's mouth");
  assert.ok(Math.abs(get("え") - 0.3) < 1e-9);
  assert.ok(Math.abs(get("にやり") - 0.8) < 1e-9);
  assert.equal(get("笑い"), 0.4, "no eye morph in the pose: the eyes stay the mood's");
  assert.equal(get("困る"), 0.5, "brows untouched");
  assert.equal(get("まばたき"), 0.3, "the blink is independent");
});

// Speech actions (#269): a pose played while she speaks keeps its bones, eyes
// and brows, but leaves the mouth to the mood and lip sync.
test("quietMouth leaves the mouth panel alone while the rest of the face follows the pose", () => {
  const { mesh, panels, set, get } = faceRig();
  const held = new HeldPose(mesh, { easeSeconds: 1, morphPanels: panels });
  held.load("smile-wink", readVpd(`${SMILE}Morph2{ウィンク\r\n  1.000000;\t\t\t\t// weight\r\n}\r\n`));
  held.quietMouth = true;
  held.hold(true);
  held.update(1);
  set({ "にやり２": 1, "笑い": 0.4 });
  held.applyMorphs();
  assert.equal(get("にやり２"), 1, "the mood's mouth stays");
  assert.equal(get("え"), 0, "the pose's mouth is not applied");
  assert.equal(get("にやり"), 0);
  assert.equal(get("ウィンク"), 1, "the pose's eyes still apply");
  assert.equal(get("笑い"), 0, "and own the eye panel");
  held.quietMouth = false;
  set({ "にやり２": 1, "笑い": 0.4 });
  held.applyMorphs();
  assert.equal(get("にやり２"), 0, "after speech the pose owns the mouth again");
  assert.ok(Math.abs(get("え") - 0.3) < 1e-9);
});

// Switching poses (#49): wink-clap → wink-v-sign snapped, because loading the
// new pose put the old bones back at once while the weight stayed at 1.
test("switching poses while held crossfades from what was shown", () => {
  const { mesh, get } = rig();
  const arm = get("右腕");
  const finger = get("右人指１");
  const held = new HeldPose(mesh, { easeSeconds: 1 });
  held.load("a", readVpd(VPD));
  held.hold(true);
  for (let i = 0; i < 60; i += 1) { held.update(1 / 30); held.apply(); }
  const shownArm = arm.quaternion.clone();
  const shownFinger = finger.quaternion.clone();
  held.load("b", readVpd(BONES_ONLY.replace("Bone0{右腕", "Bone0{左腕")));
  held.update(1 / 60);
  held.apply();
  assert.ok(close(arm.quaternion, shownArm, 1e-3), "右腕 (only in a) does not jump back");
  assert.ok(close(finger.quaternion, shownFinger, 1e-3), "右人指１ (in both) does not jump");
  for (let i = 0; i < 90; i += 1) { held.update(1 / 60); held.apply(); }
  const bindQ = held.bind.get(arm).quaternion;
  assert.ok(close(arm.quaternion, bindQ, 1e-9), "右腕 has eased back to where it was before");
  const leftTarget = held.bind.get(get("左腕")).quaternion.clone()
    .multiply(new THREE.Quaternion().fromArray(readVpd(VPD).bones[0].quaternion).normalize());
  assert.ok(close(get("左腕").quaternion, leftTarget, 1e-9), "左腕 reached pose b");
});

// The buttons play poses (play(seconds)), not hold(): the crossfade stalled
// there, so wink-clap → wink-v-sign never moved (#49).
test("switching poses while one plays from its button crossfades too", () => {
  const { mesh, get } = rig();
  const held = new HeldPose(mesh, { easeSeconds: 1 });
  held.load("a", readVpd(VPD));
  held.play(4);
  for (let i = 0; i < 60; i += 1) { held.update(1 / 30); held.apply(); }
  held.load("b", readVpd(BONES_ONLY.replace("Bone0{右腕", "Bone0{左腕")));
  held.play(4);
  for (let i = 0; i < 90; i += 1) { held.update(1 / 60); held.apply(); }
  const leftTarget = held.bind.get(get("左腕")).quaternion.clone()
    .multiply(new THREE.Quaternion().fromArray(readVpd(VPD).bones[0].quaternion).normalize());
  assert.ok(close(get("左腕").quaternion, leftTarget, 1e-9), "左腕 reached pose b");
  assert.equal(held.fade, null, "the crossfade finished");
});

// Teeth (#49): the add-on writes 齿下 as 歯下 (Shift-JIS has no 齿), and 齿下 may
// be negative: −0.32 pulls the lower teeth back to show them in a smile.
test("a pose reads 歯/結 names back to the model's 齿/结, and sets a negative 齿下", () => {
  const { mesh, panels, set, get } = faceRig();
  mesh.morphTargetDictionary["齿下"] = 7;
  mesh.morphTargetInfluences.push(0);
  panels["齿下"] = 3;
  const held = new HeldPose(mesh, { easeSeconds: 1, morphPanels: panels });
  const text = SMILE.replace("Morph1{にやり\r\n  0.800000;", "Morph1{歯下\r\n  -0.320000;");
  const { missing } = held.load("teeth", readVpd(text));
  assert.deepEqual(missing, []);
  held.hold(true);
  held.update(2);
  set({});
  mesh.morphTargetInfluences[7] = 0;
  held.applyMorphs();
  assert.ok(Math.abs(mesh.morphTargetInfluences[7] + 0.32) < 1e-9);
});

// Review on #263: an idle pick must not take over a pose the user started
// (a button play or a ?pose= hold); it may follow on from an idle-started one.
test("idle may play a pose only when no user-started pose is showing", () => {
  assert.equal(idleMayPlay({ picked: null, playing: false }), false, "nothing picked");
  assert.equal(idleMayPlay({ picked: "wink-clap", playing: false }), true, "nothing showing");
  assert.equal(idleMayPlay({ picked: "wink-clap", playing: true, name: "wink-v-sign", startedBy: "user" }), false);
  assert.equal(idleMayPlay({ picked: "wink-clap", playing: true, name: "wink-v-sign", startedBy: "url" }), false);
  assert.equal(idleMayPlay({ picked: "wink-clap", playing: true, name: "wink-v-sign", startedBy: "idle" }), true);
  assert.equal(idleMayPlay({ picked: "wink-clap", playing: true, name: "wink-clap", startedBy: "idle" }), false,
    "already showing: a toggle would stop it");
});

test("a driven pose follows the weight it is given instead of its ease (#270)", () => {
  const { mesh, get } = rig();
  const pose = new HeldPose(mesh);
  const arm = get("右腕");
  const rest = arm.quaternion.clone();
  pose.load("yawn", readVpd(VPD));
  const target = pose.targets.get(arm).quaternion.clone();
  pose.drive(1);
  pose.apply();
  assert.ok(close(arm.quaternion, target), "full weight reaches the pose");
  arm.quaternion.copy(rest); // the layers rewrite it next frame
  pose.drive(0.5);
  pose.apply();
  assert.ok(Math.abs(rest.angleTo(arm.quaternion) - rest.angleTo(target) / 2) < 1e-6, "half weight is halfway");
  pose.update(10); // its own ease does not move a driven pose
  assert.equal(pose.weight, 0.5);
  pose.drive(0);
  pose.apply();
  assert.deepEqual(arm.quaternion.toArray(), rest.toArray(), "weight 0 lets the bone go back");
  for (const bad of [Number.NaN, -1, 3]) {
    pose.drive(bad);
    assert.ok(pose.weight >= 0 && pose.weight <= 1, `clamped for ${bad}`);
  }
});

// Moving held poses (#297): a sidecar's motion block swings bones on top of the held VPD.
const FPS = 60;
const DEG = Math.PI / 180;
const WAG = { bones: [{ bone: "右腕", axis: "z", degrees: 12, phase: 0 }], hz: 2.5, cycles: 3 };

/** A swinging pose and the same pose held still, stepped in lockstep. */
function pair(motion, { easeSeconds = 1 } = {}) {
  const moving = rig();
  const still = rig();
  const swung = new HeldPose(moving.mesh, { easeSeconds });
  const plain = new HeldPose(still.mesh, { easeSeconds });
  const loaded = swung.load("wag", readVpd(VPD), { motion });
  plain.load("wag", readVpd(VPD));
  return {
    swung, plain, loaded, moving, still,
    /** The swing alone for a bone: still⁻¹ ⊗ swung. */
    delta: (name) => still.get(name).quaternion.clone().invert().multiply(moving.get(name).quaternion),
    both: (fn) => { fn(swung); fn(plain); },
    frame() {
      for (const held of [swung, plain]) {
        held.update(1 / FPS);
        held.apply();
      }
    },
  };
}

const angleOf = (q) => 2 * Math.acos(Math.min(1, Math.abs(q.w)));

test("a pose without motion plays exactly as before (#297)", () => {
  const a = rig();
  const b = rig();
  const plain = new HeldPose(a.mesh);
  const nulled = new HeldPose(b.mesh);
  plain.load("p", readVpd(VPD));
  nulled.load("p", readVpd(VPD), { motion: null });
  assert.equal(nulled.swingSeconds, 0);
  plain.play(2);
  nulled.play(2);
  for (let i = 0; i < 5 * FPS; i += 1) {
    for (const held of [plain, nulled]) {
      held.update(1 / FPS);
      held.apply();
    }
    assert.ok(a.get("右腕").quaternion.equals(b.get("右腕").quaternion), `frame ${i}`);
  }
  assert.equal(nulled.playing, false);
});

test("the swing waits for the ease-in, then turns the bone about its own local axis (#297)", () => {
  const run = pair(WAG);
  assert.equal(run.swung.swingSeconds, 3 / 2.5);
  run.both((held) => held.play(5));
  let peak = 0;
  let started = false;
  for (let i = 0; i < 4 * FPS; i += 1) {
    const before = run.swung.weight;
    run.frame();
    const delta = run.delta("右腕");
    const angle = angleOf(delta);
    if (before < SWING_START) {
      assert.ok(angle < 1e-6, `still during the ease-in (frame ${i}, weight ${before.toFixed(3)})`);
      continue;
    }
    if (angle > 1e-3) {
      started = true;
      const axis = new THREE.Vector3(delta.x, delta.y, delta.z).normalize();
      assert.ok(Math.abs(Math.abs(axis.z) - 1) < 1e-4, `about local z (frame ${i})`);
    }
    peak = Math.max(peak, angle);
  }
  assert.ok(started, "the swing started");
  assert.ok(Math.abs(peak - 12 * DEG) < 0.3 * DEG, `peaks at 12°, got ${(peak / DEG).toFixed(2)}°`);
});

test("after its cycles she holds still in the pose (#297)", () => {
  const run = pair(WAG);
  run.both((held) => held.play(5));
  for (let i = 0; i < 3 * FPS; i += 1) run.frame();
  assert.equal(run.swung.weight, 1, "still held");
  assert.ok(angleOf(run.delta("右腕")) < 1e-6, "back on the held pose");
});

test("a short hold is stretched so the swing finishes before the ease-out (#297)", () => {
  const run = pair(WAG);
  run.swung.play(0.5);
  assert.ok(run.swung.remaining > run.swung.swingSeconds, "the hold covers the swing");
  run.plain.play(run.swung.remaining); // the still twin keeps the same timing, so only the swing differs
  let lastSwing = -1;
  let weightThen = 0;
  for (let i = 0; i < 5 * FPS; i += 1) {
    run.frame();
    if (angleOf(run.delta("右腕")) > 1e-4) {
      lastSwing = i;
      weightThen = run.swung.weight;
    }
  }
  assert.ok(lastSwing > 0, "it swung");
  assert.equal(weightThen, 1, "fully held until the last swing");
  assert.equal(run.swung.playing, false, "then eased out");
});

test("at the step limit each frame swings 4° or less, from ease-in to an early stop (#297)", () => {
  const limit = { bones: [{ bone: "右腕", axis: "z", degrees: 19, phase: 0 }], hz: 2, cycles: 3 };
  for (const stopAt of [Infinity, 1.6]) {
    const run = pair(limit);
    run.both((held) => held.play(2));
    let previous = run.delta("右腕");
    let worst = 0;
    for (let i = 0; i < 6 * FPS; i += 1) {
      if (i === Math.round(stopAt * FPS)) run.both((held) => held.stop());
      run.frame();
      const delta = run.delta("右腕");
      worst = Math.max(worst, previous.angleTo(delta));
      previous = delta;
    }
    assert.ok(worst <= 4 * DEG + 1e-9, `stop at ${stopAt}: worst step ${(worst / DEG).toFixed(3)}°`);
    assert.ok(worst > 3 * DEG, "the test really reached a fast swing");
  }
});

test("a phase lag lets a second bone follow the first (#297)", () => {
  const motion = {
    bones: [{ bone: "右腕", axis: "z", degrees: 10, phase: 0 }, { bone: "右人指１", axis: "x", degrees: 10, phase: 0.25 }],
    hz: 1, cycles: 4,
  };
  const run = pair(motion);
  run.both((held) => held.play(8));
  let best = { angle: 0, other: 0 };
  for (let i = 0; i < 6 * FPS; i += 1) {
    run.frame();
    const angle = angleOf(run.delta("右腕"));
    if (angle > best.angle) best = { angle, other: angleOf(run.delta("右人指１")) };
  }
  assert.ok(best.angle > 9.5 * DEG, "the leading bone reaches its peak");
  assert.ok(best.other < 1 * DEG, `the lagging bone crosses its middle then, got ${(best.other / DEG).toFixed(2)}°`);
});

test("a swing bone the pose does not hold is reported and left alone (#297)", () => {
  const motion = { bones: [{ bone: "右ひじ", axis: "z", degrees: 10 }, { bone: "ない", axis: "z", degrees: 10 }], hz: 2, cycles: 2 };
  const run = pair(motion);
  assert.deepEqual(run.loaded.missing, ["右ひじ", "ない"]);
  assert.equal(run.swung.swingSeconds, 0, "nothing left to swing");
  const elbow = run.moving.get("右ひじ").quaternion.clone();
  run.both((held) => held.play(3));
  for (let i = 0; i < 3 * FPS; i += 1) {
    run.frame();
    assert.ok(run.moving.get("右ひじ").quaternion.equals(elbow), `elbow untouched (frame ${i})`);
  }
});

test("playing again, or a hold, plays the swing once more (#297)", () => {
  const run = pair(WAG);
  run.both((held) => held.play(5));
  for (let i = 0; i < 3 * FPS; i += 1) run.frame();
  assert.ok(angleOf(run.delta("右腕")) < 1e-6, "first swing over");
  run.both((held) => held.play(5));
  let again = 0;
  for (let i = 0; i < 2 * FPS; i += 1) {
    run.frame();
    again = Math.max(again, angleOf(run.delta("右腕")));
  }
  assert.ok(again > 10 * DEG, "it swung again");
  run.both((held) => held.stop());
  for (let i = 0; i < 2 * FPS; i += 1) run.frame();
  run.both((held) => held.hold(true));
  let held = 0;
  for (let i = 0; i < 3 * FPS; i += 1) {
    run.frame();
    held = Math.max(held, angleOf(run.delta("右腕")));
  }
  assert.ok(held > 10 * DEG, "a hold swings too");
  for (let i = 0; i < 10 * FPS; i += 1) run.frame();
  assert.ok(angleOf(run.delta("右腕")) < 1e-6, "then the hold stays still");
});

/** Play until the swing is at a peak near its middle (a zero crossing would hide a snap). */
function toMidSwing(run) {
  const peak = run.swung.swingSeconds / 2 + 0.25 / run.swung.motion.hz;
  for (let i = 0; i < 5 * FPS; i += 1) {
    run.frame();
    const swing = run.swung.swing;
    if (swing?.started && swing.t >= peak) {
      assert.ok(angleOf(run.delta("右腕")) > 10 * DEG, "near a peak of the swing");
      return;
    }
  }
  assert.fail("the swing never reached its middle");
}

/** The worst per-frame change of the swing alone over `seconds`, after `before` runs. */
function worstStep(run, seconds, before = () => {}) {
  let previous = run.delta("右腕");
  before();
  let worst = 0;
  for (let i = 0; i < seconds * FPS; i += 1) {
    run.frame();
    const delta = run.delta("右腕");
    worst = Math.max(worst, previous.angleTo(delta));
    previous = delta;
  }
  return worst;
}

test("replaying the same pose mid-swing lets the swing run on, with no snap (review of #300)", () => {
  const run = pair(WAG);
  run.both((held) => held.play(5));
  toMidSwing(run);
  // A second [@pose:finger-wag] tag: the page calls play() again without reloading the pose.
  const worst = worstStep(run, 3, () => run.both((held) => held.play(5)));
  assert.ok(worst <= 4 * DEG + 1e-9, `worst step ${(worst / DEG).toFixed(2)}°`);
  assert.equal(run.swung.weight, 1, "still held");
  assert.ok(angleOf(run.delta("右腕")) < 1e-6, "the swing ended and she holds still");
});

test("replaying mid-swing during the ease-out also runs on smoothly (review of #300)", () => {
  const run = pair(WAG);
  run.both((held) => held.play(5));
  toMidSwing(run);
  run.both((held) => held.stop());
  for (let i = 0; i < 3; i += 1) run.frame(); // an eighth of a swing into the ease-out, still well off centre
  assert.ok(angleOf(run.delta("右腕")) > 6 * DEG, "off centre when replayed");
  const worst = worstStep(run, 3, () => run.both((held) => held.play(5)));
  assert.ok(worst <= 4 * DEG + 1e-9, `worst step ${(worst / DEG).toFixed(2)}°`);
});

// Micro-drift on held poses (#303): the hand drift rig's bones that a pose
// holds drift a little on top of it, so the pose never freezes solid.
/** Rig entries as hand-drift-rig.js builds them: the held index finger, and a wrist the pose does not hold. */
const driftRig = (get) => [
  { bone: get("右人指１"), axis: new THREE.Vector3(0, 0, 1), channel: "curlIndexLeft", scale: 1 },
  { bone: get("左手首"), axis: new THREE.Vector3(1, 0, 0), channel: "wristRight", scale: 1 },
];

/** A seeded stand-in for Math.random. */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** A drifting pose and the same pose held still, stepped in lockstep. */
function drifting({ drift, motion = null, seed = 1 } = {}) {
  const moving = rig();
  const still = rig();
  const drifted = new HeldPose(moving.mesh, { driftRig: driftRig(moving.get), random: seeded(seed) });
  const plain = new HeldPose(still.mesh);
  drifted.load("p", readVpd(VPD), { motion, drift });
  plain.load("p", readVpd(VPD), { motion });
  return {
    drifted, plain, moving, still,
    delta: (name) => still.get(name).quaternion.clone().invert().multiply(moving.get(name).quaternion),
    both: (fn) => { fn(drifted); fn(plain); },
    frame() {
      for (const held of [drifted, plain]) {
        held.update(1 / FPS);
        held.apply();
      }
    },
  };
}

test("a held pose's hand bones drift a little and slowly, scaled by its weight (#303)", () => {
  const run = drifting();
  run.both((held) => held.hold(true));
  let peak = 0;
  let previous = run.delta("右人指１");
  for (let i = 0; i < 20 * FPS; i += 1) {
    run.frame();
    const delta = run.delta("右人指１");
    const angle = angleOf(delta);
    assert.ok(angle <= 3 * DEG * run.drifted.weight + 1e-9, `within its size times the weight (frame ${i})`);
    assert.ok(previous.angleTo(delta) < 0.1 * DEG, `gentle at frame ${i}`);
    if (angle > 1e-4) {
      const axis = new THREE.Vector3(delta.x, delta.y, delta.z).normalize();
      assert.ok(Math.abs(Math.abs(axis.z) - 1) < 1e-4, `about the rig's axis (frame ${i})`);
    }
    peak = Math.max(peak, angle);
    previous = delta;
  }
  assert.ok(peak > 0.3 * DEG, `it drifts: peak ${(peak / DEG).toFixed(2)}°`);
});

test("a pose with drift 0 plays exactly as before (#303)", () => {
  const run = drifting({ drift: 0 });
  run.both((held) => held.play(2));
  for (let i = 0; i < 5 * FPS; i += 1) {
    run.frame();
    assert.ok(run.moving.get("右人指１").quaternion.equals(run.still.get("右人指１").quaternion), `frame ${i}`);
  }
  assert.equal(run.drifted.playing, false);
});

test("a rig bone the pose does not hold is left to the other layers (#303)", () => {
  const run = drifting();
  const wrist = run.moving.get("左手首");
  const rest = wrist.quaternion.clone();
  run.both((held) => held.hold(true));
  for (let i = 0; i < 5 * FPS; i += 1) {
    run.frame();
    assert.deepEqual(wrist.quaternion.toArray(), rest.toArray(), `frame ${i}`);
  }
});

test("the drift fades out with the pose, and the bone is let go at weight 0 (#303)", () => {
  const run = drifting();
  const finger = run.moving.get("右人指１");
  const rest = finger.quaternion.clone();
  run.both((held) => held.play(3));
  for (let i = 0; i < 6 * FPS; i += 1) {
    run.frame();
    assert.ok(angleOf(run.delta("右人指１")) <= 3 * DEG * run.drifted.weight + 1e-9, `frame ${i}`);
  }
  assert.equal(run.drifted.playing, false);
  assert.deepEqual(finger.quaternion.toArray(), rest.toArray(), "back where it was");
});

test("each new play starts the drift with new phases (#303)", () => {
  const traces = [1, 2].map((seed) => {
    const run = drifting({ seed });
    run.both((held) => held.hold(true));
    return Array.from({ length: 5 * FPS }, () => {
      run.frame();
      return angleOf(run.delta("右人指１"));
    });
  });
  assert.ok(traces[0].some((v, i) => Math.abs(v - traces[1][i]) > 0.05 * DEG), "different seeds, different drift");
  const run = drifting({ seed: 3 });
  run.both((held) => held.play(1));
  for (let i = 0; i < 5 * FPS; i += 1) run.frame();
  const before = run.drifted.driftPhases;
  run.both((held) => held.play(1));
  assert.notDeepEqual(run.drifted.driftPhases, before, "a replay from rest draws new phases");
  run.frame();
  const during = run.drifted.driftPhases;
  run.both((held) => held.play(1));
  assert.equal(run.drifted.driftPhases, during, "a replay while shown keeps them, so nothing jumps");
});

test("a moving pose drifts only once its swing has ended (#303)", () => {
  const motion = { bones: [{ bone: "右腕", axis: "z", degrees: 12, phase: 0 }], hz: 2.5, cycles: 3 };
  const run = drifting({ motion });
  run.both((held) => held.play(10));
  let swung = false;
  let afterwards = 0;
  for (let i = 0; i < 8 * FPS; i += 1) {
    run.frame();
    const angle = angleOf(run.delta("右人指１"));
    if (run.drifted.swing?.started) {
      swung = true;
      assert.ok(angle < 1e-6, `no drift during the swing (frame ${i})`);
    } else if (swung) afterwards = Math.max(afterwards, angle);
  }
  assert.ok(swung, "the swing ran");
  assert.ok(afterwards > 0.1 * DEG, `it drifts after the swing: ${(afterwards / DEG).toFixed(2)}°`);
});

test("without a drift rig a pose holds still as before (#303)", () => {
  const { mesh, get } = rig();
  const pose = new HeldPose(mesh);
  pose.load("p", readVpd(VPD), { drift: 1 });
  pose.hold(true);
  pose.update(2);
  pose.apply();
  const first = get("右人指１").quaternion.clone();
  pose.update(3);
  pose.apply();
  assert.ok(get("右人指１").quaternion.equals(first));
});

// Follow-through on pose transitions (#303, part 2): the held pose's wrist and
// fingers lag its arm as it eases in and out, and land with it.
test("a held pose's finger lags its arm and lands with it (#303)", () => {
  const { mesh, get } = rig();
  const held = new HeldPose(mesh);
  held.load("p", readVpd(VPD));
  const arm = get("右腕");
  const finger = get("右人指１");
  const armBase = arm.quaternion.clone();
  const fingerBase = finger.quaternion.clone();
  const armTarget = held.targets.get(arm).quaternion;
  const fingerTarget = held.targets.get(finger).quaternion;
  held.hold(true);
  let lagged = false;
  for (let i = 0; i < 90; i += 1) {
    held.update(1 / FPS);
    held.apply();
    const armShare = armBase.angleTo(arm.quaternion) / armBase.angleTo(armTarget);
    const fingerShare = fingerBase.angleTo(finger.quaternion) / fingerBase.angleTo(fingerTarget);
    if (armShare > 0.3 && armShare < 0.7) {
      assert.ok(fingerShare < armShare - 0.05, `finger behind the arm (frame ${i})`);
      lagged = true;
    }
    assert.ok(fingerBase.angleTo(finger.quaternion) - fingerBase.angleTo(fingerTarget) <= 0.1 * fingerBase.angleTo(fingerTarget) + 1e-9,
      `a little past the pose at most (frame ${i})`);
  }
  assert.ok(lagged);
  assert.ok(close(arm.quaternion, armTarget) && close(finger.quaternion, fingerTarget), "both land on the pose");
});

test("a driven pose's fingers follow the driver without lag (#303)", () => {
  const { mesh, get } = rig();
  const pose = new HeldPose(mesh);
  pose.load("yawn", readVpd(VPD));
  const finger = get("右人指１");
  const base = finger.quaternion.clone();
  const target = pose.targets.get(finger).quaternion.clone();
  pose.drive(0.5);
  pose.apply();
  assert.ok(Math.abs(base.angleTo(finger.quaternion) - base.angleTo(target) / 2) < 1e-6, "half weight is halfway");
});

test("replaying a moving pose while it drifts holds the drift back before the swing starts (review of #305)", () => {
  const motion = { bones: [{ bone: "右腕", axis: "z", degrees: 12, phase: 0 }], hz: 2.5, cycles: 3 };
  const run = drifting({ motion });
  run.both((held) => held.hold(true));
  for (let i = 0; i < 6 * FPS; i += 1) run.frame(); // the swing ends and the drift comes back
  assert.equal(run.drifted.driftGate, 1, "drifting before the replay");
  run.both((held) => held.play(5)); // a second [@pose:…] while it is still showing
  let swung = false;
  let startedAfter = 0;
  for (let i = 0; i < 2 * FPS; i += 1) {
    run.frame();
    if (run.drifted.swing?.started) {
      if (!swung) startedAfter = (i + 1) / FPS;
      swung = true;
      assert.ok(angleOf(run.delta("右人指１")) < 1e-6, `no drift during the swing (frame ${i})`);
    }
  }
  assert.ok(swung, "the swing ran");
  assert.ok(startedAfter <= 0.3, `the swing starts promptly: after ${startedAfter} s`);
});

test("a finger's overshoot is capped in degrees, however far it curls (review of #306)", () => {
  // The index finger curls 100° about z: 8 % of that would be 8°.
  const curl = VPD.replace("0.000000,0.000000,0.258819,0.965926", "0.000000,0.000000,0.766044,0.642788");
  const { mesh, get } = rig();
  const held = new HeldPose(mesh);
  held.load("fist", readVpd(curl));
  const finger = get("右人指１");
  const base = finger.quaternion.clone();
  const target = held.targets.get(finger).quaternion.clone();
  const travel = base.angleTo(target);
  let past = 0;
  held.hold(true);
  for (let i = 0; i < 90; i += 1) {
    held.update(1 / FPS);
    held.apply();
    if (base.angleTo(finger.quaternion) > travel) past = Math.max(past, finger.quaternion.angleTo(target));
  }
  assert.ok(past > 1 * DEG, `it still overshoots: ${(past / DEG).toFixed(2)}°`);
  assert.ok(past <= 5 * DEG + 1e-9, `at most 5°: ${(past / DEG).toFixed(2)}°`);
  let beyond = 0;
  held.hold(false);
  for (let i = 0; i < 90; i += 1) {
    held.update(1 / FPS);
    held.apply();
    if (finger.quaternion.angleTo(target) > travel) beyond = Math.max(beyond, finger.quaternion.angleTo(base));
  }
  assert.ok(beyond <= 5 * DEG + 1e-9, `past rest by at most 5°: ${(beyond / DEG).toFixed(2)}°`);
  assert.ok(close(finger.quaternion, base), "back at rest");
});
