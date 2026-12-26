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
import { cleanTranscript, microphoneError } from './voice-input.js';
import { matchWake } from './wake-phrase.js';
import { UtteranceDetector, PcmRecorder, levelDb, downsample, encodeWav } from './utterance-detector.js';

export const FOLLOW_UP_MS = 8000;
export const STT_RATE = 16_000;

export class LiveTalk {
  /**
   * @param {object} deps
   * @param {(onFrame: (samples: Float32Array, now: number) => void) => Promise<{ sampleRate: number, close: () => void }>} deps.openMicrophone
   * @param {(wav: Uint8Array) => Promise<string>} deps.transcribe
   * @param {(wake: { address: string | null, request: string }) => void} deps.onWake she should greet back
   * @param {(message: { text: string, address: string | null }) => void} deps.onMessage the follow-up to send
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
      this.send(wake.request);
      return;
    }
    if (this.state === 'listening') this.send(text);
  }

  listen() {
    this.setState('listening');
    this.onStatus('👂 Listening…');
    this.openWindow();
  }

  send(text) {
    const address = this.address;
    this.clearWindow();
    this.address = null;
    this.setState('waiting');
    this.onMessage({ text, address });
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
