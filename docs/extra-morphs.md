# Extra morphs: the tongue (#299) and the lips (#393)

`伊德海莉.pmx` has 56 morphs and none of them moves the tongue. It has no
tongue bone either. The tongue mesh is there, so issue #299 adds new
**vertex morphs** for it. They are authored in Blender, exported to a small
JSON file, and added to the model **when the renderer loads it**. The private
PMX file is never edited. Issue #393 adds a lip morph for `pout` the same way:
see [The lip morph](#the-lip-morph-393).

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
With both files, the status reads `Ready · 60 morphs`.

Each file in `EXTRA_MORPHS` is checked on its own, so a refused lip file leaves
the tongue working. Extra morphs also get sliders in the morph audition panel,
in the **Extra** group.

## The lip morph (#393)

`唇突き出し` (kuchibiru tsukidashi, "lips pushed out") is in
[`assets/morphs/lips.json`](../assets/morphs/lips.json). It projects both closed
lips forward. The PMX has no morph that does this alone: `口上` moves the lips
2.58 mm forward but also 3.80 mm up.

It moves 275 vertices of the face skin, the lip line and the front of the mouth
lining. Teeth and tongue stay still. Every offset points straight forward, so
there is no vertical or sideways drift. At weight 1:

| Point (midline, PMX vertex) | Forward | Up |
| --- | --- | --- |
| Upper lip (115) | 3.44 mm | 0 |
| Upper lip edge (125) | 3.86 mm | 0 |
| Lower lip edge (160) | 4.56 mm | 0 |
| Lower lip (159) | 5.00 mm | 0 |
| Fold above the chin (164) | 1.88 mm | 0 |
| Mouth corners | 0 | 0 |

The lower lip leads. An even push made the upper lip look like a beak, because
it already sits about 4 mm further forward at rest.

### How the lip shape was drafted

The draft is procedural (`assets/private/pout-393/sculpt.py`, gitignored), from
Basis into a new key in `assets/private/blender/pout-393.blend`:

1. Fit the height of the lip line against the distance from the midline, and
   measure each vertex's height from that line.
2. Weight by that height: a monotone curve, 0 below the chin fold and under the
   nose, highest on the lower lip.
3. Weight by the distance from the midline: `(1 − (x / 10.5 mm)²)²`, which
   reaches 0 at the corners.
4. Fade the mouth lining out behind the lips, so only its front edge follows.

Vertices that touch at rest get the same offset, so no gap opens. The new key
is the only change: the other keys and the topology are identical to the source.

A BVH overlap test compared each mouth shape with and without the morph, at
0.25, 0.5, 0.75 and 1: rest, the pout's mouth, the vowels, `□`, `ワ２`, wide and
narrow mouths, `舌出し`, and the pout with speech vowels. It found no new
crossing of skin with skin, lips with teeth, or skin with the mouth lining. As a
control, pushing the lips 4 mm backwards does report crossings with the teeth.

### In the pout

`pout` adds `唇突き出し` 0.8 to its earlier morphs, which are unchanged. The
preset lists it as optional:

```json
"pout": { "morphs": { "口角下げ": 1, "唇突き出し": 0.8 }, "optional": ["唇突き出し"] }
```

(Shortened.) A preset with a missing morph is normally unavailable. An optional
one is skipped instead, so another model, or a refused file, still shows the
earlier pout. Every optional name must be in the preset's `morphs`.

Speech does not take the morph over. Like the mouth corners, it keeps its mood
weight while the visemes open and close the mouth, so she talks with a pout.

From straight ahead the change is barely visible: the shading is flat and the
lips move toward the camera. It reads in three-quarter view and in profile.

To export it again, use the commands in [Exporting](#exporting) with
`pout-393.blend`, `--keys 唇突き出し` and `--out assets/morphs/lips.json`.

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
  committed files against the real PMX (skipped when the PMX is absent).
- `tests/renderer/expression-controller.test.mjs`: the pout with and without
  the lip morph, and clearing it.
- `tests/renderer/morph-audition.test.mjs`: sliders for extra morphs.
- `tests/renderer/idle-motion.test.mjs`: the tongue actions stay on the
  checked path, even when cut short, and ease back to exactly 0.
- `tests/test_speech_actions.py`: the bridge refuses the tongue tags while
  she speaks.
