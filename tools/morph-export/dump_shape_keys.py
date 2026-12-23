"""Dump Blender shape keys for tools/morph-export/export.mjs (#299).

Run inside Blender on a file with the MMD Tools import of the PMX:

    blender -b assets/private/blender/tongue-299.blend \\
      --python tools/morph-export/dump_shape_keys.py -- \\
      --mesh 伊德海莉_mesh --keys 舌上げ,舌ちょい,舌出し --out /tmp/tongue-dump.json

It reads the shape keys' own coordinates (not the evaluated mesh), in
Blender's vertex order, and writes each moved vertex's basis position and
offset, plus evenly spread basis samples. export.mjs checks those positions
against the PMX before converting anything. See docs/extra-morphs.md.
"""

import argparse
import json
import sys

import bpy  # noqa: F401  (Blender only)

EPSILON = 1e-9  # Blender units; export.mjs applies the real threshold
SAMPLES = 64


def main(argv):
    parser = argparse.ArgumentParser()
    parser.add_argument("--mesh", required=True)
    parser.add_argument("--keys", required=True, help="comma-separated shape key names")
    parser.add_argument("--out", required=True)
    args = parser.parse_args(argv)

    mesh = bpy.data.objects[args.mesh].data
    blocks = mesh.shape_keys.key_blocks
    basis = [tuple(point.co) for point in mesh.shape_keys.reference_key.data]
    count = len(basis)
    step = (count - 1) / (SAMPLES - 1)
    samples = sorted({round(i * step) for i in range(SAMPLES)})
    shapes = []
    for name in args.keys.split(","):
        if name not in blocks:
            sys.exit(f"no shape key {name}")
        offsets = []
        for index, point in enumerate(blocks[name].data):
            offset = [a - b for a, b in zip(point.co, basis[index])]
            if max(abs(v) for v in offset) > EPSILON:
                offsets.append({"index": index, "basis": list(basis[index]), "offset": offset})
        shapes.append({"name": name, "offsets": offsets})
        print(f"{name}: {len(offsets)} vertices move")
    dump = {
        "vertexCount": count,
        "samples": [{"index": i, "basis": list(basis[i])} for i in samples],
        "shapes": shapes,
    }
    with open(args.out, "w", encoding="utf-8") as handle:
        json.dump(dump, handle, ensure_ascii=False)


main(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
