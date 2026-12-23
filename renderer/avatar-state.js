// The avatar's own state (#322): a compact snapshot for the agent's
// get_avatar_state tool, sent to the bridge only when it changes and at most
// about 4 times a second. See docs/agent-voice.md#reading-her-own-state.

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
 * Build the snapshot from the page's parts. The bridge checks every field and
 * adds renderer_connected, since only it knows whether a page is connected.
 * @param {object} parts
 * @param {{ mood: string, weight: number, settled: boolean } | null} parts.shown ExpressionController.shownMood(), or null before the model loads.
 * @param {string | null} parts.action The body action playing, such as "tilt-left".
 * @param {string | null} parts.tentacle The tentacle action playing, such as "tentacle-perk".
 * @param {string | null} parts.pose The held pose playing.
 * @param {boolean} parts.speaking Whether a clip is playing, loading or queued.
 * @param {{ document: { visibilityState: string } }} parts.host The main page's window.
 * @param {{ kind: string, window: { document: { visibilityState: string } } | null } | null} parts.popOut The pop-out (#52), if any.
 * @returns {object}
 */
export function avatarSnapshot({ shown, action, tentacle, pose, speaking, host, popOut }) {
  // Popped out, she is drawn in the floating window, so its visibility counts.
  const view = popOut?.window ?? host;
  return {
    mood: shown?.mood ?? null,
    weight: shown?.weight ?? null,
    settled: shown?.settled ?? null,
    action: action ?? tentacle ?? null,
    pose: pose ?? null,
    speaking: Boolean(speaking),
    visible: view?.document?.visibilityState === "visible",
    window: popOut?.window ? (popOut.kind === "pip" ? "pip" : "popup") : "page",
    // Names the utterance being spoken once #57 lands.
    utterance_id: null,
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
    this.sentKey = null;
    this.sentAt = -Infinity;
    this.pending = null;
    this.timer = null;
  }

  /**
   * Offer the current snapshot; cheap enough to call every frame.
   * @param {object} state
   * @returns {void}
   */
  update(state) {
    const key = JSON.stringify(state);
    if (key === this.sentKey) {
      // Unchanged, or a change undone before it went out.
      this.#cancel();
      return;
    }
    const wait = this.sentAt + this.interval - this.now();
    if (wait <= 0) {
      this.#cancel();
      this.#deliver(state, key);
      return;
    }
    this.pending = { state, key };
    this.timer ??= this.setTimer(() => {
      this.timer = null;
      const next = this.pending;
      this.pending = null;
      if (next) this.#deliver(next.state, next.key);
    }, wait);
  }

  /**
   * Forget what was sent, so the next update sends again (a new connection).
   * @returns {void}
   */
  reset() {
    this.#cancel();
    this.sentKey = null;
    this.sentAt = -Infinity;
  }

  #deliver(state, key) {
    if (!this.send(state)) return;
    this.sentKey = key;
    this.sentAt = this.now();
  }

  #cancel() {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.pending = null;
  }
}
