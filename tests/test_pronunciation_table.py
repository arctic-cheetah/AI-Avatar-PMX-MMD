"""Pronunciation table (#188): whole words espeak gets wrong, each with the phonemes chosen by listening.

"comparison" (15 Nov 2026): espeak's kəmpˈæɹɪsən has the vowel of "cat" and a 50 ms r, so
the r sounded cut short. Of five candidates, kəmpˈɛɹːɪsən ("care" vowel, length mark) was just right.

Heteronyms (#313): "live"/"lives" is lɪv(z) or laɪv(z) depending on the words around it.
"""
import importlib.util
import unittest

from controller.kokoro_worker import HETERONYMS, PRONUNCIATIONS, aligned, needs_respelling, respell_phonemes
import test_contours  # the module, not its TestCase class, so its tests do not run twice here


class PronunciationTableTests(unittest.TestCase):
    def test_listened_entries(self):
        self.assertEqual(PRONUNCIATIONS['comparison'], 'kəmpˈɛɹːɪsən')
        self.assertEqual(PRONUNCIATIONS['comparisons'], 'kəmpˈɛɹːɪsənz')
        for word, phonemes in PRONUNCIATIONS.items():
            with self.subTest(word=word):
                self.assertEqual(word, word.lower())
                self.assertTrue(phonemes and ' ' not in phonemes)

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

    def test_only_for_american_voices(self):
        # The entries are American; British espeak has its own vowels.
        self.assertEqual(respell_phonemes('comparison', 'kəmpˈæɹɪsən', lang='en-gb'), 'kəmpˈæɹɪsən')
        self.assertFalse(needs_respelling('comparison', lang='en-gb'))

    def test_other_words_and_misaligned_text_are_untouched(self):
        self.assertFalse(needs_respelling('Let us compare them.'))
        self.assertEqual(respell_phonemes('comparison shopping', 'kəmpˈæɹɪsən'), 'kəmpˈæɹɪsən')


class SynthesizePronunciationTests(unittest.TestCase):
    def test_a_table_word_is_fixed_without_other_options(self):
        synthesizer = test_contours.AwwPronunciationTests.synthesizer(self, 'ɐ kəmpˈæɹɪsən.')
        synthesizer.synthesize('A comparison.', 'out.wav')
        args, kwargs = synthesizer.model.create.call_args
        self.assertEqual((args[0], kwargs['is_phonemes']), ('ɐ kəmpˈɛɹːɪsən.', True))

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

    def test_the_table_is_for_heteronyms(self):
        self.assertEqual(set(HETERONYMS), {'live', 'lives'})
        self.assertFalse(needs_respelling('Lively music.'))


@unittest.skipUnless(importlib.util.find_spec('kokoro_onnx'), 'kokoro_onnx is not installed (.venv-kokoro)')
class RealEspeakHeteronymTests(unittest.TestCase):
    def test_every_issue_row_with_real_espeak(self):
        from kokoro_onnx.tokenizer import Tokenizer
        tokenizer = Tokenizer()
        for text, _, expected in LIVE_CASES:
            with self.subTest(text=text):
                phonemes = tokenizer.phonemize(text, 'en-us')
                self.assertEqual(respell_phonemes(text, phonemes), expected)


if __name__ == '__main__':
    unittest.main()
