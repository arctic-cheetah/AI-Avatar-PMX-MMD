// Extra vertex morphs (#299): morphs authored in Blender, saved as offsets in
// assets/morphs/*.json, and added to the PMX's mesh when it loads. The PMX
// file itself is never edited. No DOM or Three.js imports, so node --test
// covers it (tests/renderer/extra-morphs.test.mjs). See docs/extra-morphs.md.

export const MORPH_FILE_VERSION = 1;
/** MMD Tools' import scale: Blender units per PMX unit. */
export const BLENDER_SCALE = 0.08;
/** Offsets shorter than this (PMX units) are left out of an export. */
export const OFFSET_EPSILON = 1e-4;
/** How far a Blender sample may sit from its PMX vertex (PMX units) before the export refuses. */
const SAMPLE_TOLERANCE = 1e-3;

/**
 * SHA-256 of vertex positions: little-endian float32 x, y, z in vertex order.
 * @param {Float32Array} positions
 * @returns {Promise<string>} Lowercase hex.
 */
export async function positionsDigest(positions) {
  const bytes = new DataView(new ArrayBuffer(positions.length * 4));
  positions.forEach((value, i) => bytes.setFloat32(i * 4, value, true));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes.buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The model a morph file must match: three.js's parsed PMX vertices.
 * @param {{ position: number[] }[]} vertices MMDParser's `data.vertices`.
 * @returns {Promise<{ vertexCount: number, positionsSha256: string }>}
 */
export async function modelFingerprint(vertices) {
  const positions = new Float32Array(vertices.length * 3);
  vertices.forEach(({ position }, i) => positions.set(position.slice(0, 3), i * 3));
  return { vertexCount: vertices.length, positionsSha256: await positionsDigest(positions) };
}

/**
 * A Blender coordinate (MMD Tools import) as three.js's parsed PMX position.
 * @param {number[]} co Blender x, y, z.
 * @returns {number[]}
 */
export function modelPosition([x, y, z]) {
  return [x / BLENDER_SCALE, z / BLENDER_SCALE, -y / BLENDER_SCALE];
}

const finite = (value) => typeof value === "number" && Number.isFinite(value);

/**
 * Check a whole morph file before anything uses it; throw with the reason.
 * @param {any} file The parsed JSON.
 * @param {{ vertexCount: number, positionsSha256: string }} model The loaded PMX.
 * @param {{ existing?: Iterable<string> }} [options] existing: the PMX's own morph names.
 * @returns {{ name: string, offsets: number[][] }[]} The morphs, in file order.
 */
export function validateMorphFile(file, model, { existing = [] } = {}) {
  if (!file || typeof file !== "object" || Array.isArray(file)) throw new Error("not a morph file");
  if (file.version !== MORPH_FILE_VERSION) throw new Error(`unsupported morph file version ${file.version}`);
  const made = file.model ?? {};
  if (made.vertexCount !== model.vertexCount) {
    throw new Error(`made for ${made.vertexCount} vertices, the PMX has ${model.vertexCount}`);
  }
  if (made.positionsSha256 !== model.positionsSha256) {
    throw new Error("made for a different model: vertex positions differ");
  }
  if (!Array.isArray(file.morphs) || file.morphs.length === 0) throw new Error("no morphs");
  const taken = new Set(existing);
  const seen = new Set();
  return file.morphs.map((morph, m) => {
    const name = morph?.name;
    if (typeof name !== "string" || !name.trim()) throw new Error(`morph ${m} has no name`);
    if (taken.has(name)) throw new Error(`${name} is already a morph of the PMX`);
    if (seen.has(name)) throw new Error(`${name} is in the file twice`);
    seen.add(name);
    const { offsets } = morph;
    if (!Array.isArray(offsets) || offsets.length === 0) throw new Error(`${name}: no offsets`);
    const vertices = new Set();
    offsets.forEach((entry, e) => {
      if (!Array.isArray(entry) || entry.length !== 4) throw new Error(`${name}: entry ${e} is not [vertex, x, y, z]`);
      const [index, ...offset] = entry;
      if (!Number.isInteger(index) || index < 0 || index >= model.vertexCount) {
        throw new Error(`${name}: vertex ${index} is out of range (${model.vertexCount} vertices)`);
      }
      if (!offset.every(finite)) throw new Error(`${name}: vertex ${index} has a non-finite offset`);
      if (vertices.has(index)) throw new Error(`${name}: vertex ${index} is listed twice`);
      vertices.add(index);
    });
    return { name, offsets };
  });
}

/**
 * Append checked morphs after the mesh's own targets; existing indices stay.
 * Works with relative targets and with MMDLoader's absolute ones.
 * @param {{ geometry: { morphAttributes: { position: any[] } }, morphTargetDictionary: Record<string, number>, morphTargetInfluences: number[] }} mesh
 * @param {{ name: string, offsets: number[][] }[]} morphs From validateMorphFile.
 * @param {(array: Float32Array, itemSize: number) => any} makeAttribute e.g. (a, n) => new THREE.BufferAttribute(a, n).
 * @returns {string[]} The names added.
 */
export function addMorphTargets(mesh, morphs, makeAttribute) {
  const { geometry } = mesh;
  const targets = geometry.morphAttributes.position;
  const length = targets[0]?.array.length ?? 0;
  // MMDLoader stores whole positions (morphTargetsRelative false), so a target
  // starts from the base mesh; relative targets start from zero offsets.
  const base = geometry.morphTargetsRelative ? null : geometry.attributes.position.array;
  const built = morphs.map(({ name, offsets }) => {
    const array = base ? Float32Array.from(base) : new Float32Array(length);
    for (const [index, x, y, z] of offsets) {
      array[index * 3] += x;
      array[index * 3 + 1] += y;
      array[index * 3 + 2] += z;
    }
    const attribute = makeAttribute(array, 3);
    attribute.name = name;
    return attribute;
  });
  for (const attribute of built) {
    mesh.morphTargetDictionary[attribute.name] = targets.length;
    targets.push(attribute);
    mesh.morphTargetInfluences.push(0);
  }
  return built.map((attribute) => attribute.name);
}

/**
 * Turn a Blender shape-key dump (tools/morph-export/dump_shape_keys.py) into
 * a morph file, after checking it was made on this PMX in its vertex order.
 * @param {{ vertexCount: number, samples: { index: number, basis: number[] }[], shapes: { name: string, offsets: { index: number, basis: number[], offset: number[] }[] }[] }} dump
 * @param {{ vertexCount: number, positionsSha256: string, positionOf: (index: number) => number[] }} pmx
 * @param {{ epsilon?: number }} [options]
 */
export function buildMorphFile(dump, pmx, { epsilon = OFFSET_EPSILON } = {}) {
  if (dump.vertexCount !== pmx.vertexCount) {
    throw new Error(`the Blender mesh has ${dump.vertexCount} vertices, the PMX has ${pmx.vertexCount}`);
  }
  const check = ({ index, basis }) => {
    const blender = modelPosition(basis);
    const actual = pmx.positionOf(index);
    if (blender.some((value, axis) => Math.abs(value - actual[axis]) > SAMPLE_TOLERANCE)) {
      const show = (p) => `(${p.map((v) => v.toFixed(4)).join(", ")})`;
      throw new Error(`vertex ${index} is at ${show(blender)} in Blender but ${show(actual)} in the PMX: not the same vertex order`);
    }
  };
  dump.samples.forEach(check);
  const round = (value) => Math.round(value * 1e6) / 1e6 + 0;
  const morphs = dump.shapes.map(({ name, offsets }) => {
    const kept = [];
    for (const entry of offsets) {
      check(entry);
      const [x, y, z] = modelPosition(entry.offset).map(round);
      if (Math.hypot(x, y, z) >= epsilon) kept.push([entry.index, x, y, z]);
    }
    return { name, offsets: kept.sort((a, b) => a[0] - b[0]) };
  });
  return { version: MORPH_FILE_VERSION, model: { vertexCount: pmx.vertexCount, positionsSha256: pmx.positionsSha256 }, morphs };
}
