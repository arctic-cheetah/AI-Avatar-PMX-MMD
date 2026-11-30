// Run with: node --test tests/renderer/*.test.mjs
// Hand clearance audit (#205): the pure part of tools/hand-clearance. The
// Playwright script samples each wrist's distance from her centre line while
// an action plays; these functions summarise the samples and apply the guard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HAND_CLEARANCE, failures, report, restLine, summarise } from "../../tools/hand-clearance/clearance.js";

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

test("the guard is a line: each wrist stays out from her centre, at the natural pose's rest less 0.1", () => {
  // The user chose a distance-from-centre line over a limit on how far a hand moves (1 Dec 2026):
  // the natural pose already accepts hands that touch her thighs (#204).
  assert.equal(HAND_CLEARANCE.margin, 0.1);
  assert.equal(HAND_CLEARANCE.linePose, "idle-pose-natural");
  assert.deepEqual(HAND_CLEARANCE.exempt, { "stretch-yawn": ["right"] });
});

const results = [
  { pose: "idle-pose-clean", action: "shrug-both", ...summarise(samples([[0, 2.81, 2.81], [1, 2.81, 2.81]])) },
  { pose: "idle-pose-clean", action: "stretch-yawn", ...summarise(samples([[0, 2.81, 2.81], [1.4, 0.97, 2.35]])) },
  { pose: "idle-pose-natural", action: "glance", ...summarise(samples([[0, 2.43, 2.44], [1, 2.43, 2.44]])) },
  { pose: "idle-pose-natural", action: "weight-shift", ...summarise(samples([[0, 2.43, 2.44], [1, 2.37, 2.44]])) },
  { pose: "idle-pose-natural", action: "made-up-swing", ...summarise(samples([[0, 2.43, 2.44], [1, 2.43, 2.2]])) },
];

test("restLine is the closest rest of either wrist in the line's pose", () => {
  assert.equal(restLine(results), 2.43);
  assert.equal(restLine(results.filter(({ pose }) => pose === "idle-pose-clean")), 2.81, "without the natural pose, any rest");
  assert.throws(() => restLine([]), RangeError);
});

test("failures lists each wrist that comes closer than the line less the margin, except exempt hands", () => {
  const found = failures(results);
  assert.deepEqual(found.map(({ pose, action, hand }) => [pose, action, hand]), [["idle-pose-natural", "made-up-swing", "left"]],
    "the yawn hand is exempt; the stretch's other hand (2.35) and the weight shift (2.37) stay outside 2.33");
  assert.equal(found[0].lowest, 2.2);
  assert.ok(Math.abs(found[0].line - 2.33) < 1e-12);
  assert.deepEqual(failures(results, { margin: 0 }).map(({ action, hand }) => [action, hand]),
    [["stretch-yawn", "left"], ["weight-shift", "right"], ["made-up-swing", "left"]], "with no margin they fail");
  assert.equal(failures(results, { exempt: {} }).length, 2, "without exemptions the yawn hand fails too");
  assert.deepEqual(failures(results, { line: 2 }), [], "a given line wins over the measured one");
});

test("report is a Markdown table with the line and a verdict per action", () => {
  const lines = report(results.slice(0, 2)).split("\n");
  assert.equal(lines[0], "Line: |x| ≥ 2.71 (rest 2.81 less 0.1)");
  assert.equal(lines[1], "");
  assert.match(lines[2], /^\| Pose \| Action \| Inward R \/ L \| Lowest \|x\| R \/ L \| Peak \| Verdict \|$/);
  assert.match(lines[3], /^\|( --- \|)+$/);
  assert.equal(lines[4], "| idle-pose-clean | shrug-both | 0.00 / 0.00 | 2.81 / 2.81 | 0.0 s | ✅ |");
  assert.equal(lines[5], "| idle-pose-clean | stretch-yawn | 1.84 / 0.46 | 0.97 / 2.35 | 1.4 s | ⚠️ left |");
});
