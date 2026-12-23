// Turn a Blender shape-key dump into assets/morphs/<name>.json (#299).
//
//   node tools/morph-export/export.mjs --pmx yidhari-mmd/伊德海莉.pmx \
//     --dump /tmp/tongue-dump.json --out assets/morphs/tongue.json
//
// The PMX is parsed exactly as the renderer parses it (three.js MMDParser,
// left-to-right), so the model digest matches what the renderer computes.
// The dump's vertex positions are checked against the PMX first: a different
// model or vertex order is refused. See docs/extra-morphs.md.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { MMDParser } from "three/examples/jsm/libs/mmdparser.module.js";
import { buildMorphFile, modelFingerprint } from "../../renderer/extra-morphs.js";

const { values } = parseArgs({ options: { pmx: { type: "string" }, dump: { type: "string" }, out: { type: "string" } } });
if (!values.pmx || !values.dump || !values.out) {
  console.error("usage: export.mjs --pmx <model.pmx> --dump <dump.json> --out <morphs.json>");
  process.exit(2);
}
const bytes = readFileSync(values.pmx);
const data = new MMDParser.Parser().parsePmx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), true);
const pmx = { ...(await modelFingerprint(data.vertices)), positionOf: (index) => data.vertices[index].position };
const taken = new Set(data.morphs.map((morph) => morph.name));
const dump = JSON.parse(readFileSync(values.dump, "utf8"));
try {
  const file = buildMorphFile(dump, pmx);
  for (const morph of file.morphs) {
    if (taken.has(morph.name)) throw new Error(`${morph.name} is already a morph of the PMX`);
    console.log(`${morph.name}: ${morph.offsets.length} vertices`);
  }
  // One morph per line keeps diffs readable; offsets stay compact.
  const lines = file.morphs.map((morph) => `    ${JSON.stringify(morph)}`);
  writeFileSync(values.out, `{\n  "version": ${file.version},\n  "model": ${JSON.stringify(file.model)},\n  "morphs": [\n${lines.join(",\n")}\n  ]\n}\n`);
  console.log(`wrote ${values.out}`);
} catch (error) {
  console.error(`refused: ${error.message}`);
  process.exit(1);
}
