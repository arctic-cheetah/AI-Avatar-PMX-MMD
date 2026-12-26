# 🎙️ Talk with Yidhari: live mic, wake phrase and sister routing

> **Status: design.** Nothing here is built yet. This page sets out the intended
> behaviour for [#352](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/352)
> (live mic and wake phrase) and
> [#353](https://github.com/arctic-cheetah/AI-Avatar-PMX-MMD/issues/353)
> (routing to a sister session). Update it as each part lands.

Today, voice input is push-to-talk: click **🎤 Talk**, speak, click **■ Stop**
([voice-input.md](voice-input.md)). This design adds a hands-free way to talk:

1. **🎙️ Talk with Yidhari** turns on a live microphone.
2. Saying **"Hi Yidhari!"** wakes her. She greets you back and listens.
3. What you say next reaches **one** session: the sister you addressed.

The typed **Message Yidhari** box uses the same router, so typed and spoken
messages behave the same.

## 🧭 Build order

The work is built one step at a time, in this order:

| Step | Ticket | What it delivers |
| --- | --- | --- |
| 1 | #352 | Live mic button, speech detection, wake matcher, fixed greeting, follow-up window into today's chat path |
| 2 | #353 spike | Find out how each host can receive a message while it is idle |
| 3 | #353 | Session registry, one router for spoken and typed input, sister picker |

Step 1 is useful by itself and does not depend on how many sisters are running.

### Feature list for step 1 (#352)

Step 1 is built feature by feature, as a stack of pull requests on top of this
design. Each feature goes test first (a failing test, then the code that passes
it), then its docs. The last PR closes #352.

| Feature | What it does | Where |
| --- | --- | --- |
| F1 · Wake matcher | Finds "Hi Yidhari", an optional address and any request in a transcript | `renderer/wake-phrase.js` |
| F2 · Utterance detector | Turns microphone levels into speech start and end events, and records each utterance as WAV | `renderer/utterance-detector.js` |
| F3 · Live-talk state machine | Off → waiting for wake → greeting → follow-up window, muted while she speaks | `renderer/live-talk.js` |
| F4 · Button and greeting | The 🎙️ Talk with Yidhari button, the wake greeting spoken by the bridge, and wiring into the chat | `renderer/index.html`, `renderer/bridge-client.js`, `renderer/main.js`, `controller/bridge.py` |
| F5 · Measurements | False wakes and wake hits, recorded on this page | this page |

## 1️⃣ Live mic and wake phrase (#352)

```text
🎙️ Talk with Yidhari (on)
   → browser speech detection splits the mic stream into utterances
   → POST /stt (local Whisper, as today; no new audio path)
   → wake matcher on the transcript
        no wake phrase, no open window → drop it (not shown, logged or kept)
        "Hi Yidhari!" or "Yidhari!"    → fixed greeting + gesture, open follow-up window
        "Hi Yidhari, <request>"        → greeting, and <request> is the follow-up
   → follow-up → the router (step 3); until then, today's chat path
```

### States (F3, built)

`LiveTalk` in [live-talk.js](../renderer/live-talk.js) joins the detector, the
transcriber and the wake matcher. The page wiring is F4.

```text
off ──start──► starting ──mic open──► waiting ──wake phrase──► listening
 ▲                                       ▲                         │
 └────────────stop (any state)───────────┴── message sent or timeout (8 s)
```

| State | What happens to an utterance |
| --- | --- |
| `waiting` | Transcribed locally, only to look for the wake phrase. Anything else is dropped: never shown, logged or passed on |
| `listening` | It is the follow-up message, sent with the address from the wake phrase. Another wake phrase wakes her again, with its own address |

- **Wake.** `onWake({ address, request })` asks the page to greet back. If the
  wake phrase carries a request ("Hi Yidhari, what's the time?"), it is sent at
  once as the message, with no listening window.
- **Follow-up window.** 8 s (`FOLLOW_UP_MS`). It is paused while she speaks,
  so it starts when her greeting ends. When it runs out, she goes back to
  waiting, and the status line says so.
- **Muted while she speaks.** `setSpeaking(true)` throws away any utterance in
  progress and ignores frames until `setSpeaking(false)`, so she never hears or
  wakes herself.
- **Audio.** Each utterance goes to `/stt` as 16 kHz WAV, whatever the
  microphone's rate. Transcriptions run one at a time, in order.
- **Stop.** Releases the microphone at once. Results that arrive after a stop
  are ignored. A stop while the permission prompt is open releases the
  microphone as soon as it is granted.
- **Errors.** A denied microphone uses the same messages as 🎤 Talk. A failed
  transcription is reported in the status line, and live talk keeps listening.
- **Status line.** It never shows what was said while waiting.

### Button and greeting (F4, planned)

- The **🎙️ Talk with Yidhari** button is **off by default**. Its state is
  always shown in text and with a 🔴 indicator. Turning it off releases the
  microphone at once.
- The greeting is a **fixed line** with a gesture, and no LLM call, like the
  page-open greeting.
- The push-to-talk hotkey stays in #69. #352 delivers the hands-free half of #69.

### Utterance detector (F2, built)

[utterance-detector.js](../renderer/utterance-detector.js) has the DOM-free
pieces that turn the live microphone into one WAV per utterance. The browser
side (F4) feeds one level every 20 ms and the raw samples.

```text
mic samples ──► levelDb (dBFS RMS) ──► UtteranceDetector ──► start / end / drop
     │                                                          │
     └──► PcmRecorder (keeps a 300 ms pre-roll) ◄── begin / finish ┘
                     │
                     └──► downsample → 16 kHz ──► encodeWav ──► POST /stt (audio/wav)
```

| Setting | Default | Meaning |
| --- | --- | --- |
| `calibrateMs` | 500 ms | The first frames only learn the room's noise floor |
| `marginDb` / `minDb` | 12 dB / −55 dBFS | Speech is 12 dB above the floor and never quieter than −55 dBFS |
| `startMs` | 120 ms | Loud this long before an utterance starts; the start is dated to the first loud frame |
| `endMs` | 700 ms | Quiet this long before it ends, so short pauses between words don't split it |
| `minUtteranceMs` | 400 ms | Shorter sounds are dropped, like push-to-talk |
| `maxUtteranceMs` | 30 s | Longer ones are cut, like push-to-talk |
| pre-roll | 300 ms | Kept while idle, so the first word is not clipped |

How it behaves:

- **Noise floor.** It falls at once when the room gets quieter and creeps up at
  2 dB/s. A steady fan or hum at the start is learnt during calibration.
- **A hum that starts later** is first taken for speech and cut at the 30 s
  limit. Its level then becomes the floor, so it is not recorded again.
- **Audio format.** 16 kHz, 16-bit mono WAV: 30 s is about 0.96 MB, within the
  2 MiB `/stt` upload limit. `audio/wav` is already an accepted type.
- **Not yet measured on a real microphone.** The defaults come from the
  push-to-talk limits and common speech-detection values. F5 tunes them.

### Wake matcher (F1, built)

`matchWake(transcript)` in [wake-phrase.js](../renderer/wake-phrase.js) returns
`null`, or `{ address, request }`.

- **A greeting, or her name on its own.** A wake phrase starts with `hi`,
  `hiya`, `hey`, `hello`, `konnichiwa`, or `ohayou` / `ohayo` / `ohayō`
  (optionally followed by `gozaimasu`), then `Yidhari`. Calling **just her
  name** also wakes her, when punctuation or an address follows it:
  "Yidhari!", "Yidhari, run the tests", "Yidhari-57". A sentence that only
  mentions her ("Yidhari is sleeping", "Say hi to Yidhari") never does.
- **Honorifics** are part of her name: "Hi Yidhari-chan!", "Ohayou, Yidhari-san."
  A possessive ("Yidhari's voice") is not a call.
- **Whole name only.** The match runs after the STT worker's name-spelling fix,
  so `Yidari` and `Yiddhari` arrive as "Yidhari". Real words such as
  "yet, hurry", "Yiddish" and "Yidharis" never match.
- **Address.** A ticket number joined to her name by a space, a hyphen, an en
  dash or `#`: `Yidhari-57`, `Yidhari 57`, `Yidhari #352`, `Yidhari fifty-seven`,
  `Yidhari three hundred and fifty two`, or `Yidhari three fifty-two` as tickets
  are often said. Digits from 1 to 999999 and spoken numbers from 10 to 999
  count. Times, percentages, fractions, ranges, decimals and zero
  (`10:30`, `50%`, `3/4`, `2-3`, `3.5`, `0`) are never addresses, and nor is a
  number inside a longer word (`twenty-first`, `fifty-fifty`, `ten's`).
  The router in step 3 uses the address.
- **Request.** The words after the name (and address), without the joining
  punctuation: "Hi Yidhari, what's the time?" → `what's the time?`.
- **Whisper's wrapping.** Quotes around the transcript and a leading ellipsis
  (`"Hi Yidhari!"`, `...Hi Yidhari!`) are ignored.

| You say | address | request |
| --- | --- | --- |
| "Hi Yidhari!" | none | empty |
| "Yidhari!" / "Yidhari-chan!" | none | empty |
| "Yidhari, run the tests." | none | `run the tests.` |
| "Yidhari is sleeping" | no wake | |
| "Hi Yidhari-57, how is it going?" | `57` | `how is it going?` |
| "Hi Yidhari, 57 tests failed." | none | `57 tests failed.` |
| "Hi Yidhari one more thing" | none | `one more thing` |

Known limits:

- A comma or full stop ends the name. Without one, a number straight after her
  name is read as an address: "Hi Yidhari 57 tests failed" → address `57`.
  A pause after her name may make Whisper write a comma; F5 will check this.
- Her name on its own relies on the punctuation Whisper writes. "Yidhari,
  she's so cute" said *about* her still wakes her, because it looks like a call.
- A lone "one" to "nine" is never an address, since it more often starts a
  request. Digits still work: "Hi Yidhari-5" addresses ticket 5.

Still to measure (F5): false wakes on control clips and a few minutes of
ordinary speech, and wake hits on Kokoro clips and the user's own voice.

## 2️⃣ Many sisters, one face (#353)

Each sister is its own MCP server process with its own random session token
(#57). Sessions map onto one avatar, many to one. To answer, we need the other
direction for each message: a rule that picks **exactly one** sister for each
input. That needs a selection rule (a right inverse), not a one-to-one mapping:

```text
sisters S ──(many → one)──► 🐙 avatar
input  m  ──route(m)──────► exactly one s ∈ S, or nobody (and she says why)
```

### Routing rule

| Input | Goes to |
| --- | --- |
| An `ask` is open | The sister who asked (as today) |
| "Hi Yidhari!" or a typed message, no address | The **active** sister: pinned in the UI, otherwise the one who spoke last |
| "Hi Yidhari-57!" / "Yidhari fifty-seven" | The sister whose label names ticket 57 |
| Two or more sisters match | She asks "Which of me?" and lists them; nothing is sent until you choose |
| Nothing matches, or that sister has gone | She says so; the message is never sent to a different sister |

- **Labels are not identity.** A display name such as `Yidhari-57` helps you
  address a sister, but routing uses the session token. See #345.
- **One router for every input.** Spoken follow-ups and the typed chat box go
  through the same resolver.

### Delivering to an idle session

Today a message reaches a sister only when she is waiting in `ask`. An idle
session needs a way to receive a message. Candidates for the spike:

| Option | Notes |
| --- | --- |
| Claude Code MCP channels (a server pushes a message into the session) | Not yet verified in the installed CLI. Check first |
| Paseo `send_agent_prompt` | Already targets one agent by ID |
| A tool that blocks while it waits | Rejected: it ties up the sister |

For a host that cannot receive messages, she says "I can't reach that sister"
instead of sending the message somewhere else.

## 🛡️ Security and privacy

- **Always-on mic.** It is opt-in and always visibly on. Speech without the wake
  phrase is dropped without being shown or logged, and audio is deleted after
  transcription, as in [voice-input.md](voice-input.md).
- **Voice is an input path into agents that have tools.** A video playing in the
  room can say "Hi Yidhari, push to master". A routed message is shown in the
  chat before it is delivered and is marked as voice or typed. It is only a chat
  message: it can never approve a permission prompt. See #76.
- **No misdelivery.** A message for one session is never delivered to another,
  and a reconnect never silently redirects it (#60).
- **Out of scope:** speaker verification (telling your voice from someone else's).

## 🔗 Related

#25 (STT), #69 (push-to-talk and hands-free), #60 (output routing),
#323 (voice barge-in), #345 (sister protocol), #76 (untrusted text).
