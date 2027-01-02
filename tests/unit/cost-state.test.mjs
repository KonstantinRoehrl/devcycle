// The one reader of the running cost total Claude Code writes into a session's transcript (#688).
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { costStateOf, lastCostStateIn } from "../../src/core/claude/cost-state.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";

const ENTRY = { type: "cost-state", sessionId: "s-1", totalCostUSD: 1.5, hasUnknownModelCost: false };
const without = (key) => { const { [key]: _, ...rest } = ENTRY; return rest; };
const fileOf = (...records) => {
  const file = join(makeTempDir("cost-state"), "s-1.jsonl");
  writeFileSync(file, records.map((r) => (typeof r === "string" ? r : JSON.stringify(r)) + "\n").join(""));
  return file;
};

test("a cost-state entry gives its total and whether Claude Code called it incomplete", () => {
  assert.deepEqual(costStateOf(ENTRY), { totalUSD: 1.5, incomplete: false, badFields: [] });
  assert.deepEqual(costStateOf({ ...ENTRY, totalCostUSD: 0, hasUnknownModelCost: true }), { totalUSD: 0, incomplete: true, badFields: [] });
});

test("any other record is no cost-state entry", () => {
  for (const record of [{ type: "assistant", totalCostUSD: 1 }, {}, null, undefined]) assert.equal(costStateOf(record), null);
});

test("a missing or changed field is named and never read as zero", () => {
  for (const total of [undefined, null, "1.5", -1, NaN])
    assert.deepEqual(costStateOf({ ...ENTRY, totalCostUSD: total }), { totalUSD: null, incomplete: false, badFields: ["totalCostUSD"] }, String(total));
  assert.deepEqual(costStateOf(without("hasUnknownModelCost")), { totalUSD: 1.5, incomplete: null, badFields: ["hasUnknownModelCost"] });
  assert.deepEqual(costStateOf({ type: "cost-state" }).badFields, ["totalCostUSD", "hasUnknownModelCost"]);
});

test("a transcript's last entry counts, past torn lines and other records", () => {
  const file = fileOf(ENTRY, { type: "user", text: "cost-state" }, { ...ENTRY, totalCostUSD: 4 }, '{"type":"cost-state","totalCo');
  assert.equal(lastCostStateIn(file).totalUSD, 4);
});

test("a last entry without a readable total never brings back an earlier total", () => {
  const file = fileOf(ENTRY, without("totalCostUSD"));
  assert.deepEqual(lastCostStateIn(file), { totalUSD: null, incomplete: false, badFields: ["totalCostUSD"] });
});

test("a transcript without an entry, or no transcript, has none", () => {
  assert.equal(lastCostStateIn(fileOf({ type: "user" })), null);
  assert.equal(lastCostStateIn(join(makeTempDir("cost-state"), "absent.jsonl")), null);
});
