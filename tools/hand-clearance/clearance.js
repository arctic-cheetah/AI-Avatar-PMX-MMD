// Hand clearance audit (#205): summarise the wrist samples from audit.js and
// apply the guard. Pure, so node --test covers it and the page can import it
// (serve.py serves the repository root). See docs/hand-clearance.md.

/**
 * The guard. A wrist may move at most `tolerance` toward her centre line
 * during an action. `exempt` lists hands that come in on purpose, by action:
 * her right hand rises under her chin during the yawn (#270).
 */
export const HAND_CLEARANCE = Object.freeze({
  tolerance: 0.05,
  exempt: Object.freeze({ "stretch-yawn": Object.freeze(["right"]) }),
});

const HANDS = ["right", "left"];

/**
 * @param {{ t: number, right: number, left: number }[]} samples Each wrist's |x| per frame;
 *   the first is the rest just before the action starts, `t` is seconds since then.
 * @returns {{ rest: {right: number, left: number}, inward: {right: number, left: number},
 *   lowest: {right: number, left: number}, peak: number }}
 */
export function summarise(samples) {
  if (!Array.isArray(samples) || samples.length === 0) throw new RangeError("No samples");
  for (const sample of samples) {
    if (!HANDS.every((hand) => Number.isFinite(sample[hand])) || !Number.isFinite(sample.t)) {
      throw new RangeError("A sample is not a number");
    }
  }
  const rest = { right: samples[0].right, left: samples[0].left };
  const inward = { right: 0, left: 0 };
  const lowest = { ...rest };
  let deepest = 0;
  let peak = samples[0].t;
  for (const sample of samples) {
    for (const hand of HANDS) {
      const moved = rest[hand] - sample[hand];
      if (moved > inward[hand]) inward[hand] = moved;
      if (sample[hand] < lowest[hand]) lowest[hand] = sample[hand];
      if (moved > deepest) {
        deepest = moved;
        peak = sample.t;
      }
    }
  }
  return { rest, inward, lowest, peak };
}

/**
 * @param {{ pose: string, action: string, inward: {right: number, left: number}, lowest: {right: number, left: number} }[]} results
 * @param {{ tolerance?: number, exempt?: Record<string, string[]> }} [options] Defaults to HAND_CLEARANCE.
 * @returns {{ pose: string, action: string, hand: string, inward: number, lowest: number }[]}
 *   Each wrist that moves in further than the tolerance, in order.
 */
export function failures(results, { tolerance = HAND_CLEARANCE.tolerance, exempt = HAND_CLEARANCE.exempt } = {}) {
  const found = [];
  for (const { pose, action, inward, lowest } of results) {
    for (const hand of HANDS) {
      if (exempt[action]?.includes(hand)) continue;
      if (inward[hand] > tolerance) found.push({ pose, action, hand, inward: inward[hand], lowest: lowest[hand] });
    }
  }
  return found;
}

/**
 * @param {Parameters<typeof failures>[0] & { peak: number }[]} results
 * @param {Parameters<typeof failures>[1]} [options]
 * @returns {string} A Markdown table, one row per pose and action.
 */
export function report(results, options) {
  const two = (pair) => `${pair.right.toFixed(2)} / ${pair.left.toFixed(2)}`;
  const rows = results.map((result) => {
    const failing = failures([result], options).map(({ hand }) => hand);
    const verdict = failing.length ? `⚠️ ${failing.join(", ")}` : "✅";
    return `| ${result.pose} | ${result.action} | ${two(result.inward)} | ${two(result.lowest)} | ${result.peak.toFixed(1)} s | ${verdict} |`;
  });
  return [
    "| Pose | Action | Inward R / L | Lowest |x| R / L | Peak | Verdict |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}
