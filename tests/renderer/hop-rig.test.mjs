// Run with: node --test tests/renderer/*.test.mjs
// Happy hop (#286): the hips move on センター, and the legs bend on their D-bones
// (the renderer runs no grant or IK solver) so her feet stay on the floor while
// she crouches and lands, and point a little while she is in the air.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { HOP_RIG, HopRig, crouchAngles } from "../../renderer/hop-rig.js";

const DEG = Math.PI / 180;

/**
 * A PMX-like leg rig: identity rest orientations, world positions measured on
 * the private model (30 Nov 2026). Skin weights sit on the D-bones; 足 / ひざ /
 * 足首 are unweighted and left out.
 */
function rig() {
  const root = new THREE.Object3D();
  const bones = [];
  const add = (parent, name, world) => {
    const bone = new THREE.Bone();
    bone.name = name;
    parent.add(bone);
    parent.updateWorldMatrix(true, false);
    bone.position.copy(parent.worldToLocal(world.clone()));
    root.updateMatrixWorld(true);
    bones.push(bone);
    return bone;
  };
  const v = (x, y, z) => new THREE.Vector3(x, y, z);
  const all = add(root, "全ての親", v(0, 0, 0));
  const centre = add(all, "センター", v(0, 11.35, 0));
  const lower = add(centre, "下半身", v(0, 13.29, 0));
  for (const [side, sign] of [["右", -1], ["左", 1]]) {
    const cancel = add(lower, `腰キャンセル${side}`, v(sign * 1.11, 12.61, -0.13));
    const hip = add(cancel, `${side}足D`, v(sign * 1.11, 12.61, -0.13));
    const knee = add(hip, `${side}ひざD`, v(sign * 1.34, 7.42, -0.05));
    const ankle = add(knee, `${side}足首D`, v(sign * 1.58, 1.9, -0.51));
    add(ankle, `${side}足先EX`, v(sign * 1.48, 0.6, 0.5));
  }
  const skeleton = new THREE.Skeleton(bones);
  const get = (name) => skeleton.getBoneByName(name);
  const world = (name) => {
    root.updateMatrixWorld(true);
    return get(name).getWorldPosition(new THREE.Vector3());
  };
  return { skeleton, get, world };
}

test("crouchAngles: no drop leaves the leg at rest", () => {
  const { hip, knee, ankle } = crouchAngles([-5.19, 0.08], [-5.52, -0.46], 0);
  for (const angle of [hip, knee, ankle]) assert.ok(Math.abs(angle) < 1e-9, angle);
});

test("crouchAngles: the knee comes forward and the foot keeps its angle", () => {
  const { hip, knee, ankle } = crouchAngles([-5.19, 0.08], [-5.52, -0.46], 1);
  assert.ok(hip < -5 * DEG, `the thigh swings the knee forward: ${hip / DEG}°`);
  assert.ok(knee > 10 * DEG, `the knee bends back: ${knee / DEG}°`);
  assert.ok(Math.abs(hip + knee + ankle) < 1e-9, "the ankle undoes the rest, so the foot stays flat");
});

test("crouchAngles: a drop past the leg's reach stays finite", () => {
  const angles = crouchAngles([-5.19, 0.08], [-5.52, -0.46], 50);
  for (const angle of Object.values(angles)) assert.ok(Number.isFinite(angle), angle);
});

test("a crouch lowers the hips and keeps both feet planted", () => {
  const { skeleton, get, world } = rig();
  const hopRig = new HopRig(skeleton);
  const ankles = ["右足首D", "左足首D"].map(world);
  const toes = ["右足先EX", "左足先EX"].map(world);
  const hips = world("下半身").y;
  hopRig.apply(-0.9);
  assert.ok(Math.abs(world("下半身").y - (hips - 0.9)) < 1e-6, "the hips drop by the hop value");
  ["右足首D", "左足首D"].forEach((name, i) => assert.ok(world(name).distanceTo(ankles[i]) < 1e-4, `${name} stays put`));
  ["右足先EX", "左足先EX"].forEach((name, i) => assert.ok(world(name).distanceTo(toes[i]) < 1e-3, `${name} stays flat`));
  assert.ok(world("右ひざD").z > -0.05 + 0.5, "the knees come forward");
  assert.ok(get("右足D").quaternion.angleTo(new THREE.Quaternion()) > 5 * DEG);
});

test("in the air the whole body rises and the toes point down a little", () => {
  const { skeleton, world } = rig();
  const hopRig = new HopRig(skeleton);
  const ankle = world("右足首D");
  const toeDrop = ankle.y - world("右足先EX").y;
  hopRig.apply(HOP_RIG.pointAt);
  assert.ok(Math.abs(world("右足首D").y - (ankle.y + HOP_RIG.pointAt)) < 1e-6, "the feet leave the floor with her");
  const pointed = world("右足首D").y - world("右足先EX").y;
  assert.ok(pointed > toeDrop + 0.1, `the toes point down: ${toeDrop} → ${pointed}`);
  assert.ok(HOP_RIG.point > 0 && HOP_RIG.point <= 25 * DEG, "a small point, not a ballet one");
});

test("back at 0 every bone is at rest again", () => {
  const { skeleton, get, world } = rig();
  const hopRig = new HopRig(skeleton);
  const rest = skeleton.bones.map((bone) => [bone.position.clone(), bone.quaternion.clone()]);
  for (const value of [-0.9, 1.2, -0.4, 0]) hopRig.apply(value);
  skeleton.bones.forEach((bone, i) => {
    assert.ok(bone.position.distanceTo(rest[i][0]) < 1e-9, `${bone.name} position`);
    assert.ok(bone.quaternion.angleTo(rest[i][1]) < 1e-9, `${bone.name} rotation`);
  });
  assert.ok(world("センター").y === 11.35 || Math.abs(world("センター").y - 11.35) < 1e-9);
  assert.equal(get("センター").name, "センター");
});

test("at rest the rig writes nothing, so other layers keep the bones", () => {
  const { skeleton, get } = rig();
  const hopRig = new HopRig(skeleton);
  hopRig.apply(0);
  const knee = get("右ひざD");
  knee.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.3);
  hopRig.apply(0);
  assert.ok(Math.abs(knee.quaternion.angleTo(new THREE.Quaternion()) - 0.3) < 1e-9, "an idle rig leaves a held pose alone");
});

test("a model without the leg bones still moves the hips, and one without センター is a no-op", () => {
  const centreOnly = new THREE.Skeleton([Object.assign(new THREE.Bone(), { name: "センター" })]);
  const rig1 = new HopRig(centreOnly);
  rig1.apply(-0.5);
  assert.equal(centreOnly.bones[0].position.y, -0.5);
  const empty = new HopRig(new THREE.Skeleton([]));
  assert.doesNotThrow(() => empty.apply(1));
});

test("review of #289: a held pose that owns the hips or a leg bone blocks the hop; an arm pose does not", () => {
  const { skeleton, get } = rig();
  const hopRig = new HopRig(skeleton);
  const arm = Object.assign(new THREE.Bone(), { name: "右腕" });
  assert.equal(hopRig.sharesBones([arm]), false, "an arm pose (elated fist) leaves the hop alone");
  assert.equal(hopRig.sharesBones([arm, get("センター")]), true, "a pose that moves the hips");
  assert.equal(hopRig.sharesBones([get("左ひざD")]), true, "a pose that bends a leg");
  assert.equal(hopRig.sharesBones([]), false);
  assert.equal(new HopRig(new THREE.Skeleton([])).sharesBones([get("センター")]), false, "no rig, nothing shared");
});

test("review of #289: crouchAngles stays finite when the hip lands on the ankle", () => {
  const angles = crouchAngles([-5, 0], [-5, 0], 10);
  for (const angle of Object.values(angles)) assert.ok(Number.isFinite(angle), angle);
});
