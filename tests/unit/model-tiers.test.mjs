import test from "node:test";
import assert from "node:assert/strict";
import { loadTable, parsePin, rank, resolveModel } from "../../scripts/model-tiers.mjs";

const table = loadTable();
const resolve = (value, orchestratorId = "claude-opus-5") => resolveModel({ value, orchestratorId, table });

test("a pin is one model id; everything else reads as unset", () => {
  assert.equal(parsePin("claude-opus-5"), "claude-opus-5");
  assert.equal(parsePin("  claude-opus-5 "), "claude-opus-5");
  for (const unset of [undefined, "", "auto", "  auto ", "${user_config.anyModel}"]) assert.equal(parsePin(unset), null, String(unset));
  for (const several of ["claude-haiku-4-5,claude-opus-5", "claude-opus-5,", " , ,", "claude-haiku-4-5 claude-opus-5", "claude-a\tclaude-b"])
    assert.equal(parsePin(several), null, several);
});

test("rank orders by family, not by version within a family", () => {
  assert.deepEqual(table.map((e) => e.family), ["haiku", "sonnet", "opus", "fable", "mythos"]);
  assert.ok(rank("claude-opus-1", table) > rank("claude-sonnet-9", table));
  assert.equal(rank("us.anthropic.claude-sonnet-5", table), rank("claude-sonnet-9", table));
  assert.equal(rank("some-other-model", table), null);
});

test("a pin at or below the orchestrator's tier is used verbatim, and one above it clamps to the orchestrator", () => {
  assert.deepEqual(resolve("claude-sonnet-5"), { model: "claude-sonnet-5", outcome: "model claude-sonnet-5 (pinned)" });
  assert.deepEqual(resolve("claude-opus-5", "claude-haiku-4-5"),
    { model: "claude-haiku-4-5", outcome: "model claude-haiku-4-5 (pinned, clamped from claude-opus-5)" });
});

test("an unset pin, or a pin or orchestrator the table cannot rank, resolves to no override and says why", () => {
  assert.deepEqual(resolve("auto"), { model: null, outcome: "model session (auto)" });
  assert.deepEqual(resolve("claude-haiku-4-5,claude-opus-5"), { model: null, outcome: "model session (auto)" });
  assert.deepEqual(resolve("some-unknown-model"), { model: null, outcome: "model session (ceiling: some-unknown-model unranked)" });
  assert.deepEqual(resolve("claude-sonnet-5", "some-unknown-session"), { model: null, outcome: "model session (ceiling: some-unknown-session unranked)" });
});
