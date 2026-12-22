"""Two-arm and contact poses (#284): gasshō, heart hands, facepalm, arms crossed, finger heart.

Drafted in Blender, then posed by the user (gasshō, heart hands and arms
crossed are the user's own; the user re-posed the finger heart with both hands
on 21 Dec 2026). Each is checked as a committed file: it parses,
moves the arms it should (plus a little neck or chest bow for gasshō and the
heart), keeps any face to the user's wink, and has a sidecar that tells the
agent when it fits. See docs/speech-actions.md.
"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools" / "yidhari-poses" / "yidhari_poses"))

from controller.actions import POSES_DIR, list_poses, pose_settings  # noqa: E402
from vpd_lib import parse_vpd  # noqa: E402

# Pose name → (the arms it moves, the body bones it may bow, winks).
POSES = {
    "gassho": ({"右", "左"}, {"上半身2", "首"}, True),
    "heart-hands": ({"右", "左"}, {"首"}, True),
    "finger-heart": ({"右", "左"}, {"首"}, True),
    "facepalm": ({"右"}, set(), False),
    "arms-crossed": ({"右", "左"}, set(), False),
}
ARM_PARTS = {"肩P", "肩", "腕", "腕捩", "ひじ", "手捩", "手首", "ダミー"} | {
    finger + joint
    for finger, joints in (("親指", "０１２"), ("人指", "１２３"), ("中指", "１２３"), ("薬指", "１２３"), ("小指", "１２３"))
    for joint in joints
}
# The user's wink faces: the thumbs-up face (#283) and its second variants.
WINK_FACE = {"ウィンク", "ウィンク２", "笑い", "にやり", "にやり２", "お", "お２", "歯上", "歯下"}


def load(name: str):
    return parse_vpd((POSES_DIR / f"{name}.vpd").read_bytes())


class TwoArmPoseTests(unittest.TestCase):
    def test_each_pose_is_committed_with_a_sidecar(self):
        for name in POSES:
            with self.subTest(name=name):
                self.assertTrue((POSES_DIR / f"{name}.vpd").is_file())
                self.assertTrue((POSES_DIR / f"{name}.json").is_file())

    def test_each_pose_moves_its_arms_and_at_most_a_small_bow(self):
        for name, (sides, bow, _) in POSES.items():
            with self.subTest(name=name):
                names = {bone.name for bone in load(name).bones}
                body = {n for n in names if n[0] not in "右左"}
                arms = names - body
                self.assertTrue(body <= bow, f"body bones beyond the bow: {body - bow}")
                self.assertEqual({n[0] for n in arms}, sides, "its own arms")
                self.assertTrue({n[1:] for n in arms} <= ARM_PARTS, "arm and hand bones only")
                for side in sides:
                    self.assertTrue({side + "ひじ", side + "手首", side + "人指１"} <= arms, f"{side} forearm and fingers")

    def test_the_hearts_wink_and_the_others_keep_a_plain_face(self):
        for name, (_, _, winks) in POSES.items():
            with self.subTest(name=name):
                morphs = {morph.name: morph.weight for morph in load(name).morphs}
                if winks:
                    self.assertGreater(max(morphs.get("ウィンク", 0), morphs.get("ウィンク２", 0)), 0.9, "a full wink")
                    self.assertTrue(set(morphs) <= WINK_FACE, f"only the wink face: {set(morphs) - WINK_FACE}")
                else:
                    self.assertEqual(morphs, {}, "no morph")

    def test_sidecars_say_when_each_pose_fits(self):
        for name in POSES:
            with self.subTest(name=name):
                raw = json.loads((POSES_DIR / f"{name}.json").read_text(encoding="utf-8"))
                settings = pose_settings(raw)
                self.assertIs(settings["speech"], True, "plays while she speaks")
                self.assertGreaterEqual(settings["speechHold"], 1.5)
                self.assertLessEqual(settings["speechHold"], 2.5)
                self.assertEqual(settings.get("label"), raw["label"], "the label survives cleaning")
                self.assertEqual(settings.get("description"), raw["description"], "the description survives cleaning")
                self.assertGreater(len(settings["description"]), 20)

    def test_the_agent_sees_them(self):
        listed = {pose["name"]: pose for pose in list_poses()}
        for name in POSES:
            with self.subTest(name=name):
                self.assertIn("description", listed.get(name, {}))


if __name__ == "__main__":
    unittest.main()
