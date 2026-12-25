// #327: a low-confidence line shows a small "unsure" tell while it is spoken,
// and its chat bubble is marked, so the signal survives a hidden window.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CertaintyTell, UNSURE_MARK, UNSURE_TELLS, UNSURE_TILT, confidenceOf, unsureMark, unsureTilt } from "../../renderer/certainty-tell.js";
import { IdleMotion, IDLE_MOTION } from "../../renderer/idle-motion.js";
import { ACTION_CATALOG } from "../../renderer/speech-actions.js";
import { ChatHistory, parseChatFile } from "../../renderer/chat-history.js";
import { connectBridge } from "../../renderer/bridge-client.js";
import { installPage } from "./fake-dom.mjs";

const CATALOG = { neutral: {}, happy: {}, thinking: {} };
const noop = () => {};
const bodyOf = (line) => line.children[1];
const labelOf = (line) => line.children[0].textContent;

function storage() {
  const items = new Map();
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => { items.set(key, String(value)); },
    removeItem: (key) => { items.delete(key); },
  };
}

function recorder() {
  const calls = [];
  const tell = new CertaintyTell({ play: () => { calls.push("play"); return true; }, stop: () => calls.push("stop") });
  return { tell, calls };
}

test("only low, medium and high are confidence levels; anything else is unset", () => {
  for (const level of ["low", "medium", "high"]) assert.equal(confidenceOf(level), level);
  for (const value of [undefined, null, "", "LOW", "unsure", 0, true, ["low"]]) assert.equal(confidenceOf(value), null);
});

const DEG = Math.PI / 180;

test("the tell uses the existing tilts, which may play while speaking", () => {
  for (const name of UNSURE_TELLS) {
    assert.ok(Object.hasOwn(ACTION_CATALOG, name), name);
    assert.equal(ACTION_CATALOG[name].speech, true, name);
  }
});

test("the unsure tilt is −10° to −6° to the right or 6° to 8° to the left, never less (user's range)", () => {
  assert.deepEqual(UNSURE_TILT, { right: [6, 10], left: [6, 8] });
  const sides = new Set();
  for (let a = 0; a < 1; a += 0.05) {
    for (let b = 0; b <= 1; b += 0.05) {
      const values = [a, b];
      const { action, angle } = unsureTilt(() => values.shift());
      sides.add(action);
      const range = action === "tilt-left" ? UNSURE_TILT.left : UNSURE_TILT.right;
      assert.ok(angle >= range[0] * DEG - 1e-9 && angle <= range[1] * DEG + 1e-9, `${action} ${angle / DEG}`);
    }
  }
  assert.deepEqual([...sides].sort(), ["tilt-left", "tilt-right"]);
});

test("unsureTilt draws the side first, then the angle across the whole range", () => {
  const pick = (...values) => unsureTilt(() => values.shift());
  assert.deepEqual(pick(0.1, 0), { action: "tilt-left", angle: 6 * DEG });
  assert.deepEqual(pick(0.1, 1), { action: "tilt-left", angle: 8 * DEG });
  assert.deepEqual(pick(0.9, 0), { action: "tilt-right", angle: 6 * DEG });
  assert.deepEqual(pick(0.9, 1), { action: "tilt-right", angle: 10 * DEG });
});

function tiltPeak(motion, seconds = 5) {
  const poses = [];
  for (let i = 1; i <= seconds * 60; i += 1) poses.push(motion.update(1 / 60, "active", i / 60).tilt);
  return { peak: poses.reduce((best, v) => (Math.abs(v) > Math.abs(best) ? v : best), 0), last: poses.at(-1) };
}

test("a tilt played with its own angle reaches it, beyond the idle 5°, then comes back", () => {
  for (const [name, sign, degrees] of [["tilt-right", -1, 10], ["tilt-left", 1, 8]]) {
    const motion = new IdleMotion({ random: () => 0.5 });
    assert.equal(motion.play(name, "speech", { angle: degrees * DEG }), true);
    const { peak, last } = tiltPeak(motion);
    assert.equal(Math.sign(peak), sign, name);
    assert.ok(Math.abs(peak) > degrees * DEG * 0.8 && Math.abs(peak) <= degrees * DEG + 1e-9, `${name} ${peak / DEG}`);
    assert.ok(Math.abs(last) < 0.05 * DEG, `${name} back upright`);
  }
});

test("a tilt played without an angle keeps the idle 5°", () => {
  const motion = new IdleMotion({ random: () => 0.5 });
  motion.play("tilt-right", "speech");
  assert.ok(Math.abs(tiltPeak(motion).peak) <= IDLE_MOTION.tilt.angle + 1e-9);
});

test("a low-confidence utterance plays the tell once, at its first clip", () => {
  const { tell, calls } = recorder();
  tell.clipStarted({ confidence: "low", turn: 1 });
  tell.clipStarted({ confidence: "low", turn: 1 });
  tell.clipStarted({ confidence: "low", turn: 1 });
  assert.deepEqual(calls, ["play"]);
  assert.equal(tell.active, true);
});

test("the tell clears when the utterance's speech ends", () => {
  const { tell, calls } = recorder();
  tell.clipStarted({ confidence: "low", turn: 1 });
  tell.speechEnded();
  assert.deepEqual(calls, ["play", "stop"]);
  assert.equal(tell.active, false);
  tell.speechEnded();
  assert.deepEqual(calls, ["play", "stop"], "nothing more to clear");
});

test("the next utterance clears the tell unless it is low too", () => {
  const { tell, calls } = recorder();
  tell.clipStarted({ confidence: "low", turn: 1 });
  tell.clipStarted({ confidence: "high", turn: 2 });
  assert.deepEqual(calls, ["play", "stop"]);
  tell.clipStarted({ confidence: "low", turn: 3 });
  assert.deepEqual(calls, ["play", "stop", "play"], "a new low utterance gets its own tell");
});

test("medium, high and unset never play or stop anything", () => {
  const { tell, calls } = recorder();
  let turn = 0;
  for (const confidence of ["medium", "high", null, undefined]) tell.clipStarted({ confidence, turn: ++turn });
  tell.speechEnded();
  assert.deepEqual(calls, []);
  assert.equal(tell.active, false);
});

test("a low clip with no turn still plays the tell (#338 review)", () => {
  const { tell, calls } = recorder();
  tell.clipStarted({ confidence: "low" });
  assert.deepEqual(calls, ["play"]);
});

test("a tell that could not start is not stopped later", () => {
  const calls = [];
  const tell = new CertaintyTell({ play: () => false, stop: () => calls.push("stop") });
  tell.clipStarted({ confidence: "low", turn: 1 });
  tell.speechEnded();
  assert.equal(tell.active, false);
  assert.deepEqual(calls, []);
});

test("the chat mark is a compass label suffix for low only", () => {
  assert.equal(UNSURE_MARK, "🧭");
  assert.equal(unsureMark("low"), " · 🧭 unsure");
  for (const level of ["medium", "high", null, undefined]) assert.equal(unsureMark(level), "");
});

test("a turn event passes its confidence on, and unset or invalid as none", (t) => {
  const page = installPage(t);
  const turns = [];
  connectBridge({ catalog: CATALOG, onStart: noop, onFinish: noop, onExpression: noop, onText: noop, onSpeak: noop,
    onTurn: (info) => turns.push(info?.confidence ?? null) });
  page.receive({ type: "turn", id: "a".repeat(16), confidence: "low" });
  page.receive({ type: "turn", id: "b".repeat(16) });
  page.receive({ type: "turn", id: "c".repeat(16), confidence: "maybe" });
  page.receive({ type: "turn", id: "d".repeat(16), confidence: "high" });
  assert.deepEqual(turns, ["low", null, null, "high"]);
});

test("low-confidence say and report bubbles are marked; others are not", (t) => {
  const page = installPage(t);
  connectBridge({ catalog: CATALOG, onStart: noop, onFinish: noop, onExpression: noop, onText: noop, onSpeak: noop,
    history: new ChatHistory({ storage: storage() }) });
  page.receive({ type: "agent", kind: "say", source: "Claude Code", text: "Maybe the cache?", confidence: "low" });
  page.receive({ type: "agent", kind: "say", source: "Claude Code", text: "Tests pass.", confidence: "high" });
  page.receive({ type: "agent", kind: "say", source: "Claude Code", text: "Plain." });
  page.receive({ type: "agent", kind: "report", source: "Claude Code", status: "done", text: "Probably fixed.", confidence: "low" });
  const [low, high, plain, report] = page.log().children;
  assert.equal(labelOf(low), "Yidhari · for Claude Code · 🧭 unsure");
  assert.equal(bodyOf(low).textContent, "Maybe the cache?");
  assert.ok(low.classList.contains("chat-unsure"));
  for (const line of [high, plain]) {
    assert.equal(labelOf(line), "Yidhari · for Claude Code");
    assert.ok(!line.classList.contains("chat-unsure"));
  }
  assert.equal(bodyOf(high).textContent, "Tests pass.");
  assert.equal(bodyOf(plain).textContent, "Plain.");
  assert.equal(labelOf(report), "Yidhari · for Claude Code · 🧭 unsure");
  assert.equal(bodyOf(report).querySelector("summary").textContent, "Report · done: Probably fixed.");
  assert.ok(report.classList.contains("chat-unsure"));
});

test("the mark leaves a low line's leading Markdown intact (#338 review)", (t) => {
  const page = installPage(t);
  connectBridge({ catalog: CATALOG, onStart: noop, onFinish: noop, onExpression: noop, onText: noop, onSpeak: noop,
    history: new ChatHistory({ storage: storage() }) });
  page.receive({ type: "agent", kind: "say", source: "A", text: "# Maybe\n\n- the cache", confidence: "low" });
  const body = bodyOf(page.log().children[0]);
  assert.equal(body.querySelectorAll("h1").length, 1);
  assert.equal(body.querySelectorAll("li").length, 1);
});

test("the level survives a chat export and import (#338 review)", () => {
  const history = new ChatHistory({ storage: storage() });
  history.add({ who: "agent", kind: "say", source: "A", text: "A guess.", confidence: "low" });
  history.add({ who: "agent", kind: "report", source: "A", status: "done", text: "Checked.", confidence: "high" });
  const { entries } = parseChatFile(history.exportFile());
  assert.deepEqual(entries.map((entry) => entry.confidence), ["low", "high"]);
  const other = new ChatHistory({ storage: storage() });
  assert.deepEqual(other.importFile(history.exportFile()).entries.map((entry) => entry.confidence), ["low", "high"]);
});

test("the mark survives a refresh with the saved log", (t) => {
  const session = storage();
  const first = installPage(t);
  connectBridge({ catalog: CATALOG, onStart: noop, onFinish: noop, onExpression: noop, onText: noop, onSpeak: noop,
    history: new ChatHistory({ storage: session }) });
  first.receive({ type: "agent", kind: "say", source: "Claude Code", text: "A guess.", confidence: "low" });
  first.receive({ type: "agent", kind: "say", source: "Claude Code", text: "Checked." });
  const saved = new ChatHistory({ storage: session }).load().entries;
  assert.equal(saved[0].confidence, "low");
  assert.equal("confidence" in saved[1], false, "unset stays unset in the saved log");
  const second = installPage(t);
  connectBridge({ catalog: CATALOG, onStart: noop, onFinish: noop, onExpression: noop, onText: noop, onSpeak: noop,
    history: new ChatHistory({ storage: session }) });
  const [guess, checked] = second.log().children;
  assert.equal(labelOf(guess), "Yidhari · for Claude Code · 🧭 unsure");
  assert.equal(labelOf(checked), "Yidhari · for Claude Code");
});

test("a saved entry with an unknown confidence is kept without it", () => {
  const session = storage();
  const history = new ChatHistory({ storage: session });
  history.add({ who: "agent", kind: "say", source: "A", text: "x", confidence: "unsure" });
  assert.equal("confidence" in new ChatHistory({ storage: session }).load().entries[0], false);
});
