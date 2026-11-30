// Run with: node --test tests/renderer/*.test.mjs
// Hand clearance audit (#205): the pure part of tools/hand-clearance. The
// Playwright script samples each wrist's distance from her centre line while
// an action plays; these functions summarise the samples and apply the guard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HAND_CLEARANCE, failures, report, summarise } from "../../tools/hand-clearance/clearance.js";

/** Samples of |x| per wrist: the first is the rest pose before the action starts. */
const samples = (rows) => rows.map(([t, right, left]) => ({ t, right, left }));

test("summarise takes the rest from the first sample and the deepest inward move per hand", () => {
  const summary = summarise(samples([[0, 2.8, 2.8], [0.5, 2.7, 2.79], [1.0, 2.5, 2.75], [1.5, 2.78, 2.6], [2.0, 2.8, 2.8]]));
  assert.deepEqual(summary.rest, { right: 2.8, left: 2.8 });
  assert.ok(Math.abs(summary.inward.right - 0.3) < 1e-12);
  assert.ok(Math.abs(summary.inward.left - 0.2) < 1e-12);
  assert.deepEqual(summary.lowest, { right: 2.5, left: 2.6 });
  assert.equal(summary.peak, 1.0, "the time of the deepest move of either hand");
});

test("moving out from the body is not an inward move", () => {
  const summary = summarise(samples([[0, 2.8, 2.8], [1, 3.1, 3.0], [2, 2.8, 2.8]]));
  assert.deepEqual(summary.inward, { right: 0, left: 0 });
  assert.deepEqual(summary.lowest, { right: 2.8, left: 2.8 });
});

test("summarise refuses an empty or broken run", () => {
  assert.throws(() => summarise([]), RangeError);
  assert.throws(() => summarise(samples([[0, Number.NaN, 2.8]])), RangeError);
});

test("the guard: 0.05 inward at most, and only the yawn hand (#270) may come in", () => {
  assert.equal(HAND_CLEARANCE.tolerance, 0.05);
  assert.deepEqual(HAND_CLEARANCE.exempt, { "stretch-yawn": ["right"] });
});

test("failures lists each hand that moves in past the tolerance, except exempt hands", () => {
  const results = [
    { pose: "idle-pose-clean", action: "shrug-both", ...summarise(samples([[0, 2.8, 2.8], [1, 2.8, 2.8]])) },
    { pose: "idle-pose-clean", action: "stretch-yawn", ...summarise(samples([[0, 2.8, 2.8], [1, 0.97, 2.35]])) },
    { pose: "idle-pose-natural", action: "weight-shift", ...summarise(samples([[0, 2.43, 2.43], [1, 2.37, 2.43]])) },
  ];
  const found = failures(results);
  assert.deepEqual(found.map(({ pose, action, hand }) => [pose, action, hand]), [
    ["idle-pose-clean", "stretch-yawn", "left"],
    ["idle-pose-natural", "weight-shift", "right"],
  ], "the yawn's right hand is exempt; its left hand and the weight shift are not");
  assert.ok(Math.abs(found[0].inward - 0.45) < 1e-12);
  assert.equal(found[0].lowest, 2.35);
  assert.deepEqual(failures(results, { tolerance: 0.5 }).map(({ action }) => action), [], "a looser tolerance passes them");
  assert.deepEqual(failures(results, { exempt: {} }).length, 3, "without exemptions the yawn hand fails too");
});

test("report is a Markdown table with a verdict per action", () => {
  const results = [
    { pose: "idle-pose-clean", action: "glance", ...summarise(samples([[0, 2.81, 2.81], [1, 2.81, 2.81]])) },
    { pose: "idle-pose-clean", action: "stretch-yawn", ...summarise(samples([[0, 2.81, 2.81], [1.4, 0.97, 2.35]])) },
  ];
  const lines = report(results).split("\n");
  assert.match(lines[0], /^\| Pose \| Action \| Inward R \/ L \| Lowest \|x\| R \/ L \| Peak \| Verdict \|$/);
  assert.match(lines[1], /^\|( --- \|)+$/);
  assert.equal(lines[2], "| idle-pose-clean | glance | 0.00 / 0.00 | 2.81 / 2.81 | 0.0 s | ✅ |");
  assert.equal(lines[3], "| idle-pose-clean | stretch-yawn | 1.84 / 0.46 | 0.97 / 2.35 | 1.4 s | ⚠️ left |");
});
