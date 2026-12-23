// Hand clearance audit (#205): summarise the wrist samples from audit.js and
// apply the guard. Pure, so node --test covers it and the page can import it
// (serve.py serves the repository root). See docs/hand-clearance.md.

/**
 * The guard is a line (the user's pick, 1 Dec 2026): each wrist stays at
 * least the closest resting wrist of `linePose` less `margin` from her centre
 * line. The natural pose already lets her hands touch her thighs (#204).
 * `exempt` lists hands that come in on purpose, by action: her right hand
 * rises under her chin during the yawn (#270).
 */
export const HAND_CLEARANCE = Object.freeze({
  margin: 0.1,
  linePose: "idle-pose-natural",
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
 * The closest resting wrist of the line's pose, or of any pose when the run
 * has none of it.
 * @param {{ pose: string, rest: {right: number, left: number} }[]} results
 * @returns {number}
 */
export function restLine(results) {
  const own = results.filter(({ pose }) => pose === HAND_CLEARANCE.linePose);
  const pool = own.length ? own : results;
  if (pool.length === 0) throw new RangeError("No results to take the line from");
  return Math.min(...pool.flatMap(({ rest }) => HANDS.map((hand) => rest[hand])));
}

/**
 * @param {{ pose: string, action: string, rest: {right: number, left: number}, lowest: {right: number, left: number} }[]} results
 * @param {{ line?: number, margin?: number, exempt?: Record<string, string[]> }} [options]
 *   `line` defaults to restLine(results); the rest to HAND_CLEARANCE.
 * @returns {{ pose: string, action: string, hand: string, lowest: number, line: number }[]}
 *   Each wrist that comes closer to her centre than the line, in order.
 */
export function failures(results, { line = restLine(results), margin = HAND_CLEARANCE.margin, exempt = HAND_CLEARANCE.exempt } = {}) {
  const limit = line - margin;
  const found = [];
  for (const { pose, action, lowest } of results) {
    for (const hand of HANDS) {
      if (exempt[action]?.includes(hand)) continue;
      if (lowest[hand] < limit) found.push({ pose, action, hand, lowest: lowest[hand], line: limit });
    }
  }
  return found;
}

/**
 * @param {Parameters<typeof failures>[0] & { peak: number }[]} results
 * @param {Parameters<typeof failures>[1]} [options]
 * @returns {string} A Markdown table, one row per pose and action.
 */
export function report(results, options = {}) {
  const line = options.line ?? restLine(results);
  const margin = options.margin ?? HAND_CLEARANCE.margin;
  const resolved = { ...options, line, margin };
  const two = (pair) => `${pair.right.toFixed(2)} / ${pair.left.toFixed(2)}`;
  const rows = results.map((result) => {
    const failing = failures([result], resolved).map(({ hand }) => hand);
    const verdict = failing.length ? `⚠️ ${failing.join(", ")}` : "✅";
    return `| ${result.pose} | ${result.action} | ${two(result.inward)} | ${two(result.lowest)} | ${result.peak.toFixed(1)} s | ${verdict} |`;
  });
  return [
    `Line: |x| ≥ ${(line - margin).toFixed(2)} (rest ${line.toFixed(2)} less ${margin})`,
    "",
    "| Pose | Action | Inward R / L | Lowest |x| R / L | Peak | Verdict |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}
