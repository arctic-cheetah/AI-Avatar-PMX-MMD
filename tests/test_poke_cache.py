import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from controller.pokes import ROWS
from controller.speech import ApplioSettings


class PokeCacheTests(unittest.TestCase):
    def test_reuse_across_restarts_and_reject_stale_or_damaged_pairs(self):
        from controller.poke_cache import PokeCache

        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            settings = ApplioSettings(tts_provider="kokoro", applio_dir=folder)
            cache = PokeCache(settings, folder)
            clip = "0123456789abcdef"
            wav = folder / f"{clip}.wav"
            track = folder / f"{clip}.visemes.json"
            wav.write_bytes(b"wav data")
            track.write_bytes(b"track data")
            cache.save(ROWS["nose"], clip)

            def restart():
                return PokeCache(settings, folder).lookup(ROWS["nose"])

            self.assertEqual(restart(), clip)
            settings.speech_buffering = "full"
            self.assertEqual(restart(), clip)
            settings.kokoro_speed = 0.8
            self.assertIsNone(restart())
            settings.kokoro_speed = 1.0
            for change in [{"text": "Hi"}, {"expression": "happy"}]:
                with patch.dict(ROWS["nose"], change):
                    self.assertIsNone(restart())
            self.assertEqual(restart(), clip)
            track.write_bytes(b"other data")
            self.assertIsNone(restart())
            track.write_bytes(b"track data")
            wav.unlink()
            self.assertIsNone(restart())
