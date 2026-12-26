import { Spring, TIMING } from "./smoothing.js";

/** How far a morph may be from its target, and how fast it may move per second, and still count as settled (#322). */
const SETTLED_MORPH = 0.01;
const SETTLED_VELOCITY = 0.05;

/**
 * Resolve semantic expressions against a loaded PMX and ease their morphs.
 * The controller owns only morphs listed in its catalog; blink and future
 * speech morphs remain independent animation channels.
 * Each morph eases on a critically damped spring from its displayed value and
 * velocity, so an interrupted change carries on smoothly instead of resetting.
 */
export class ExpressionController {
  /**
   * @param {import("three").SkinnedMesh} mesh Loaded PMX mesh.
   * @param {Record<string, { morphs: Record<string, number>, optional?: string[] }>} catalog Mood definitions.
   */
  constructor(mesh, catalog) {
    this.mesh = mesh;
    this.catalog = catalog;
    this.activeExpression = "neutral";
    /** The mood shown before the active one, still fading until settled (#322). */
    this.previousExpression = null;
    /** The active mood's requested weight, clamped to 0–1 (#322). */
    this.targetWeight = 1;
    /** @type {Map<string, [number, number][]>} Each available preset's [morph index, preset value > 0] pairs (#322). */
    this.presetMorphs = new Map();
    /** Preset neutral settles into instead of the bare mesh (#99), or null. */
    this.restingFace = null;
    this.restWeight = 1;
    this.missingMorphs = new Map();
    /** @type {Map<number, number>} Displayed weight per owned morph index. */
    this.weights = new Map();
    /** @type {Map<number, Spring>} */
    this.springs = new Map();
    this.targets = new Map();
    this.rate = TIMING.expression;
    this.looping = false;
    this.loopTimer = 0;
    this.loopInterval = 3;
    this.loopWeight = 1;
    this.loopQueue = [];
    this.loopPosition = 0;

    for (const [name, definition] of Object.entries(catalog)) {
      // An optional morph the model lacks is skipped; the rest still show (#393).
      const present = Object.entries(definition.morphs)
        .filter(([morph]) => mesh.morphTargetDictionary?.[morph] != null);
      const missing = Object.keys(definition.morphs).filter(
        (morph) => mesh.morphTargetDictionary?.[morph] == null && !definition.optional?.includes(morph),
      );
      if (missing.length > 0) {
        this.missingMorphs.set(name, missing);
        continue;
      }
      this.presetMorphs.set(name, present
        .filter(([, value]) => value > 0)
        .map(([morph, value]) => [mesh.morphTargetDictionary[morph], value]));
      for (const [morph] of present) {
        const index = mesh.morphTargetDictionary[morph];
        if (!this.weights.has(index)) {
          const initial = mesh.morphTargetInfluences[index] ?? 0;
          this.weights.set(index, initial);
          this.springs.set(index, new Spring(initial));
          this.targets.set(index, 0);
        }
      }
    }
  }

  /**
   * Check whether an expression can be used with this model.
   * @param {string} name Semantic expression name, or neutral.
   * @returns {boolean} Whether every required PMX morph is present; optional ones may be missing.
   */
  isAvailable(name) {
    return name === "neutral" ||
      (Object.hasOwn(this.catalog, name) && !this.missingMorphs.has(name));
  }

  /**
   * List PMX morphs missing from an expression definition.
   * @param {string} name Semantic expression name.
   * @returns {string[]} Missing required PMX morph names.
   */
  getMissingMorphs(name) {
    return this.missingMorphs.get(name) ?? [];
  }

  /**
   * Select one mood, fading all other catalogued mood morphs to zero.
   * Neutral clears the mood channel without touching blink or speech, then
   * settles into the resting face when one is set.
   * Manual selection stops any running loop.
   * @param {string} name Semantic expression name, or neutral.
   * @param {number} [weight=1] Mood intensity from 0 to 1.
   * @returns {boolean} Whether the expression was accepted.
   */
  setExpression(name, weight = 1) {
    if (!this.isAvailable(name) || !Number.isFinite(weight)) {
      return false;
    }
    this.stopLoop();
    this.applyExpression(name, weight);
    return true;
  }

  /**
   * Choose the preset that neutral settles into, or null for the bare mesh.
   * Neutral itself is still the one reset: a mood replaces the resting face
   * rather than stacking on it. An active mood is left alone.
   * @param {string | null} name Available non-neutral preset, or null.
   * @returns {boolean} Whether the resting face was accepted.
   */
  setRestingFace(name) {
    if (name !== null && (typeof name !== "string" || name === "neutral" || !this.isAvailable(name))) {
      return false;
    }
    this.restingFace = name;
    if (this.activeExpression === "neutral") {
      this.applyExpression("neutral", this.restWeight);
    }
    return true;
  }

  /**
   * Cycle through every available expression, holding each for a fixed time.
   * Includes each available catalog entry. Non-positive intervals are rejected.
   * @param {number} [intervalSeconds=3] Seconds each expression is held.
   * @param {number} [weight=1] Mood intensity from 0 to 1 for every loop step.
   * @returns {boolean} Whether the loop was started.
   */
  startLoop(intervalSeconds = 3, weight = 1) {
    if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0 || !Number.isFinite(weight)) {
      return false;
    }
    this.loopQueue = Object.keys(this.catalog).filter((name) => this.isAvailable(name));
    if (this.loopQueue.length === 0) {
      return false;
    }
    this.looping = true;
    this.loopInterval = intervalSeconds;
    this.loopTimer = intervalSeconds;
    this.loopPosition = 0;
    this.loopWeight = weight;
    this.applyExpression(this.loopQueue[0], weight);
    return true;
  }

  /**
   * Rescale the active mood, and any running loop, without changing either.
   * @param {number} weight Mood intensity from 0 to 1.
   * @returns {boolean} Whether the weight was accepted.
   */
  setIntensity(weight) {
    if (!Number.isFinite(weight)) {
      return false;
    }
    this.loopWeight = weight;
    this.applyExpression(this.activeExpression, weight);
    return true;
  }

  /**
   * Stop the expression loop. The currently shown expression stays active.
   * @returns {void}
   */
  stopLoop() {
    this.looping = false;
  }

  /**
   * Apply one mood without touching loop state; internal shared path.
   * @param {string} name Semantic expression name, or neutral.
   * @param {number} [weight=1] Mood intensity from 0 to 1.
   * @returns {void}
   */
  applyExpression(name, weight = 1) {
    for (const index of this.targets.keys()) {
      this.targets.set(index, 0);
    }
    const shown = name === "neutral" ? this.restingFace : name;
    // A preset may ease at its own rate (#71: sleepy drifts in like a yawn);
    // the next preset uses its own, so leaving a slow face is not slow.
    const ease = name === "neutral" ? undefined : this.catalog[name]?.ease;
    this.rate = Number.isFinite(ease) && ease > 0 ? ease : TIMING.expression;
    if (name === "neutral") this.restWeight = weight;
    if (name !== this.activeExpression) this.previousExpression = this.activeExpression;
    this.targetWeight = Math.max(0, Math.min(weight, 1));
    if (shown) {
      const intensity = Math.max(0, Math.min(weight, 1));
      for (const [morph, morphWeight] of Object.entries(this.catalog[shown].morphs)) {
        const index = this.mesh.morphTargetDictionary[morph];
        if (index == null) continue; // an optional morph this model lacks
        this.targets.set(index, intensity * morphWeight);
      }
    }
    this.activeExpression = name;
  }

  /**
   * The mood requested and how much of it shows now (#322). target is the active
   * mood and targetWeight its requested weight. observedWeight is the mean of the
   * shown preset's morphs over their preset values, an estimate until settled
   * (moods sharing morphs blend unevenly); a preset without morphs, or neutral
   * with no resting face, reports targetWeight. previous is the mood still
   * fading, or null once settled. settled is true once every owned morph is at
   * its target and has stopped moving. Allocates only the returned object.
   * @returns {{ target: string, previous: string | null, targetWeight: number, observedWeight: number, settled: boolean }}
   */
  shownMood() {
    let settled = true;
    for (const [index, target] of this.targets) {
      if (Math.abs((this.weights.get(index) ?? 0) - target) > SETTLED_MORPH
        || Math.abs(this.springs.get(index)?.velocity ?? 0) > SETTLED_VELOCITY) {
        settled = false;
        break;
      }
    }
    const target = this.activeExpression;
    const shown = target === "neutral" ? this.restingFace : target;
    const morphs = shown ? this.presetMorphs.get(shown) : undefined;
    let observed = this.targetWeight;
    if (morphs?.length) {
      let sum = 0;
      for (const [index, value] of morphs) sum += (this.weights.get(index) ?? 0) / value;
      observed = Math.max(0, Math.min(sum / morphs.length, 1));
    }
    return {
      target,
      previous: settled ? null : this.previousExpression,
      targetWeight: Math.round(this.targetWeight * 100) / 100,
      observedWeight: Math.round(observed * 100) / 100,
      settled,
    };
  }

  /**
   * Ease owned morphs toward their targets for the current animation frame.
   * When looping, advance to the next expression once the hold time elapses.
   * @param {number} delta Seconds elapsed since the previous frame.
   * @returns {void}
   */
  update(delta) {
    if (this.looping) {
      this.loopTimer -= Math.max(0, delta);
      if (this.loopTimer <= 0) {
        this.loopPosition = (this.loopPosition + 1) % this.loopQueue.length;
        this.loopTimer += this.loopInterval;
        this.applyExpression(this.loopQueue[this.loopPosition], this.loopWeight);
      }
    }
    for (const [index, spring] of this.springs) {
      const target = this.targets.get(index);
      spring.step(target, delta, this.rate);
      const next = spring.clamp(0, 1);
      this.weights.set(index, next);
      this.mesh.morphTargetInfluences[index] = next;
    }
  }
}
