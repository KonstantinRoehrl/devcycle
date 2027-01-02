// A `message.usage` block whose token counts doctor cannot price as it expects gives one warning in the report and the same
// facts in --json, so a renamed field never reads as a cheap session (#603).
import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { usageFieldGaps } from "../../src/core/pure/pricing.mjs";
import { summarizeSession } from "../../src/measure/doctor-corpus.mjs";
import { buildJsonReport, renderReport } from "../../src/measure/doctor-report.mjs";

const FULL = { input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4,
  cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 2 },
  output_tokens_details: { thinking_tokens: 1 }, iterations: [{ type: "advisor_message", input_tokens: 9 }], service_tier: "standard" };
const without = (key) => { const { [key]: _, ...rest } = FULL; return rest; };
const entry = (usage, over = {}) => ({ type: "assistant", sessionId: "s-1", timestamp: "2026-12-01T10:00:00.000Z", version: "2.1.400",
  message: { id: `m-${Math.random()}`, model: "claude-opus-5-5", usage, content: [] }, ...over });
const report = (...records) => {
  const sessions = [summarizeSession("s-1", records)];
  return { text: renderReport(sessions, { repo: "r", today: "2026-12-02", scope: "s" }), gaps: buildJsonReport(sessions).usage_field_gaps };
};
const LINE = /^- TOKEN FIELDS: .*$/m;

test("usageFieldGaps: a full block has no gap, whatever it nests in iterations and output_tokens_details", () => {
  assert.deepEqual(usageFieldGaps(FULL), { missing: [], unknown: [] });
});

test("usageFieldGaps names each missing count, and takes the cache split for the flat cache-write count", () => {
  for (const key of ["input_tokens", "cache_read_input_tokens", "output_tokens"]) assert.deepEqual(usageFieldGaps(without(key)).missing, [key]);
  assert.deepEqual(usageFieldGaps(without("cache_creation_input_tokens")).missing, []);
  assert.deepEqual(usageFieldGaps({ input_tokens: 1, cache_read_input_tokens: 3, output_tokens: 4 }).missing, ["cache_creation_input_tokens"]);
});

test("usageFieldGaps names a token count it does not know, at the top level and inside cache_creation", () => {
  assert.deepEqual(usageFieldGaps({ ...FULL, audio_tokens: 7, service_tier: "x", cache_creation: { ...FULL.cache_creation, ephemeral_24h_input_tokens: 5 } }).unknown,
    ["audio_tokens", "cache_creation.ephemeral_24h_input_tokens"]);
});

test("the report warns once, naming fields, entry types, the number of entries and the Claude Code versions", () => {
  const { text, gaps } = report(entry(FULL), entry(without("output_tokens")), entry({ ...FULL, audio_tokens: 7 }, { version: "2.1.399" }), entry(FULL, { type: "reply" }));
  assert.equal(text.match(LINE)?.[0], "- TOKEN FIELDS: 3 entries written by Claude Code 2.1.399, 2.1.400 do not hold the token counts doctor prices — " +
    "missing: output_tokens; unknown: audio_tokens; on entry type: reply. The cost shown may be too low.");
  assert.deepEqual(gaps, { entries: 3, missing: { output_tokens: 1 }, unknown: { audio_tokens: 1 }, entryTypes: { reply: 1 }, versions: ["2.1.399", "2.1.400"] });
});

test("no warning for complete blocks, synthetic entries, or usage outside message.usage", () => {
  const { text, gaps } = report(entry(FULL), entry({ input_tokens: 0 }, { message: { model: "<synthetic>", usage: { input_tokens: 0 } } }),
    { type: "attachment", timestamp: "2026-12-01T10:00:00.000Z", usage: { totalTokens: 5 } },
    { type: "user", timestamp: "2026-12-01T10:00:00.000Z", message: { role: "user", content: "x" }, toolUseResult: { usage: { input_tokens: 1 } } });
  assert.doesNotMatch(text, LINE);
  assert.deepEqual(gaps, { entries: 0, missing: {}, unknown: {}, entryTypes: {}, versions: [] });
});

test("a report with the warning never says that no caveats apply", () => {
  const textOf = (usage) => renderReport([{ ...summarizeSession("s-1", [entry(usage)]), attributionSource: "record" }], { repo: "r", today: "2026-12-02", scope: "s" });
  assert.match(textOf(FULL), /No caveats apply/);
  assert.doesNotMatch(textOf({ ...FULL, audio_tokens: 7 }), /No caveats apply/);
});
