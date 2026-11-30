/**
 * Chest and hip physics tuning (#290, #292). The model damps its chest bodies at Bullet's
 * maximum (1.0) with stiff joint springs, so the chest barely moves. These
 * overrides copy the chest group's parsed bodies and joints before MMDPhysics
 * builds. See docs/physics.md#chest-tuning-290.
 *
 * Pure module: no DOM or Three.js imports, so `node --test` covers it.
 */

import { classifyBody } from "./physics-groups.js";

/** Slider specs. Damping and bounce are set; the rest scale the model's values. */
export const CHEST_TUNING = Object.freeze({
  damping: Object.freeze({ label: "Damping · 減衰", min: 0, max: 1, step: 0.05, default: 0.4 }),
  // A spring of 0 switches Bullet's spring off, so the scale stops above it.
  stiffness: Object.freeze({ label: "Spring stiffness · 硬さ", min: 0.05, max: 2, step: 0.05, default: 0.5, scale: true }),
  mass: Object.freeze({ label: "Mass · 重さ", min: 0.25, max: 4, step: 0.25, default: 3.25, scale: true }),
  limit: Object.freeze({ label: "Rotation limit · 可動域", min: 0.25, max: 2, step: 0.05, default: 1, scale: true }),
  bounce: Object.freeze({ label: "Bounce · 弾み", min: 0, max: 1, step: 0.05, default: 0.5 }),
});

/**
 * Hip sliders (#292): the model's own values until the user picks theirs. The
 * hips' rotation limits are tiny (±0.05–0.14 rad), so the limit goes to ×6.
 */
export const HIP_TUNING = Object.freeze({
  ...CHEST_TUNING,
  damping: Object.freeze({ ...CHEST_TUNING.damping, default: 1 }),
  stiffness: Object.freeze({ ...CHEST_TUNING.stiffness, default: 1 }),
  mass: Object.freeze({ ...CHEST_TUNING.mass, default: 1 }),
  limit: Object.freeze({ ...CHEST_TUNING.limit, max: 6, default: 1 }),
  bounce: Object.freeze({ ...CHEST_TUNING.bounce, default: 0 }),
});

/** @param {Record<string, { default: number }>} specs @returns {Readonly<Record<string, number>>} */
const defaults = (specs) => Object.freeze(Object.fromEntries(Object.entries(specs).map(([key, spec]) => [key, spec.default])));

/** The user's pick from testing the hop (1 Dec 2026); damping 1, ×1 scales and bounce 0 would be the model's own values. */
export const DEFAULT_CHEST_TUNING = defaults(CHEST_TUNING);
/** The hips' model values, until the user picks theirs (#292). */
export const DEFAULT_HIP_TUNING = defaults(HIP_TUNING);

/**
 * Read a saved tuning: clamp each value to its slider, and use the default for
 * anything missing or not a number.
 * @param {string | null} stored JSON from localStorage.
 * @param {Record<string, { min: number, max: number, default: number }>} [specs] The group's sliders; the chest's by default.
 * @returns {{ damping: number, stiffness: number, mass: number, limit: number, bounce: number }}
 */
export function readTuning(stored, specs = CHEST_TUNING) {
  let saved = {};
  try {
    const parsed = JSON.parse(stored ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) saved = parsed;
  } catch { /* Defaults. */ }
  return Object.fromEntries(Object.entries(specs).map(([key, spec]) => {
    const value = saved[key];
    return [key, typeof value === "number" && Number.isFinite(value) ? Math.min(spec.max, Math.max(spec.min, value)) : spec.default];
  }));
}

const scaled = (values, factor) => (Array.isArray(values) ? values.map((value) => value * factor) : values);
/** A joint with no rotation room at all: how a 錘 weight hangs on its body (#292). */
const locked = (joint) => [joint.rotationLimitation1, joint.rotationLimitation2]
  .every((limits) => Array.isArray(limits) && limits.every((value) => value === 0));

/**
 * Override one group's dynamic bodies and the joints that touch them. Nothing
 * is mutated, and the arrays keep their order, so filterPhysics() still works.
 * @template {{name: string, type: number}} B
 * @template {{rigidBodyIndex1: number, rigidBodyIndex2: number}} C
 * @param {B[]} rigidBodies Parsed rigid body params.
 * @param {C[]} constraints Parsed joint params.
 * @param {string} group Group id, such as "chest".
 * @param {typeof DEFAULT_CHEST_TUNING} tuning
 * @returns {{ rigidBodies: B[], constraints: C[] }}
 */
export function tuneGroup(rigidBodies, constraints, group, tuning) {
  const tuned = new Set();
  const bodies = rigidBodies.map((body, index) => {
    if (classifyBody(body) !== group) return body;
    tuned.add(index);
    return {
      ...body,
      positionDamping: tuning.damping,
      rotationDamping: tuning.damping,
      restitution: tuning.bounce,
      weight: body.weight * tuning.mass,
    };
  });
  const joints = constraints.map((joint) => {
    if (!tuned.has(joint.rigidBodyIndex1) && !tuned.has(joint.rigidBodyIndex2)) return joint;
    // Softening a locked joint would let its weight drift off; it stays as built.
    if (locked(joint)) return joint;
    return {
      ...joint,
      springPosition: scaled(joint.springPosition, tuning.stiffness),
      springRotation: scaled(joint.springRotation, tuning.stiffness),
      rotationLimitation1: scaled(joint.rotationLimitation1, tuning.limit),
      rotationLimitation2: scaled(joint.rotationLimitation2, tuning.limit),
    };
  });
  return { rigidBodies: bodies, constraints: joints };
}
