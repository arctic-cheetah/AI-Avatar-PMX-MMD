"""Micro-drift on held poses (#303): a pose sidecar's optional `drift` scale.

The bridge cleans sidecars the same way the renderer does
(`poseSpeechSettings` in renderer/speech-actions.js). Both run the shared
cases in tests/pose-drift-cases.json. See docs/held-poses.md.
"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from controller.actions import pose_settings  # noqa: E402

CASES = json.loads((ROOT / "tests" / "pose-drift-cases.json").read_text(encoding="utf-8"))


class DriftCleaningTests(unittest.TestCase):
    def test_shared_cases_match_the_renderer(self):
        for case in CASES:
            with self.subTest(case=case["case"]):
                settings = pose_settings({"speechHold": 2, "drift": case["drift"]})
                if case["expected"] is None:
                    self.assertNotIn("drift", settings)
                else:
                    self.assertEqual(settings["drift"], case["expected"])
                self.assertEqual(settings["speechHold"], 2.0, "the rest of the sidecar is kept")

    def test_a_sidecar_without_drift_is_unchanged(self):
        self.assertEqual(pose_settings({"speech": True, "speechHold": 2}), {"speech": True, "speechHold": 2.0})


if __name__ == "__main__":
    unittest.main()
