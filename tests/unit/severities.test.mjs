// src/core/pure/severities.mjs: the scale of a finding and how two of its values compare.
import test from "node:test";
import assert from "node:assert/strict";
import { blocks, severityRank } from "../../src/core/pure/severities.mjs";

test("a severity ranks by its place on the scale, and an unknown one after every known one", () => {
  assert.deepEqual(["low", "nonsense", "critical", "medium", "high"].sort((a, b) => severityRank(a) - severityRank(b)),
    ["critical", "high", "medium", "low", "nonsense"]);
});

test("what ranks above medium blocks", () => {
  assert.deepEqual(["critical", "high", "medium", "low"].filter(blocks), ["critical", "high"]);
});
