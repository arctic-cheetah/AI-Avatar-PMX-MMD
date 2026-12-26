import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveTalk, FOLLOW_UP_MS, browserLiveMicrophone } from '../../renderer/live-talk.js';

const RATE = 16_000;
const FRAME = RATE / 50; // 20 ms
const QUIET = 0.0003; // about -70 dBFS
const VOICE = 0.1; // -20 dBFS

/** A live-talk session with a fake microphone, transcriber and timers. */
function harness({ transcripts = [], rate = RATE, micError = null, holdMic = false, failWith = null, callbacks = {} } = {}) {
  const calls = { wake: [], message: [], status: [], states: [], wavs: [], closed: 0 };
  const timers = new Map();
  let nextTimer = 1;
  let clock = 0;
  let onFrame = null;
  let releaseMic;
  const mic = { sampleRate: rate, close: () => { calls.closed += 1; } };
  const talk = new LiveTalk({
    openMicrophone: (frame) => {
      if (micError) return Promise.reject(micError);
      onFrame = frame;
      if (holdMic) return new Promise((resolve) => { releaseMic = () => resolve(mic); });
      return Promise.resolve(mic);
    },
    transcribe: async (wav) => {
      calls.wavs.push(wav);
      if (failWith) throw failWith;
      return transcripts.shift() ?? '';
    },
    onWake: (wake) => calls.wake.push(wake),
    onMessage: (message) => calls.message.push(message),
    onStatus: (text) => calls.status.push(text),
    onState: (state) => calls.states.push(state),
    setTimer: (callback, ms) => { const id = nextTimer++; timers.set(id, { callback, ms }); return id; },
    clearTimer: (id) => timers.delete(id),
    now: () => clock,
    ...callbacks,
  });
  const frames = (amplitude, ms) => {
    const size = (rate / 1000) * 20;
    for (let t = 0; t < ms; t += 20) {
      onFrame?.(new Float32Array(size).fill(amplitude), clock);
      clock += 20;
    }
  };
  /** One spoken utterance: quiet, speech, then enough quiet for it to end. */
  const utter = (ms = 800) => { frames(QUIET, 600); frames(VOICE, ms); frames(QUIET, 1000); };
  const fireTimers = () => { const due = [...timers.values()]; timers.clear(); for (const t of due) t.callback(); };
  return { talk, calls, timers, frames, utter, fireTimers, releaseMic: () => releaseMic() };
}

test('starting opens the microphone and waits for the wake phrase; stopping releases it', async () => {
  const { talk, calls } = harness();
  await talk.start();
  assert.equal(talk.state, 'waiting');
  assert.deepEqual(calls.states, ['starting', 'waiting']);
  talk.stop();
  assert.equal(talk.state, 'off');
  assert.equal(calls.closed, 1);
});

test('a denied microphone leaves it off with a readable status', async () => {
  const error = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
  const { talk, calls } = harness({ micError: error });
  await talk.start();
  assert.equal(talk.state, 'off');
  assert.match(calls.status.at(-1), /permission denied/i);
});

test('stopping while the permission prompt is open releases the microphone when it arrives', async () => {
  const h = harness({ holdMic: true });
  const starting = h.talk.start();
  h.talk.stop();
  h.releaseMic();
  await starting;
  assert.equal(h.talk.state, 'off');
  assert.equal(h.calls.closed, 1);
});

test('speech without the wake phrase is dropped without being shown anywhere', async () => {
  const h = harness({ transcripts: ['my secret password is hunter2'] });
  await h.talk.start();
  h.utter();
  await h.talk.settled();
  assert.equal(h.calls.wavs.length, 1, 'it was transcribed to look for the wake phrase');
  assert.deepEqual(h.calls.wake, []);
  assert.deepEqual(h.calls.message, []);
  assert.ok(!h.calls.status.some((text) => /secret|hunter2/.test(text)), 'the words never reach the status line');
  assert.equal(h.talk.state, 'waiting');
});

test('"Hi Yidhari!" wakes her, and the next utterance is the follow-up message', async () => {
  const h = harness({ transcripts: ['Hi Yidhari!', 'Run the tests, please.'] });
  await h.talk.start();
  h.utter();
  await h.talk.settled();
  assert.deepEqual(h.calls.wake, [{ address: null, request: '' }]);
  assert.equal(h.talk.state, 'listening');
  h.utter();
  await h.talk.settled();
  assert.deepEqual(h.calls.message, [{ text: 'Run the tests, please.', request: 'Run the tests, please.', address: null }]);
  assert.equal(h.talk.state, 'waiting');
});

test('a wake phrase that carries a request sends it at once', async () => {
  const h = harness({ transcripts: ["Hi Yidhari, what's the time?"] });
  await h.talk.start();
  h.utter();
  await h.talk.settled();
  assert.deepEqual(h.calls.wake, [{ address: null, request: "what's the time?" }]);
  // Your full words are kept for your bubble; request is the part after her name.
  assert.deepEqual(h.calls.message, [{ text: "Hi Yidhari, what's the time?", request: "what's the time?", address: null }]);
  assert.equal(h.talk.state, 'waiting');
});

test('the address from the wake phrase goes with the follow-up', async () => {
  const h = harness({ transcripts: ['Hi Yidhari-57!', 'How is it going?'] });
  await h.talk.start();
  h.utter();
  h.utter();
  await h.talk.settled();
  assert.deepEqual(h.calls.message, [{ text: 'How is it going?', request: 'How is it going?', address: '57' }]);
});

test('a second wake phrase while listening wakes her again with its own address', async () => {
  const h = harness({ transcripts: ['Hi Yidhari!', 'Yidhari-57!', 'Status?'] });
  await h.talk.start();
  h.utter(); h.utter(); h.utter();
  await h.talk.settled();
  assert.equal(h.calls.wake.length, 2);
  assert.deepEqual(h.calls.message, [{ text: 'Status?', request: 'Status?', address: '57' }]);
});

test('the follow-up window closes after its time, and later speech needs the wake phrase again', async () => {
  const h = harness({ transcripts: ['Hi Yidhari!', 'just talking to myself'] });
  await h.talk.start();
  h.utter();
  await h.talk.settled();
  assert.deepEqual([...h.timers.values()].map((t) => t.ms), [FOLLOW_UP_MS]);
  h.fireTimers();
  assert.equal(h.talk.state, 'waiting');
  h.utter();
  await h.talk.settled();
  assert.deepEqual(h.calls.message, []);
});

test('she never hears herself: speech while she speaks is ignored, and the window waits for her to finish', async () => {
  const h = harness({ transcripts: ['Hi Yidhari!', 'Run the tests.'] });
  await h.talk.start();
  h.utter();
  await h.talk.settled();
  h.talk.setSpeaking(true); // her greeting
  assert.equal(h.timers.size, 0, 'the window is paused while she speaks');
  h.utter();
  await h.talk.settled();
  assert.equal(h.calls.wavs.length, 1, 'nothing was recorded while she spoke');
  h.talk.setSpeaking(false);
  assert.deepEqual([...h.timers.values()].map((t) => t.ms), [FOLLOW_UP_MS], 'the window starts when she finishes');
  h.utter();
  await h.talk.settled();
  assert.deepEqual(h.calls.message, [{ text: 'Run the tests.', request: 'Run the tests.', address: null }]);
});

test('an utterance in progress when she starts speaking is discarded', async () => {
  const h = harness({ transcripts: ['Hi Yidhari!'] });
  await h.talk.start();
  h.frames(QUIET, 600);
  h.frames(VOICE, 500);
  h.talk.setSpeaking(true);
  h.frames(VOICE, 500);
  h.talk.setSpeaking(false);
  h.frames(QUIET, 1000);
  await h.talk.settled();
  assert.equal(h.calls.wavs.length, 0);
});

test('each utterance is sent as 16 kHz WAV with its pre-roll, even from a 48 kHz microphone', async () => {
  const h = harness({ rate: 48_000, transcripts: ['hello'] });
  await h.talk.start();
  h.utter(800);
  await h.talk.settled();
  const wav = h.calls.wavs[0];
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
  assert.equal(view.getUint32(24, true), 16_000);
  const seconds = view.getUint32(40, true) / 2 / 16_000;
  assert.ok(seconds >= 0.8 + 0.25, `speech plus pre-roll, got ${seconds} s`);
});

test('clicks too short to be words are never transcribed', async () => {
  const h = harness();
  await h.talk.start();
  h.frames(QUIET, 600);
  h.frames(VOICE, 200);
  h.frames(QUIET, 1000);
  await h.talk.settled();
  assert.equal(h.calls.wavs.length, 0);
});

test('a transcription failure is reported and live talk keeps listening', async () => {
  const h = harness({ failWith: new Error('worker down') });
  await h.talk.start();
  h.utter();
  await h.talk.settled();
  assert.match(h.calls.status.at(-1), /worker down/);
  assert.equal(h.talk.state, 'waiting');
});

test('stopping during a transcription ignores its result', async () => {
  const h = harness({ transcripts: ["Hi Yidhari, what's the time?"] });
  await h.talk.start();
  h.utter();
  h.talk.stop();
  await h.talk.settled();
  assert.deepEqual(h.calls.wake, []);
  assert.deepEqual(h.calls.message, []);
  assert.equal(h.talk.state, 'off');
});

test('frames after stopping are ignored', async () => {
  const h = harness({ transcripts: ['Hi Yidhari!'] });
  await h.talk.start();
  h.talk.stop();
  h.utter();
  await h.talk.settled();
  assert.equal(h.calls.wavs.length, 0);
});

test('wake replies are short fixed lines with real moods and speech-safe gestures', async () => {
  const { WAKE_REPLIES, wakeReply } = await import('../../renderer/live-talk.js');
  const { readFile } = await import('node:fs/promises');
  const moods = JSON.parse(await readFile(new URL('../../renderer/expressions.json', import.meta.url)));
  const actions = JSON.parse(await readFile(new URL('../../renderer/actions.json', import.meta.url)));
  assert.ok(WAKE_REPLIES.length >= 2);
  for (const reply of WAKE_REPLIES) {
    assert.ok(reply.text.length > 0 && reply.text.length <= 80, reply.text);
    assert.doesNotMatch(reply.text, /[[\]]/, 'no inline tags: the frame carries mood and gesture');
    assert.ok(reply.mood in (moods.expressions ?? moods), `${reply.mood} is a mood`);
    assert.ok(reply.weight > 0 && reply.weight <= 1);
    const action = (actions.actions ?? actions)[reply.action];
    assert.ok(action?.speech, `${reply.action} plays while speaking`);
  }
  // They take turns, so she doesn't say the same line every time.
  assert.notDeepEqual(wakeReply(0), wakeReply(1));
  assert.deepEqual(wakeReply(WAKE_REPLIES.length), wakeReply(0));
});

test('a wake phrase with a request and an address keeps all three', async () => {
  const h = harness({ transcripts: ['Hi Yidhari-57, status?'] });
  await h.talk.start();
  h.utter();
  await h.talk.settled();
  assert.deepEqual(h.calls.message, [{ text: 'Hi Yidhari-57, status?', request: 'status?', address: '57' }]);
});

test('the follow-up window gives you 15 seconds, long enough to answer while driving or cleaning', async () => {
  const h = harness({ transcripts: ['Hi Yidhari!'] });
  await h.talk.start();
  h.utter();
  await h.talk.settled();
  assert.deepEqual([...h.timers.values()].map((t) => t.ms), [15_000]);
});

// Review follow-ups on #354, #356, #357, #359 and #371.
const windows = (h) => [...h.timers.values()].map((t) => t.ms);

test('an 8 kHz microphone gets a WAV that says 8 kHz, so Whisper hears the right speed', async () => {
  const h = harness({ rate: 8000, transcripts: ['hello'] });
  await h.talk.start();
  h.utter(800);
  await h.talk.settled();
  const view = new DataView(h.calls.wavs[0].buffer);
  assert.equal(view.getUint32(24, true), 8000);
  const seconds = view.getUint32(40, true) / 2 / 8000;
  assert.ok(seconds > 1 && seconds < 2.5, `about the spoken length, got ${seconds} s`);
});

test('a follow-up begun just before the window ends is not cut off', async () => {
  const h = harness({ transcripts: ['Hi Yidhari!', 'Run the tests.'] });
  await h.talk.start();
  h.utter();
  await h.talk.settled();
  h.frames(QUIET, 14_000);
  h.frames(VOICE, 1000);
  assert.deepEqual(windows(h), [], 'the window is paused while you talk');
  h.frames(QUIET, 1000);
  assert.deepEqual(windows(h), [], 'and while your words are transcribed');
  h.fireTimers();
  await h.talk.settled();
  assert.deepEqual(h.calls.message.map((m) => m.text), ['Run the tests.']);
});

test('a short noise only pauses the window: the time left carries on', async () => {
  const h = harness({ transcripts: ['Hi Yidhari!'] });
  await h.talk.start();
  h.utter();
  await h.talk.settled();
  h.frames(QUIET, 10_000);
  h.frames(VOICE, 200);
  h.frames(QUIET, 1000);
  const [left] = windows(h);
  assert.ok(left > 4000 && left <= 5000, `about 5 s left, got ${left}`);
  assert.equal(h.talk.state, 'listening');
});

for (const [name, options, empty] of [
  ['an empty transcript', { transcripts: ['Hi Yidhari!', ''] }, true],
  ['a failed transcription', { transcripts: ['Hi Yidhari!'] }, false],
]) {
  test(`${name} near the end of the window leaves you time to say it again`, async () => {
    const h = harness(options);
    await h.talk.start();
    h.utter();
    await h.talk.settled();
    h.frames(QUIET, 14_500);
    if (!empty) h.talk.transcribe = async () => { throw new Error('worker down'); };
    h.frames(VOICE, 800);
    h.frames(QUIET, 1000);
    await h.talk.settled();
    assert.equal(h.talk.state, 'listening');
    assert.equal(windows(h).length, 1);
    assert.ok(windows(h)[0] >= 5000, `at least 5 s, got ${windows(h)}`);
  });
}

test('utterances still queued when live talk stops are not transcribed', async () => {
  const h = harness({ transcripts: ['one', 'two'] });
  await h.talk.start();
  h.utter();
  h.utter();
  h.talk.stop();
  await h.talk.settled();
  assert.equal(h.calls.wavs.length, 0);
});

test('a page callback that throws does not stop later speech from being heard', async (t) => {
  t.mock.method(console, 'warn', () => {});
  let first = true;
  const heard = [];
  const h = harness({
    transcripts: ['Hi Yidhari, one', 'Hi Yidhari, two'],
    callbacks: { onMessage: (m) => { if (first) { first = false; throw new Error('page bug'); } heard.push(m.request); } },
  });
  await h.talk.start();
  h.utter();
  h.utter();
  await h.talk.settled();
  assert.deepEqual(heard, ['two']);
});

test('the echo of her voice just after she stops is not taken for speech', async () => {
  const h = harness({ transcripts: ['Hi Yidhari!', 'echo'] });
  await h.talk.start();
  h.utter();
  await h.talk.settled();
  h.talk.setSpeaking(true);
  h.frames(VOICE, 1000);
  h.talk.setSpeaking(false);
  // The room's tail alone is too short to be a word; joined to a small noise it was not.
  h.frames(VOICE, 280);
  h.frames(QUIET, 300);
  h.frames(VOICE, 140);
  h.frames(QUIET, 1000);
  await h.talk.settled();
  assert.deepEqual(h.calls.message, []);
  assert.equal(h.calls.wavs.length, 1);
});

test('answering her straight away is still recorded from your first word', async () => {
  const h = harness({ transcripts: ['Hi Yidhari!', 'Yes please.'] });
  await h.talk.start();
  h.utter();
  await h.talk.settled();
  h.talk.setSpeaking(true);
  h.frames(QUIET, 1000);
  h.talk.setSpeaking(false);
  h.frames(QUIET, 200);
  h.frames(VOICE, 1000); // begins inside the cooldown
  h.frames(QUIET, 1000);
  await h.talk.settled();
  assert.deepEqual(h.calls.message.map((m) => m.text), ['Yes please.']);
  const wav = h.calls.wavs[1];
  const samples = new Int16Array(wav.buffer, 44);
  const loud = samples.filter((s) => Math.abs(s) > 1000).length / RATE;
  assert.ok(loud >= 0.98, `all of the 1 s of speech is kept, got ${loud} s`);
});

/** Browser audio stand-ins; the context starts suspended and resume() behaves as told. */
function fakeAudio(t, { resume = 'runs', micError = null } = {}) {
  const log = [];
  const put = (name, value) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => { if (old) Object.defineProperty(globalThis, name, old); else delete globalThis[name]; });
  };
  const track = { stop: () => log.push('track stopped') };
  put('navigator', { mediaDevices: { getUserMedia: async () => {
    log.push('ask');
    if (micError) throw micError;
    return { getTracks: () => [track] };
  } } });
  const node = () => ({ connect: (next) => next, disconnect() {}, gain: {}, port: {} });
  put('AudioContext', class {
    constructor() { log.push('context'); this.state = 'suspended'; this.sampleRate = 48_000; this.audioWorklet = { addModule: async () => {} }; }
    resume() {
      log.push('resume');
      if (resume === 'hangs') return new Promise(() => {}); // as Chrome does without a click
      this.state = 'running';
      return Promise.resolve();
    }
    async close() { log.push('context closed'); }
    createMediaStreamSource() { return node(); }
    createGain() { return node(); }
  });
  put('AudioWorkletNode', class { constructor() { Object.assign(this, node()); } });
  return log;
}

test('the audio context is made during the click, before the permission prompt, and resumed', async (t) => {
  const log = fakeAudio(t);
  const mic = await browserLiveMicrophone(() => {});
  assert.ok(log.indexOf('context') < log.indexOf('ask'), log.join(', '));
  assert.ok(log.includes('resume'));
  assert.equal(mic.sampleRate, 48_000);
});

test('audio the browser keeps suspended releases the microphone and says so, instead of a deaf "Live"', async (t) => {
  const log = fakeAudio(t, { resume: 'hangs' });
  const h = harness();
  h.talk.openMicrophone = (onFrame) => browserLiveMicrophone(onFrame, { resumeMs: 5 });
  await h.talk.start();
  assert.equal(h.talk.state, 'off');
  assert.match(h.calls.status.at(-1), /paused.*click/i);
  assert.ok(log.includes('track stopped') && log.includes('context closed'));
});

test('a denied microphone closes the audio context too', async (t) => {
  const log = fakeAudio(t, { micError: new Error('denied') });
  await assert.rejects(browserLiveMicrophone(() => {}), /denied/);
  assert.ok(log.includes('context closed'));
});
