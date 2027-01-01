// A subagent's turns carry no command tag, so without a run record they are booked to the stage the
// main thread was in when it dispatched that subagent (#684).
import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { summarizeSession } from "../../src/measure/doctor-corpus.mjs";
import { renderReport } from "../../src/measure/doctor-report.mjs";

const SESSION = "sess-subagent-stage-1";
const usage = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20 };
const at = (minute) => `2026-12-01T10:${String(minute).padStart(2, "0")}:00.000Z`;
const main = (minute, over = {}) => ({ sessionId: SESSION, isSidechain: false, type: "assistant", timestamp: at(minute),
  message: { model: "claude-opus-5", usage, content: [] }, ...over });
const dispatching = (minute, toolUseId, over = {}) => main(minute, {
  message: { model: "claude-opus-5", usage, content: [{ type: "tool_use", id: toolUseId, name: "Agent", input: {} }] }, ...over });
const result = (minute, toolUseId, agentId) => ({ sessionId: SESSION, isSidechain: false, type: "user", timestamp: at(minute),
  toolUseResult: { agentId }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content: "started" }] } });
const sub = (minute, agentId, over = {}) => ({ sessionId: SESSION, isSidechain: true, agentId, type: "assistant", timestamp: at(minute),
  message: { model: "claude-opus-5", usage, content: [] }, ...over });
const stagesOf = (records, runRecords) => summarizeSession(SESSION, records, runRecords).turnsByStage;

test("an untagged subagent is booked to the command that dispatched it", () => {
  assert.deepEqual(stagesOf([
    dispatching(0, "toolu_1", { attributionSkill: "devcycle:review" }), result(1, "toolu_1", "a1"), sub(2, "a1"), sub(3, "a1"),
  ]), { "devcycle:review": { main: 1, subagent: 2 } });
});

test("a subagent keeps the stage at its dispatch when the main thread moves on", () => {
  assert.deepEqual(stagesOf([
    dispatching(0, "toolu_1", { attributionSkill: "devcycle:review" }), result(1, "toolu_1", "a1"),
    main(2, { attributionSkill: "devcycle:learn" }), sub(3, "a1"),
  ]), { "devcycle:review": { main: 1, subagent: 1 }, "devcycle:learn": { main: 1, subagent: 0 } });
});

test("a subagent with no matching dispatch stays unattributed", () => {
  assert.deepEqual(stagesOf([
    dispatching(0, "toolu_1", { attributionSkill: "devcycle:review" }), result(1, "toolu_1", "a1"), sub(2, "a2"),
  ]), { "devcycle:review": { main: 1, subagent: 0 }, unattributed: { main: 0, subagent: 1 } });
});

test("a subagent's own tag wins from the turn it appears on", () => {
  assert.deepEqual(stagesOf([
    dispatching(0, "toolu_1", { attributionSkill: "devcycle:review" }), result(1, "toolu_1", "a1"),
    sub(2, "a1"), sub(3, "a1", { attributionSkill: "graphify" }), sub(4, "a1"),
  ]), { "devcycle:review": { main: 1, subagent: 1 }, graphify: { main: 0, subagent: 2 } });
});

test("a session with recorded stages keeps them", () => {
  const record = { runId: "0123456789abcdef", dispatches: [], verdicts: [], events: [],
    stages: [{ stage: "execution", startedAt: at(0), endedAt: at(30), outcome: "complete" }] };
  assert.deepEqual(stagesOf([
    dispatching(0, "toolu_1", { attributionSkill: "devcycle:review" }), result(1, "toolu_1", "a1"), sub(2, "a1"),
  ], new Map([[createHash("sha256").update(SESSION).digest("hex"), record]])), { execution: { main: 1, subagent: 1 } });
});

test("the report says that stage totals are not comparable with older reports", () => {
  const summary = summarizeSession(SESSION, [main(0, { attributionSkill: "devcycle:review" })]);
  const report = renderReport([summary], { repo: "devcycle", today: "2026-12-30", scope: "every devcycle-tagged session" });
  assert.match(report, /stage totals are not comparable with reports from before that change/);
});
