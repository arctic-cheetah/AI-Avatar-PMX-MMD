"""Moving held poses (#297): a pose sidecar's optional `motion` block.

The bridge cleans sidecars for the agent's pose list the same way the renderer
does (`poseSpeechSettings` in renderer/speech-actions.js). Both run the shared
cases in tests/pose-motion-cases.json, so they keep the same rules. The
committed moving poses are checked here too. See docs/held-poses.md.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools" / "yidhari-poses" / "yidhari_poses"))

from controller.actions import MOTION_STEP_LIMIT, POSES_DIR, list_poses, pose_settings  # noqa: E402
from vpd_lib import parse_vpd  # noqa: E402

CASES = json.loads((ROOT / "tests" / "pose-motion-cases.json").read_text(encoding="utf-8"))
MOVING_POSES = ("finger-wag", "wave-hi", "so-so")  # so-so rocks: #302


class MotionCleaningTests(unittest.TestCase):
    def test_shared_cases_match_the_renderer(self):
        for case in CASES:
            with self.subTest(case=case["case"]):
                settings = pose_settings({"speechHold": 2, "motion": case["motion"]})
                if case["expected"] is None:
                    self.assertNotIn("motion", settings)
                else:
                    self.assertEqual(settings["motion"], case["expected"])
                self.assertEqual(settings["speechHold"], 2.0, "the rest of the sidecar is kept")

    def test_a_sidecar_without_motion_is_unchanged(self):
        self.assertEqual(pose_settings({"speech": True, "speechHold": 2}), {"speech": True, "speechHold": 2.0})

    def test_the_step_limit_is_four_degrees_a_frame(self):
        self.assertEqual(MOTION_STEP_LIMIT, 4)


class MovingPoseTests(unittest.TestCase):
    def test_each_moving_pose_has_a_valid_motion_on_bones_it_holds(self):
        for name in MOVING_POSES:
            with self.subTest(name=name):
                raw = json.loads((POSES_DIR / f"{name}.json").read_text(encoding="utf-8"))
                motion = pose_settings(raw).get("motion")
                self.assertIsNotNone(motion, "the motion block survives cleaning")
                self.assertEqual([b["bone"] for b in motion["bones"]], [b["bone"] for b in raw["motion"]["bones"]])
                held = {bone.name for bone in parse_vpd((POSES_DIR / f"{name}.vpd").read_bytes()).bones}
                for swing in motion["bones"]:
                    self.assertIn(swing["bone"], held, "a swing bone is one the pose holds")
                    step = swing["degrees"] * 2 * math.pi * motion["hz"] / 60
                    self.assertLessEqual(step, MOTION_STEP_LIMIT)

    def test_point_up_stays_still(self):
        raw = json.loads((POSES_DIR / "point-up.json").read_text(encoding="utf-8"))
        self.assertNotIn("motion", pose_settings(raw))

    def test_the_agent_sees_the_finger_wag(self):
        listed = {pose["name"]: pose for pose in list_poses()}
        self.assertIn("finger-wag", listed)
        self.assertIn("motion", listed["finger-wag"])


if __name__ == "__main__":
    unittest.main()
