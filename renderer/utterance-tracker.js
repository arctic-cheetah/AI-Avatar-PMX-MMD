/**
 * Speech playback status (#57): confirm to the bridge what this page actually played.
 *
 * The bridge tags each clip of an agent say or report with its utterance ID and,
 * once synthesis ends, says how many clips there are. This page reports playing
 * at the first clip, finished once every clip ended or was skipped (failed if none
 * played), and cancelled when speech is stopped. See docs/agent-voice.md.
 */

export const UTTERANCE_ID = /^u-[0-9a-f]{16}$/;
/** Open utterances tracked at once; the oldest is forgotten first. */
export const MAX_TRACKED = 64;

export class UtteranceTracker {
  /** @param {(id: string, state: "playing" | "finished" | "cancelled" | "failed") => void} report */
  constructor(report) {
    this.report = report;
    /** @type {Map<string, { total: number | null, done: number, played: number, playing: boolean }>} */
    this.open = new Map();
  }

  get size() {
    return this.open.size;
  }

  /** A clip of this utterance was queued. */
  clipQueued(id) {
    if (typeof id !== "string" || !UTTERANCE_ID.test(id) || this.open.has(id)) return;
    this.open.set(id, { total: null, done: 0, played: 0, playing: false });
    while (this.open.size > MAX_TRACKED) this.open.delete(this.open.keys().next().value);
  }

  /** The bridge announced every clip: there are this many. */
  announced(id, clips) {
    const entry = this.open.get(id);
    if (!entry) return;
    entry.total = clips;
    this.#check(id, entry);
  }

  /** A clip started playing. */
  clipStarted(id) {
    const entry = this.open.get(id);
    if (!entry || entry.playing) return;
    entry.playing = true;
    this.report(id, "playing");
  }

  /** A clip played to its end. */
  clipEnded(id) {
    const entry = this.open.get(id);
    if (!entry) return;
    entry.done += 1;
    entry.played += 1;
    this.#check(id, entry);
  }

  /** A clip could not be loaded or played. */
  clipSkipped(id) {
    const entry = this.open.get(id);
    if (!entry) return;
    entry.done += 1;
    this.#check(id, entry);
  }

  /** Speech was stopped: every open utterance is cancelled. */
  cancelAll() {
    const ids = [...this.open.keys()];
    this.open.clear();
    for (const id of ids) this.report(id, "cancelled");
  }

  /** The bridge connection closed; it already treats these as failed. */
  clear() {
    this.open.clear();
  }

  #check(id, entry) {
    if (entry.total === null || entry.done < entry.total) return;
    this.open.delete(id);
    this.report(id, entry.played > 0 ? "finished" : "failed");
  }
}
