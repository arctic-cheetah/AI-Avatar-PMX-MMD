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
