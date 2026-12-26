import test from "node:test";
import assert from "node:assert/strict";
import { IdleTaps } from "../../renderer/idle-taps.js";

function fixture(t) {
  const canvas = new EventTarget(), controls = new EventTarget();
  canvas.getBoundingClientRect = () => ({ left: 10, top: 20, width: 200, height: 100 });
  const h = { busy: false, requests: [], starts: [], loads: 0, hit: { region: "nose", side: null } };
  const taps = new IdleTaps({
    canvas, controls, idle: () => !h.busy,
    pick: ({ x, y }) => x === 0 && y === 0 ? h.hit : null,
    request: (region, ref) => h.requests.push([region, ref]),
    load: async id => { h.loads++; return id; },
    play: async (clip, guard) => { await h.wait; return guard(); },
    react: (hit, gesture) => h.starts.push([hit.region, gesture]),
  });
  t.after(() => taps.cancel());
  const fire = (type, values) => canvas.dispatchEvent(Object.assign(new Event(type), {
    pointerId: 1, isPrimary: true, button: 0, clientX: 110, clientY: 70, ...values,
  }));
  Object.assign(h, { taps, controls, fire, down: () => fire("pointerdown"), up: () => fire("pointerup") });
  h.click = () => { h.down(); h.up(); };
  return h;
}

test("reject background, camera gestures, second pointers, non-primary buttons and cancellation", t => {
  const h = fixture(t);
  h.taps.ready(true);
  for (const event of ["pointercancel", "lostpointercapture", "wheel"]) {
    h.down(); h.fire(event); h.up();
  }
  h.down(); h.fire("pointermove", { clientX: 130 }); h.up();
  h.down(); h.controls.dispatchEvent(new Event("change")); h.up();
  h.down(); h.fire("pointerdown", { pointerId: 2, isPrimary: false }); h.up();
  h.fire("pointerdown", { button: 2 }); h.up();
  h.fire("pointerdown", { clientX: 111 }); h.up();
  h.down(); h.fire("pointerup", { clientX: 111 });
  assert.deepEqual(h.requests, []);
  h.click();
  assert.deepEqual(h.requests, [["nose", 1]]);
});

test("disabled, busy at either end, or a whole speech inside a press discards it", t => {
  const h = fixture(t);
  h.click();
  h.taps.ready(true);
  h.busy = true; h.down(); h.busy = false; h.up();
  h.down(); h.busy = true; h.up(); h.busy = false;
  h.down(); h.taps.cancel(); h.up();
  h.down(); h.taps.ready(false); h.taps.ready(true); h.up();
  assert.deepEqual(h.requests, []);
});

test("only a fresh tap can recover after a stale response, failed clip or interrupted setup", async t => {
  const h = fixture(t);
  h.taps.ready(true);
  h.click(); h.click();
  assert.equal(h.requests.length, 1);
  h.taps.cancel();
  h.click();
  await h.taps.clip(1, "old");
  assert.equal(h.loads, 0);
  await h.taps.clip(2, null);
  h.click();
  const deferred = Promise.withResolvers();
  h.wait = deferred.promise;
  const playing = h.taps.clip(3, "late");
  await Promise.resolve();
  h.click();
  h.taps.cancel();
  h.click();
  deferred.resolve();
  await playing;
  assert.deepEqual(h.starts, []);
  await h.taps.clip(4, "fresh");
  assert.equal(h.starts.length, 1);
  assert.equal(h.requests.length, 4);
});

test("busy just before playback aborts without drawing a gesture", async t => {
  const h = fixture(t);
  h.taps.ready(true);
  h.click();
  const promise = h.taps.clip(1, "late");
  h.busy = true;
  await promise;
  assert.deepEqual(h.starts, []);
  h.busy = false;
  h.click();
  assert.equal(h.requests.length, 2);
});
