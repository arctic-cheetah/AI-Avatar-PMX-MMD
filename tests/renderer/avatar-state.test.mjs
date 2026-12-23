// The avatar's own state (#322): what the page reports to the bridge, at most about 4 times a second.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ExpressionController } from "../../renderer/expression-controller.js";
import { STATE_INTERVAL_MS, StateReporter, avatarSnapshot, stateFrame } from "../../renderer/avatar-state.js";
import { syntheticFace } from "./transition-fixtures.mjs";

const CATALOG = {
  neutral: { morphs: {} },
  happy: { morphs: { smile: 1 } },
  calm: { morphs: { frown: 0.45, squint: 0.25 } },
};

function face() {
  return new ExpressionController(syntheticFace(["smile", "frown", "squint"]), CATALOG);
}

function settle(expressions) {
  for (let i = 0; i < 240; i += 1) expressions.update(1 / 60);
}

test("the shown mood is calm at 0.5 once the blend has settled", () => {
  const expressions = face();
  expressions.setExpression("calm", 0.5);
  assert.deepEqual(expressions.shownMood(), { mood: "calm", weight: 0, settled: false });
  expressions.update(1 / 60);
  const blending = expressions.shownMood();
  assert.equal(blending.mood, "calm");
  assert.equal(blending.settled, false);
  assert.ok(blending.weight > 0 && blending.weight < 0.5, `weight while blending: ${blending.weight}`);
  settle(expressions);
  assert.deepEqual(expressions.shownMood(), { mood: "calm", weight: 0.5, settled: true });
});

test("leaving a mood is not settled until the old one has faded", () => {
  const expressions = face();
  expressions.setExpression("happy", 1);
  settle(expressions);
  expressions.setExpression("neutral");
  const leaving = expressions.shownMood();
  assert.deepEqual(leaving, { mood: "neutral", weight: 1, settled: false });
  settle(expressions);
  assert.deepEqual(expressions.shownMood(), { mood: "neutral", weight: 1, settled: true });
});

const page = (visibilityState = "visible") => ({ document: { visibilityState } });
const parts = (overrides = {}) => ({
  shown: { mood: "calm", weight: 0.5, settled: true },
  action: null,
  tentacle: null,
  pose: null,
  speaking: false,
  host: page(),
  popOut: null,
  ...overrides,
});

test("a snapshot names the mood, action, pose, speech and window", () => {
  assert.deepEqual(avatarSnapshot(parts({ action: "tilt-left", pose: "finger-heart", speaking: true })), {
    mood: "calm", weight: 0.5, settled: true, action: "tilt-left", pose: "finger-heart",
    speaking: true, visible: true, window: "page", utterance_id: null,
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
