"""One-arm gesture poses, set 2 (#283): seven Blender VPD poses for everyday talk.

The hand to ear, chotto wave, so-so and finger to lips (drafted
in Blender, then polished by the user), and the user's counting poses (two,
three and four fingers up). The finger heart was re-posed by the user with
both hands on 21 Dec 2026, so it is checked in test_two_arm_poses.py. Each is checked as a committed file: it parses,
moves one arm, keeps any face to the wink the user asked for, and has a
sidecar that tells the agent when it fits. See docs/speech-actions.md.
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

# Pose name → (the arm it moves, plays while she speaks, winks).
POSES = {
    "hand-to-ear": ("右", True, True),
    "chotto-wave": ("右", True, True),
    "so-so": ("右", True, True),
    "finger-to-lips": ("右", False, True),  # it covers her lips, so never while she speaks
    "two-fingers-up": ("右", True, False),
    "three-fingers-up": ("右", True, False),
    "four-fingers-up": ("右", True, False),
}
ARM_PARTS = {"肩P", "肩", "腕", "腕捩", "ひじ", "手捩", "手首", "ダミー"} | {
    finger + joint
    for finger, joints in (("親指", "０１２"), ("人指", "１２３"), ("中指", "１２３"), ("薬指", "１２３"), ("小指", "１２３"))
    for joint in joints
}
# The face from the user's thumbs-up: a wink with a smile (the user asked for it on every new pose, 4 Dec 2026).
WINK_FACE = {"ウィンク", "笑い", "にやり", "お", "歯上", "歯下"}


def load(name: str):
    return parse_vpd((POSES_DIR / f"{name}.vpd").read_bytes())


class OneArmPoseTests(unittest.TestCase):
    def test_each_pose_is_committed_with_a_sidecar(self):
        for name in POSES:
            with self.subTest(name=name):
                self.assertTrue((POSES_DIR / f"{name}.vpd").is_file())
                self.assertTrue((POSES_DIR / f"{name}.json").is_file())

    def test_each_pose_moves_one_arm_only(self):
        for name, (side, _, _) in POSES.items():
            with self.subTest(name=name):
                bones = load(name).bones
                self.assertEqual({bone.name[0] for bone in bones}, {side})
                parts = {bone.name[1:] for bone in bones}
                self.assertTrue(parts <= ARM_PARTS, f"arm and hand bones only: {parts - ARM_PARTS}")
                self.assertTrue({"ひじ", "手首", "人指１", "親指１"} <= parts, "the forearm and the fingers are posed")

    def test_the_new_poses_wink_and_the_counting_poses_keep_their_face(self):
        for name, (_, _, winks) in POSES.items():
            with self.subTest(name=name):
                morphs = {morph.name: morph.weight for morph in load(name).morphs}
                if winks:
                    self.assertGreater(morphs.get("ウィンク", 0), 0.9, "a full wink")
                    self.assertTrue(set(morphs) <= WINK_FACE, f"only the wink face: {set(morphs) - WINK_FACE}")
                else:
                    self.assertEqual(morphs, {}, "the user's counting poses move no morph")

    def test_sidecars_say_when_each_pose_fits(self):
        for name, (_, speech, _) in POSES.items():
            with self.subTest(name=name):
                raw = json.loads((POSES_DIR / f"{name}.json").read_text(encoding="utf-8"))
                settings = pose_settings(raw)
                self.assertIs(settings["speech"], speech)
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
