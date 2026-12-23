// Run with: node --test tests/renderer/*.test.mjs
// Idle motions (#71, #149): one set of actions, played while idle and while asleep,
// plus the stretch with its yawn on the way into sleepy.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACTIONS, ACTIONS_KEY, ACTION_LABELS, FACE_MORPHS, IDLE_ACTION_LABELS, IDLE_MOTION, IdleMotion, SPEECH_GESTURES, bindActionSettings, bump,
  manualPlayBlocked,
} from "../../renderer/idle-motion.js";
import { IDLE_TIMING } from "../../renderer/idle-behaviour.js";

const DEG = Math.PI / 180;
const ANGLES = ["tilt", "chest", "shoulders", "shoulderLeft", "shoulderRight", "back", "headPitch", "bobPitch", "bobRoll", "lean",
  "turn", "forward"];
/** The actions idle and sleep pick from; the speech gestures (#282) only play on demand. */
const NAMES = Object.keys(ACTIONS).filter((name) => ACTIONS[name].idle !== false);

/** Random numbers from a fixed list, repeating the last one. */
const scripted = (...values) => {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
};

/** Small deterministic generator for long runs. */
function seeded(seed = 7) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** Step the motion through a state for some seconds; returns every pose. */
function play(motion, state, seconds, { fps = 60, from = 0, every = 0 } = {}) {
  const poses = [];
  const frames = Math.round(seconds * fps);
  for (let i = 1; i <= frames; i += 1) poses.push(motion.update(1 / fps, state, from + i / fps, every));
  return poses;
}

/** A random roll that picks the named action when all are ticked, whatever the weights are. */
function rollFor(name) {
  let start = 0;
  for (const [key, action] of Object.entries(ACTIONS)) {
    if (key === name) return start + action.weight / 2;
    start += action.weight;
  }
  throw new Error(`No action ${name}`);
}

/** Play the named action while awake and idle, until it has eased back. */
function awake(name, seconds = 5) {
  const motion = new IdleMotion({ random: scripted(0, rollFor(name), 0.9, 0) });
  play(motion, "idle", IDLE_MOTION.gap[0] + 0.02);
  const kind = motion.current?.kind;
  return { kind, poses: play(motion, "idle", seconds) };
}

/** Play the named action as the first sleep action (interval 30 s), until it has eased back. */
function asleep(name, seconds = 5) {
  const motion = new IdleMotion({ random: scripted(rollFor(name), 0.9, 0) });
  play(motion, "sleepy", 29.9, { every: 30 });
  const poses = play(motion, "sleepy", seconds, { from: 29.9, every: 30 });
  return { kind: motion.sleepAction, poses };
}

const FACE = ["yawn", "squint", "winkLeft", "winkRight", "mouthLift", "surprise", "smile", "browRaise", "shy", "exhale",
  "tongueReach", "tongueTease", "tongueLift", "tongueOut", "tonguePeek", "tongueMouth"];
const isRest = (pose) => pose.glance === null && FACE.every((k) => pose[k] === 0) && pose.shiverWave === 0 && ANGLES.every((k) => Math.abs(pose[k]) < 1e-9);
const peak = (poses, key) => Math.max(...poses.map((p) => Math.abs(p[key])));
const signedPeak = (poses, key) => poses.reduce((best, p) => (Math.abs(p[key]) > Math.abs(best) ? p[key] : best), 0);

test("bump eases in, holds and eases out within its duration", () => {
  assert.equal(bump(0, 2, 0.5), 0);
  assert.equal(bump(1, 2, 0.5), 1);
  assert.equal(bump(2, 2, 0.5), 0);
  assert.equal(bump(-1, 2, 0.5), 0);
  assert.equal(bump(3, 2, 0.5), 0);
  assert.ok(bump(0.25, 2, 0.5) > 0 && bump(0.25, 2, 0.5) < 1);
  assert.ok(Math.abs(bump(0.5, 0.6, 0.5) - bump(0.1, 0.6, 0.5)) < 1e-12, "short bumps stay symmetric");
});

// ---- one registry (#149) ----

test("one set of actions serves both idle and sleep, with the user's mix: shrugs stay rare", () => {
  assert.deepEqual(NAMES, ["glance", "tilt-left", "tilt-right", "shrug-left", "shrug-right", "shrug-both", "sigh", "stretch-yawn", "nod", "sneeze",
    "wink-left", "wink-right", "look-around", "shiver", "hiccup", "nodding-off",
    "humming-bob", "contented-smile", "eyebrow-raise", "deep-breath",
    "sniffle", "neck-roll", "weight-shift", "shy-look-away", "hop", "tongue-out", "tongue-peek", "tehepero"]);
  // The sigh is fixed at 15 % (the user, 14 Nov 2026): new actions never take from it.
  assert.ok(Math.abs(ACTIONS.sigh.weight - 0.15) < 1e-12, "the sigh keeps 15 %");
  const total = Object.values(ACTIONS).reduce((sum, action) => sum + action.weight, 0);
  assert.ok(Math.abs(total - 1) < 1e-9, "chances add up to 1");
  // Every other action keeps the user's relative mix and shares the other 85 %:
  // glance 1, stretch-and-yawn 3, shrugs and the sneeze half a glance, tilts and the nod like a glance.
  const relative = { glance: 1, "tilt-left": 1, "tilt-right": 1, "shrug-left": 0.5, "shrug-right": 0.5,
    "shrug-both": 0.5, "stretch-yawn": 3, nod: 1, sneeze: 0.5,
    "wink-left": 0.5, "wink-right": 0.5, "look-around": 1, shiver: 0.5, hiccup: 0.5, "nodding-off": 1,
    "humming-bob": 1, "contented-smile": 1, "eyebrow-raise": 0.5, "deep-breath": 1,
    sniffle: 0.5, "neck-roll": 0.5, "weight-shift": 1, "shy-look-away": 0.5, hop: 0.5,
    // The tongue (#299): a small chance, a quarter of a glance each (the user, 15 Dec 2026).
    "tongue-out": 0.25, "tongue-peek": 0.25, tehepero: 0.25 };
  for (const [name, share] of Object.entries(relative)) {
    const expected = (share / relative.glance) * ACTIONS.glance.weight;
    assert.ok(Math.abs(ACTIONS[name].weight - expected) < 1e-9, `${name} keeps its share relative to a glance`);
  }
  for (const [name, action] of Object.entries(ACTIONS)) {
    assert.equal(typeof action.create, "function", name);
    assert.equal(typeof action.apply, "function", name);
  }
  assert.deepEqual(Object.keys(IDLE_ACTION_LABELS), NAMES, "every idle action has a panel checkbox label");
  assert.deepEqual(Object.keys(ACTION_LABELS), [...NAMES, ...SPEECH_GESTURES], "every action has a play button label");
});

test("a shrug is 12°, the size the user picked from rendered comparisons", () => {
  assert.ok(Math.abs(IDLE_MOTION.shrug.angle - 12 * DEG) < 1e-12);
});

// ---- awake idle ----

test("no motion while active or waking", () => {
  for (const state of ["active", "waking"]) {
    const motion = new IdleMotion({ random: seeded() });
    for (const pose of play(motion, state, 60, { fps: 10, every: 30 })) assert.ok(isRest(pose), state);
  }
});

test("the first idle action waits for the gap", () => {
  const motion = new IdleMotion({ random: scripted(0) });
  assert.ok(play(motion, "idle", IDLE_MOTION.gap[0] - 0.1).every(isRest));
  play(motion, "idle", 0.2);
  assert.equal(motion.current?.kind, "glance");
});

test("a glance drifts slowly to one side and back: eased in and out, over 2-3 s", () => {
  const { glance } = IDLE_MOTION;
  assert.ok(glance.duration[0] >= 2 && glance.duration[1] <= 3.5, "slow enough not to look darting");
  assert.ok(glance.rise >= 0.8, "eases in and out over most of a second");
  const motion = new IdleMotion({ random: scripted(0) });
  play(motion, "idle", IDLE_MOTION.gap[0] + 0.02);
  const weights = play(motion, "idle", glance.duration[0]).map((p) => p.glance?.weight ?? 0);
  assert.ok(weights[Math.round(0.2 * 60)] < 0.15, `starts gently (${weights[12].toFixed(2)} after 0.2 s)`);
  assert.ok(Math.max(...weights) > 0.99, "reaches the full glance");
  for (let i = 1; i < weights.length; i += 1) assert.ok(Math.abs(weights[i] - weights[i - 1]) < 0.05, `smooth at frame ${i}`);
  assert.ok(weights.at(-1) < 0.15, "eases back before letting go");
});

test("a glance looks to one side, then lets go of the gaze", () => {
  const motion = new IdleMotion({ random: scripted(0) });
  play(motion, "idle", IDLE_MOTION.gap[0] + 0.05);
  const pose = motion.update(1 / 60, "idle", 9);
  assert.ok(pose.glance, "glance target set");
  assert.ok(Math.abs(pose.glance.x) >= IDLE_MOTION.glance.x[0] - 1e-9);
  assert.ok(Math.abs(pose.glance.y) <= Math.max(...IDLE_MOTION.glance.y.map(Math.abs)) + 1e-9);
  assert.equal(play(motion, "idle", IDLE_MOTION.glance.duration[0] + 0.1).at(-1).glance, null);
});

test("glances go both ways", () => {
  const left = new IdleMotion({ random: scripted(0, 0, 0.1) });
  const right = new IdleMotion({ random: scripted(0, 0, 0.9) });
  play(left, "idle", IDLE_MOTION.gap[0] + 0.1);
  play(right, "idle", IDLE_MOTION.gap[0] + 0.1);
  assert.ok(left.update(0, "idle", 9).glance.x < 0);
  assert.ok(right.update(0, "idle", 9).glance.x > 0);
});

test("head tilts lean left or right of the screen within their angle, then come back", () => {
  for (const [name, sign] of [["tilt-left", 1], ["tilt-right", -1]]) {
    const { kind, poses } = awake(name);
    assert.equal(kind, name);
    const lean = signedPeak(poses, "tilt");
    assert.equal(Math.sign(lean), sign, name);
    assert.ok(Math.abs(lean) > IDLE_MOTION.tilt.angle * 0.8 && Math.abs(lean) <= IDLE_MOTION.tilt.angle + 1e-9, name);
    assert.ok(Math.abs(poses.at(-1).tilt) < 0.05 * DEG, `${name} back upright`);
  }
});

test("a sigh lifts the chest and shoulders, then lets them fall", () => {
  const { kind, poses } = awake("sigh", IDLE_MOTION.sigh.inhale + IDLE_MOTION.sigh.exhale + 1);
  assert.equal(kind, "sigh");
  const peakAt = poses.reduce((best, p, i) => (p.chest > poses[best].chest ? i : best), 0);
  assert.ok(poses[peakAt].chest > IDLE_MOTION.sigh.chest * 0.8);
  assert.ok(poses[peakAt].shoulders > 0);
  assert.ok(peakAt / 60 > IDLE_MOTION.sigh.inhale * 0.7 && peakAt / 60 < IDLE_MOTION.sigh.inhale + 0.5);
  assert.ok(Math.abs(poses.at(-1).chest) < 0.05 * DEG, "breathes out fully");
});

test("a left or right shrug lifts only that shoulder 12°, then lets it down", () => {
  for (const [name, side, other] of [["shrug-left", "shoulderLeft", "shoulderRight"], ["shrug-right", "shoulderRight", "shoulderLeft"]]) {
    const { kind, poses } = awake(name);
    assert.equal(kind, name);
    const lift = peak(poses, side);
    assert.ok(lift > IDLE_MOTION.shrug.angle * 0.8 && lift <= IDLE_MOTION.shrug.angle + 1e-9, `${name} lifts`);
    assert.ok(poses.every((p) => p[other] === 0 && p.shoulders === 0 && p.tilt === 0), `${name} alone`);
    assert.ok(poses.at(-1)[side] < 0.05 * DEG, `${name} comes back down`);
  }
});

test("a both-shoulder shrug lifts both shoulders evenly", () => {
  const { kind, poses } = awake("shrug-both");
  assert.equal(kind, "shrug-both");
  const top = poses.reduce((best, p) => (p.shoulderLeft > best.shoulderLeft ? p : best), poses[0]);
  assert.ok(top.shoulderLeft > IDLE_MOTION.shrug.angle * 0.8);
  assert.ok(Math.abs(top.shoulderLeft - top.shoulderRight) < 1e-9);
});

test("the stretch with its yawn and the dozing nod can also happen while awake", () => {
  const stretch = awake("stretch-yawn");
  assert.equal(stretch.kind, "stretch-yawn");
  assert.ok(peak(stretch.poses, "back") > IDLE_MOTION.stretch.back * 0.7 && peak(stretch.poses, "yawn") > 0.9);
  const nod = awake("nod");
  assert.equal(nod.kind, "nod");
  assert.ok(Math.min(...nod.poses.map((p) => p.headPitch)) < -IDLE_MOTION.nod.angle * 0.8, "head dips");
});

test("every action comes up while idle over three hours, one at a time, within its limits", () => {
  const motion = new IdleMotion({ random: seeded(11) });
  const kinds = new Set();
  for (let i = 1; i <= 3 * 3600 * 30; i += 1) { // three hours: the rarest actions are ~2 %
    const pose = motion.update(1 / 30, "idle", i / 30);
    if (motion.current) kinds.add(motion.current.kind);
    assert.ok(Math.abs(pose.tilt) <= IDLE_MOTION.tilt.angle + 1e-9);
    assert.ok(pose.chest >= -1e-9 && pose.chest <= IDLE_MOTION.sigh.chest + 1e-9);
    // One action at a time: a plain glance or look-around never carries another action's tilt.
    if (["glance", "look-around"].includes(motion.current?.kind)) assert.ok(Math.abs(pose.tilt) < 1e-3, "no tilt during a glance");
  }
  assert.deepEqual([...kinds].sort(), [...NAMES].sort());
});

test("motions are smooth from frame to frame", () => {
  const motion = new IdleMotion({ random: seeded(3) });
  // The sneeze is meant to be quick; it has its own speed test below.
  motion.setActions(NAMES.filter((name) => !ACTIONS[name].quick));
  let previous = motion.update(0, "idle", 0);
  for (let i = 1; i < 300 * 60; i += 1) {
    const state = i < 200 * 60 ? "idle" : i < 200 * 60 + 192 ? "stretching" : "sleepy";
    const stateTime = state === "idle" ? i / 60 : (i - 200 * 60) / 60;
    const pose = motion.update(1 / 60, state, stateTime, 20);
    for (const key of ANGLES) {
      assert.ok(Math.abs(pose[key] - previous[key]) < 0.25 * DEG, `${key} jumped at frame ${i}`);
    }
    assert.ok(Math.abs(pose.yawn - previous.yawn) < 0.03, `yawn jumped at frame ${i}`);
    previous = { ...pose };
  }
});

test("leaving idle mid-action drops the glance at once and eases the rest back", () => {
  const motion = new IdleMotion({ random: scripted(0, rollFor("tilt-left"), 0.9, 0) });
  play(motion, "idle", IDLE_MOTION.gap[0] + 1);
  assert.ok(Math.abs(motion.update(0, "idle", 9).tilt) > 0);
  const back = play(motion, "active", 1);
  assert.equal(motion.current, null);
  assert.ok(Math.abs(back[0].tilt) > 0, "eases, not snaps");
  assert.ok(Math.abs(back.at(-1).tilt) < 0.05 * DEG);

  const glancing = new IdleMotion({ random: scripted(0) });
  play(glancing, "idle", IDLE_MOTION.gap[0] + 0.1);
  assert.equal(glancing.update(1 / 60, "active", 0).glance, null);
});

test("a new idle period waits for a fresh gap, and invalid deltas hold the pose", () => {
  const motion = new IdleMotion({ random: scripted(0) });
  play(motion, "idle", IDLE_MOTION.gap[0] - 1);
  play(motion, "active", 1);
  assert.ok(play(motion, "idle", IDLE_MOTION.gap[0] - 0.1).every(isRest), "the gap restarts after activity");
  const still = new IdleMotion({ random: scripted(0) });
  for (const delta of [Number.NaN, -1, Number.POSITIVE_INFINITY]) assert.ok(isRest(still.update(delta, "idle", 0)));
  assert.equal(still.current, null);
});

// ---- the stretch into sleepy ----

test("the stretch into sleepy arches back, lifts the head and shoulders, then settles", () => {
  const motion = new IdleMotion({ random: seeded() });
  const poses = play(motion, "stretching", IDLE_TIMING.stretch);
  const mid = poses[Math.round(poses.length / 2)];
  assert.ok(mid.back > IDLE_MOTION.stretch.back * 0.7);
  assert.ok(mid.headPitch > IDLE_MOTION.stretch.headPitch * 0.7);
  assert.ok(mid.shoulders > IDLE_MOTION.stretch.shoulders * 0.7);
  assert.equal(motion.current, null, "no other action during the stretch");
  const settled = play(motion, "sleepy", 1.5);
  assert.ok(ANGLES.every((k) => Math.abs(settled.at(-1)[k]) < 0.05 * DEG));
});

test("she yawns slowly during that stretch: about three seconds, open then closed", () => {
  const motion = new IdleMotion({ random: seeded() });
  const yawn = play(motion, "stretching", IDLE_TIMING.stretch).map((p) => p.yawn);
  const peakAt = yawn.indexOf(Math.max(...yawn));
  assert.ok(yawn[peakAt] > 0.9, `opens fully (${yawn[peakAt].toFixed(2)})`);
  assert.ok(yawn[Math.round(0.34 * 60)] < 0.15, "opens slowly, not in the usual 0.34 s");
  assert.ok(peakAt / 60 >= 1.2, "still opening after 1.2 s");
  const { open, hold, close } = IDLE_MOTION.yawn;
  assert.ok(open + hold + close >= 2.5 && open + hold + close <= IDLE_TIMING.stretch);
  for (let i = 1; i < yawn.length; i += 1) assert.ok(Math.abs(yawn[i] - yawn[i - 1]) < 0.03, `smooth at frame ${i}`);
  assert.ok(play(motion, "sleepy", 1.5).at(-1).yawn < 0.01, "mouth closed again once she is sleepy");
});

test("no yawn while active or waking, and a block mid-yawn closes the mouth smoothly", () => {
  for (const state of ["active", "waking"]) {
    const motion = new IdleMotion({ random: seeded() });
    assert.ok(play(motion, state, 30, { fps: 10 }).every((p) => p.yawn === 0), state);
  }
  const motion = new IdleMotion({ random: seeded() });
  play(motion, "stretching", 1.6);
  const back = play(motion, "active", 1.5);
  assert.ok(back[0].yawn > 0.3, "eases, not snaps");
  assert.ok(back.at(-1).yawn < 0.01);
});

// ---- the hand under her chin while she yawns (#270) ----

test("her hand rises under her chin as the yawn opens and is down again by the end of the stretch", () => {
  const motion = new IdleMotion({ random: seeded() });
  const poses = play(motion, "stretching", IDLE_TIMING.stretch);
  const hand = poses.map((p) => p.yawnHand);
  const yawn = poses.map((p) => p.yawn);
  assert.ok(hand[0] < 0.01, "starts at rest");
  const handPeak = hand.indexOf(Math.max(...hand));
  assert.ok(hand[handPeak] > 0.9, `reaches the chin (${hand[handPeak].toFixed(2)})`);
  const up = (values) => values.findIndex((value) => value > 0.9);
  assert.ok(up(hand) < up(yawn), "the hand is up before her mouth is wide open");
  const { open, hold } = IDLE_MOTION.yawn;
  assert.ok(hand[Math.round((open + hold) * 60) - 1] > 0.9, "held while the mouth holds open");
  for (let i = 1; i < hand.length; i += 1) assert.ok(Math.abs(hand[i] - hand[i - 1]) < 0.03, `smooth at frame ${i}`);
  assert.ok(play(motion, "sleepy", 1.5).at(-1).yawnHand < 0.01, "lowered again once she is sleepy");
  assert.ok(hand.every((value) => value >= 0 && value <= 1), "a 0-1 weight");
});

test("the stretch-and-yawn action raises her hand too, awake and asleep", () => {
  for (const { kind, poses } of [awake("stretch-yawn"), asleep("stretch-yawn")]) {
    assert.equal(kind, "stretch-yawn");
    assert.ok(peak(poses, "yawnHand") > 0.9, "hand under her chin");
    assert.ok(poses.at(-1).yawnHand < 0.01, "and back down");
  }
});

test("only the yawn raises her hand: the sneeze's open mouth and other actions leave it down", () => {
  for (const name of NAMES.filter((action) => action !== "stretch-yawn")) {
    assert.equal(peak(awake(name).poses, "yawnHand"), 0, name);
  }
  assert.ok(peak(awake("sneeze").poses, "yawn") > 0.1, "the sneeze still opens her mouth");
});

test("no raised hand while active or waking, and a block mid-yawn lowers it smoothly", () => {
  for (const state of ["active", "waking"]) {
    const motion = new IdleMotion({ random: seeded() });
    assert.ok(play(motion, state, 30, { fps: 10 }).every((p) => p.yawnHand === 0), state);
  }
  const motion = new IdleMotion({ random: seeded() });
  play(motion, "stretching", 1.6);
  const back = play(motion, "active", 3);
  assert.ok(back[0].yawnHand > 0.5, "eases, not snaps");
  for (let i = 1; i < back.length; i += 1) assert.ok(back[i].yawnHand <= back[i - 1].yawnHand + 1e-12, "only goes down");
  assert.equal(back.at(-1).yawnHand, 0, "settles exactly at rest");
});

// ---- asleep ----

test("an action plays on every interval while sleepy, then she settles", () => {
  const motion = new IdleMotion({ random: scripted(rollFor("stretch-yawn")) });
  assert.ok(play(motion, "sleepy", 29.9, { every: 30 }).every(isRest), "nothing before the first interval");
  const first = play(motion, "sleepy", IDLE_TIMING.stretch + 1.6, { from: 29.9, every: 30 });
  assert.equal(motion.sleepAction, "stretch-yawn");
  assert.ok(peak(first, "back") > IDLE_MOTION.stretch.back * 0.7 && peak(first, "yawn") > 0.9);
  assert.ok(first.at(-1).back < 0.05 * DEG && first.at(-1).yawn < 0.01, "then settles");
  assert.ok(peak(play(motion, "sleepy", IDLE_TIMING.stretch, { from: 59.9, every: 30 }), "yawn") > 0.9, "again at 60 s");
});

/** What each action visibly does, by name. */
const SHOWS = {
  glance: (poses) => poses.some((p) => p.glance),
  "tilt-left": (poses) => signedPeak(poses, "tilt") > IDLE_MOTION.tilt.angle * 0.8,
  "tilt-right": (poses) => signedPeak(poses, "tilt") < -IDLE_MOTION.tilt.angle * 0.8,
  "shrug-left": (poses) => peak(poses, "shoulderLeft") > IDLE_MOTION.shrug.angle * 0.8 && peak(poses, "shoulderRight") === 0,
  "shrug-right": (poses) => peak(poses, "shoulderRight") > IDLE_MOTION.shrug.angle * 0.8 && peak(poses, "shoulderLeft") === 0,
  "shrug-both": (poses) => peak(poses, "shoulderLeft") > IDLE_MOTION.shrug.angle * 0.8 && peak(poses, "shoulderRight") > IDLE_MOTION.shrug.angle * 0.8,
  sigh: (poses) => peak(poses, "chest") > IDLE_MOTION.sigh.chest * 0.8,
  "stretch-yawn": (poses) => peak(poses, "yawn") > 0.9,
  nod: (poses) => Math.min(...poses.map((p) => p.headPitch)) < -IDLE_MOTION.nod.angle * 0.8,
  sneeze: (poses) => peak(poses, "squint") > 0.9 && Math.min(...poses.map((p) => p.headPitch)) < -3 * DEG,
  "wink-left": (poses) => peak(poses, "winkLeft") > 0.9 && peak(poses, "winkRight") === 0,
  "wink-right": (poses) => peak(poses, "winkRight") > 0.9 && peak(poses, "winkLeft") === 0,
  "look-around": (poses) => poses.some((p) => p.glance && p.glance.x < -0.4) && poses.some((p) => p.glance && p.glance.x > 0.4),
  shiver: (poses) => peak(poses, "shiverWave") > 0.3 * DEG,
  hiccup: (poses) => peak(poses, "surprise") > 0.4 && peak(poses, "shoulders") > 1.5 * DEG,
  "nodding-off": (poses) => Math.min(...poses.map((p) => p.headPitch)) < -4 * DEG && peak(poses, "surprise") > 0.3,
  "humming-bob": (poses) => peak(poses, "bobPitch") > 0.5 * DEG && peak(poses, "smile") > 0.2,
  "contented-smile": (poses) => peak(poses, "smile") > 0.9,
  "eyebrow-raise": (poses) => peak(poses, "browRaise") > 0.9,
  "deep-breath": (poses) => peak(poses, "chest") > 1.5 * DEG,
  sniffle: (poses) => peak(poses, "headPitch") > 0.8 * DEG && peak(poses, "squint") > 0.15,
  "neck-roll": (poses) => peak(poses, "headPitch") > 2 * DEG && peak(poses, "tilt") > 1.5 * DEG,
  "weight-shift": (poses) => peak(poses, "lean") > 2 * DEG,
  "shy-look-away": (poses) => peak(poses, "shy") > 0.9 && poses.some((p) => p.glance && p.glance.y > 0.3),
  hop: (poses) => Math.max(...poses.map((p) => p.hop)) > 0.8 && Math.min(...poses.map((p) => p.hop)) < -0.5,
  "tongue-out": (poses) => peak(poses, "tongueOut") > 0.99,
  "tongue-peek": (poses) => peak(poses, "tonguePeek") > 0.99,
  tehepero: (poses) => peak(poses, "tongueOut") > 0.99 && peak(poses, "winkRight") > 0.99,
};

test("every action also plays while asleep, the happy hop included", () => {
  for (const name of NAMES) {
    const { kind, poses } = asleep(name);
    assert.equal(kind, name);
    assert.ok(SHOWS[name](poses), `${name} shows while asleep`);
    assert.ok(isRest(play(new IdleMotion(), "sleepy", 0.1)[0]));
  }
});

test("each sleepy interval picks its action at random from all of them", () => {
  const motion = new IdleMotion({ random: seeded(5) });
  const seen = new Set();
  for (let k = 1; k <= 300; k += 1) {
    play(motion, "sleepy", 0.1, { from: k * 20 - 0.05, every: 20 });
    seen.add(motion.sleepAction);
  }
  assert.deepEqual([...seen].sort(), [...NAMES].sort());
});

test("a new sleepy period starts its interval count again", () => {
  const motion = new IdleMotion({ random: scripted(rollFor("stretch-yawn")) });
  play(motion, "sleepy", 1, { from: 29.9, every: 30 });
  motion.update(1 / 60, "waking", 0, 30);
  assert.equal(motion.sleepAction, null);
  const again = play(motion, "sleepy", 29.9, { every: 30 }).slice(90); // the interrupted yawn eases shut first
  assert.ok(again.every((p) => p.yawn < 0.01 && p.back < 0.05 * DEG), "waits a full interval again");
});

test("an interval of 0 means no actions while asleep, only the stretch before sleepy", () => {
  const motion = new IdleMotion({ random: seeded() });
  assert.ok(play(motion, "sleepy", 300, { fps: 10, every: 0 }).every(isRest));
});

// ---- choosing actions ----

test("only the ticked actions play, awake and asleep; unknown names are ignored", () => {
  const motion = new IdleMotion({ random: seeded(4) });
  motion.setActions(["shrug-left", "made-up"]);
  assert.deepEqual(motion.actions, ["shrug-left"]);
  const kinds = new Set();
  for (let i = 1; i <= 600 * 10; i += 1) {
    motion.update(0.1, "idle", i / 10);
    if (motion.current) kinds.add(motion.current.kind);
  }
  assert.deepEqual([...kinds], ["shrug-left"]);
  for (let k = 1; k <= 10; k += 1) {
    play(motion, "sleepy", 0.1, { from: k * 20 - 0.05, every: 20 });
    assert.equal(motion.sleepAction, "shrug-left");
  }
});

test("ticked actions keep their relative chances", () => {
  const pick = (roll) => {
    const motion = new IdleMotion({ random: scripted(0, roll, 0.9, 0) });
    motion.setActions(["glance", "tilt-left", "sigh"]);
    motion.update(IDLE_MOTION.gap[0] + 0.01, "idle", 0);
    return motion.current?.kind;
  };
  // Derived from the weights, so a change to the mix doesn't break this test.
  const w = (name) => ACTIONS[name].weight;
  const total = w("glance") + w("tilt-left") + w("sigh");
  assert.equal(pick(w("glance") / total - 0.01), "glance");
  assert.equal(pick(w("glance") / total + 0.01), "tilt-left");
  assert.equal(pick((w("glance") + w("tilt-left")) / total + 0.01), "sigh");
});

test("with nothing ticked she stays still, awake and asleep", () => {
  const motion = new IdleMotion({ random: seeded(4) });
  motion.setActions([]);
  assert.ok(play(motion, "idle", 600, { fps: 10 }).every(isRest));
  assert.ok(play(motion, "sleepy", 300, { fps: 10, every: 20 }).every(isRest));
  assert.equal(motion.current, null);
  assert.equal(motion.sleepAction, null);
});

/** A checkbox double with change listeners. */
function checkbox(checked) {
  const listeners = [];
  return {
    checked,
    addEventListener: (type, fn) => { if (type === "change") listeners.push(fn); },
    set(value) { this.checked = value; for (const fn of listeners) fn(); },
  };
}
function storage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), map };
}

test("the panel ticks every action by default", () => {
  const motion = new IdleMotion();
  const boxes = Object.fromEntries(NAMES.map((name) => [name, checkbox(false)]));
  bindActionSettings(motion, boxes, { local: storage() });
  assert.ok(Object.values(boxes).every((box) => box.checked));
  assert.deepEqual(motion.actions, NAMES);
});

test("unticking actions saves the choice and restores it after a reload", () => {
  const local = storage();
  const first = new IdleMotion();
  const boxes = Object.fromEntries(NAMES.map((name) => [name, checkbox(true)]));
  bindActionSettings(first, boxes, { local });
  boxes["shrug-both"].set(false);
  boxes.nod.set(false);
  const kept = NAMES.filter((name) => name !== "shrug-both" && name !== "nod");
  assert.deepEqual(first.actions, kept);
  assert.deepEqual(JSON.parse(local.map.get(ACTIONS_KEY)), kept);

  const next = new IdleMotion();
  const again = Object.fromEntries(NAMES.map((name) => [name, checkbox(true)]));
  bindActionSettings(next, again, { local });
  assert.deepEqual(next.actions, kept);
  assert.equal(again["shrug-both"].checked, false);
  assert.equal(again["shrug-left"].checked, true);
});

test("corrupt or blocked storage keeps every action", () => {
  for (const local of [storage({ [ACTIONS_KEY]: "{oops" }), storage({ [ACTIONS_KEY]: "42" }),
    { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } }]) {
    const motion = new IdleMotion();
    bindActionSettings(motion, {}, { local });
    assert.deepEqual(motion.actions, NAMES);
  }
});

// Manual play (#164): the Animation actions buttons play one action on demand.

/** Step one frame at 60 fps in a state; stateTime is not used by manual play. */
const frame = (motion, state = "active", every = 0) => motion.update(1 / 60, state, 0, every);

test("each action plays once on demand while active, shows, then settles back to rest", () => {
  for (const name of NAMES) {
    const motion = new IdleMotion({ random: scripted(0.9) });
    assert.equal(motion.play(name), true, name);
    assert.equal(motion.playing, name);
    const poses = play(motion, "active", 6);
    assert.ok(SHOWS[name](poses), `${name} shows`);
    assert.equal(motion.playing, null, `${name} ends`);
    assert.ok(isRest(play(motion, "active", 1).at(-1)), `${name} settles`);
  }
});

test("manual actions stay within their limits and move smoothly, in every state they may play in", () => {
  for (const state of ["active", "idle", "sleepy"]) {
    for (const name of NAMES) {
      const motion = new IdleMotion({ random: scripted(0.9) });
      motion.play(name);
      let previous = motion.update(0, state, 0);
      for (let i = 1; i <= 6 * 60; i += 1) {
        const pose = motion.update(1 / 60, state, i / 60);
        assert.ok(Math.abs(pose.tilt) <= IDLE_MOTION.tilt.angle + 1e-9, `${state} ${name} tilt`);
        assert.ok(pose.yawn >= 0 && pose.yawn <= 1, `${state} ${name} yawn`);
        // The sneeze snap is meant to be quick: its own limit is 0.6° per frame.
        const limit = (ACTIONS[name].quick ? 0.6 : 0.25) * DEG;
        for (const key of ANGLES) {
          assert.ok(Math.abs(pose[key] - previous[key]) < limit, `${state} ${name} ${key} jumped at frame ${i}`);
        }
        assert.ok(Math.abs(pose.yawn - previous.yawn) < 0.03, `${state} ${name} yawn jumped at frame ${i}`);
        previous = { ...pose };
      }
    }
  }
});

test("unknown or empty names are ignored and change nothing", () => {
  const motion = new IdleMotion();
  for (const name of ["", "dance", "__proto__", "constructor", undefined, null]) {
    assert.equal(motion.play(name), false, String(name));
    assert.equal(motion.toggle(name), null, String(name));
  }
  assert.equal(motion.playing, null);
  assert.ok(isRest(frame(motion)));
});

test("a second click on the same button stops it; another button switches without a jump", () => {
  const motion = new IdleMotion({ random: scripted(0.9) });
  assert.equal(motion.toggle("tilt-left"), "playing");
  play(motion, "active", 1.5);
  assert.equal(motion.toggle("tilt-left"), "stopped");
  assert.equal(motion.playing, null);
  const back = play(motion, "active", 1);
  assert.ok(back[0].tilt > 0, "eases back, not snaps");
  assert.ok(Math.abs(back.at(-1).tilt) < 0.05 * DEG);

  motion.toggle("tilt-left");
  play(motion, "active", 1.5);
  const before = frame(motion).tilt;
  assert.equal(motion.toggle("tilt-right"), "playing");
  assert.equal(motion.playing, "tilt-right");
  const after = frame(motion).tilt;
  assert.ok(Math.abs(after - before) < 0.25 * DEG, "switch blends from the current pose");
  assert.ok(signedPeak(play(motion, "active", 3), "tilt") < -IDLE_MOTION.tilt.angle * 0.8, "then tilts right");
});

test("stop() eases back to rest and drops a glance at once", () => {
  const motion = new IdleMotion({ random: scripted(0.9) });
  motion.play("glance");
  play(motion, "active", 1);
  motion.play("sigh");
  play(motion, "active", 1);
  motion.stop();
  assert.equal(motion.playing, null);
  const back = play(motion, "active", 2);
  assert.equal(back[0].glance, null);
  assert.ok(back[0].chest > 0, "eases, not snaps");
  assert.ok(isRest(back.at(-1)));
});

test("a manual action replaces the idle auto action, and auto play waits a fresh gap after it", () => {
  const motion = new IdleMotion({ random: scripted(0, rollFor("tilt-left"), 0.9, 0) });
  play(motion, "idle", IDLE_MOTION.gap[0] + 0.5);
  assert.equal(motion.current?.kind, "tilt-left");
  motion.play("tilt-right");
  assert.equal(motion.current, null, "the auto action gives way");
  const length = motion.manual.duration;
  assert.ok(signedPeak(play(motion, "idle", length + 0.05), "tilt") < 0, "only the manual tilt shows");
  assert.equal(motion.playing, null);
  const quiet = play(motion, "idle", IDLE_MOTION.gap[0] - 0.5);
  assert.equal(motion.current, null, "no auto action straight after");
  assert.ok(isRest(quiet.at(-1)));
});

test("a manual action overrides the sleep action while asleep", () => {
  const motion = new IdleMotion({ random: scripted(rollFor("tilt-left"), 0.9) });
  play(motion, "sleepy", 30.5, { every: 30 });
  assert.equal(motion.sleepAction, "tilt-left");
  motion.play("nod");
  const poses = play(motion, "sleepy", 2, { from: 30.5, every: 30 });
  assert.ok(Math.abs(poses.at(-1).tilt) < 0.05 * DEG, "the sleep tilt eases away");
  assert.ok(SHOWS.nod(poses));
});

test("the stretch into sleepy and waking up end a manual action", () => {
  for (const state of ["stretching", "waking"]) {
    const motion = new IdleMotion({ random: scripted(0.9) });
    motion.play("shrug-both");
    play(motion, "active", 1);
    frame(motion, state);
    assert.equal(motion.playing, null, state);
  }
});

test("manual play never touches the ticked actions or the stored choice", () => {
  const motion = new IdleMotion();
  motion.setActions(["sigh"]);
  for (const name of NAMES) motion.play(name);
  assert.deepEqual(motion.actions, ["sigh"]);
});

test("the buttons wait for the model, idle on, no block, no held pose and a calm state", () => {
  const ok = { loaded: true, idleEnabled: true, blocked: false, held: false, state: "active" };
  assert.equal(manualPlayBlocked(ok), null);
  for (const state of ["active", "idle", "sleepy"]) assert.equal(manualPlayBlocked({ ...ok, state }), null, state);
  assert.match(manualPlayBlocked({ ...ok, loaded: false }), /model/i);
  assert.match(manualPlayBlocked({ ...ok, idleEnabled: false }), /idle/i);
  assert.match(manualPlayBlocked({ ...ok, blocked: true }), /busy|speech|thinking/i);
  assert.match(manualPlayBlocked({ ...ok, held: true }), /held|preview/i);
  assert.match(manualPlayBlocked({ ...ok, state: "stretching" }), /stretch/i);
  assert.match(manualPlayBlocked({ ...ok, state: "waking" }), /waking/i);
});

// ---- #149: a light sneeze ----

test("a light sneeze: breathe in with the head back, then a quick forward snap with eyes shut, then rest", () => {
  const { sneeze } = IDLE_MOTION;
  const { kind, poses } = awake("sneeze", sneeze.keys.at(-1) + 1.5);
  assert.equal(kind, "sneeze");
  const at = (seconds) => poses[Math.round(seconds * 60)];
  const snap = sneeze.keys[1];
  const before = at(snap - 0.05);
  assert.ok(before.headPitch > 2 * DEG, `head tips back while breathing in (${(before.headPitch / DEG).toFixed(1)}°)`);
  assert.ok(before.chest > 0.5 * DEG, "the chest rises with the breath in");
  assert.ok(before.yawn > 0.15 && before.yawn < 0.5, "the mouth opens a little: ha…");
  const after = poses.slice(Math.round(snap * 60), Math.round((snap + 0.6) * 60));
  assert.ok(Math.min(...after.map((p) => p.headPitch)) < -3 * DEG, "then the head snaps forward");
  assert.ok(Math.max(...after.map((p) => p.squint)) > 0.9, "with the eyes squeezed shut");
  assert.ok(Math.min(...after.map((p) => p.yawn)) < 0.05, "and the mouth closed: …choo");
  assert.ok(isRest(poses.at(-1)) || ANGLES.every((k) => Math.abs(poses.at(-1)[k]) < 0.05 * DEG), "back to rest");
  assert.ok(poses.at(-1).squint < 0.01 && poses.at(-1).yawn < 0.01, "eyes open and mouth closed again");
});

test("the sneeze snap is quick but never jumps", () => {
  const { poses } = awake("sneeze", IDLE_MOTION.sneeze.keys.at(-1) + 1);
  let fastest = 0;
  for (let i = 1; i < poses.length; i += 1) {
    for (const key of ANGLES) fastest = Math.max(fastest, Math.abs(poses[i][key] - poses[i - 1][key]));
    assert.ok(Math.abs(poses[i].squint - poses[i - 1].squint) < 0.12, `eyes close smoothly at frame ${i}`);
  }
  assert.ok(fastest > 0.25 * DEG, `quicker than the calm actions (${(fastest / DEG).toFixed(2)}° per frame)`);
  assert.ok(fastest < 0.6 * DEG, `but no visible jump (${(fastest / DEG).toFixed(2)}° per frame)`);
});

test("the sneeze is light: small angles, about two seconds", () => {
  const { sneeze } = IDLE_MOTION;
  const length = sneeze.keys.at(-1);
  assert.ok(length >= 1.6 && length <= 3, `${length} s`);
  assert.ok(Math.max(...sneeze.headPitch.map(Math.abs)) <= 6 * DEG, "head moves 6° at most");
  assert.equal(ACTION_LABELS.sneeze, "Light sneeze");
});

test("a sneeze can be played from its Animation actions button", () => {
  const motion = new IdleMotion({ random: seeded() });
  assert.equal(motion.play("sneeze"), true);
  assert.equal(motion.playing, "sneeze");
  const poses = play(motion, "active", IDLE_MOTION.sneeze.keys.at(-1));
  assert.ok(peak(poses, "squint") > 0.9);
});

// ---- #149 part 1: wink, look-around, shiver, hiccup, nodding off ----

test("face channels drive the chosen morphs: happy-arc winks by screen side, a little smile, wide eyes", () => {
  assert.deepEqual({ ...FACE_MORPHS.winkLeft }, { "ウィンク右": 1 }, "ウィンク右 closes the eye on the left of the screen");
  assert.deepEqual({ ...FACE_MORPHS.winkRight }, { "ウィンク": 1 }, "ウィンク closes the eye on the right of the screen");
  assert.deepEqual({ ...FACE_MORPHS.mouthLift }, { "口角上げ": 1 });
  assert.deepEqual({ ...FACE_MORPHS.surprise }, { "びっくり": 1 });
  assert.deepEqual({ ...FACE_MORPHS.squint }, { "まばたき": 1 });
  assert.deepEqual({ ...FACE_MORPHS.yawn }, { ...IDLE_MOTION.yawn.morphs });
});

test("a playful wink closes one eye with a little smile and a tilt toward it, then opens", () => {
  for (const [name, eye, other, sign] of [["wink-left", "winkLeft", "winkRight", 1], ["wink-right", "winkRight", "winkLeft", -1]]) {
    const { kind, poses } = awake(name, 3);
    assert.equal(kind, name);
    assert.ok(peak(poses, eye) > 0.9, `${name} closes its eye`);
    assert.ok(poses.every((p) => p[other] === 0), `${name} leaves the other eye open`);
    const lift = peak(poses, "mouthLift");
    assert.ok(lift > 0.4 && lift <= 0.5 + 1e-9, `${name} smiles a little (${lift.toFixed(2)})`);
    assert.equal(Math.sign(signedPeak(poses, "tilt")), sign, `${name} tilts toward the winking eye`);
    assert.ok(poses.at(-1)[eye] < 0.01 && Math.abs(poses.at(-1).tilt) < 0.05 * DEG, `${name} opens again`);
  }
});

test("look-around: the eyes drift left, then right, then back to the middle", () => {
  const { kind, poses } = awake("look-around", 7);
  assert.equal(kind, "look-around");
  const xs = poses.map((p) => (p.glance ? p.glance.x * p.glance.weight : 0));
  const leftAt = xs.findIndex((x) => x < -0.4);
  const rightAt = xs.findIndex((x) => x > 0.4);
  assert.ok(leftAt >= 0 && rightAt > leftAt, "left first, then right");
  assert.ok(Math.abs(xs.at(-1)) < 0.01, "back to the middle");
  for (let i = 1; i < xs.length; i += 1) assert.ok(Math.abs(xs[i] - xs[i - 1]) < 0.03, `drifts smoothly at frame ${i}`);
});

test("a little shiver: a fast small tremble that fades in and out", () => {
  const { kind, poses } = awake("shiver", 3);
  assert.equal(kind, "shiver");
  const wave = poses.map((p) => p.shiverWave);
  let crossings = 0;
  for (let i = 1; i < wave.length; i += 1) if (Math.sign(wave[i]) !== Math.sign(wave[i - 1]) && wave[i] !== 0) crossings += 1;
  assert.ok(crossings >= 8, `trembles back and forth (${crossings} crossings)`);
  assert.ok(peak(poses, "shiverWave") <= IDLE_MOTION.shiver.angle + 1e-9, "little");
  assert.ok(Math.abs(wave.at(-1)) < 1e-6, "stops");
  for (let i = 1; i < wave.length; i += 1) assert.ok(Math.abs(wave[i] - wave[i - 1]) < 0.6 * DEG, `no jump at frame ${i}`);
});

test("a hiccup: a quick little jolt up with wide eyes, then she settles", () => {
  const { kind, poses } = awake("hiccup", 2.5);
  assert.equal(kind, "hiccup");
  const shouldersAt = poses.findIndex((p) => p.shoulders > 1.5 * DEG);
  assert.ok(shouldersAt >= 0 && shouldersAt / 60 < 0.4, `jolts quickly (${(shouldersAt / 60).toFixed(2)} s)`);
  assert.ok(peak(poses, "surprise") > 0.4, "eyes widen");
  assert.ok(peak(poses, "chest") > 0.8 * DEG, "the chest jumps");
  assert.ok(poses.at(-1).shoulders < 0.05 * DEG && poses.at(-1).surprise < 0.01, "settles");
});

test("nodding off: the head droops slowly with heavy eyes, then jerks up wide awake", () => {
  const { kind, poses } = awake("nodding-off", 6);
  assert.equal(kind, "nodding-off");
  const lowest = poses.reduce((best, p, i) => (p.headPitch < poses[best].headPitch ? i : best), 0);
  assert.ok(poses[lowest].headPitch < -4 * DEG, "droops forward");
  assert.ok(lowest / 60 > 1.8, `slowly (${(lowest / 60).toFixed(2)} s)`);
  assert.ok(peak(poses.slice(0, lowest + 1), "squint") > 0.3, "eyes heavy while drooping");
  const after = poses.slice(lowest);
  assert.ok(Math.max(...after.map((p) => p.headPitch)) > 1 * DEG, "jerks up");
  assert.ok(peak(after, "surprise") > 0.3, "wide awake for a moment");
  assert.ok(isRest(poses.at(-1)) || ANGLES.every((k) => Math.abs(poses.at(-1)[k]) < 0.05 * DEG), "settles");
});

test("the quick actions are flagged and stay under 0.6° per frame; the rest stay calm", () => {
  const quick = NAMES.filter((name) => ACTIONS[name].quick);
  assert.deepEqual(quick, ["sneeze", "shiver", "hiccup", "nodding-off", "sniffle"]);
  for (const name of quick) {
    const { poses } = awake(name, 6);
    for (let i = 1; i < poses.length; i += 1) {
      for (const key of ANGLES) assert.ok(Math.abs(poses[i][key] - poses[i - 1][key]) < 0.6 * DEG, `${name} ${key} at ${i}`);
      for (const key of FACE) assert.ok(Math.abs(poses[i][key] - poses[i - 1][key]) < 0.12, `${name} ${key} at ${i}`);
    }
  }
});

test("every new action has a panel label", () => {
  assert.equal(ACTION_LABELS["wink-left"], "Wink left");
  assert.equal(ACTION_LABELS["wink-right"], "Wink right");
  assert.equal(ACTION_LABELS["look-around"], "Look around");
  assert.equal(ACTION_LABELS.shiver, "Little shiver");
  assert.equal(ACTION_LABELS.hiccup, "Hiccup");
  assert.equal(ACTION_LABELS["nodding-off"], "Nodding off");
});

// ---- #149 part 2: humming bob, contented smile, eyebrow raise, deep breath ----

test("the smile and the eyebrow raise are the user's picks from the grid", () => {
  assert.deepEqual({ ...FACE_MORPHS.smile }, { "笑い": 0.5, "にこり": 0.6, "口角上げ": 0.6 }, "B: soft smiling eyes");
  assert.deepEqual({ ...FACE_MORPHS.browRaise }, { "上": 0.8, "びっくり": 0.3 }, "G: curious");
});

test("a humming bob: a gentle rhythmic head bob and sway with a soft smile, then still", () => {
  const { kind, poses } = awake("humming-bob", IDLE_MOTION.hum.duration + 1.5);
  assert.equal(kind, "humming-bob");
  const bob = poses.map((p) => p.bobPitch);
  let crossings = 0;
  for (let i = 1; i < bob.length; i += 1) if (Math.sign(bob[i]) !== Math.sign(bob[i - 1]) && bob[i] !== 0) crossings += 1;
  assert.ok(crossings >= 8, `bobs to a beat (${crossings} crossings)`);
  assert.ok(peak(poses, "bobPitch") <= IDLE_MOTION.hum.pitch + 1e-9 && peak(poses, "bobRoll") <= IDLE_MOTION.hum.roll + 1e-9, "gentle");
  assert.ok(peak(poses, "bobRoll") > 0.3 * DEG, "sways a little too");
  assert.ok(peak(poses, "smile") > 0.2 && peak(poses, "smile") < 0.5, "a soft smile while humming");
  assert.ok(isRest(poses.at(-1)) || (Math.abs(poses.at(-1).bobPitch) < 1e-6 && poses.at(-1).smile < 0.01), "then still");
});

test("a contented smile eases in, holds, and eases out", () => {
  const { kind, poses } = awake("contented-smile", IDLE_MOTION.contented.keys.at(-1) + 1);
  assert.equal(kind, "contented-smile");
  const held = poses.filter((p) => p.smile > 0.9).length / 60;
  assert.ok(held >= 1.2, `holds the smile (${held.toFixed(2)} s)`);
  assert.ok(poses.at(-1).smile < 0.01, "eases out");
});

test("an eyebrow raise: a curious 'oh?' with a small head tilt", () => {
  const { kind, poses } = awake("eyebrow-raise", IDLE_MOTION.browRaise.keys.at(-1) + 1);
  assert.equal(kind, "eyebrow-raise");
  assert.ok(peak(poses, "browRaise") > 0.9, "brows up");
  assert.ok(peak(poses, "tilt") > 1 * DEG && peak(poses, "tilt") <= IDLE_MOTION.tilt.angle + 1e-9, "tilts a little");
  assert.ok(poses.at(-1).browRaise < 0.01, "brows down again");
});

test("a deep breath is slower and fuller than a sigh, with relaxed eyes on the way out", () => {
  const { kind, poses } = awake("deep-breath", IDLE_MOTION.deepBreath.keys.at(-1) + 1.5);
  assert.equal(kind, "deep-breath");
  const topAt = poses.reduce((best, p, i) => (p.chest > poses[best].chest ? i : best), 0);
  assert.ok(topAt / 60 > IDLE_MOTION.sigh.inhale + 0.4, `breathes in longer than a sigh (top at ${(topAt / 60).toFixed(2)} s)`);
  assert.ok(peak(poses, "chest") > 1.5 * DEG, "a full breath");
  assert.ok(peak(poses, "shoulders") > IDLE_MOTION.sigh.shoulders, "shoulders rise more than in a sigh");
  assert.ok(peak(poses.slice(topAt), "squint") > 0.2, "eyes relax on the way out");
  assert.ok(ANGLES.every((k) => Math.abs(poses.at(-1)[k]) < 0.05 * DEG) && poses.at(-1).squint < 0.01, "back to rest");
});

test("part 2 actions are calm, not quick", () => {
  for (const name of ["humming-bob", "contented-smile", "eyebrow-raise", "deep-breath"]) {
    assert.ok(!ACTIONS[name].quick, name);
    const { poses } = awake(name, 6);
    for (let i = 1; i < poses.length; i += 1) {
      for (const key of ANGLES) assert.ok(Math.abs(poses[i][key] - poses[i - 1][key]) < 0.25 * DEG, `${name} ${key} at ${i}`);
    }
  }
});

test("part 2 actions have panel labels", () => {
  assert.equal(ACTION_LABELS["humming-bob"], "Humming bob");
  assert.equal(ACTION_LABELS["contented-smile"], "Contented smile");
  assert.equal(ACTION_LABELS["eyebrow-raise"], "Eyebrow raise");
  assert.equal(ACTION_LABELS["deep-breath"], "Deep breath");
});

// ---- #149 part 3: sniffle, neck roll, weight shift, shy look-away ----

test("the shy face is the user's pick C, a shy giggle (the model has no blush morph)", () => {
  assert.deepEqual({ ...FACE_MORPHS.shy }, { "笑い": 0.35, "困る": 0.4 });
});

test("a sniffle: two quick little sniffs, then still", () => {
  const { kind, poses } = awake("sniffle", 3);
  assert.equal(kind, "sniffle");
  const pitch = poses.map((p) => p.headPitch);
  let sniffs = 0;
  for (let i = 1; i < pitch.length - 1; i += 1) {
    if (pitch[i] > 0.6 * DEG && pitch[i] >= pitch[i - 1] && pitch[i] > pitch[i + 1]) sniffs += 1;
  }
  assert.equal(sniffs, 2, "two sniffs");
  assert.ok(peak(poses, "chest") > 0.3 * DEG && peak(poses, "squint") > 0.15, "the chest lifts and the eyes narrow a little");
  assert.ok(ANGLES.every((k) => Math.abs(poses.at(-1)[k]) < 0.05 * DEG) && poses.at(-1).squint < 0.01, "still again");
});

test("a neck roll: the head circles slowly through back, side, forward and side", () => {
  const { kind, poses } = awake("neck-roll", IDLE_MOTION.neckRoll.duration + 1.5);
  assert.equal(kind, "neck-roll");
  assert.ok(Math.max(...poses.map((p) => p.headPitch)) > 2 * DEG, "tips back");
  assert.ok(Math.min(...poses.map((p) => p.headPitch)) < -2 * DEG, "and forward");
  assert.ok(Math.max(...poses.map((p) => p.tilt)) > 1.5 * DEG && Math.min(...poses.map((p) => p.tilt)) < -1.5 * DEG, "to both sides");
  assert.ok(ANGLES.every((k) => Math.abs(poses.at(-1)[k]) < 0.05 * DEG), "back to rest");
});

test("a weight shift leans to one side and holds, the head staying level, then returns", () => {
  for (const [dirRoll, sign] of [[0.1, -1], [0.9, 1]]) {
    const motion = new IdleMotion({ random: scripted(0, rollFor("weight-shift"), dirRoll, 0) });
    play(motion, "idle", IDLE_MOTION.gap[0] + 0.02);
    assert.equal(motion.current?.kind, "weight-shift");
    const poses = play(motion, "idle", IDLE_MOTION.weightShift.duration[1] + 1.5);
    const lean = signedPeak(poses, "lean");
    assert.equal(Math.sign(lean), sign, "leans to the picked side");
    assert.ok(Math.abs(lean) > 2 * DEG && Math.abs(lean) <= IDLE_MOTION.weightShift.lean + 1e-9);
    assert.equal(Math.sign(signedPeak(poses, "tilt")), -sign, "the head tilts back the other way to stay level");
    const held = poses.filter((p) => Math.abs(p.lean) > 2 * DEG).length / 60;
    assert.ok(held >= 1.5, `holds the lean (${held.toFixed(2)} s)`);
    assert.ok(Math.abs(poses.at(-1).lean) < 0.05 * DEG, "returns");
  }
});

test("a shy look-away: eyes and head drop to one side with a shy giggle, then come back", () => {
  const { kind, poses } = awake("shy-look-away", IDLE_MOTION.shy.duration + 1.5);
  assert.equal(kind, "shy-look-away");
  const looked = poses.filter((p) => p.glance && p.glance.weight > 0.9);
  assert.ok(looked.length > 0 && looked.every((p) => p.glance.y > 0.3 && Math.abs(p.glance.x) > 0.3), "looks down and away");
  assert.ok(Math.min(...poses.map((p) => p.headPitch)) < -2 * DEG, "head dips");
  assert.ok(peak(poses, "shy") > 0.9, "shy giggle");
  assert.equal(poses.at(-1).glance, null);
  assert.ok(poses.at(-1).shy < 0.01, "face back to rest");
});

test("part 3 calm actions stay under 0.25° per frame", () => {
  for (const name of ["neck-roll", "weight-shift", "shy-look-away"]) {
    assert.ok(!ACTIONS[name].quick, name);
    const { poses } = awake(name, 7);
    for (let i = 1; i < poses.length; i += 1) {
      for (const key of ANGLES) assert.ok(Math.abs(poses[i][key] - poses[i - 1][key]) < 0.25 * DEG, `${name} ${key} at ${i}`);
    }
  }
});

test("part 3 actions have panel labels", () => {
  assert.equal(ACTION_LABELS.sniffle, "Sniffle");
  assert.equal(ACTION_LABELS["neck-roll"], "Neck roll");
  assert.equal(ACTION_LABELS["weight-shift"], "Weight shift");
  assert.equal(ACTION_LABELS["shy-look-away"], "Shy look-away");
});

// ---- #149 part 3 follow-up: a bigger, balanced neck roll; a breathing mouth ----

test("the neck roll is noticeable and even: about ±3-4° each way at full size", () => {
  const { poses } = awake("neck-roll", IDLE_MOTION.neckRoll.duration + 1.5);
  const pitches = poses.map((p) => p.headPitch);
  const tilts = poses.map((p) => p.tilt);
  const headBone = 0.6; // the head bone takes 60 % of headPitch, the neck 40 %
  const up = Math.max(...pitches) * headBone, down = -Math.min(...pitches) * headBone;
  const left = Math.max(...tilts), right = -Math.min(...tilts);
  for (const [name, value] of Object.entries({ up, down, left, right })) {
    assert.ok(value >= 3 * DEG && value <= 4.5 * DEG, `${name} ${(value / DEG).toFixed(2)}° on the head`);
  }
  assert.ok(Math.abs(up - down) < 0.3 * DEG, "back and forward match");
  assert.ok(Math.abs(left - right) < 0.3 * DEG, "both sides match");
});

test("the sigh's mouth parts a little on the breath in and opens with お on the breath out", () => {
  assert.deepEqual({ ...FACE_MORPHS.exhale }, { "お": 1 });
  const { inhale, exhale } = IDLE_MOTION.sigh;
  const { poses } = awake("sigh", inhale + exhale + 1);
  const during = (from, to) => poses.slice(Math.round(from * 60), Math.round(to * 60));
  const breathIn = peak(during(0, inhale), "exhale");
  const breathOut = peak(during(inhale, inhale + exhale), "exhale");
  assert.ok(breathIn > 0.08 && breathIn < 0.25, `parts a little breathing in (${breathIn.toFixed(2)})`);
  assert.ok(breathOut > 0.3 && breathOut <= 0.4, `opens more breathing out (${breathOut.toFixed(2)})`);
  assert.ok(poses.at(-1).exhale < 0.01, "closes again");
});

test("the deep breath breathes in, then out through an open mouth", () => {
  const { keys } = IDLE_MOTION.deepBreath;
  const { poses } = awake("deep-breath", keys.at(-1) + 1.5);
  const during = (from, to) => poses.slice(Math.round(from * 60), Math.round(to * 60));
  const breathIn = peak(during(0, keys[1]), "exhale");
  const breathOut = peak(during(keys[2], keys.at(-1)), "exhale");
  assert.ok(breathIn > 0.08 && breathIn < 0.25, `parts a little breathing in (${breathIn.toFixed(2)})`);
  assert.ok(breathOut > 0.3 && breathOut <= 0.4, `opens more breathing out (${breathOut.toFixed(2)})`);
  assert.ok(poses.at(-1).exhale < 0.01, "closes again");
});

// Blender poses as idle actions (#49): a VPD pose can be picked like any other
// action. IdleMotion only decides when; main.js plays it through HeldPose.
test("an external action is picked like a share-1 action and named while it plays", () => {
  const glance = ACTIONS.glance.weight;
  // glance (share 1) and the pose (share 1) split the roll evenly.
  const motion = new IdleMotion({ random: scripted(0, 0.75) });
  motion.setActions(["glance"]);
  motion.setExternalActions({ "wink-v-sign": { share: 1, duration: 4.8 } });
  assert.equal(motion.externalPlaying, null);
  play(motion, "idle", IDLE_MOTION.gap[0] + 0.1);
  assert.equal(motion.externalPlaying, "wink-v-sign");
  assert.ok(Math.abs(motion.externalWeight("wink-v-sign") - glance) < 1e-12);
  const poses = play(motion, "idle", 4);
  for (const pose of poses) for (const key of ANGLES) assert.equal(Math.abs(pose[key]), 0, `${key} stays still`);
  play(motion, "idle", 1);
  assert.equal(motion.externalPlaying, null, "over after its duration");
});

test("an external action can be picked while asleep too", () => {
  const motion = new IdleMotion({ random: scripted(0.5) });
  motion.setActions([]);
  motion.setExternalActions({ "wink-v-sign": { share: 1, duration: 4.8 } });
  play(motion, "sleepy", 61, { every: 60 });
  assert.equal(motion.externalPlaying, "wink-v-sign");
});

test("clearing the external actions stops them being picked", () => {
  const motion = new IdleMotion({ random: scripted(0.5) });
  motion.setActions([]);
  motion.setExternalActions({ "wink-v-sign": { share: 1, duration: 4.8 } });
  motion.setExternalActions({});
  play(motion, "idle", IDLE_MOTION.gap[1] + 1);
  assert.equal(motion.externalPlaying, null);
});

// ---- #282: gestures while speaking: yes nod, head shake, bow, lean in ----

const GESTURES = ["nod-yes", "shake-no", "bow-small", "lean-in"];
/** Everything speech may play from this file: the gestures and the happy hop, which idle may also pick. */
const SPEECH_BODY = [...GESTURES, "hop"];

/** Play a gesture as speech would, from rest, for some seconds while active. */
function gesture(name, seconds) {
  const motion = new IdleMotion();
  assert.equal(motion.play(name, "speech"), true, name);
  assert.equal(motion.playingSource, "speech", name);
  return { motion, poses: play(motion, "active", seconds) };
}

/** How many times `values` dips below `deep` after coming back above `shallow` (both negative). */
function dips(values, deep, shallow) {
  let count = 0;
  let up = true;
  for (const value of values) {
    if (up && value < deep) {
      count += 1;
      up = false;
    } else if (!up && value > shallow) {
      up = true;
    }
  }
  return count;
}

/** The signed peak of each lobe of `values` beyond `min` on one side of 0. */
function swings(values, min) {
  const peaks = [];
  for (const value of values) {
    if (Math.abs(value) < min) continue;
    const last = peaks.at(-1);
    if (last !== undefined && Math.sign(last.value) === Math.sign(value) && !last.closed) {
      if (Math.abs(value) > Math.abs(last.value)) last.value = value;
    } else {
      peaks.push({ value, closed: false });
    }
    for (const lobe of peaks.slice(0, -1)) lobe.closed = true;
  }
  return peaks.map(({ value }) => value);
}

test("the speech gestures play on demand but never join the idle or sleep mix", () => {
  assert.deepEqual([...SPEECH_GESTURES], GESTURES);
  for (const name of GESTURES) {
    assert.ok(Object.hasOwn(ACTIONS, name), name);
    assert.equal(ACTIONS[name].idle, false, name);
    assert.equal(ACTIONS[name].weight, 0, `${name} has no idle chance`);
    assert.ok(!Object.hasOwn(IDLE_ACTION_LABELS, name), `${name} has no idle checkbox`);
    assert.equal(typeof ACTION_LABELS[name], "string", `${name} has a play button`);
  }
  assert.deepEqual(new IdleMotion().actions, NAMES, "not ticked by default");
  const motion = new IdleMotion({ random: seeded(4) });
  motion.setActions([...GESTURES, "glance"]);
  assert.deepEqual(motion.actions, ["glance"], "gestures cannot be ticked for idle");
  motion.setActions(GESTURES);
  assert.ok(play(motion, "idle", 120, { fps: 10 }).every(isRest), "she stays still awake");
  assert.ok(play(motion, "sleepy", 120, { fps: 10, every: 20 }).every(isRest), "and asleep");
});

test("a saved idle choice that names a gesture drops it", () => {
  const motion = new IdleMotion();
  bindActionSettings(motion, {}, { local: storage({ [ACTIONS_KEY]: JSON.stringify(["glance", "nod-yes", "bow-small"]) }) });
  assert.deepEqual(motion.actions, ["glance"]);
});

test("a yes nod: two dips of the head, each 4-6°, then rest", () => {
  const { motion, poses } = gesture("nod-yes", 2.5);
  const pitch = poses.map((p) => p.headPitch);
  // The user asked for 4-6° dips and a nod 0.3-0.5 s slower than the first 1.3 s (29 Nov 2026).
  assert.equal(dips(pitch, -4 * DEG, -1 * DEG), 2, "two dips of at least 4°");
  assert.ok(Math.min(...pitch) >= -IDLE_MOTION.nod.angle - 1e-9, "no deeper than the dozing nod");
  assert.ok(Math.max(...pitch) < 1 * DEG, "never tips back much");
  assert.ok(peak(poses, "turn") < 1e-9 && peak(poses, "tilt") < 1e-9, "only the head's pitch moves");
  const { duration } = ACTIONS["nod-yes"].create(Math.random);
  assert.ok(duration >= 1.6 && duration <= 1.8, `0.3-0.5 s slower than 1.3 s: ${duration}`);
  assert.equal(motion.playing, null, "ended");
  assert.ok(isRest(play(motion, "active", 1).at(-1)), "settles");
});

test("a no shake: small turns side to side that ease out, then rest", () => {
  const { motion, poses } = gesture("shake-no", 2.5);
  const lobes = swings(poses.map((p) => p.turn), 1.5 * DEG);
  assert.ok(lobes.length >= 3, `three or more swings, got ${lobes.length}`);
  for (let i = 1; i < lobes.length; i += 1) assert.ok(Math.sign(lobes[i]) !== Math.sign(lobes[i - 1]), "they alternate");
  assert.ok(Math.abs(lobes.at(-1)) < Math.abs(lobes[0]), "the last swing is smaller");
  assert.ok(peak(poses, "turn") <= 6 * DEG + 1e-9, "small");
  assert.ok(peak(poses, "headPitch") < 1e-9, "no nod in it");
  assert.ok(isRest(play(motion, "active", 1).at(-1)), "settles");
});

test("a small bow (お辞儀): the upper body and head dip forward, hold a moment, and rise", () => {
  // bow-small: a bow with a hand comes later (the user, 29 Nov 2026).
  const { motion, poses } = gesture("bow-small", 3);
  const forward = poses.map((p) => p.forward);
  const top = Math.max(...forward);
  assert.ok(Math.abs(top - 9 * DEG) < 0.3 * DEG, `bows 9° with the upper body: ${top / DEG}°`);
  const head = Math.min(...poses.map((p) => p.headPitch));
  assert.ok(Math.abs(head + 5 * DEG) < 0.3 * DEG, `and 5° with the head: ${head / DEG}°`);
  assert.ok(forward.every((value) => value >= -1e-9), "never leans back");
  assert.ok(forward.filter((value) => value > 0.9 * top).length >= 0.3 * 60, "holds for a moment");
  assert.ok(peak(poses, "turn") < 1e-9, "no turn");
  assert.ok(isRest(play(motion, "active", 1).at(-1)), "settles");
});

test("lean in: she eases toward the viewer, curious and smiling, holds, and settles", () => {
  const { motion, poses } = gesture("lean-in", 4.5);
  const forward = poses.map((p) => p.forward);
  const top = Math.max(...forward);
  assert.ok(Math.abs(top - 5 * DEG) < 0.3 * DEG, `leans 5° (the user, 29 Nov 2026): ${top / DEG}°`);
  const smile = peak(poses, "smile");
  assert.ok(smile >= 0.3 && smile <= 0.6, `a slightly accentuated smile: ${smile}`);
  assert.ok(forward.filter((value) => value > 0.9 * top).length >= 1.5 * 60, "holds while listening");
  assert.ok(peak(poses, "tilt") > 1 * DEG, "a curious tilt");
  const brow = peak(poses, "browRaise");
  assert.ok(brow > 0.1 && brow <= 0.5, `a light brow raise, not surprise: ${brow}`);
  assert.ok(isRest(play(motion, "active", 1).at(-1)), "settles");
});

test("happy hop (#286): she crouches, springs up, lands softly and settles, smiling", () => {
  const { motion, poses } = gesture("hop", 2.2);
  const hop = poses.map((p) => p.hop);
  const top = Math.max(...hop);
  const apex = hop.indexOf(top);
  const crouch = Math.min(...hop.slice(0, apex));
  const landing = Math.min(...hop.slice(apex));
  assert.ok(crouch < -0.5, `bends the knees before take-off: ${crouch}`);
  assert.ok(top > 0.9 && top <= 2, `a small jump, not a big one: ${top}`);
  assert.ok(landing < -0.2 && landing > crouch, `lands with a smaller bend than the crouch: ${landing}`);
  assert.ok(apex / 60 > 0.4 && apex / 60 < 1, `in the air within a second: ${apex / 60} s`);
  assert.ok(poses[apex].smile > 0.6, "smiling at the top");
  assert.ok(peak(poses, "smile") <= 1, "a smile, not a grin past the morphs");
  const lean = poses[hop.indexOf(crouch)].forward;
  assert.ok(lean > 2 * DEG, `leans into the crouch: ${lean / DEG}°`);
  assert.ok(poses[apex].headPitch > 0, "the head lifts at the top");
  // A real 10 cm jump leaves the floor at about 1.4 m/s, 0.29 units a frame at 60 fps; stay under that.
  for (let i = 1; i < hop.length; i += 1) assert.ok(Math.abs(hop[i] - hop[i - 1]) < 0.25, `the hips never jump a frame: ${i}`);
  const settled = play(motion, "active", 1).at(-1);
  assert.ok(isRest(settled) && settled.hop === 0, "settles with the hips back at rest");
});

test("gestures move smoothly within their limits in every state they may play in", () => {
  assert.deepEqual(GESTURES.filter((name) => ACTIONS[name].quick), ["nod-yes", "shake-no"]);
  for (const state of ["active", "idle", "sleepy"]) {
    for (const name of SPEECH_BODY) {
      const motion = new IdleMotion();
      motion.play(name, "speech");
      const limit = (ACTIONS[name].quick ? 0.6 : 0.25) * DEG;
      let previous = motion.update(0, state, 0);
      for (let i = 1; i <= 5 * 60; i += 1) {
        const pose = motion.update(1 / 60, state, i / 60);
        assert.ok(Math.abs(pose.tilt) <= IDLE_MOTION.tilt.angle + 1e-9, `${state} ${name} tilt`);
        assert.ok(Math.abs(pose.turn) <= 6 * DEG + 1e-9, `${state} ${name} turn`);
        assert.ok(pose.forward >= -1e-9 && pose.forward <= 12 * DEG + 1e-9, `${state} ${name} forward`);
        for (const key of ANGLES) {
          assert.ok(Math.abs(pose[key] - previous[key]) < limit, `${state} ${name} ${key} jumped at frame ${i}`);
        }
        previous = { ...pose };
      }
    }
  }
});

test("stopping a gesture halfway eases her back without a jump", () => {
  for (const name of SPEECH_BODY) {
    const motion = new IdleMotion();
    motion.play(name, "speech");
    let previous = play(motion, "active", 0.5).at(-1);
    motion.stop();
    for (const pose of play(motion, "active", 2)) {
      for (const key of ANGLES) assert.ok(Math.abs(pose[key] - previous[key]) < 0.6 * DEG, `${name} ${key}`);
      previous = pose;
    }
    assert.ok(isRest(previous), `${name} settles`);
  }
});

// ---- the happy hop while idle ----

test("idle may pick the happy hop, as rarely as a shrug, and it has an Actions tick", () => {
  assert.ok(NAMES.includes("hop"), "in the idle mix");
  assert.ok(!SPEECH_GESTURES.includes("hop"), "no longer an on-demand-only gesture");
  assert.notEqual(ACTIONS.hop.sleep, false, "sleep may pick it too");
  assert.ok(Math.abs(ACTIONS.hop.weight - ACTIONS["shrug-left"].weight) < 1e-12, "the same chance as a shrug");
  assert.equal(IDLE_ACTION_LABELS.hop, "Happy hop");
  const { kind, poses } = awake("hop", 2.5);
  assert.equal(kind, "hop");
  assert.ok(Math.max(...poses.map((p) => p.hop)) > 0.8, "she leaves the floor");
  assert.ok(Math.min(...poses.map((p) => p.hop)) < -0.5, "after a crouch");
});

test("asleep, she hops in her sleep (the user, 1 Dec 2026), as crisply as awake", () => {
  const sleeping = asleep("hop", 2.5);
  assert.equal(sleeping.kind, "hop");
  const awakeHop = awake("hop", 2.5);
  const top = (poses) => Math.max(...poses.map((p) => p.hop));
  assert.ok(top(sleeping.poses) > 0.8, "she leaves the floor asleep");
  assert.ok(Math.abs(top(sleeping.poses) - top(awakeHop.poses)) < 0.05, "the fast hip spring, as when awake");
});

test("while awake and idle, a hop-only tick hops", () => {
  const motion = new IdleMotion({ random: seeded(3) });
  motion.setActions(["hop"]);
  const poses = play(motion, "idle", IDLE_MOTION.gap[1] + 3, { fps: 30 });
  assert.ok(poses.some((p) => p.hop > 0.8), "she hops");
});

// Tongue out and てへぺろ (#299). The tongue morphs were checked in Blender only
// along one path: 舌上げ lifts the tongue behind the teeth, then 舌出し (or
// 舌ちょい) takes over from it. A straight 0 → 舌出し blend cuts through the lower
// teeth, so the weights must always follow that path, even when cut short.
const TONGUE_ACTIONS = ["tongue-out", "tongue-peek", "tehepero"];

/** Play a tongue action from a button while idle; returns every pose. */
function tongue(name, seconds = 5, motion = new IdleMotion()) {
  assert.equal(motion.play(name), true, name);
  return { motion, poses: play(motion, "idle", seconds) };
}

/** The pose stays on the checked path: lift and the far shape add up to 1 once past the lift, mouth open. */
function onPath(pose, far, label) {
  const lift = pose.tongueLift;
  const out = pose[far];
  assert.ok(lift >= 0 && lift <= 1 + 1e-9 && out >= 0 && out <= 1 + 1e-9, `${label}: weights in range`);
  if (out > 1e-9) {
    assert.ok(Math.abs(lift + out - 1) < 1e-9, `${label}: ${far} ${out} grows only as 舌上げ ${lift} gives way`);
    assert.ok(pose.tongueMouth > 1 - 1e-9, `${label}: the mouth is fully open while the tongue is past the teeth`);
  }
}

test("tongue morph channels: 舌上げ, 舌出し, 舌ちょい and an あ 0.6 mouth", () => {
  assert.deepEqual({ ...FACE_MORPHS.tongueLift }, { "舌上げ": 1 });
  assert.deepEqual({ ...FACE_MORPHS.tongueOut }, { "舌出し": 1 });
  assert.deepEqual({ ...FACE_MORPHS.tonguePeek }, { "舌ちょい": 1 });
  assert.deepEqual({ ...FACE_MORPHS.tongueMouth }, { "あ": 0.6 }, "the mouth the shapes were checked against");
  assert.ok(!Object.hasOwn(FACE_MORPHS, "tongueReach") && !Object.hasOwn(FACE_MORPHS, "tongueTease"),
    "the progress channels drive no morph themselves");
});

test("the tongue actions have buttons, idle checkboxes and a small chance, but never speech", () => {
  for (const name of TONGUE_ACTIONS) {
    assert.ok(ACTIONS[name].weight > 0 && ACTIONS[name].weight < ACTIONS.glance.weight / 2, `${name} is rare`);
    assert.ok(!SPEECH_GESTURES.includes(name), `${name} is not a speech gesture`);
    assert.equal(typeof IDLE_ACTION_LABELS[name], "string", `${name} has an idle checkbox`);
    assert.equal(typeof ACTION_LABELS[name], "string", `${name} has a play button`);
  }
  const motion = new IdleMotion();
  motion.setActions(["tongue-out"]);
  assert.deepEqual(motion.actions, ["tongue-out"], "it can be the only one ticked");
});

test("an idle pick of the tongue stays on the path, and leaving idle mid-way takes it back along it", () => {
  const { poses } = awake("tongue-out", 1.2);
  poses.forEach((pose, i) => onPath(pose, "tongueOut", `frame ${i}`));
  assert.ok(peak(poses, "tongueOut") > 0.5, "it was on its way out");
  const motion = new IdleMotion({ random: scripted(0, rollFor("tehepero"), 0.9, 0) });
  play(motion, "idle", IDLE_MOTION.gap[0] + 0.02);
  assert.equal(motion.current?.kind, "tehepero");
  play(motion, "idle", 1.2);
  const back = play(motion, "active", 3);
  back.forEach((pose, i) => onPath(pose, "tongueOut", `frame ${i}`));
  assert.ok(isRest(back.at(-1)));
});

test("tongue-out: the mouth opens, the tongue lifts, slides out, holds, and goes back the same way", () => {
  const { poses } = tongue("tongue-out", 5);
  poses.forEach((pose, i) => onPath(pose, "tongueOut", `frame ${i}`));
  assert.ok(peak(poses, "tongueOut") > 1 - 1e-6, "all the way out");
  assert.ok(peak(poses, "tonguePeek") === 0, "no peek");
  const out = poses.map((p) => p.tongueOut > 0.99);
  assert.ok(out.filter(Boolean).length / 60 >= 1, "held out for at least a second");
  const first = out.indexOf(true);
  const last = out.lastIndexOf(true);
  assert.ok(out.slice(first, last + 1).every(Boolean), "one hold, no flicker");
  assert.ok(isRest(poses.at(-1)), "every channel is back to exactly 0");
});

test("tongue-peek: the same path to 舌ちょい instead", () => {
  const { poses } = tongue("tongue-peek", 5);
  poses.forEach((pose, i) => onPath(pose, "tonguePeek", `frame ${i}`));
  assert.ok(peak(poses, "tonguePeek") > 1 - 1e-6);
  assert.equal(peak(poses, "tongueOut"), 0);
  assert.ok(isRest(poses.at(-1)));
});

test("てへぺろ: a wink on the right of the screen, the tongue out and lifted mouth corners together", () => {
  const { poses } = tongue("tehepero", 5);
  poses.forEach((pose, i) => onPath(pose, "tongueOut", `frame ${i}`));
  const full = poses.filter((p) => p.tongueOut > 1 - 1e-6);
  assert.ok(full.length > 30, "the tongue is fully out for a while");
  for (const pose of full) {
    assert.ok(pose.winkRight > 0.99, "the eye is shut while the tongue is out");
    assert.ok(Math.abs(pose.mouthLift - 0.5) < 0.01, "the user's pick: 口角上げ 0.5");
    assert.ok(pose.tilt < 0, "the head tips toward the winking eye");
  }
  assert.equal(peak(poses, "winkLeft"), 0);
  assert.ok(isRest(poses.at(-1)));
});

test("cut short at any moment, the tongue still goes back through the lift", () => {
  for (const name of ["tongue-out", "tehepero", "tongue-peek"]) {
    const far = name === "tongue-peek" ? "tonguePeek" : "tongueOut";
    for (const stopAt of [0.2, 0.45, 0.7, 1.2, 2.4]) {
      const { motion, poses } = tongue(name, stopAt);
      motion.stop();
      const back = play(motion, "idle", 3);
      [...poses, ...back].forEach((pose, i) => onPath(pose, far, `${name} stopped at ${stopAt}s, frame ${i}`));
      assert.ok(isRest(back.at(-1)), `${name} stopped at ${stopAt}s settles to exactly 0`);
    }
  }
});

test("leaving idle mid-tongue (speech, thinking) also takes the tongue back along the path", () => {
  // main.js stops the action when speech or thinking blocks idle (refreshActionPlay).
  const motion = new IdleMotion();
  motion.play("tongue-out");
  play(motion, "idle", 1.2);
  motion.stop();
  const back = play(motion, "active", 3);
  back.forEach((pose, i) => onPath(pose, "tongueOut", `frame ${i}`));
  assert.ok(isRest(back.at(-1)));
});
