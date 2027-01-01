import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PROFILE, DRAFT_SHAPE, PLANNING_RATES, EXECUTION_RATE, CALIBRATION,
  taskWeight, taskTokens, isCalibrated, segmentCost, projectPlanning,
} from "../../src/plan/plan-cost.mjs";

const task = (num, wave, { deps = [], files = [`f${num}.mjs`, `t${num}.mjs`, `g${num}.mjs`], produces = 2, ...flags } = {}) =>
  ({ num, wave, deps, files, produces, ...flags });
// Weights 3, 2 and 2, so 24000, 20000 and 20000 task tokens; Task 3 consumes Task 1.
const cut = [
  task(1, 1, { files: ["a", "b"], produces: 1 }),
  task(2, 1, { files: ["c"], produces: 1 }),
  task(3, 2, { deps: [1], files: ["d", "e"], produces: 0 }),
];

test("the profile, the fitted draft shape, the rates and the calibration record are pinned", () => {
  assert.deepEqual(PROFILE, { sharedPrefixTokens: 20000, packTokens: 8000, taskBaseTokens: 12000, tokensPerWeight: 4000 });
  assert.deepEqual(DRAFT_SHAPE, { t: 30.5, r: 26177, o: 36901 });
  assert.deepEqual(PLANNING_RATES, { inline: 0.97, checkpointed: 1.4 });
  assert.equal(EXECUTION_RATE, 2.5);
  assert.deepEqual(CALIBRATION, { passes: [], maxErrorPct: 35 });
});

test("a task weighs its files plus its produced interfaces, doubled when code-pinned, and costs tokens by weight", () => {
  assert.equal(taskWeight(task(1, 1)), 5);
  assert.equal(taskWeight(task(1, 1, { codePinned: true })), 10);
  assert.equal(taskTokens(task(1, 1)), 32000);
});

test("calibration takes two passes within the error bound", () => {
  assert.equal(isCalibrated(), false);
  assert.equal(isCalibrated({ passes: [{ id: "a", errorPct: 12 }], maxErrorPct: 35 }), false);
  assert.equal(isCalibrated({ passes: [{ id: "a", errorPct: -35 }, { id: "b", errorPct: 34.9 }], maxErrorPct: 35 }), true);
  assert.equal(isCalibrated({ passes: [{ id: "a", errorPct: 10 }, { id: "b", errorPct: 36 }], maxErrorPct: 35 }), false);
});

test("one segment costs its cache writes, its linear re-reads and its output", () => {
  const shape = { F: 20000, S: 8000, R: 10000, O: 2000, T: 10 };
  assert.equal(segmentCost(shape, { in: 4, out: 20, cacheRead: 0.2 }), 0.308);
  // No listed cache-read price: it reads at 0.1x input.
  assert.equal(segmentCost(shape, { in: 0.1, out: 0.5 }), 0.0094);
});

test("inline is one segment, checkpointed one per wave, and a split has no projection", () => {
  assert.deepEqual(projectPlanning("inline", cut), { segments: 1, tokens: 92000, usd: 2.31, calibrated: false });
  assert.deepEqual(projectPlanning("checkpointed", cut), { segments: 2, tokens: 120000, usd: 2.19, calibrated: false });
  assert.equal(projectPlanning("split", cut), null);
});

test("a cheaper session model costs less for the same segments", () => {
  const sonnet = projectPlanning("checkpointed", cut, "claude-sonnet-5-5");
  const opus = projectPlanning("checkpointed", cut, "claude-opus-5-5");
  assert.ok(sonnet.usd < opus.usd, `${sonnet.usd} vs ${opus.usd}`);
  assert.deepEqual([sonnet.segments, sonnet.tokens], [opus.segments, opus.tokens]);
});
