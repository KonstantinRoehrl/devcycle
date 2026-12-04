import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as bands from "../../scripts/depth-bands.mjs";
import * as probe from "../../scripts/depth-probe.mjs";

const usage = (input, creation, read) =>
  ({ input_tokens: input, cache_creation_input_tokens: creation, cache_read_input_tokens: read, output_tokens: 7 });

test("contextDepth sums input, cache creation and cache reads, never output", () => {
  assert.equal(bands.contextDepth(usage(10, 200, 3000)), 3210);
});

test("contextDepth reads a step with no usage block as no depth, not as zero", () => {
  assert.equal(bands.contextDepth(null), null);
  assert.equal(bands.contextDepth(undefined), null);
});

test("budgetBand: over budget from 15% of the window, hard stop from 20%", () => {
  assert.equal(bands.OVER_BUDGET, 0.15);
  assert.equal(bands.HARD_STOP, 0.2);
  assert.equal(bands.budgetBand(29_999, 200_000), "ok");
  assert.equal(bands.budgetBand(30_000, 200_000), "over-budget");
  assert.equal(bands.budgetBand(40_000, 200_000), "hard-stop");
});

test("windowFor: a priced, a provisional, an assumed and an unknowable window", () => {
  assert.deepEqual(bands.windowFor("claude-haiku-4-5-20251001"), { window: 200_000 });
  assert.deepEqual(bands.windowFor("claude-haiku-5-5"), { window: 1_000_000 });
  assert.deepEqual(bands.windowFor("claude-haiku-4-5"), { window: 200_000, windowProvisionalAs: "claude-haiku-4-5-20251001" });
  assert.deepEqual(bands.windowFor("claude-mythos-9"), { window: bands.ASSUMED_WINDOW, windowAssumed: true });
  assert.equal(bands.windowFor("claude-sonnet-4-5-20250929"), null);
});

test("canonicalModelId strips the host wrappers and is the one owner plan-strategy prices through", () => {
  assert.equal(typeof bands.canonicalModelId, "function");
  assert.equal(bands.canonicalModelId("claude-sonnet-5-5[1m]"), "claude-sonnet-5-5");
  assert.equal(bands.canonicalModelId("eu.anthropic.claude-sonnet-5-5-v1:0"), "claude-sonnet-5-5");
  assert.equal(bands.canonicalModelId("claude-sonnet-5-5@20250101"), "claude-sonnet-5-5");
  assert.equal(bands.canonicalModelId("claude-3-5-sonnet-20241022"), "claude-sonnet-3-5-20241022");
  assert.equal(bands.canonicalModelId("claude-sonnet-5-5"), "claude-sonnet-5-5");
});

test("the stage budget's two counters", () => {
  assert.equal(bands.STAGE_TOOL_CALLS, 30);
  assert.equal(bands.STAGE_FILES_READ, 15);
});

test("depth-probe re-exports the leaf's own bindings, so every existing caller runs one implementation", () => {
  for (const name of ["contextDepth", "budgetBand", "windowFor", "ASSUMED_WINDOW", "SYNTHETIC_MODEL"]) assert.equal(probe[name], bands[name], name);
});

test("depth-bands imports pricing.mjs and nothing else — the hooks module, which has no Node, loads it", () => {
  const src = readFileSync(new URL("../../scripts/depth-bands.mjs", import.meta.url), "utf8");
  assert.deepEqual([...src.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1]), ["./pricing.mjs"]);
});

test("resolveWindow: a platform window wins over the pricing table, whatever the model", () => {
  assert.deepEqual(bands.resolveWindow({ platformWindow: 200_000, model: "claude-opus-5-5" }), { window: 200_000, windowSource: "platform" });
  assert.deepEqual(bands.resolveWindow({ platformWindow: 1_000_000, model: null }), { window: 1_000_000, windowSource: "platform" });
});

test("resolveWindow: without a usable platform window it falls back to the pricing table", () => {
  assert.deepEqual(bands.resolveWindow({ platformWindow: null, model: "claude-haiku-4-5-20251001" }), { window: 200_000, windowSource: "pricing" });
  assert.deepEqual(bands.resolveWindow({ platformWindow: null, model: "claude-haiku-4-5" }), { window: 200_000, windowSource: "pricing" });
  assert.deepEqual(bands.resolveWindow({ platformWindow: null, model: "claude-mythos-9" }), { window: bands.ASSUMED_WINDOW, windowSource: "assumed" });
  for (const bad of [0, -5, 1.5, "200000", undefined])
    assert.deepEqual(bands.resolveWindow({ platformWindow: bad, model: "claude-haiku-4-5-20251001" }), { window: 200_000, windowSource: "pricing" }, String(bad));
});

test("resolveWindow: an unknown window is null, never the assumed 1M", () => {
  for (const model of [null, undefined, "", "unknown", "inherit"])
    assert.equal(bands.resolveWindow({ platformWindow: null, model }), null, String(model));
  assert.equal(bands.resolveWindow({ platformWindow: null, model: "claude-sonnet-4-5-20250929" }), null);
});

test("WINDOW_SOURCES is the set resolveWindow answers from and both run-record rows admit", () => {
  const schema = JSON.parse(readFileSync(new URL("../fixtures/run-record.schema.json", import.meta.url), "utf8"));
  const answered = [{ platformWindow: 200_000 }, { model: "claude-haiku-4-5" }, { model: "claude-mythos-9" }]
    .map((input) => bands.resolveWindow(input).windowSource);
  assert.deepEqual([...bands.WINDOW_SOURCES], answered);
  for (const title of ["agent-depth", "agent-trace"]) {
    const admitted = schema.oneOf.find((b) => b.title === title).properties.windowSource.enum.filter((v) => v !== null);
    assert.deepEqual(admitted, [...bands.WINDOW_SOURCES], title);
  }
});

test("wholePercent renders a band the way every reader prints it", () => {
  assert.equal(bands.wholePercent(bands.OVER_BUDGET), Math.round(bands.OVER_BUDGET * 100));
  assert.equal(bands.wholePercent(bands.HARD_STOP), Math.round(bands.HARD_STOP * 100));
  assert.equal(bands.wholePercent(0.1234), 12);
  assert.equal(bands.wholePercent(0.165), 17);
});
