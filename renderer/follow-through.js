// Follow-through on pose transitions (#303, part 2): when a held pose eases
// in or out, the joints further out lag behind. The arms and elbows lead,
// the forearm twist and wrist start a beat later, and the fingers start last
// and settle with a tiny overshoot. Every tier lands when the pose does, so a
// transition never takes longer than the Pose ease setting. No DOM or
// Three.js imports, so node --test covers it
// (tests/renderer/follow-through.test.mjs). See docs/held-poses.md#follow-through-303.

import { PoseEase } from "./smoothing.js";

/**
 * Sizes picked with the user from comparison clips; see docs/held-poses.md.
 * - wristDelay, fingerDelay: the share of the transition each tier waits
 *   before it starts. It then moves faster, to land with the pose.
 * - overshoot: how far past the pose the fingers go, as a share of their travel.
 * - overshootCap: the most degrees any finger joint goes past (review of #306);
 *   HeldPose scales a joint's overshoot down when its curl is large.
 */
export const FOLLOW_THROUGH = Object.freeze({
  wristDelay: 0.18,
  fingerDelay: 0.32,
  overshoot: 0.08,
  overshootCap: 5,
});

/** Tiers: 0 leads (everything else), 1 the forearm twist and wrist, 2 the fingers. */
export const TIERS = 3;
const WRIST = /手捩|手首/;
const FINGER = /(?:親指|人指|中指|薬指|小指)/;
/** Seconds a cut-off overshoot takes to fade. */
const CARRY_SECONDS = 0.2;
/** Where in the fingers' own transition the overshoot bump starts (it ends as they land). */
const BUMP_FROM = 0.7;

/**
 * @param {string} name A PMX bone name.
 * @returns {0 | 1 | 2} The bone's follow-through tier.
 */
export function boneTier(name) {
  if (FINGER.test(name)) return 2;
  if (WRIST.test(name)) return 1;
  return 0;
}

const smooth = (x) => x * x * (3 - 2 * x);

/**
 * The shared pose ease (PoseEase), plus one lagging ease per outer tier. The
 * main value, timing and hold logic are unchanged; tier(k) gives each tier's
 * weight. A reversal midway lets each outer tier carry on a moment toward the
 * old target before it turns, as loose joints do.
 */
export class FollowEase extends PoseEase {
  /** @param {number} [duration] @param {Partial<typeof FOLLOW_THROUGH>} [sizes] */
  constructor(duration = 1, sizes = {}) {
    super(duration);
    this.sizes = { ...sizes };
    /** @type {PoseEase[]} Tier 1 and 2 eases (index 0 unused: tier 0 is the main ease). */
    this.tiers = [null, new PoseEase(duration), new PoseEase(duration)];
    /** @type {({ target: number, wait: number, land: number } | null)[]} A tier's next start. */
    this.pending = [null, null, null];
    /** The fingers' overshoot: their transition's travel, and a cut-off bump fading out. */
    this.bump = { travel: 0, carry: 0, carryRate: 0, carryT: CARRY_SECONDS };
  }

  /** @returns {typeof FOLLOW_THROUGH} The sizes with defaults, merged once per `sizes` object. */
  get #sizes() {
    if (this.merged?.from !== this.sizes) this.merged = { from: this.sizes, sizes: { ...FOLLOW_THROUGH, ...this.sizes } };
    return this.merged.sizes;
  }

  /** @returns {number} The fingers' overshoot size, a share of their travel. */
  get overshoot() {
    return this.#sizes.overshoot;
  }

  /** @returns {number} The most degrees a finger joint may go past the pose. */
  get overshootCap() {
    return this.#sizes.overshootCap;
  }

  /** @param {number} target @param {number} [seconds] */
  setTarget(target, seconds) {
    if (target === this.target) return;
    super.setTarget(target, seconds);
    const total = this.segment ? this.segment.T : 0;
    const { wristDelay, fingerDelay } = this.#sizes;
    for (const [tier, delay] of [[1, wristDelay], [2, fingerDelay]]) {
      const wait = total * Math.min(0.9, Math.max(0, delay));
      this.pending[tier] = { target, wait, land: total - wait };
    }
    this.#startDue(0);
  }

  /** Start each tier whose wait is over: `elapsed` comes off each wait, and a tier starting mid-frame runs the rest of it. */
  #startDue(elapsed) {
    for (let tier = 1; tier < TIERS; tier += 1) {
      const next = this.pending[tier];
      if (!next) continue;
      next.wait -= elapsed;
      if (next.wait > 1e-9) continue;
      this.pending[tier] = null;
      const ease = this.tiers[tier];
      if (tier === 2) {
        // A cut-off overshoot carries on at its value and speed, then fades (review of #306).
        this.bump.carryRate = this.#bumpRate();
        this.bump.carry = this.#bumpNow();
        this.bump.carryT = Math.max(0, -next.wait); // the part of this frame after its start
        this.bump.travel = next.target - ease.value;
      }
      ease.target = Number.NaN; // always plan a new segment, even back to the same target
      ease.setTarget(next.target, Math.max(1e-6, next.land));
      ease.update(-next.wait); // the part of this frame after its start
    }
  }

  /** @returns {number} The fingers' overshoot now, cut-off carry included. */
  #bumpNow() {
    const ease = this.tiers[2];
    let bump = 0;
    if (ease.segment) {
      const s = ease.segment.t / ease.segment.T;
      if (s > BUMP_FROM) bump = this.#sizes.overshoot * this.bump.travel * Math.sin((Math.PI * (s - BUMP_FROM)) / (1 - BUMP_FROM)) ** 2;
    }
    const t = Math.min(CARRY_SECONDS, this.bump.carryT);
    const left = 1 - smooth(t / CARRY_SECONDS);
    return bump + (this.bump.carry + this.bump.carryRate * t) * left;
  }

  /** @returns {number} How fast the overshoot changes now, per second, cut-off carry included. */
  #bumpRate() {
    const ease = this.tiers[2];
    let rate = 0;
    if (ease.segment) {
      const s = ease.segment.t / ease.segment.T;
      const x = (Math.PI * (s - BUMP_FROM)) / (1 - BUMP_FROM);
      if (s > BUMP_FROM) rate = this.#sizes.overshoot * this.bump.travel * Math.sin(2 * x) * Math.PI / ((1 - BUMP_FROM) * ease.segment.T);
    }
    const t = this.bump.carryT;
    if (t < CARRY_SECONDS) {
      const u = t / CARRY_SECONDS;
      const left = 1 - smooth(u);
      const fall = (6 * u * (1 - u)) / CARRY_SECONDS;
      rate += this.bump.carryRate * left - (this.bump.carry + this.bump.carryRate * t) * fall;
    }
    return rate;
  }

  /** @param {number} delta */
  update(delta) {
    const dt = Number.isFinite(delta) && delta > 0 ? delta : 0;
    const value = super.update(dt);
    if (dt === 0) return value;
    for (let tier = 1; tier < TIERS; tier += 1) {
      // A waiting tier carries on with its old segment up to its start, so it never freezes (review of #306).
      const next = this.pending[tier];
      this.tiers[tier].update(next ? Math.min(dt, Math.max(0, next.wait)) : dt);
    }
    this.bump.carryT += dt;
    this.#startDue(dt);
    if (!this.segment) {
      // Landed: a tier a rounding error short of landing lands too (review of #306).
      for (let tier = 1; tier < TIERS; tier += 1) {
        const ease = this.tiers[tier];
        if (!this.pending[tier] && ease.segment && ease.timeLeft < 1e-6) ease.update(1e-6);
      }
    }
    return value;
  }

  /** @param {number} seconds */
  set duration(seconds) {
    this._duration = seconds;
    for (const ease of this.tiers ?? []) if (ease) ease.duration = seconds;
  }

  get duration() {
    return this._duration;
  }

  /**
   * @param {number} tier 0, 1 or 2 (boneTier).
   * @param {number} [bumpScale] The fingers' overshoot times this, such as a per-joint degree cap.
   * @returns {number} That tier's weight: 0 to 1, a little past for the fingers' overshoot.
   */
  tier(tier, bumpScale = 1) {
    if (tier === 0) return this.value;
    const value = this.tiers[tier].value;
    return tier === 2 ? value + bumpScale * this.#bumpNow() : value;
  }
}
