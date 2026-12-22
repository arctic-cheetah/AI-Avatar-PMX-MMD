# Testing Kokoro locally

Experimental branch: `ticket-21-kokoro-local-tts`.

Kokoro runs on CPU in `.venv-kokoro`, separately from the bridge and Applio
environments. Models stay in the gitignored `models/kokoro/` directory. The
avatar can use Kokoro → the existing Yidhari RVC model → trim → Rhubarb →
synchronised playback. Edge remains the default unless `--tts kokoro` is passed.
Kokoro mode never falls back to Edge or sends speech text to an online TTS service.

## Install or reproduce

From the repository root, using Python 3.11–3.13 (tested with 3.12):

```bash
python3 -m controller.setup_kokoro
```

Setup installs the CPU runtime and downloads roughly 354 MB of model/voice
assets, checking their SHA256 hashes against the upstream release metadata.
It needs internet during setup. Synthesis uses those local assets afterwards.
The package provides its eSpeak phonemizer runtime. Existing Applio, ffmpeg,
Rhubarb and the avatar's `.venv` are needed for the converted/avatar tests.
Setup also writes a per-token copy of the model (another ~325 MB, §2h) used
for drawn-out words.

Upstream: [Kokoro model](https://huggingface.co/hexgrad/Kokoro-82M),
[ONNX runtime wrapper](https://github.com/thewh1teagle/kokoro-onnx).
Kokoro weights are Apache-2.0; the wrapper is MIT licensed.

## 1. Hear Kokoro without RVC or the LLM

```bash
.venv-kokoro/bin/python -m controller.kokoro_worker \
  --text "Good evening! I am ready to keep you company." \
  --voice af_heart:0.7,af_bella:0.3 --speed 1.0 --threads 2
```

Open `assets/private/speech/kokoro-test.wav` in an audio player. This is Kokoro's
own voice, before conversion to Yidhari. The command prints model load time,
synthesis time, audio duration and real-time factor (RTF; below 1 is faster than
playback). This standalone command reloads the model each time; the avatar
keeps it loaded and warms it once.

List available English voices:

```bash
.venv-kokoro/bin/python -m controller.kokoro_worker --list-voices
```

This deployment supports American (`a…`) and British (`b…`) English voices.
Try `af_heart`, `af_bella` or `af_sarah`. Speed is 0.5–2.0; 1.0 is the baseline.
It is independent of Edge's existing −15% rate setting.

## 2. Hear Kokoro converted to Yidhari

```bash
.venv/bin/python -m controller.audition_kokoro \
  --voice af_heart:0.7,af_bella:0.3 --threads 2 --rvc-threads 4
```

This produces two WAV files, transcripts, final-audio viseme tracks and
`results.json` in `assets/private/speech/kokoro-audition/`. Repeat `--text` to
audition custom sentences. `--output-dir` selects a different results directory.
The JSON report points to each WAV and records per-stage timings. These clips
survive ordinary avatar runs; the separate `live/` directory is cleared by those
runs. Listen for word endings, pronunciation, breath artifacts and voice identity.

## Expressive voice defaults

Everything below that was approved by listening (#29, #83, #84) is **on by default**:
mood prosody (§2b), punctuation cadence (§2c), emphasis (§2d), interjection
contours and word lifts (§2e), quote voice (§2f) and dynamic emphasis (§2g). Turn a part off with its `--no-…` flag (for
example `--no-word-lifts`), or all of them with `--plain-voice`, e.g. to A/B
against the plain Kokoro → RVC voice. Emphasis, contours and lifts only act
with `--tts kokoro`.

## 2a. Cadence and voice-style blending (#29)

Kokoro receives **one sentence per request**, and the trimmer then cuts each
clip to the speech plus a short tail. So two different knobs shape cadence:

| Knob | Where it acts | Default | Range |
| --- | --- | ---: | ---: |
| `--clause-pause` (bridge: `--kokoro-clause-pause`) | Kokoro, inside a sentence: pause at commas, semicolons, dashes | 0.25 s | 0–0.5 s |
| `--sentence-tail` | Trim, after a full sentence: the gap before the next clip | 0.4 s | 0–0.8 s |
| `--fragment-tail` | Trim, after a fragment split by a mood tag: keeps it flowing | 0.1 s | 0–0.8 s |

Kokoro's own `sentence_pause` is deliberately not exposed: with one sentence
per request it would only add silence that the trimmer removes. The tails
apply to Edge clips as well. Long tails keep any soft RVC breath that follows
the speech, so listen for it; past the source's own silence (about 0.5 s for
Kokoro) the tail is padded with digital silence (#84).

`--voice` also accepts a weighted blend of up to four voices with the same
accent (all `a…` or all `b…`), for example `af_heart:0.7,af_bella:0.3`.
Weights must be positive and are normalised to sum to 1. The style vectors
are mixed once when the worker starts, so a blend costs nothing per sentence.

Audition several settings with the same sentences, for example:

```bash
for pause in 0.05 0.1 0.25; do
  .venv/bin/python -m controller.audition_kokoro \
    --voice af_heart:0.7,af_bella:0.3 --clause-pause "$pause" --sentence-tail 0.25 \
    --text "Well, I checked the logs, and the alert was a false positive." \
    --text "Shall we tune the rule together?" \
    --output-dir "assets/private/speech/kokoro-audition/pause-$pause"
done
```

Compare `ttsSeconds` and `rvcSeconds` in each `results.json` with the
measurements below; these settings only change parameters, so latency should
stay the same.

**Chosen defaults — 7 November 2026.** After listening to Kokoro → RVC clips,
the user picked `af_heart:0.7,af_bella:0.3`, clause pause 0.25 s, sentence
tail 0.4 s and fragment tail 0.1 s as the most natural.
Measured on the same two sentences: `ttsSeconds`
0.690 / 0.354 and `rvcSeconds` 2.15 / 1.15 (CPU RVC), versus 0.653 / 0.335 and
2.34 / 1.19 for the old `af_heart` defaults — no latency cost. Pass
`--kokoro-voice af_heart --kokoro-clause-pause 0.1 --sentence-tail 0.25` to
return to the previous sound. The sentence tail also applies to Edge clips. Mood-driven prosody (per-sentence speed and pitch) follows in a
separate PR.

## 2b. Mood-driven prosody (#29 tier 2)

With `--mood-prosody` (off by default until auditioned), each sentence's mood
tag also nudges the voice. Moods are grouped; the group's change is scaled by
the tag's weight (0–1) and clamped so back-to-back clips do not sound stitched.

| Group | Moods | Kokoro speed | Clause pause | RVC pitch |
| --- | --- | ---: | ---: | ---: |
| Energetic | excited, joyful, happy, grin, cocky, smug, mischievous, hopeful | ×1.05 | ×0.7 | +1 |
| Reflective | thinking, skeptical, confused, suspicious, serious, worried, nervous, troubled | ×0.95 | ×1.4 | 0 |
| Low | sad, sorrowful, rueful, sleepy, disappointed, cry, sulky | ×0.92 | ×1.4 | −1 |
| Unchanged | every other mood (neutral, soft-smile, tender, angry, surprised, …) | ×1 | ×1 | 0 |

- Speed and clause pause multiply `--kokoro-speed` and `--kokoro-clause-pause`;
  pitch is added to the RVC model's configured pitch, in semitones.
- Hard limits: speed ±8 %, pitch ±2 semitones, and the workers' own ranges
  (speed 0.5–2.0, clause pause 0–0.5 s). Pitch rounds to whole semitones, so
  a light tag such as `[excited:0.4]` changes only speed and pauses.
- Each worker validates the per-sentence fields again; a request without them
  behaves exactly as before.
- With Edge, only the RVC pitch shift applies (Edge's rate stays global).
- Intense moods (angry, scared, shocked, …) stay unchanged until auditioned.

Audition moods directly; `--mood` takes `name` or `name:weight` and repeats:

```bash
.venv/bin/python -m controller.audition_kokoro --mood-prosody \
  --mood soft-smile --mood excited --mood thinking --mood sad \
  --text "Well, I checked the logs, and the alert was a false positive." \
  --output-dir assets/private/speech/kokoro-audition/issue-29-moods
```

Each `results.json` entry records the mood, weight and applied prosody. On the
avatar, add `--mood-prosody` to the bridge command and listen especially at
mood changes in the middle of a sentence, where two clips meet.

## 2c. Punctuation-driven cadence (#84)

Based on listening to Yidhari's English voice actor: she lingers on ellipses,
an exclamation rises with happy moods and falls with negative ones, and dashes
read as a breath, and an exclamation is louder. `--punctuation-cadence` (off by default until auditioned)
turns on all of the following:

| Rule | What happens | Default |
| --- | --- | --- |
| Gap by ending | Trim tail chosen by the clip's last mark: `…`/`...` `--ellipsis-tail`, `!` (incl. `?!`) `--exclaim-tail`, `?` `--question-tail`, `.` `--sentence-tail` | 0.6 / 0.3 / 0.4 / 0.4 s |
| Ellipsis pace | A sentence ending in `…` is spoken ×0.96 | on |
| Exclamation volume | A clip ending in `!` (incl. `?!`) is made louder by `--exclaim-gain` dB (0–6). A soft limiter (≈3 ms look-ahead, 50 ms release) then holds brief peaks at −1 dBFS, so the boost is not lost to the little headroom RVC clips have. An earlier extra ±1 semitone on `!` was too strong when listened to (7 Nov 2026) and was removed; mood pitch still applies | +3 dB |
| Dashes | `—`, `–` and spaced ` - ` become a comma, so Kokoro's clause pause applies; `1–5` becomes "1 to 5" and hyphenated words are kept. A dash at the end of a clip (`So it goes —`) stays as a comma, and a clip ending in `,` `;` `:` keeps a tail equal to `--kokoro-clause-pause` | on |

- Tails range 0–0.8 s. Kokoro leaves about 0.5 s of silence after speech,
  so a longer tail is padded with digital silence instead of being capped.
- Punctuation prosody stacks with `--mood-prosody` (speed multiplies, pitch
  and gain add) inside the same clamps: speed ±8 %, pitch ±2 semitones,
  gain 0–6 dB. The gain is applied to the final WAV after trimming, so lip
  sync is aligned on the louder audio.
- An ellipsis touching the next word (`Wait...what?!`) always splits the
  sentence there, like `Wait... what?!`; this needs no flag. It costs one extra
  clip (a Kokoro → RVC → align round trip) for such sentences.
- When a tail is padded past the clip's own silence, the last 20 ms of audio
  fade out first, so RVC's residual tail never stops abruptly into digital silence.

```bash
.venv/bin/python -m controller.audition_kokoro --mood-prosody --punctuation-cadence \
  --mood excited --mood sad --mood thinking \
  --text "Yay — we did it!" --text "Hmm… I am not sure." --text "Really?" \
  --output-dir assets/private/speech/kokoro-audition/issue-84
```

## 2d. Emphasis (#84 tier 4)

Yidhari's actor leaves a slight pause **before** a stressed word. With
`--emphasis` (Kokoro only, on by default), the LLM is told it may wrap one
word per sentence in single asterisks, like `*really*`, and the voice adds a
short pause before it (`--emphasis-pause`, default 0.12 s, 0–0.3).

- The asterisks are never spoken; `**bold**` and `a * b` are not emphasis.
- Only a **single word** counts: multi-word spans such as the roleplay action
  `*giggles softly*` are not emphasis (they are still read out, as before). A
  one-word action like `*giggles*` cannot be told apart from `*really*`.
- At most three marked words per sentence are used; extra marks are ignored
  rather than failing the sentence. The prompt rule is added only with
  `--tts kokoro`, since Edge never pauses for emphasis.
- The Kokoro worker phonemizes the sentence itself and checks that its words
  line up one-to-one with the text's. Kokoro reports when each phoneme is
  spoken. The worker searches the space before the word for at least 10 ms of
  actual quiet (40 dB below peak amplitude), allowing 5 ms fades on both sides
  of the cut. Space tokens can contain connected speech: if no safe gap exists,
  the worker preserves that speech instead of forcing silence into its onset.
- If the words do not line up (numbers such as `1999` expand to several
  words), the sentence is spoken without the pause; the clip metrics show
  `emphasisPauses`, and `emphasisSkipped` says why none was made (`misaligned`,
  `no-timings`, `first-word`, `not-found` or `no-safe-gap`). With `--punctuation-cadence`, a sentence whose dashes
  change the word count (`1–5` → "1 to 5") also skips the pause.
- The chat log shows the marked word in italics, as Markdown
  ([chat-markdown.md](chat-markdown.md)).
- Stronger stress or loudness on the word itself is research in #83.

```bash
.venv/bin/python -m controller.audition_kokoro --emphasis \
  --text "I *really* like it." --text "That is *so* good, but who knows?" \
  --output-dir assets/private/speech/kokoro-audition/issue-84-emphasis
```

## 2e. Interjection contours (#84 tier 5a)

Yidhari's actor says "Aww" with a **rise, then a fall**; Kokoro always renders
a straight drop of about 3 semitones, whatever the punctuation or spelling.
With `--interjection-contours` (Kokoro only, off by default), `aw`/`aww`/`awww`,
`ooh`/`oooh` and `ohh` get a smooth pitch bump of `--interjection-bend`
semitones (default 8, range ±12) that peaks 40 % of the way through the word.
After listening (7 Nov 2026) "Aww" needed far more lift. Kokoro already rises
about 4 st inside "Aww, …", so the peak is roughly 4 + bend:

| Bend | Peak | Clearly pitched frames | Verdict |
| ---: | ---: | ---: | --- |
| 4 | +7 st | 33/42 | smooth |
| **8** | **+12 st (one octave)** | 32/42 | smooth (default) |
| 12 | +15 st | 23/42 | rise turns breathy/rough |
| 18 | +21 st | 17/42 | voice breaks up (beyond the RVC model's range) |

Two octaves is therefore not offered; ±12 st is the limit.

**Hold (off by default):** with `--interjection-hold SECONDS` (0–1.2) and
`--interjection-contours`, an `aw`/`aww` word is lengthened by repeating whole
pitch periods from the steady middle of the vowel, with short crossfades,
before RVC re-voices it; the pitch bend then covers the longer word. A first
default of 0.8 s (asked for as 0.6–1 s) sounded like "aw-aw-aw" and slower
than the rest of the speech when listened to, while the corrected vowel alone
already lasts about 0.36–0.39 s, so the default is 0 (Kokoro's own length).
Short holds (≤ 0.45 s) repeat few cycles and stutter least.

How it works, without touching Kokoro's model:

1. The Kokoro worker phonemizes the sentence, checks the words line up (as for
   emphasis) and reports each interjection's span from its per-phoneme
   timings, after any emphasis pauses.
2. The bridge sends those spans to the RVC worker as `bend`s.
3. The RVC worker wraps Applio's `Pipeline.get_f0()`: after Applio builds the
   F0 curve (10 ms frames, offset by its 1 s padding), the bump is multiplied
   in and the coarse pitch is rebuilt with Applio's own formula. RVC then
   sings Yidhari's voice along the bent curve.

**Pronunciation fix (always on with Kokoro):** espeak phonemizes `Aww` as
`ɔːwə` ("aw-wuh", heard as "awah") and `Awww` as `ɔːʊwə`. The Kokoro worker
replaces those with one long vowel, `ɔːɔː` (about 0.25 s, no dip in loudness),
before synthesis. Other spellings an LLM likes (`Awwww!`, `Aaww!`, `aWWW!`, `Awwh`)
are first rewritten to `Aww` (keeping its capital), since espeak turns them into
`ɔːʊˌʊwə`, `ɑːwə` or even spells out the letters. A plain `Aw` (`ɔː`, about
0.15 s) is left alone. This is a
Kokoro front-end issue, so retraining the RVC voice would not change it.

**Word lifts:** with `--word-lifts` (Kokoro only, off by default), two kinds
of word get a smaller rise-fall bump of `--word-lift-bend` semitones (default
4, ±12), since they sounded monotonous against the rest of the sentence:

- terms of endearment used to address someone, i.e. followed by punctuation:
  "Thank you, *sweetheart*!", "Hi *honey*, …", "Oh, my *love*." ("I love it"
  and "honey cake" are left alone). These get their own, higher lift of
  `--endearment-bend` semitones (default 9, ±12): at 4 st "sweetheart!" still
  sounded a bit down, and of 4, 6 and 8 st, 8 sounded best (listened 9 Nov
  2026, #83). It was raised to 9 st on 15 Nov 2026 to sound a little higher.
  The bridge and `audition_kokoro.py` use the same default;
- the word right before `!`: "We did *it*!".

- the word right before `?` gets a **rise** instead of a rise-fall: Kokoro
  ends questions on a fall ("Is that so?" drops about 8 st), so it gets
  `--question-rise-bend` semitones (default 9, ±12; raised from 8 after listening
  asked for 10–20 Hz more, about one semitone at her ~230 Hz ending) peaking 70 % of the way
  through the word. Measured on RVC, 4 st peaking at the very end only touched
  the last voiced blip, while 8 st at 70 % turned "so" (202 → 152 Hz) into a
  dip and rise (204 → 192 → 207 → 241 Hz). A question's last word rises even if
  it is an endearment ("Are you okay, *honey*?").

Kokoro's last phoneme often absorbs trailing silence ("so?" is voiced for
0.85–1.05 s but its timing runs to 1.425 s), so word spans are trimmed to the
frames within 30 dB of the word's loudest before any bend or hold; otherwise a
question's rise would land in silence.

Interjections keep their own, larger contour. At most four bends are used
per sentence, interjections first. A bend can carry an optional fourth value,
the position of its peak (0.4 = rise-fall, 1.0 = rise to the end).

The wrapper is installed only if `get_f0` still has the signature it was
written for; otherwise the worker logs it and speaks without bends. A plain
`Oh` is left alone, since it often drops on purpose ("Oh no.").

```bash
.venv/bin/python -m controller.audition_kokoro --interjection-contours \
  --mood tender --text "Aww, that is so sweet." --text "Ooh! Nice." \
  --output-dir assets/private/speech/kokoro-audition/issue-84-contours
```

## 2f. Quotations (#84 tier 5b)

Yidhari's actor sets a quotation apart: a slight pause before it and a
slightly lower voice across it. Quote voice (Kokoro only) is on by default after
listening (8 Nov 2026); `--no-quote-voice` or `--plain-voice` turns it off, a `"…"` or `“…”` span gets an
emphasis pause before its first word and one gentle pitch dip of
`--quote-bend` semitones (default −2, ±12) across all of its words, bent into
the F0 curve like the contours in §2e. Unbalanced quotes are ignored.

**Quotation pace (#83):** the quoted words are also said at their own pace,
`--quote-pace` times the sentence's speed (default 0.8, a little slower; 0.5–1.5;
1 turns it off). Kokoro does this itself with per-token speed (§2h, `paces`), so
the pace multiplies the sentence's pace (mood, punctuation and the global pace,
#92) and the quote is always a little slower than the words around it. It needs
the per-token model; without it the quote is said at the sentence's pace and the
clip reports `paceSkipped: no-model`. Clip metrics report `paced`, the
quotations said at their own pace. Listening (14 Nov 2026): 0.8 was perfect,
chosen over 0.9 and 1.0.

| Line (Kokoro source, soft-smile) | pace 1.0 | 0.9 | 0.8 |
| --- | ---: | ---: | ---: |
| She said "I love it" and smiled. | 2.50 s | 2.55 s | 2.63 s |
| You told me, "Take your time," and I did. | 3.32 s | 3.48 s | 3.62 s |
| He just said “whatever” and left. | 2.65 s | 2.65 s | 2.75 s |

Kokoro rounds each token to whole 25 ms frames, so a one-word quote at 0.9 can
come out unchanged. The second pass costs about +0.4 s of Kokoro time for each
sentence with a quotation (0.40–0.48 s → 0.80–0.95 s).

```bash
.venv/bin/python -m controller.audition_kokoro --quote-voice \
  --text 'She said "I love it" and smiled.' \
  --output-dir assets/private/speech/kokoro-audition/issue-84-quotes
```

## 2g. Dynamic emphasis (#83)

Some words carry meaning in their delivery: a contrastive "**buuut**" said
deeper and drawn out, or a sarcastic "suuure". With `--dynamic-emphasis`
(Kokoro only; on by default since the drawn-out drawls were approved by
listening on 9 Nov 2026; `--no-dynamic-emphasis` or `--plain-voice` turns it off):

- **Drawl (deeper and longer):** a sentence-opening *But / Well / So / Now /
  Okay*; the attitude words *sure, really, right, totally, obviously* when
  the mood is skeptical, suspicious, unimpressed, rueful, annoyed,
  sulky, pout or smug; and `*word*` marks in those moods. The word keeps
  Kokoro's own phonemes and gets a slightly deeper tone, a `--drawl-bend` dip
  (default −2 st, ±12). Kokoro draws its stressed vowel out itself with
  per-token speed (§2h): `--drawl-stretch SECONDS` per sound (0–0.125, default
  0.125; 0 turns it off). The older `--drawl-hold SECONDS` (0–0.45, default 0)
  repeats pitch periods instead, and is only used when the stretch is off.
- **Bright emphasis:** a `*word*` mark in any other mood also gets the word
  lift (`--word-lift-bend`), on top of its pause.

**Word-delivery list:** the families of words are rows of `DELIVERIES` in
`controller/speech.py`, so a new family is a row plus a test, not new code.
Each `Delivery` gives:

| Field | Meaning | Drawl rows |
| --- | --- | --- |
| `family` | name reported in metrics | `drawl` |
| `words` | the words (lower case, without punctuation) | `DRAWL_OPENERS`, `ATTITUDE_WORDS` |
| `moods` | moods it applies in (`None`: any) | any; `SKEPTICAL_MOODS` |
| `opener_only` | only as the sentence's first word | yes; no |
| `before` | only right before one of these words (`None`: anywhere) | `None` |
| `question_bend` | the setting with its own rise when the word ends a question, rising to the end (`None`: the usual question rise wins) | `None` |
| `standalone` | only when said on its own: followed by `?`, `!`, `,`, `…`, `;` or `:`, or an elongated spelling (a sentence-opening "What do you…" is a question word, not surprise) | no |
| `bend` | the `ApplioSettings` field with its semitones | `drawl_bend` |
| `peak` | where the bend peaks (`None`: the default rise-fall) | `None` |
| `stretch` | Kokoro draws its stressed sound out (`--drawl-stretch`) | yes |

The first row that matches a word wins, so the affection rows come before the
drawls: a fond "So cute!" is warm, while "So, what now?" is still a drawl.

| Family | Words | Moods | Delivery |
| --- | --- | --- | --- |
| affection | so, too, right before an affection word ("so cute", "too sweet") | tender, happy, joyful, soft-smile, lovestruck, shy, excited, grin, serene | a higher warm rise-fall (`--affection-intensifier-bend`, default 7 st, ±12), drawn out |
| affection | cute, adorable, sweet, lovely, beautiful, gorgeous, wonderful | the same | warm rise-fall (`--affection-bend`, default 5 st, ±12), drawn out |
| drawl | but, well, so, now, okay (first word) | any | `--drawl-bend` dip (default −2 st), drawn out |
| drawl | sure, really, right, totally, obviously | skeptical moods | `--drawl-bend` dip (default −2 st), drawn out |
| hesitation | hmm, hm, umm, um, uh, er, erm | any | slight dip (`--hesitation-bend`, default −1 st, ±12), drawn out; ending a question, said like "Umm" with a rise to the end (`--hesitation-question-bend`, default 10 st) |
| surprise | what, really, seriously, wow, whoa, said on their own | surprised, shocked, gasp, excited, wtf-dude | rise peaking at 70 % (`--surprise-bend`, default 5 st, ±12), drawn out |

A surprised word that ends a question keeps the question's own rise
(`--question-rise-bend`) and is only drawn out, so "Really?" is not given two
bends. The surprise row is `standalone`, so intensifier "really" ("I'm really
happy!") and relative "what" ("I don't know what to say") are left alone (#123
review). A word gets one bend: a surprise word is taken out of the lifts, even
when it is marked `*Really*` or ends with `!`. Rows other than drawls are
reported as `delivered` in clip metrics, counting each row word that was bent
or drawn out.
**Hums (hesitation):** espeak spells some hums letter by letter: "Mmm" as
`ˌɛmˌɛmˈɛm` ("em-em-em") and "Hm" as `ˌeɪtʃˈɛm` ("aitch-em"). The Kokoro worker
says "Hm" like "Umm" (`ˈʌm`), and mm and mmm as closed-lip m sounds
(`mm`, `mmm`), with or without other voice options, like the "Aww" fix (§2e).
"Hmm" itself is left as espeak says it, except before "?": a questioning hm or
hmm is said like "Umm" (`ˈʌm?`). A word with no vowel draws out its hum
(m or n), so "mmm" is drawn out over its m sounds. Longer spellings ("Hmmmmm")
are shortened to "hmm" first (elongated spellings, §2h). "Mmm" is not a
hesitation row word, because "Mmm, yummy." is pleasure. Hesitation words are in
any mood and can sit mid-sentence ("I, er, forgot.").

A questioning "Hmm?" (a hesitation word that ends a question) gets the row's own
question rise instead of the usual one: `--hesitation-question-bend` (default
10 st, ±12) that keeps rising to the end of the word (peak at 100 %, not the
usual 9 st falling after 70 %). The row field `question_bend` names that
setting; other rows ("Really?") keep the usual question rise.

Listening (14 Nov 2026), in order: spelled `hmm`, the h sounded like "camel"; a
closed-lip `mmm` still sounded off; Kokoro's "Umm" (`ˈʌm`) was tried next; then
espeak's own `həm`, as heard in live speech, turned out to be the hmm sound
already, so it is kept. "Hmm?" with the usual rise did not sound like a
question, hence its higher rise. Then `həm?` with that rise had a "th" sound,
so a questioning hmm is said like "Umm", and 10 st was kept over 12 st. A plain
"Hm" is said like "Umm" as well.
Measured (Kokoro frames of 25 ms): "Hmm, let me think." as `h m m` was 3/4/3,
drawn out to 250 ms of hum; as `mmm` 3/4/5, drawn out to 5/5/5; as `ˈʌm` 3
frames of ʌ and 5 of m. Before "…" or "?" Kokoro already holds the last m for
14–17 frames, so only the shorter sounds are drawn out there.
Measured F0 of "Hmm?" after RVC (thinking mood; first, middle and last fifth of
the voiced part): the usual rise went 228 → 295 → 283 Hz, falling back at the
end; with the row's rise, 10 st gives 267 → 266 → 335 Hz and 12 st gives
267 → 274 → 372 Hz (+5.8 st), still rising at the end. Said like "Umm" at
10 st: 229 → 256 → 336 Hz (+6.6 st), drawn out over its ʌ.
Listening (14 Nov 2026): approved as "perfect": the plain "Hmm", "Hm" and the
rising "Hmm?" said like "Umm" (10 st), with the −1 st dip.

Affection words keep away from the endearments ("sweetie", "precious",
"cutie" keep their own `--endearment-bend` lift in address), and "Aww" keeps its
interjection contour (§2e). "Sooo cute" is spoken as "so cute" (§2h, elongated spellings) and both
words are drawn out. A plain "so" ("I am so tired", "so you could rest") is left
alone. Listening (14 Nov 2026): 5 st was chosen over 3 st, and the fond "sooo"
sounded more genuine a little higher, so the intensifier sits 2 st above the word.
Listening (9 Nov 2026): "whaaat" and "wooow" sounded great; "really" sounded
like "reality" until only its stressed vowel was stretched (§2h).

**Stress-mark check (#83 scope 3):** on ordinary words, Kokoro's marks change
length, not loudness:

| Word | Phonemes | Length | Loudness |
| --- | --- | ---: | ---: |
| really | `ɹˈiəli` → `ɹˈˈiəli` | 1.33× | −0.6 dB |
| really | `ɹˈiəli` → `ɹˈiːːəli` | 1.22× | −0.4 dB |
| but | `bˌʌt` → `bˈʌt` | 1.50× | +0.5 dB |
| but | `bˌʌt` → `bˈʌːːt` | 2.25× (0.225 s) | ±0 dB |

Lengthening by marks changes the vowel, though: listening heard `bˈʌːːt` as
"boot", and a spectrum comparison agreed. The smoothed spectrum of the held
vowel's middle was compared with a real "but" (`bˌʌt`) and "boot" (`buːt`):

| Variant | Length | Like "but" | Like "boot" |
| --- | ---: | ---: | ---: |
| `bˈʌːːt` | 0.25 s | 0.80 | **0.84** |
| `bˈʌt` | 0.15 s | 0.80 | 0.81 |
| `bˈʌt` + hold 0.30 s | 0.30 s | **0.85** | 0.81 |

Holding Kokoro's own vowel looked better on that measure, but listening still
heard "boot", and one take broke up: the steady part of "but" is only about
20 ms, so reaching 0.3 s repeats it many times, which RVC turns buzzy. So a
natural "buuut" needs Kokoro itself to say the vowel longer, i.e. per-token
speed in the ONNX model (#83 scope 2, §2h), which drawls now use. Loudness
stays with the exclamation gain.

## 2h. Per-token speed (#83 scope 2)

**Verdict (spike, 8 Nov 2026): feasible without re-exporting the model.**
Kokoro can say one sound longer by itself, so a drawl no longer has to repeat
pitch periods (§2g). Drawls use it; other words follow in small batches.

### How speed works inside the model

`speed` has exactly one consumer in the v1.0 graph (opset 17, 4543 nodes):

```text
duration = Squeeze(Cast(Clip(Round(ReduceSum(Sigmoid(duration_proj)) / speed), min=1)))
```

`duration` is the model's second output: whole frames per token, including the
padding token at each end. One frame is 600 samples (**25 ms** at 24 kHz). The
`Div` broadcasts, but ONNX Runtime refuses a vector because the input is
declared as `[1]` (`Got: 28 Expected: 1`). Changing that declared shape
to a dynamic `[n]` is the only change needed:

```python
# Needs the onnx package (setup only, not at synthesis time).
import onnx

model = onnx.load('models/kokoro/kokoro-v1.0.onnx')
speed = next(i for i in model.graph.input if i.name == 'speed')
dim = speed.type.tensor_type.shape.dim[0]
dim.ClearField('dim_value')
dim.dim_param = 'speed_len'
onnx.save(model, 'models/kokoro/kokoro-v1.0-pertoken.onnx')
```

The patched model then takes one speed for every entry of `input_ids` (the
padding tokens included, so phoneme token `i` is speed index `i + 1`):

```python
speed = np.ones(input_ids.shape[1], np.float32)
speed[3] = 0.2  # bˌʌt: index 3 is ʌ (0 = padding, 1 = b, 2 = ˌ)
waveform, duration = session.run(None, {'input_ids': input_ids, 'style': style, 'speed': speed})
```

### Measurements

"But I really did try." (`bˌʌt aɪ ɹˈiəli dˈɪd tɹˈaɪ.`), voice
`af_heart:0.7,af_bella:0.3`, Kokoro only (no RVC), CPU:

| Clip | Speed | `ʌ` frames | Clip length | Listening |
| --- | --- | ---: | ---: | --- |
| baseline | 1.0 everywhere | 1 (25 ms) | 1.925 s | ✅ |
| vowel ×0.33 | `ʌ` only | 3 (75 ms) | 1.975 s | ✅ |
| vowel ×0.2 | `ʌ` only | 5 (125 ms) | 2.025 s | ✅ |
| vowel ×0.125 | `ʌ` only | 8 (200 ms) | 2.100 s | ❌ a bit broken |
| word ×0.5 | `b ˌ ʌ t` | 2 each (200 ms word) | 2.025 s | ✅ |

- Only the chosen tokens change. Every other token keeps its frame count.
- The patched model with a scalar speed gives the same durations as the stock
  model, and an all-ones vector gives the same durations as a scalar.
- The decoder is **not deterministic**: it uses `RandomNormalLike` and
  `RandomUniformLike`, so two identical runs differ (max sample difference
  about 0.04). Tests must compare `duration`, not waveforms.
- About 0.24–0.31 s per call, the same as a scalar speed.
- Lesson from listening: up to about **5 frames on one vowel** sounds natural.
  For a longer drawl, spread the slowdown over the whole word (word ×0.5
  reached 200 ms and sounded fine) instead of slowing one token further.

Crossfaded clip splits, the other option in #83, are not needed.

### Drawl auditions (Kokoro → RVC, with the −2 st drawl dip)

Listened on 8 Nov 2026. "But I really did try.", frames for `b ˌ ʌ t`:

| Clip | Frames | Word | Listening |
| --- | --- | ---: | --- |
| plain | 1 1 1 1 | 100 ms | ✅ |
| buut: vowel ×0.2 | 1 1 5 1 | 200 ms | ✅ |
| buuut: vowel ×0.2, the rest ×0.5 | 2 2 5 2 | 275 ms | ✅ |
| buuuut: stress mark and vowel | 1 4 5 1 | 275 ms | ✅ |
| buuuuut: whole word ×0.25 | 4 4 4 4 | 400 ms | ✅ |
| buuuuut: vowel written twice (`bˌʌʌt`) | 1 1 5 5 1 | 325 ms | not judged |

Other words, with a target length per sound (pass 1 reads Kokoro's frames, pass 2
sets speed = frames ÷ target; rounding can miss by one frame). Most sounded good:

| Word | Stretched | Word length |
| --- | --- | ---: |
| suuure (−2 st) | `ʊ ɹ` | 175 → 325 ms |
| wellll (−2 st) | `ɛ l` | 200 → 325 ms |
| sooo | `o ʊ` | 125 → 275 ms |
| reeeally | first `i` | 450 → 500 ms (small) |
| nooo | `o ʊ` | 225 → 325 ms |
| hmmm | `m` (espeak says `həm`) | 300 → 325 ms (small) |

Sounds that stop the air (t, b, d, k, p) cannot be drawn out, and a diphthong
needs both halves slowed.

### How the worker uses it

1. **Model setup:** `python3 -m controller.setup_kokoro` also writes
   `models/kokoro/kokoro-v1.0-pertoken.onnx` (another ~325 MB) from the checked
   download, after checking that `speed` only feeds the duration `Div`. The
   `onnx` package in `.venv-kokoro` is only used for this. The worker loads the
   per-token model when it is there; with a single speed it gives the same
   durations as the stock model.
2. **Request field** `stretch: [[word index, seconds], …]` (at most 4 words,
   seconds 0–0.125 per sound). `stretch_sounds()` picks the stressed vowel (both
   halves of a real diphthong such as `oʊ`, `aɪ`, `eɪ`, `aʊ`, `ɔɪ`, and any `ː`)
   and a consonant you can hold (l, m, n, r, s, sh…) only when it ends the word
   ("wellll", "suuure"). Listening heard "really" drawn out over `i`, `ə` and
   `l` as "reality" (9 Nov 2026): the `l` starts the next syllable, so only the
   `i` is stretched now.
3. **Two passes:** the sentence is synthesised once as usual. Kokoro's frames
   for those sounds give each one a speed of frames ÷ target, so it reaches
   the target and no more than 5 frames, and is never sped up. The target is
   divided by the sentence speed, so a faster pace (#92) gives a shorter drawl.
   Then it is synthesised again with one speed per token, batch by batch. Only
   sentences with a stretch pay for the second pass, which roughly doubles
   Kokoro's time for them (measured +0.26 to +0.49 s on 2–8 word sentences).
   It works across clause batches ("Sure, that works.", "I said it, but
   nobody listened, sadly.").
4. **Results:** `stretched` counts the words drawn out. `stretchSkipped` says
   why none were: `no-model` (setup has not made the per-token model),
   `misaligned`, or `nothing-to-stretch`. `wordSpans` come from the second
   pass, so the drawl dip follows the longer word.
5. **Drawls** send `stretch` with `--drawl-stretch` (default 0.125 s) instead of
   `--drawl-hold`. `--drawl-stretch 0` falls back to the old hold settings.
6. **Request field** `paces: [[first word, last word, factor], …]` (at most 4
   ranges, factor 0.5–1.5) gives every token of those words, and the spaces
   between them, that speed factor. Quotations send it (§2f). It shares the
   stretch's second pass, and a sound that is also stretched keeps its stretch
   factor, because multiplying both could draw it out past 5 frames. Results:
   `paced` counts the ranges paced; `paceSkipped` is `no-model` or `misaligned`.

```bash
.venv/bin/python -m controller.audition_kokoro --dynamic-emphasis --mood skeptical \
  --text "But I really did try." --text "Sure, that works." \
  --output-dir assets/private/speech/kokoro-audition/issue-83-stretch
```

### Elongated spellings

An LLM writes drawn-out words as spellings ("whaaat", "sooo", "suuure"), and
espeak reads them letter by letter, so listening heard "whaaat" as "whyat"
(9 Nov 2026):

| Written | espeak | Heard |
| --- | --- | --- |
| whaaat | `wˈæææt` | "whyat" |
| sooo | `sˈuːoʊ` | "soo-oh" |
| suuure | `sˈuːjʊɹ` | "soo-yur" |
| wellll | `wˈɛləl` | "wel-ul" |

With `--tts kokoro`, `unstretch_spellings()` turns an elongated spelling back
into the real word, before phonemes and lip sync. Each repeated-letter run is
tried as 1, 2 or 3 letters (at most four runs), and the longest candidate found
in a lexicon wins:

- **The lexicon** is the system word list (`/usr/share/dict/words`, from
  Debian/Ubuntu's `wamerican`) plus a few spoken words it lacks (`hmm`, `mmm`,
  `shh`, `umm`, `yay`…). Without that file, a small built-in list is used.
- **Results:** sorrrry → sorry, reallly → really, whaaatt → what, coooool →
  cool (not "col"), tooo → too, hmmmm → hmm, mmmm → mmm, SOooo → So.
- **Two-letter runs** are only shortened when the word as written is not a word
  (soo → so, whaat → what), so "too", "see" and "good" stay as they are.
- **Left alone:** a candidate needs a vowel unless it is one of those spoken
  words, so "brrr" and "grrr" keep their spelling ("pssst" becomes "psst").
  Tokens with `.`, `/` or `@` (addresses, handles) and interjections
  ("Awww", "Ooh", "ohhh", §2e) are left alone too.

Case, punctuation and the word count are kept. With dynamic emphasis on, the
word is then drawn out by Kokoro like a drawl, but without the drawl's dip.
Three or more letters get the full `--drawl-stretch`, and two letters get 60 %
of it (whaat 75 ms, whaaat 125 ms). The stretch cannot grow past that, because
125 ms is the most one sound may take (§2h). With `--no-dynamic-emphasis` the
real word is spoken at its normal length. When a line has more than four
drawn-out words, drawls come first. Edge reads the spellings itself, so they
are left alone.
Listening (9 Nov 2026): the elongated words sounded very good.

Done: the word-delivery list with surprise "whaaat?", affection "sooo cute"
and hesitation "hmmm" (§2g). Next: a quotation pace (§2f).

## 2i. Pronunciation table (#188)

Some whole words come out of espeak wrong. `PRONUNCIATIONS` in
`controller/kokoro_worker.py` maps a lower-case word to the phonemes chosen by
listening. The worker swaps them in, keeping the word's punctuation and quotes,
whenever the phoneme words line up with the text, with or without other voice
options (like the "Aww" and hum fixes, §2e and §2g). Entries are American, so
British voices (`b…`) keep espeak's own phonemes.

| Word | espeak | Heard | Now |
| --- | --- | --- | --- |
| comparison(s) | `kəmpˈæɹɪsən` | r cut short ("cat" vowel; Kokoro gives `æ` and `ɹ` 2 frames each) | `kəmpˈɛɹːɪsən` |

Listening (15 Nov 2026): of `kəmpˈæɹɪsən`, `kəmpˈɛɹɪsən`, `kəmpˈɛɹəsən`,
`kəmpˈæɹːɪsən` and `kəmpˈɛɹːɪsən`, the last ("care" vowel and a length mark)
was just right. Clips: `assets/private/speech/comparison/`. Other `æɹ` words
("carry", "marry", "garrison", "parish") have the same short r and are left
for listening.

### Heteronyms (#313)

Some words are spelled the same but said two ways, so one fixed entry cannot
fix them. `HETERONYMS`, next to `PRONUNCIATIONS`, maps such a word to its
readings and a small rule that picks one from the neighbouring words in the
same clause. espeak-ng guesses too: it says the verb "live" right after a
pronoun ("I live in Sydney") but as `laɪv` after a plain noun, as an
imperative and in set phrases.

| Word | Reading | Picked when |
| --- | --- | --- |
| live / lives | `lɪv(z)` (verb) | after a subject pronoun, or a noun subject when a word such as *longer*, *there*, *on*, *in* follows; after *to*, *let's* and helper verbs (*can*, *will*, *do*, *don't* …); after *who*, *that*, *where*, *only*; *Live* opening a clause before *your*, *a*, *and*, *it*, *the*, *with*; the set phrases *long live* (opening the clause) and *live and let live* |
| live / lives | `laɪv(z)` (adjective) | after *go*/*going*/*went*, *is*/*are*/*be*/*'m*/*'re*/*'s* (not *let's*), *a*/*an*/*the*; in a clause opening with *is*/*are* ("Are you live?"), unless *where*, *who*, *that* or *which* comes first ("Is this where you live?") |

Adverbs such as *still*, *just*, *always*, *never* come before both readings, so
the rule looks at the word before them ("The stream is still live", "Cats still
live longer"). An object pronoun (*me*, *us*, *him*, *them*, *it*) is not a
subject: in "Catch us live on Twitch" the word is the adverb, so espeak's `laɪv`
stays (PR #320 review).

When no rule applies (for example "Cats live.", "Live music", "Nine lives") the
worker keeps espeak's guess, so what was right stays right. "Lives" opening a
sentence is the plural noun and is never treated as an imperative. Only
espeak's own `lɪv`/`laɪv` spellings are swapped, keeping its stress mark and the
punctuation around the word, and only when the phoneme words line up with the
text (espeak sometimes runs words together, such as "in the" → `ɪnðə`). The
vowels are the same in American and British English, so the rule applies to
both. Further heteronyms (*read*, *lead*, *wind*, *tear*) are new table entries
with their own rule.

## 3. Test on the avatar

Run these commands in separate terminals:

```bash
.venv/bin/python renderer/serve.py
```

```bash
.venv/bin/python -m controller.bridge --mode demo --speech \
  --tts kokoro --kokoro-threads 2 --rvc-threads 4
```

Open [http://127.0.0.1:8770/renderer/](http://127.0.0.1:8770/renderer/) and click **Start default response**.
Demo mode speaks the fixed demo text; chat input does not invoke an LLM in this
mode. Use this to check audio, lip sync and expression changes first.
The renderer still loads its existing Three.js CDN resources; local speech
does not make the entire renderer offline-capable.

To test alongside your LLM, stop the demo bridge with Ctrl+C, start your usual
llama-server, then run:

```bash
.venv/bin/python -m controller.bridge --mode llm --speech \
  --tts kokoro --kokoro-voice af_heart:0.7,af_bella:0.3 --kokoro-speed 1.0 \
  --kokoro-threads 2 --rvc-threads 4
```

The default LLM endpoint is `http://127.0.0.1:8080`; use `--llama-url` for a
different endpoint. Chat normally after the bridge reconnects. LLM reasoning
remains enabled. To compare Edge, stop this bridge and rerun it with `--tts edge`.
Only one bridge should listen on port 8765 at a time. Ctrl+C stops each service
and the bridge closes both speech workers. No background system service is installed.

## Initial measurements — 22 October 2026

Host: Ryzen AI MAX+ 395, 16 cores/32 threads, approximately 128 GB RAM.
Kokoro 0.6.1, ONNX Runtime 1.31.0, float32 v1.0 model, CPU, `af_heart`, speed 1.0,
2 Kokoro threads; RVC used 4 threads and the existing `75e_21450s` checkpoint.

| Test                      | Kokoro synthesis | Audio duration | Other stages                                         |
| ------------------------- | ---------------- | -------------- | ---------------------------------------------------- |
| Standalone greeting       | 0.946 s          | 5.645 s source | Model load 0.605 s; RTF 0.168                        |
| First converted sentence  | 0.450 s          | 2.510 s final  | RVC 1.83 s; align 0.567 s; total preparation 2.963 s |
| Second converted sentence | 0.450 s          | 2.440 s final  | RVC 1.36 s; align 0.512 s; total preparation 2.355 s |

These are individual smoke-test measurements, without a concurrent LLM workload,
not a benchmark or a guarantee of gap-free playback. The first converted clip
still takes longer to prepare than its playback duration. Pipeline overlap can
help later clips, but must be measured. RVC startup was 1.32 s plus 4.19 s warm-up;
Kokoro startup was 0.541 s plus 0.300 s warm-up, paid once per worker lifetime.

Kokoro sources were 24 kHz mono PCM WAV. Source/final untrimmed durations differed
by about 15–20 ms in these two tests. Final audio was trimmed and aligned;
visual lip-sync quality and preservation of soft endings need your listening check.

## Concurrency, limits and troubleshooting

- One Kokoro synthesis runs at a time, overlapping the serial RVC worker. The
  bridge keeps its existing three-segment in-flight limit and ordered playback.
- Cancelled runs skip queued synthesis. An active inference may finish before
  shutdown or cancellation takes effect. Interactive stop/pause remains the
  existing separate roadmap work.
- Kokoro has its own CPU thread limit; try 2 versus 4 while comparing LLM
  tokens/second, first-audio delay and playback gaps. RVC has a separate limit.
- The existing source-based trim threshold was designed around Edge. Check
  quiet consonants before treating the Kokoro output as production-ready.
- Worker diagnostics: `assets/private/speech/kokoro-worker.log` and
  `assets/private/speech/applio-worker.log`. Bridge output contains stage timings.
- Missing models/environment: rerun setup. An unknown voice or missing source
  produces an error; it does not trigger an online fallback.
- No retraining, Piper comparison or LLM-load tuning is included in this test
  branch. RVC itself can run on the AMD GPU via `--applio-dir ../Applio-rocm`
  (verified 2026-10-23; see [the bridge guide](./running-the-bridge.md) and
  `docs/architecture-v2.md`). Prosody work (intonation, cadence, inflection)
  is tracked in #29; cadence controls and voice blending are in section 2a.

Validation commands:

```bash
.venv/bin/python -m unittest discover -s tests -v
uvx ruff check
npm ci --ignore-scripts
node --test tests/renderer/*.test.mjs
```
