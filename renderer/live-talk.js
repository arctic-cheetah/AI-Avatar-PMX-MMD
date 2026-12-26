/**
 * Live talk (#352, F3): a hands-free microphone that wakes on "Hi Yidhari!".
 *
 *   off ──start──► starting ──mic open──► waiting ──wake phrase──► listening
 *    ▲                                       ▲                         │
 *    └────────────stop (any state)───────────┴── message sent or timeout
 *
 * - waiting: every utterance is transcribed locally only to look for the wake
 *   phrase. Anything else is dropped: never shown, logged or passed on.
 * - listening: the next utterance is the follow-up message. The window
 *   (FOLLOW_UP_MS) starts after her greeting, and is paused while you speak and
 *   while your words are transcribed, so a late follow-up is not cut off.
 * - While she speaks, frames are ignored and any utterance in progress is
 *   discarded, so she never hears or wakes herself. For ECHO_MS afterwards,
 *   sound cannot start an utterance, but it is kept as pre-roll for a quick answer.
 *
 * Dependencies are injected so it runs without a browser in tests; the page
 * wiring (button, greeting, chat path) is F4.
 */
import { browserMicrophone, cleanTranscript, microphoneError } from './voice-input.js';
import { matchWake } from './wake-phrase.js';
import { UtteranceDetector, PcmRecorder, levelDb, downsample, encodeWav } from './utterance-detector.js';

export const FOLLOW_UP_MS = 15_000;  // long enough to answer while driving or cleaning (8 s until 26 Dec)
export const REPEAT_MS = 5000;  // at least this long to say it again when your words were not caught
export const ECHO_MS = 300;  // the room's echo of her last word
export const STT_RATE = 16_000;
const RESUME_MS = 2000;  // resume() can wait for ever without a click

/**
 * Her fixed replies to "Hi Yidhari!" (F4): spoken by the bridge without the LLM.
 * Moods must be in expressions.json and gestures speech-safe in actions.json.
 */
export const WAKE_REPLIES = Object.freeze([
  { text: "Yes? I'm listening.", mood: 'attentive', weight: 0.6, action: 'lean-in' },
  { text: "I'm here! What is it?", mood: 'soft-smile', weight: 0.6, action: 'tilt-left' },
  { text: 'Mm? Yes, love?', mood: 'soft-smile', weight: 0.5, action: 'tilt-right' },
  { text: 'Hai! Go ahead.', mood: 'attentive', weight: 0.5, action: 'nod-yes' },
]);

/** The reply for the count-th wake: they take turns. */
export function wakeReply(count) {
  return WAKE_REPLIES[((count % WAKE_REPLIES.length) + WAKE_REPLIES.length) % WAKE_REPLIES.length];
}

/** Whether this browser can run live talk: a microphone, Web Audio and an AudioWorklet. */
export function liveTalkSupported() {
  return Boolean(globalThis.navigator?.mediaDevices?.getUserMedia && globalThis.AudioContext && globalThis.AudioWorkletNode);
}

/**
 * Open the microphone for live talk. An AudioWorklet hands over 20 ms frames of
 * raw samples; nothing is played back. close() releases the microphone.
 * The audio context is made before the permission prompt: a slow answer uses up
 * the click, and a context made after it may stay suspended and hear nothing.
 */
export async function browserLiveMicrophone(onFrame, { resumeMs = RESUME_MS } = {}) {
  const context = new AudioContext();
  let stream = null;
  const release = () => {
    for (const track of stream?.getTracks() ?? []) track.stop();
    context.close().catch(() => {});
  };
  try {
    stream = await browserMicrophone();
    await ensureRunning(context, resumeMs);
    await context.audioWorklet.addModule(new URL('./live-mic-worklet.js', import.meta.url));
    const source = context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(context, 'live-mic-frames', {
      processorOptions: { frameSamples: Math.round(context.sampleRate / 50) },
    });
    // A silent gain keeps the graph pulled without playing the microphone aloud.
    const mute = context.createGain();
    mute.gain.value = 0;
    node.port.onmessage = (event) => onFrame(event.data, performance.now());
    source.connect(node).connect(mute).connect(context.destination);
    return {
      sampleRate: context.sampleRate,
      close: () => { node.port.onmessage = null; source.disconnect(); release(); },
    };
  } catch (error) {
    release();
    throw error;
  }
}

/** Resume a suspended context; throws, with a status to show, if the browser keeps it suspended. */
async function ensureRunning(context, ms) {
  if (context.state !== 'suspended') return;
  let timer;
  await Promise.race([
    context.resume().catch(() => {}),
    new Promise((resolve) => { timer = setTimeout(resolve, ms); }),
  ]);
  clearTimeout(timer);
  if (context.state === 'suspended') {
    throw Object.assign(new Error('audio context suspended'), {
      status: 'The browser paused the audio · click 🎙️ Talk with Yidhari again',
    });
  }
}

export class LiveTalk {
  /**
   * @param {object} deps
   * @param {(onFrame: (samples: Float32Array, now: number) => void) => Promise<{ sampleRate: number, close: () => void }>} deps.openMicrophone
   * @param {(wav: Uint8Array) => Promise<string>} deps.transcribe
   * @param {(wake: { address: string | null, request: string }) => void} deps.onWake she should greet back
   * @param {(message: { text: string, request: string, address: string | null }) => void} deps.onMessage
   *   the follow-up: text is your full words (shown and sent), request the part after her name
   */
  constructor({
    openMicrophone, transcribe, onWake, onMessage,
    onStatus = () => {}, onState = () => {},
    followUpMs = FOLLOW_UP_MS, detector = {},
    // Wrapped: browsers throw "Illegal invocation" when setTimeout is called as this.setTimer().
    setTimer = (callback, ms) => setTimeout(callback, ms),
    clearTimer = (id) => clearTimeout(id),
    now = () => performance.now(),
  }) {
    Object.assign(this, { openMicrophone, transcribe, onWake, onMessage, onStatus, onState, followUpMs, setTimer, clearTimer, now });
    this.detectorOptions = detector;
    this.state = 'off';
    this.speaking = false;
    this.mic = null;
    this.address = null;
    this.timer = null;
    /** The follow-up window's time left (ms) when it was last opened, and when that was. */
    this.windowLeft = 0;
    this.windowFrom = 0;
    /** Utterances waiting for their transcript; the window stays paused meanwhile. */
    this.pending = 0;
    /** Ignore sound until this time: the echo of her last word. */
    this.echoUntil = 0;
    /** Bumped on stop, so results from an older session are ignored. */
    this.session = 0;
    this.chain = Promise.resolve();
  }

  setState(state) {
    this.state = state;
    this.onState(state);
  }

  async start() {
    if (this.state !== 'off') return;
    const session = ++this.session;
    this.setState('starting');
    let mic;
    try {
      mic = await this.openMicrophone((samples, now) => this.frame(samples, now));
    } catch (error) {
      if (session === this.session) {
        this.onStatus(error?.status ?? microphoneError(error));
        this.setState('off');
      }
      return;
    }
    if (session !== this.session || this.state !== 'starting') {
      mic.close(); // stopped while the permission prompt was open
      return;
    }
    this.mic = mic;
    this.pending = 0;
    this.detector = new UtteranceDetector(this.detectorOptions);
    this.recorder = new PcmRecorder({ sampleRate: mic.sampleRate });
    this.setState('waiting');
    this.onStatus('🎙️ Live talk on · say “Hi Yidhari!”');
  }

  /** Turn live talk off at once and release the microphone. */
  stop() {
    if (this.state === 'off') return;
    this.session += 1;
    this.clearWindow();
    this.recorder?.cancel();
    this.mic?.close();
    this.mic = null;
    this.address = null;
    this.setState('off');
    this.onStatus('Live talk off');
  }

  /** Resolves once every utterance handed to the transcriber so far has been handled. */
  settled() {
    return this.chain;
  }

  /** She started or stopped speaking: mute the microphone path while she talks. */
  setSpeaking(speaking) {
    this.speaking = Boolean(speaking);
    if (this.state === 'off' || this.state === 'starting') return;
    if (this.speaking) {
      this.detector.reset();
      this.recorder.cancel();
      this.clearWindow();
      return;
    }
    this.echoUntil = this.now() + ECHO_MS;
    if (this.state === 'listening') this.openWindow();
  }

  /** One microphone frame (about 20 ms of samples at the microphone's rate). */
  frame(samples, now) {
    if (!this.mic || this.speaking) return;
    this.recorder.push(samples);
    if (now < this.echoUntil) return;
    const event = this.detector.feed(levelDb(samples), now);
    if (event?.type === 'start') {
      this.recorder.begin();
      this.pauseWindow();
    } else if (event?.type === 'drop') {
      this.recorder.cancel();
      this.resumeWindow();
    } else if (event?.type === 'end') {
      this.queue(this.recorder.finish());
    }
  }

  queue(pcm) {
    if (!pcm.length) { this.resumeWindow(); return; }
    const session = this.session;
    const micRate = this.mic.sampleRate;
    // A headset microphone at 8 kHz is not raised to 16 kHz, so its WAV must say 8 kHz.
    const rate = Math.min(micRate, STT_RATE);
    this.pending += 1;
    this.chain = this.chain.then(async () => {
      if (session !== this.session) return; // stopped before its turn
      let text = '';
      try {
        text = cleanTranscript(await this.transcribe(encodeWav(downsample(pcm, micRate, rate), rate)));
      } catch (error) {
        if (session === this.session) this.onStatus(`Voice input failed · ${error?.message || 'unknown error'}`);
      }
      if (session !== this.session) return;
      this.pending -= 1;
      try {
        if (text) this.heard(text);
      } catch (error) {
        // A page callback failed; later speech must still be heard.
        console.warn('Live talk could not handle what it heard', error);
      }
      this.resumeWindow(REPEAT_MS);
    });
  }

  heard(text) {
    const wake = matchWake(text);
    if (this.state === 'waiting' && !wake) return; // not for her: dropped unseen
    if (wake) {
      this.address = wake.address;
      this.onWake(wake);
      if (!wake.request) {
        this.listen();
        return;
      }
      this.send(wake.request, text);
      return;
    }
    if (this.state === 'listening') this.send(text, text);
  }

  listen() {
    this.setState('listening');
    this.onStatus('👂 Listening…');
    this.openWindow();
  }

  send(request, text) {
    const address = this.address;
    this.clearWindow();
    this.address = null;
    this.setState('waiting');
    this.onMessage({ text, request, address });
  }

  /** True while the follow-up window must wait: she or you are speaking, or your words are being transcribed. */
  get windowHeld() {
    return this.speaking || this.detector.speaking || this.pending > 0;
  }

  /** Open the window for ms. While held, only the time is kept, for resumeWindow(). */
  openWindow(ms = this.followUpMs) {
    this.clearWindow();
    this.windowLeft = ms;
    if (this.windowHeld) return;
    this.windowFrom = this.now();
    this.timer = this.setTimer(() => {
      this.timer = null;
      if (this.state !== 'listening') return;
      this.address = null;
      this.setState('waiting');
      this.onStatus('Stopped listening · say “Hi Yidhari!” to wake me');
    }, ms);
  }

  /** Stop the clock and keep the time left. */
  pauseWindow() {
    if (this.timer === null) return;
    this.windowLeft = Math.max(0, this.windowLeft - (this.now() - this.windowFrom));
    this.clearWindow();
  }

  /** Carry on with the time left, or at least atLeast ms; a noise never restarts the whole window. */
  resumeWindow(atLeast = 0) {
    if (this.state !== 'listening' || this.timer !== null || this.windowHeld) return;
    this.openWindow(Math.max(this.windowLeft, atLeast));
  }

  clearWindow() {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }
}
