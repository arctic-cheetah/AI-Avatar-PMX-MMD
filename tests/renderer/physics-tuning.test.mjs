// Run with: node --test tests/renderer/*.test.mjs
// Chest physics tuning (#290): the model damps its chest bodies at Bullet's
// maximum (1.0) with stiff joint springs, so the chest barely moves. Sliders
// override the chest group's parsed bodies and joints before MMDPhysics builds.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHEST_TUNING, DEFAULT_CHEST_TUNING, DEFAULT_HIP_TUNING, HIP_TUNING, readTuning, tuneGroup,
} from "../../renderer/physics-tuning.js";

const KINEMATIC = 0;
const PHYSICS = 1;

/** The chest as parsed from her PMX (30 Nov 2026), plus a hair body and a kinematic anchor. */
function rig() {
  const body = (name, type, extra = {}) => ({
    name, type, boneIndex: 0, weight: 0.1, positionDamping: 1, rotationDamping: 1, restitution: 0, friction: 0.5, ...extra,
  });
  const rigidBodies = [
    body("胸", KINEMATIC, { weight: 1, positionDamping: 0, rotationDamping: 0 }), // 0
    body("左胸上", PHYSICS), //                                                    1
    body("左胸上2", PHYSICS, { weight: 0.2 }), //                                  2
    body("左胸下", PHYSICS), //                                                    3
    body("Ctr_F_Hair_01", PHYSICS, { positionDamping: 0.5, rotationDamping: 0.5 }), // 4
  ];
  const joint = (name, a, b, extra = {}) => ({
    name, rigidBodyIndex1: a, rigidBodyIndex2: b,
    rotationLimitation1: [-0.03, -0.52, -0.09], rotationLimitation2: [0.7, 0.52, 0],
    translationLimitation1: [0, 0, 0], translationLimitation2: [0, 0, 0],
    springPosition: [0, 0, 0], springRotation: [100, 80, 100], ...extra,
  });
  const constraints = [
    joint("左胸上", 0, 1), //                                         0
    joint("左胸上2", 0, 2, { springPosition: [0, 0, 100], springRotation: [20, 0, 0] }), // 1
    joint("左胸下", 0, 3), //                                         2
    joint("髪", 0, 4, { springRotation: [5, 5, 5] }), //              3
  ];
  return { rigidBodies, constraints };
}

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);
const closeAll = (a, b) => a.forEach((v, i) => close(v, b[i]));

test("the five sliders: damping, stiffness, mass, rotation limit and bounce, each with a range and a default", () => {
  assert.deepEqual(Object.keys(CHEST_TUNING), ["damping", "stiffness", "mass", "limit", "bounce"]);
  for (const [key, spec] of Object.entries(CHEST_TUNING)) {
    assert.equal(typeof spec.label, "string", key);
    assert.ok(spec.min < spec.max && spec.step > 0, key);
    assert.ok(spec.default >= spec.min && spec.default <= spec.max, key);
    assert.equal(DEFAULT_CHEST_TUNING[key], spec.default, key);
  }
  assert.ok(CHEST_TUNING.stiffness.min > 0, "a zero spring would switch Bullet's spring off");
  assert.ok(CHEST_TUNING.damping.max <= 1 && CHEST_TUNING.bounce.max <= 1, "Bullet's ranges");
});

/** The model's own values: damping 1, every scale ×1, no bounce. */
const MODEL = Object.freeze({ damping: 1, stiffness: 1, mass: 1, limit: 1, bounce: 0 });

test("the defaults are the user's pick from the hop test (1 Dec 2026)", () => {
  assert.deepEqual({ ...DEFAULT_CHEST_TUNING }, { damping: 0.4, stiffness: 0.5, mass: 3.25, limit: 1, bounce: 0.5 });
});

test("the model's own values change nothing", () => {
  const { rigidBodies, constraints } = rig();
  const tuned = tuneGroup(rigidBodies, constraints, "chest", MODEL);
  assert.deepEqual(tuned.rigidBodies, rigidBodies);
  assert.deepEqual(tuned.constraints, constraints);
});

test("tuning sets the chest's damping and bounce and scales its mass", () => {
  const { rigidBodies, constraints } = rig();
  const tuned = tuneGroup(rigidBodies, constraints, "chest", { ...DEFAULT_CHEST_TUNING, damping: 0.4, mass: 2, bounce: 0.3 });
  for (const i of [1, 2, 3]) {
    close(tuned.rigidBodies[i].positionDamping, 0.4);
    close(tuned.rigidBodies[i].rotationDamping, 0.4);
    close(tuned.rigidBodies[i].restitution, 0.3);
    close(tuned.rigidBodies[i].weight, rigidBodies[i].weight * 2);
  }
});

test("tuning scales the chest joints' springs and rotation limits", () => {
  const { rigidBodies, constraints } = rig();
  const tuned = tuneGroup(rigidBodies, constraints, "chest", { ...DEFAULT_CHEST_TUNING, stiffness: 0.25, limit: 1.5 });
  closeAll(tuned.constraints[0].springRotation, [25, 20, 25]);
  closeAll(tuned.constraints[1].springPosition, [0, 0, 25]);
  closeAll(tuned.constraints[0].rotationLimitation1, [-0.045, -0.78, -0.135]);
  closeAll(tuned.constraints[0].rotationLimitation2, [1.05, 0.78, 0]);
  assert.deepEqual(tuned.constraints[0].translationLimitation2, [0, 0, 0], "translation limits stay");
});

test("other groups, kinematic anchors and the parsed model are left alone", () => {
  const { rigidBodies, constraints } = rig();
  const before = structuredClone({ rigidBodies, constraints });
  const tuned = tuneGroup(rigidBodies, constraints, "chest", { damping: 0, stiffness: 0.1, mass: 4, limit: 2, bounce: 1 });
  assert.deepEqual({ rigidBodies, constraints }, before, "inputs are not mutated");
  assert.deepEqual(tuned.rigidBodies[0], rigidBodies[0], "the kinematic chest anchor");
  assert.deepEqual(tuned.rigidBodies[4], rigidBodies[4], "the hair body");
  assert.deepEqual(tuned.constraints[3], constraints[3], "the hair joint");
  assert.equal(tuned.rigidBodies.length, rigidBodies.length, "indices stay the same for filterPhysics");
});

test("readTuning clamps saved values and falls back to the defaults for nonsense", () => {
  assert.deepEqual(readTuning(null), DEFAULT_CHEST_TUNING);
  assert.deepEqual(readTuning("not json"), DEFAULT_CHEST_TUNING);
  assert.deepEqual(readTuning("[1,2]"), DEFAULT_CHEST_TUNING);
  const read = readTuning(JSON.stringify({ damping: 5, stiffness: -1, mass: "x", limit: 1.5, extra: 3 }));
  assert.equal(read.damping, CHEST_TUNING.damping.max);
  assert.equal(read.stiffness, CHEST_TUNING.stiffness.min);
  assert.equal(read.mass, CHEST_TUNING.mass.default);
  assert.equal(read.limit, 1.5);
  assert.equal(read.bounce, CHEST_TUNING.bounce.default);
  assert.ok(!Object.hasOwn(read, "extra"));
  const saved = { damping: 0.35, stiffness: 0.3, mass: 1.5, limit: 1.2, bounce: 0.2 };
  assert.deepEqual(readTuning(JSON.stringify(saved)), saved, "a saved choice round-trips");
});

// ---- #292: hip and thigh rebound, the same sliders for the hips group ----

/** Her hips as parsed (1 Dec 2026): a loose 尻 body with tiny limits, its rigid 錘 weight, and a chest body. */
function hipRig() {
  const body = (name, type, extra = {}) => ({
    name, type, boneIndex: 0, weight: 1, positionDamping: 1, rotationDamping: 1, restitution: 0, friction: 0.5, ...extra,
  });
  const rigidBodies = [
    body("下半身", KINEMATIC, { positionDamping: 0, rotationDamping: 0 }), // 0
    body("左尻上", PHYSICS), //                                            1
    body("左尻上錘", PHYSICS), //                                          2
    body("左胸上", PHYSICS, { weight: 0.1 }), //                           3
  ];
  const joint = (name, a, b, extra = {}) => ({
    name, rigidBodyIndex1: a, rigidBodyIndex2: b,
    rotationLimitation1: [-0.14, -0.14, -0.14], rotationLimitation2: [0.14, 0.14, 0.14],
    translationLimitation1: [0, 0, 0], translationLimitation2: [0, 0, 0],
    springPosition: [0, 0, 0], springRotation: [80, 0, 80], ...extra,
  });
  const locked = {
    rotationLimitation1: [0, 0, 0], rotationLimitation2: [0, 0, 0],
    springPosition: [100000, 100000, 100000], springRotation: [100000, 100000, 100000],
  };
  const constraints = [
    joint("左尻上", 0, 1), //             0
    joint("左尻上錘", 1, 2, locked), //   1
    joint("左胸上", 0, 3), //             2
  ];
  return { rigidBodies, constraints };
}

const HIP_MODEL = Object.freeze({ damping: 1, stiffness: 1, mass: 1, limit: 1, bounce: 0 });

test("hip sliders: the same five, a wider rotation limit for the tiny model limits, and the model's values as defaults", () => {
  assert.deepEqual(Object.keys(HIP_TUNING), Object.keys(CHEST_TUNING));
  assert.ok(HIP_TUNING.limit.max >= 4, `the hips' ±0.05–0.14 rad limits need room: ×${HIP_TUNING.limit.max}`);
  assert.ok(HIP_TUNING.stiffness.min > 0);
});

test("the hip defaults are the user's pick from the hop test (1 Dec 2026)", () => {
  assert.deepEqual({ ...DEFAULT_HIP_TUNING }, { damping: 0.95, stiffness: 1, mass: 3.25, limit: 1.95, bounce: 0 });
});

test("readTuning clamps to the group's own sliders", () => {
  const stored = JSON.stringify({ limit: 3 });
  assert.equal(readTuning(stored, HIP_TUNING).limit, 3);
  assert.equal(readTuning(stored).limit, CHEST_TUNING.limit.max, "the chest's range is the default");
  assert.deepEqual(readTuning(null, HIP_TUNING), DEFAULT_HIP_TUNING);
});

test("hip tuning changes the hip bodies and their loose joints, and leaves the chest alone", () => {
  const { rigidBodies, constraints } = hipRig();
  const tuned = tuneGroup(rigidBodies, constraints, "hips", { damping: 0.3, stiffness: 0.5, mass: 2, limit: 4, bounce: 0.2 });
  for (const i of [1, 2]) {
    close(tuned.rigidBodies[i].positionDamping, 0.3);
    close(tuned.rigidBodies[i].restitution, 0.2);
    close(tuned.rigidBodies[i].weight, 2);
  }
  closeAll(tuned.constraints[0].springRotation, [40, 0, 40]);
  closeAll(tuned.constraints[0].rotationLimitation2, [0.56, 0.56, 0.56]);
  assert.deepEqual(tuned.rigidBodies[3], rigidBodies[3], "the chest body");
  assert.deepEqual(tuned.constraints[2], constraints[2], "the chest joint");
});

test("a locked joint (no rotation room) keeps its springs, so the 錘 weights stay attached", () => {
  const { rigidBodies, constraints } = hipRig();
  const tuned = tuneGroup(rigidBodies, constraints, "hips", { damping: 0.3, stiffness: 0.05, mass: 2, limit: 4, bounce: 0 });
  assert.deepEqual(tuned.constraints[1], constraints[1]);
});

test("the hips' model values change nothing", () => {
  const { rigidBodies, constraints } = hipRig();
  const tuned = tuneGroup(rigidBodies, constraints, "hips", HIP_MODEL);
  assert.deepEqual(tuned.rigidBodies, rigidBodies);
  assert.deepEqual(tuned.constraints, constraints);
});
