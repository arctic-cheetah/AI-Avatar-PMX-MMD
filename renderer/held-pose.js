// Held VPD poses (#49): hold a pose authored in Blender (#261) on top of the
// other bone layers. See docs/held-poses.md.
import * as THREE from "three";
import { MMDParser } from "three/addons/libs/mmdparser.module.js";
import { FollowEase, boneTier } from "./follow-through.js";
import { driftPhases, poseDriftAngles } from "./pose-drift.js";

const MAGIC = "Vocaloid Pose Data file";
const MORPH_BLOCK = /Morph\d+\{([^\r\n]*)\r?\n([^}]*)\}[^\r\n]*(?:\r?\n)?/g;

/**
 * Read a VPD file. three.js r170's parser rejects Morph blocks, so they are
 * cut out and read here; the bones go through MMDParser with the same
 * left-to-right conversion MMDLoader.loadVPD uses.
 * @param {string} text The decoded (Shift-JIS) file.
 * @returns {{ bones: { name: string, translation: number[], quaternion: number[] }[],
 *   morphs: { name: string, weight: number }[] }}
 */
export function readVpd(text) {
  if (!text.startsWith(MAGIC)) throw new Error("not a VPD pose file");
  const morphs = [];
  const bonesOnly = text.replace(MORPH_BLOCK, (_, name, body) => {
    morphs.push({ name: name.trim(), weight: Number.parseFloat(body.split(";")[0]) });
    return "";
  });
  try {
    return { bones: new MMDParser.Parser().parseVpd(bonesOnly, true).bones, morphs };
  } catch (error) {
    throw new Error(`not a VPD pose file (${error})`);
  }
}

/**
 * Pose names from serve.py's directory listing of the poses folder.
 * @param {string} html
 * @returns {string[]}
 */
export function poseFileNames(html) {
  const names = [...html.matchAll(/href="([^"/]+)\.vpd"/gi)].map((m) => decodeURIComponent(m[1]));
  return [...new Set(names)].sort();
}

export const POSE_ACTIONS_KEY = "yidhari.poseActions";

/** Japanese forms the Blender add-on writes for characters Shift-JIS lacks (#261): 歯上 → 齿上, 右結1_2 → 右结1_2. */
const SJIS_ALIASES = Object.freeze({ "歯": "齿", "結": "结" });

/**
 * The model's own name for a name read from a VPD.
 * @param {string} name
 * @param {(name: string) => boolean} has Whether the model has a name.
 * @returns {string}
 */
export function modelName(name, has) {
  if (has(name)) return name;
  const aliased = [...name].map((ch) => SJIS_ALIASES[ch] ?? ch).join("");
  return has(aliased) ? aliased : name;
}
export const POSE_EASE_KEY = "yidhari.poseEase";
export const POSE_EASE_DEFAULT = 1;

/**
 * Bind the pose ease slider: seconds for the Blender poses and the thinking
 * pose to ease in or out, saved per browser.
 * @param {{ value: string, min: string, max: string, addEventListener(type: string, fn: () => void): void }} input
 * @param {{ textContent: string } | null} output
 * @param {(seconds: number) => void} apply
 * @param {{ local?: Storage }} [options]
 * @returns {void}
 */
export function bindPoseEase(input, output, apply, { local } = {}) {
  const clamp = (value) => {
    const seconds = Number.parseFloat(value);
    if (!Number.isFinite(seconds)) return POSE_EASE_DEFAULT;
    return Math.min(Number(input.max) || 3, Math.max(Number(input.min) || 0.3, seconds));
  };
  let seconds = POSE_EASE_DEFAULT;
  try {
    local ??= globalThis.localStorage;
    const saved = local?.getItem(POSE_EASE_KEY);
    if (saved != null) seconds = clamp(saved);
  } catch { /* Blocked: the default. */ }
  const show = () => {
    input.value = String(seconds);
    if (output) output.textContent = `${seconds.toFixed(1)} s`;
    apply(seconds);
  };
  show();
  input.addEventListener("input", () => {
    seconds = clamp(input.value);
    try {
      local?.setItem(POSE_EASE_KEY, String(seconds));
    } catch { /* Session-only. */ }
    show();
  });
}

/**
 * Which poses may be picked as idle actions. New poses default to on; the
 * user's unticks are kept per browser.
 * @param {string[]} names
 * @param {{ local?: Storage }} [options]
 * @returns {Record<string, boolean>}
 */
export function poseActionTicks(names, { local } = {}) {
  let saved = {};
  try {
    local ??= globalThis.localStorage;
    const parsed = JSON.parse(local?.getItem(POSE_ACTIONS_KEY) ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) saved = parsed;
  } catch { /* Missing, blocked or corrupt: all on. */ }
  return Object.fromEntries(names.map((name) => [name, saved[name] !== false]));
}

/**
 * Remember one pose's tick.
 * @param {string} name
 * @param {boolean} ticked
 * @param {{ local?: Storage }} [options]
 * @returns {void}
 */
export function savePoseActionTick(name, ticked, { local } = {}) {
  try {
    local ??= globalThis.localStorage;
    const saved = JSON.parse(local?.getItem(POSE_ACTIONS_KEY) ?? "{}") ?? {};
    saved[name] = Boolean(ticked);
    local?.setItem(POSE_ACTIONS_KEY, JSON.stringify(saved));
  } catch { /* Session-only. */ }
}

/**
 * Whether an idle pick may start a pose now (review on #263): never over a
 * pose the user started (a button play or a ?pose= hold), and never the pose
 * already showing, where a toggle would stop it.
 * @param {{ picked: string | null, playing: boolean, name?: string | null, startedBy?: "user" | "url" | "idle" | null }} state
 * @returns {boolean}
 */
export function idleMayPlay({ picked, playing, name = null, startedBy = null }) {
  if (!picked) return false;
  if (!playing) return true;
  return startedBy === "idle" && name !== picked;
}

/** Pose weight at which a moving pose's swing starts (#297): the ease-in is nearly done, so a short wag isn't lost in it. */
export const SWING_START = 0.9;
/** Seconds she holds still after the swing before a played pose eases out (#297). */
const SWING_SETTLE = 0.25;
/** Seconds for the drift to fade back in once a swing ends (#303). */
const DRIFT_HANDOVER = 1;
/** Seconds for the drift to fade out before a swing on a pose already showing; the swing waits for it (review of #305). */
const DRIFT_FADE_OUT = 0.25;
const AXES = Object.freeze({ x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) });

/**
 * How far into its swing a moving pose is (#297): 0 at the ends, 1 in between.
 * It ramps in over the first half-cycle and tapers over the last (smoothstep).
 * @param {number} t Seconds since the swing started. @param {number} total Its length.
 * @param {number} hz
 * @returns {number}
 */
function swingEnvelope(t, total, hz) {
  if (t <= 0 || t >= total) return 0;
  const ramp = Math.min(0.5 / hz, total / 2);
  const x = Math.min(1, t / ramp, (total - t) / ramp);
  return x * x * (3 - 2 * x);
}

/** Holds one VPD pose and eases it in and out. */
export class HeldPose {
  /**
   * Record the bind pose. Call before restArms() changes the arms.
   * @param {THREE.Object3D & { skeleton: THREE.Skeleton, morphTargetDictionary?: Record<string, number>,
   *   morphTargetInfluences?: number[] }} mesh
   * @param {{ easeSeconds?: number, morphPanels?: Record<string, number> }} [options]
   *   morphPanels: PMX panel per morph name (1 brow, 2 eye, 3 mouth); a pose owns the panels it sets.
   * @param {{ bone: THREE.Bone, axis: THREE.Vector3, channel: string, scale: number }[]} [options.driftRig]
   *   The hand drift rig (hand-drift-rig.js): the bones a held pose drifts (#303). It can be set later.
   * @param {() => number} [options.random] Draws the drift's phases, like Math.random.
   */
  constructor(mesh, { easeSeconds = 1, morphPanels = {}, driftRig = [], random = Math.random } = {}) {
    this.mesh = mesh;
    // The pose ease, with the wrist and fingers following through behind the arm (#303).
    this.ease = new FollowEase(easeSeconds);
    /** @type {Map<THREE.Bone, number>} Each bone's follow-through tier, cached. */
    this.tiers = new Map();
    this.bind = new Map(mesh.skeleton.bones.map((bone) => [bone, {
      quaternion: bone.quaternion.clone(),
      position: bone.position.clone(),
    }]));
    this.morphPanels = morphPanels;
    /** @type {Map<THREE.Bone, { quaternion: THREE.Quaternion, position: THREE.Vector3 }>} The pose's bone targets. */
    this.targets = new Map();
    /** @type {Map<THREE.Bone, { base: object | null, written: object | null }>} Every bone the layer has touched. */
    this.entries = new Map();
    this.morphs = [];
    /** Morph indices of the face panels the pose owns. */
    this.owned = [];
    /** A crossfade from the pose shown when another was loaded while held. */
    this.fade = null;
    this.name = null;
    this.holding = false;
    this.remaining = Infinity;
    /** A weight set from outside (drive), or null to follow the ease. */
    this.driven = null;
    /** While she speaks (#269): leave the mouth panel to the mood and lip sync. */
    this.quietMouth = false;
    /** @type {{ hz: number, swings: { bone: THREE.Bone, axis: THREE.Vector3, radians: number, phase: number }[] } | null} The pose's motion (#297). */
    this.motion = null;
    /** Seconds the swing takes, or 0 for a still pose. */
    this.swingSeconds = 0;
    /** The swing to play: null when none, else whether it has started and its time. */
    this.swing = null;
    /** The hand drift rig's entries (#303); only the bones the pose holds drift. */
    this.driftRig = driftRig;
    this.random = random;
    /** The pose's drift scale from its sidecar, 0-1 (#303). */
    this.driftScale = 1;
    /** Size overrides for comparison clips (pose-drift.js POSE_DRIFT). */
    this.driftSizes = {};
    /** This play's phases, drawn when a pose starts from rest. */
    this.driftPhases = null;
    this.driftClock = 0;
    /** 0 while a swing runs, easing back to 1 once it ends (#303). */
    this.driftGate = 1;
  }

  /**
   * Make a pose the one to hold. The weight carries over.
   * @param {string} name
   * @param {ReturnType<typeof readVpd>} vpd
   * @param {{ motion?: { bones: { bone: string, axis: "x" | "y" | "z", degrees: number, phase: number }[],
   *   hz: number, cycles: number } | null }} [options] motion: a cleaned sidecar motion block (#297,
   *   poseMotion in speech-actions.js). A swing bone the pose doesn't hold is reported missing and skipped.
   * @param {number} [options.drift] The sidecar's drift scale (#303): 0 holds still, 1 (default) is full drift.
   * @returns {{ bones: number, missing: string[] }}
   */
  load(name, vpd, { motion = null, drift = 1 } = {}) {
    const missing = [];
    const targets = new Map();
    const skeleton = this.mesh.skeleton;
    for (const { name: written, quaternion, translation } of vpd.bones) {
      const boneName = modelName(written, (name) => Boolean(skeleton.getBoneByName(name)));
      const bone = skeleton.getBoneByName(boneName);
      const bind = bone && this.bind.get(bone);
      if (!bind) {
        missing.push(boneName);
        continue;
      }
      targets.set(bone, {
        quaternion: bind.quaternion.clone().multiply(new THREE.Quaternion().fromArray(quaternion).normalize()),
        position: bind.position.clone().add(new THREE.Vector3().fromArray(translation)),
      });
    }
    const dictionary = this.mesh.morphTargetDictionary ?? {};
    const morphs = [];
    for (const { name: written, weight } of vpd.morphs) {
      const morphName = modelName(written, (name) => dictionary[name] !== undefined);
      const index = dictionary[morphName];
      if (index === undefined) missing.push(morphName);
      else morphs.push({ index, weight, name: morphName });
    }
    if (this.weight > 0) {
      // Crossfade from what is shown now: the bones as last written, the pose's face as it was.
      const from = new Map();
      for (const bone of new Set([...this.entries.keys(), ...targets.keys()])) {
        from.set(bone, { quaternion: bone.quaternion.clone(), position: bone.position.clone() });
      }
      const ease = new FollowEase(this.easeSeconds, this.ease.sizes);
      ease.setTarget(1);
      this.fade = { ease, from, morphs: this.morphs, owned: this.owned };
    } else {
      this.restore();
      this.fade = null;
    }
    this.name = name;
    this.targets = targets;
    this.morphs = morphs;
    this.owned = this.#ownedIndices(morphs);
    this.#loadMotion(motion, missing);
    this.driftScale = Number.isFinite(drift) ? Math.min(1, Math.max(0, drift)) : 1;
    return { bones: targets.size, missing };
  }

  /** Resolve a motion block's bones to the ones this pose holds (#297). */
  #loadMotion(motion, missing) {
    const swings = [];
    const skeleton = this.mesh.skeleton;
    for (const { bone: written, axis, degrees, phase } of motion?.bones ?? []) {
      const boneName = modelName(written, (name) => Boolean(skeleton.getBoneByName(name)));
      const bone = skeleton.getBoneByName(boneName);
      if (!bone || !this.targets.has(bone)) missing.push(boneName);
      else swings.push({ bone, axis: AXES[axis], radians: degrees * Math.PI / 180, phase });
    }
    this.motion = swings.length ? { hz: motion.hz, swings } : null;
    this.swingSeconds = this.motion ? motion.cycles / motion.hz : 0;
    this.swing = null;
  }

  /** @returns {boolean} Whether a swing has started and not yet ended. */
  get #swingRunning() {
    return Boolean(this.swing?.started && this.swing.t < this.swingSeconds);
  }

  /**
   * Play the swing once from the next time the pose is nearly eased in. A
   * swing still running carries on instead: restarting it would drop the
   * bone back to centre in one frame (review of #300).
   */
  #armSwing() {
    if (this.weight === 0 && !this.fade) {
      // From rest: a fresh drift (#303), held back while a swing is to come.
      this.driftPhases = driftPhases(this.random);
      this.driftClock = 0;
      this.driftGate = this.motion ? 0 : 1;
    }
    if (this.#swingRunning) return;
    this.swing = this.motion ? { started: false, t: 0 } : null;
  }

  /** @returns {Map<THREE.Bone, THREE.Quaternion>} This frame's drift per held bone, scaled by the pose weight (#303). */
  #driftRotations(weight) {
    const rotations = new Map();
    const amount = weight * this.driftScale * this.driftGate;
    if (amount === 0 || !this.driftPhases || this.driftRig.length === 0) return rotations;
    const angles = poseDriftAngles(this.driftClock, this.driftPhases, this.driftSizes);
    for (const { bone, axis, channel, scale } of this.driftRig) {
      if (!this.targets.has(bone)) continue;
      const angle = amount * scale * (angles[channel] ?? 0);
      if (angle === 0) continue;
      const turn = new THREE.Quaternion().setFromAxisAngle(axis, angle);
      const before = rotations.get(bone);
      rotations.set(bone, before ? before.multiply(turn) : turn);
    }
    return rotations;
  }

  /** @returns {Map<THREE.Bone, THREE.Quaternion>} This frame's swing per bone, scaled by the pose weight. */
  #swingRotations(weight) {
    const rotations = new Map();
    const swing = this.swing;
    if (!swing?.started || !this.motion || weight === 0) return rotations;
    const { hz, swings } = this.motion;
    const envelope = swingEnvelope(swing.t, this.swingSeconds, hz) * weight;
    if (envelope === 0) return rotations;
    for (const { bone, axis, radians, phase } of swings) {
      const angle = radians * envelope * Math.sin(2 * Math.PI * (hz * swing.t - phase));
      rotations.set(bone, new THREE.Quaternion().setFromAxisAngle(axis, angle));
    }
    return rotations;
  }

  /** @param {string} name @returns {boolean} Whether a morph is in the mouth panel (3). */
  #mouth(name) {
    return this.morphPanels[name] === 3;
  }

  /** @template T @param {T[]} list @param {(item: T) => boolean} keep @returns {T[]} `list` without mouth morphs, memoised per list. */
  #withoutMouth(list, keep) {
    this.quietLists ??= new WeakMap();
    let kept = this.quietLists.get(list);
    if (!kept) {
      kept = list.filter(keep);
      this.quietLists.set(list, kept);
    }
    return kept;
  }

  /** @returns {Set<number>} Morph indices of the mouth panel, cached; HeldPose is rebuilt with each mesh, so it never goes stale. */
  #mouthIndices() {
    if (!this.mouthIndexCache) {
      const dictionary = this.mesh.morphTargetDictionary ?? {};
      this.mouthIndexCache = new Set(Object.keys(this.morphPanels)
        .filter((name) => this.#mouth(name) && dictionary[name] !== undefined)
        .map((name) => dictionary[name]));
    }
    return this.mouthIndexCache;
  }

  /** @param {{ name: string }[]} morphs @returns {number[]} Morphs in the panels these set, but the blink. */
  #ownedIndices(morphs) {
    const panels = new Set(morphs.map(({ name }) => this.morphPanels[name]).filter((panel) => panel >= 1 && panel <= 3));
    const dictionary = this.mesh.morphTargetDictionary ?? {};
    return Object.entries(this.morphPanels)
      .filter(([name, panel]) => panels.has(panel) && name !== "まばたき" && dictionary[name] !== undefined)
      .map(([name]) => dictionary[name]);
  }

  /** @returns {number} Seconds for a full ease in or out. */
  get easeSeconds() {
    return this.ease.duration;
  }

  /** @param {number} seconds Used from the next transition. */
  set easeSeconds(seconds) {
    this.ease.duration = seconds;
  }

  /** @param {boolean} on Ease toward the pose and keep it (true), or ease away. */
  hold(on) {
    if (on) this.#armSwing();
    this.holding = on;
    this.remaining = Infinity;
    this.ease.setTarget(on ? 1 : 0);
  }

  /**
   * Play the pose once, like an animation action: ease in, keep it for
   * `holdSeconds`, then ease out on its own.
   * @param {number} holdSeconds
   */
  play(holdSeconds) {
    this.#armSwing();
    this.holding = true;
    // A moving pose (#297) holds long enough to finish its swing and settle before easing out.
    const swingLeft = this.swing ? this.swingSeconds - this.swing.t : 0;
    this.remaining = this.swing ? Math.max(holdSeconds, swingLeft + SWING_SETTLE) : holdSeconds;
    this.ease.setTarget(1);
  }

  /** Ease out now. */
  stop() {
    this.holding = false;
    this.ease.setTarget(0);
  }

  /** @returns {boolean} Whether the pose is held or still easing. */
  get playing() {
    return this.holding || this.ease.value > 0;
  }

  /**
   * The shared pose ease (smoothing.js PoseEase): smootherstep from rest, and
   * a smooth turn when interrupted (the user found 0.4 s smoothstep too quick).
   * @returns {number} 0 (free) to 1 (fully held).
   */
  get weight() {
    return this.driven ?? this.ease.value;
  }

  /**
   * Set the weight from another layer instead of the ease, such as the yawn's
   * hand (#270). Call every frame before apply().
   * @param {number} weight 0 (free) to 1 (fully held); invalid values count as 0.
   */
  drive(weight) {
    this.driven = Number.isFinite(weight) ? Math.min(1, Math.max(0, weight)) : 0;
  }

  /**
   * @param {number} delta Seconds since the last frame.
   * @param {{ keep?: boolean }} [options] keep: once a played pose's hold is
   *   up, keep holding it this frame instead of easing out, such as for the
   *   thinking arm to rise under it (#287). It never ends a hold early.
   */
  update(delta, { keep = false } = {}) {
    let rest = Number.isFinite(delta) && delta > 0 ? delta : 0;
    this.#advanceSwing(rest);
    this.#advanceDrift(rest);
    // First: the hold timing below returns early while the pose plays.
    if (this.fade) this.fade.ease.update(rest);
    if (this.holding && this.remaining !== Infinity) {
      const easing = Math.min(rest, this.ease.timeLeft);
      this.ease.update(easing);
      rest -= easing;
      if (this.ease.timeLeft > 0) return;
      const kept = Math.min(rest, this.remaining);
      this.remaining -= kept;
      rest -= kept;
      if (this.remaining > 0 || keep) return;
      this.stop();
    }
    this.ease.update(rest);
  }

  /** Run the drift's clock, and fade it out while a swing is to come or runs (#303). */
  #advanceDrift(seconds) {
    this.driftClock += seconds;
    if (this.swing) this.driftGate = Math.max(0, this.driftGate - seconds / DRIFT_FADE_OUT);
    else this.driftGate = Math.min(1, this.driftGate + seconds / DRIFT_HANDOVER);
  }

  /** Start the swing once the pose is nearly eased in, then run its clock until it ends (#297). */
  #advanceSwing(seconds) {
    const swing = this.swing;
    if (!swing) return;
    if (!swing.started) {
      // The drift is gone first, so the two never move the hand at once (review of #305).
      if (this.holding && this.weight >= SWING_START && this.driftGate === 0) swing.started = true;
      return;
    }
    swing.t += seconds;
    if (swing.t >= this.swingSeconds) this.swing = null;
  }

  /**
   * Turn the held bones toward the pose. Run after the other bone layers.
   * Each bone eases from its base: what a layer wrote this frame, or, for a
   * bone no layer rewrites (口左, fingers), what it was before the pose took
   * it. During a crossfade the result blends from what was shown. At weight
   * 0, with no crossfade, the base is put back and the bone is let go.
   */
  apply() {
    const weight = this.weight;
    const fade = this.fade;
    const bones = new Set([...this.entries.keys(), ...this.targets.keys(), ...(fade ? fade.from.keys() : [])]);
    const swings = this.#swingRotations(weight);
    const drifts = this.#driftRotations(weight);
    for (const bone of bones) {
      let entry = this.entries.get(bone);
      if (!entry) this.entries.set(bone, (entry = { base: null, written: null }));
      const untouched = entry.written
        && bone.quaternion.equals(entry.written.quaternion) && bone.position.equals(entry.written.position);
      if (!untouched) entry.base = { quaternion: bone.quaternion.clone(), position: bone.position.clone() };
      const target = this.targets.get(bone);
      if (weight === 0 && !fade) {
        if (entry.written) this.release(bone, entry);
        this.entries.delete(bone);
        continue;
      }
      const q = entry.base.quaternion.clone();
      const v = entry.base.position.clone();
      if (target) {
        const tierWeight = this.#tierWeight(this.ease, bone, weight, entry.base.quaternion.angleTo(target.quaternion));
        q.slerp(target.quaternion, tierWeight);
        v.lerp(target.position, tierWeight);
        const swing = swings.get(bone);
        if (swing) q.multiply(swing); // in the bone's own frame, on top of the pose
        const drift = drifts.get(bone);
        if (drift) q.multiply(drift);
      }
      const from = fade?.from.get(bone);
      if (from) {
        const mix = this.#tierWeight(fade.ease, bone, fade.ease.value, from.quaternion.angleTo(q));
        q.copy(from.quaternion.clone().slerp(q, mix));
        v.copy(from.position.clone().lerp(v, mix));
      }
      bone.quaternion.copy(q);
      bone.position.copy(v);
      entry.written = { quaternion: q, position: v };
      if (!target && !fade && weight > 0) {
        // A bone the new pose does not hold, after the crossfade: it is back at its base, so let it go.
        this.release(bone, entry);
        this.entries.delete(bone);
      }
    }
    if (fade && fade.ease.value >= 1) this.fade = null;
  }

  /**
   * A bone's share of a transition (#303): the wrist and fingers lag the arm
   * and land with it. A driven pose follows its driver as it is.
   * A finger's overshoot is scaled down so it goes at most `overshootCap`
   * degrees past, however far it curls (review of #306).
   * @param {FollowEase} ease @param {THREE.Bone} bone @param {number} weight The ease's own value.
   * @param {number} travel Radians from where the bone eases from to where it eases to.
   * @returns {number}
   */
  #tierWeight(ease, bone, weight, travel) {
    if (this.driven !== null && ease === this.ease) return weight;
    let tier = this.tiers.get(bone);
    if (tier === undefined) this.tiers.set(bone, (tier = boneTier(bone.name)));
    if (tier !== 2) return tier === 0 ? weight : ease.tier(tier);
    const peak = ease.overshoot * travel;
    const cap = (ease.overshootCap * Math.PI) / 180;
    return ease.tier(2, peak > cap ? cap / peak : 1);
  }

  /** Put every bone the pose still holds back to its base. */
  restore() {
    for (const [bone, entry] of this.entries) {
      const { written } = entry;
      if (written && bone.quaternion.equals(written.quaternion) && bone.position.equals(written.position)) {
        this.release(bone, entry);
      }
    }
    this.entries.clear();
  }

  /** @param {THREE.Bone} bone @param {{ base: { quaternion: THREE.Quaternion, position: THREE.Vector3 } }} entry */
  release(bone, entry) {
    bone.quaternion.copy(entry.base.quaternion);
    bone.position.copy(entry.base.position);
    entry.written = null;
  }

  /**
   * Set the pose's face. Run right after the mood (expressions) and before
   * speech, winks and the blink, so lip sync still moves the mouth. In the
   * panels the pose sets (brow, eye or mouth) it owns the face: the mood's
   * other morphs there fade out as the pose fades in, and the pose's own
   * morphs blend to their values. Without panel data, it only raises its
   * morphs. During a crossfade the result blends from the previous pose's face.
   */
  applyMorphs() {
    const influences = this.mesh.morphTargetInfluences;
    const weight = this.weight;
    if (!influences || (weight === 0 && !this.fade)) return;
    const fade = this.fade;
    if (!fade) {
      this.#face(influences, this.morphs, this.owned, weight);
      return;
    }
    const before = Array.from(influences);
    this.#face(before, fade.morphs, fade.owned, weight);
    this.#face(influences, this.morphs, this.owned, weight);
    const mix = fade.ease.value;
    for (let i = 0; i < influences.length; i += 1) influences[i] = before[i] + (influences[i] - before[i]) * mix;
  }

  /** Apply one pose's face to `influences` at `weight`. */
  #face(influences, allMorphs, allOwned, weight) {
    if (weight === 0) return;
    // Filtered once per list, not per frame (review of #271).
    const morphs = this.quietMouth ? this.#withoutMouth(allMorphs, ({ name }) => !this.#mouth(name)) : allMorphs;
    const owned = this.quietMouth ? this.#withoutMouth(allOwned, (index) => !this.#mouthIndices().has(index)) : allOwned;
    if (owned.length === 0) {
      for (const { index, weight: target } of morphs) influences[index] = Math.max(influences[index], target * weight);
      return;
    }
    const pose = new Map(morphs.map(({ index, weight: target }) => [index, target]));
    for (const index of new Set([...owned, ...pose.keys()])) {
      const target = pose.get(index) ?? 0;
      influences[index] += (target - influences[index]) * weight;
    }
  }
}
