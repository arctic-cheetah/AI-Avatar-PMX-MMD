# Idle chat taps (#391)

The nine lines, expressions and percentage weights live in
`renderer/pokes.json`. Each row gets one draw in [0, 1), with an exact
boundary belonging to the next action. Keep every weight positive, each
row at 100 and each action speech-safe.

## Surface selection

Raycast just the PMX mesh with the current camera. Skip hidden materials,
the duplicate brow overlay and transparent texels. Use the interpolated skin
weights of the first visible triangle to distinguish hands, sleeves and
torso even when they overlap. Only the torso side of the crease can tickle.
The face and crown use head space. Shoulder and underarm offsets are measured
from each upper arm pivot in upper torso space. Sizes are specific to this
model. Sides refer to the model, so they stay put when the camera moves.

Run `node --test tests/renderer/poke-map.test.mjs` for the distribution,
pose and occlusion checks. With a private model, also check a raised arm,
a hand across the chest, a turn and a zoom. Keep captures local.

## Body movement

The selected gesture plays through the usual speech action layer. A separate
short motion rises over 180 ms and releases by 860 ms (320 ms and 1160 ms
for a pat). It runs after held poses and before physics. Each frame restores
the previous offsets before sampling the new pose. Shoulder lifts counter
the arm rotation. A hand reaches toward the camera from its current elbow.
The contact is smaller for a matching shrug, shake or nod.

Run `node --test tests/renderer/poke-motion.test.mjs` for all gesture pairs,
both sides and the return to a moving pose.

## Fixed speech and priority

A page subscribes with `{"type":"pokes"}`. Readiness is false without a
speech worker and during greeting or agent synthesis, including gaps.
A request names a region and a positive integer reference. The bridge
looks up the phrase and mood itself and returns only the reference and a
cached clip ID, or null on failure. A normal turn can discard the request.
No prompt, chat bubble, replay entry or model call is created.

### Precompile before the first tap

Run this once with the same voice flags as the bridge. It defaults to local
Kokoro and leaves running bridges, chat history and replay files alone.

```sh
.venv/bin/python -m controller.prepare_pokes --tts kokoro --rvc-device cpu
```

The audio and matching viseme tracks stay under the ignored
`assets/private/speech/pokes/` across restarts. A manifest per line keys on
the phrase, mood, voice settings and model timestamps. It checks both files
before reuse. Changing a weight alone costs no synthesis. Remove old cache
files when retiring a voice. They are outside the chat replay cap.

Without precompilation, local Kokoro prepares missing pairs one at a time
after a page subscribes and yields to normal speech. The first tap on a
cold region can take longer. Edge runs on demand unless explicitly selected
with `--tts edge` during precompilation, which sends the fixed lines to Edge.

Run `.venv/bin/python -m unittest tests.test_pokes tests.test_poke_cache` and
`node --test tests/renderer/poke-bridge.test.mjs` for the protocol.
