"""Question pitch fill (#314): voice a breathy final word that RMVPE left at zero pitch.

Kokoro sometimes ends a question on a quiet, breathy vowel. RMVPE's salience
there stays under Applio's 0.03 threshold, so every frame of the word has zero
pitch and a multiplicative question bend has nothing to raise. The opt-in fill
gives those frames a plausible pitch before the bends run. Silence, unvoiced
consonants and words that already carry most of their pitch stay unchanged.
"""
import asyncio
import json
import math
import os
import random
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from controller.applio_worker import (FILL_MAX_RISE, FILL_MAX_STEP, Pipeline, coarse_pitch, install_f0_bend,
                                      validate_bends, validate_fills)
from controller.bridge import build_parser, speech_settings
from controller.kokoro_worker import validate_paces, validate_spans
from controller.speech import ROOT, ApplioSettings, ApplioWorker, Segment, synthesise

RATE, HOP, PAD = 16000, 160, 16000  # Applio: 10 ms frames, 1 s of reflect padding
MEL_MIN, MEL_MAX = 1127 * math.log(1 + 50 / 700), 1127 * math.log(1 + 1100 / 700)
WORD = (.2, .6)  # source seconds: frames 120-159 with the padding
QUESTION = [[*WORD, 9., .7, 340.]]


def tone(seconds, hz, level):
    return [level * math.sin(2 * math.pi * hz * i / RATE) for i in range(round(seconds * RATE))]


def hiss(seconds, level, seed=7):
    """High-frequency noise like /s/: alternating signs keep the energy near Nyquist."""
    rng = random.Random(seed)
    return [level * (1 if i % 2 else -1) * (.5 + rng.random()) for i in range(round(seconds * RATE))]


def padded(word):
    """1 s pad, 0.2 s loud voiced lead-in, the word (0.4 s), then voiced tail and pad."""
    body = tone(.2, 200, .5) + word + tone(.4, 200, .5)
    return [0.] * PAD + body + [0.] * PAD


def pipe_class(pitched, detector=None):
    """A fake Applio pipeline: ``pitched(frame)`` gives RMVPE's (thresholded) pitch."""
    class FakePipe:
        window, sample_rate, t_pad = HOP, RATE, PAD
        f0_mel_min, f0_mel_max = MEL_MIN, MEL_MAX

        def __init__(self):
            self.f0_models = {'rmvpe': detector} if detector else {}

        def get_f0(self, x, p_len, f0_method='rmvpe', pitch=0, *args, **kwargs):
            f0 = [pitched(i) * 2 ** (pitch / 12) for i in range(p_len)]
            return coarse_pitch(f0, MEL_MIN, MEL_MAX), f0
    return FakePipe


def word_lost(frame):
    """RMVPE dropped the whole word (frames 120-159) but kept the rest at 200 Hz."""
    return 0. if 120 <= frame < 160 or frame < 100 or frame >= 200 else 200.


class Detector:
    """RMVPE at a lower threshold: a plausible 205 Hz with one false 54 Hz frame."""
    def __init__(self):
        self.calls = []

    def get_f0(self, x, filter_radius=.03):
        self.calls.append(filter_radius)
        frames = len(x) // HOP + 1
        return [54. if i == 125 else 205. if 120 <= i < 160 else word_lost(i) for i in range(frames)]


class FillTests(unittest.TestCase):
    def convert(self, word, fills, pitched=word_lost, bends=QUESTION, detector=None, pitch=0):
        cls = pipe_class(pitched, detector)
        self.assertTrue(install_f0_bend(cls, lambda: bends, current_fills=lambda: fills))
        x = padded(word)
        coarse, hz = cls().get_f0(x, len(x) // HOP + 1, 'rmvpe', pitch)
        self.assertEqual(coarse, coarse_pitch(hz, MEL_MIN, MEL_MAX))
        return hz

    def test_breathy_word_gets_pitch_and_a_capped_rise(self):
        hz = self.convert(tone(.4, 200, .03), [list(WORD)])  # about 24 dB below the lead-in
        word = hz[120:160]
        self.assertGreaterEqual(sum(v > 0 for v in word), 36)
        # The listener heard +9.5 to +11.7 st on a filled word as breathy and rough (27 Dec 2026).
        rise = 12 * math.log2(max(word) / [v for v in word if v][0])
        self.assertEqual(FILL_MAX_RISE, 5.)
        self.assertLessEqual(rise, FILL_MAX_RISE + 1e-6)
        self.assertGreater(rise, 3.)  # still a clear rise

    def test_a_filled_rise_climbs_in_small_steps(self):
        for detector in (None, Detector()):
            with self.subTest(detector=bool(detector)):
                hz = self.convert(tone(.4, 200, .03), [list(WORD)], detector=detector, pitch=1)
                word = [v for v in hz[120:160] if v]
                steps = [abs(12 * math.log2(b / a)) for a, b in zip(word, word[1:])]
                self.assertLessEqual(max(steps), FILL_MAX_STEP + 1e-6)
                self.assertLessEqual(FILL_MAX_STEP, 1.)

    def test_creak_at_the_word_start_does_not_drag_the_filled_rise_down(self):
        def creak_then_lost(frame):  # 8 creaky frames an octave low, then the vowel lost
            return 83. if 120 <= frame < 128 else word_lost(frame)
        hz = self.convert(tone(.4, 200, .03), [list(WORD)], pitched=creak_then_lost, detector=Detector())
        # The cap leaves the creak to the bend alone; it is not lifted into the filled vowel.
        self.assertTrue(all(80. < v < 140. for v in hz[120:128]))
        filled = [v for v in hz[128:160] if v]
        self.assertGreater(min(filled), 180.)  # not pulled down to the creak
        rise = 12 * math.log2(max(filled) / filled[0])
        self.assertLessEqual(rise, FILL_MAX_RISE + 1e-6)
        self.assertGreater(rise, 3.)
        steps = [abs(12 * math.log2(b / a)) for a, b in zip(filled, filled[1:])]
        self.assertLessEqual(max(steps), FILL_MAX_STEP + 1e-6)

    def test_the_cap_leaves_unfilled_questions_at_their_target(self):
        def pitched(frame):
            return word_lost(frame) or (200. if 120 <= frame < 160 else 0.)
        hz = self.convert(tone(.4, 200, .2), [list(WORD)], pitched=pitched)
        self.assertAlmostEqual(max(hz[120:160]), 340., places=3)  # +9.2 st, no fill, no cap

    def test_plausible_detector_frames_are_used_and_false_ones_are_not(self):
        detector = Detector()
        hz = self.convert(tone(.4, 200, .03), [list(WORD)], bends=[], detector=detector, pitch=1)
        self.assertEqual(len(detector.calls), 1)
        self.assertLess(detector.calls[0], .03)
        self.assertAlmostEqual(hz[130], 205. * 2 ** (1 / 12), places=3)
        self.assertGreater(hz[125], 150.)  # the 54 Hz frame is interpolated instead

    def test_without_a_detector_the_gap_is_interpolated_from_neighbours(self):
        hz = self.convert(tone(.4, 200, .03), [list(WORD)], bends=[])
        self.assertTrue(all(abs(v - 200.) < 1e-6 for v in hz[121:159]))

    def test_silence_and_unvoiced_consonants_stay_unpitched(self):
        for name, word in [('silence', [0.] * 6400), ('hiss', hiss(.4, .2)),
                           ('very quiet', tone(.4, 200, .0002))]:
            with self.subTest(name):
                hz = self.convert(word, [list(WORD)])
                self.assertFalse(any(hz[120:160]))

    def test_only_the_voiced_part_of_a_mixed_word_is_filled(self):
        hz = self.convert(hiss(.15, .2) + tone(.25, 200, .03), [list(WORD)], bends=[])
        self.assertFalse(any(hz[121:133]))  # the /s/
        self.assertTrue(all(hz[138:159]))

    def test_a_question_that_already_rises_is_unchanged(self):
        def mostly_pitched(frame):  # 30 of 40 word frames pitched, a short gap at the end
            return 0. if 150 <= frame < 160 else word_lost(frame) or (210. if 120 <= frame < 150 else 0.)
        word = tone(.3, 210, .2) + tone(.1, 200, .03)
        filled = self.convert(word, [list(WORD)], pitched=mostly_pitched, detector=Detector())
        plain = self.convert(word, [], pitched=mostly_pitched)
        self.assertEqual(filled, plain)

    def test_off_by_default_and_without_fills(self):
        cls = pipe_class(word_lost)
        install_f0_bend(cls, lambda: QUESTION)  # no current_fills: the old behaviour
        x = padded(tone(.4, 200, .03))
        _, hz = cls().get_f0(x, len(x) // HOP + 1)
        self.assertFalse(any(hz[120:160]))
        self.assertEqual(self.convert(tone(.4, 200, .03), []), hz)

    def test_fill_validation(self):
        validate_fills([])
        validate_fills([[.2, .6]])
        for bad in ([[.6, .2]], [[.2]], [[.2, .6, 1]], [[-1, .2]], [[.1, 61]], [[.1, float('nan')]],
                    [[.1, True]], [[0, 1]] * 5, 'x'):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                validate_fills(bad)


class ProtocolTests(unittest.TestCase):
    def test_worker_pipeline_passes_fills_only_when_requested(self):
        calls, replies = [], []
        async def edge(text, path):
            return 0
        async def run(requests):
            pipe = Pipeline(edge, lambda *a: calls.append(a), replies.append)
            for request in requests:
                pipe.submit(request)
            await pipe.drain()
        base = {'text': 'x', 'source': 's.wav', 'output': 'o.wav', 'bend': QUESTION}
        asyncio.run(run([{**base, 'id': 1}, {**base, 'id': 2, 'fill': [list(WORD)]},
                         {**base, 'id': 3, 'fill': [[.6, .2]]}]))
        self.assertEqual(calls[0], ('s.wav', 'o.wav', 0, QUESTION))
        self.assertEqual(calls[1], ('s.wav', 'o.wav', 0, QUESTION, [list(WORD)]))
        self.assertEqual(len(calls), 2)
        self.assertEqual({r['id']: r['ok'] for r in replies}, {1: True, 2: True, 3: False})


class SettingTests(unittest.IsolatedAsyncioTestCase):
    async def render(self, text, mood, flags):
        settings = speech_settings(build_parser().parse_args(['--speech', '--tts', 'kokoro', *flags]))
        worker = ApplioWorker(settings)
        worker.start = AsyncMock()
        worker.process = Mock()
        rvc = {}

        async def source(line, path, out, run, fields):
            path.touch()
            out.touch()
            words = fields.get('spans', [])
            validate_spans(words)
            validate_paces(fields.get('paces', []))
            return dict(spanWords=words, wordSpans=[[i * .5, i * .5 + .4] for i in words])

        def receive(data):
            rvc.update(json.loads(data))
            validate_bends(rvc.get('bend', []))
            validate_fills(rvc.get('fill', []))
            worker.pending[rvc['id']].set_result(dict(ok=True, rvcSeconds=.1))

        worker.kokoro.request = source
        worker.process.stdin.write.side_effect = receive
        worker.process.stdin.drain = AsyncMock()
        with tempfile.TemporaryDirectory() as tmp, \
                patch('controller.speech.trim_clip', return_value={'beforeSeconds': 2}), \
                patch('controller.speech.apply_gain', return_value={'gainDb': 0}), \
                patch('controller.speech.align', return_value=dict(duration=2, alignSeconds=0)):
            await synthesise(Segment(text, mood, 1), worker, directory=Path(tmp))
        return rvc

    async def test_flag_sends_the_question_word_span(self):
        text = 'Oh, so you finally remembered me?'
        for flags in [('--question-pitch-fill',), ('--question-pitch-fill', '--voice-profiles')]:
            with self.subTest(flags=flags):
                rvc = await self.render(text, 'mischievous', flags)
                rise = [b for b in rvc['bend'] if len(b) >= 5][0]
                self.assertEqual(rvc['fill'], [rise[:2]])

    async def test_default_and_statements_send_no_fill(self):
        self.assertFalse(ApplioSettings().question_pitch_fill)
        for text, flags in [('Oh, so you finally remembered me?', ()),
                            ('We made it!', ('--question-pitch-fill',)),
                            ('We made it.', ('--question-pitch-fill',))]:
            with self.subTest(text=text, flags=flags):
                self.assertNotIn('fill', await self.render(text, 'mischievous', flags))


APPLIO = Path(os.environ.get('YIDHARI_APPLIO_DIR', ApplioSettings().applio_dir))
CLIPS = ROOT / 'assets' / 'private' / 'speech' / '314' / 'fixtures'
HAVE_MODELS = (APPLIO / '.venv' / 'bin' / 'python').is_file() and (CLIPS / 'me.json').is_file()


@unittest.skipUnless(HAVE_MODELS, 'needs Applio, its RVC model and the private #314 source clips')
class RealModelTests(unittest.TestCase):
    """Convert the saved Kokoro sources with the real RVC model and RMVPE."""

    def measure(self, name):
        script = Path(__file__).with_name('question_fill_probe.py')
        done = subprocess.run([str(APPLIO / '.venv' / 'bin' / 'python'), str(script), str(CLIPS / name)],
                              cwd=APPLIO, capture_output=True, text=True, timeout=600)
        self.assertEqual(done.returncode, 0, done.stderr[-2000:])
        return json.loads(done.stdout.strip().splitlines()[-1])

    def test_remembered_me_rises_after_rvc(self):
        result = self.measure('me.json')
        self.assertEqual(result['off']['voiced'], 0)
        self.assertGreaterEqual(result['on']['voiced'], 12)
        self.assertGreaterEqual(result['on']['riseSt'], 2)
        self.assertLessEqual(result['on']['riseSt'], FILL_MAX_RISE + .5)  # RVC tracks within half a semitone

    def test_working_questions_are_byte_identical(self):
        for name in ('already.json', 'know.json', 'miss.json'):
            with self.subTest(name):
                self.assertTrue(self.measure(name)['identical'])


if __name__ == '__main__':
    unittest.main()
