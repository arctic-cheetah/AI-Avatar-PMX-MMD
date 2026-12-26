import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { fixture } from "./arm-fixture.mjs";
import { POKES } from "../../renderer/poke-map.js";
import { PokeMotion } from "../../renderer/poke-motion.js";

const world = bone => bone.getWorldPosition(new THREE.Vector3());
const camera = new THREE.Vector3(0, 18, 14);

test("every gesture has a local response without accumulating on the underlying pose", () => {
  for (const [region, row] of Object.entries(POKES)) {
    for (const gesture of Object.keys(row.gestures)) {
      for (const side of ["左", "右"]) {
        const { get, mesh } = fixture();
        const motion = new PokeMotion(mesh.skeleton);
        const bones = mesh.skeleton.bones;
        const base = bones.map(b => b.quaternion.clone());
        const changed = () => bones.filter((b,i) => !b.quaternion.equals(base[i]));
        motion.start({ region, side }, gesture);
        motion.apply(0, camera);
        assert.equal(changed().length, 0);
        for (let i = 0; i < 8; i++) {
          motion.restore();
          assert.equal(changed().length, 0);
          motion.apply(0.04, camera);
          assert.ok(changed().length, region + " " + gesture);
          assert.ok(changed().every(b => !b.name.startsWith(side === "左" ? "右" : "左")));
        }
        motion.restore();
        get("頭").rotateZ(0.25);
        const moved = get("頭").quaternion.clone();
        motion.apply(1, camera);
        assert.equal(motion.active, false);
        assert.ok(get("頭").quaternion.equals(moved));
      }
    }
  }
});

test("contact directions mirror even when a glance or wink has no matching body motion", () => {
  for (const [side, sign] of [["左", 1], ["右", -1]]) {
    const { mesh, get } = fixture();
    const motion = new PokeMotion(mesh.skeleton);
    const atPeak = (region, gesture) => {
      motion.start({ region, side }, gesture);
      motion.apply(0.18, camera);
    };
    const wrist = get(side+"手首"), start = world(wrist);
    atPeak("hand", "wink-left");
    assert.ok(world(wrist).y > start.y && world(wrist).z > start.z);
    motion.restore();
    atPeak("arm", "weight-shift");
    assert.ok(world(wrist).z < start.z);
    motion.restore();
    // The real shoulder pivots beside the neck. Separate the fixture's coincident joints.
    get(side+"腕").position.x = sign;
    const joint = get(side+"腕"), rest = world(joint);
    atPeak("underarm", "shrug-both");
    assert.ok(world(joint).y > rest.y);
    motion.restore();
    for (const [region, direction] of [["shoulder", sign], ["cheek", -sign]]) {
      atPeak(region, "glance");
      assert.ok(get("頭").getWorldDirection(new THREE.Vector3()).x * direction > 0);
      motion.restore();
    }
  }
});
