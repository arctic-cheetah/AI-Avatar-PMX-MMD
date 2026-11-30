// Happy hop (#286): the one action that moves her instead of turning a bone.
// IdleMotion's `hop` channel is a vertical offset in model units: HopRig moves
// センター by it, and while she is low it bends the legs so her feet stay on the
// floor. The renderer runs no grant or IK solver and the skin is weighted to the
// D-bones, so the legs turn 足D / ひざD / 足首D directly.
// See docs/idle-behaviours.md#happy-hop-286.

import * as THREE from "three";

const DEG = Math.PI / 180;

export const HOP_RIG = Object.freeze({
  centre: "センター",
  sides: Object.freeze(["右", "左"]),
  hip: "足D",
  knee: "ひざD",
  ankle: "足首D",
  /** The toes point down by up to `point` in the air, reached at `pointAt` units up. */
  point: 15 * DEG,
  pointAt: 1,
});

/** Angle of a side-view vector [y, z]; a turn about +x adds to it. */
const angle = ([y, z]) => Math.atan2(z, y);
/** Wrap an angle to (-π, π]. */
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Bend one leg, seen from the side, so the hip can drop by `drop` with the
 * ankle staying where it was. Rotations are about +x, each in its parent's frame.
 * @param {[number, number]} thigh Knee minus hip at rest, [y, z].
 * @param {[number, number]} shin Ankle minus knee at rest, [y, z].
 * @param {number} drop How far the hip goes down, in model units.
 * @returns {{ hip: number, knee: number, ankle: number }} The ankle undoes the
 *   other two, so the foot keeps its angle.
 */
export function crouchAngles(thigh, shin, drop) {
  const l1 = Math.hypot(...thigh);
  const l2 = Math.hypot(...shin);
  // The ankle seen from the lowered hip.
  const v = [thigh[0] + shin[0] + drop, thigh[1] + shin[1]];
  // Never 0, so the direction below stays finite even with the hip on the ankle (review of #289).
  const reach = Math.max(Math.hypot(...v), 1e-9);
  const d = Math.min(l1 + l2 - 1e-9, Math.max(Math.abs(l1 - l2) + 1e-9, reach));
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const across = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const unit = [v[0] / reach, v[1] / reach];
  // Of the two knees, take the one on the same side of the hip-ankle line as at rest (forward).
  const side = Math.sign(unit[0] * thigh[1] - unit[1] * thigh[0]) || 1;
  const normal = [-unit[1] * side, unit[0] * side];
  const knee = [unit[0] * along + normal[0] * across, unit[1] * along + normal[1] * across];
  const hip = wrap(angle(knee) - angle(thigh));
  const kneeTurn = wrap(angle([v[0] - knee[0], v[1] - knee[1]]) - angle(shin) - hip);
  return { hip, knee: kneeTurn, ankle: -(hip + kneeTurn) };
}

const X = new THREE.Vector3(1, 0, 0);
const turn = new THREE.Quaternion();

/** Moves the hips and bends the legs for the `hop` channel (#286). */
export class HopRig {
  /** @param {THREE.Skeleton} skeleton The model's skeleton, at its rest pose. */
  constructor(skeleton) {
    const get = (name) => skeleton.getBoneByName(name) ?? null;
    const centre = get(HOP_RIG.centre);
    this.centre = centre && { bone: centre, rest: centre.position.clone() };
    this.legs = [];
    for (const side of HOP_RIG.sides) {
      const bones = [HOP_RIG.hip, HOP_RIG.knee, HOP_RIG.ankle].map((name) => get(`${side}${name}`));
      if (bones.some((bone) => !bone)) continue;
      const world = bones.map((bone) => bone.getWorldPosition(new THREE.Vector3()));
      const [hip, knee, ankle] = world;
      this.legs.push({
        bones: bones.map((bone) => ({ bone, rest: bone.quaternion.clone() })),
        thigh: [knee.y - hip.y, knee.z - hip.z],
        shin: [ankle.y - knee.y, ankle.z - knee.z],
      });
    }
    this.active = false;
    /** Every bone the hop writes, so a held pose that owns one can win (review of #289). */
    this.bones = new Set([...(centre ? [centre] : []), ...this.legs.flatMap((leg) => leg.bones.map(({ bone }) => bone))]);
  }

  /**
   * Whether any of these bones is one the hop writes.
   * @param {...Iterable<THREE.Bone>} groups Bones another layer owns, such as a held pose's.
   * @returns {boolean}
   */
  sharesBones(...groups) {
    for (const bones of groups) for (const bone of bones) if (this.bones.has(bone)) return true;
    return false;
  }

  /**
   * Pose the hips and legs for one frame.
   * @param {number} hop Hips offset in model units: below 0 she crouches with
   *   her feet planted, above 0 she is in the air.
   * @returns {void}
   */
  apply(hop) {
    if (!this.centre) return;
    // At rest, write the rest pose once and then leave the bones to other layers.
    if (hop === 0 && !this.active) return;
    this.active = hop !== 0;
    this.centre.bone.position.copy(this.centre.rest);
    this.centre.bone.position.y += hop;
    for (const leg of this.legs) {
      const angles = hop < 0 ? crouchAngles(leg.thigh, leg.shin, -hop)
        : { hip: 0, knee: 0, ankle: HOP_RIG.point * Math.min(1, hop / HOP_RIG.pointAt) };
      leg.bones.forEach(({ bone, rest }, i) => {
        bone.quaternion.copy(rest).multiply(turn.setFromAxisAngle(X, [angles.hip, angles.knee, angles.ankle][i]));
      });
    }
  }
}
