/**
 * Utterance detection for the live microphone (#352, F2).
 *
 * DOM-free pieces, so they run in tests without a browser:
 *
 * - UtteranceDetector turns one microphone level per frame (dBFS) into
 *   start, end and drop events. It learns the room's noise floor, so a steady
 *   fan or hum is not taken for speech.
 * - PcmRecorder keeps a short pre-roll of samples while idle, so the first
 *   word is not clipped when speech is only confirmed a moment after it began.
 * - downsample and encodeWav turn the samples into the 16 kHz mono WAV that
 *   POST /stt already accepts. Audio still goes nowhere else.
 */

/** Frame length the browser side feeds levels at (ms). */
export const FRAME_MS = 20;
const SILENCE_DB = -100;
/** The most time one frame may move the floor by, after a gap such as her speaking (ms). */
const MAX_FLOOR_STEP_MS = 100;

export const DETECTOR_DEFAULTS = Object.freeze({
  calibrateMs: 500, // first frames only learn the noise floor
  marginDb: 12, // speech is this much above the noise floor...
  minDb: -55, // ...and never quieter than this
  startMs: 120, // loud this long before an utterance starts
  endMs: 700, // quiet this long before it ends
  minUtteranceMs: 400, // shorter ones are dropped, like push-to-talk's MIN_RECORD_MS
  maxUtteranceMs: 30_000, // like push-to-talk's MAX_RECORD_SECONDS
  floorRiseDbPerSec: 2, // the floor creeps up slowly...
  floorFallDbPerSec: 20, // ...and falls faster, but one silent frame cannot wipe it
});

const finiteDb = (db) => (Number.isFinite(db) ? Math.min(0, Math.max(SILENCE_DB, db)) : SILENCE_DB);

/**
 * Feed one level per frame; feed() returns null or one event:
 * - { type: 'start', at }: speech began at `at` (the first loud frame).
 * - { type: 'end', start, end, reason }: reason 'silence', or 'limit' when cut at maxUtteranceMs.
 * - { type: 'drop', start, end, reason: 'short' }: too short to be a word.
 *
 * After a cut at the limit, the level heard during the utterance becomes the
 * noise floor, so a hum that started mid-session is learnt rather than
 * recorded again and again.
 */
export class UtteranceDetector {
  constructor(options = {}) {
    Object.assign(this, DETECTOR_DEFAULTS, options);
    this.floor = null;
    this.calibrateFrom = null;
    this.lastNow = null;
    this.reset();
  }

  /** Forget any utterance in progress, without an event. The noise floor is kept. */
  reset() {
    this.speaking = false;
    this.candidateSince = null;
    this.quietSince = null;
    this.startAt = null;
    this.levelSum = 0;
    this.levelCount = 0;
  }

  get threshold() {
    return Math.max((this.floor ?? SILENCE_DB) + this.marginDb, this.minDb);
  }

  feed(level, now) {
    const db = finiteDb(level);
    this.calibrateFrom ??= now;
    const elapsed = this.lastNow === null ? FRAME_MS : Math.min(MAX_FLOOR_STEP_MS, Math.max(0, now - this.lastNow));
    this.lastNow = now;
    if (now - this.calibrateFrom < this.calibrateMs) {
      this.floor = this.floor === null ? db : this.floor * 0.8 + db * 0.2;
      return null;
    }
    const loud = db >= this.threshold;
    return this.speaking ? this.whileSpeaking(db, loud, now) : this.whileQuiet(db, loud, now, elapsed);
  }

  whileQuiet(db, loud, now, elapsed) {
    if (!loud) {
      this.candidateSince = null;
      this.floor ??= db; // no calibration
      const rise = (this.floorRiseDbPerSec * elapsed) / 1000;
      const fall = (this.floorFallDbPerSec * elapsed) / 1000;
      this.floor = Math.max(this.floor - fall, Math.min(db, this.floor + rise));
      return null;
    }
    this.candidateSince ??= now;
    if (now - this.candidateSince + FRAME_MS < this.startMs) return null;
    const at = this.candidateSince;
    this.reset();
    this.speaking = true;
    this.startAt = at;
    return { type: 'start', at };
  }

  whileSpeaking(db, loud, now) {
    this.levelSum += db;
    this.levelCount += 1;
    const start = this.startAt;
    if (now - start >= this.maxUtteranceMs) {
      this.floor = this.levelSum / this.levelCount;
      this.reset();
      return { type: 'end', start, end: now, reason: 'limit' };
    }
    if (loud) {
      this.quietSince = null;
      return null;
    }
    this.quietSince ??= now;
    if (now - this.quietSince + FRAME_MS < this.endMs) return null;
    const end = this.quietSince;
    this.reset();
    return end - start < this.minUtteranceMs
      ? { type: 'drop', start, end, reason: 'short' }
      : { type: 'end', start, end, reason: 'silence' };
  }
}

/** RMS level of samples in dBFS; digital silence and empty input give -100. */
export function levelDb(samples) {
  if (!samples?.length) return SILENCE_DB;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  const rms = Math.sqrt(sum / samples.length);
  return rms > 0 ? Math.max(SILENCE_DB, 20 * Math.log10(rms)) : SILENCE_DB;
}

/** Lower the sample rate by averaging each group of input samples (a simple low-pass). */
export function downsample(samples, fromRate, toRate) {
  const ratio = fromRate / toRate;
  if (ratio <= 1) return Float32Array.from(samples);
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i += 1) {
    const from = Math.floor(i * ratio);
    const to = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = from; j < to; j += 1) sum += samples[j];
    out[i] = sum / (to - from);
  }
  return out;
}

/** 16-bit mono PCM WAV bytes for samples in [-1, 1]; louder samples are clamped. */
export function encodeWav(samples, sampleRate) {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset, value) => { for (let i = 0; i < 4; i += 1) bytes[offset + i] = value.charCodeAt(i); };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => {
    const s = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true);
  });
  return bytes;
}

/**
 * Collects microphone samples for one utterance. While idle it keeps only the
 * last preRollMs; begin() starts a recording from that pre-roll, and a
 * recording stops growing at maxMs (pre-roll included).
 */
export class PcmRecorder {
  constructor({ sampleRate, preRollMs = 300, maxMs = DETECTOR_DEFAULTS.maxUtteranceMs + 1000 }) {
    this.sampleRate = sampleRate;
    this.preRoll = Math.round((sampleRate * preRollMs) / 1000);
    this.max = Math.round((sampleRate * maxMs) / 1000);
    this.cancel();
  }

  /** Add samples; they are copied, since browsers reuse their audio buffers. */
  push(samples) {
    if (!this.recording) {
      this.keep(samples.slice());
      while (this.chunks.length > 1 && this.buffered - this.chunks[0].length >= this.preRoll) {
        this.buffered -= this.chunks.shift().length;
      }
      return;
    }
    const room = this.max - this.buffered;
    if (room > 0) this.keep(samples.slice(0, room));
  }

  keep(chunk) {
    this.chunks.push(chunk);
    this.buffered += chunk.length;
  }

  begin() {
    let keep = this.preRoll;
    const kept = [];
    for (let i = this.chunks.length - 1; i >= 0 && keep > 0; i -= 1) {
      const chunk = this.chunks[i];
      kept.unshift(chunk.length > keep ? chunk.slice(chunk.length - keep) : chunk);
      keep -= Math.min(keep, chunk.length);
    }
    this.chunks = kept;
    this.buffered = this.preRoll - keep;
    this.recording = true;
  }

  /** The recording's samples; empty when not recording. Collecting restarts from nothing. */
  finish() {
    const out = new Float32Array(this.recording ? this.buffered : 0);
    if (this.recording) {
      let offset = 0;
      for (const chunk of this.chunks) { out.set(chunk, offset); offset += chunk.length; }
    }
    this.cancel();
    return out;
  }

  /** Drop everything, recording or not. */
  cancel() {
    this.chunks = [];
    /** Samples held now: a running count, so a push never walks every chunk. */
    this.buffered = 0;
    this.recording = false;
  }
}
