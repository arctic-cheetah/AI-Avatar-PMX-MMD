// Morphs added at load time (#299, #393) get sliders and can be held on their
// own, like the PMX's own morphs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MorphAudition, PANELS, buildMorphInventory } from "../../renderer/morph-audition.js";

const data = { morphs: [
  { name: "口横狭め", englishName: "Fac_Mth_L_In", panel: 3 },
  { name: "gone", englishName: "", panel: 4 },
] };
const mesh = () => ({ morphTargetDictionary: { "口横狭め": 0, "唇突き出し": 1 }, morphTargetInfluences: [0, 0] });

test("the inventory lists the PMX's morphs first, then the extra ones in their own group", () => {
  const inventory = buildMorphInventory(data, mesh());
  assert.deepEqual(inventory.map(({ name, index }) => [name, index]), [["口横狭め", 0], ["唇突き出し", 1]]);
  const extra = inventory[1];
  assert.equal(extra.romaji, "kuchibiru tsukidashi");
  assert.equal(PANELS.find((panel) => panel.id === extra.panel)?.label, "Extra");
});

test("an extra morph can be driven alone, and clearing it returns to 0", () => {
  const target = mesh();
  const audition = new MorphAudition(target, buildMorphInventory(data, target));
  assert.deepEqual(audition.setWeights({ "唇突き出し": 0.5 }), []);
  audition.apply();
  assert.deepEqual(target.morphTargetInfluences, [0, 0.5]);
  audition.clear();
  target.morphTargetInfluences.fill(0);
  audition.apply();
  assert.deepEqual(target.morphTargetInfluences, [0, 0]);
});
