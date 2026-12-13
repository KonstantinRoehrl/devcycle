// scripts/advisor-cost-text.mjs: every rendering of an advisor cost, measured, partial or unknown.
import test from "node:test";
import assert from "node:assert/strict";
import { advisorBandSegment, advisorCostText } from "../../scripts/advisor-cost-text.mjs";

test("a fully measured cost prints as dollars in every form, a real zero included", () => {
  for (const form of ["run", "session", "band"]) {
    assert.equal(advisorCostText({ costUsd: 4.2711, unmeasured: 0 }, form), "$4.27");
    assert.equal(advisorCostText({ costUsd: 0, unmeasured: 0 }, form), "$0.00");
  }
  assert.equal(advisorCostText({ costUsd: 4.27, unmeasured: 0 }), "$4.27", "run is the default form");
});

test("a partly measured cost is a floor, worded per form", () => {
  assert.equal(advisorCostText({ costUsd: 4.27, unmeasured: 1 }, "run"), "at least $4.27 (1 session unmeasured)");
  assert.equal(advisorCostText({ costUsd: 4.27, unmeasured: 2 }, "run"), "at least $4.27 (2 sessions unmeasured)");
  assert.equal(advisorCostText({ costUsd: 4.27, unmeasured: 1 }, "session"), "at least $4.27");
  assert.equal(advisorCostText({ costUsd: 4.27, unmeasured: 1 }, "band"), "≥ $4.27");
});

test("nothing measured reads cost unknown, never $0.00", () => {
  for (const form of ["run", "session", "band"]) {
    assert.equal(advisorCostText({ costUsd: null, unmeasured: 1 }, form), "cost unknown");
    assert.equal(advisorCostText({ costUsd: 0, unmeasured: 3 }, form), "cost unknown");
    assert.equal(advisorCostText({ costUsd: null, unmeasured: 0 }, form), "cost unknown");
  }
});

test("the band segment names the alias, the count and the short cost", () => {
  assert.equal(advisorBandSegment({ alias: "opus", calls: 22, costUsd: 9.8, unmeasured: 0, countUnknown: false }), "advisor opus 22× $9.80");
  assert.equal(advisorBandSegment({ alias: "opus", calls: 9, costUsd: 4.27, unmeasured: 1, countUnknown: false }), "advisor opus 9× ≥ $4.27");
  assert.equal(advisorBandSegment({ alias: "opus", calls: 3, costUsd: null, unmeasured: 1, countUnknown: true }), "advisor opus ≥3× cost unknown");
});

test("a total whose alias no drive row named keeps its figures, without the alias word", () => {
  assert.equal(advisorBandSegment({ calls: 2, costUsd: 0.5, unmeasured: 0, countUnknown: false }), "advisor 2× $0.50");
});

test("the module imports nothing, so the hooks module may import it", async () => {
  const { readFileSync } = await import("node:fs");
  const text = readFileSync(new URL("../../scripts/advisor-cost-text.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(text, /^\s*import\s/m);
  assert.doesNotMatch(text, /\brequire\(|\bprocess\./);
});
