# Hand clearance audit (#205)

Some actions used to swing Yidhari's hands into her hips and thighs. The worst
was the shrug: a 12° shoulder roll swung the whole arm inward like a pendulum.
#236 fixed the cause: `counterShoulder()` turns `腕` back by the shoulder's
rotation (see [Idle behaviours](./idle-behaviours.md)). This audit checks
every action on the real model, so a new action or hand pose (#275, #283,
#284) can't quietly bring the problem back.

## What it measures

For each body action and each idle pose (#204, clean and natural), the audit
plays the action from its Animation actions button and samples both wrists
(`右手首`, `左手首`) every frame. The measure is each wrist's distance from her
centre line, |x|. Her hip joints sit at |x| 1.11.

- **Inward:** the deepest move toward her centre, compared with the rest
  sample taken just before the action starts.
- **Lowest |x|:** the closest each wrist comes to her centre line.
- **Peak:** when the deepest move happens, so a grid can show that moment.

The run is deterministic: body sway, cursor gaze and arm drift are off, so
only the action moves the arms. Arm drift (#193) can add up to 1.5° inward on
top. That is the drift's own range, checked in #193 and #199, not an action's.

## The guard

The guard is a **line**, not a limit on how far a hand moves. Each wrist must
stay at least `restLine() − HAND_CLEARANCE.margin` from her centre line:

- `restLine()` is the closest resting wrist of the natural idle pose
  (`HAND_CLEARANCE.linePose`), measured in the same run. That pose already
  lets her hands touch her thighs, as a person's would (#204), so it marks
  how close is fine.
- The margin is 0.1.
- One hand is exempt: during `stretch-yawn` her right hand comes up under her
  chin on purpose (#270).

The user chose the line on 1 December 2026, over a 0.05 limit on each
wrist's inward move. That limit flagged two moves that don't clip: the
weight shift's 3° lean, which carries an arm 0.06 with it, and the
stretch's other arm, which lands 0.47 in from the clean pose.

The pure logic lives in `tools/hand-clearance/clearance.js` and is covered by
`tests/renderer/hand-clearance.test.mjs`. The browser part needs the private
model, so it runs as a script, not in the test suite.

## Running it

The scripts run through the Playwright MCP server's `browser_run_code_unsafe`
tool (`filename` parameter) while `renderer/serve.py` is serving the
renderer, like the [comparison grids](./pmx-morph-catalog.md#comparison-grids):

1. **`tools/morph-grid/setup.js`** opens the renderer at 1280×800 and mocks
   the bridge socket, so the audit page never takes over the live avatar's
   voice. On another server, open `…/renderer/?bridge=off` and mock the
   socket the same way: `serve.py --no-bridge` alone does not stop the page
   connecting to a running bridge.
2. **Optional spec**, set with `browser_evaluate`:

   ```js
   () => { globalThis.__handClearance = {
     out: '/home/parrot/Code/avatar-yidhari/assets/private/hand-clearance/audit.png',
     grid: ['stretch-yawn', 'shrug-both', 'bow-small'],
   }; }
   ```

   - `actions` limits the run to some catalog names (all body actions by default).
   - `grid` lists actions to picture at their peak, in front, three-quarter and
     side views, for both poses. Any action that fails the guard is added.
   - `out` is where the grid PNG goes. Keep it under the gitignored
     `assets/private/`, since the model is private.
3. **`tools/hand-clearance/audit.js`** plays every action in both poses and
   returns the Markdown report and the failures. It puts the page back to the
   idle pose and settings it found.

Side and three-quarter views turn the whole model about its vertical axis,
after the measurements. Physics is off while the grid is taken, so the hair
does not swing with the turn.

## Results (1 December 2026)

Run on the private model with the bridge mocked, on a test page with
`?bridge=off`. Line: |x| ≥ 2.33 (the natural pose's resting wrists at 2.43,
less 0.1). **All 56 runs pass** (28 body actions × 2 idle poses).

| Action | Clean pose: inward R / L, lowest | Natural pose: inward R / L, lowest | Note |
| --- | --- | --- | --- |
| Shrugs, sigh, sneeze, hiccup, deep breath, bow, lean and the other head and face actions | 0.00 / 0.00, 2.80 | 0.00 / 0.00, 2.43 | The #236 counter keeps the arms hanging |
| `shiver` | 0.04 / 0.03, 2.76 | 0.04 / 0.03, 2.39 | The tremble |
| `weight-shift` | 0.00 / 0.06, 2.76 | 0.06 / 0.00, 2.37 | The 3° lean carries an arm with it |
| `stretch-yawn` | 1.84 / 0.47, 0.96 / 2.35 | 1.53 / 0.09, 0.90 / 2.35 | Her right hand rises under her chin (#270, exempt); the other arm lands at 2.35 in both poses |

Before #236, the 12° shrug moved her right hand 1.34 in, to about 1.64 from
her centre.

The labelled grid of the stretch, shrug, bow and weight shift, in front,
three-quarter and side views for both poses, is in
`assets/private/hand-clearance/audit-v1.png` (gitignored): no hand passes
into her body.

## Swing sweep for moving poses (#297)

A moving pose ([Moving poses](./held-poses.md#moving-poses-297)) swings a
wrist or elbow on top of a held pose. The audit above samples wrist
positions, so it would always pass a wrist swing. `tools/hand-clearance/swing.js`
measures the fingers instead:

1. Open a renderer test page with `?bridge=off` (so the live avatar keeps her
   voice) and wait for the model.
2. Optionally set `globalThis.__swingSweep = { poses: ['finger-wag', 'wave-hi'], steps: 24 }`.
3. Run the file with Playwright's `browser_evaluate`, or paste it into the
   console and call it.

For each pose it loads the VPD and its sidecar motion into the held-pose
layer, holds it fully, and steps the swing clock through every moment. At
each step it skins the mesh on the CPU and finds the smallest gap between the
right hand's finger vertices and every vertex outside the right arm and hand
(by dominant skin bone). It reports the still gap, the closest gap during the
swing, the nearest bone there, and the index fingertip's side-to-side travel.
It ends by easing the pose out.

It also sweeps the held pose's micro-drift ([Micro-drift](./held-poses.md#micro-drift-303)):
`drift` samples (default 120) over `driftSeconds` (default 60) of the drift
clock, for each of `driftSeeds` (default 1) random draws of phases, with the
sidecar's drift scale (or a candidate entry's `drift`). For touch poses use
dense sampling, such as `drift: 300, driftSeeds: 5` (0.2 s spacing).
The still gap and the swing are measured without drift. Each row adds
`driftScale`, `driftGap` and `driftNearest`.

Before that it steps the pose's ease-in a frame at a time at 60 fps, drift
and swing off, so the follow-through's lag and finger overshoot
([Follow-through](./held-poses.md#follow-through-303)) are measured too:
`easeInGap` and `easeInNearest`. It also reports the worst per-frame turn of
any held bone over that ease-in and an ease-out pass after the sweeps
(`easeStep`, `easeStepBone`), to compare with #297's 4° limit.

Results for the committed poses are in [Held poses](./held-poses.md#moving-poses-297).

