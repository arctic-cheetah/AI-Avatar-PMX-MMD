// The avatar's own state (#322): a compact snapshot for the agent's
// get_avatar_state tool, sent to the bridge only when it changes and at most
// about 4 times a second. See docs/agent-voice.md#reading-her-own-state.
import { UTTERANCE_ID } from "./utterance-tracker.js";

/** Shortest gap between two state frames, in milliseconds. */
export const STATE_INTERVAL_MS = 250;

/**
 * The frame that carries a snapshot to the bridge.
 * @param {object} state A snapshot from avatarSnapshot().
 * @returns {string}
 */
export function stateFrame(state) {
  return JSON.stringify({ type: "state", state });
}

/**
 * The self-state sense is on only with the master Senses switch and its own
 * switch both on, and do-not-disturb (#70, once it lands) off (#321 rule 4).
 * @param {{ master: boolean, selfState: boolean, dnd?: boolean }} switches
 * @returns {boolean}
 */
export function sensesEnabled({ master, selfState, dnd = false }) {
  return Boolean(master && selfState && !dnd);
}

/**
 * The frame that tells the bridge whether the self-state sense is on.
 * @param {boolean} enabled
 * @returns {string}
 */
export function sensesFrame(enabled) {
  return JSON.stringify({ type: "senses", self_state: Boolean(enabled) });
}

/**
 * Where speech is: a clip playing beats one loading, which beats one queued.
 * @param {{ playing: boolean, loading: boolean, queued: number }} parts
 * @returns {"idle" | "queued" | "loading" | "playing"}
 */
export function speechPhase({ playing, loading, queued }) {
  if (playing) return "playing";
  if (loading) return "loading";
  return queued > 0 ? "queued" : "idle";
}

/**
 * Build the snapshot from the page's parts. The bridge checks every field and
 * adds renderer_connected, since only it knows whether a page is connected.
 * @param {object} parts
 * @param {ReturnType<import("./expression-controller.js").ExpressionController["shownMood"]> | null} parts.shown ExpressionController.shownMood(), or null before the model loads.
 * @param {string | null} parts.action The body action playing, such as "tilt-left".
 * @param {string | null} parts.tentacle The tentacle action playing, such as "tentacle-perk".
 * @param {string | null} parts.pose The held pose playing.
 * @param {"idle" | "queued" | "loading" | "playing"} parts.speech From speechPhase().
 * @param {{ document: { visibilityState: string } }} parts.host The main page's window.
 * @param {{ kind: string, window: { document: { visibilityState: string } } | null } | null} parts.popOut The pop-out (#52), if any.
 * @param {string | null} [parts.utterance] The agent utterance whose clip is playing (#57).
 * @returns {object}
 */
export function avatarSnapshot({ shown, action, tentacle, pose, speech, host, popOut, utterance = null }) {
  // Popped out, she is drawn in the floating window, so its visibility counts.
  const view = popOut?.window ?? host;
  return {
    mood: shown?.target ?? null,
    previous_mood: shown?.previous ?? null,
    target_weight: shown?.targetWeight ?? null,
    observed_weight: shown?.observedWeight ?? null,
    settled: shown?.settled ?? null,
    // A body action is listed before a tentacle one playing with it.
    action: action ?? tentacle ?? null,
    pose: pose ?? null,
    speech,
    visible: view?.document?.visibilityState === "visible",
    window: popOut?.window ? (popOut.kind === "pip" ? "pip" : "popup") : "page",
    // #57: the agent utterance whose clip is audible now; null otherwise.
    utterance_id: speech === "playing" && typeof utterance === "string" && UTTERANCE_ID.test(utterance) ? utterance : null,
  };
}

/**
 * Send a snapshot when it changes: at once if the last send was at least one
 * interval ago, otherwise at the end of that interval, with the latest snapshot.
 */
export class StateReporter {
  /**
   * @param {object} options
   * @param {(state: object) => boolean} options.send Sends a snapshot; false if it could not.
   * @param {() => number} [options.now] Milliseconds.
   * @param {(callback: () => void, ms: number) => unknown} [options.setTimer]
   * @param {(timer: unknown) => void} [options.clearTimer]
   * @param {number} [options.interval]
   */
  constructor({ send, now = () => performance.now(), setTimer = (callback, ms) => setTimeout(callback, ms),
    clearTimer = (timer) => clearTimeout(timer), interval = STATE_INTERVAL_MS }) {
    this.send = send;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.interval = interval;
    /** @type {object | null} */
    this.sent = null;
    this.sentAt = -Infinity;
    this.pending = null;
    this.timer = null;
  }

  /**
   * Offer the current snapshot; cheap enough to call every frame. immediate
   * sends a change at once, for a visibility change: a hidden page's timers
   * are throttled to a second or more.
   * @param {object} state A flat object of primitive values.
   * @param {{ immediate?: boolean }} [options]
   * @returns {void}
   */
  update(state, { immediate = false } = {}) {
    if (this.sent !== null && sameState(state, this.sent)) {
      // Unchanged, or a change undone before it went out.
      this.#cancel();
      return;
    }
    const wait = this.sentAt + this.interval - this.now();
    if (immediate || wait <= 0) {
      this.#cancel();
      this.#deliver(state);
      return;
    }
    this.pending = state;
    this.timer ??= this.setTimer(() => {
      this.timer = null;
      const next = this.pending;
      this.pending = null;
      if (next) this.#deliver(next);
    }, wait);
  }

  /**
   * Forget what was sent and drop a pending send, so the next update sends at
   * once (a new connection, or the sense switched).
   * @returns {void}
   */
  reset() {
    this.#cancel();
    this.sent = null;
    this.sentAt = -Infinity;
  }

  #deliver(state) {
    if (!this.send(state)) return;
    this.sent = state;
    this.sentAt = this.now();
  }

  #cancel() {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.pending = null;
  }
}

/**
 * @param {object} a @param {object} b Flat objects of primitive values.
 * @returns {boolean} Whether both hold the same keys and values.
 */
function sameState(a, b) {
  let count = 0;
  for (const key in a) {
    if (!Object.is(a[key], b[key])) return false;
    count += 1;
  }
  for (const _ in b) count -= 1;
  return count === 0;
}

/**
 * The self-state sense's gate (#321 rule 4): off by default, it tells the bridge
 * on every switch and connection, and builds or sends no snapshot while off or
 * disconnected. Each switch and connection starts the reporter afresh, so a
 * pending snapshot is dropped and the next one goes at once.
 */
export class SelfStateSense {
  /**
   * @param {object} options
   * @param {StateReporter} options.reporter
   * @param {(enabled: boolean) => boolean} options.sendSenses Sends a senses frame; false if not connected.
   * @param {() => boolean} [options.isConnected]
   */
  constructor({ reporter, sendSenses, isConnected = () => true }) {
    this.reporter = reporter;
    this.sendSenses = sendSenses;
    this.isConnected = isConnected;
    this.enabled = false;
  }

  /**
   * Apply the switches; a change tells the bridge.
   * @param {{ master: boolean, selfState: boolean, dnd?: boolean }} switches
   * @returns {void}
   */
  set(switches) {
    const enabled = sensesEnabled(switches);
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.reporter.reset();
    this.sendSenses(enabled);
  }

  /** A new bridge connection: it starts off, so say where the switch is. @returns {void} */
  connected() {
    this.reporter.reset();
    this.sendSenses(this.enabled);
  }

  /**
   * @param {() => object} build Builds the snapshot; not called while off or disconnected.
   * @param {{ immediate?: boolean }} [options]
   * @returns {void}
   */
  offer(build, options) {
    if (!this.enabled || !this.isConnected()) return;
    this.reporter.update(build(), options);
  }
}
