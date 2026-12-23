"""Derive the thumbs-up and middle-finger poses from elated-fist's raised left fist.

Usage: python tools/hand-poses/derive.py <out_dir> [json overrides]

It reads assets/poses/elated-fist.vpd and writes thumbs-up and middle-finger
VPDs into out_dir. With no overrides they are the first, derived version;
the committed poses were then polished in Blender (see docs/held-poses.md,
"Hand poses: thumbs up and middle finger"), so it refuses to overwrite an
existing file. Overrides for comparison grids:
  {"suffix": "-try", "ttwist": -75, "mtwist": -45, "tuck": 50,
   "tuck_axis": [-1, 0, 0]}
"""
import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
# The forearm's axis in 左手捩's VPD frame, measured in the renderer with
# elated-fist held (three.js frame, then x and y negated for VPD).
TWIST_AXIS = (-0.7737, 0.6334, 0.0173)
DEFAULTS = {"suffix": "", "ttwist": -75, "mtwist": -45, "tuck": 50, "tuck_axis": [-1, 0, 0]}
ID = [0.0, 0.0, 0.0, 1.0]


def quat(axis, deg):
    x, y, z = axis
    n = math.sqrt(x * x + y * y + z * z)
    s = math.sin(math.radians(deg) / 2)
    return [x / n * s, y / n * s, z / n * s, math.cos(math.radians(deg) / 2)]


def mul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return [aw * bx + ax * bw + ay * bz - az * by,
            aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw,
            aw * bw - ax * bx - ay * by - az * bz]


def read_bones(path):
    """(name, translation text, quaternion) for each bone; the file has CRLF line ends."""
    text = path.read_bytes().decode("shift_jis")
    found = re.findall(r"Bone\d+\{(.+?)\n\s*([-\d.,]+);[^\n]*\n\s*([-\d.,]+);", text)
    return [(name.strip(), trans, [float(v) for v in q.split(",")]) for name, trans, q in found]


def write(path, bones, edit, morphs):
    fmt = lambda v: ",".join(f"{x:.6f}" for x in v)  # noqa: E731
    lines = ["Vocaloid Pose Data file", "", "Yidhari.osm;\t\t// 親ファイル名",
             f"{len(bones)};\t\t\t\t// 総ポーズボーン数", ""]
    for i, (name, trans, q) in enumerate(bones):
        lines += [f"Bone{i}{{{name}", f"  {trans};\t\t\t\t// trans x,y,z",
                  f"  {fmt(edit(name, q))};\t\t// Quaternion x,y,z,w", "}", ""]
    for i, (name, weight) in enumerate(morphs):
        lines += [f"Morph{i}{{{name}", f"  {weight:.6f};\t\t\t\t// weight", "}", ""]
    with path.open("xb") as out:  # never overwrite a pose, polished or not
        out.write("\r\n".join(lines).encode("shift_jis"))


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    poses = Path(sys.argv[1])
    opts = {**DEFAULTS, **(json.loads(sys.argv[2]) if len(sys.argv) > 2 else {})}
    bones = read_bones(ROOT / "assets" / "poses" / "elated-fist.vpd")
    tuck = quat(opts["tuck_axis"], opts["tuck"])

    def thumbs_up(name, q):
        if name == "左手捩":
            return mul(q, quat(TWIST_AXIS, opts["ttwist"]))
        if name.startswith("左親指"):
            return ID  # the thumb straight; the other fingers stay curled
        return q

    def middle_finger(name, q):
        if name == "左手捩":
            return mul(q, quat(TWIST_AXIS, opts["mtwist"]))
        if name.startswith("左中指"):
            return ID
        if name in ("左親指１", "左親指２"):
            return tuck
        return q

    write(poses / f"thumbs-up{opts['suffix']}.vpd", bones, thumbs_up,
          [("ウィンク", 0.999), ("にやり", 0.6), ("笑い", 0.3)])
    write(poses / f"middle-finger{opts['suffix']}.vpd", bones, middle_finger,
          [("にやり", 0.7), ("ウィンク右", 0.999)])


if __name__ == "__main__":
    main()
