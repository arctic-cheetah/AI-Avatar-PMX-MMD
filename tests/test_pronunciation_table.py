"""Pronunciation table (#188): whole words espeak gets wrong, each with the phonemes chosen by listening.

"comparison" (15 Nov 2026): espeak's kəmpˈæɹɪsən has the vowel of "cat" and a 50 ms r, so
the r sounded cut short. Of five candidates, kəmpˈɛɹːɪsən ("care" vowel, length mark) was just right.

"Idhari" (#375, 26 Dec 2026): espeak's aɪdhˈɑːɹɹi was heard as "Eid Hari". Of four candidates,
iːdhˈɑːɹɹi ("eedhari", like Yidhari without the y) was the best.

Heteronyms (#313): "live"/"lives" is lɪv(z) or laɪv(z) depending on the words around it.
"""
import importlib.util
import unittest

from controller.kokoro_worker import (HETERONYMS, PRONUNCIATIONS, _clause, _live_sense, aligned, needs_respelling,
                                     respell_phonemes)
import test_contours  # the module, not its TestCase class, so its tests do not run twice here


# espeak's own phonemes (Kokoro's Tokenizer().phonemize, 26 Dec 2026) → with the table (#375).
IDHARI_CASES = [
    ("Hi, I'm Idhari.", 'hˈaɪ, aɪm aɪdhˈɑːɹɹi.', 'hˈaɪ, aɪm iːdhˈɑːɹɹi.'),
    ('Idhari, are you there?', 'aɪdhˈɑːɹɹi, ɑːɹ juː ðˈɛɹ?', 'iːdhˈɑːɹɹi, ɑːɹ juː ðˈɛɹ?'),
    ("Idhari's voice", 'aɪdhˈɑːɹɹiz vˈɔɪs', 'iːdhˈɑːɹɹiz vˈɔɪs'),
    ('Idhari’s voice', 'aɪdhˈɑːɹɹiz vˈɔɪs', 'iːdhˈɑːɹɹiz vˈɔɪs'),
    # espeak joins "in the"/"on the", so the phonemes have fewer words than the text
    ('Idhari is in the chat.', 'aɪdhˈɑːɹɹi ɪz ɪnðə tʃˈæt.', 'iːdhˈɑːɹɹi ɪz ɪnðə tʃˈæt.'),
    ('A comparison on the page.', 'ɐ kəmpˈæɹɪsən ɔnðə pˈeɪdʒ.', 'ɐ kəmpˈɛɹːɪsən ɔnðə pˈeɪdʒ.'),
]


class PronunciationTableTests(unittest.TestCase):
    def test_sweet_honey_keeps_the_t_on_the_sweet_side_of_the_pause(self):
        text = "Aww, that's so sweet, honey!"
        phones = 'ˈɔːɔː, ðæts sˌoʊ swˈiːt, hˈʌni!'
        self.assertEqual(respell_phonemes(text, phones), 'ˈɔːɔː, ðæts sˌoʊ swˈiːt: hˈʌni!')
        self.assertTrue(needs_respelling('Sweet, HONEY?'))
        self.assertFalse(needs_respelling('Sweet, honey!', 'en-gb'))
        self.assertEqual(respell_phonemes(text, phones, 'en-gb'), phones)
        for line, original in [('Sweet honey', 'swˈiːt hˈʌni'),
                               ('Sweet, honeycomb!', 'swˈiːt, hˈʌnikəʊm!'),
                               ('Hey, honey!', 'hˈeɪ, hˈʌni!'),
                               ('Sweet, honey!', 'swˈiːt,')]:
            self.assertEqual(respell_phonemes(line, original), original)

    def test_listened_entries(self):
        self.assertEqual(PRONUNCIATIONS['comparison'].said, 'kəmpˈɛɹːɪsən')
        self.assertEqual(PRONUNCIATIONS['comparisons'].said, 'kəmpˈɛɹːɪsənz')
        self.assertEqual(PRONUNCIATIONS['idhari'].said, 'iːdhˈɑːɹɹi')
        self.assertEqual(PRONUNCIATIONS["idhari's"].said, 'iːdhˈɑːɹɹiz')
        for word, (espeak, phonemes) in PRONUNCIATIONS.items():
            with self.subTest(word=word):
                self.assertEqual(word, word.lower())
                self.assertTrue(phonemes and ' ' not in phonemes)
                self.assertNotEqual(phonemes, espeak)

    def test_words_are_replaced_keeping_case_and_punctuation(self):
        cases = [
            ('A side-by-side comparison.', 'ɐ sˈaɪdbaɪsˈaɪd kəmpˈæɹɪsən.', 'ɐ sˈaɪdbaɪsˈaɪd kəmpˈɛɹːɪsən.'),
            ('Comparison?', 'kəmpˈæɹɪsən?', 'kəmpˈɛɹːɪsən?'),
            ('"Comparisons," she said.', '“kəmpˈæɹɪsənz,” ʃiː sˈɛd.', '“kəmpˈɛɹːɪsənz,” ʃiː sˈɛd.'),
        ]
        for text, phonemes, expected in cases:
            with self.subTest(text=text):
                self.assertTrue(needs_respelling(text))
                self.assertEqual(respell_phonemes(text, phonemes), expected)

    def test_the_nickname_is_said_eedhari(self):
        for text, phonemes, expected in IDHARI_CASES:
            with self.subTest(text=text):
                self.assertTrue(needs_respelling(text))
                self.assertEqual(respell_phonemes(text, phonemes), expected)

    def test_a_misaligned_sentence_swaps_only_espeaks_own_misreading(self):
        # espeak runs "in the" together, so words cannot be matched by position.
        self.assertEqual(respell_phonemes('Idhari is in the chat.', 'ˈɪdɑːɹi ɪz ɪnðə tʃˈæt.'),
                         'ˈɪdɑːɹi ɪz ɪnðə tʃˈæt.')
        self.assertEqual(respell_phonemes('Idhari is in the chat.', 'aɪdhˈɑːɹɹi ɪz ɪnðə tʃˈæt.', 'en-gb'),
                         'aɪdhˈɑːɹɹi ɪz ɪnðə tʃˈæt.')

    def test_only_for_american_voices(self):
        # The entries are American; British espeak has its own vowels.
        self.assertEqual(respell_phonemes('comparison', 'kəmpˈæɹɪsən', lang='en-gb'), 'kəmpˈæɹɪsən')
        self.assertFalse(needs_respelling('comparison', lang='en-gb'))

    def test_other_words_are_untouched(self):
        self.assertFalse(needs_respelling('Let us compare them.'))
        self.assertEqual(respell_phonemes('We compare in the shop.', 'wiː kəmpˈæɹɪsən ɪnðə ʃˈɑːp.'),
                         'wiː kəmpˈæɹɪsən ɪnðə ʃˈɑːp.')


class SynthesizePronunciationTests(unittest.TestCase):
    def test_sweet_honey_also_works_without_pitch_bends(self):
        synth = test_contours.AwwPronunciationTests.synthesizer(self, 'swˈiːt, hˈʌni!')
        synth.synthesize('Sweet, honey!', 'out.wav')
        args, kwargs = synth.model.create.call_args
        self.assertEqual(args[0], 'swˈiːt: hˈʌni!')
        self.assertTrue(kwargs['is_phonemes'])

    def test_a_table_word_is_fixed_without_other_options(self):
        synthesizer = test_contours.AwwPronunciationTests.synthesizer(self, 'ɐ kəmpˈæɹɪsən.')
        synthesizer.synthesize('A comparison.', 'out.wav')
        args, kwargs = synthesizer.model.create.call_args
        self.assertEqual((args[0], kwargs['is_phonemes']), ('ɐ kəmpˈɛɹːɪsən.', True))

    def test_a_table_word_is_fixed_where_espeak_joins_words(self):
        for options in ({}, {'spans': [0]}, {'emphasis': [0]}):  # timing options cannot apply here, the fix still does
            with self.subTest(options=options):
                synthesizer = test_contours.AwwPronunciationTests.synthesizer(self, 'aɪdhˈɑːɹɹi ɪz ɪnðə tʃˈæt.')
                synthesizer.synthesize('Idhari is in the chat.', 'out.wav', **options)
                args, kwargs = synthesizer.model.create.call_args
                self.assertEqual((args[0], kwargs['is_phonemes']), ('iːdhˈɑːɹɹi ɪz ɪnðə tʃˈæt.', True))
                synthesizer.model.create_timed.assert_not_called()

    def test_a_british_voice_keeps_espeak(self):
        synthesizer = test_contours.AwwPronunciationTests.synthesizer(self, 'ɐ kəmpˈæɹɪsən.')
        synthesizer.voice = 'bf_emma'
        synthesizer.synthesize('A comparison.', 'out.wav')
        args, kwargs = synthesizer.model.create.call_args
        self.assertEqual(args[0], 'A comparison.')
        self.assertNotIn('is_phonemes', kwargs)


# espeak-ng's own phonemes (Kokoro's Tokenizer().phonemize, 15–16 Dec 2026) → what the heteronym rule gives (#313).
LIVE_CASES = [
    # espeak already right: unchanged
    ('I live in Sydney.', 'aɪ lˈɪv ɪn sˈɪdni.', 'aɪ lˈɪv ɪn sˈɪdni.'),
    ('Our friends live in Japan.', 'ˌaʊɚ fɹˈɛndz lˈɪv ɪn dʒəpˈæn.', 'ˌaʊɚ fɹˈɛndz lˈɪv ɪn dʒəpˈæn.'),
    ("We're going live tonight!", 'wɪɹ ɡˌoʊɪŋ lˈaɪv tənˈaɪt!', 'wɪɹ ɡˌoʊɪŋ lˈaɪv tənˈaɪt!'),
    ('Is the bridge live?', 'ɪz ðə bɹˈɪdʒ lˈaɪv?', 'ɪz ðə bɹˈɪdʒ lˈaɪv?'),
    ('A live demo.', 'ɐ lˈaɪv dˈɛmoʊ.', 'ɐ lˈaɪv dˈɛmoʊ.'),
    ('The show went live.', 'ðə ʃˈoʊ wɛnt lˈaɪv.', 'ðə ʃˈoʊ wɛnt lˈaɪv.'),
    ("It's live now.", 'ɪts lˈaɪv nˈaʊ.', 'ɪts lˈaɪv nˈaʊ.'),
    # espeak wrong: the verb is lɪv, keeping espeak's stress mark and punctuation
    ('Cats live longer.', 'kˈæts lˈaɪv lˈɔŋɡɚ.', 'kˈæts lˈɪv lˈɔŋɡɚ.'),
    ('Many people live there.', 'mˈɛni pˈiːpəl lˈaɪv ðˈɛɹ.', 'mˈɛni pˈiːpəl lˈɪv ðˈɛɹ.'),
    ('The avatar lives on my desktop.', 'ðɪ ˈævɐtˌɑːɹ lˈaɪvz ˌɔn maɪ dˈɛsktɑːp.',
     'ðɪ ˈævɐtˌɑːɹ lˈɪvz ˌɔn maɪ dˈɛsktɑːp.'),
    ('Live and let live.', 'lˈaɪv ænd lˈɛt lˈaɪv.', 'lˈɪv ænd lˈɛt lˈɪv.'),
    ('"Live and let live," she said.', '"lˈaɪv ænd lˈɛt lˈaɪv," ʃiː sˈɛd.', '"lˈɪv ænd lˈɛt lˈɪv," ʃiː sˈɛd.'),
    ('Long live the king.', 'lˈɔŋ lˈaɪv ðə kˈɪŋ.', 'lˈɔŋ lˈɪv ðə kˈɪŋ.'),
    ('Live your best life.', 'lˈaɪv jʊɹ bˈɛst lˈaɪf.', 'lˈɪv jʊɹ bˈɛst lˈaɪf.'),
    ('Live it up!', 'lˈaɪv ɪɾ ˈʌp!', 'lˈɪv ɪɾ ˈʌp!'),
    # espeak wrong the other way: an adjective at the end of a question with "are"/"is"
    ('Are you live?', 'ɑːɹ juː lˈɪv?', 'ɑːɹ juː lˈaɪv?'),
]

# Not sure which word it is: espeak's guess stays, even where it may be wrong ("Cats live.").
UNCERTAIN_LIVE = [
    ('Cats live.', 'kˈæts lˈaɪv.'),
    ('Live music tonight.', 'lˈaɪv mjˈuːzɪk tənˈaɪt.'),
    ('Nine lives.', 'nˈaɪn lˈaɪvz.'),
    ('Lives were lost.', 'lˈaɪvz wɜː lˈɔst.'),
    ('Live wires.', 'lˈaɪv wˈaɪɚz.'),
]


# Streaming phrasing from the PR #320 review: adverbs, object pronouns, "a long live show" and
# verbs inside questions. espeak's phonemes (16 Dec 2026) → what the rule must give.
STREAMING_LIVE = [
    # adverbs come before both readings, so the word before them decides
    ('We are always live on Fridays.', 'wiː ɑːɹ ˈɔːlweɪz lˈaɪv ˌɔn fɹˈaɪdeɪz.',
     'wiː ɑːɹ ˈɔːlweɪz lˈaɪv ˌɔn fɹˈaɪdeɪz.'),
    ('The stream is still live.', 'ðə stɹˈiːm ɪz stˈɪl lˈɪv.', 'ðə stɹˈiːm ɪz stˈɪl lˈaɪv.'),
    ("We're just live tonight.", 'wɪɹ dʒˈʌst lˈɪv tənˈaɪt.', 'wɪɹ dʒˈʌst lˈaɪv tənˈaɪt.'),
    ('Is it still live?', 'ɪz ɪt stˈɪl lˈɪv?', 'ɪz ɪt stˈɪl lˈaɪv?'),
    ('Cats still live longer.', 'kˈæts stˈɪl lˈɪv lˈɔŋɡɚ.', 'kˈæts stˈɪl lˈɪv lˈɔŋɡɚ.'),
    ('They never live alone.', 'ðeɪ nˈɛvɚ lˈɪv ɐlˈoʊn.', 'ðeɪ nˈɛvɚ lˈɪv ɐlˈoʊn.'),
    # an object pronoun is not a subject: "live" here is the adverb
    ('Catch us live on Twitch!', 'kˈætʃ ˌʌs lˈaɪv ˌɔn twˈɪtʃ!', 'kˈætʃ ˌʌs lˈaɪv ˌɔn twˈɪtʃ!'),
    ('Join us live at 7.', 'dʒˈɔɪn ˌʌs lˈaɪv æt sˈɛvən.', 'dʒˈɔɪn ˌʌs lˈaɪv æt sˈɛvən.'),
    ('Watch it live on stream.', 'wˈɑːtʃ ɪt lˈaɪv ˌɔn stɹˈiːm.', 'wˈɑːtʃ ɪt lˈaɪv ˌɔn stɹˈiːm.'),
    # "long live" is the set phrase only when it opens the clause
    ('We did a long live show.', 'wiː dˈɪd ɐ lˈɔŋ lˈaɪv ʃˈoʊ.', 'wiː dˈɪd ɐ lˈɔŋ lˈaɪv ʃˈoʊ.'),
    # a verb after where/who inside a question stays a verb
    ('Is this where you live?', 'ɪz ðɪs wˌɛɹ juː lˈɪv?', 'ɪz ðɪs wˌɛɹ juː lˈɪv?'),
    ('Are there people who live here?', 'ɑːɹ ðɛɹ pˈiːpəl hˌuː lˈɪv hˈɪɹ?', 'ɑːɹ ðɛɹ pˈiːpəl hˌuː lˈɪv hˈɪɹ?'),
    # "let's" is not "it's"
    ("Let's live a little.", 'lˈɛts lˈaɪv ɐ lˈɪɾəl.', 'lˈɛts lˈɪv ɐ lˈɪɾəl.'),
    ("Let's go live!", 'lˈɛts ɡˌoʊ lˈaɪv!', 'lˈɛts ɡˌoʊ lˈaɪv!'),
]

class HeteronymTests(unittest.TestCase):
    """"live"/"lives" (#313): espeak says the verb as laɪv after a noun, as an imperative and in set phrases."""

    def test_live_is_said_by_its_neighbouring_words(self):
        for text, phonemes, expected in LIVE_CASES:
            with self.subTest(text=text):
                self.assertTrue(needs_respelling(text))
                self.assertEqual(respell_phonemes(text, phonemes), expected)

    def test_uncertain_cases_keep_espeak(self):
        for text, phonemes in UNCERTAIN_LIVE:
            with self.subTest(text=text):
                self.assertEqual(respell_phonemes(text, phonemes), phonemes)

    def test_british_voices_get_the_same_rule(self):
        # en-gb espeak has the same lˈaɪv/lˈɪv guesses; the vowels of live are the same.
        cases = [
            ('Cats live longer.', 'kˈats lˈaɪv lˈɒŋɡə.', 'kˈats lˈɪv lˈɒŋɡə.'),
            ('The avatar lives on my desktop.', 'ðɪ ˈavɐtˌɑː lˈaɪvz ˌɒn maɪ dˈɛsktɒp.',
             'ðɪ ˈavɐtˌɑː lˈɪvz ˌɒn maɪ dˈɛsktɒp.'),
            ('Long live the king.', 'lˈɒŋ lˈaɪv ðə kˈɪŋ.', 'lˈɒŋ lˈɪv ðə kˈɪŋ.'),
            ('A live demo.', 'ɐ lˈaɪv dˈɛməʊ.', 'ɐ lˈaɪv dˈɛməʊ.'),
        ]
        for text, phonemes, expected in cases:
            with self.subTest(text=text):
                self.assertTrue(needs_respelling(text, lang='en-gb'))
                self.assertEqual(respell_phonemes(text, phonemes, lang='en-gb'), expected)

    def test_skipped_when_words_do_not_line_up(self):
        # espeak runs "in the" together (ɪnðə), so the words cannot be matched up.
        text = 'Doctors saved lives in the war.'
        phonemes = 'dˈɑːktɚz sˈeɪvd lˈaɪvz ɪnðə wˈɔːɹ.'
        self.assertFalse(aligned(text, phonemes))
        self.assertEqual(respell_phonemes(text, phonemes), phonemes)
        self.assertEqual(respell_phonemes('Cats live longer, sadly.', 'kˈæts lˈaɪv lˈɔŋɡɚ.'), 'kˈæts lˈaɪv lˈɔŋɡɚ.')

    def test_an_unexpected_espeak_spelling_is_kept(self):
        # Only lɪv/laɪv are swapped; anything else espeak says is left as it is.
        self.assertEqual(respell_phonemes('Cats live longer.', 'kˈæts lˈaɪf lˈɔŋɡɚ.'), 'kˈæts lˈaɪf lˈɔŋɡɚ.')

    def test_streaming_phrasing(self):
        for text, phonemes, expected in STREAMING_LIVE:
            with self.subTest(text=text):
                self.assertEqual(respell_phonemes(text, phonemes), expected)

    def test_a_quote_after_punctuation_ends_the_clause_both_ways(self):
        self.assertEqual(_clause(["Live", "longer,'", 'cats'], 0), ([], ['longer']))
        self.assertEqual(_clause(["said,'", 'live', 'longer'], 1), ([], ['longer']))

    def test_the_rule_does_not_fail_on_other_forms(self):
        # A future "lived"/"living" entry may reuse the rule; unknown forms have no subjects.
        self.assertIsNone(_live_sense(['it', 'lived'], 1))

    def test_the_table_is_for_heteronyms(self):
        self.assertEqual(set(HETERONYMS), {'live', 'lives'})
        self.assertFalse(needs_respelling('Lively music.'))


@unittest.skipUnless(importlib.util.find_spec('kokoro_onnx'), 'kokoro_onnx is not installed (.venv-kokoro)')
class RealEspeakTests(unittest.TestCase):
    def test_the_table_knows_espeaks_readings(self):
        from kokoro_onnx.tokenizer import Tokenizer
        tokenizer = Tokenizer()
        for word, entry in PRONUNCIATIONS.items():
            with self.subTest(word=word):
                self.assertEqual(tokenizer.phonemize(word, 'en-us'), entry.espeak)

    def test_the_nickname_with_real_espeak(self):
        from kokoro_onnx.tokenizer import Tokenizer
        tokenizer = Tokenizer()
        for text, espeak, expected in IDHARI_CASES:
            with self.subTest(text=text):
                phonemes = tokenizer.phonemize(text, 'en-us')
                self.assertEqual(phonemes, espeak)
                self.assertEqual(respell_phonemes(text, phonemes), expected)

    def test_every_issue_row_with_real_espeak(self):
        from kokoro_onnx.tokenizer import Tokenizer
        tokenizer = Tokenizer()
        for text, _, expected in LIVE_CASES + STREAMING_LIVE:
            with self.subTest(text=text):
                phonemes = tokenizer.phonemize(text, 'en-us')
                self.assertEqual(respell_phonemes(text, phonemes), expected)


if __name__ == '__main__':
    unittest.main()
