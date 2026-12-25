# Animation actions while speaking (#269)

Yidhari can play **Animation actions · 仕草再生** while she speaks: a head
tilt, a shrug, a wink, a tentacle perk, or a Blender pose. They are timed with
her words the same way inline `[mood]` tags are. A coding agent writes them
in `say` and `report` narration, or plays one without speech with
`play_action`. The chat LLM can use them too when the bridge starts with
`--chat-actions`.

```text
[happy] Ooh, a new ticket! [@tilt-left] [mischievous] Shall we make it a big one?
```

## Tags

| Tag | Plays | Example |
| --- | --- | --- |
| `[@name]` | A built-in action from [actions.json](../renderer/actions.json) | `[@shrug-both]` |
| `[@pose:name]` | A Blender pose, `assets/poses/<name>.vpd` | `[@pose:elated-fist]` |

- **Where it starts.** The action starts with the words after its tag.
  - At the start of a sentence, the bridge puts it on that sentence's clip and
    the renderer plays it when the clip starts.
  - In the middle of a sentence it does **not** split the clip, unlike a mood
    tag (review of #271): one clip keeps the sentence's prosody and costs one
    synthesis call. The segment records the spoken word the tag came before
    (`action_word`, sent as `actionWord`), and the renderer waits for that
    word. It estimates the time from the clip length, spread evenly over the
    words (`actionDelay()`), since the visemes carry no word timings.
  - If a mood tag splits the sentence right after an action tag, the action
    moves to the words after the mood tag.
- **One per clip.** A second action tag in the same clip is dropped. An action
  tag with no words after it is dropped too, because no clip would start it.
- **At most eight per reply** (`MAX_ACTIONS` in `controller/actions.py`; the
  user raised it from three on 27 Nov 2026), so she does not flail. Later tags are dropped.
- **Never spoken.** Every `[@…]` tag is removed from the speech text, valid or
  not. Unknown names and actions that are not speech-safe are dropped with a
  warning in the bridge log.
- **Text-only bridge.** Without speech, the bridge sends each action as soon
  as its tag is parsed.

## Shared action catalog

[renderer/actions.json](../renderer/actions.json) is read by both sides:
`controller/actions.py` in Python and `renderer/speech-actions.js` in the
browser. Each entry has:

| Field | Meaning |
| --- | --- |
| `label` | The panel button label (`ACTION_LABELS` and `TENTACLE_ACTIONS` match it; a test checks) |
| `description` | When the action fits. The MCP tool lists it for the agent |
| `speech` | Whether it may play while she speaks |
| `layer` | `body` (default, an `IdleMotion` action) or `tentacle` |
| `target` | For `tentacle`: the `TENTACLE_ACTIONS` key it plays |

**Speech-safe** actions move the head, eyes, brows, shoulders or tails:
glance, the tilts, the shrugs, the winks, eyebrow raise, look around, weight
shift, shy look-away, tentacle perk and tentacle droop, plus the gestures from
#282: yes nod (`nod-yes`), no shake (`shake-no`), small bow (`bow-small`),
lean in and tentacle curl, and the happy hop (`hop`, #286).

The tongue actions from #299 (`tongue-out`, `tongue-peek`, `tehepero`) are
**not** speech-safe: the tongue would fight lip sync. The bridge drops their
tags from speech like any other idle-only action. They play from idle and
sleep picks (rarely), a button or `play_action`. See [Extra morphs: the tongue](./extra-morphs.md).

**Gestures for talking** (#282): `nod-yes`, `shake-no`, `bow-small` and
`lean-in` play only on demand, from tags, `play_action` or their buttons.
They never join the idle mix (`idle: false` in `ACTIONS`, see
[Idle behaviours](./idle-behaviours.md#speech-gestures-282)), so she doesn't
nod at nobody. `tentacle-curl` lifts the tails and coils their ends outward like a fern's fiddlehead, for
"hmm?" ([Physics](./physics.md#reactions)).

| Tag | Fits |
| --- | --- |
| `[@nod-yes]` | Agreeing, "yes", "got it" |
| `[@shake-no]` | "No", "nope", turning something down |
| `[@bow-small]` | Thanks, apologies, greetings (a bow with a hand comes later) |
| `[@lean-in]` | Listening closely, "tell me more", with a smile |
| `[@tentacle-curl]` | Confusion, "hmm?" |
| `[@hop]` | "Yay!", good news, a happy greeting: a small jump with a smile (#286, [Happy hop](./idle-behaviours.md#happy-hop-286)). Idle and sleep may also pick it |

**Idle and sleep only** actions move the mouth or breath, or read as sleepy,
so they would fight lip sync: sigh, stretch and yawn, the dozing nod,
nodding off, sneeze, hiccup, sniffle, shiver, deep breath, humming bob,
contented smile and neck roll. The long tentacle wave and the tentacle sway
are not speech-safe either, because speech already sways the tails.
`play_action` can still play these, since she is not speaking then.

To add an action: add it to `ACTIONS` in `renderer/idle-motion.js` and to
`actions.json`, then run the tests. A gesture meant only for talking gets
`idle: false` and no `share`, and goes in `SPEECH_GESTURES`.

## Poses as actions

Poses are made by the user and can change while the bridge runs, so they have
their own rules.

### Namespace

Poses always use the `pose:` prefix, in tags (`[@pose:name]`) and in
`play_action` (`pose:name`). A pose can never shadow a built-in action or a
mood, even one called `glance` or `happy`: `[@glance]` is the built-in glance
and `[@pose:glance]` is the pose.

### One name rule

`controller/pose_store.py` `NAME` is the only definition of a pose name:
1–64 letters (Japanese included), digits, `_` or `-`. Uploads, the bridge's
tag parser and the `play_action` check all use it, so every name you can
upload can be tagged, and every name a tag accepts can be uploaded.

- **Unicode NFC.** Names are normalised to NFC on upload and on every lookup,
  so `ポ` typed as one character or as `ホ` plus a combining `U+309A` mark is
  the same pose.
- **Case.** An upload whose name differs from an existing pose only by case,
  such as `wink` next to `Wink`, is refused with 409. The same name with the
  same case still overwrites with `?overwrite=1`.
- **Compatibility forms** (review of #271). A name must already be in NFKC
  form, so full-width letters (`ｗｉｎｋ`, `ｗink`), half-width katakana
  (`ｳｲﾝｸ`), circled digits (`①`) and ligatures (`ﬁ`) are refused, and a pose
  can never look like another. Ordinary Japanese (`ウインク`, `考え中`) is
  unchanged by NFKC, so it is still accepted. Collisions are compared on
  NFKC plus case folding. The renderer applies the same NFKC check.
- **Look-alikes.** Full-width punctuation such as `－` or `＿` is not a word
  character, so it is refused, not folded into `-` or `_`.
- **Control characters** are refused by the rule, so a pose name cannot break
  a log line or the tool text.

### Re-reading the poses folder

The renderer is the one that plays poses, and it reads them from its own
`serve.py`, so the bridge never needs the poses folder:

- After an upload, including an overwrite, the page lists the folder again
  (as before), so the new pose can be tagged in the next reply.
- When a speech or agent action names a pose the page does not know, it
  lists the folder again before giving up. A pose added by `git pull` or saved
  by the Blender add-on (#261) therefore plays without a reload.
- A pose that was removed or renamed is dropped, and the Animation actions
  status line says so. Nothing is spoken.
- Only finished `.vpd` files are listed: the `.upload-*` temporary files that
  `pose_store` writes through start with a dot and are skipped.

`mcp_server.py` lists the poses folder once at start for the `play_action`
description (`--poses-dir`, default `assets/poses`). It never checks a name
against that list, so a pose added later can still be played; restart the
agent session to see it in the description.

### Pose settings (`<name>.json`)

An optional sidecar next to the VPD, committed with it so it travels with
`git pull`:

```json
{
  "label": "Elated fists",
  "description": "Both fists up in delight, for a big win.",
  "speech": false,
  "speechHold": 2
}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `label`, `description` | none | Shown to the agent in the `play_action` description |
| `speech` | `true` | Whether the pose may play while she speaks. A big two-arm pose can opt out |
| `speechHold` | `2` s | How long she holds it while speaking (clamped to 0.5–4 s), at least. A `thinking` clip next keeps it until the thinking arm is up (#287). Buttons and idle picks keep the 4 s hold |
| `motion` | none | A swing on top of the held pose, such as a finger wag (#297). Kept only when every part is valid. See [Moving poses](./held-poses.md#moving-poses-297) |

A missing or unreadable sidecar gives the defaults.

**Sidecars are trusted input; review them like code** (review of #271). Their
`label` and `description` reach the agent's `play_action` description. So the
bridge keeps only letters, digits, spaces and `. , ' ! ? ( ) -`, cuts each to
80 characters, and quotes it as data from the file
(`pose:name, from its file: "…"`). That limits a prompt-injection line in a
contributed pose file, but cannot rule one out. Read a new sidecar before
committing it.

If a `git pull` brings two poses whose names differ only by case, the agent's
list shows the first one only. Uploads refuse such pairs.

### Talking hand poses (#275)

Five poses give her hands something to do while she talks, and `finger-wag` (#297) adds a moving one. The tags are
`[@pose:<name>]`, and every pose has a sidecar, so the agent reads when it fits:

| Pose | Hand | Fits |
| --- | --- | --- |
| `explain-palm` | Her right forearm forward at chest height, palm up toward the viewer | Explaining a point |
| `hand-on-chest` | Her right hand resting on her upper chest | "I" or "me", sincerity, thanks |
| `point-up` | Her right index finger raised beside her chest | "One thing", an idea |
| `wave-hi` | Her right palm raised beside her face | Hello and goodbye |
| `finger-wag` | `point-up` with the wrist wagging side to side (#297) | "No no no", gently telling someone off |
| `palms-up` | Both palms up in front of her chest | "Who knows?", offering options |

- **Speech:** each sidecar sets `speech: true` and a 2 s `speechHold`.
- **Arms only:** each VPD holds only that pose's arm and hand bones, from
  the shoulder down. The other arm stays in her relaxed rest, and no morph is
  written, so lip sync and moods keep running while she gestures.
- **Made in Blender** (Goo Engine 4.4, through the Blender connection):
  - A two-bone solve placed each wrist (the rig has no arm IK).
  - Turning the forearm twist bone set the palm's direction.
  - The user then adjusted every pose by hand and added the shoulders.
  - The working file is `assets/private/blender/talking-poses.blend`.
- **Clearance:** checked against her body mesh in Blender. A hand vertex
  counts as clipping when it lies inside the body surface; there are 1,450
  vertices per hand.

  | Pose | Hand vertices inside her body | Closest to her body |
  | --- | --- | --- |
  | `explain-palm` | 0 | 9.5 cm |
  | `hand-on-chest` | 16, the fingertips resting on her collarbone | touching |
  | `point-up` | 0 | 4.6 cm |
  | `wave-hi` | 0 | 3.2 cm |
  | `palms-up` | 0 / 0 | 10.2 / 9.5 cm |

  The first chest pose put 254 hand vertices through her bust. That's why the
  hand now rests above it. The grids from front, three-quarter and side are in
  `assets/private/talking-poses/` (gitignored).

### One-arm poses, set 2 (#283)

Seven more poses for everyday talk. Each has a sidecar so the agent knows
when it fits:

| Pose | Hand | Fits | While speaking |
| --- | --- | --- | --- |
| `hand-to-ear` | Her right hand raised beside her ear | Listening, "pardon?", waiting for an answer | ✅ |
| `chotto-wave` | Her right hand upright and side-on in front of her chin (ちょっと, chotto) | "No, not me!", a modest denial | ✅ |
| `so-so` | Her right hand flat, palm down, above her chest, rocking side to side (#302) | "Kinda", "so-so", "maybe" | ✅ |
| `finger-to-lips` | Her right index finger at her lips, nails to the front | "It's a secret" | ❌ It covers her lips, so idle and `play_action` only |
| `two-fingers-up` | Two fingers raised | "Two", the second step | ✅ |
| `three-fingers-up` | Three fingers raised | "Three", the third step | ✅ |
| `four-fingers-up` | Four fingers raised | "Four", the fourth step | ✅ |

- **Counting:** `point-up` (#275) is "one". The user posed the counting
  poses, and their faces stay as they made them, with no morph.
- **The wink:** the four new poses wear the face from the user's
  `thumbs-up`: `ウィンク` 1, `にやり` 0.6, `笑い` 0.3 and `お` 0.25. The user
  asked for it on 4 December 2026. While she speaks, `HeldPose.quietMouth`
  leaves the mouth to lip sync, so only the wink and the smile show.
- **How they were made:**
  - Drafted in Blender (Goo Engine 4.4), using the arm solve and palm search
    from #275.
  - `finger-heart` was drafted here from the user's `thumbs-up` fist, then
    re-posed by the user with both hands (now in the two-arm set below).
  - The working file is `assets/private/blender/one-arm-poses.blend`.
- **Clearance**, against her body mesh including her hair: no hand vertex is
  inside her for any pose. `hand-to-ear` first went 71 vertices into her bob
  and was moved out to 3.8 cm. `finger-to-lips` rests against her lips. The grids are in
  `assets/private/talking-poses/` (gitignored).
- **Not in this set:** the finger wag is motion, tracked in #297.

### Two-arm and contact poses (#284)

Five poses where her hands meet each other or touch her face, or both hands gesture together:

| Pose | Hands | Fits |
| --- | --- | --- |
| `gassho` | 合掌 (gasshō): palms pressed together before her chest, with a small bow of the chest and neck and a wink | "Onegai", thanks, "itadakimasu" |
| `heart-hands` | Both hands form a heart in front of her chin, with a small bow of the neck and a wink | Love, affection, a sweet moment |
| `finger-heart` | A finger heart in both hands (each thumb crossed over the index finger, the "love V"), with a small neck tilt and a wink | Love, affection, "I like you" |
| `facepalm` | Her right palm resting on her forehead | A very cursed bug, "oh no" |
| `arms-crossed` | Her arms crossed under her bust | Playful sulking, "hmph" |

All five play while she speaks.

- **The wink:** `gassho`, `heart-hands` and `finger-heart` wear the user's second wink
  (`ウィンク２`) with `お２` and a grin (`にやり２` or `にやり`). The mouth
  morphs are PMX panel 3, so `HeldPose.quietMouth` gives the mouth back to
  lip sync while she speaks.
- **Teeth values:** `歯上` and `歯下`, kept from the thumbs-up face, are not
  morphs on this model. They do nothing.
- **How they were made:**
  - Drafted in Blender (Goo Engine 4.4). A hand-to-hand check sits beside the
    body check.
  - The user posed `gassho`, `heart-hands`, `arms-crossed` and the two-hand
    `finger-heart` (21 Dec 2026) by hand. Shapes
    where hands meet are where a numeric solve kept going wrong (an
    upside-down heart, two fists).
  - `facepalm` is the fitted draft.
  - The working file is `assets/private/blender/two-arm-poses.blend`.
- **Clearance**, checked headlessly against her body mesh as posed. Each hand
  has about 1,450 vertices.

  | Pose | Hand vertices inside her body (R / L) | Inside the other hand | Note |
  | --- | --- | --- | --- |
  | `gassho` | 0 / 0 | 28 | Palms pressed together |
  | `heart-hands` | 0 / 0 | 168 | The fingertips interlock at the top of the heart; it reads cleanly in the grids |
  | `facepalm` | 0 | — | Rests 0.9 cm off her bangs; the first draft sank 94 vertices into her forehead |
  | `arms-crossed` | 0 / 47 | 0 | The left hand grips her side under the bust |
  | `finger-heart` | not yet measured | — | Re-posed with both hands on 21 Dec 2026 |

  The grids are in `assets/private/talking-poses/` (gitignored).
- **Framing:** in the default Bust view, `gassho` sits at the bottom edge and
  `arms-crossed` below it. Both read from three-quarter views.

## In the renderer

- **When.** `playNextSpeech()` plays a clip's action when the clip starts,
  after its mood.
- **Replays repeat it** (the user asked for this on 27 Nov 2026). **Replay
  last speech** keeps each clip's action with its audio, and a bubble's
  replay reads it from the turn's `turn.json`, where `record_clip()` saves it
  next to the mood. A replayed action goes through the same gate, and an
  invalid one in a manifest is dropped while its clip still plays.
- **Gate** (`speechActionBlocked()`): speech does not block a speech action,
  and neither does **Idle behaviours** being off. That is intended: gestures
  from speech have their own toggle, and the idle switch is about what she does
  on her own. A speak clip only plays speech-safe catalog actions, a second
  check after the bridge's.
  unlike the panel buttons. It is blocked before the model loads, with
  **Gestures while speaking** off, while a pose is held for a preview, during
  a morph preview, while stretching into sleepy and while waking.
- **Not stopped by speech.** The bridge events that end a button's action
  (activity) do not end a speech action, and the per-frame gate that stops a
  blocked button action lets a speech action finish.
- **Layering.** Body actions play through `IdleMotion` on top of the speech
  body sway, so they ease in and out through the same springs. A button or
  the next speech action switches, as before.
- **Poses while speaking** play for their `speechHold`, kept longer while the
  thinking arm rises or the next clip starts the `thinking` mood, so a pose
  hands over to the hand-to-chin pose in one move whatever the headline's
  length (#287, see [Handing over to the thinking arm](./held-poses.md#handing-over-to-the-thinking-arm-287)). Whether a pose may
  replace the one showing, and whether she is speaking, are checked again
  after the pose's settings and file load, right before it plays (review of
  #271), so a button pose started meanwhile is kept. An unknown pose lists the
  folder again at most once at a time, and a name still missing is not looked
  up again for 5 s. `HeldPose.quietMouth`
  leaves the mouth panel to the mood and lip sync while she speaks, and the
  pose keeps its bones, eyes and brows. A speech pose never replaces a pose
  you started from a button or `?pose=`, like an idle pick.
- **Toggle.** **Gestures while speaking** under Animation actions is on by
  default and saved per browser (`yidhari.speechActions`). With it off, tags
  are still removed from speech and nothing plays.
- **Status.** The Animation actions status line names the last speech or
  agent action, or why it did not play.

## Certainty tell (#327)

`say` and `report` take an optional `confidence`: `low`, `medium` or `high`.
It says how sure the agent is of the line, not how it feels, so it is not a
mood.

- **When to use `low`.** Guesses, claims that have not been verified, and
  "I'm not sure" answers. It is never a decoration: a confident, checked line
  sends `high`, `medium` or nothing at all.
- **What she does.** While a `low` line is spoken, she gives one "unsure"
  head tilt at the start of its first clip. Each `low` line picks a side
  and an angle at random (`unsureTilt()`): 6° to 10° to the right of the
  screen (−10° to −6° of head roll) or 6° to 8° to the left (`UNSURE_TILT`).
  It is never under 6°, so it is always visible, and it varies so it does
  not look canned. The user chose this range on 25 Dec 2026. The motion is
  the `tilt-right` or `tilt-left` action, played with that angle instead of
  the idle tilt's 5°. On the page the head roll follows the angle about
  1:1, with about ±1.5° of the usual sway on top. It goes through
  `IdleMotion` like any speech action, so it layers over the mood and lip
  sync and never replaces them. When the line's speech ends, or the next
  line that is not `low` starts, the tell is stopped if it is still playing,
  and the springs ease her back. A gesture already playing is not replaced
  (only an earlier tell is restarted by the next `low` line),
  and an inline tag at the first word replaces the tell. The tell goes
  through the same gate as speech actions, so with **Gestures while
  speaking** off it does not play, but the chat mark stays. A pause in a
  streamed line that empties the speech queue also ends it, and it does not
  repeat within the same line.
- **Chat log.** A `low` bubble's label ends with "· 🧭 unsure", and the
  bubble has the `chat-unsure` class. The mark is on the label, not the
  text, so a line that starts with Markdown such as a heading or a list
  still renders it. The level is saved with the entry, so the mark survives
  a refresh, an export and an import.
- **Nothing else changes.** `medium`, `high` and an unset value play no tell
  and add no mark. An unset value is not sent on the agent socket or to the
  renderer, so older clients behave exactly as before. An unknown value is
  refused by the MCP schema and by the bridge.
- **Path.** `validate()` keeps the level on the call. `AgentRouter` puts it
  on the chat bubble, and `Stage` puts it on that line's `turn` event. The
  renderer keeps it with each clip queued after that turn, and
  `CertaintyTell` (`renderer/certainty-tell.js`) plays and clears the tell
  as those clips start and speech ends, including when the last queued
  clip fails to play. A chat reset or a disconnect clears the level, so it
  never carries over to a later clip. Replays do not repeat the tell.
- **Preview.** On a `?bridge=off` test page, `__yidhariPreview.turn({
  confidence: "low" })` opens a turn as the bridge's `turn` event does, and
  `__yidhariPreview.speak(...)` then queues clips into it, for comparison
  grids of the tell.

## Agent tool

`play_action(name)` plays one action without speech. `name` is a catalog
action or `pose:<name>`. Any catalog action is allowed here, speech-safe or
not. It returns `ok`, or `busy` within 0.5 s of the last call. An unknown name
is refused before it reaches the renderer. See
[Agent voice over MCP](./agent-voice.md#tools).

## Chat LLM

`--chat-actions` adds the speech-safe actions and the `[@pose:name]` form to
the chat system prompt. Without it the chat LLM is not told about actions,
but any `[@…]` tag it writes is still parsed, and never spoken.

## Tests

- `tests/test_speech_actions.py`: the catalog, tags and their splits across
  stream chunks, the cap, segments, speak events, `play_action`, the pose-name
  round trip, NFC, case clashes, the pose list and sidecars, and the MCP tool.
- `tests/renderer/speech-actions.test.mjs`: catalog parity with `IdleMotion`
  and the tentacle actions, action references, the gate, the toggle and the
  bridge-client checks.
- `tests/renderer/held-pose.test.mjs`: `quietMouth`.
- `tests/test_confidence.py` and `tests/renderer/certainty-tell.test.mjs`:
  the certainty tell, its chat mark and the unset default (#327).
- `tests/renderer/pose-handover.test.mjs`: the pose → thinking handover for
  short and long headlines (#287).
- Replays: `tests/test_replay_store.py` (the action in `turn.json`),
  `tests/renderer/speech-replay.test.mjs` and `turn-replay.test.mjs`.
