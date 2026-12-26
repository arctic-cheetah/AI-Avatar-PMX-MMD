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
live clip ID, or null on failure. A normal turn can discard the request.
No prompt, chat bubble, replay entry or model call is created.

Clips use the configured speech worker and the existing live directory,
cleared on bridge startup. The first request can take longer. Local Kokoro
starts preparing the nine clips one at a time when a page subscribes and
yields to normal speech. Edge synthesises on demand only. Restart the
bridge to refresh the cache after changing the voice or the table.

Run `.venv/bin/python -m unittest tests.test_pokes` and
`node --test tests/renderer/poke-bridge.test.mjs` for the protocol.
