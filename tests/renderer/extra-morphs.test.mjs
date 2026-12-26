// Extra vertex morphs (#299): morphs authored in Blender and added to the PMX
// at load time, so the private model file stays unchanged. A file made for a
// different model, or with a bad entry, is refused whole and the reason shown.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MMDParser } from "three/examples/jsm/libs/mmdparser.module.js";
import {
  MORPH_FILE_VERSION, addMorphTargets, buildMorphFile, modelFingerprint, modelPosition, positionsDigest, validateMorphFile,
} from "../../renderer/extra-morphs.js";

const POSITIONS = new Float32Array([0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

async function model() {
  return { vertexCount: 4, positionsSha256: await positionsDigest(POSITIONS) };
}

async function file(morphs = [{ name: "舌出し", offsets: [[1, 0.5, 0, -0.25], [3, 0, 1, 0]] }]) {
  return { version: MORPH_FILE_VERSION, model: await model(), morphs };
}

/** A stand-in for a SkinnedMesh with two PMX morphs already built. */
function mesh() {
  const attribute = (array, itemSize) => ({ array, itemSize });
  return {
    geometry: {
      morphAttributes: { position: [attribute(new Float32Array(12), 3), attribute(new Float32Array(12), 3)] },
      morphTargetsRelative: true,
    },
    morphTargetDictionary: { "あ": 0, "まばたき": 1 },
    morphTargetInfluences: [0.3, 0.7],
  };
}
const makeAttribute = (array, itemSize) => ({ array, itemSize });

test("the positions digest is the SHA-256 of little-endian float32 x, y, z in vertex order", async () => {
  assert.equal(await positionsDigest(new Float32Array([])),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  const a = await positionsDigest(POSITIONS);
  assert.match(a, /^[0-9a-f]{64}$/);
  const moved = POSITIONS.slice();
  moved[4] = Math.fround(2.0001);
  assert.notEqual(await positionsDigest(moved), a, "a moved vertex changes the digest");
});

test("the fingerprint reads three.js's parsed PMX vertices: count and digest", async () => {
  const vertices = [[0, 0, 0], [1, 2, 3], [4, 5, 6], [7, 8, 9]].map((position) => ({ position }));
  assert.deepEqual(await modelFingerprint(vertices), await model());
});

test("a valid file adds each morph as a new target after the PMX's own, with its offsets", async () => {
  const target = mesh();
  const checked = validateMorphFile(await file(), await model(), { existing: Object.keys(target.morphTargetDictionary) });
  const added = addMorphTargets(target, checked, makeAttribute);
  assert.deepEqual(added, ["舌出し"]);
  assert.deepEqual(target.morphTargetDictionary, { "あ": 0, "まばたき": 1, "舌出し": 2 }, "existing indices are unchanged");
  assert.deepEqual(target.morphTargetInfluences, [0.3, 0.7, 0], "existing weights are kept; the new one starts at 0");
  const { array, itemSize, name } = target.geometry.morphAttributes.position[2];
  assert.equal(itemSize, 3);
  assert.equal(name, "舌出し");
  assert.deepEqual([...array], [0, 0, 0, 0.5, 0, -0.25, 0, 0, 0, 0, 1, 0], "relative offsets at the listed vertices only");
});

test("MMDLoader's absolute targets (morphTargetsRelative false) get the base position plus the offset", async () => {
  const target = mesh();
  target.geometry.morphTargetsRelative = false;
  target.geometry.attributes = { position: { array: new Float32Array([0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) } };
  addMorphTargets(target, validateMorphFile(await file(), await model()), makeAttribute);
  assert.deepEqual([...target.geometry.morphAttributes.position[2].array], [0, 0, 0, 1.5, 2, 2.75, 4, 5, 6, 7, 9, 9],
    "every other vertex keeps its own position, so a weight never pulls it to the origin");
});

test("several morphs keep their file order", async () => {
  const target = mesh();
  const morphs = [{ name: "舌上げ", offsets: [[0, 0, 1, 0]] }, { name: "舌出し", offsets: [[1, 1, 0, 0]] }];
  addMorphTargets(target, validateMorphFile(await file(morphs), await model()), makeAttribute);
  assert.deepEqual(target.morphTargetDictionary, { "あ": 0, "まばたき": 1, "舌上げ": 2, "舌出し": 3 });
});

test("a file for another model is refused with the reason", async () => {
  const other = { ...(await model()), vertexCount: 5 };
  const valid = await file();
  assert.throws(() => validateMorphFile(valid, other), /made for 4 vertices, the PMX has 5/);
  const different = { vertexCount: 4, positionsSha256: "f".repeat(64) };
  await assert.rejects(async () => validateMorphFile(await file(), different), /made for a different model: vertex positions differ/);
});

test("bad entries refuse the whole file and say which morph and why", async () => {
  const cases = [
    [{ version: 2 }, /unsupported morph file version 2/],
    [{ morphs: [] }, /no morphs/],
    [{ morphs: [{ name: "", offsets: [[0, 0, 0, 1]] }] }, /morph 0 has no name/],
    [{ morphs: [{ name: "x", offsets: [] }] }, /x: no offsets/],
    [{ morphs: [{ name: "x", offsets: [[4, 0, 0, 1]] }] }, /x: vertex 4 is out of range \(4 vertices\)/],
    [{ morphs: [{ name: "x", offsets: [[-1, 0, 0, 1]] }] }, /x: vertex -1 is out of range/],
    [{ morphs: [{ name: "x", offsets: [[1.5, 0, 0, 1]] }] }, /x: vertex 1.5 is out of range/],
    [{ morphs: [{ name: "x", offsets: [[1, 0, Number.NaN, 1]] }] }, /x: vertex 1 has a non-finite offset/],
    [{ morphs: [{ name: "x", offsets: [[1, 0, "1", 1]] }] }, /x: vertex 1 has a non-finite offset/],
    [{ morphs: [{ name: "x", offsets: [[1, 0, 1]] }] }, /x: entry 0 is not \[vertex, x, y, z\]/],
    [{ morphs: [{ name: "x", offsets: [[1, 0, 0, 1], [1, 0, 1, 0]] }] }, /x: vertex 1 is listed twice/],
    [{ morphs: [{ name: "x", offsets: [[1, 0, 0, 1]] }, { name: "x", offsets: [[2, 0, 0, 1]] }] }, /x is in the file twice/],
  ];
  for (const [patch, reason] of cases) {
    const bad = { ...(await file()), ...patch };
    assert.throws(() => validateMorphFile(bad, { vertexCount: 4, positionsSha256: bad.model.positionsSha256 }), reason, reason.source);
  }
  await assert.rejects(async () => validateMorphFile(await file(), await model(), { existing: ["舌出し"] }),
    /舌出し is already a morph of the PMX/);
  assert.throws(() => validateMorphFile(null, { vertexCount: 4, positionsSha256: "" }), /not a morph file/);
});

test("a refused file leaves the mesh untouched", async () => {
  const target = mesh();
  const before = JSON.stringify(target);
  await assert.rejects(async () => addMorphTargets(target, validateMorphFile(await file([{ name: "x", offsets: [[9, 0, 0, 1]] }]), await model()), makeAttribute));
  assert.equal(JSON.stringify(target), before);
});

test("Blender (MMD Tools, scale 0.08) maps to three.js's parsed PMX as (x, z, -y) / 0.08", () => {
  const [x, y, z] = modelPosition([0.08, -0.16, 0.24]);
  assert.ok(Math.abs(x - 1) < 1e-12 && Math.abs(y - 3) < 1e-12 && Math.abs(z - 2) < 1e-12);
});

test("buildMorphFile converts Blender offsets, drops tiny ones and checks the vertex order against the PMX", async () => {
  const pmx = { vertexCount: 4, positionsSha256: await positionsDigest(POSITIONS), positionOf: (i) => [...POSITIONS.slice(i * 3, i * 3 + 3)] };
  // Blender coordinates of PMX vertices 1 and 3: (x, -z, y) * 0.08.
  const blender = (i) => { const [x, y, z] = pmx.positionOf(i); return [x * 0.08, -z * 0.08, y * 0.08]; };
  const dump = {
    vertexCount: 4,
    samples: [1, 3].map((index) => ({ index, basis: blender(index) })),
    shapes: [{ name: "舌出し", offsets: [
      { index: 1, basis: blender(1), offset: [0.008, 0, 0] },
      { index: 2, basis: blender(2), offset: [0, 1e-7, 0] },
    ] }],
  };
  const built = buildMorphFile(dump, pmx, { epsilon: 1e-4 });
  assert.equal(built.version, MORPH_FILE_VERSION);
  assert.deepEqual(built.model, { vertexCount: 4, positionsSha256: pmx.positionsSha256 });
  assert.deepEqual(built.morphs, [{ name: "舌出し", offsets: [[1, 0.1, 0, 0]] }], "vertex 2's tiny offset is dropped");
  assert.doesNotThrow(() => validateMorphFile(built, pmx));

  const shuffled = { ...dump, samples: [{ index: 1, basis: blender(3) }] };
  assert.throws(() => buildMorphFile(shuffled, pmx), /vertex 1 is at .* in Blender but .* in the PMX: not the same vertex order/);
  assert.throws(() => buildMorphFile({ ...dump, vertexCount: 5 }, pmx), /Blender mesh has 5 vertices, the PMX has 4/);
});

const MODEL = fileURLToPath(new URL("../../yidhari-mmd/伊德海莉.pmx", import.meta.url));
const TONGUE = fileURLToPath(new URL("../../assets/morphs/tongue.json", import.meta.url));

test("the committed tongue morphs match the real PMX and touch only the tongue", { skip: !existsSync(MODEL) && "private PMX not present" }, async () => {
  const bytes = readFileSync(MODEL);
  const data = new MMDParser.Parser().parsePmx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), true);
  const fingerprint = await modelFingerprint(data.vertices);
  const tongue = JSON.parse(readFileSync(TONGUE, "utf8"));
  const checked = validateMorphFile(tongue, fingerprint, { existing: data.morphs.map((m) => m.name) });
  assert.deepEqual(checked.map((m) => m.name), ["舌上げ", "舌ちょい", "舌出し"]);
  // The tongue is the 口舌 material's two small islands: PMX vertices 1007-1133.
  for (const morph of checked) {
    for (const [index] of morph.offsets) assert.ok(index >= 1007 && index <= 1133, `${morph.name} moves vertex ${index}`);
  }
});

const LIPS = fileURLToPath(new URL("../../assets/morphs/lips.json", import.meta.url));

test("the committed lip morph pushes both lips straight forward, closed, with still corners (#393)", { skip: !existsSync(MODEL) && "private PMX not present" }, async () => {
  const bytes = readFileSync(MODEL);
  const data = new MMDParser.Parser().parsePmx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), true);
  const taken = [...data.morphs.map((m) => m.name), ...JSON.parse(readFileSync(TONGUE, "utf8")).morphs.map((m) => m.name)];
  const checked = validateMorphFile(JSON.parse(readFileSync(LIPS, "utf8")), await modelFingerprint(data.vertices), { existing: taken });
  assert.deepEqual(checked.map((m) => m.name), ["唇突き出し"]);
  const offsets = new Map(checked[0].offsets.map(([index, ...offset]) => [index, offset]));
  const forward = (index) => (offsets.get(index)?.[2] ?? 0) * 80; // mm: 0.08 m per PMX unit

  for (const [index, [x, y, z]] of offsets) {
    assert.ok(x === 0 && y === 0 && z > 0, `vertex ${index} moves only forward`);
    assert.ok(index < 1289, `vertex ${index} is skin, lip line or mouth lining, not teeth or hair`);
    assert.ok(index < 1007 || index > 1133, `vertex ${index} is not the tongue`);
  }
  // Midline vertices: upper lip, its edge, the lower lip's edge, the lower lip.
  const [upper, upperEdge, lowerEdge, lower] = [115, 125, 160, 159].map(forward);
  assert.ok(upper > 3 && upperEdge > 3 && lowerEdge > 3 && lower > 3, "both lips clearly come forward");
  assert.ok(lower > upper, "the lower lip leads, as in a pout");

  // The lip line (vertices 887-1006) ends at the mouth corners.
  const line = Array.from({ length: 120 }, (_, i) => 887 + i);
  const corner = Math.max(...line.map((i) => Math.abs(data.vertices[i].position[0])));
  for (const i of line.filter((v) => Math.abs(data.vertices[v].position[0]) > corner * 0.97)) {
    assert.ok(forward(i) < 0.01, `corner vertex ${i} stays`);
  }
  // Vertices that touch at rest move together, so no gap opens between the lips, line and lining.
  const together = new Map();
  for (let i = 0; i < 1007; i += 1) {
    const key = data.vertices[i].position.map((v) => v.toFixed(4)).join();
    if (together.has(key)) assert.ok(Math.abs(forward(i) - together.get(key)) < 0.02, `vertex ${i} splits from its twin`);
    else together.set(key, forward(i));
  }
  for (let i = 1134; i < 1289; i += 1) {
    const key = data.vertices[i].position.map((v) => v.toFixed(4)).join();
    if (together.has(key)) assert.ok(Math.abs(forward(i) - together.get(key)) < 0.02, `lining vertex ${i} splits from the lip`);
  }
});
