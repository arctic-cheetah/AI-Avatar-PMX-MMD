"""The latency benchmark (#56) accepts the #57 receipts that start speech."""

import unittest

from tools.report_latency import speech_receipt


class ReceiptTests(unittest.TestCase):
    def test_audio_receipts_are_accepted(self):
        self.assertIsNone(speech_receipt("queued"))  # legacy bridge: no ID
        self.assertEqual(speech_receipt("queued u-0123456789abcdef"), "u-0123456789abcdef")

    def test_other_results_are_rejected(self):
        for result in ("queued u-0123456789abcdef text-only", "busy", "no renderer",
                       "error: text is empty", "queued u-XYZ", "queued u-0123456789abcdef extra",
                       "", None):
            with self.subTest(result=result), self.assertRaises(RuntimeError):
                speech_receipt(result)


if __name__ == "__main__":
    unittest.main()
