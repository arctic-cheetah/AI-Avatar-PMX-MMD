"""Kokoro synthesis with CPU ONNX or an optional native ROCm JSON-line worker."""

from __future__ import annotations

import argparse
import asyncio
from dataclasses import dataclass
import json
import math
from pathlib import Path
import re
import sys
import threading
import time
from typing import Callable, NamedTuple

from controller.applio_worker import protocol_stream, read_stdin

ROOT = Path(__file__).resolve().parents[1]
MODEL_DIR = ROOT / 'models' / 'kokoro'
PER_TOKEN_MODEL = MODEL_DIR / 'kokoro-v1.0-pertoken.onnx'  # speed declared [n]: setup_kokoro (#83)
VOICE_ID = re.compile(r'[ab][a-z]_[a-z]+')
MAX_BLEND_VOICES = 4
MAX_CLAUSE_PAUSE = 0.5
# Optional per-sentence request fields.
PROSODY_FIELDS = ('speed', 'clause_pause', 'emphasis', 'emphasis_pause', 'spans', 'holds', 'stretch', 'paces')
MAX_HOLD = 1.5        # seconds a held vowel may last
AUDIBLE_FLOOR_DB = -30.0  # a word's frames this far below its loudest are not part of it
HOLD_WINDOW = 0.025   # seconds either side of the vowel's middle used to find its period
MAX_SPANS = 4  # word spans reported per sentence (for RVC pitch bends)
# espeak says "aww" as ɔːwə ("aw-wuh", heard as "awah"); one long vowel sounds right.
AWW_WORD = re.compile(r'a+w{2,}h*', re.IGNORECASE)
# Any LLM spelling of "aww" (Awwww, Aaww, aWWW, Awwh); a plain "aw" is left alone.
AWW_FAMILY = re.compile(r'\b(a)(?:a*w{2,}h*|a+w+h*|w+h+)\b', re.IGNORECASE)
AWW_PHONEMES = re.compile('ɔːʊ?wə')
# espeak spells some hums out: Mmm → ˌɛmˌɛmˈɛm, Hm → ˌeɪtʃˈɛm. Its own Hmm (həm) is already the hmm
# sound (listening, 14 Nov 2026, after hmm, mmm and ˈʌm respellings sounded off), so it is kept. A
# questioning həm? had a "th" sound; said like "Umm" it works, and so does a plain "Hm".
UMM_PHONEMES = 'ˈʌm'
HMM_WORD = re.compile(r'hm{1,3}', re.IGNORECASE)
MM_WORD = re.compile(r'm{2,3}', re.IGNORECASE)
SWEET_HONEY = re.compile(r"(?<![\w-])sweet,\s+honey(?![\w'’-])", re.IGNORECASE)
WORD_EDGES = '.,!?…;:"\'()[]—–-*“”‘’'


class Pronunciation(NamedTuple):
    """A word's exact reading by espeak, and the phonemes to say instead."""
    espeak: str
    said: str


# Whole words espeak (en-us) gets wrong → phonemes chosen by listening (#188, docs/testing-kokoro.md §2i).
PRONUNCIATIONS = {
    # "cat" vowel and a 50 ms r, heard as cut short (15 Nov 2026)
    'comparison': Pronunciation('kəmpˈæɹɪsən', 'kəmpˈɛɹːɪsən'),
    'comparisons': Pronunciation('kəmpˈæɹɪsənz', 'kəmpˈɛɹːɪsənz'),
    # The nickname, said like Yidhari without the y; espeak's was heard as "Eid Hari" (#375, 26 Dec 2026)
    'idhari': Pronunciation('aɪdhˈɑːɹɹi', 'iːdhˈɑːɹɹi'),
    "idhari's": Pronunciation('aɪdhˈɑːɹɹiz', 'iːdhˈɑːɹɹiz'),
    # espeak says "red-only" after words such as "is" and "has" (#375, 27 Dec 2026)
    'read-only': Pronunciation('ɹˈɛdˈoʊnli', 'ɹˈiːdˈoʊnli'),
}
SPAN_PUNCTUATION = frozenset(',.!?…;:—"\'()')
CLAUSE_ENDS = tuple(',.!?…;:—–"“”()')  # a word ending in one of these ends its clause


@dataclass(frozen=True)
class Heteronym:
    """A word said two ways (#313): its readings by sense, and a rule naming the sense from its clause.

    A reading without a stress mark takes espeak's mark at the same place; one with a mark keeps its own.
    The rule returns a sense, or None when unsure, which keeps espeak's guess.
    """
    readings: dict[str, str]
    sense: Callable[[list[str], int], str | None]


# "live": verb lɪv (to inhabit) or adjective laɪv (happening now). espeak gets the verb right after a
# pronoun, but says laɪv after a noun, as an imperative and in set phrases (#313, docs/testing-kokoro.md §2i).
LIVE_ADJECTIVE_AFTER = frozenset({
    'go', 'goes', 'going', 'went', 'gone', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am',
    "isn't", "aren't", "wasn't", "weren't", 'a', 'an', 'the'})
LIVE_ADJECTIVE_CONTRACTIONS = ("'m", "'re", "'s")
LIVE_QUESTION_START = frozenset({'is', 'are', 'was', 'were', 'am', "isn't", "aren't", "wasn't", "weren't"})
LIVE_HELPERS = frozenset({
    'to', 'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must', 'do', 'does', 'did',
    "don't", "doesn't", "didn't", "won't", "can't", 'cannot', "wouldn't", "couldn't", "shouldn't", "let's"})
LIVE_HELPER_CONTRACTIONS = ("'ll", "'d")
# Adverbs come before both readings ("is still live", "still live longer"), so the word before them decides.
LIVE_ADVERBS = frozenset({
    'still', 'also', 'never', 'always', 'often', 'usually', 'just', 'really', 'now', 'already', 'finally'})
LIVE_WH = frozenset({'who', 'that', 'which', 'where'})  # a clause inside a question: "Is this where you live?"
LIVE_RELATIVES = LIVE_WH | {'only'}
LIVE_SUBJECTS = {'live': frozenset({'i', 'you', 'we', 'they'}), 'lives': frozenset({'he', 'she', 'it'})}
LIVE_FOLLOWERS = frozenset({  # words that follow the verb, not the adjective ("live longer", "lives on")
    'longer', 'there', 'here', 'on', 'in', 'at', 'with', 'near', 'alone', 'together', 'forever',
    'abroad', 'without', 'by', 'off', 'under', 'inside', 'outside', 'nearby', 'too', 'happily', 'well',
    'like', 'for', 'among', 'apart', 'once', 'nearer', 'next'})
LIVE_IMPERATIVE_BEFORE = frozenset({
    'your', 'a', 'an', 'and', 'it', 'the', 'with', 'like', 'well', 'for', 'each', 'every', 'life', 'long'})
LIVE_NOT_SUBJECTS = frozenset({  # words before "live" that are not a noun subject
    'my', 'your', 'our', 'their', 'his', 'her', 'its', 'this', 'these', 'those', 'many', 'few', 'some',
    'all', 'no', 'every', 'very', 'so', 'more', 'most', 'of', 'from', 'in', 'on', 'at', 'for', 'with',
    'and', 'or', 'but', 'not', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
    'ten', 'me', 'us', 'him', 'them', 'it'})  # object pronouns: "Catch us live on Twitch" is the adverb


def _ends_clause(word: str) -> bool:
    return word.rstrip("'’").endswith(CLAUSE_ENDS)


def _core(word: str) -> str:
    return word.strip(WORD_EDGES).replace('’', "'").lower()


def _clause(words: list[str], index: int) -> tuple[list[str], list[str]]:
    """The lower-case words (without punctuation) before and after words[index] in its clause."""
    start = index
    while start > 0 and not _ends_clause(words[start - 1]):
        start -= 1
    end = index
    while end < len(words) and not _ends_clause(words[end]):
        end += 1
    return [_core(w) for w in words[start:index]], [_core(w) for w in words[index + 1:end + 1]]


def _live_sense(words: list[str], index: int) -> str | None:
    word = _core(words[index])
    before, after = _clause(words, index)
    leading = [w for w in before if w not in LIVE_ADVERBS]
    prev = leading[-1] if leading else None
    next_ = after[0] if after else None
    window = before[-3:] + [word] + after[:3]
    if before == ['long'] or 'live and let live' in ' '.join(window):
        return 'verb'
    if prev in LIVE_HELPERS:  # before the contractions, so "let's" is not "it's"
        return 'verb'
    if prev is not None and (prev in LIVE_ADJECTIVE_AFTER or prev.endswith(LIVE_ADJECTIVE_CONTRACTIONS)):
        return 'adjective'
    if prev is not None and prev.endswith(LIVE_HELPER_CONTRACTIONS):
        return 'verb'
    if before and before[0] in LIVE_QUESTION_START and not LIVE_WH.intersection(before):
        return 'adjective'  # "Are you live?", "Is the bridge live?"
    followed = next_ is None or next_ in LIVE_FOLLOWERS
    if prev in LIVE_RELATIVES and followed:
        return 'verb'
    if prev in LIVE_SUBJECTS.get(word, ()):
        return 'verb'
    if (prev is not None and next_ in LIVE_FOLLOWERS and prev.isalpha() and prev not in LIVE_NOT_SUBJECTS
            and not prev.endswith(('ed', 'ing'))):
        return 'verb'  # a noun subject: "Cats live longer", "The avatar lives on my desktop"
    if prev is None and word == 'live' and next_ in LIVE_IMPERATIVE_BEFORE:
        return 'verb'  # "Live your best life"; a sentence-opening "Lives" is the plural noun
    return None


# "read": espeak says ɹɛd after "have" and "was", but ɹiːd for a plain past tense ("I read it yesterday"). These
# clues show the past; without one the word could be either, so espeak's guess stays (#375, docs/pronunciation.md).
READ_ADVERBS = LIVE_ADVERBS | {'first', 'once', 'even'}
READ_PAST = frozenset({
    'was', 'were', "wasn't", "weren't", 'said', 'told', 'thought', 'felt', 'found', 'knew', 'went', 'laughed',
    'loved', 'liked', 'enjoyed', 'noticed', 'learned', 'realised', 'realized', 'agreed', 'wanted'})
READ_HABIT = frozenset({'every', 'always', 'usually', 'often', 'sometimes', 'daily', 'whenever', 'tomorrow'})
READ_LAST = frozenset({'night', 'week', 'month', 'year', 'time', 'weekend'})


def _read_sense(words: list[str], index: int) -> str | None:
    before, _ = _clause(words, index)
    leading = [w for w in before if w not in READ_ADVERBS]
    if not leading or LIVE_HELPERS.intersection(before):  # "Did she read", "want to read"
        return None
    subject = leading[-1]
    if subject in ('he', 'she'):
        return 'past'  # the present is "she reads"
    others = [_core(w) for i, w in enumerate(words) if i != index]
    if READ_HABIT.intersection(others):
        return None
    timed = 'yesterday' in others or 'ago' in others or any(
        a == 'last' and b in READ_LAST for a, b in zip(others, others[1:]))
    # Not "you" with only a past word: "After you read this, tell me what was wrong" is still to come.
    if subject in ('i', 'we', 'they') and (timed or READ_PAST.intersection(others)) or subject == 'you' and timed:
        return 'past'
    return None


# Words said two ways, picked by their neighbours (#313). English voices only; both accents share these.
HETERONYMS = {
    'live': Heteronym({'verb': 'lɪv', 'adjective': 'laɪv'}, _live_sense),
    'lives': Heteronym({'verb': 'lɪvz', 'adjective': 'laɪvz'}, _live_sense),
    'read': Heteronym({'present': 'ɹiːd', 'past': 'ɹɛd'}, _read_sense),
}
MAX_EMPHASIS = 3          # emphasised words per sentence
MAX_EMPHASIS_PAUSE = 0.3  # seconds
SPLICE_FADE = 0.005       # seconds faded out and in around a spliced pause
PAUSE_QUIET_DB = -40.0    # spaces can contain coarticulated speech; only splice into actual quiet
FRAME = 0.025             # seconds per Kokoro duration frame (600 samples at 24 kHz)
MAX_STRETCH = 0.125       # seconds one sound may be drawn out to: 5 frames sounded natural, 8 broke up
MIN_PACE, MAX_PACE = 0.5, 1.5  # speed factors a range of words (a quotation) may be said at
STRESS_MARKS = ('ˈ', 'ˌ')  # primary first
VOWELS = frozenset('aeiouyæɐɑɒɔəɘɚɛɜɝɞɤɨɪɯɵøœɶʉʊʌʏᵻː')  # ː lengthens the vowel before it
HOLDABLE = frozenset('lmnŋɹrɾsʃzʒfvθðjwɫ')  # consonants that can be held; stops cannot be drawn out
HUMMABLE = frozenset('mn')  # what a word with no vowel ("hmm") draws out
DIPHTHONGS = frozenset({'aɪ', 'aʊ', 'eɪ', 'oʊ', 'ɔɪ', 'əʊ'})  # both halves are drawn out


def parse_voice(spec) -> list[tuple[str, float]]:
    """Parse ``af_heart`` or ``af_heart:0.7,af_bella:0.3`` into normalised (voice, weight) pairs.

    Voices must be American or British English IDs of one accent, at most four,
    without repeats; weights must be positive and finite and are scaled to sum to 1.
    """
    if not isinstance(spec, str) or not spec.strip():
        raise ValueError('Kokoro voice must be a nonempty voice ID or blend.')
    parts = []
    for item in spec.split(','):
        name, sep, weight = (part.strip() for part in item.partition(':'))
        if not VOICE_ID.fullmatch(name):
            raise ValueError(f'Invalid Kokoro voice in blend: {name!r}; use American or British English IDs.')
        try:
            value = float(weight) if sep else 1.0
        except ValueError:
            raise ValueError(f'Invalid weight for Kokoro voice {name}.') from None
        if not math.isfinite(value) or value <= 0:
            raise ValueError(f'Kokoro voice weight for {name} must be positive and finite.')
        parts.append((name, value))
    names = [name for name, _ in parts]
    if len(parts) > MAX_BLEND_VOICES:
        raise ValueError(f'A Kokoro blend may use at most {MAX_BLEND_VOICES} voices.')
    if len(set(names)) != len(names):
        raise ValueError('A Kokoro blend must not repeat a voice.')
    if len({name[0] for name in names}) != 1:
        raise ValueError('A Kokoro blend must use voices of one accent (all a… or all b…).')
    total = sum(weight for _, weight in parts)
    return [(name, weight / total) for name, weight in parts]


def blend_style(parts: list[tuple[str, float]], get_style):
    """Weighted sum of the voices' style vectors (or the single voice's own vector)."""
    if len(parts) == 1:
        return get_style(parts[0][0])
    return sum(weight * get_style(name) for name, weight in parts)


def _number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def validate_prosody(speed: float, clause_pause: float) -> None:
    """Check speed and clause pause, whether configured or sent per sentence."""
    if not _number(speed) or not 0.5 <= speed <= 2.0:
        raise ValueError('Kokoro speed must be between 0.5 and 2.0.')
    if not _number(clause_pause) or not 0.0 <= clause_pause <= MAX_CLAUSE_PAUSE:
        raise ValueError(f'Kokoro clause pause must be between 0 and {MAX_CLAUSE_PAUSE} seconds.')


def _is_word(token: str) -> bool:
    """A word that is spoken: any letter or digit, so a lone dash or comma does not count."""
    return any(char.isalnum() for char in token)


def aligned(text: str, phonemes: str) -> bool:
    """True when the phonemes have one spoken word per spoken word of the text."""
    return sum(map(_is_word, text.split())) == sum(map(_is_word, phonemes.split()))


def _spoken_words(timings):
    """Yield (spoken-word index, middle of the space before it or None, its phoneme timings)."""
    current, gap, before, index = [], None, None, 0
    for timing in [*timings, None]:
        if timing is None or timing.phoneme == ' ':
            if _is_word(''.join(t.phoneme for t in current)):
                yield index, before, current
                index += 1
            if timing is not None:
                gap = (timing.start + timing.end) / 2
                before = gap
            current = []
        else:
            current.append(timing)


def canonical_aww(text: str) -> str:
    """Rewrite every spelling of "aww" as Aww/aww, which respell_phonemes() knows how to fix."""
    return AWW_FAMILY.sub(lambda m: 'Aww' if m.group(1) == 'A' else 'aww', text)


def hum_phonemes(word: str) -> str | None:
    """Phonemes for a hum (without its punctuation), or None to keep espeak's.

    "Hm" and a questioning "Hmm?" are said like "Umm"; a plain "Hmm" keeps
    espeak's həm, and mm/mmm are closed-lip m sounds.
    """
    core = word.strip(WORD_EDGES)
    if HMM_WORD.fullmatch(core):
        if len(core) == 2 or '?' in word[len(word.rstrip(WORD_EDGES)):]:
            return UMM_PHONEMES
        return None
    return 'm' * len(core) if MM_WORD.fullmatch(core) else None


def _pronunciation(word: str, lang: str) -> Pronunciation | None:
    return PRONUNCIATIONS.get(_core(word)) if lang == 'en-us' else None


def _table_phonemes(word: str, lang: str) -> str | None:
    entry = _pronunciation(word, lang)
    return entry.said if entry else None


def _heteronym(word: str, lang: str) -> Heteronym | None:
    return HETERONYMS.get(word.strip(WORD_EDGES).lower()) if lang.startswith('en') else None


def _unstressed(phonemes: str) -> str:
    return ''.join(char for char in phonemes if char not in STRESS_MARKS)


def _heteronym_phonemes(heteronym: Heteronym, sense: str | None, core: str) -> str | None:
    """The reading for sense in place of espeak's core, keeping espeak's stress mark; None keeps espeak's."""
    if sense is None or _unstressed(core) not in heteronym.readings.values():
        return None
    reading = heteronym.readings[sense]
    marks = [(i, char) for i, char in enumerate(core) if char in STRESS_MARKS]
    if any(char in STRESS_MARKS for char in reading) or len(marks) != 1 or marks[0][0] > len(reading):
        return reading
    at, mark = marks[0]
    return reading[:at] + mark + reading[at:]


def _respell_by_sound(text: str, phonemes: str, lang: str) -> str:
    """Fix table words and heteronyms of a text that does not line up, by their sound.

    espeak joins words such as "in the" (ɪnðə), so words cannot be matched by position. A table word is
    found by espeak's exact reading. The words of one heteronym are matched in order, only when there are
    as many tokens with one of its readings as there are such words.
    """
    words = [word for word in text.split() if _is_word(word)]
    swaps = dict(entry for word in words if (entry := _pronunciation(word, lang)))
    heteronyms = {_core(word): heteronym for word in words if (heteronym := _heteronym(word, lang))}
    if not swaps and not heteronyms:
        return phonemes
    tokens = phonemes.split(' ')
    cores = [token.strip(WORD_EDGES) for token in tokens]
    said = {i: swaps[core] for i, core in enumerate(cores) if core in swaps}
    for name, heteronym in heteronyms.items():
        positions = [i for i, word in enumerate(words) if _core(word) == name]
        heard = [i for i, core in enumerate(cores) if _unstressed(core) in heteronym.readings.values()]
        if len(positions) == len(heard):
            for position, i in zip(positions, heard):
                reading = _heteronym_phonemes(heteronym, heteronym.sense(words, position), cores[i])
                if reading is not None:
                    said[i] = reading
    return ' '.join(token.replace(cores[i], said[i]) if i in said else token for i, token in enumerate(tokens))


def needs_respelling(text: str, lang: str = 'en-us') -> bool:
    if lang == 'en-us' and SWEET_HONEY.search(text):
        return True
    return any(AWW_WORD.fullmatch(word.strip(WORD_EDGES)) or hum_phonemes(word) or _table_phonemes(word, lang)
               or _heteronym(word, lang) for word in text.split())


def respell_phonemes(text: str, phonemes: str, lang: str = 'en-us') -> str:
    """Fix espeak's aww, hums, PRONUNCIATIONS words (American only) and HETERONYMS; other words are untouched.

    "aw-wuh" for aww/awww becomes one long ɔːɔː, and a hum (hm, hmm, mm, mmm) is
    said like espeak's own "Hmm" (hm → həm) or as m sounds (mm, mmm), keeping the punctuation around it.

    Applied when the phoneme words line up with the text's spoken words. Otherwise only PRONUNCIATIONS
    and HETERONYMS words are fixed, found by their sound.
    """
    if not aligned(text, phonemes):
        return _respell_by_sound(text, phonemes, lang)
    # The comma pause can land before the /t/ release, making "honey" sound
    # like "tunny". Give Kokoro a stronger boundary without changing the words.
    if lang == 'en-us' and SWEET_HONEY.search(text):
        phonemes = re.sub(r'\bswˈiːt,(?= hˈʌni\b)', 'swˈiːt:', phonemes)
    words = [word for word in text.split() if _is_word(word)]
    tokens = phonemes.split(' ')
    spoken = (i for i, token in enumerate(tokens) if _is_word(token))
    for position, (word, index) in enumerate(zip(words, spoken)):
        core = word.strip(WORD_EDGES)
        token = tokens[index]
        lead = len(token) - len(token.lstrip(WORD_EDGES))
        tail = len(token.rstrip(WORD_EDGES))
        if AWW_WORD.fullmatch(core):
            tokens[index] = AWW_PHONEMES.sub('ɔːɔː', token)
        elif (heteronym := _heteronym(word, lang)) is not None:
            sense = heteronym.sense(words, position)
            if (reading := _heteronym_phonemes(heteronym, sense, token[lead:tail])) is not None:
                tokens[index] = token[:lead] + reading + token[tail:]
        elif (hum := hum_phonemes(word) or _table_phonemes(word, lang)) is not None:
            tokens[index] = token[:lead] + hum + token[tail:]
    return ' '.join(tokens)


def _period(samples: list[float], rate: int, low_hz: float = 120, high_hz: float = 600) -> int | None:
    """Pitch period in samples of a voiced stretch, or None if it is not clearly periodic."""
    n = len(samples)
    lags = range(max(1, int(rate / high_hz)), min(int(rate / low_hz), n // 2) + 1)
    scores = []
    for lag in lags:
        a, b = samples[:n - lag], samples[lag:]
        energy = math.sqrt(sum(x * x for x in a) * sum(y * y for y in b))
        scores.append((sum(x * y for x, y in zip(a, b)) / energy) if energy > 1e-12 else 0.0)
    if not scores or max(scores) < 0.8:
        return None
    best = max(scores)
    # The first local peak near the best: neighbouring lags of a smooth vowel also
    # score highly, and multiples of the period score as well as the period itself.
    for i in range(1, len(scores) - 1):
        if scores[i] >= 0.9 * best and scores[i - 1] <= scores[i] >= scores[i + 1]:
            return lags[i]
    return lags[scores.index(best)]


def hold_vowel(samples: list[float], rate: int, start: float, end: float,
               target: float) -> tuple[list[float], float]:
    """Lengthen the word at ``start``-``end`` seconds to ``target`` seconds.

    Whole pitch periods from the steady middle of the vowel are repeated (so the
    pitch and timbre stay the same), with crossfades of half a period at both
    seams. Returns the new samples and the seconds added (0 if left alone).
    """
    duration = end - start
    if target <= duration:
        return samples, 0.0
    low, high = int((start + 0.3 * duration) * rate), int((start + 0.7 * duration) * rate)
    middle, half = (low + high) // 2, int(HOLD_WINDOW * rate)
    period = _period(samples[max(low, middle - half):min(high, middle + half)], rate)
    if not period or high - low < 3 * period:
        return samples, 0.0
    length = period * max(1, (high - low) // period // 2)  # whole periods, about half the steady part
    first = middle - length // 2
    chunk, seam = samples[first:first + length], first + length
    size = round((target - duration) * rate / period) * period
    insert = (chunk * (size // length + 1))[:size]
    fade = max(1, period // 2)
    for i in range(min(fade, size)):  # ease in from what would have followed the chunk
        w = i / fade
        insert[i] = (1 - w) * samples[seam + i] + w * insert[i]
        k = size - fade + i            # ease out towards the lead-in to the rest
        insert[k] = (1 - w) * insert[k] + w * samples[seam - fade + i]
    return samples[:seam] + insert + samples[seam:], size / rate


def validate_holds(holds) -> None:
    if not isinstance(holds, list) or len(holds) > MAX_SPANS:
        raise ValueError(f'Holds must be a list of up to {MAX_SPANS} [word index, seconds].')
    for hold in holds:
        if (not isinstance(hold, (list, tuple)) or len(hold) != 2 or isinstance(hold[0], bool)
                or not isinstance(hold[0], int) or not 0 <= hold[0] < 1000
                or not _number(hold[1]) or not 0 < hold[1] <= MAX_HOLD):
            raise ValueError(f'Each hold must be [word index, seconds up to {MAX_HOLD}].')


def stretch_sounds(word: str) -> list[int]:
    """Positions in one word's phonemes to draw out.

    The stressed vowel (primary stress, else secondary, else the first vowel),
    with its length mark or a real diphthong's second half, and a consonant that
    can be held when it ends the word ("wellll", "suuure"). A consonant that
    starts the next syllable is left alone: "really" over i, ə and l sounded
    like "reality". Stops such as t are never drawn out. A word with no vowel
    draws out its hum instead (both m sounds of "hmm"), or nothing ("psst").
    """
    after = next((word.index(mark) + 1 for mark in STRESS_MARKS if mark in word), 0)
    first = next((i for i in range(after, len(word)) if word[i] in VOWELS), None)
    if first is None:
        if any(char in VOWELS for char in word):
            return []
        return [i for i, char in enumerate(word) if char in HUMMABLE]
    last = first
    if word[first:first + 2] in DIPHTHONGS:
        last += 1
    while last + 1 < len(word) and word[last + 1] == 'ː':
        last += 1
    spoken_end = len(word.rstrip(WORD_EDGES))
    if last + 2 == spoken_end and word[last + 1] in HOLDABLE:
        last += 1
    return list(range(first, last + 1))


def validate_stretch(stretch) -> None:
    if not isinstance(stretch, list) or len(stretch) > MAX_SPANS:
        raise ValueError(f'Stretch must be a list of up to {MAX_SPANS} [word index, seconds].')
    for item in stretch:
        if (not isinstance(item, (list, tuple)) or len(item) != 2 or isinstance(item[0], bool)
                or not isinstance(item[0], int) or not 0 <= item[0] < 1000
                or not _number(item[1]) or not 0 < item[1] <= MAX_STRETCH):
            raise ValueError(f'Each stretch must be [word index, seconds up to {MAX_STRETCH}].')


def validate_paces(paces) -> None:
    if not isinstance(paces, list) or len(paces) > MAX_SPANS:
        raise ValueError(f'Paces must be a list of up to {MAX_SPANS} [first word, last word, factor].')
    for item in paces:
        if (not isinstance(item, (list, tuple)) or len(item) != 3
                or any(isinstance(index, bool) or not isinstance(index, int) for index in item[:2])
                or not 0 <= item[0] <= item[1] < 1000
                or not _number(item[2]) or not MIN_PACE <= item[2] <= MAX_PACE):
            raise ValueError(f'Each pace must be [first word, last word, factor {MIN_PACE}-{MAX_PACE}].')


def _phoneme_words(phonemes: str):
    """(first character position, word) for each spoken word of a phoneme string."""
    position = 0
    for token in phonemes.split(' '):
        if _is_word(token):
            yield position, token
        position += len(token) + 1


def stretch_factors(timings, phonemes: str, stretch, speed: float = 1.0) -> list[float] | None:
    """Per-phoneme speed factors (1 = unchanged) that draw out each [word, seconds] in ``stretch``.

    ``phonemes`` are the ones Kokoro kept (one per token) and ``timings`` the
    first pass's. Each sound picked by stretch_sounds() gets frames ÷ target, so
    it lasts ``seconds`` ÷ ``speed`` (at most MAX_STRETCH) and is never sped up.
    Returns None if the timings' words do not line up with the phonemes'.
    """
    factors = [1.0] * len(phonemes)
    timed = {index: word for index, _, word in _spoken_words(timings)}
    words = list(_phoneme_words(phonemes))
    if len(timed) != len(words):
        return None
    for index, seconds in stretch:
        if index >= len(words) or index not in timed:
            continue
        position, word = words[index]
        sounds = timed[index]
        target = round(min(MAX_STRETCH, seconds / speed) / FRAME)
        for i in stretch_sounds(word):
            if i >= len(sounds) or sounds[i].phoneme != word[i]:
                continue
            frames = round((sounds[i].end - sounds[i].start) / FRAME)
            if 0 < frames < target:
                factors[position + i] = frames / target
    return factors


def pace_factors(phonemes: str, paces, factors: list[float] | None = None) -> list[float]:
    """Per-phoneme speed factors with each [first, last, factor] range of words said at ``factor``.

    The spaces between the words get it too. A sound that already has a factor
    (a stretch) keeps it: multiplying both could draw it out past MAX_STRETCH.
    """
    factors = [1.0] * len(phonemes) if factors is None else list(factors)
    words = list(_phoneme_words(phonemes))
    for first, last, factor in paces:
        if first >= len(words):
            continue
        last = min(last, len(words) - 1)
        start, end = words[first][0], words[last][0] + len(words[last][1])
        for i in range(start, end):
            if factors[i] == 1.0:
                factors[i] = factor
    return factors


class TokenPlan:
    """Speed factors for a sentence's tokens, handed out to Kokoro's batches in order."""

    def __init__(self, tokens: list[int], factors: list[float]):
        self.tokens, self.factors, self.cursor = list(tokens), list(factors), 0

    def take(self, window) -> list[float] | None:
        """Factors for the next run of tokens equal to ``window``, or None if there is none."""
        window, n = list(window), len(window)
        for start in range(self.cursor, len(self.tokens) - n + 1):
            if self.tokens[start:start + n] == window:
                self.cursor = start + n
                return self.factors[start:start + n]
        return None


def token_speed_vector(factors: list[float], speed: float) -> list[float]:
    """One speed per model input: the padding token at each end, then every token."""
    return [speed, *(round(speed * factor, 6) for factor in factors), speed]


def install_token_speeds(model, current_plan) -> bool:
    """Wrap the Kokoro wrapper's ``_infer`` so a batch can run with one speed per token.

    While ``current_plan()`` returns a TokenPlan, each batch takes its factors
    from it; otherwise (or if the batch is not found) the original runs. Returns
    False, leaving the model alone, if the wrapper lacks the internals used here.
    """
    if not all(hasattr(model, name) for name in ('_infer', 'sess', '_tokens_input', '_input_dtypes')):
        return False
    original = model._infer

    def infer(tokens, style, speed):
        plan = current_plan()
        factors = plan.take(tokens) if plan is not None else None
        if not factors or all(factor == 1.0 for factor in factors):
            return original(tokens, style, speed)
        import numpy as np
        dtypes = model._input_dtypes
        inputs = {
            model._tokens_input: np.array([[0, *tokens, 0]], dtype=dtypes[model._tokens_input]),
            'style': np.asarray(style, dtype=dtypes['style']),
            'speed': np.array(token_speed_vector(factors, float(speed)), dtype=dtypes['speed']),
        }
        audio, duration = model.sess.run(None, inputs)[:2]
        return np.asarray(audio).ravel(), np.asarray(duration).ravel()

    model._infer = infer
    return True


def per_token_session(session) -> bool:
    """True when the session's speed input takes one value per token (a named, dynamic size)."""
    speed = next((i for i in session.get_inputs() if i.name == 'speed'), None)
    return speed is not None and len(speed.shape) == 1 and isinstance(speed.shape[0], str)


def word_spans(timings, words) -> dict[int, tuple[float, float]]:
    """Seconds from the first to the last sounding phoneme of each requested spoken word."""
    wanted, spans = set(words), {}
    for index, _, phonemes in _spoken_words(timings):
        sounding = [t for t in phonemes if t.phoneme not in SPAN_PUNCTUATION]
        if index in wanted and sounding:
            spans[index] = (round(sounding[0].start, 6), round(sounding[-1].end, 6))
    return spans


def audible_span(samples, rate: int, start: float, end: float,
                 floor_db: float = AUDIBLE_FLOOR_DB) -> tuple[float, float]:
    """Shrink ``start``-``end`` seconds to the 10 ms frames within ``floor_db`` of the loudest.

    Kokoro's last phoneme often absorbs trailing silence, which would put a pitch
    rise where nothing is heard. The span is returned unchanged if it is silent.
    """
    frame = max(1, int(0.01 * rate))
    first = int(start * rate)
    levels = []
    for i in range(first, int(end * rate), frame):
        chunk = samples[i:i + frame]
        levels.append(math.sqrt(sum(x * x for x in chunk) / len(chunk)) if len(chunk) else 0.0)
    loudest = max(levels, default=0.0)
    if loudest <= 0:
        return start, end
    floor = loudest * 10 ** (floor_db / 20)
    kept = [i for i, level in enumerate(levels) if level >= floor]
    new_start = max(start, (first + kept[0] * frame) / rate)
    new_end = min(end, (first + (kept[-1] + 1) * frame) / rate)
    return round(new_start, 6), round(new_end, 6)


def shift_spans(spans: dict, points: list[float], seconds: float) -> dict:
    """Move spans later by ``seconds`` for every spliced pause at or before their start."""
    return {index: tuple(round(t + seconds * sum(p <= start for p in points), 6) for t in (start, end))
            for index, (start, end) in spans.items()}


def pause_points(timings, words, *, samples=None, rate=None) -> list[float]:
    """Pause locations inside the space before each requested word.

    Timing-only callers receive candidate midpoints. With audio, require a quiet
    window wide enough for both splice fades, inside that space's timing span.
    A text space can be fully voiced: skip it rather than break coarticulation.
    """
    spaces, current, gap, index = {}, '', None, 0
    for timing in [*timings, None]:
        if timing is None or timing.phoneme == ' ':
            if _is_word(current):
                if gap is not None:
                    spaces[index] = gap
                index += 1
            if timing is not None:
                gap = (timing.start, timing.end)
            current = ''
        else:
            current += timing.phoneme
    gaps = [spaces[word] for word in sorted(set(words)) if word in spaces]
    if samples is None:
        return [round((start + end) / 2, 6) for start, end in gaps]
    if not gaps:
        return []
    if rate is None or rate <= 0:
        raise ValueError('Audio pause selection needs a positive sample rate.')
    peak = max((abs(float(sample)) for sample in samples), default=0.0)
    if peak == 0:
        return []
    fade = max(1, int(SPLICE_FADE * rate))
    width = 2 * fade
    limit = width * (peak * 10 ** (PAUSE_QUIET_DB / 20)) ** 2
    points = []
    for start, end in gaps:
        first, last = max(0, math.ceil(start * rate)), min(len(samples), math.floor(end * rate))
        if last - first < width:
            continue
        middle = (start + end) * rate / 2
        energy = sum(float(sample) ** 2 for sample in samples[first:first + width])
        best = None
        for at in range(first, last - width + 1):
            if at > first:
                energy += float(samples[at + width - 1]) ** 2 - float(samples[at - 1]) ** 2
            if energy <= limit:
                center = at + fade
                if best is None or abs(center - middle) < abs(best - middle):
                    best = center
        if best is not None:
            points.append(round(best / rate, 6))
    return points


def splice_silence(samples: list[float], rate: int, points: list[float], seconds: float) -> list[float]:
    """Insert ``seconds`` of silence at each point, fading out before and in after."""
    if not points or seconds <= 0:
        return samples
    fade = max(1, int(SPLICE_FADE * rate))
    out, cut = [], 0
    for point in sorted(points):
        at = min(len(samples), max(cut, int(round(point * rate))))
        head = samples[cut:at]
        for k in range(1, min(fade, len(head)) + 1):
            head[-k] *= (k - 1) / fade
        out += head + [0.0] * int(round(seconds * rate))
        cut = at
    tail = samples[cut:]
    for k in range(min(fade, len(tail))):
        tail[k] *= (k + 1) / fade
    return out + tail


def validate_spans(spans) -> None:
    if (not isinstance(spans, list) or len(spans) > MAX_SPANS
            or any(isinstance(i, bool) or not isinstance(i, int) or not 0 <= i < 1000 for i in spans)):
        raise ValueError(f'Spans must be a list of up to {MAX_SPANS} word indices.')


def validate_emphasis(emphasis, pause) -> None:
    if (not isinstance(emphasis, list) or len(emphasis) > MAX_EMPHASIS
            or any(isinstance(i, bool) or not isinstance(i, int) or not 0 <= i < 1000 for i in emphasis)):
        raise ValueError(f'Emphasis must be a list of up to {MAX_EMPHASIS} word indices.')
    if not _number(pause) or not 0.0 <= pause <= MAX_EMPHASIS_PAUSE:
        raise ValueError(f'Emphasis pause must be between 0 and {MAX_EMPHASIS_PAUSE} seconds.')


def validate_settings(voice: str, speed: float, threads: int, clause_pause: float = 0.25) -> None:
    parse_voice(voice)
    validate_prosody(speed, clause_pause)
    if threads < 1:
        raise ValueError('Kokoro threads must be at least 1.')


class Synthesizer:
    def __init__(self, voice: str = 'af_heart:0.7,af_bella:0.3', speed: float = 1.0, threads: int = 2,
                 clause_pause: float = 0.25, *, device: str = 'cpu', backend: str = 'auto'):
        validate_settings(voice, speed, threads, clause_pause)
        import onnxruntime
        from kokoro_onnx import Kokoro
        import soundfile

        from controller.kokoro_runtime import select_session

        def onnx_session():
            onnxruntime.disable_telemetry_events()
            options = onnxruntime.SessionOptions()
            options.intra_op_num_threads = threads
            options.inter_op_num_threads = 1
            options.add_session_config_entry('session.intra_op.allow_spinning', '0')
            options.add_session_config_entry('session.inter_op.allow_spinning', '0')
            path = PER_TOKEN_MODEL if PER_TOKEN_MODEL.is_file() else MODEL_DIR / 'kokoro-v1.0.onnx'
            session = onnxruntime.InferenceSession(
                str(path), sess_options=options, providers=['CPUExecutionProvider'])
            return session, {'device': 'cpu', 'backend': 'onnx', 'provider': 'CPUExecutionProvider',
                             'onnxruntime': onnxruntime.__version__, 'model': path.name}

        def native_session(selected):
            from controller.kokoro_native import load_session
            session = load_session(selected, threads)
            return session, session.runtime

        session, self.runtime = select_session(device, backend, onnx_session, native_session)
        self.session = session
        try:
            self.model = Kokoro.from_session(session, str(MODEL_DIR / 'voices-v1.0.bin'))
            self.plan = None
            self.token_speeds = (per_token_session(session) and self.model.has_timings
                                 and install_token_speeds(self.model, lambda: self.plan))
            parts = parse_voice(voice)
            for name, _ in parts:
                if name not in self.model.voices:
                    raise ValueError(f'Unknown Kokoro voice: {name}; use --list-voices.')
            # Mixed once here, so a blend costs nothing per sentence.
            self.style = blend_style(parts, self.model.get_voice_style)
            self.voice, self.speed, self.clause_pause, self.soundfile = voice, speed, clause_pause, soundfile
        except Exception:
            self.close()
            raise

    def close(self):
        if hasattr(self.session, 'close'):
            self.session.close()
        self.session = None
        self.model = None

    def synthesize(self, text: str, path: str, speed: float | None = None,
                   clause_pause: float | None = None, emphasis: list[int] | None = None,
                   emphasis_pause: float = 0.12, spans: list[int] | None = None,
                   holds: list | None = None, stretch: list | None = None,
                   paces: list | None = None) -> dict:
        """Write ``text`` to ``path``.

        ``speed``/``clause_pause`` override the settings for one sentence.
        ``emphasis`` lists spoken-word indices that get ``emphasis_pause`` seconds
        of silence before them, when Kokoro's phonemes line up with the words.
        ``spans`` lists spoken-word indices whose time spans are reported as
        ``wordSpans`` (seconds in the written file, after any pauses and holds).
        ``holds`` ([word index, seconds]) lengthen those words' vowels.
        ``stretch`` ([word index, seconds]) has Kokoro itself say those words'
        stressed sounds longer, with per-token speed (a second pass).
        ``paces`` ([first word, last word, factor]) say those words at that
        factor of ``speed``, in the same second pass.
        """
        if not isinstance(text, str) or not text.strip() or len(text) > 16000:
            raise ValueError('Speech text must contain 1–16000 characters.')
        text = canonical_aww(text)  # word count is unchanged, so spans and emphasis still line up
        speed = self.speed if speed is None else speed
        clause_pause = self.clause_pause if clause_pause is None else clause_pause
        validate_prosody(speed, clause_pause)
        if emphasis is not None:
            validate_emphasis(emphasis, emphasis_pause)
        if spans is not None:
            validate_spans(spans)
        if holds is not None:
            validate_holds(holds)
        if stretch is not None:
            validate_stretch(stretch)
        if paces is not None:
            validate_paces(paces)
        lang = 'en-gb' if self.voice.lstrip().startswith('b') else 'en-us'
        started = time.perf_counter()
        pauses, found, skipped = None, {}, 'misaligned'
        stretched, stretch_skipped = 0, 'misaligned'
        paced, pace_skipped = 0, 'misaligned'
        timed = bool(emphasis or spans or holds or stretch or paces)
        phonemes = (self.model.tokenizer.phonemize(text, lang)
                    if timed or needs_respelling(text, lang) else None)
        spoken = respell_phonemes(text, phonemes, lang) if phonemes else None
        if timed and phonemes and aligned(text, phonemes):
            def create_timed():
                return self.model.create_timed(
                    spoken, voice=self.style, speed=speed, lang=lang, is_phonemes=True,
                    trim=False, clause_pause=clause_pause)

            samples, rate, timings = create_timed()
            if stretch or paces:
                stretched, stretch_skipped, paced, pace_skipped, redone = self._stretch(
                    spoken, timings, stretch or [], speed, create_timed, paces or [])
                if redone is not None:
                    samples, rate, timings = redone
            candidates = pause_points(timings, emphasis or [])
            points = pause_points(timings, emphasis or [], samples=samples, rate=rate)
            wanted = [*(spans or []), *(index for index, _ in holds or [])]
            heard = {index: audible_span(samples, rate, start, end)
                     for index, (start, end) in word_spans(timings, wanted).items()}
            found = shift_spans(heard, points, emphasis_pause)
            if points:
                samples = splice_silence(list(samples), rate, points, emphasis_pause)
            # Latest word first, so earlier holds do not move the spans still to be held.
            for index, seconds in sorted(holds or [], key=lambda h: -found.get(h[0], (0, 0))[0]):
                if index not in found:
                    continue
                start, end = found[index]
                samples, added = hold_vowel(list(samples), rate, start, end, seconds)
                found = {k: ((s, round(e + added, 6)) if k == index else
                             (round(s + added, 6), round(e + added, 6)) if s >= end else (s, e))
                         for k, (s, e) in found.items()}
            if emphasis:
                pauses = len(points)
                if not points:
                    skipped = ('no-timings' if not timings else
                               'first-word' if all(i == 0 for i in emphasis) else
                               'no-safe-gap' if candidates else 'not-found')
        elif spoken and spoken != phonemes:  # pronunciation fix only
            samples, rate = self.model.create(
                spoken, voice=self.style, speed=speed, lang=lang, trim=False,
                clause_pause=clause_pause, is_phonemes=True)
            if emphasis:
                pauses = 0
        else:
            samples, rate = self.model.create(
                text, voice=self.style, speed=speed, lang=lang, trim=False,
                clause_pause=clause_pause)
            if emphasis:
                pauses = 0
        if not len(samples):
            raise RuntimeError('Kokoro returned empty audio.')
        self.soundfile.write(path, samples, rate, subtype='PCM_16')
        seconds = time.perf_counter() - started
        duration = len(samples) / rate
        metrics = {'ttsProvider': 'kokoro', 'ttsSeconds': round(seconds, 3),
                   'sourceSeconds': round(duration, 3), 'sampleRate': rate,
                   'ttsRtf': round(seconds / duration, 3)}
        if pauses is not None:
            metrics['emphasisPauses'] = pauses
            if pauses == 0:
                metrics['emphasisSkipped'] = skipped
        if stretch is not None:
            metrics['stretched'] = stretched
            if not stretched:
                metrics['stretchSkipped'] = stretch_skipped
        if paces is not None:
            metrics['paced'] = paced
            if not paced:
                metrics['paceSkipped'] = pace_skipped
        if spans is not None:
            metrics['wordSpans'] = [list(found[i]) for i in spans if i in found]
            metrics['spanWords'] = [i for i in spans if i in found]
        return metrics


    def _stretch(self, spoken: str, timings, stretch, speed: float, create_timed, paces=()):
        """Second pass with per-token speed for stretches and paces.

        Returns (words stretched, reason if none, ranges paced, reason if none,
        new result or None).
        """
        if not getattr(self, 'token_speeds', False):
            return 0, 'no-model', 0, 'no-model', None
        known = self.model.tokenizer.known(spoken)
        if not timings or known != ' '.join(spoken.split()):
            return 0, 'misaligned', 0, 'misaligned', None
        factors = stretch_factors(timings, known, stretch, speed)
        if factors is None:
            return 0, 'misaligned', 0, 'misaligned', None
        words = list(_phoneme_words(known))
        drawn = sum(any(factors[p] < 1.0 for p in range(position, position + len(word)))
                    for position, word in (words[index] for index, _ in stretch if index < len(words)))
        paced = sum(first < len(words) and factor != 1.0 for first, _, factor in paces)
        factors = pace_factors(known, paces, factors)
        stretch_reason = '' if drawn else 'nothing-to-stretch'
        pace_reason = '' if paced else 'nothing-to-pace'
        if not drawn and not paced:
            return 0, stretch_reason, 0, pace_reason, None
        self.plan = TokenPlan(self.model.tokenizer.tokenize(known), factors)
        try:
            return drawn, stretch_reason, paced, pace_reason, create_timed()
        finally:
            self.plan = None


async def serve(lines: asyncio.Queue, synthesize, reply) -> None:
    slots = asyncio.Semaphore(1)
    cancelled_runs: set[str] = set()
    tasks: set[asyncio.Task] = set()

    async def process(request):
        try:
            async with slots:
                if request.get('run') in cancelled_runs:
                    reply({'id': request.get('id'), 'ok': False, 'cancelled': True})
                    return
                options = {key: request[key] for key in PROSODY_FIELDS if key in request}
                metrics = await asyncio.to_thread(synthesize, request['text'], request['source'], **options)
            reply({'id': request.get('id'), 'ok': True, **metrics})
        except Exception as error:
            reply({'id': request.get('id'), 'ok': False,
                   'error': f'{type(error).__name__}: {error}'[:800]})

    while (line := await lines.get()) is not None:
        try:
            request = json.loads(line)
            if not isinstance(request, dict):
                raise ValueError('Request must be an object.')
            if 'cancel' in request:
                cancelled_runs.add(str(request['cancel']))
            else:
                task = asyncio.create_task(process(request))
                tasks.add(task)
                task.add_done_callback(tasks.discard)
        except (ValueError, TypeError) as error:
            reply({'id': None, 'ok': False, 'error': str(error)})
    if tasks:
        await asyncio.gather(*tasks)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--worker', action='store_true')
    parser.add_argument('--text', default='Hello, I am ready to keep you company. What shall we work on?')
    parser.add_argument('--output', type=Path, default=ROOT / 'assets/private/speech/kokoro-test.wav')
    parser.add_argument('--voice', default='af_heart:0.7,af_bella:0.3')
    parser.add_argument('--speed', type=float, default=1.0)
    parser.add_argument('--clause-pause', type=float, default=0.25)
    parser.add_argument('--threads', type=int, default=2)
    parser.add_argument('--list-voices', action='store_true')
    parser.add_argument('--device', choices=('cpu', 'gpu', 'auto'), default='cpu')
    parser.add_argument('--backend', choices=('auto', 'onnx', 'native'), default='auto')
    args = parser.parse_args()
    replies = protocol_stream() if args.worker else None
    from controller.kokoro_runtime import prepare_synthesizer
    synthesizer = None
    try:
        if args.list_voices:
            synthesizer = Synthesizer(args.voice, args.speed, args.threads, args.clause_pause,
                                      device=args.device, backend=args.backend)
            print('\n'.join(sorted(name for name in synthesizer.model.voices if name.startswith(('a', 'b')))))
            return
        synthesizer, ready = prepare_synthesizer(
            Synthesizer, device=args.device, backend=args.backend, voice=args.voice,
            speed=args.speed, threads=args.threads, clause_pause=args.clause_pause)
        if not args.worker:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            metrics = synthesizer.synthesize(args.text, str(args.output))
            print(json.dumps({'output': str(args.output.resolve()), **ready, **metrics}, indent=2))
            return

        def reply(message):
            replies.write(json.dumps(message) + '\n')
            replies.flush()

        reply(ready)

        async def run():
            lines = asyncio.Queue()
            threading.Thread(target=read_stdin, args=(asyncio.get_running_loop(), lines), daemon=True).start()
            await serve(lines, synthesizer.synthesize, reply)

        asyncio.run(run())
    except Exception as error:
        if replies:
            replies.write(json.dumps({'ready': False, 'error': f'Kokoro: {type(error).__name__}: {error}'}) + '\n')
            replies.flush()
        else:
            print(f'Kokoro: {error}', file=sys.stderr)
        raise SystemExit(1) from error
    finally:
        if synthesizer is not None:
            synthesizer.close()


if __name__ == '__main__':
    main()
