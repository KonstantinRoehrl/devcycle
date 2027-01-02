import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CEILING, HARD_STOP, OVER_BUDGET } from "../../src/core/pure/depth-bands.mjs";
import { PLANNING_DEFAULT_MODELS } from "../../src/core/pure/pricing.mjs";
import { FALLBACK_FIGURES, FALLBACK_TURNS, MIN_ROWS, carriedCost, fallbackFigures, fallbackTurns, resetAnswer, scaleResetCost } from "../../src/measure/reset-rule.mjs";

const OPUS = "claude-opus-5-5"; // cacheRead $0.2 per million
const SONNET = "claude-sonnet-5-5"; // cacheRead $0.1 per million
const HAIKU = "claude-haiku-5-5"; // cache reads $0.01 per million, $0.05 past a 100,000-token prompt
const W = 1_000_000;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
const ask = (over) => resetAnswer({ depths: [100_000], restartDepth: 100_000, resetCost: 1, resetCostSource: "measured", model: OPUS, window: W, ...over });

test("the constants are the ones the spec fixes", () => {
  assert.equal(CEILING, 0.35);
  assert.equal(MIN_ROWS, 5);
  assert.equal(FALLBACK_FIGURES.model, PLANNING_DEFAULT_MODELS.session);
  assert.equal(FALLBACK_FIGURES.subagent.model, PLANNING_DEFAULT_MODELS.implementer);
  assert.ok(Object.isFrozen(FALLBACK_FIGURES) && Object.isFrozen(FALLBACK_FIGURES.resetCost) && Object.isFrozen(FALLBACK_FIGURES.subagent));
});

test("carriedCost sums only the depth past the restart depth, priced per cache-read token", () => {
  close(carriedCost([90_000, 100_000, 110_000], 95_000, OPUS), (5_000 + 15_000) * 0.2 / 1e6);
  assert.equal(carriedCost([90_000], 95_000, OPUS), 0);
  assert.equal(carriedCost([200_000], 95_000, "claude-zephyr-9"), null);
  close(carriedCost([200_000], 100_000, `${OPUS}[1m]`), 100_000 * 0.2 / 1e6);
});

test("carriedCost prices each depth at its own long-prompt tier, the restart depth included", () => {
  close(carriedCost([90_000, 120_000], 80_000, HAIKU), (10_000 * 0.01 + 120_000 * 0.05 - 80_000 * 0.01) / 1e6);
  close(carriedCost([150_000], 120_000, HAIKU), 30_000 * 0.05 / 1e6);
});

test("scaleResetCost keeps a figure recorded on a model with a long-prompt tier to that model", () => {
  assert.equal(scaleResetCost(1, HAIKU, OPUS), null);
  close(scaleResetCost(1, HAIKU, `${HAIKU}[1m]`), 1);
  close(scaleResetCost(1, OPUS, HAIKU), 0.05);
});

test("scaleResetCost moves dollars by the ratio of cache-read prices, and is null when either side is unpriced", () => {
  close(scaleResetCost(1.98, OPUS, SONNET), 0.99);
  close(scaleResetCost(0.445, SONNET, OPUS), 0.89);
  assert.equal(scaleResetCost(1, OPUS, "claude-zephyr-9"), null);
  assert.equal(scaleResetCost(null, OPUS, SONNET), null);
});

test("fallbackFigures: the stage's session figure scaled to the model, and the subagent figure without a restart depth", () => {
  const planning = fallbackFigures({ role: "session", stage: "planning", model: OPUS });
  close(planning.resetCost, 1.98);
  assert.equal(planning.restartDepth, FALLBACK_FIGURES.restartDepth);
  assert.equal(planning.resetCostSource, "fallback");
  close(fallbackFigures({ role: "session", stage: "execution", model: SONNET }).resetCost, 0.305);
  close(fallbackFigures({ role: "session", stage: "branch-review", model: OPUS }).resetCost, 0.72);
  const sub = fallbackFigures({ role: "subagent", stage: "execution", model: SONNET });
  close(sub.resetCost, 0.445);
  assert.equal(sub.restartDepth, null);
  assert.equal(fallbackFigures({ role: "session", stage: "planning", model: "claude-zephyr-9" }).resetCost, null);
});

test("just past the restart depth the answer is continue, by the cost rule", () => {
  const a = ask({ depths: [100_000, 101_000] });
  assert.equal(a.action, "continue");
  assert.equal(a.rule, "cost");
  close(a.carried, 1_000 * 0.2 / 1e6);
});

test("the request whose carried cost reaches the reset cost resets, and the one before continues", () => {
  // Each request carries 100k tokens past R: 50 of them reach 5M tokens = $1.00 at $0.2/M.
  const depths = Array(50).fill(200_000);
  assert.equal(ask({ depths: depths.slice(0, 49), resetCost: 0.999 }).action, "continue");
  const reached = ask({ depths, resetCost: 0.999 });
  assert.equal(reached.action, "reset");
  assert.equal(reached.rule, "cost");
});

test("at the ceiling the answer is reset whatever the carried cost", () => {
  const at = ask({ depths: [CEILING * W], restartDepth: 500_000 });
  assert.deepEqual([at.action, at.rule, at.ceilingDepth], ["reset", "ceiling", CEILING * W]);
  assert.equal(ask({ depths: [CEILING * W - 1], restartDepth: 500_000 }).rule, "cost");
  assert.equal(ask({ depths: [CEILING * W], model: "claude-zephyr-9" }).rule, "ceiling");
});

test("an unknown price, reset cost or restart depth falls back to the bands, says so, and never continues at a hard stop", () => {
  for (const over of [{ model: "claude-zephyr-9" }, { resetCost: null }, { restartDepth: null }]) {
    const hard = ask({ ...over, depths: [HARD_STOP * W] });
    assert.deepEqual([hard.action, hard.rule], ["reset", "fallback"], JSON.stringify(over));
    assert.match(hard.reason, /hard-stop band/);
    assert.equal(ask({ ...over, depths: [OVER_BUDGET * W] }).action, "reset-at-boundary");
    assert.equal(ask({ ...over, depths: [0.1 * W] }).action, "continue");
  }
  assert.match(ask({ model: "claude-zephyr-9", depths: [0.1 * W] }).reason, /no price for claude-zephyr-9/);
  assert.match(ask({ resetCost: null, depths: [0.1 * W] }).reason, /reset cost unknown/);
});

test("no measured request or no window is unknown, never continue", () => {
  assert.deepEqual([ask({ depths: [] }).action, ask({ depths: [] }).rule], ["unknown", "fallback"]);
  const noWindow = ask({ window: null });
  assert.deepEqual([noWindow.action, noWindow.reason, noWindow.ceilingDepth], ["unknown", "window unknown", null]);
});

test("the answer carries every figure a reader prints", () => {
  assert.deepEqual(Object.keys(ask({})).sort(),
    ["action", "carried", "ceilingDepth", "depth", "reason", "resetCost", "resetCostSource", "rule", "window"]);
});

test("reset-rule imports depth-bands.mjs and pricing.mjs and nothing else — the hooks module, which has no Node, loads it", () => {
  const src = readFileSync(new URL("../../src/measure/reset-rule.mjs", import.meta.url), "utf8");
  assert.deepEqual([...src.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1]).sort(), ["../core/pure/depth-bands.mjs", "../core/pure/pricing.mjs"]);
});

test("the ceiling sits below the auto-compaction point its Facts row states", () => {
  const row = readFileSync(new URL("../../references/platform-sources.md", import.meta.url), "utf8")
    .split("\n").find((line) => line.startsWith("| `auto-compact-window` |"));
  assert.ok(row, "no auto-compact-window row in references/platform-sources.md § Facts");
  const [, thousands] = row.match(/compacts near (\d+)K/) ?? [];
  assert.ok(thousands, row);
  assert.ok(CEILING * 1_000_000 < Number(thousands) * 1000, `CEILING ${CEILING} of a 1M window is not below ${thousands}K tokens`);
});

const ahead = (over) => ask({ restartDepth: 95_407, resetCost: 2.11, nextTurns: 17, nextTurnsSource: "fallback", ...over });
// 1.52 dollars carried at $0.2 per million: 7.6M tokens past the restart depth, ending at `depth`.
const carrying = (depth, usd = 1.52) => [95_407 + usd / 0.2 * 1e6 - (depth - 95_407), depth];

test("a stage change adds the next stage's expected carry: the #675 session resets, and keeps going without a stage ahead", () => {
  const a = ahead({ depths: carrying(320_000) });
  close(a.carried, 1.52);
  close(a.expected, (320_000 - 95_407) * 17 * 0.2 / 1e6);
  assert.deepEqual([a.action, a.rule, a.nextTurns, a.nextTurnsSource], ["reset", "cost", 17, "fallback"]);
  assert.match(a.reason, /next stage/);
  const here = ahead({ depths: carrying(320_000), nextTurns: undefined, nextTurnsSource: undefined });
  assert.deepEqual([here.action, "expected" in here], ["continue", false]);
});

test("the reason says whether the carry so far or the look-ahead decided", () => {
  assert.equal(ahead({ depths: carrying(320_000, 2.2) }).reason, "carried cost reached the reset cost");
  assert.equal(ahead({ depths: carrying(320_000) }).reason, "carried cost plus the next stage's expected carry reaches the reset cost");
  assert.equal(ahead({ depths: [110_000] }).reason, "carried cost plus the next stage's expected carry stays under the reset cost");
});

test("a shallow session with a short stage ahead continues, and one below the restart depth expects no carry", () => {
  assert.equal(ahead({ depths: [110_000], nextTurns: 13 }).action, "continue");
  assert.deepEqual([ahead({ depths: [90_000] }).action, ahead({ depths: [90_000] }).expected], ["continue", 0]);
});

test("with a stage ahead an unpriced model still answers from the band, and the ceiling still wins", () => {
  const unpriced = ahead({ model: "claude-zephyr-9", depths: [OVER_BUDGET * W] });
  assert.deepEqual([unpriced.action, unpriced.rule, unpriced.expected], ["reset-at-boundary", "fallback", null]);
  assert.equal(ahead({ depths: [CEILING * W], restartDepth: 500_000 }).rule, "ceiling");
});

test("fallbackTurns: the dated figure per stage, and the pooled median for any other", () => {
  assert.deepEqual(["brainstorm", "planning", "execution", "branch-review", "on-device", "finish"].map(fallbackTurns), [41, 48, 17, 45, 24, 13]);
  assert.deepEqual(["fast-path", "toString", undefined].map(fallbackTurns), [35, 35, 35]);
  assert.ok(Object.isFrozen(FALLBACK_TURNS));
});
