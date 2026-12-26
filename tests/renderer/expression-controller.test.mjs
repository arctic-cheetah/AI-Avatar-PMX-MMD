// A preset may name optional morphs (#393): on a model without them it still
// shows, from its other morphs, instead of becoming unavailable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ExpressionController } from "../../renderer/expression-controller.js";

const REAL = JSON.parse(await readFile(new URL("../../renderer/expressions.json", import.meta.url), "utf8"));
const LIPS = "唇突き出し";
const OLD_POUT = { "口角下げ": 1, "口横狭め": 0.85, "怒り": 0.3, "じと目": 0.35 };

/** A stand-in mesh with the morphs of the given presets, less some. */
function meshFor(names, without = []) {
  const morphs = [...new Set(names.flatMap((name) => Object.keys(REAL[name].morphs)))].filter((name) => !without.includes(name));
  return {
    morphTargetDictionary: Object.fromEntries(morphs.map((name, i) => [name, i])),
    morphTargetInfluences: morphs.map(() => 0),
  };
}

function settle(controller) {
  for (let i = 0; i < 300; i += 1) controller.update(1 / 60);
}

function weights(mesh) {
  return Object.fromEntries(Object.entries(mesh.morphTargetDictionary)
    .map(([name, i]) => [name, Math.round(mesh.morphTargetInfluences[i] * 1000) / 1000]).filter(([, w]) => w > 0));
}

const catalog = { neutral: REAL.neutral, pout: REAL.pout, happy: REAL.happy };

test("pout pushes the lips forward on top of its old morphs", () => {
  const mesh = meshFor(["pout", "happy"]);
  const controller = new ExpressionController(mesh, catalog);
  assert.ok(controller.setExpression("pout"));
  settle(controller);
  const { [LIPS]: lips, ...rest } = weights(mesh);
  assert.ok(lips > 0, "the lips come forward");
  assert.deepEqual(rest, OLD_POUT, "the old pout is unchanged underneath");
});

test("without the lip morph, pout is exactly the old pout and stays available", () => {
  const mesh = meshFor(["pout", "happy"], [LIPS]);
  const controller = new ExpressionController(mesh, catalog);
  assert.equal(controller.isAvailable("pout"), true);
  assert.deepEqual(controller.getMissingMorphs("pout"), []);
  assert.ok(controller.setExpression("pout"));
  settle(controller);
  assert.deepEqual(weights(mesh), OLD_POUT);
  assert.deepEqual(Object.keys(mesh.morphTargetInfluences), Object.keys([...mesh.morphTargetInfluences]), "no stray undefined index is written");
  assert.deepEqual(controller.shownMood(), { target: "pout", previous: null, targetWeight: 1, observedWeight: 1, settled: true });
});

test("a missing required morph still makes the preset unavailable", () => {
  const controller = new ExpressionController(meshFor(["pout", "happy"], [LIPS, "口角下げ"]), catalog);
  assert.equal(controller.isAvailable("pout"), false);
  assert.deepEqual(controller.getMissingMorphs("pout"), ["口角下げ"], "only the required one is reported");
});

test("neutral and another mood clear the lips, even when pout is cut short", () => {
  for (const next of ["neutral", "happy"]) {
    for (const frames of [5, 300]) {
      const mesh = meshFor(["pout", "happy"]);
      const controller = new ExpressionController(mesh, catalog);
      controller.setExpression("pout");
      for (let i = 0; i < frames; i += 1) controller.update(1 / 60);
      controller.setExpression(next);
      settle(controller);
      assert.equal(mesh.morphTargetInfluences[mesh.morphTargetDictionary[LIPS]] < 1e-6, true, `${next} after ${frames} frames`);
    }
  }
});
