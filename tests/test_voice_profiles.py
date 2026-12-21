"""Exercise the public speech path up to the two JSON worker requests."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from controller.applio_worker import validate_bends
from controller.bridge import build_parser, speech_settings
from controller.kokoro_worker import validate_paces, validate_spans
from controller.speech import ApplioWorker, Segment, synthesise


class VoiceProfileTests(unittest.IsolatedAsyncioTestCase):
    async def render(self, text, mood, weight=1, flags=('--voice-profiles',), missing=False):
        settings = speech_settings(build_parser().parse_args(['--speech', '--tts', 'kokoro', *flags]))
        worker = ApplioWorker(settings)
        worker.start = AsyncMock()
        worker.process = Mock()
        tts, rvc = {}, {}

        async def source(line, path, out, run, fields):
            tts.update(fields, text=line)
            path.touch()
            out.touch()
            words = [] if missing else fields.get('spans', [])
            validate_spans(words)
            validate_paces(fields.get('paces', []))
            return dict(spanWords=words, wordSpans=[[i*.5, i*.5+.4] for i in words])

        def receive(data):
            rvc.update(json.loads(data))
            validate_bends(rvc.get('bend', []))
            worker.pending[rvc['id']].set_result(dict(ok=True, rvcSeconds=.1))

        worker.kokoro.request = source
        worker.process.stdin.write.side_effect = receive
        worker.process.stdin.drain = AsyncMock()
        with tempfile.TemporaryDirectory() as tmp, patch('controller.speech.trim_clip', return_value={'beforeSeconds': 2}) as trim, \
                patch('controller.speech.apply_gain', return_value={'gainDb': 0}), \
                patch('controller.speech.align', return_value=dict(duration=2, alignSeconds=0)):
            await synthesise(Segment(text, mood, weight), worker, directory=Path(tmp))
        self.trim_options = trim.call_args.kwargs
        return tts, rvc.get('bend', [])

    async def test_punctuation_targets_only_the_last_word_by_default(self):
        for mark in ('!', '?', '?!', '!!'):
            _, bends = await self.render('We made it' + mark, 'neutral', flags=())
            self.assertEqual([(b[0], b[-1]) for b in bends], [(1., 340.)])
        for flags in [('--plain-voice',), ('--no-word-lifts',)]:
            _, bends = await self.render('We made it!', 'neutral', flags=flags)
            self.assertEqual(bends, [])
        _, bends = await self.render('We made it.', 'neutral', flags=())
        self.assertEqual(bends, [])

    async def test_explicit_semitone_overrides_keep_fixed_bends(self):
        for flag, mark in [('--word-lift-bend', '!'), ('--question-rise-bend', '?')]:
            _, bends = await self.render('We made it' + mark, 'happy', flags=(flag, '6'))
            self.assertEqual(bends[0][2], 6.)
            self.assertLess(len(bends[0]), 5)

    async def test_mischievous_d_stretches_only_the_question_and_delays_its_peak(self):
        line = 'Oh, you thought I forgot?'
        tts, bends = await self.render(line, 'mischievous')
        self.assertEqual(tts.get('paces'), [[4, 4, .81]])
        self.assertEqual(tts['clause_pause'], 0.)
        self.assertEqual(bends[0][4:], [340., .155])
        half, _ = await self.render('Can you guess?', 'mischievous', .5)
        self.assertEqual(half['paces'], [[2, 2, .905]])
        for flags in [(), ('--voice-profiles', '--no-word-lifts')]:
            tts, _ = await self.render(line, 'mischievous', flags=flags)
            self.assertNotIn('paces', tts)

    async def test_tender_c_lingers_on_addressed_endearment(self):
        tts, bends = await self.render('Come closer, darling.', 'tender')
        self.assertEqual(tts.get('paces'), [[2, 2, .79]])
        self.assertEqual(tts['speed'], .95)
        self.assertEqual(sorted(bends), [[0., .4, 1., .4], [.5, .9, -1.5, .55], [1., 1.4, 7., .43]])
        half, _ = await self.render('Good night, sweetheart.', 'tender', .5)
        self.assertEqual(half['paces'], [[2, 2, .895]])
        for line in ['Come closer, darling?', 'Come closer, darling!', 'I like honey cake.']:
            tts, _ = await self.render(line, 'tender')
            self.assertNotIn('paces', tts)
        for flags in [(), ('--voice-profiles', '--plain-voice')]:
            tts, _ = await self.render('Come closer, darling.', 'tender', flags=flags)
            self.assertNotIn('paces', tts)

    async def test_surprised_already_adds_a_short_beat_after_the_word(self):
        line = 'You finished it already?'
        await self.render(line, 'surprised')
        self.assertAlmostEqual(self.trim_options['question_tail'], .45)
        for text, mood in [('How did you know?', 'surprised'), (line, 'mischievous')]:
            await self.render(text, mood)
            self.assertEqual(self.trim_options['question_tail'], .4)
        await self.render(line, 'surprised', flags=('--voice-profiles', '--question-tail', '.6'))
        self.assertEqual(self.trim_options['question_tail'], .6)
        await self.render(line, 'surprised', flags=('--voice-profiles', '--no-punctuation-cadence'))
        self.assertNotIn('question_tail', self.trim_options)

    async def test_surprise_preserves_text_and_finishes_question_rise_early(self):
        tts, bends = await self.render("Wait, you're back already?", 'surprised')
        self.assertEqual(tts['text'], "Wait: you're back already?")
        self.assertAlmostEqual(tts['clause_pause'], .4)
        self.assertEqual(tts['paces'][0][:2], [2, 2])
        self.assertEqual(len(bends), 4)
        last = [b for b in bends if b[0] == 1.5]
        self.assertEqual(len(last), 1)
        self.assertLess(last[0][1], 1.9)
        self.assertGreater(last[0][2], 9)

    async def test_excited_shares_room_with_existing_exclamation(self):
        tts, bends = await self.render('It actually works!', 'excited')
        self.assertEqual(tts['paces'], [[1, 1, .83]])
        self.assertIn([1., 1.4, 4., .4, 340.], bends)
        self.assertEqual(len(bends), 3)
        _, half = await self.render('It actually works!', 'excited', .5)
        self.assertAlmostEqual(max(b[2] for b in half if b[0] < 1.), 1.5)

    async def test_melody_only_profiles_and_missing_timings(self):
        for mood in ['tender', 'mischievous']:
            tts, bends = await self.render('Come sit with me.', mood)
            self.assertNotIn('paces', tts)
            self.assertTrue(bends)
        _, bends = await self.render('You finished already?', 'surprised', missing=True)
        self.assertEqual(bends, [])

    async def test_pace_avoids_the_conjunction_and(self):
        tts, _ = await self.render('Come and see!', 'excited')
        self.assertEqual(tts['paces'][0][:2], [0, 0])

    async def test_opt_in_and_existing_controls(self):
        text = 'It actually works!'
        for mood, weight, flag in [('excited', 0, ()), ('thinking', 1, ()), ('neutral', 1, ()),
                                   ('excited', 1, ('--plain-voice',)), ('excited', 1, ('--no-mood-prosody',))]:
            self.assertEqual(await self.render(text, mood, weight, ('--voice-profiles', *flag)),
                             await self.render(text, mood, weight, flag))
        for line in ['Wow!', 'She said "we did it!"', 'Really?']:
            self.assertEqual(await self.render(line, 'surprised'),
                             await self.render(line, 'surprised', flags=()))
