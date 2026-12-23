// Run with: node --test tests/renderer/
// Speech playback status (#57): the renderer confirms what actually played.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_TRACKED, UTTERANCE_ID, UtteranceTracker } from "../../renderer/utterance-tracker.js";
import { connectBridge, playbackFrame } from "../../renderer/bridge-client.js";
import { installPage } from "./fake-dom.mjs";

const A = "u-00000000000000aa";
const B = "u-00000000000000bb";

function tracker() {
  const frames = [];
  return { frames, tracker: new UtteranceTracker((id, state) => frames.push([id, state])) };
}

test("utterance IDs are u- and 16 hex digits", () => {
  assert.ok(UTTERANCE_ID.test(A));
  for (const bad of ["u-XYZ", "0000000000000000", `${A}0`, "../u-00000000000000aa"]) assert.ok(!UTTERANCE_ID.test(bad));
});

test("playing once at the first clip, finished after every announced clip ended", () => {
  const { frames, tracker: t } = tracker();
  t.clipQueued(A); t.clipQueued(A);
  t.clipStarted(A);
  t.announced(A, 2);
  t.clipEnded(A);
  t.clipStarted(A);
  assert.deepEqual(frames, [[A, "playing"]], "playing is sent once");
  t.clipEnded(A);
  assert.deepEqual(frames, [[A, "playing"], [A, "finished"]]);
});

test("finished waits until the bridge says how many clips there are", () => {
  const { frames, tracker: t } = tracker();
  t.clipQueued(A); t.clipStarted(A); t.clipEnded(A);
  assert.deepEqual(frames, [[A, "playing"]], "more clips may still come");
  t.announced(A, 1);
  assert.deepEqual(frames, [[A, "playing"], [A, "finished"]]);
});

test("a skipped clip still counts; nothing played at all is a failure", () => {
  const some = tracker();
  some.tracker.clipQueued(A); some.tracker.clipQueued(A); some.tracker.announced(A, 2);
  some.tracker.clipSkipped(A); some.tracker.clipStarted(A); some.tracker.clipEnded(A);
  assert.deepEqual(some.frames, [[A, "playing"], [A, "finished"]]);
  const none = tracker();
  none.tracker.clipQueued(B); none.tracker.announced(B, 1); none.tracker.clipSkipped(B);
  assert.deepEqual(none.frames, [[B, "failed"]]);
});

test("a stop cancels every open utterance, and later clip ends change nothing", () => {
  const { frames, tracker: t } = tracker();
  t.clipQueued(A); t.clipStarted(A); t.clipQueued(B);
  t.cancelAll();
  t.clipEnded(A); t.announced(A, 1);
  assert.deepEqual(frames, [[A, "playing"], [A, "cancelled"], [B, "cancelled"]]);
});

test("a disconnect forgets open utterances without reporting success", () => {
  const { frames, tracker: t } = tracker();
  t.clipQueued(A); t.clipStarted(A);
  t.clear();
  t.clipEnded(A); t.announced(A, 1);
  assert.deepEqual(frames, [[A, "playing"]]);
});

test("unknown and invalid IDs are ignored, and tracking is bounded", () => {
  const { frames, tracker: t } = tracker();
  t.announced(A, 1); t.clipStarted("nope"); t.clipEnded(undefined);
  assert.deepEqual(frames, []);
  for (let n = 0; n < MAX_TRACKED + 10; n += 1) t.clipQueued(`u-${n.toString(16).padStart(16, "0")}`);
  assert.ok(t.size <= MAX_TRACKED);
});

test("playback frames name the utterance and one of four states", () => {
  assert.deepEqual(JSON.parse(playbackFrame(A, "finished")), { type: "playback", id: A, state: "finished" });
  assert.throws(() => playbackFrame(A, "exploded"));
  assert.throws(() => playbackFrame("nope", "playing"));
});

const CATALOG = { neutral: {}, happy: {} };

test("speak events carry their utterance; utterance events give the clip count", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); // Keep the reconnect timer from firing after the test.
  const page = installPage(t);
  const spoken = [], totals = [];
  let disconnected = 0;
  const controls = connectBridge({ catalog: CATALOG, onStart() {}, onFinish() {}, onExpression() {}, onText() {},
    onSpeak: (event) => spoken.push(event), onUtterance: (event) => totals.push(event),
    onDisconnect: () => { disconnected += 1; } });
  const clip = { type: "speak", id: "0".repeat(16), expression: "neutral", weight: 1, text: "Hi." };
  page.receive({ ...clip, utterance: A });
  page.receive({ ...clip, utterance: "../../x" });
  page.receive(clip);
  assert.deepEqual(spoken.map((event) => event.utterance), [A, undefined], "an invalid utterance drops the clip");
  page.receive({ type: "utterance", id: A, clips: 2 });
  page.receive({ type: "utterance", id: A, clips: -1 });
  page.receive({ type: "utterance", id: "bad", clips: 1 });
  assert.deepEqual(totals, [{ id: A, clips: 2 }]);
  controls.sendPlayback(A, "playing");
  assert.deepEqual(JSON.parse(page.sent.at(-1)), { type: "playback", id: A, state: "playing" });
  page.socket.onclose();
  assert.equal(disconnected, 1);
});

// --- #340 review ---------------------------------------------------------------

function counting() {
  const frames = [];
  return { frames, tracker: new UtteranceTracker((id, state, counts) => frames.push([id, state, counts])) };
}

test("final frames carry played and skipped counts, in either order", () => {
  const a = counting();
  a.tracker.clipQueued(A); a.tracker.clipQueued(A); a.tracker.announced(A, 2);
  a.tracker.clipStarted(A); a.tracker.clipEnded(A); a.tracker.clipSkipped(A);
  assert.deepEqual(a.frames.at(-1), [A, "finished", { played: 1, skipped: 1 }]);
  const b = counting();
  b.tracker.clipQueued(B); b.tracker.clipQueued(B); b.tracker.announced(B, 2);
  b.tracker.clipSkipped(B); b.tracker.clipStarted(B); b.tracker.clipEnded(B);
  assert.deepEqual(b.frames.at(-1), [B, "finished", { played: 1, skipped: 1 }]);
  const none = counting();
  none.tracker.clipQueued(A); none.tracker.clipSkipped(A); none.tracker.announced(A, 1);
  assert.deepEqual(none.frames.at(-1), [A, "failed", { played: 0, skipped: 1 }], "late announcement");
});

test("a stopped utterance refuses its in-flight clips; a new one is accepted", () => {
  const { frames, tracker: t } = counting();
  assert.equal(t.clipQueued(A), true);
  t.clipStarted(A);
  t.cancelAll();
  assert.equal(t.clipQueued(A), false, "clip B of the stopped utterance is refused before loading");
  t.clipStarted(A); t.announced(A, 2);
  assert.deepEqual(frames.map(([, state]) => state), ["playing", "cancelled"]);
  assert.equal(t.clipQueued(B), true, "an unrelated utterance C still plays");
  assert.equal(t.accepts(A), false);
  assert.equal(t.accepts(B), true);
  assert.equal(t.accepts(undefined), true, "chat clips have no utterance");
});

test("the stopped list is bounded", () => {
  const t = new UtteranceTracker(() => {});
  for (let n = 0; n < MAX_TRACKED * 3; n += 1) {
    t.clipQueued(`u-${n.toString(16).padStart(16, "0")}`);
    t.cancelAll();
  }
  assert.ok(t.stoppedSize <= MAX_TRACKED);
});

test("playback frames carry valid counts only", () => {
  assert.deepEqual(JSON.parse(playbackFrame(A, "finished", { played: 1, skipped: 1 })),
    { type: "playback", id: A, state: "finished", played: 1, skipped: 1 });
  assert.deepEqual(JSON.parse(playbackFrame(A, "finished", { played: -1, skipped: 1 })),
    { type: "playback", id: A, state: "finished" });
  assert.deepEqual(JSON.parse(playbackFrame(A, "playing")), { type: "playback", id: A, state: "playing" });
});
