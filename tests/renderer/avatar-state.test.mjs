// The avatar's own state (#322): what the page reports to the bridge, at most about 4 times a second.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ExpressionController } from "../../renderer/expression-controller.js";
import {
  STATE_INTERVAL_MS, SelfStateSense, StateReporter, avatarSnapshot, sensesEnabled, sensesFrame, speechPhase, stateFrame,
} from "../../renderer/avatar-state.js";
import { syntheticFace } from "./transition-fixtures.mjs";

const CATALOG = {
  neutral: { morphs: {} },
  happy: { morphs: { smile: 1 } },
  calm: { morphs: { frown: 0.45, squint: 0.25 } },
  blank: { morphs: {} },
};

function face() {
  return new ExpressionController(syntheticFace(["smile", "frown", "squint"]), CATALOG);
}

function settle(expressions) {
  for (let i = 0; i < 240; i += 1) expressions.update(1 / 60);
}

test("the target is calm at 0.5 and the observed weight climbs to it as the blend settles", () => {
  const expressions = face();
  expressions.setExpression("calm", 0.5);
  assert.deepEqual(expressions.shownMood(),
    { target: "calm", previous: "neutral", targetWeight: 0.5, observedWeight: 0, settled: false });
  expressions.update(1 / 60);
  const blending = expressions.shownMood();
  assert.equal(blending.target, "calm");
  assert.equal(blending.settled, false);
  assert.ok(blending.observedWeight > 0 && blending.observedWeight < 0.5, `observed while blending: ${blending.observedWeight}`);
  settle(expressions);
  assert.deepEqual(expressions.shownMood(),
    { target: "calm", previous: null, targetWeight: 0.5, observedWeight: 0.5, settled: true });
});

test("happy to calm one frame in names the mood still fading (review of #339)", () => {
  const expressions = face();
  expressions.setExpression("happy", 1);
  settle(expressions);
  expressions.setExpression("calm", 0.5);
  expressions.update(1 / 60);
  const shown = expressions.shownMood();
  assert.equal(shown.target, "calm");
  assert.equal(shown.previous, "happy");
  assert.equal(shown.targetWeight, 0.5);
  assert.ok(shown.observedWeight < 0.05, `observed ${shown.observedWeight}`);
  assert.equal(shown.settled, false);
});

test("a morph at its target but still moving is not settled", () => {
  const expressions = face();
  expressions.setExpression("happy", 1);
  settle(expressions);
  const index = expressions.mesh.morphTargetDictionary.smile;
  expressions.springs.get(index).velocity = 2;
  assert.equal(expressions.shownMood().settled, false);
});

test("neutral over a resting face reports the resting preset's blend", () => {
  const expressions = face();
  expressions.setRestingFace("calm");
  expressions.setExpression("neutral", 1);
  settle(expressions);
  assert.deepEqual(expressions.shownMood(),
    { target: "neutral", previous: null, targetWeight: 1, observedWeight: 1, settled: true });
});

test("a preset without morphs reports its own requested weight", () => {
  const expressions = face();
  expressions.setExpression("blank", 0.4);
  settle(expressions);
  const shown = expressions.shownMood();
  assert.equal(shown.targetWeight, 0.4);
  assert.equal(shown.observedWeight, 0.4);
});

test("the speech phase separates queued and loading clips from playback (review of #339)", () => {
  const sequence = [
    [{ playing: false, loading: false, queued: 1 }, "queued"],
    [{ playing: false, loading: true, queued: 0 }, "loading"],
    [{ playing: true, loading: false, queued: 0 }, "playing"],
    [{ playing: false, loading: false, queued: 0 }, "idle"],
  ];
  for (const [parts, phase] of sequence) assert.equal(speechPhase(parts), phase);
  // A first clip that fails to decode never plays: loading, then idle (or the next clip loads).
  assert.equal(speechPhase({ playing: false, loading: true, queued: 0 }), "loading");
  assert.equal(speechPhase({ playing: false, loading: false, queued: 0 }), "idle");
  assert.equal(speechPhase({ playing: true, loading: true, queued: 3 }), "playing");
});

const page = (visibilityState = "visible") => ({ document: { visibilityState } });
const parts = (overrides = {}) => ({
  shown: { target: "calm", previous: null, targetWeight: 0.5, observedWeight: 0.5, settled: true },
  action: null,
  tentacle: null,
  pose: null,
  speech: "idle",
  host: page(),
  popOut: null,
  ...overrides,
});

test("a snapshot names the mood, action, pose, speech and window", () => {
  assert.deepEqual(avatarSnapshot(parts({ action: "tilt-left", pose: "finger-heart", speech: "playing" })), {
    mood: "calm", previous_mood: null, target_weight: 0.5, observed_weight: 0.5, settled: true,
    action: "tilt-left", pose: "finger-heart", speech: "playing", visible: true, window: "page", utterance_id: null,
  });
  assert.equal(avatarSnapshot(parts({ tentacle: "tentacle-perk" })).action, "tentacle-perk");
});

test("a hidden or minimised page is not visible", () => {
  assert.equal(avatarSnapshot(parts({ host: page("hidden") })).visible, false);
});

test("a pop-out window decides visibility, since the avatar is drawn there", () => {
  const pip = { kind: "pip", window: page("visible") };
  assert.deepEqual(
    (({ visible, window }) => ({ visible, window }))(avatarSnapshot(parts({ host: page("hidden"), popOut: pip }))),
    { visible: true, window: "pip" },
  );
  const minimised = { kind: "popup", window: page("hidden") };
  const snapshot = avatarSnapshot(parts({ popOut: minimised }));
  assert.equal(snapshot.visible, false);
  assert.equal(snapshot.window, "popup");
});

test("the state frame wraps the snapshot", () => {
  assert.deepEqual(JSON.parse(stateFrame({ mood: "calm" })), { type: "state", state: { mood: "calm" } });
});

test("the self-state sense needs the master switch and its own switch, and do-not-disturb turns it off", () => {
  assert.equal(sensesEnabled({ master: false, selfState: false }), false);
  assert.equal(sensesEnabled({ master: true, selfState: false }), false);
  assert.equal(sensesEnabled({ master: false, selfState: true }), false);
  assert.equal(sensesEnabled({ master: true, selfState: true }), true);
  assert.equal(sensesEnabled({ master: true, selfState: true, dnd: true }), false);
  assert.deepEqual(JSON.parse(sensesFrame(true)), { type: "senses", self_state: true });
});

function reporter() {
  const clock = { now: 0 };
  const timers = [];
  const sent = [];
  const states = new StateReporter({
    send: (snapshot) => { sent.push(snapshot); return true; },
    now: () => clock.now,
    setTimer: (callback, ms) => { const timer = { at: clock.now + ms, callback }; timers.push(timer); return timer; },
    clearTimer: (timer) => { const at = timers.indexOf(timer); if (at >= 0) timers.splice(at, 1); },
  });
  /** Move the clock on and fire the timers due by then. */
  const advance = (ms) => {
    const until = clock.now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      if (!timers.length || timers[0].at > until) break;
      const timer = timers.shift();
      clock.now = timer.at;
      timer.callback();
    }
    clock.now = until;
  };
  return { states, sent, advance, timers };
}

test("the first snapshot goes at once and an unchanged one is not sent again", () => {
  const { states, sent, advance } = reporter();
  states.update({ mood: "calm" });
  assert.deepEqual(sent, [{ mood: "calm" }]);
  advance(1000);
  states.update({ mood: "calm" });
  assert.equal(sent.length, 1);
});

test("changes are debounced to at most about 4 a second, and the last one is sent", () => {
  const { states, sent, advance } = reporter();
  for (let frame = 0; frame < 60; frame += 1) {
    states.update({ mood: "calm", weight: frame / 100 });
    advance(1000 / 60);
  }
  advance(STATE_INTERVAL_MS);
  assert.ok(sent.length <= 5, `sent ${sent.length} in one second`);
  assert.deepEqual(sent.at(-1), { mood: "calm", weight: 0.59 });
});

test("a change inside the interval waits for its end, then goes", () => {
  const { states, sent, advance } = reporter();
  states.update({ visible: true });
  advance(50);
  states.update({ visible: false });
  assert.equal(sent.length, 1);
  advance(STATE_INTERVAL_MS - 50 - 1);
  assert.equal(sent.length, 1);
  advance(1);
  assert.deepEqual(sent.at(-1), { visible: false });
});

test("a change undone before the interval ends sends nothing", () => {
  const { states, sent, advance } = reporter();
  states.update({ visible: true });
  advance(50);
  states.update({ visible: false });
  states.update({ visible: true });
  advance(STATE_INTERVAL_MS);
  assert.equal(sent.length, 1);
});

test("after a reconnect the current snapshot is sent again", () => {
  const { states, sent, advance } = reporter();
  states.update({ mood: "calm" });
  advance(1000);
  states.reset();
  states.update({ mood: "calm" });
  assert.equal(sent.length, 2);
});

test("an immediate update skips the wait, so hiding the page is not held by a throttled timer", () => {
  const { states, sent, advance, timers } = reporter();
  states.update({ visible: true, mood: "calm" });
  advance(50);
  states.update({ visible: true, mood: "happy" });
  assert.equal(timers.length, 1);
  states.update({ visible: false, mood: "happy" }, { immediate: true });
  assert.deepEqual(sent.at(-1), { visible: false, mood: "happy" });
  assert.equal(timers.length, 0);
});

test("an equal snapshot in a new object is not sent again", () => {
  const { states, sent, advance } = reporter();
  states.update({ mood: "calm", weight: 0.5 });
  advance(1000);
  states.update({ weight: 0.5, mood: "calm" });
  assert.equal(sent.length, 1);
});

test("a snapshot the bridge could not take is tried again on the next update", () => {
  const sent = [];
  let open = false;
  const states = new StateReporter({
    send: (snapshot) => { if (open) sent.push(snapshot); return open; },
    now: () => 0,
    setTimer: () => 0,
    clearTimer: () => {},
  });
  states.update({ mood: "calm" });
  open = true;
  states.update({ mood: "calm" });
  assert.deepEqual(sent, [{ mood: "calm" }]);
});

function sense() {
  const r = reporter();
  const frames = [];
  let builds = 0;
  let connected = true;
  const self = new SelfStateSense({
    reporter: r.states,
    sendSenses: (on) => { frames.push(on); return connected; },
    isConnected: () => connected,
  });
  const offer = (snapshot = { mood: "calm" }, options) => self.offer(() => { builds += 1; return snapshot; }, options);
  return { ...r, self, frames, offer, builds: () => builds, setConnected: (on) => { connected = on; } };
}

test("the self-state sense is off by default and builds nothing", () => {
  const { self, offer, sent, builds } = sense();
  assert.equal(self.enabled, false);
  offer();
  assert.equal(builds(), 0);
  assert.equal(sent.length, 0);
});

test("switching on tells the bridge and sends a fresh sample at once", () => {
  const { self, offer, sent, frames } = sense();
  self.set({ master: true, selfState: true });
  assert.deepEqual(frames, [true]);
  offer();
  assert.deepEqual(sent, [{ mood: "calm" }]);
});

test("switching off after a snapshot tells the bridge and drops the pending one", () => {
  const { self, offer, sent, frames, advance, timers } = sense();
  self.set({ master: true, selfState: true });
  offer({ mood: "calm" });
  advance(50);
  offer({ mood: "happy" });
  assert.equal(timers.length, 1);
  self.set({ master: false, selfState: true });
  assert.deepEqual(frames, [true, false]);
  advance(1000);
  assert.deepEqual(sent, [{ mood: "calm" }]);
});

test("a reconnect while off says off again and sends no snapshot", () => {
  const { self, offer, sent, frames } = sense();
  self.connected();
  offer();
  assert.deepEqual(frames, [false]);
  assert.equal(sent.length, 0);
});

test("re-enabling sends a fresh sample even when nothing changed", () => {
  const { self, offer, sent } = sense();
  self.set({ master: true, selfState: true });
  offer();
  self.set({ master: true, selfState: false });
  self.set({ master: true, selfState: true });
  offer();
  assert.deepEqual(sent, [{ mood: "calm" }, { mood: "calm" }]);
});

test("nothing is built while the bridge is not connected", () => {
  const { self, offer, builds, setConnected } = sense();
  self.set({ master: true, selfState: true });
  setConnected(false);
  offer();
  assert.equal(builds(), 0);
});

test("#57: the snapshot names the playing utterance only while speech plays", () => {
  const id = "u-00000000000000aa";
  assert.equal(avatarSnapshot(parts({ speech: "playing", utterance: id })).utterance_id, id);
  assert.equal(avatarSnapshot(parts({ speech: "idle", utterance: id })).utterance_id, null);
  assert.equal(avatarSnapshot(parts({ speech: "playing", utterance: null })).utterance_id, null);
  assert.equal(avatarSnapshot(parts({ speech: "playing", utterance: "nope" })).utterance_id, null);
});
