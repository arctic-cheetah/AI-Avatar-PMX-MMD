import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  UtteranceDetector, PcmRecorder, levelDb, downsample, encodeWav, FRAME_MS,
} from '../../renderer/utterance-detector.js';

const QUIET = -70;
const VOICE = -20;

/** Feed one level per frame for ms milliseconds; return every event with its time. */
function run(detector, plan, start = 0) {
  const events = [];
  let now = start;
  for (const [db, ms] of plan) {
    for (let t = 0; t < ms; t += FRAME_MS) {
      const event = detector.feed(db, now);
      if (event) events.push(event);
      now += FRAME_MS;
    }
  }
  return { events, now };
}

test('steady quiet never starts an utterance', () => {
  const { events } = run(new UtteranceDetector(), [[QUIET, 10_000]]);
  assert.deepEqual(events, []);
});

test('speech after quiet starts at its onset and ends after the silence hangover', () => {
  const detector = new UtteranceDetector();
  const { events } = run(detector, [[QUIET, 1000], [VOICE, 1500], [QUIET, 2000]]);
  assert.deepEqual(events.map((e) => e.type), ['start', 'end']);
  const [start, end] = events;
  assert.equal(start.at, 1000, 'start is dated to the first loud frame, not when it was confirmed');
  assert.equal(end.start, 1000);
  assert.equal(end.end, 2500, 'end is dated to where the silence began');
  assert.equal(end.reason, 'silence');
  assert.equal(detector.speaking, false);
});

test('a click shorter than the start time never starts', () => {
  const { events } = run(new UtteranceDetector(), [[QUIET, 1000], [VOICE, 60], [QUIET, 2000]]);
  assert.deepEqual(events, []);
});

test('a sound long enough to start but shorter than a word is dropped, not ended', () => {
  const { events } = run(new UtteranceDetector(), [[QUIET, 1000], [VOICE, 250], [QUIET, 2000]]);
  assert.deepEqual(events.map((e) => e.type), ['start', 'drop']);
  assert.equal(events[1].reason, 'short');
});

test('a pause shorter than the hangover keeps one utterance', () => {
  const { events } = run(new UtteranceDetector(),
    [[QUIET, 1000], [VOICE, 800], [QUIET, 400], [VOICE, 800], [QUIET, 2000]]);
  assert.deepEqual(events.map((e) => e.type), ['start', 'end']);
  assert.equal(events[1].end, 3000);
});

test('a long utterance is cut at the limit, and the next needs quiet first', () => {
  const detector = new UtteranceDetector({ maxUtteranceMs: 5000 });
  const { events } = run(detector, [[QUIET, 1000], [VOICE, 8000]]);
  assert.deepEqual(events.map((e) => e.type), ['start', 'end']);
  assert.equal(events[1].reason, 'limit');
  assert.equal(events[1].end - events[1].start, 5000);
});

test('a steady hum from the start is learnt as the noise floor during calibration', () => {
  const { events } = run(new UtteranceDetector(), [[-40, 10_000]]);
  assert.deepEqual(events, []);
});

test('speech louder than a learnt hum still starts an utterance', () => {
  const { events } = run(new UtteranceDetector(), [[-40, 2000], [-15, 1000], [-40, 2000]]);
  assert.deepEqual(events.map((e) => e.type), ['start', 'end']);
});

test('a hum that appears later is cut at the limit, learnt, and then ignored', () => {
  const detector = new UtteranceDetector({ maxUtteranceMs: 5000 });
  const { events } = run(detector, [[QUIET, 1000], [-40, 20_000], [-10, 1000], [-40, 2000]]);
  assert.deepEqual(events.map((e) => `${e.type}:${e.reason ?? ''}`), ['start:', 'end:limit', 'start:', 'end:silence']);
  assert.equal(events[2].at, 21_000, 'the next start is the real speech, not the hum');
});

test('reset forgets an utterance in progress without an event', () => {
  const detector = new UtteranceDetector();
  run(detector, [[QUIET, 1000], [VOICE, 500]]);
  assert.equal(detector.speaking, true);
  detector.reset();
  assert.equal(detector.speaking, false);
  const { events } = run(detector, [[QUIET, 2000]], 1500);
  assert.deepEqual(events, []);
});

test('non-finite levels count as quiet', () => {
  const detector = new UtteranceDetector();
  const { events } = run(detector, [[QUIET, 1000], [-Infinity, 500], [NaN, 500]]);
  assert.deepEqual(events, []);
});

test('levelDb gives dBFS RMS with a floor for digital silence', () => {
  assert.equal(levelDb(new Float32Array(480)), -100);
  const sine = Float32Array.from({ length: 4800 }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / 48_000));
  assert.ok(Math.abs(levelDb(sine) - -3.01) < 0.05, `full-scale sine is about -3 dBFS, got ${levelDb(sine)}`);
  assert.equal(levelDb(new Float32Array(0)), -100);
});

test('downsample averages each group of samples', () => {
  const out = downsample(Float32Array.from([0, 0.3, 0.6, 1, 1, 1, 0.5]), 48_000, 16_000);
  assert.equal(out.length, 2);
  assert.ok(Math.abs(out[0] - 0.3) < 1e-6);
  assert.ok(Math.abs(out[1] - 1) < 1e-6);
  assert.equal(downsample(Float32Array.from([0.1, 0.2]), 16_000, 16_000).length, 2);
});

test('encodeWav writes a 16-bit mono PCM WAV and clamps samples', () => {
  const bytes = encodeWav(Float32Array.from([0, 1, -1, 2, -2]), 16_000);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (offset) => String.fromCharCode(...bytes.slice(offset, offset + 4));
  assert.equal(text(0), 'RIFF');
  assert.equal(view.getUint32(4, true), 36 + 10);
  assert.equal(text(8), 'WAVE');
  assert.equal(text(12), 'fmt ');
  assert.equal(view.getUint16(20, true), 1, 'PCM');
  assert.equal(view.getUint16(22, true), 1, 'mono');
  assert.equal(view.getUint32(24, true), 16_000);
  assert.equal(view.getUint32(28, true), 32_000, 'byte rate');
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(text(36), 'data');
  assert.equal(view.getUint32(40, true), 10);
  assert.equal(bytes.length, 44 + 10);
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => view.getInt16(44 + 2 * i, true)), [0, 32767, -32768, 32767, -32768]);
});

test('the recorder keeps a pre-roll, so the first word is not clipped', () => {
  const recorder = new PcmRecorder({ sampleRate: 1000, preRollMs: 300, maxMs: 10_000 });
  recorder.push(Float32Array.from({ length: 1000 }, () => 0.1));
  recorder.begin();
  recorder.push(Float32Array.from({ length: 500 }, () => 0.5));
  const pcm = recorder.finish();
  assert.equal(pcm.length, 300 + 500);
  assert.ok(Math.abs(pcm[0] - 0.1) < 1e-6 && Math.abs(pcm[299] - 0.1) < 1e-6 && Math.abs(pcm[300] - 0.5) < 1e-6);
});

test('the recorder stops collecting at its limit and keeps only the pre-roll while idle', () => {
  const recorder = new PcmRecorder({ sampleRate: 1000, preRollMs: 200, maxMs: 1000 });
  for (let i = 0; i < 50; i += 1) recorder.push(new Float32Array(100));
  assert.ok(recorder.buffered <= 200 + 100, `idle memory stays near the pre-roll, got ${recorder.buffered}`);
  recorder.begin();
  for (let i = 0; i < 30; i += 1) recorder.push(new Float32Array(100));
  assert.equal(recorder.finish().length, 1000);
});

test('cancel drops a recording, and finish without begin gives nothing', () => {
  const recorder = new PcmRecorder({ sampleRate: 1000, preRollMs: 200, maxMs: 1000 });
  assert.equal(recorder.finish().length, 0);
  recorder.begin();
  recorder.push(new Float32Array(300));
  recorder.cancel();
  assert.equal(recorder.recording, false);
  assert.equal(recorder.finish().length, 0);
});

// Review follow-ups on #356.
/** Feed one level per frame of frameMs; return the detector's events. */
function feedAt(detector, frameMs, plan, start = 0) {
  const events = [];
  let now = start;
  for (const [db, ms] of plan) {
    for (let t = 0; t < ms; t += frameMs) {
      const event = detector.feed(db, now);
      if (event) events.push(event);
      now += frameMs;
    }
  }
  return events;
}

test('one silent frame does not wipe a learnt hum and start a false utterance', () => {
  const { events } = run(new UtteranceDetector(), [[-40, 2000], [-100, FRAME_MS], [-40, 5000]]);
  assert.deepEqual(events, []);
});

test('the floor still follows a room that gets quieter, within a few seconds', () => {
  const detector = new UtteranceDetector();
  const { events } = run(detector, [[-30, 2000], [-65, 3000], [-45, 1000], [-65, 2000]]);
  assert.deepEqual(events.map((e) => e.type), ['start', 'end'], 'soft speech is heard once the fan is off');
});

test('the floor moves by elapsed time, not by the number of frames', () => {
  const floors = [10, 20, 40].map((frameMs) => {
    const detector = new UtteranceDetector();
    feedAt(detector, frameMs, [[-60, 1000], [-50, 2000]]);
    return detector.floor;
  });
  for (const floor of floors) assert.ok(Math.abs(floor - -56) < 0.2, `2 dB/s for 2 s from -60, got ${floors}`);
});

test('a long gap between frames, as while she speaks, does not let one silent frame wipe the floor', () => {
  const detector = new UtteranceDetector();
  const { now } = run(detector, [[-40, 2000]]);
  detector.feed(-100, now + 10_000);
  const { events } = run(detector, [[-40, 5000]], now + 10_000 + FRAME_MS);
  assert.deepEqual(events, []);
});

test('without calibration the first quiet frame sets the floor', () => {
  const detector = new UtteranceDetector({ calibrateMs: 0 });
  const { events } = run(detector, [[-60, 1000], [VOICE, 800], [-60, 1000]]);
  assert.deepEqual(events.map((e) => e.type), ['start', 'end']);
  assert.ok(Number.isFinite(detector.floor));
});

test('recording keeps a running count instead of adding up every chunk on each push', () => {
  const recorder = new PcmRecorder({ sampleRate: 48_000 });
  recorder.begin();
  for (let i = 0; i < 100; i += 1) recorder.push(new Float32Array(960));
  assert.equal(recorder.buffered, 96_000);
  recorder.chunks.reduce = () => { throw new Error('walked every chunk'); };
  recorder.push(new Float32Array(960));
  assert.equal(recorder.buffered, 96_960);
  assert.equal(recorder.finish().length, 96_960);
  assert.equal(recorder.buffered, 0);
});
