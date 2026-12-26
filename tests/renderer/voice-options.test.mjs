// Run with: node --test tests/renderer/*.test.mjs
// Opt-in voice options (#314): the question rise fill, chosen in the chat panel.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  QUESTION_FILL_KEY,
  bindQuestionFillSelect,
  questionFillLabel,
  storedQuestionFill,
  voiceConnectFrame,
  voiceFrame,
} from "../../renderer/voice-options.js";
import { connectBridge } from "../../renderer/bridge-client.js";
import { installPage } from "./fake-dom.mjs";

function memoryStorage(entries = {}) {
  const data = new Map(Object.entries(entries));
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
    data,
  };
}

function select(value = "") {
  const listeners = [];
  return { value, addEventListener: (_, fn) => listeners.push(fn), fire() { listeners.forEach((fn) => fn()); } };
}

test("a voice frame sets the fill on or off, or null for the launch flag", () => {
  assert.deepEqual(JSON.parse(voiceFrame(true)), { type: "voice", questionPitchFill: true });
  assert.deepEqual(JSON.parse(voiceFrame(false)), { type: "voice", questionPitchFill: false });
  assert.deepEqual(JSON.parse(voiceFrame(null)), { type: "voice", questionPitchFill: null });
  assert.deepEqual(JSON.parse(voiceFrame("on")), { type: "voice", questionPitchFill: null });
});

test("on connect a stored choice is set, and no choice only asks", () => {
  assert.deepEqual(JSON.parse(voiceConnectFrame(true)), { type: "voice", questionPitchFill: true });
  assert.deepEqual(JSON.parse(voiceConnectFrame(false)), { type: "voice", questionPitchFill: false });
  assert.deepEqual(JSON.parse(voiceConnectFrame(null)), { type: "voice" });
});

test("only on or off is read from storage", () => {
  assert.equal(storedQuestionFill(memoryStorage({ [QUESTION_FILL_KEY]: "on" })), true);
  assert.equal(storedQuestionFill(memoryStorage({ [QUESTION_FILL_KEY]: "off" })), false);
  assert.equal(storedQuestionFill(memoryStorage({ [QUESTION_FILL_KEY]: "maybe" })), null);
  assert.equal(storedQuestionFill(memoryStorage()), null);
  assert.equal(storedQuestionFill({ getItem() { throw new Error("blocked"); } }), null);
});

test("the select starts from storage, then saves and reports each change", () => {
  const local = memoryStorage({ [QUESTION_FILL_KEY]: "on" });
  const seen = [];
  const box = select();
  bindQuestionFillSelect(box, (value) => seen.push(value), { local });
  assert.equal(box.value, "on");
  assert.deepEqual(seen, [], "the starting choice is sent when the bridge connects");
  box.value = "off";
  box.fire();
  assert.equal(local.data.get(QUESTION_FILL_KEY), "off");
  box.value = "";
  box.fire();
  assert.equal(local.data.has(QUESTION_FILL_KEY), false, "the launch default is not stored");
  assert.deepEqual(seen, [false, null]);
});

test("labels say what the bridge is using", () => {
  assert.equal(questionFillLabel(true), "On");
  assert.equal(questionFillLabel(false), "Off");
});

test("the page sends its choice on connect and hears the bridge's value", (t) => {
  const page = installPage(t);
  const heard = [];
  const noop = () => {};
  const controls = connectBridge({ catalog: {}, onStart: noop, onFinish: noop, onExpression: noop, onText: noop,
    onSpeak: noop, questionPitchFill: () => true, onVoice: (voice) => heard.push(voice) });
  page.socket.onopen();
  assert.ok(page.sent.map((frame) => JSON.parse(frame))
    .some((frame) => frame.type === "voice" && frame.questionPitchFill === true));
  page.receive({ type: "voice", questionPitchFill: false });
  assert.deepEqual(heard, [{ questionPitchFill: false }]);
  page.sent.length = 0;
  controls.setQuestionPitchFill(null);
  assert.deepEqual(page.sent.map((frame) => JSON.parse(frame)), [{ type: "voice", questionPitchFill: null }]);
});
