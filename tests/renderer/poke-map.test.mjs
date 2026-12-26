import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import expressions from "../../renderer/expressions.json" with { type: "json" };
import { parseActionRef } from "../../renderer/speech-actions.js";
import { POKES, pickGesture, classifyContact, pickContact } from "../../renderer/poke-map.js";
import { fixture } from "./arm-fixture.mjs";

test("one speech gesture per draw, including every exact interval boundary", () => {
  assert.equal(Object.keys(POKES).length, 9);
  for (const [region, { expression, text, gestures }] of Object.entries(POKES)) {
    assert.ok(Object.hasOwn(expressions, expression) && text.trim());
    let total = 0;
    for (const [action, weight] of Object.entries(gestures)) {
      assert.equal(parseActionRef(action, undefined, { speaking: true })?.layer, "body");
      assert.ok(weight > 0);
      assert.equal(pickGesture(region, total / 100), action);
      total += weight;
      assert.equal(pickGesture(region, total / 100 - 1e-8), action);
    }
    assert.equal(total, 100);
  }
});

test("regions follow turned bones, with the covering surface taking precedence", () => {
  const { get } = fixture();
  const head = get("頭"), torso = get("上半身");
  head.rotateY(0.8);
  torso.rotateX(-0.25);
  const local = (bone, ...xyz) => bone.localToWorld(new THREE.Vector3(...xyz));
  const hit = (bone, point) => classifyContact(get, bone, point);
  assert.equal(hit("頭", local(head, 0, 0.43, 1.15)).region, "nose");
  assert.equal(hit("頭", local(head, 0, 1.95, 0.4)).region, "crown");
  assert.equal(hit("Ctr_F_Hair_01", local(head, 0, 1.95, 0.5)).region, "crown");
  assert.equal(hit("頭", local(head, 0, 0.43, -1)).region, "other");
  const chest = local(torso, 0, 1.2, 1.3);
  assert.equal(hit("上半身2", chest).region, "chest");
  for (const [side, sign] of [["左", 1], ["右", -1]]) {
    const joint = torso.worldToLocal(local(get(side + "腕"), 0, 0, 0));
    const near = (x, y) => torso.localToWorld(joint.clone().add(new THREE.Vector3(sign*x, y, 0.2)));
    const pit = near(-0.28, -0.68);
    assert.deepEqual(hit("上半身2", near(-0.16, -0.35).add(new THREE.Vector3(0, 0, 0.99))), { region: "underarm", side });
    assert.deepEqual(hit("頭", local(head, sign*0.46, 0.38, 0.92)), { region: "cheek", side });
    assert.deepEqual(hit("上半身2", pit), { region: "underarm", side });
    assert.deepEqual(hit(side+"腕", near(0, 0.1)), { region: "shoulder", side });
    assert.deepEqual(hit(side+"腕捩1", pit), { region: "arm", side });
    assert.deepEqual(hit(side+"ひじ", chest), { region: "arm", side });
    for (const part of ["手首", "中指３", "親指０"]) {
      assert.deepEqual(hit(side+part, chest), { region: "hand", side });
    }
  }
});

test("ray picks the nearest skinned triangle, skips hidden materials and misses background", () => {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(
    [-1,-1,0, 1,-1,0, 0,1,0, -1,-1,1, 1,-1,1, 0,1,1], 3));
  g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute([0,0,0,0, 1,0,0,0, 0,0,0,0,
    0,0,0,0, 0,0,0,0, 1,0,0,0], 4));
  g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(Array(6).fill([1,0,0,0]).flat(), 4));
  g.addGroup(0, 3, 0);
  g.addGroup(3, 3, 1);
  const mesh = new THREE.SkinnedMesh(g, [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()]);
  const bones = ["右腕", "左手首"].map(name => Object.assign(new THREE.Bone(), { name }));
  mesh.add(...bones);
  mesh.bind(new THREE.Skeleton(bones));
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 50);
  camera.position.set(0, 0.6, 4);
  camera.updateMatrixWorld();
  const pick = (x=0) => pickContact(mesh, camera, { x, y: 0 });
  assert.equal(pick(1), null);
  assert.equal(pick().region, "hand");
  mesh.material[1].visible = false;
  assert.equal(pick().region, "arm");
  mesh.material[1].visible = true;
  bones[1].position.x = 8;
  mesh.updateMatrixWorld(true);
  assert.equal(pick()?.region === "hand", false);
});
