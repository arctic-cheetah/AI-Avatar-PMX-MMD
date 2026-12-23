"""Map a sentence's mood tag to small, clamped voice changes (#29 tier 2).

RVC keeps the source's rhythm and pitch contour, so speed and pauses are set at
Kokoro; RVC shapes register and word accents. Changes are scaled by the mood
tag's weight and clamped narrowly so neighbouring clips do not sound stitched.
Standard library only.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from controller.speech_trim import ending

MAX_SPEED_CHANGE = 0.08  # ±8 % of the configured Kokoro speed
MAX_PITCH = 2            # ±2 semitones; larger shifts bend the voice's character
CLAUSE_PAUSE_RANGE = (0.5, 2.0)  # multiplier on the configured clause pause
MAX_GAIN_DB = 6.0


@dataclass(frozen=True)
class Prosody:
    speed: float = 1.0         # multiplier on kokoro_speed
    clause_pause: float = 1.0  # multiplier on kokoro_clause_pause
    pitch: int = 0             # semitones added to the RVC pitch
    gain_db: float = 0.0       # loudness boost applied to the final clip


ENERGETIC = Prosody(1.05, 0.7, 1)
REFLECTIVE = Prosody(0.95, 1.4, 0)
LOW = Prosody(0.92, 1.4, -1)

# Moods not listed (neutral, soft-smile, tender, angry, surprised, …) are unchanged.
MOOD_GROUPS = {
    **dict.fromkeys(('excited', 'joyful', 'happy', 'grin', 'cocky', 'smug',
                     'mischievous', 'hopeful'), ENERGETIC),
    **dict.fromkeys(('thinking', 'skeptical', 'confused', 'suspicious', 'serious',
                     'worried', 'nervous', 'troubled'), REFLECTIVE),
    **dict.fromkeys(('sad', 'sorrowful', 'rueful', 'sleepy', 'disappointed',
                     'cry', 'sulky'), LOW),
}


ELLIPSIS_SPEED = 0.96  # a sentence trailing off into an ellipsis lingers


def _clamp(value: float, low: float, high: float) -> float:
    return min(high, max(low, value))


def _weight(weight) -> float:
    if not isinstance(weight, (int, float)) or not math.isfinite(weight):
        return 0.0
    return _clamp(float(weight), 0.0, 1.0)


def _semitones(shift: float) -> int:
    """Round half away from zero, then clamp to ±MAX_PITCH."""
    pitch = int(math.copysign(math.floor(abs(shift) + 0.5), shift))
    return int(_clamp(pitch, -MAX_PITCH, MAX_PITCH))


def prosody_for(expression: str, weight) -> Prosody:
    """Return the clamped prosody for a mood at ``weight`` (0–1; out of range is clamped)."""
    base = MOOD_GROUPS.get(expression)
    w = _weight(weight)
    if base is None or w == 0:
        return Prosody()
    speed = _clamp(1 + (base.speed - 1) * w, 1 - MAX_SPEED_CHANGE, 1 + MAX_SPEED_CHANGE)
    pause = _clamp(1 + (base.clause_pause - 1) * w, *CLAUSE_PAUSE_RANGE)
    return Prosody(round(speed, 4), round(pause, 4), _semitones(base.pitch * w))


def punctuation_prosody(text: str, expression: str, weight,
                        exclaim_gain_db: float = 3.0) -> Prosody:
    """Prosody from the clip's final mark: slower ellipses, louder exclamations.

    Exclamations change loudness, not pitch: an extra ±1 semitone on ``!`` was
    too strong when listened to (7 Nov 2026). Mood pitch still applies.
    """
    kind = ending(text)
    if kind == 'ellipsis':
        return Prosody(ELLIPSIS_SPEED, 1.0, 0)
    if kind == 'exclaim' and exclaim_gain_db > 0:
        return Prosody(gain_db=round(_clamp(exclaim_gain_db, 0.0, MAX_GAIN_DB), 2))
    return Prosody()


def combine(first: Prosody, second: Prosody) -> Prosody:
    """Stack two prosodies: speeds and pauses multiply, pitches add; then clamp."""
    speed = _clamp(first.speed * second.speed, 1 - MAX_SPEED_CHANGE, 1 + MAX_SPEED_CHANGE)
    pause = _clamp(first.clause_pause * second.clause_pause, *CLAUSE_PAUSE_RANGE)
    gain = _clamp(first.gain_db + second.gain_db, 0.0, MAX_GAIN_DB)
    return Prosody(round(speed, 4), round(pause, 4), _semitones(first.pitch + second.pitch),
                   round(gain, 2))


@dataclass(frozen=True)
class VoiceProfile:
    """Additional pitch accents in semitones and optional word pace multiplier."""
    opening: float
    accent: float
    pace: float = 1.0


VOICE_PROFILES = {
    'surprised': VoiceProfile(5.2, 5.5, .77),
    'excited': VoiceProfile(1.5, 3.0, .83),
    'tender': VoiceProfile(1.8, -1.1),
    'mischievous': VoiceProfile(1.7, 3.1),
}


@dataclass(frozen=True)
class PhrasePlan:
    accents: tuple[tuple[int, float], ...]
    pace: tuple[int, int, float] | None
    surprise: float
    mischievous: float = 0.
    tender: float = 0.

    def question(self, start, end, amount, peak):
        """Let a long surprised ending settle after the stressed vowel (take L).

        Short words need the existing rise. Respect disabled or negative lifts.
        """
        if not self.surprise or end - start < .25 or amount <= 0:
            return [start, end, amount, peak]
        return [start, end - (end - start) * .45 * self.surprise,
                min(12., amount + 3 * self.surprise), peak - .2 * self.surprise]


_UNSTRESSED = frozenset("a an the and or but for of to from with in on at by you your my it".split())


def phrase_plan(mood: str, weight: float, words: list[str], *, address: bool = False) -> PhrasePlan | None:
    """Aim for a short opening and an accent before the final punctuation lift."""
    count = len(words)
    profile = VOICE_PROFILES.get(mood)
    w = _weight(weight)
    if not profile or not w or count < 2:
        return None
    tender = w if mood == 'tender' and address else 0.
    if tender:
        profile = VoiceProfile(1., -1.5)  # Tender C
    # Leave the last word free for question rises and exclamation lifts.
    focus = next((i for i in range(count - 2, -1, -1)
                  if words[i].lower().strip(",.!?") not in _UNSTRESSED), None)
    accents = {0: profile.opening}
    if mood == 'surprised' and count >= 4:
        accents[1] = 2.5
    if focus:
        accents[focus] = profile.accent
    pace = None
    if profile.pace != 1 and focus is not None:
        pace = (focus, focus, round(1 + w * (profile.pace - 1), 4))
    return PhrasePlan(tuple((i, semitones * w) for i, semitones in accents.items()),
                      pace, w if mood == 'surprised' else 0., w if mood == 'mischievous' else 0., tender)
