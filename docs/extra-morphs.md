# Extra morphs: the tongue (#299)

`伊德海莉.pmx` has 56 morphs and none of them moves the tongue. It has no
tongue bone either. The tongue mesh is there, so issue #299 adds new
**vertex morphs** for it. They are authored in Blender, exported to a small
JSON file, and added to the model **when the renderer loads it**. The private
PMX file is never edited.

## The mesh

The `口舌` ("mouth and tongue") material holds three mesh islands:

| Island | PMX vertices | Weights | What it is |
| --- | --- | --- | --- |
| 0 | 64, within 1007–1133 | `頭` only | the tongue's underside |
| 1 | 63, within 1022–1131 | `頭` only | the tongue's top |
| 2 | 155, 1134–1288 | `頭`, `口中`, `口左`, `口右` | the inside of the mouth |

The tongue is islands 0 and 1: **127 vertices**. The islands come from face
connectivity within the material, rebuilt with three.js's `MMDParser`.

MMD Tools (Blender, import scale 0.08) keeps the PMX vertex order. A Blender
coordinate `(x, y, z)` is three.js's parsed PMX position `(x, z, -y) / 0.08`.
That is the same mapping the Goo bake uses ([goo-bake.md](./goo-bake.md)).

## The three morphs

| Morph | Reading | What it does |
| --- | --- | --- |
| `舌上げ` | shita-age | The tongue lifts behind the teeth, into the gap between them. A path step only, never shown on its own for long |
| `舌ちょい` | shita-choi | A peek: the tip comes about 3 mm past the lower lip |
| `舌出し` | shita-dashi | Tongue out: about 8.5 mm past the lower lip, flattened, curling down over it |

The shapes were made for a mouth opened by `あ` 0.6. Each stays inside the
gap between the teeth and on top of the lower lip at that opening.

**Why a lift step.** A morph moves each vertex in a straight line. Straight
from rest to `舌出し`, the tip cuts through the lower teeth around half way:
it starts 2 mm below and behind their edge. So every action goes
0 → `舌上げ` → `舌出し` (or `舌ちょい`): the far shape grows only as `舌上げ`
gives way, so the two weights add up to 1.

### How the shapes were drafted

The drafts are procedural, in Blender (`assets/private/tongue-299/draft.py`,
gitignored with the other private working files):

1. Work in the posed frame: Basis plus `あ` 0.6.
2. Weight each tongue vertex by its distance from the back of the tongue,
   0 at the back and 1 at the tip. The back moves least.
3. Push the tongue forward by that weight (21 mm at the tip for `舌出し`),
   narrow it by up to 35 % and flatten it by up to 55 %.
4. Raise the front so its centre line passes between the teeth and clears
   the lower lip.
5. Bend everything past the lower lip down around a circle of 8 mm radius,
   at most 1.1 rad (63°).
6. Push any vertex that still lies inside the lips or teeth back out by 0.3 mm.

The user picked the second draft on 15 December 2026: longer than the first
(about 4 mm out), with more curl, and with a visible `舌ちょい`.

### Checks

The draft script checks every step of each path for triangles of the tongue
that cross the teeth or the face around the mouth (BVH overlap), compared
with the rest pose. Paths checked, at 101 steps each:

- 0 → `舌上げ` → `舌出し` and 0 → `舌上げ` → `舌ちょい`;
- with the mouth opening from 0 to `あ` 0.6 while the tongue lifts;
- plain, with `ウィンク` + `口角上げ` 0.5 (てへぺろ), and with `まばたき`.

None crosses the teeth, lips or chin. The inside of the mouth (island 2)
already overlaps the tongue 21 times at rest; the check ignores that island.

Grids of the drafts are kept in `assets/private/tongue-299/` (gitignored):
`299-grid-C-longer-path.png` and `299-grid-D-longer-wink-tehepero.png`
show the path and the てへぺろ face from the front, three-quarter and side.

## The morph file

[`assets/morphs/tongue.json`](../assets/morphs/tongue.json):

```json
{
  "version": 1,
  "model": { "vertexCount": 39251, "positionsSha256": "…" },
  "morphs": [
    { "name": "舌上げ", "offsets": [[1007, 0.0, 0.01, 0.02], "…"] }
  ]
}
```

- `model.vertexCount` and `model.positionsSha256` name the model it was made
  for. The digest is SHA-256 over every vertex position as three.js parses it
  (little-endian float32 `x, y, z`, in vertex order). A different or edited
  model refuses the file.
- Each morph lists `[vertex, x, y, z]`: a PMX vertex index and its offset, in
  the same space as the digest. Vertices that move less than 1e-4 units are
  left out.
- The offsets come from the private model, like the poses in
  `assets/poses/`. The repository is private, so the file is committed.

## Exporting

1. Dump the shape keys from Blender:

   ```bash
   blender -b assets/private/blender/tongue-299.blend \
     --python tools/morph-export/dump_shape_keys.py -- \
     --mesh 伊德海莉_mesh --keys 舌上げ,舌ちょい,舌出し \
     --out /tmp/tongue-dump.json
   ```

   It reads the shape keys' own coordinates, not the evaluated mesh, so the
   outline modifier's extra vertices do not matter.

2. Convert and check them against the PMX:

   ```bash
   node tools/morph-export/export.mjs --pmx yidhari-mmd/伊德海莉.pmx \
     --dump /tmp/tongue-dump.json --out assets/morphs/tongue.json
   ```

   It refuses a dump whose vertex count or sample positions do not match the
   PMX (another model, or a changed vertex order), so offsets never land on
   the wrong vertices.

## In the renderer

`renderer/extra-morphs.js` (no DOM or Three.js imports, so `node --test`
covers it):

- `modelFingerprint(vertices)` reads the vertex count and digest of the
  parsed PMX.
- `validateMorphFile(file, model, { existing })` checks the whole file first
  and throws with the reason: the version, the model, then each morph's name
  (not empty, not already a PMX morph, not twice) and offsets (a whole index
  in range, finite numbers, no vertex twice).
- `addMorphTargets(mesh, morphs, makeAttribute)` appends each morph after the
  PMX's own: a new relative `morphAttributes.position` entry, a
  `morphTargetDictionary` index and a 0 in `morphTargetInfluences`. Existing
  indices do not change. MMDLoader stores whole positions
  (`morphTargetsRelative` is false), so a new target starts as a copy of the
  base mesh plus the offsets; otherwise every other vertex would be pulled
  toward the origin as the weight rises.

`main.js` loads the file after the PMX is parsed and built, before the mesh
is used. A refused or missing file leaves the model as it was, and the
status line says why, for example
`Ready · 56 morphs · tongue morphs refused: made for a different model: vertex positions differ`.
With the file, the status reads `Ready · 59 morphs`.

## Actions

See [Tongue actions](./idle-behaviours.md#tongue-actions-299). The actions are
not speech-safe: the bridge drops `[@tongue-out]`, `[@tongue-peek]` and
`[@tehepero]` from speech, and the chat prompt does not offer them. The agent's
`play_action` may still ask for them, so the renderer checks too
(`stopsWhileSpeaking` in `renderer/speech-actions.js`): it refuses one while
a clip plays, and stops one that is playing when speech starts.

## Tests

- `tests/renderer/extra-morphs.test.mjs`: the digest, the loader's checks,
  adding targets, the Blender mapping, the exporter, and a check of the
  committed file against the real PMX (skipped when the PMX is absent).
- `tests/renderer/idle-motion.test.mjs`: the tongue actions stay on the
  checked path, even when cut short, and ease back to exactly 0.
- `tests/test_speech_actions.py`: the bridge refuses the tongue tags while
  she speaks.
