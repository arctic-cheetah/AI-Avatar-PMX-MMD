// Run with: node --test tests/renderer/*.test.mjs
// Animation actions while she speaks (#269): the shared action catalog, action
// references from the bridge, the speech-time gate, pose settings and the
// Gestures while speaking toggle. See docs/speech-actions.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ACTION_CATALOG, MOTION_STEP_LIMIT, stopsWhileSpeaking, SPEECH_ACTIONS_KEY, SPEECH_POSE_HOLD, actionDelay, bindSpeechActionsSetting, motionStep, parseActionRef,
  poseSpeechSettings, speechActionBlocked, speechMayPlayPose,
} from "../../renderer/speech-actions.js";
import { ACTION_LABELS, ACTIONS, IdleMotion } from "../../renderer/idle-motion.js";
import { TENTACLE_ACTIONS } from "../../renderer/tentacle-motion.js";
import { connectBridge, agentEvent } from "../../renderer/bridge-client.js";
import { installPage } from "./fake-dom.mjs";

const JSON_CATALOG = JSON.parse(readFileSync(new URL("../../renderer/actions.json", import.meta.url), "utf8"));
const NFD_POSE = "ポーズ".normalize("NFD");

test("the renderer reads the same action catalog as the bridge", () => {
  assert.deepEqual(ACTION_CATALOG, JSON_CATALOG);
});

test("every body action in the catalog is an IdleMotion action with the catalog's label", () => {
  const body = Object.entries(ACTION_CATALOG).filter(([, entry]) => (entry.layer ?? "body") === "body");
  assert.deepEqual(body.map(([name]) => name).sort(), Object.keys(ACTIONS).sort());
  for (const [name, entry] of body) assert.equal(ACTION_LABELS[name], entry.label, name);
});

test("every tentacle action in the catalog names a TENTACLE_ACTIONS motion with its label", () => {
  const tails = Object.values(ACTION_CATALOG).filter((entry) => entry.layer === "tentacle");
  assert.deepEqual(tails.map((entry) => entry.target).sort(), Object.keys(TENTACLE_ACTIONS).sort());
  for (const entry of tails) assert.equal(entry.label, TENTACLE_ACTIONS[entry.target].label);
});

test("action references resolve to a layer and name, poses in NFC", () => {
  assert.deepEqual(parseActionRef("tilt-left"), { layer: "body", name: "tilt-left", ref: "tilt-left" });
  assert.deepEqual(parseActionRef("tentacle-perk"), { layer: "tentacle", name: "perk", ref: "tentacle-perk" });
  assert.deepEqual(parseActionRef("pose:elated-fist"), { layer: "pose", name: "elated-fist", ref: "pose:elated-fist" });
  assert.deepEqual(parseActionRef(`pose:${NFD_POSE}`), { layer: "pose", name: "ポーズ", ref: "pose:ポーズ" });
  assert.deepEqual(parseActionRef("pose:glance"), { layer: "pose", name: "glance", ref: "pose:glance" },
    "a pose called glance stays a pose");
});

test("full-width and compatibility pose names are refused (review of #271, Medium 1)", () => {
  for (const name of ["ｗｉｎｋ", "ｗink", "ｳｲﾝｸ", "①", "ﬁst"]) assert.equal(parseActionRef(`pose:${name}`), null, name);
  assert.equal(parseActionRef("pose:ウインク")?.name, "ウインク");
});

test("speak clips accept only speech-safe catalog actions", () => {
  assert.equal(parseActionRef("sneeze", ACTION_CATALOG, { speaking: true }), null);
  assert.equal(parseActionRef("tilt-left", ACTION_CATALOG, { speaking: true })?.ref, "tilt-left");
  assert.equal(parseActionRef("sneeze")?.ref, "sneeze", "play_action may use any action");
});

test("a mid-sentence action waits for its word, estimated from the clip length (Medium 2)", () => {
  assert.equal(actionDelay("I think maybe tomorrow.", 0, 2), 0);
  assert.equal(actionDelay("I think maybe tomorrow.", 2, 2), 1, "word 2 of 4 starts halfway");
  assert.equal(actionDelay("Well — I think so.", 1, 4), 1, "a lone dash is not a word: word 1 of 4");
  assert.equal(actionDelay("Hi.", 5, 1), 0, "past the end plays at the start");
  assert.equal(actionDelay("Hi there.", -1, 1), 0);
  assert.equal(actionDelay("Hi there.", 1, Number.NaN), 0);
});

test("unknown or malformed references are refused", () => {
  for (const ref of ["moonwalk", "toString", "__proto__", "pose:", "pose:../x", "pose:a/b", "pose:a\\b",
    "pose:.hidden", `pose:${"x".repeat(65)}`, "pose:a\u001bb", "pose:a b", "", null, 3, {}]) {
    assert.equal(parseActionRef(ref), null, String(ref));
  }
});

test("speech actions play while she speaks, but not before the model, with the toggle off, or during previews", () => {
  const ready = { loaded: true, enabled: true, held: false, previewing: false, state: "active" };
  assert.equal(speechActionBlocked(ready), null);
  assert.match(speechActionBlocked({ ...ready, loaded: false }), /model/);
  assert.match(speechActionBlocked({ ...ready, enabled: false }), /Gestures while speaking/);
  assert.match(speechActionBlocked({ ...ready, held: true }), /pose is held/);
  assert.match(speechActionBlocked({ ...ready, previewing: true }), /preview/);
  assert.match(speechActionBlocked({ ...ready, state: "waking" }), /Waking/);
  assert.match(speechActionBlocked({ ...ready, state: "stretching" }), /Stretching/);
});

test("a speech pose never replaces a pose the user started", () => {
  assert.equal(speechMayPlayPose({ playing: false, startedBy: "user" }), true);
  assert.equal(speechMayPlayPose({ playing: true, startedBy: "user" }), false);
  assert.equal(speechMayPlayPose({ playing: true, startedBy: "url" }), false);
  assert.equal(speechMayPlayPose({ playing: true, startedBy: "idle" }), true);
  assert.equal(speechMayPlayPose({ playing: true, startedBy: "speech" }), true);
});

test("pose sidecar settings: speech on by default, hold clamped", () => {
  assert.deepEqual(poseSpeechSettings(null), { speech: true, speechHold: SPEECH_POSE_HOLD });
  assert.deepEqual(poseSpeechSettings({ speech: false, speechHold: 1.5 }), { speech: false, speechHold: 1.5 });
  assert.deepEqual(poseSpeechSettings({ speech: "no", speechHold: 99 }), { speech: true, speechHold: 4 });
  assert.deepEqual(poseSpeechSettings({ speechHold: 0.1 }), { speech: true, speechHold: 0.5 });
  assert.deepEqual(poseSpeechSettings([1, 2]), { speech: true, speechHold: SPEECH_POSE_HOLD });
});

// The same cases run through the bridge's pose_settings in tests/test_pose_motion.py (#297).
const MOTION_CASES = JSON.parse(readFileSync(new URL("../pose-motion-cases.json", import.meta.url), "utf8"));

test("a sidecar's motion block is kept only when every part of it is valid (#297)", () => {
  for (const { case: name, motion, expected } of MOTION_CASES) {
    const settings = poseSpeechSettings({ speechHold: 2, motion });
    if (expected === null) assert.equal("motion" in settings, false, name);
    else assert.deepEqual(settings.motion, expected, name);
    assert.equal(settings.speechHold, 2, `${name}: the rest of the sidecar is kept`);
  }
});

// The same cases run through the bridge's pose_settings in tests/test_pose_drift.py (#303).
const DRIFT_CASES = JSON.parse(readFileSync(new URL("../pose-drift-cases.json", import.meta.url), "utf8"));

test("a sidecar's drift scale is kept only when it is a number from 0 to 1 (#303)", () => {
  for (const { case: name, drift, expected } of DRIFT_CASES) {
    const settings = poseSpeechSettings({ speechHold: 2, drift });
    if (expected === null) assert.equal("drift" in settings, false, name);
    else assert.equal(settings.drift, expected, name);
    assert.equal(settings.speechHold, 2, `${name}: the rest of the sidecar is kept`);
  }
  assert.equal("drift" in poseSpeechSettings({ speechHold: 2 }), false, "no drift key: the default, 1");
});

test("a sidecar without motion settles to the same settings as before (#297)", () => {
  assert.deepEqual(poseSpeechSettings({ speech: true, speechHold: 2 }), { speech: true, speechHold: 2 });
});

test("the per-frame step limit is 4° at 60 fps (#297)", () => {
  assert.equal(MOTION_STEP_LIMIT, 4);
  assert.ok(Math.abs(motionStep(19, 2) - 3.979) < 1e-3);
  assert.ok(motionStep(20, 2) > MOTION_STEP_LIMIT);
});

test("the Gestures while speaking toggle is on by default and saved", () => {
  const store = new Map();
  const local = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const listeners = [];
  const box = { checked: false, addEventListener: (type, fn) => listeners.push(fn) };
  const seen = [];
  bindSpeechActionsSetting(box, (on) => seen.push(on), { local });
  assert.equal(box.checked, true);
  assert.deepEqual(seen, [true]);
  box.checked = false;
  listeners.forEach((fn) => fn());
  assert.equal(store.get(SPEECH_ACTIONS_KEY), "0");
  assert.deepEqual(seen, [true, false]);
  const blocked = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  const other = { checked: false, addEventListener() {} };
  bindSpeechActionsSetting(other, () => {}, { local: blocked });
  assert.equal(other.checked, true, "blocked storage: on for the session");
});

test("IdleMotion remembers who started an action", () => {
  const motion = new IdleMotion({ random: () => 0.5 });
  motion.play("tilt-left", "speech");
  assert.equal(motion.playing, "tilt-left");
  assert.equal(motion.playingSource, "speech");
  motion.play("glance");
  assert.equal(motion.playingSource, "user", "a button press is the user's");
  motion.stop();
  assert.equal(motion.playingSource, null);
});

test("speak events pass a valid action to onSpeak and drop an invalid one, keeping the clip", (t) => {
  const page = installPage(t);
  const clips = [];
  connectBridge({
    catalog: { neutral: {}, happy: {} }, onStart() {}, onFinish() {}, onExpression() {}, onText() {},
    onSpeak: (clip) => clips.push(clip),
  });
  const speak = { type: "speak", id: "0123456789abcdef", expression: "happy", weight: 1, text: "Hi." };
  page.receive({ ...speak, action: "tilt-left" });
  page.receive({ ...speak, action: `pose:${NFD_POSE}` });
  page.receive({ ...speak, action: "moonwalk" });
  page.receive({ ...speak, action: 7 });
  page.receive(speak);
  page.receive({ ...speak, action: "sneeze" });
  page.receive({ ...speak, action: "shrug-both", actionWord: 2 });
  page.receive({ ...speak, action: "shrug-both", actionWord: -3 });
  page.receive({ ...speak, action: "shrug-both", actionWord: "2" });
  assert.deepEqual(clips.map((clip) => clip.action ?? null),
    ["tilt-left", "pose:ポーズ", null, null, null, null, "shrug-both", "shrug-both", "shrug-both"]);
  assert.deepEqual(clips.slice(6).map((clip) => clip.actionWord ?? 0), [2, 0, 0], "a bad word index starts it with the clip");
});

test("text-only action events and agent play_action reach onAction", (t) => {
  const page = installPage(t);
  const actions = [];
  connectBridge({
    catalog: { neutral: {} }, onStart() {}, onFinish() {}, onExpression() {}, onText() {}, onSpeak() {},
    onAction: (ref, source) => actions.push([ref, source]),
  });
  page.receive({ type: "action", name: "shrug-both" });
  page.receive({ type: "action", name: "moonwalk" });
  page.receive({ type: "agent", kind: "action", source: "Codex", name: "pose:elated-fist" });
  assert.deepEqual(actions, [["shrug-both", "chat"], ["pose:elated-fist", "Codex"]]);
});

test("agentEvent validates action events", () => {
  assert.deepEqual(agentEvent({ kind: "action", source: "Codex", name: "sneeze" }, {}),
    { kind: "action", source: "Codex", name: "sneeze" });
  assert.throws(() => agentEvent({ kind: "action", source: "Codex", name: "moonwalk" }, {}));
  assert.throws(() => agentEvent({ kind: "action", source: "Codex", name: "pose:../x" }, {}));
});

test("the #282 gestures and the #286 hop are speech-safe catalog actions", () => {
  for (const name of ["nod-yes", "shake-no", "bow-small", "lean-in", "hop"]) {
    assert.deepEqual(parseActionRef(name, ACTION_CATALOG, { speaking: true }), { layer: "body", name, ref: name }, name);
  }
  assert.deepEqual(parseActionRef("tentacle-curl", ACTION_CATALOG, { speaking: true }),
    { layer: "tentacle", name: "curl", ref: "tentacle-curl" });
});

test("an action that is not speech-safe stops, or never starts, while she speaks (#299)", () => {
  // The agent's play_action may start the tongue; speech must still never show it.
  for (const name of ["tongue-out", "tongue-peek", "tehepero", "sneeze"]) {
    assert.equal(stopsWhileSpeaking(name, true), true, name);
    assert.equal(stopsWhileSpeaking(name, false), false, `${name} plays when she is quiet`);
  }
  for (const name of ["tilt-left", "nod-yes", "hop"]) assert.equal(stopsWhileSpeaking(name, true), false, name);
  assert.equal(stopsWhileSpeaking(null, true), false, "nothing playing");
  assert.equal(stopsWhileSpeaking("moonwalk", true), false, "unknown names are not ours to stop");
});
