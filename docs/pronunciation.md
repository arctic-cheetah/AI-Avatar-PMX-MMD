# 🗣️ How Yidhari corrects a word's sound

Sometimes Yidhari says a word wrong: "Idhari" came out as "Eid Hari". This page
shows where that goes wrong and how it is fixed. Listening results and
measurements are in [testing-kokoro.md §2i](testing-kokoro.md#2i-pronunciation-table-188).

## The big idea

Kokoro, the voice model, never sees spelling. A program called **espeak** first
turns the text into **phonemes**: symbols that each stand for one sound. If a
phoneme is wrong, the voice says it wrong. So we correct the phonemes, on their
way from espeak to Kokoro. No model is retrained, and the chat still shows the
normal spelling.

```mermaid
flowchart LR
    A["Text<br/>Hi, I'm Idhari."] --> B["espeak<br/>guesses the sounds"]
    B -->|"aɪdhˈɑːɹɹi"| C["Correction<br/>respell_phonemes()"]
    C -->|"iːdhˈɑːɹɹi"| D["Kokoro<br/>makes the speech"]
    D --> E["RVC<br/>gives it Yidhari's voice"]
    E --> F["You hear<br/>eedhari"]
    style C fill:#7b4fa3,color:#fff
```

## Reading the symbols

Only the first sound of "Idhari" had to change:

| | first sound | d | h | stressed vowel | r | last vowel |
| --- | --- | --- | --- | --- | --- | --- |
| espeak | **`aɪ`** ("eye") | `d` | `h` | `ˈɑː` ("ah") | `ɹɹ` | `i` ("ee") |
| corrected | **`iː`** ("ee") | `d` | `h` | `ˈɑː` | `ɹɹ` | `i` |

- `ˈ` comes before the stressed vowel: id-**HAR**-i.
- `ː` makes the sound before it longer.
- `ɹ` is the English r.

## Two kinds of mistake

| | The word is always wrong | The word has two sounds |
| --- | --- | --- |
| Example | "Idhari", "comparison", "read-only" | "live" (*liv* or *lyve*), "read" (*reed* or *red*) |
| What it needs | One fixed answer | A rule that looks at the other words |
| Where | `PRONUNCIATIONS` | `HETERONYMS` |

Each word takes this path:

```mermaid
flowchart TD
    W["Next word"] --> H{"Two sounds?<br/>HETERONYMS"}
    H -->|yes| R{"Does its rule<br/>find clear clues?"}
    R -->|yes| S["Use that sound"]
    R -->|"no, unsure"| K["Keep espeak's sound"]
    H -->|no| T{"In the table?<br/>PRONUNCIATIONS"}
    T -->|yes| U["Use the sound<br/>chosen by ear"]
    T -->|no| K
```

When a rule is unsure it changes nothing, so words that were right stay right.
("Aww" and hums such as "Hmm" have fixes of their own in the same function.)

## Finding the right word

**Usually, count along.** The text and the phonemes have the same number of
words, so word 3 in one is word 3 in the other:

```text
word          1       2      3
text          Hi,     I'm    Idhari.
espeak        hˈaɪ,   aɪm    aɪdhˈɑːɹɹi.
corrected     hˈaɪ,   aɪm    iːdhˈɑːɹɹi.      the full stop is kept
```

**Sometimes espeak glues words together**, and counting breaks:

```text
text          Idhari        is    in   the   chat.      5 words
espeak        aɪdhˈɑːɹɹi    ɪz    ɪnðə       tʃˈæt.     4 words
```

Then we look for the sound instead of the position:

```mermaid
flowchart TD
    Q{"Same number<br/>of words?"} -->|yes| P["Match by position"]
    Q -->|"no, some are glued"| X["Table word:<br/>find espeak's exact wrong sound"]
    Q -->|"no, some are glued"| Y["Two-sound word:<br/>find its possible sounds, in order"]
    X --> Z["Swap only those"]
    Y --> C{"As many sounds<br/>as words?"}
    C -->|yes| Z
    C -->|no| N["Leave them alone"]
```

This is why every table entry stores two readings, the wrong one to look for and
the right one to say:

```python
'idhari': Pronunciation('aɪdhˈɑːɹɹi', 'iːdhˈɑːɹɹi'),
```

## Example: "read"

espeak says *red* after "have" or "was", but *reed* for a plain "I read". The
rule changes it to *red* only when the sentence shows it is the past:

| Sentence | Clue | Said |
| --- | --- | --- |
| I read the sentence and it **was** funny. | another past word | red |
| I read it **yesterday**. | a past time | red |
| **She** read the log. | the present would be "she reads" | red |
| I read **every** day. | a habit | reed |
| **Did** she read the log? | a helper word comes first | reed |
| I read it, and I agree. | none: it could be either | reed (espeak's guess) |

## Fixing another word

```mermaid
flowchart LR
    A["👂 Hear it<br/>sound wrong"] --> B["🔎 Print<br/>its phonemes"]
    B --> C["🎧 Make clips of<br/>a few candidates"]
    C --> D["💜 Pick by ear"]
    D --> E["🧪 Add a<br/>failing test"]
    E --> F["🛠️ Add the entry<br/>or rule"]
    F --> G["📝 Record<br/>the verdict"]
```

Print what espeak says:

```bash
.venv-kokoro/bin/python -c "from kokoro_onnx.tokenizer import Tokenizer; print(Tokenizer().phonemize('Hi, I am Idhari.', 'en-us'))"
```

If the phonemes look right but the word still sounds wrong, the cause is later,
in Kokoro or RVC, and this correction cannot fix it.

## Limits

- Table entries are for American voices (`a…`). The two-sound rules work for
  British voices too.
- A word joined to another by a hyphen or slash ("Yidhari/Idhari") is not matched.
- The rules look for a few clear clues. They do not understand the sentence.

## Where it lives

| Part | Place |
| --- | --- |
| Tables, rules, `respell_phonemes()` | `controller/kokoro_worker.py` |
| Tests, some with real espeak | `tests/test_pronunciation_table.py` |
| Listening verdicts | [testing-kokoro.md §2i](testing-kokoro.md#2i-pronunciation-table-188) |
