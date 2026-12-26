"""Regression for a low RMVPE island followed by missing pitch in 'stapler' (#384)."""
import unittest

from controller.applio_worker import coarse_pitch, install_f0_bend
from controller.bridge import build_parser, speech_settings

try:
    import numpy as np
except ImportError:  # NumPy is supplied by Applio, not required by the bridge.
    np = None


class PitchOptions(unittest.TestCase):
    def test_repair_is_opt_in(self):
        for args, expected in [([], False), (['--repair-pitch-dropouts'], True)]:
            settings = speech_settings(build_parser().parse_args(['--speech', *args]))
            self.assertIs(settings.worker_config()['repair_pitch_dropouts'], expected)


@unittest.skipIf(np is None, 'needs the Applio array dependency')
class PitchRepair(unittest.TestCase):
    def render(self, *, low=10, gap=7, lead=8, source=200, pitch=0, enabled=True,
               bends=(), method='rmvpe', right=200, left=200, pad=5, interrupt=None):
        # A real unvoiced stop before the low island must remain unvoiced.
        scale = 2 ** (pitch / 12)
        start = pad + 8 + lead
        end = start + low + gap
        track = np.array([left] * (pad + 8) + [0] * lead + [80] * low +
                         [0] * gap + [right] * (8 + pad), dtype=np.float32) * scale
        t = np.arange(len(track) * 160) / 16000
        x = np.sin(2 * np.pi * 200 * t)
        x[(start - lead) * 160:start * 160] = 0
        span = slice(start * 160, end * 160)
        x[span] = np.sin(2 * np.pi * source * t[span])
        if interrupt is not None:
            hop = slice((start + low + 1) * 160, (start + low + 2) * 160)
            x[hop] = np.sin(2 * np.pi * interrupt * t[hop])
        original = track.copy()

        class Pipeline:
            window, sample_rate, t_pad = 160, 16000, pad * 160
            f0_mel_min, f0_mel_max = 78., 1064.

            def get_f0(self, x, p_len, f0_method='rmvpe', pitch=0):
                return np.array(coarse_pitch(track, 78., 1064.), dtype=np.int64), track

        install_f0_bend(Pipeline, lambda: bends, repair_pitch_dropouts=enabled)
        coarse, result = Pipeline().get_f0(x, len(track), method, pitch)
        np.testing.assert_array_equal(track, original)
        np.testing.assert_array_equal(coarse, coarse_pitch(result, 78., 1064.))
        self.assertEqual(result.dtype, track.dtype)
        self.assertEqual(coarse.dtype, np.int64)
        if not bends:
            np.testing.assert_array_equal(result[:start], track[:start])
            np.testing.assert_array_equal(result[end:], track[end:])
        return result[start:end], track[start:end]

    def test_repairs_low_island_and_gap_without_a_bend(self):
        for pad, pitch in [(0, 0), (100, 1), (10, 5)]:
            with self.subTest(pad=pad, pitch=pitch):
                fixed, _ = self.render(pad=pad, pitch=pitch)
                np.testing.assert_allclose(fixed, 200 * 2 ** (pitch / 12), atol=2)

    def test_follows_a_modest_source_rise_inside_the_missing_region(self):
        fixed, _ = self.render(source=220)
        self.assertGreater(fixed[8], 214)
        self.assertLessEqual(fixed.max(), 220)
        self.assertAlmostEqual(fixed[0], 200, delta=3)
        self.assertAlmostEqual(fixed[-1], 200, delta=3)

    def test_repair_precedes_expressive_bends(self):
        fixed, _ = self.render(bends=[[.16, .32, 6., .5]])
        self.assertGreater(fixed[8], 275)
        self.assertAlmostEqual(fixed[0], 200, delta=2)

    def test_leaves_unsupported_or_ambiguous_tracks_alone(self):
        for case in [dict(enabled=False), dict(method='crepe'), dict(low=0),
                     dict(interrupt=0), dict(interrupt=3500), dict(source=80), dict(source=0), dict(source=3500),
                     dict(left=0), dict(right=0), dict(right=310),
                     dict(lead=20), dict(gap=20), dict(low=30), dict(low=1)]:
            with self.subTest(case=case):
                fixed, original = self.render(**case)
                np.testing.assert_array_equal(fixed, original)
