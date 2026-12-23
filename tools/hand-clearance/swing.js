// Swing clearance sweep (#297): how close a moving pose's fingers come to her
// body across the whole swing, not just at rest. Run it with Playwright's
// browser_evaluate (or the page console) on a renderer test page
// (`…/renderer/?bridge=off`, so the live avatar keeps her voice) once the
// model has loaded. Optional spec first:
//   globalThis.__swingSweep = { poses: ['finger-wag', 'wave-hi'], steps: 24 };
// An entry can also be a candidate to compare before it goes in a sidecar:
//   { label: 'elbow + wrist', pose: 'wave-hi', motion: { bones: [...], hz: 2, cycles: 3 } }
//   { label: 'half drift', pose: 'hand-on-chest', drift: 0.5 }
// For each pose it loads the VPD and its sidecar motion into the held-pose
// layer, holds it fully, and steps the swing clock through every moment. At
// each step it skins the mesh on the CPU and measures the gap between the
// right hand's finger vertices and every vertex outside the right arm and hand
// (dominant skin bone). It also reports the fingertip's side-to-side travel
// (`右人指３`, world x). The still pose is measured too, as the baseline.
// It also sweeps the held pose's micro-drift (#303): `drift` samples over
// `driftSeconds` of the drift clock, for each of `driftSeeds` random draws of
// phases (the still pose and the swing are measured without it). Touch poses
// want dense sampling: the fastest wave cycles in about 2.7 s (review of #305):
//   globalThis.__swingSweep = { poses: ['hand-on-chest'], steps: 0, driftSeconds: 60, drift: 600, driftSeeds: 5 };
// And it steps the ease-in at 60 fps (#303 follow-through: the fingers lag
// and overshoot as they land), reporting the closest gap on the way in, and
// the ease-in and ease-out's worst per-frame turn of any held bone against
// #297's 4° limit (`easeStep`, review of #306).
// The page's own frame loop is paused for the pose layer while it samples.
async () => {
  const { poses = ['finger-wag', 'wave-hi'], steps = 24, drift = 120, driftSeconds = 60, driftSeeds = 1 } = globalThis.__swingSweep ?? {};
  const { driftPhases } = await import('/renderer/pose-drift.js');
  const preview = globalThis.__yidhariPreview;
  if (!preview?.mesh || !preview.heldPose) throw new Error('Open the renderer and wait for the model first.');
  const { readVpd } = await import('/renderer/held-pose.js');
  const { poseSpeechSettings } = await import('/renderer/speech-actions.js');
  const { mesh, heldPose: held } = preview;
  const Vector = mesh.skeleton.bones[0].position.constructor;
  const geometry = mesh.geometry;
  const { skinIndex, skinWeight } = geometry.attributes;
  const count = geometry.attributes.position.count;
  const names = mesh.skeleton.bones.map((bone) => bone.name);
  const dominant = new Int32Array(count);
  for (let i = 0; i < count; i += 1) {
    let best = 0;
    let weight = -1;
    for (let k = 0; k < 4; k += 1) {
      if (skinWeight.getComponent(i, k) > weight) {
        weight = skinWeight.getComponent(i, k);
        best = skinIndex.getComponent(i, k);
      }
    }
    dominant[i] = best;
  }
  const FINGER = /^右.指/;
  const RIGHT_ARM = /^右(肩|腕|腕捩|ひじ|手捩|手首)|^右.指/;
  const point = new Vector();
  const world = (i) => {
    mesh.getVertexPosition(i, point);
    mesh.localToWorld(point);
    return [point.x, point.y, point.z];
  };

  /** @returns {{ gap: number, nearest: string, tipX: number }} */
  function measure() {
    mesh.updateMatrixWorld(true);
    const fingers = [];
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < count; i += 1) {
      if (!FINGER.test(names[dominant[i]])) continue;
      const p = world(i);
      fingers.push(p);
      p.forEach((c, a) => { low[a] = Math.min(low[a], c); high[a] = Math.max(high[a], c); });
    }
    let gap = Infinity;
    let nearest = '';
    for (let i = 0; i < count; i += 1) {
      if (RIGHT_ARM.test(names[dominant[i]])) continue;
      const p = world(i);
      if (!p.every((c, a) => c > low[a] - 1 && c < high[a] + 1)) continue;
      for (const f of fingers) {
        const d = Math.hypot(f[0] - p[0], f[1] - p[1], f[2] - p[2]);
        if (d < gap) { gap = d; nearest = names[dominant[i]]; }
      }
    }
    const tip = new Vector();
    mesh.skeleton.getBoneByName('右人指３').getWorldPosition(tip);
    return { gap, nearest, tipX: tip.x };
  }

  const before = { name: held.name, playing: held.playing };
  const rows = [];
  for (const entry of poses) {
    const name = typeof entry === 'string' ? entry : entry.pose;
    const vpd = await fetch(`/assets/poses/${encodeURIComponent(name)}.vpd`).then((r) => r.arrayBuffer());
    const sidecar = await fetch(`/assets/poses/${encodeURIComponent(name)}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const { motion = null } = poseSpeechSettings(typeof entry === 'string' ? sidecar : { motion: entry.motion });
    if (typeof entry !== 'string' && entry.motion && !motion) throw new Error(`${entry.label ?? name}: invalid motion block`);
    // A candidate entry can try another drift scale: { pose: 'hand-on-chest', label: 'half', drift: 0.5 }.
    const { drift: driftScale = 1 } = poseSpeechSettings(typeof entry === 'string' || entry.drift === undefined ? sidecar : { drift: entry.drift });
    held.stop();
    held.update(10); // from rest, so the hold draws new drift phases
    held.apply();
    held.load(name, readVpd(new TextDecoder('shift_jis').decode(vpd)), { motion, drift: driftScale });
    held.hold(true);
    // The ease-in, without drift or swing, a frame at a time.
    held.driftSizes = { degrees: 0 };
    const pageUpdate = held.update;
    held.update = () => {};
    const easing = [];
    const stepper = () => {
      const last = new Map([...held.targets.keys()].map((bone) => [bone, bone.quaternion.clone()]));
      return () => {
        for (const [bone, q] of last) {
          const turn = (q.angleTo(bone.quaternion) * 180) / Math.PI;
          if (turn > easeStep.deg) Object.assign(easeStep, { deg: turn, bone: bone.name });
          q.copy(bone.quaternion);
        }
      };
    };
    const easeStep = { deg: 0, bone: '' };
    try {
      held.apply();
      const step = stepper();
      for (let t = 0; held.ease.timeLeft > 0 && t < 10; t += 1 / 60) {
        Object.getPrototypeOf(held).update.call(held, 1 / 60);
        held.swing = null;
        held.apply();
        step();
        easing.push(measure());
      }
    } finally {
      held.update = pageUpdate;
      if (held.update === Object.getPrototypeOf(held).update) delete held.update;
    }
    const easeWorst = easing.reduce((a, b) => (b.gap < a.gap ? b : a), { gap: Infinity, nearest: '' });
    held.update(10);
    held.swing = null;
    held.driftSizes = { degrees: 0 };
    held.apply();
    const still = measure();
    held.update = () => {}; // keep the page's frame loop off the swing clock while sampling
    const samples = [];
    const drifted = [];
    try {
      for (let i = 0; i <= steps && held.swingSeconds > 0; i += 1) {
        held.swing = { started: true, t: (i / steps) * held.swingSeconds };
        held.apply();
        samples.push(measure());
      }
      held.swing = null;
      held.driftSizes = {};
      held.driftGate = 1;
      for (let seed = 0; seed < driftSeeds; seed += 1) {
        if (seed > 0) held.driftPhases = driftPhases();
        for (let i = 0; i <= drift; i += 1) {
          held.driftClock = (i / drift) * driftSeconds;
          held.apply();
          drifted.push(measure());
        }
      }
    } finally {
      delete held.update;
      held.swing = null;
      held.driftSizes = {};
    }
    // The ease-out, a frame at a time, for its worst step.
    held.update = () => {};
    try {
      held.driftSizes = { degrees: 0 };
      held.apply();
      const step = stepper();
      held.hold(false);
      for (let t = 0; held.ease.timeLeft > 0 && t < 10; t += 1 / 60) {
        Object.getPrototypeOf(held).update.call(held, 1 / 60);
        held.swing = null;
        held.apply();
        step();
      }
    } finally {
      delete held.update;
      held.driftSizes = {};
    }
    const driftWorst = drifted.reduce((a, b) => (b.gap < a.gap ? b : a), { gap: Infinity, nearest: '' });
    const worst = samples.reduce((a, b) => (b.gap < a.gap ? b : a), still);
    const xs = samples.map((s) => s.tipX);
    rows.push({
      pose: typeof entry === 'string' ? name : entry.label ?? name,
      motion: motion ? motion.bones.map((b) => `${b.bone} ${b.axis} ±${b.degrees}°${b.phase ? ` phase ${b.phase}` : ''}`).join(' + ') + `, ${motion.hz} Hz × ${motion.cycles}` : 'none',
      // Only body vertices within 1 of the fingers' bounds are compared, so a farther body reads '> 1'.
      stillGap: Number.isFinite(still.gap) ? +still.gap.toFixed(3) : '> 1',
      swingGap: Number.isFinite(worst.gap) ? +worst.gap.toFixed(3) : '> 1',
      nearest: worst.nearest,
      tipTravel: xs.length ? +(Math.max(...xs) - Math.min(...xs)).toFixed(2) : 0,
      driftScale,
      driftGap: Number.isFinite(driftWorst.gap) ? +driftWorst.gap.toFixed(3) : drifted.length ? '> 1' : 'n/a',
      driftNearest: driftWorst.nearest,
      easeInGap: Number.isFinite(easeWorst.gap) ? +easeWorst.gap.toFixed(3) : easing.length ? '> 1' : 'n/a',
      easeInNearest: easeWorst.nearest,
      easeStep: +easeStep.deg.toFixed(2),
      easeStepBone: easeStep.bone,
    });
  }
  held.stop();
  return { before, rows };
}
