// Certainty signal (#327): a line the agent sends with confidence "low" shows
// one small "unsure" tell while it is spoken, and its chat bubble is marked.
// This is not a mood: the tell is a body gesture layered over the face.
// See docs/speech-actions.md#certainty-tell-327.

/** The levels an agent may send; anything else counts as unset. */
export const CONFIDENCE_LEVELS = Object.freeze(["low", "medium", "high"]);

/** The speech-safe catalog action played as the tell. */
export const UNSURE_TELL = "tilt-right";

/** The chat log mark for a low-confidence line. */
export const UNSURE_MARK = "🧭";

/** Matches no real turn, so a first clip without one still plays (#338 review). */
const NO_TURN = Symbol("no turn");

/**
 * @param {unknown} value
 * @returns {"low" | "medium" | "high" | null}
 */
export function confidenceOf(value) {
  return typeof value === "string" && CONFIDENCE_LEVELS.includes(value) ? value : null;
}

/** The suffix for a bubble's label: " · 🧭 unsure" for low, else nothing. */
export function unsureMark(confidence) {
  return confidence === "low" ? ` · ${UNSURE_MARK} unsure` : "";
}

/**
 * Plays the tell once per low-confidence utterance and stops it when that
 * utterance's speech ends or a line that is not low starts.
 */
export class CertaintyTell {
  #play;
  #stop;
  #turn = NO_TURN;
  #active = false;

  /**
   * @param {{ play: () => boolean, stop: () => void }} hooks play starts the
   *   tell and returns whether it started; stop ends it if it is still playing.
   */
  constructor({ play, stop }) {
    this.#play = play;
    this.#stop = stop;
  }

  /** Whether the tell this object started may still be playing. */
  get active() {
    return this.#active;
  }

  /**
   * A clip has started playing.
   * @param {{ confidence?: string | null, turn?: unknown }} clip turn tells
   *   one utterance from the next; the tell plays at most once per turn.
   */
  clipStarted({ confidence, turn }) {
    if (confidence !== "low") {
      this.#clear();
      return;
    }
    if (turn === this.#turn) return;
    this.#turn = turn;
    this.#active = this.#play() !== false;
  }

  /** No clip is playing or queued any more: end the tell if it is still on. */
  speechEnded() {
    this.#clear();
  }

  #clear() {
    if (!this.#active) return;
    this.#active = false;
    this.#stop();
  }
}
