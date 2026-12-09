import test from "node:test";
import assert from "node:assert/strict";
import { ADVISOR_CAP_REASON, CONSULTATION_LINE, advisorBlocks, advisorCapDetail, advisorEndPart, advisorUseOfRun, consultationLine, countsTowardCap, createAdvisorTally } from "../../scripts/advisor-use.mjs";
import { costUSD } from "../../scripts/pricing.mjs";

// The shapes the 2026-12-04 probe transcripts hold: one consultation as two assistant entries of one message.
const ITER = { type: "advisor_message", model: "claude-opus-5-5", input_tokens: 22708, output_tokens: 296, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const OWN = { type: "message", input_tokens: 2, output_tokens: 79, cache_read_input_tokens: 6964, cache_creation_input_tokens: 0 };
const use = (id) => ({ type: "server_tool_use", id, name: "advisor", input: {} });
const result = (id, content = { type: "advisor_redacted_result", encrypted_content: "x" }) => ({ type: "advisor_tool_result", tool_use_id: id, content });
const assistant = (content, { id = "msg_1", iterations, parent = null, model = "claude-sonnet-5-5" } = {}) =>
  ({ type: "assistant", parent_tool_use_id: parent, message: { id, model, content, usage: { input_tokens: 1, ...(iterations ? { iterations } : {}) } } });

test("advisorBlocks opens on an advisor server_tool_use and closes on its result, naming the outcome", () => {
  assert.deepEqual(advisorBlocks(assistant([use("s1")])), { opens: ["s1"], closes: [] });
  assert.deepEqual(advisorBlocks(assistant([result("s1")])), { opens: [], closes: [{ id: "s1", outcome: "reviewed" }] });
  assert.deepEqual(advisorBlocks(assistant([result("s2", { type: "advisor_result", text: "t" })])).closes, [{ id: "s2", outcome: "reviewed" }]);
  assert.deepEqual(advisorBlocks(assistant([result("s3", { type: "advisor_tool_result_error", error_code: "overloaded" })])).closes,
    [{ id: "s3", outcome: "unavailable (overloaded)" }]);
  assert.deepEqual(advisorBlocks(assistant([result("s4", { type: "advisor_tool_result_error" })])).closes, [{ id: "s4", outcome: "unavailable (unknown)" }]);
  assert.deepEqual(advisorBlocks(assistant([result("s5", { type: "advisor_future_result" })])).closes, [{ id: "s5", outcome: "reviewed" }], "forward-compatible");
  assert.deepEqual(advisorBlocks(assistant([{ type: "server_tool_use", id: "w", name: "web_search" }, { type: "tool_use", id: "t", name: "Bash" }])), { opens: [], closes: [] });
  for (const odd of [null, {}, { type: "result" }, { type: "assistant" }, { type: "assistant", message: { content: "text" } }])
    assert.deepEqual(advisorBlocks(odd), { opens: [], closes: [] });
  assert.equal(countsTowardCap("reviewed"), true);
  assert.equal(countsTowardCap("unknown"), true);
  assert.equal(countsTowardCap("unavailable (overloaded)"), false);
});

test("a tally pairs blocks across events, prices iterations once per message id, and counts subagent and errored calls apart", () => {
  const tally = createAdvisorTally({ alias: "opus" });
  assert.deepEqual(tally.see(assistant([use("s1")], { iterations: [OWN, ITER] })), []);
  assert.deepEqual(tally.see(assistant([result("s1")], { iterations: [OWN, ITER] })), [{ ordinal: 1, outcome: "reviewed", subagent: false }]);
  assert.deepEqual(tally.see(assistant([use("s2")], { id: "msg_2", parent: "toolu_9" })), []);
  assert.deepEqual(tally.see(assistant([result("s2", { type: "advisor_tool_result_error", error_code: "overloaded" })], { id: "msg_2", parent: "toolu_9" })),
    [{ ordinal: 2, outcome: "unavailable (overloaded)", subagent: true }]);
  assert.deepEqual(tally.see(assistant([use("s3")], { id: "msg_3" })), []);
  const end = tally.end({ type: "result", modelUsage: { "claude-opus-5-5": {} } });
  assert.deepEqual(end, { alias: "opus", calls: 2, costUsd: costUSD(ITER, ITER.model), countUnknown: false, unclosed: [{ ordinal: 3, subagent: false }] },
    "one priced iteration though two entries repeat it; the errored call is not counted; the open one is");
});

test("advisor_message iterations count with no blocks, and modelUsage alone marks the count unknown", () => {
  const blockless = createAdvisorTally({ alias: "opus" });
  blockless.see(assistant([{ type: "text", text: "hi" }], { iterations: [OWN, ITER, OWN, ITER] }));
  assert.equal(blockless.end(null).calls, 2);
  const unseen = createAdvisorTally({ alias: "opus" });
  unseen.see(assistant([{ type: "text", text: "hi" }]));
  assert.deepEqual(unseen.end({ type: "result", modelUsage: { "claude-sonnet-5-5": {}, "claude-opus-5-5": {} } }),
    { alias: "opus", calls: null, costUsd: null, countUnknown: true, unclosed: [] });
  const ranOnIt = createAdvisorTally({ alias: "opus" });
  ranOnIt.see(assistant([{ type: "text", text: "hi" }], { model: "claude-opus-5-5" }));
  assert.deepEqual(ranOnIt.end({ type: "result", modelUsage: { "claude-opus-5-5": {} } }),
    { alias: "opus", calls: 0, costUsd: 0, countUnknown: false, unclosed: [] }, "a model the session ran on is not the advisor");
});

test("advisorUseOfRun sums a run's advisor rows, and an uncountable session makes the run's use unbounded", () => {
  const drive = (fields) => ({ kind: "drive", sessionHash: "h", ...fields });
  assert.deepEqual(advisorUseOfRun([{ kind: "run" }, drive({})]), { passed: false, calls: 0, costUsd: 0, countUnknown: false, used: 0 });
  assert.deepEqual(advisorUseOfRun([drive({ advisorCalls: 2, advisorCostUsd: 0.25 }), drive({ advisorCalls: 0, advisorCostUsd: 0 }), { kind: "dispatch", advisorCalls: 9 }]),
    { passed: true, calls: 2, costUsd: 0.25, countUnknown: false, used: 2 });
  assert.deepEqual(advisorUseOfRun([drive({ advisorCalls: 1, advisorCostUsd: 0.1 }), drive({ advisorCountUnknown: true })]),
    { passed: true, calls: 1, costUsd: 0.1, countUnknown: true, used: Infinity });
});

test("the consultation and session-end lines", () => {
  const line = consultationLine({ session: 3, alias: "opus", ordinal: 2, outcome: "reviewed", task: "4" });
  assert.equal(line, "session 3 · advisor opus consulted (2) · reviewed · task=4");
  assert.equal(consultationLine({ session: 1, alias: "opus", ordinal: 1, outcome: "unavailable (overloaded)", subagent: true }),
    "session 1 · advisor opus consulted (1) · unavailable (overloaded) · subagent");
  assert.match(line, CONSULTATION_LINE);
  assert.doesNotMatch("session 3 · 12 tool calls · task=4 event=committed outcome=ok", CONSULTATION_LINE);
  assert.equal(advisorEndPart({ alias: "opus", calls: 3, costUsd: 0.414, countUnknown: false }), "; advisor opus: 3 consultations, $0.41");
  assert.equal(advisorEndPart({ alias: "opus", calls: 1, costUsd: 0, countUnknown: false }), "; advisor opus: 1 consultation, $0.00");
  assert.equal(advisorEndPart({ alias: "opus", calls: null, costUsd: null, countUnknown: true }), "; advisor opus: used, count unknown");
  assert.equal(advisorEndPart({ alias: "opus", calls: 0, costUsd: 0, countUnknown: false }), "; advisor opus: not consulted");
});

test("the advisor-cap stop's reason and detail", () => {
  assert.equal(ADVISOR_CAP_REASON, "advisor-cap");
  assert.equal(advisorCapDetail({ cap: 5, use: { calls: 6, costUsd: 0.734, countUnknown: false } }),
    "advisor cap of 5 reached after at least 6 consultations ($0.73)");
  assert.equal(advisorCapDetail({ cap: 5, use: { calls: 1, costUsd: 0.1, countUnknown: true } }),
    "advisor cap of 5 reached: a session used the advisor and its consultations could not be counted (at least 1 counted, $0.10)");
});
