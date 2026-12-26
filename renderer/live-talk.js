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
 *   (FOLLOW_UP_MS) is paused while she speaks, so it starts after her greeting.
 * - While she speaks, frames are ignored and any utterance in progress is
 *   discarded, so she never hears or wakes herself.
 *
 * Dependencies are injected so it runs without a browser in tests; the page
 * wiring (button, greeting, chat path) is F4.
 */
import { browserMicrophone, cleanTranscript, microphoneError } from './voice-input.js';
import { matchWake } from './wake-phrase.js';
import { UtteranceDetector, PcmRecorder, levelDb, downsample, encodeWav } from './utterance-detector.js';

export const FOLLOW_UP_MS = 15_000;  // long enough to answer while driving or cleaning (8 s until 26 Dec)
export const STT_RATE = 16_000;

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
 */
export async function browserLiveMicrophone(onFrame) {
  const stream = await browserMicrophone();
  const context = new AudioContext();
  const release = () => {
    for (const track of stream.getTracks()) track.stop();
    context.close().catch(() => {});
  };
  try {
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
  }) {
    Object.assign(this, { openMicrophone, transcribe, onWake, onMessage, onStatus, onState, followUpMs, setTimer, clearTimer });
    this.detectorOptions = detector;
    this.state = 'off';
    this.speaking = false;
    this.mic = null;
    this.address = null;
    this.timer = null;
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
        this.onStatus(microphoneError(error));
        this.setState('off');
      }
      return;
    }
    if (session !== this.session || this.state !== 'starting') {
      mic.close(); // stopped while the permission prompt was open
      return;
    }
    this.mic = mic;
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
    } else if (this.state === 'listening') {
      this.openWindow();
    }
  }

  /** One microphone frame (about 20 ms of samples at the microphone's rate). */
  frame(samples, now) {
    if (!this.mic || this.speaking) return;
    this.recorder.push(samples);
    const event = this.detector.feed(levelDb(samples), now);
    if (event?.type === 'start') this.recorder.begin();
    else if (event?.type === 'drop') this.recorder.cancel();
    else if (event?.type === 'end') this.queue(this.recorder.finish());
  }

  queue(pcm) {
    if (!pcm.length) return;
    const session = this.session;
    const wav = encodeWav(downsample(pcm, this.mic.sampleRate, STT_RATE), STT_RATE);
    this.chain = this.chain.then(async () => {
      let text;
      try {
        text = cleanTranscript(await this.transcribe(wav));
      } catch (error) {
        if (session === this.session) this.onStatus(`Voice input failed · ${error?.message || 'unknown error'}`);
        return;
      }
      if (session === this.session && text) this.heard(text);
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

  openWindow() {
    this.clearWindow();
    if (this.speaking) return;
    this.timer = this.setTimer(() => {
      this.timer = null;
      if (this.state !== 'listening') return;
      this.address = null;
      this.setState('waiting');
      this.onStatus('Stopped listening · say “Hi Yidhari!” to wake me');
    }, this.followUpMs);
  }

  clearWindow() {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }
}
