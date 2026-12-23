"""Talking hand poses (#275): five Blender VPD poses she can use while she speaks.

They are checked as committed files: each pose parses, holds only arm bones
(so lip sync and moods stay free while it plays), stays on its arm, and has a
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

# Pose name → arms it moves ("右" her right, "左" her left).
TALKING_POSES = {
    "explain-palm": {"右"},
    "hand-on-chest": {"右"},
    "point-up": {"右"},
    "wave-hi": {"右"},
    "palms-up": {"右", "左"},
    "finger-wag": {"右"},  # #297: point-up with a wrist swing
}
ARM_BONES = {"肩P", "肩", "腕", "腕捩", "ひじ", "手捩", "手首", "ダミー"} | {
    finger + joint
    for finger, joints in (("親指", "０１２"), ("人指", "１２３"), ("中指", "１２３"), ("薬指", "１２３"), ("小指", "１２３"))
    for joint in joints
}


def side_and_part(name: str) -> tuple[str, str]:
    return name[0], name[1:]


class TalkingPoseTests(unittest.TestCase):
    def test_each_pose_is_committed_with_a_sidecar(self):
        for name in TALKING_POSES:
            with self.subTest(name=name):
                self.assertTrue((POSES_DIR / f"{name}.vpd").is_file())
                self.assertTrue((POSES_DIR / f"{name}.json").is_file())

    def test_each_pose_holds_only_its_arms(self):
        for name, sides in TALKING_POSES.items():
            with self.subTest(name=name):
                pose = parse_vpd((POSES_DIR / f"{name}.vpd").read_bytes())
                moved = {side_and_part(bone.name) for bone in pose.bones}
                self.assertEqual({side for side, _ in moved}, sides, "only its own arms")
                self.assertTrue({part for _, part in moved} <= ARM_BONES, "arm and hand bones only")
                for side in sides:
                    self.assertTrue({"腕", "ひじ", "手首"} <= {part for s, part in moved if s == side}, f"{side} arm chain")

    def test_no_pose_moves_a_morph_so_lip_sync_and_moods_stay_free(self):
        for name in TALKING_POSES:
            with self.subTest(name=name):
                self.assertEqual(parse_vpd((POSES_DIR / f"{name}.vpd").read_bytes()).morphs, ())

    def test_sidecars_tell_the_agent_when_each_pose_fits(self):
        for name in TALKING_POSES:
            with self.subTest(name=name):
                raw = json.loads((POSES_DIR / f"{name}.json").read_text(encoding="utf-8"))
                settings = pose_settings(raw)
                self.assertIs(settings["speech"], True, "plays while she speaks")
                self.assertGreaterEqual(settings["speechHold"], 1.5)
                self.assertLessEqual(settings["speechHold"], 2.5)
                # The sidecar text reaches the agent's tool description; it must survive cleaning unchanged.
                self.assertEqual(settings.get("label"), raw["label"])
                self.assertEqual(settings.get("description"), raw["description"])
                self.assertGreater(len(settings["description"]), 20)

    def test_the_agent_sees_them_in_the_poses_list(self):
        listed = {pose["name"]: pose for pose in list_poses()}
        for name in TALKING_POSES:
            with self.subTest(name=name):
                self.assertIn(name, listed)
                self.assertIn("description", listed[name])


if __name__ == "__main__":
    unittest.main()
