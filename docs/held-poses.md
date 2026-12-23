# Held poses from Blender (#49)

The renderer can hold a pose authored in Blender (see
[Posing Yidhari in Blender](blender-poses.md)) and saved as a VPD file. This is
the first slice of #49: static VPD poses. Timed VMD motion comes later.

## Use

1. Save poses as `assets/poses/<name>.vpd`, for example with the Yidhari
   Poses add-on (#261). The folder is **tracked in git** (the user's choice,
   25 Nov 2026), so a `git pull` brings the poses to another PC. A VPD holds
   only bone rotations and morph weights, not the model, so it is safe to
   commit while the model itself stays out of git. `serve.py` serves it on
   localhost.
2. In the panel, under **Animation actions ▸ Blender poses · ポーズ**, each
   VPD has a button (`🎞️ wink-v-sign`). A click plays the pose like an action:
   she eases into it over 1 s, keeps it for 4 s, then eases out over 1 s. Clicking the
   playing button stops it early; clicking another pose switches to it.
3. `?pose=<name>` in the page URL holds a pose from page load until its button
   is clicked, for example
   `http://127.0.0.1:8770/renderer/?pose=wink-v-sign`.

The status line under the buttons names bones and morphs in the file that the
model does not have. A file that is missing or is not a VPD shows an error
there, and nothing is held.

## As idle actions

Each pose also gets a tick under **Actions · 仕草** (`🎞️ wink-v-sign`). While
she idles or sleeps, a ticked pose can be picked at random like any other
action, with the chance of a share-1 action such as the glance. It plays for
4 s, the same as its button. An idle pick never replaces a pose you started,
from its button or with `?pose=`; it only follows on from another idle pick
(`idleMayPlay()`). Pose ticks are on by default for new poses and
are saved per browser (`yidhari.poseActions`), apart from the built-in
actions. `IdleMotion.setExternalActions()` registers them; IdleMotion only
decides when, and main.js plays the pose through `HeldPose`.

## While she speaks

A pose can also play while she speaks, from a `[@pose:<name>]` tag or the
agent's `play_action("pose:<name>")`. It holds for a shorter time and leaves
her mouth to lip sync. An optional `<name>.json` next to the VPD gives it a
description for the agent, or keeps it out of speech. See
[Animation actions while speaking](./speech-actions.md#poses-as-actions).

### Handing over to the thinking arm (#287)

A speech pose eases out onto whatever the layers under it wrote. When the
thinking pose (#217) is already up, the raised fist of `elated-fist` flows
straight to the hand under her chin in one move, as in this narration:

```text
[@pose:elated-fist] [excited] The hop ticket is open! [@tilt-right] [thinking] It's medium, not hard.
```

The user called it 偶然の傑作 (gūzen no kessaku, an accidental masterpiece).
At first it only worked for a short first sentence. The release starts 3 s
after the clip starts: 1 s to ease in, then the 2 s `speechHold`. Measured on
the 30 Nov 2026 clips:

| Headline | Clip | Thinking arm rises | Result before the fix |
| --- | --- | --- | --- |
| "The hop ticket is open!" | 1.58 s | at 1.6 s, up by 2.6 s | The fist eased onto the raised arm in one move |
| "Hai, here comes the combo once more, just for you!" | 3.01 s | from 3.1 s | Both eased at once, so the fist sank toward a half-raised arm, then rose again |

So while she speaks, a speech or agent pose now keeps its hold past its time
(`keepSpeechPose()` in `speech-actions.js`, `HeldPose.update(delta, { keep })`):

- while the thinking arm is rising (thinking on, weight below 1), or
- while the next clip, queued or starting, begins the `thinking` mood.

Once the arm is fully up, the pose eases out onto it. The hold never ends
earlier than before. Without thinking ahead, it ends on time. A pose you
started from a button or `?pose=` keeps its own time. When speech stops, the
pose is let go.

## Uploading a pose from the page

Under the pose buttons, **Upload VPD** sends a `.vpd` file to `serve.py`, which
saves it as `assets/poses/<name>.vpd` and adds its button and tick. Commit
the new file (`git add assets/poses/<name>.vpd`) to take it to another PC.
The name defaults to the file name. If a pose of that name exists, the page
asks before replacing it, which is how to update a pose after editing it in
Blender.

`POST /poses/<name>` (`controller/pose_store.py`):

- is accepted only from the renderer page itself (the `Origin` header must
  be the server's own), so other web pages cannot write files;
- takes names of 1–64 letters, digits, `_` or `-` (Japanese included), so a
  name cannot leave the folder. The name is normalised to Unicode NFC, and a
  name that differs from an existing pose only by case is refused with 409
  (#269). The same rule checks `[@pose:name]` tags, see
  [Animation actions while speaking](./speech-actions.md#one-name-rule);
- takes `application/octet-stream` up to 1 MB that starts with
  `Vocaloid Pose Data file`;
- answers 409 when the pose exists, unless `?overwrite=1`, and writes
  through a temporary file so a failed upload leaves the old pose intact.

`serve.py --poses-dir` points it at another folder (the tests use one).

## How it works (`renderer/held-pose.js`)

- **Reading.** three.js r170's `MMDParser.parseVpd` rejects any `Morph`
  block. `readVpd()` cuts the `MorphN{…}` blocks out, parses the bones with
  `MMDParser` (with the left-to-right handed conversion `MMDLoader.loadVPD`
  uses), and reads the morph weights itself.
- **Reference.** VPD rotations are measured from the PMX **bind pose**, not
  the lowered-arm rest that `restArms()` makes. `HeldPose` records every bone's
  bind rotation and position when the model loads, before `restArms()`. A
  fully held bone gets `bind ⊗ vpd` (and `bind + translation`), the same
  result as `MMDAnimationHelper.pose()` after `mesh.pose()`, without resetting
  the live model.
- **Ownership.** Only the bones the VPD names are touched. The pose layer runs
  after the thinking pose, gaze, sway, idle motion and arm drift, and before
  physics, so the held bones win and the hair and tails still follow.
- **Release.** Each held bone eases from its *base*: what a layer wrote this
  frame, or, for a bone no layer rewrites (the mouth-corner bones `口左`/`口右`,
  the fingers), where it was before the pose took it. When the weight reaches
  0 the base is put back, so releasing leaves nothing behind. Swapping to
  another pose puts back the bones the new pose does not hold.
- **Blending.** Held bones slerp from their base toward the target by the
  pose weight. The weight comes from `PoseEase` in `smoothing.js`, shared
  with the thinking pose. From rest it follows smootherstep
  (6p⁵ − 15p⁴ + 10p³) over the ease time, so it starts and lands with no
  speed and no jolt. Turned back midway, it plans a quintic from its current
  speed, so it keeps moving a moment and curves round instead of snapping
  back. Each transition is computed from elapsed time, so it is the same at
  any frame rate. The first version used 0.4 s smoothstep, which the user
  found too quick.
- **Ease time.** The **Pose ease (s)** slider under the pose buttons sets the
  ease time from 0.3 to 3 s (default 1 s), for the Blender poses and the
  thinking pose together, and is saved per browser (`yidhari.poseEase`). A
  new time applies from the next transition. An idle pick of a pose lasts
  4 s plus two ease times.
- **Morphs.** A pose owns each face panel it has morphs in (brow, eye or
  mouth, from the PMX panel data): in that panel the mood's other morphs fade
  out as the pose fades in, and the pose's own morphs blend to their values.
  Panels the pose leaves alone stay the mood's, and the blink (`まばたき`) is
  never taken over. This runs right after the mood and before speech, winks
  and the blink, so lip sync still moves the mouth while she talks. Before
  this, `wink-clap`'s smile lost its teeth: the mood's own smirk (`にやり２`
  0.98) stayed on top of the pose's `え` 0.3 + `にやり` 0.8.
- **Switching poses.** Choosing another pose while one is held crossfades
  over the ease time: bones and face blend from what was shown to the new
  pose. Bones only the old pose held ease back to their base. Before this,
  `wink-clap` → `wink-v-sign` snapped.
- **Every morph ≤ 1.** The last morph pass first runs `clampMorphs()` in
  `facial-layers.js`: every morph ends within 0 to 1, however many layers
  added to it (pose, mood, speech, audition sliders). Sums across different
  morphs are left alone, because most do not overlap: `上左` + `上右` lift
  different brows. Capping whole panels instead was measured and rejected:
  it would have changed 23 of the 50 tuned mood presets.
- **Negative teeth.** The one exception: `齿上`/`齿下` (chǐ shàng / chǐ xià)
  may go down to −1, the user's choice, because pulling the lower teeth back
  (`齿下` −0.32 in `wink-clap`) shows them in a smile (`SIGNED_MORPHS`).
- **Names.** The Blender add-on writes the simplified 齿/结 (Shift-JIS lacks
  them) as the Japanese 歯/結. `HeldPose.load()` maps them back to the model's
  bones and morphs (`modelName()`).
- **Eye budget.** Then `capEyeClosure()` in
  `facial-layers.js`, keeps each eye's closing morphs at or under 1 in total
  (left: `笑い`, `まばたき`, `ウィンク`, `ウィンク２`; right: `笑い`, `まばたき`,
  `ウィンク右`, `ウィンク２右`). An eye over budget has its closers scaled down by
  the same factor. So `wink-v-sign` (`ウィンク右` 1) during `happy` (`笑い` 1)
  shows each at 0.5: the right eye closes once instead of the lid clipping
  through, and the left eye keeps half the smile. None of the 50 mood presets
  exceeds the budget on its own, so moods alone are unchanged.
- **No IK or grant solving.** The renderer runs no IK or grant solver, and
  poses from the add-on hold the deform bones directly, so none is needed.

## Hand poses: thumbs up and middle finger

`thumbs-up` and `middle-finger` (added 1 Dec 2026, the second one for fun)
were made in two steps:

1. **Derived.** Blender was busy in another session, so
   `tools/hand-poses/derive.py` made a first version from `elated-fist`'s
   raised left fist: it turns the forearm and straightens the thumb or the
   middle finger, and keeps the arm the user posed.
2. **Polished in Blender** by the user, who adjusted the arm, wrist, thumb,
   head tilt and face. The committed files are the polished ones, so
   `derive.py` no longer reproduces them. Running it again would overwrite
   that work; it is kept only to show how the first version was made.

| Pose | Forearm twist (`左手捩`) | Hand | Also |
| --- | --- | --- | --- |
| 👍 `thumbs-up` | 75°, so the thumb points up | thumb nearly straight (6–21° per joint), the rest curled as in the fist | head tilt (`首`), wink (`ウィンク`), smile (`笑い`, `にやり`, `お`) |
| 🖕 `middle-finger` | 45°, so the back of the hand faces the viewer | middle finger straight (`左中指１–３` at bind), thumb tucked 55–60° over the curled fingers | head tilt (`首`), right wink (`ウィンク右`), smirk (`にやり`, `にやり２`, `お`) |

- **The twist axis** for the first version is the forearm's direction in
  `左手捩`'s frame, measured in the renderer with `elated-fist` held, and
  converted to VPD's left-handed frame (x and y negated).
- **Picked from grids.** For the first version, the twist was tried at 0,
  ±30, 45, 60, 75, 90, 120 and 180°. Turning the wrist (`左手首`) alone barely
  showed. For the middle finger, a 50° thumb tuck around each of ±x, ±y and
  ±z was tried, and −x hid the thumb best. The grids are in
  `assets/private/thumbs-up/`.
- **Idle and speech.** Both get a button and an **Actions** tick like any
  pose, ticked by default, and both may play while she speaks. Untick
  `middle-finger` under **Actions** to keep it out of the idle mix.
- **To refine them again**, open the VPD with the Yidhari Poses add-on
  (#261) and save over it. The tests check what makes each sign read, not
  exact angles, so small changes keep them passing.

## Moving poses (#297)

A held pose can also **move**. A `motion` block in the pose's sidecar swings
one to three of the bones it holds, on top of the VPD rotation, so
`finger-wag` wags her raised index finger ("no no no") and `wave-hi` waves.
The swing is procedural (a sine on each bone's local axis), not a keyframed
VMD: a wag or a wave is one joint swinging back and forth, and the numbers
stay easy to tune and test. Gestures authored frame by frame wait for VMD
playback (#49, #242).

```json
{
  "motion": {
    "bones": [{ "bone": "右手首", "axis": "z", "degrees": 12, "phase": 0 }],
    "hz": 2.5,
    "cycles": 3
  }
}
```

| Field | Range | Meaning |
| --- | --- | --- |
| `bones` | 1–3 entries | The swinging bones. Each must be a bone the VPD holds; any other is reported on the status line and skipped |
| `bone` | 1–32 characters | The MMD bone name |
| `axis` | `x`, `y` or `z` | The bone's own local axis |
| `degrees` | over 0, up to 30 | The swing each way |
| `phase` | 0 to under 1, default 0 | A lag in cycles, so a forearm can lead and the wrist follow |
| `hz` | 0.5 to 4 | Swings per second |
| `cycles` | whole, 1–8, default 3 | Swings before she settles back into the held pose. The whole swing, `cycles / hz`, may last at most 6 s |

**Per-frame step limit.** At 60 fps a bone's swing moves at most
`degrees × 2π × hz / 60` in one frame. That must be **4° or less**
(`MOTION_STEP_LIMIT`). For example, 19° at 2 Hz is 3.98° and passes; 20° at
2 Hz is 4.19° and is refused. At the field caps (30°, 4 Hz) it would be about
12.6°, which looks jerky. A block over the limit is **refused, not clamped**,
so a bad sidecar shows up as a still pose instead of a quietly different one.

**One rule set, checked twice.** The renderer fetches `<name>.json` itself
and cleans it with `poseSpeechSettings` (`renderer/speech-actions.js`), so
that is the check that keeps a bad block off the model. The bridge's
`pose_settings` (`controller/actions.py`, behind the agent's pose list) uses
the same rules, so the listing stays honest. Both drop an invalid block
(unknown axis, a number out of range or of the wrong type, over the step
limit, too many bones) and keep the rest of the sidecar. Both suites run the
shared cases in `tests/pose-motion-cases.json`, so the two can't drift apart.

**Timing.**

- The swing waits until the pose has eased nearly all the way in
  (`SWING_START`, weight 0.9). Otherwise most of a short wag would be lost
  inside the ease-in: 3 cycles at 2 Hz take 1.5 s, and the ease is about 1 s.
- The sine starts at 0 and the swing ramps in over its first half-cycle and
  tapers over its last, so nothing snaps.
- It is scaled by the pose's weight, so an early stop or a crossfade to
  another pose fades it out with the pose.
- Each start plays the swing once: a speech tag, a button, an idle pick, or
  a `?pose=` hold. After the last cycle she holds still.
- Starting the same pose again while its swing runs (a second tag in one
  reply, or a replay while it eases out) lets that swing run on to its end
  instead of restarting it. Restarting would drop the hand back to centre in
  one frame, up to the full swing (review of #300). Once a swing has ended,
  the next start plays it again.
- **Bounded length.** `play()` stretches its hold to fit the swing, so the
  swing's length is bounded: `hz` is at least 0.5 and `cycles / hz` at most
  6 s. Without the bounds, a sidecar such as 0.01 Hz × 8 would hold a speech
  pose for about 800 s, past the `speechHold` range (review of #300).
- `play()` stretches a short hold so the swing ends before the ease-out
  starts, so she always settles into the still pose first.

**Clearance.** A swing changes where the hand goes, so each moving pose is
checked through its whole swing, not just at rest. The body-action audit
measures wrist positions, and a wrist swing leaves the wrist where it is, so
moving poses have their own sweep, `tools/hand-clearance/swing.js`
([Swing sweep](./hand-clearance.md#swing-sweep-for-moving-poses-297)). It
measures the fingers' skinned vertices against the rest of her body at every
step of the swing, and the fingertip's side-to-side travel.

**The moving poses (4 December 2026).** The axes were picked by turning each
candidate bone ±15–20° about x, y and z on the real model and measuring where
the index fingertip went. Gaps and travel are in model units (one is about
8 cm on her).

| Pose | Motion | Why this axis | Gap, still → swinging | Fingertip travel |
| --- | --- | --- | --- | --- |
| `finger-wag` (a copy of `point-up.vpd`) | `右手首` y ±15°, 0.5 Hz × 2 (0.79° a frame) | Local y moves the raised finger most to the side (0.80 for ±20°, against 0.53 on x); z mostly moves it toward the camera | 0.75 → 0.71 (her chest) | 0.60 |
| `wave-hi` | `右ひじ` x ±6° and `右手首` y ±12°, phase 0.75, 0.8 Hz × 3 (3.75 s, at most 1.01° a frame) | Elbow x swings the raised hand side to side in her frontal plane, with almost no depth change. Wrist y flaps the hand the same way | 0.39 → 0.25 (her head) | 0.67 |
| `so-so` (#302) | `右手首` x ±20°, 0.8 Hz × 3 (3.75 s, at most 1.68° a frame) | The flat hand's long axis lies closest to the wrist's local x (cos 0.84), so x rolls the hand: the thumb side and the little-finger side dip in turn, and the wrist stays put | 0.11 → 0.05 (her chest) | 0.06 |

`point-up` itself stays still, for "one thing" or an idea.

**The so-so rock (#302, 5 December 2026).** The candidates, each turned
±15° on the real model, measured by how far the thumb tip and the little
fingertip move up and down against each other ("roll"):

| Candidate | Roll | Note |
| --- | --- | --- |
| `右手首` x (chosen) | 0.37 | A clean roll; the wrist doesn't move |
| `右手捩` x | 0.37 | The same roll, but the twist bone also shifts the wrist by 0.37 |
| `右手首` z / `右手捩` z | 0.26 | Mostly tips the fingers down instead |
| `右手首` y / `右手捩` y | 0.25 | Mostly swings the hand sideways |
| `右腕捩` z | 0.46 | Rolls more, but moves the whole forearm (the wrist by 1.0) |

±20° reads as a clear rock in the front view, and the pace matches the
user's slow wave (0.8 Hz). The candidates were measured on the first so-so
pose, where the hand sat well in front of her body. The angle between the
wrist's local x and her hand is fixed by the model, so x stays the roll axis
in any pose.

The user then moved the hand across her body, close to her chest (`bbdc7d8`,
6 December 2026). There, a symmetric roll always tips one edge of the hand
toward her chest. On that pose the sweep finds:

| Motion | Closest gap to her chest |
| --- | --- |
| Still (no roll) | 0.106 |
| `右手首` x ±20° (kept) | 0.048 |
| `右手首` x ±15° | 0.059 |
| `右手首` x ±12° | 0.069 |
| `右手首` x ±10° | 0.067 |
| `右手捩` x ±15–20° | 0.016–0.021 |
| `右腕捩` x ±10° | 0.025 |

That's about 4 mm at the closest point, against 8 mm still. The user watched
it and chose to keep ±20°, so the rock reads clearly. The sweep measures
vertex distance, so it can't prove the fingers never dip inside her chest.
If clipping shows, move the held hand about 0.1 out in Blender before
shrinking the roll.

**The user's review (4 December 2026).** The first finger wag ran at 2.5 Hz.
The user loved it and asked for it a bit slower, so it looks smooth. 2 Hz
and then 1.2 Hz still looked too fast on the live avatar, so the user chose
0.5 Hz. At that pace two wags take 4 s (three would take 6 s, longer than most
spoken lines). The first wave swung the elbow alone (±8°), and the user asked for the
wrist to move too. The user then slowed the wave from 2 Hz to 0.8 Hz. Its
ends, and so its clearance, are the same at any pace; the candidates below
were swept at 2 Hz.

**Phase in the wave.** For the same sign, elbow x and wrist y turn the hand
in opposite directions, so a phase of 0.5 puts them in step. A phase of 0.75
puts the wrist a quarter-cycle behind the elbow, so the hand flaps after the
forearm, as in a real wave.

The wave's swing is symmetric, and her raised hand already rests close to her
head, so the inward half sets the limit. Swept candidates (2 Hz × 3):

| Wave candidate | Closest gap | Fingertip travel |
| --- | --- | --- |
| `右ひじ` x 6° + `右手首` y 12°, phase 0.75 (chosen) | 0.25 | 0.67 |
| `右ひじ` x 8° alone (first version) | 0.23 | 0.67 |
| `右手首` y 15° alone | 0.29 | 0.54 |
| `右ひじ` x 7° + `右手首` y 12°, phase 0.8 | 0.26 | 0.61 |
| `右ひじ` x 8° + `右手首` y 12°, phase 0.75 | 0.21 | 0.79 |
| `右ひじ` x 8° + `右手首` y 10°, phase 0.75 | 0.22 | 0.75 |
| `右ひじ` x 8° + `右手首` y 10°, phase 0.1 (the wrist undoes the elbow) | 0.32 | 0.43 |
| `右ひじ` x 8° + `右手首` y 10°, phase 0.6 | 0.14 | 0.98 |

The wrist in step with the elbow (phase near 0.5) travels furthest but comes
closest to her head. A bigger wave would need the held `wave-hi` hand moved a
little further out in Blender first, so the inward swing has room.

## Micro-drift (#303)

A held pose used to freeze solid: once it eased in, every bone it held stopped
dead until it eased out. Real hands never hold perfectly still. Now the
forearm twist, wrist and finger joints a pose holds drift a little on top of
it, slowly and without a rhythm to tap along to.

- **Bones and axes:** the hand drift rig (`renderer/hand-drift-rig.js`, #199),
  the same one the idle arm drift and the thinking fidget (#218) use. Only the
  rig's bones that the pose holds drift; a hand the pose leaves alone keeps
  the idle arm drift.
- **Curves:** `renderer/pose-drift.js`. Each channel mixes three sines at
  0.13, 0.21 and 0.34 Hz (weights 0.5 / 0.3 / 0.2). Every play from rest draws
  new random phases and jitters each channel's speeds by up to ±10 %, so the
  drift never loops visibly and the two hands, the wrist and the forearm are
  out of step. The fingers of one hand share 70 % of one wave, as a relaxed
  hand curls together; the finger fan gets half the size.
- **Size:** 3° at most per channel (`POSE_DRIFT.degrees`). The waves rarely
  line up, so a typical moment is well under that.
- **Weight:** the drift is scaled by the pose weight, so it fades in and out
  with the pose and stays smooth through crossfades. Replaying a pose that is
  still showing keeps its phases, so nothing jumps.
- **Moving poses:** a pose with a `motion` block (#297) holds the drift back
  while its swing is to come or runs, then fades it in over 1 s. Replayed
  while it is still showing, the drift fades out over 0.25 s and the swing
  waits for it, so the two never move the hand at once (review of #305).
- **Per-pose scale:** an optional sidecar `"drift"` from 0 to 1, default 1.
  0 holds the pose exactly as before. The renderer (`poseSpeechSettings`) and
  the bridge (`pose_settings`) keep it only as a number from 0 to 1, and run
  the shared cases in `tests/pose-drift-cases.json`. No committed pose sets
  it: the user kept full drift on every pose, precise signs and touch poses
  included.

### Picking the size

The user compared 15 s clips of `palms-up` with the same phases in every
tile, measured live against the still pose (MMD unit ≈ 8 cm):

| Size | Fingertip | Wrist | Finger joint | Verdict |
|---|---|---|---|---|
| 1.5° (the issue's first guess) | 3.3 mm | 1.4° | 1.0° | too subtle to see |
| **3°** | **6.5 mm** | **2.9°** | **1.9°** | **picked** |
| 5° | 10.9 mm | 4.8° | 3.2° | |
| 8° | 17.5 mm | 7.6° | 5.2° | too much |
| 3° at 1.5× speed | 8.3 mm | 2.9° | 2.1° | |

`finger-heart` and `point-up` were compared at scales 0, 0.25, 0.5 and 1
(fingertip 4.4 mm and 6.0 mm at full drift); the user kept 1, as the signs
still read clearly.

### Clearance

`tools/hand-clearance/swing.js` now sweeps 60 s of drift per pose too (see
[Hand clearance](./hand-clearance.md#swing-sweep-for-moving-poses-297)).
Closest right-finger gap to her body, MMD units:

| Pose | Still | With drift |
|---|---|---|
| hand-on-chest | 0.028 | 0.004 |
| hand-to-ear | 0.040 | 0.009 |
| wink-clap | 0.015 | 0.004 |
| finger-to-lips | 0.156 | 0.110 |
| wink-v-sign | 0.105 | 0.073 |
| so-so | 0.106 (swing 0.048) | 0.067 |
| palms-up | 1.128 | 1.056 |
| every other pose | ≥ 0.29 | ≥ 0.28 |

That first sweep drew one set of phases and sampled every 0.5 s, which can
step over the closest moment (the fastest wave cycles in about 2.7 s). A
denser sweep of the touch poses, 5 draws sampled every 0.2 s (review of #305):

| Pose | Still | With drift, dense | Nearest |
|---|---|---|---|
| hand-on-chest | 0.015 | **0.000** | badge |
| hand-on-chest at drift 0.5 | 0.016 | 0.003 | badge |
| hand-to-ear | 0.051 | 0.017 | head |
| wink-clap | 0.015 | 0.001 | her other hand |

At full drift the `hand-on-chest` fingers can touch the chest badge, and may
sink into it a little at the closest moments; the vertex-to-vertex check
cannot tell touching from a slight overlap. The user kept full drift on it
anyway (no sidecar scale). Half drift would keep it 0.24 mm clear.

## Follow-through (#303)

As a held pose eases in or out, the joints further out lag behind, so the
hand no longer moves as one rigid piece with the arm
(`renderer/follow-through.js`).

- **Tiers** (`boneTier`): the arms, elbows and everything else lead (tier 0),
  the forearm twist and wrist follow (1, `手捩`, `手首`), and the fingers come
  last (2).
- **Timing:** each outer tier waits a share of the transition (wrist 18 %,
  fingers 32 %), then eases over the rest of it, so it moves a little faster
  and **lands exactly when the pose does**. A transition is never longer than
  the Pose ease setting. `PoseEase.setTarget(target, seconds)` plans a tier's
  ease to land in the time left.
- **Overshoot:** in the last 30 % of their own ease the fingers go past the
  pose by up to 8 % of their travel (a sin² bump), then settle exactly on it;
  easing out, they go a little past rest the same way. The wrist does not
  overshoot. Each finger joint's bump is capped at **5°** (`overshootCap`,
  review of #306): a fist curls a joint about 99°, so 8 % would bounce it
  nearly 8°. On `elated-fist` the cap takes the overshoot from 5.8° to 3.15°;
  open-hand poses such as `point-up` stay under it and are unchanged. The user
  kept the cap after comparing the two on the fist.
- **Reversals:** if the pose turns back midway, each outer tier carries on
  along its old ease, at its old speed, for its wait before it turns, as
  loose joints do. It never stops dead while it waits (review of #306). A
  cut-off overshoot carries on at its value and speed and fades over 0.2 s,
  so nothing jumps. When the pose lands, a tier a rounding error short of its
  own landing lands with it.
- **Scope:** every Blender pose and crossfades between them, so idle poses,
  speech poses and the pose side of the thinking handover (#287) all follow
  through. A driven pose (the yawn hand, #270) follows its driver as it is.
  The thinking arm itself is solved by its own rig and does not follow
  through yet.

`FollowEase` is the shared pose ease plus one lagging ease per outer tier;
its main value, timing and the hold logic are unchanged.

### Picking the sizes

The user compared six candidates on `point-up` (1 s ease in, 1 s hold, 1 s
ease out, drift off), at real and half speed, measured live:

| Candidate | Wrist / finger delay | Overshoot | Finger overshoot | Elbow · wrist · finger halfway | Worst step |
|---|---|---|---|---|---|
| None | 0 / 0 | 0 | 0° | 0.50 · 0.50 · 0.52 s | 4.09° (elbow) |
| Subtle | 8 % / 16 % | 3 % | 1.1° | 0.50 · 0.55 · 0.58 s | 4.09° (elbow) |
| Medium | 12 % / 24 % | 5 % | 2.4° | 0.50 · 0.57 · 0.63 s | 4.09° (elbow) |
| **Strong** | **18 % / 32 %** | **8 %** | **4.6°** | **0.50 · 0.60 · 0.67 s** | **4.09° (elbow)** |
| Strong, no overshoot | 18 % / 32 % | 0 | 0° | 0.50 · 0.60 · 0.67 s | 4.09° (elbow) |
| Too much | 25 % / 45 % | 12 % | 7.5° | 0.50 · 0.63 · 0.73 s | 5.17° (thumb) |

The user picked **Strong** as the most natural. Its worst per-frame step is
the elbow's, which follow-through does not change: point-up already moved it
4.09° a frame at the 1 s ease. Only "Too much" adds a faster step, at the thumb.

### Clearance on the way in

`tools/hand-clearance/swing.js` now also steps each pose's ease-in at 60 fps
(`easeInGap`). Closest right-finger gap during the ease-in, MMD units, with
follow-through off and at the picked sizes (same page, drift off):

| Pose | Off | Strong | Nearest |
|---|---|---|---|
| hand-on-chest | 0.004 | 0.004 | badge |
| hand-to-ear | 0.012 | 0.014 | head |
| wink-clap | 0.011 | 0.012 | the other hand |
| finger-to-lips | 0.156 | 0.156 | mouth |
| two-fingers-up | 0.618 | 0.426 | thigh, mid-way |
| elated-fist | 0.578 | 0.457 | thigh, mid-way |
| point-up | 0.571 | 0.505 | thigh, mid-way |
| every other pose | ≥ 0.20 | ≥ 0.20 | |

The touch poses land as close as before: the overshoot happens after the
fingers have curled toward the pose, not into the body. The bigger changes are
the hand passing her thigh on the way up, still 34 mm or more away.

### Per-frame steps

`swing.js` also reports each pose's worst per-frame turn of any held bone over
the ease-in and ease-out at 60 fps (`easeStep`, review of #306), against
#297's 4° limit for a swing. With the default 1 s ease, the plain ease already
turns the elbow 4.0–4.8° a frame on most poses (5.2° on `explain-palm`), so
follow-through is judged against that baseline rather than the 4° line. It
leaves the elbow untouched. The wrist and fingers start late and land on
time, so they move faster, and on seven poses they now take the worst step:

| Pose | Off | Strong (capped) | Bone |
|---|---|---|---|
| palms-up | 4.00° | 4.88° | forearm twist |
| tick-wink | 4.74° | 5.15° | wrist |
| wink-v-sign | 4.49° | 5.03° | thumb |
| elated-fist, elated-fist-both, thumbs-up | 4.46° | 4.56° | index finger |
| finger-heart | 4.46° | 4.50° | middle finger |
| the other 14 poses | | unchanged | elbow (or `explain-palm`'s dummy) |

No step goes past the plain ease's own worst (5.2°), and the touch poses keep
their ease-in gap.

## Limits

- Bones a held pose owns no longer follow gaze, sway or idle motion while it
  is held. Its hand bones get their own micro-drift instead
  ([Micro-drift](#micro-drift-303)). Wink + V-sign only owns the right arm and fingers, so her head
  tracking, breathing and tails keep moving.
- Held bones take the pose exactly. Contact with the body or face is not
  checked; check new poses in the comparison grids.

## Tests

`node --test tests/renderer/held-pose.test.mjs` covers the reading, the bind
reference under a changed rest, the bone mask, missing names, frame-rate-
independent easing, reversing, release, morphs and swapping poses, on the
synthetic arm rig.
The same file covers the micro-drift (#303): bounded by its size times the
weight, gentle per frame, about the rig's axis, absent on bones the pose does
not hold, gone at weight 0, new phases per play, held back during a swing,
and drift 0 playing exactly as before. `tests/renderer/pose-drift.test.mjs`
checks the curves alone, including that no shift of 1–20 s repeats them, and
`tests/test_pose_drift.py` runs the shared sidecar cases through the bridge.
`tests/renderer/follow-through.test.mjs` covers the tiers, the lag, the
landing time, the overshoot, smoothness through a reversal (no stop and
no lurch while a tier waits), landing at any frame rate, and zero sizes
matching the plain ease; held-pose.test.mjs checks that a held finger lags
its arm and lands with it, that a deep curl's overshoot stays within the
cap, and that a driven pose does not lag.
`tests/renderer/hand-poses.test.mjs` checks the two hand poses: the arm
within 15° of `elated-fist`, which fingers are straight, curled or tucked,
the twist within 10°, and that each sidecar survives the bridge's character
filter.
`tests/renderer/pose-handover.test.mjs` plays the fist → chin narration frame
by frame in main.js's layer order for 1.58 s, 3.01 s and 6 s headlines, and
checks that the arm never drops back toward rest on the way.
