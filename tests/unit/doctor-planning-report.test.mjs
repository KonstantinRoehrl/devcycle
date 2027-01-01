import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { readRunRecords, summarizeSession } from "../../src/measure/doctor-corpus.mjs";
import { buildJsonReport, renderReport } from "../../src/measure/doctor-report.mjs";
import { TASK_LINE_BOUND } from "../../src/plan/task-size-check.mjs";

const RUN = "0f1e2d3c4b5a6978";
const SESSION = "sess-planning-breakdown-1";
const TS = "2026-10-07T07:05:00Z";
const cost = (agentId, role, usd) => ({ kind: "agent-cost", runId: RUN, stage: "planning", agentType: "devcycle:implementer", agentId,
  model: "claude-sonnet-5-5", ...(role ? { role } : {}), inputTokens: 10, cacheWriteTokens: 100, cacheReadTokens: 1000, outputTokens: 20,
  usd, turns: 3, explicitModel: true, continuationOf: 0, ts: TS });
const depth = (agentId, tokens) => ({ kind: "agent-depth", runId: RUN, stage: "planning", agentId, agentType: "devcycle:implementer",
  model: "claude-sonnet-5-5", tokens, depth: "ok", ts: TS });
const PLAN_STATS = { kind: "plan-stats", runId: RUN, stage: "planning", specBytes: 10000, planBytes: 40000, fenceShare: 0.2, tasks: 4,
  waves: 2, strategy: "delegated", drafters: 1, subagentUsd: 0.0015, specReview: "pass", ts: TS };

function runsDir(lines) {
  const dir = makeTempDir("doctor-planning-report");
  mkdirSync(join(dir, "repo-00000000"), { recursive: true });
  writeFileSync(join(dir, "repo-00000000", `${RUN}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

const turn = { sessionId: SESSION, isSidechain: false, type: "assistant", timestamp: "2026-10-07T07:05:00.000Z",
  message: { model: "claude-opus-5", usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 100000 } } };
const ctx = { repo: "devcycle", today: "2026-10-07", scope: "every devcycle-tagged session" };
const BASE = [
  { kind: "run", runId: RUN, schemaVersion: 1, pluginVersion: "0.33.0", repoSlug: "repo-00000000", startedAt: "2026-10-07T07:00:00Z" },
  { kind: "session", runId: RUN, sessionHash: createHash("sha256").update(SESSION).digest("hex") },
  { kind: "stage", runId: RUN, stage: "planning", startedAt: "2026-10-07T07:00:00Z", endedAt: "2026-10-07T07:10:00Z", outcome: "complete" },
];

// The text report no longer prints the breakdown (#695): `--json` carries it under planning_breakdowns.
const summariesOf = (lines) => [summarizeSession(SESSION, [turn], readRunRecords(runsDir(lines)))];
const breakdownsOf = (lines) => buildJsonReport(summariesOf(lines)).planning_breakdowns;
const breakdownOf = (lines) => breakdownsOf(lines)[0].breakdown;
const legsLines = (lines) => renderReport(summariesOf(lines), ctx).split("\n").filter((l) => l.includes("Failing plan-check legs"));
const rubricRow = (breakdown, id) => breakdown.rubric.find((r) => r.id === id);

test("--json: the planning breakdown holds roles, the coordinator remainder and the P1-P12 rubric", () => {
  const rows = breakdownsOf([...BASE, PLAN_STATS, cost("a1", "drafter", 0.001), cost("a2", "checker", 0.0005), depth("a1", 90000), depth("a2", 60000)]);
  assert.equal(rows[0].runId, RUN);
  const b = rows[0].breakdown;
  assert.deepEqual([b.byRole.drafter, b.byRole.checker], [0.001, 0.0005]);
  assert.match(b.byRole.coordinator.toFixed(2), /^2\.\d\d$/);
  assert.deepEqual([rubricRow(b, "P1").bar, rubricRow(b, "P1").status], ["<= 2.0", "pass"]);
  assert.deepEqual([rubricRow(b, "P2").value, rubricRow(b, "P2").status], [null, "n/a"]);
  assert.equal(rubricRow(b, "P12").status, "pass");
  assert.equal(b.rubric.length, 12);
});

test("--json: no planning breakdown for a run without planning data", () => {
  assert.deepEqual(breakdownsOf([BASE[0], BASE[1], { ...BASE[2], stage: "execution" }]), []);
  assert.deepEqual(buildJsonReport([summarizeSession(SESSION, [turn])]).planning_breakdowns, []);
});

const gateFail = (legs) => ({ kind: "event", runId: RUN, stage: "planning", event: "gate-ran", result: "fail", legs, ts: TS });

test("--json: roles whose subagents ran with no cost row read unknown, not zero", () => {
  const { byRole } = breakdownOf([...BASE, { ...PLAN_STATS, subagentUsd: 0 }, depth("a1", 90000)]);
  assert.deepEqual([byRole.drafter, byRole.coordinator], [null, null]);
});

test("renderReport: the appendix carries one corpus-wide line of failing plan-check legs", () => {
  const rows = [...BASE, PLAN_STATS, gateFail("Drift,Blast"), gateFail("Drift")];
  assert.deepEqual(breakdownOf(rows).gateLegs, { Drift: 2, Blast: 1 });
  assert.deepEqual(legsLines(rows), ["- Failing plan-check legs, all runs: Drift 2, Blast 1."]);
});

test("renderReport: the legs line says none when no run has a failing leg", () => {
  assert.deepEqual(legsLines([...BASE, PLAN_STATS, cost("a1", "drafter", 0.001), depth("a1", 90000)]),
    ["- Failing plan-check legs, all runs: none."]);
});

test("--json: per-drafter turns with models, the source-print count and the tier-fit flag", () => {
  const measured = (agentId, role, model, turns) => ({ ...cost(agentId, role, 0.001), model, turns, sourcePrints: 2, reads: {} });
  const b = breakdownOf([...BASE, PLAN_STATS, measured("a1", "drafter", "claude-sonnet-5-5", 3), measured("a3", "drafter", "claude-opus-5", 3),
    measured("a2", "spike", "claude-opus-5", 1), depth("a1", 90000)]);
  assert.deepEqual(b.drafterTurns.map((d) => [d.turns, d.model]), [[3, "claude-sonnet-5-5"], [3, "claude-opus-5"]]);
  assert.equal(b.sourcePrints, 6);
  assert.deepEqual(b.tierFit, [{ role: "spike", agentId: "a2", model: "claude-opus-5" }]);
});

test("--json: a run recorded before reads shows no drafters, an unknown print count and no tier-fit flag", () => {
  const b = breakdownOf([...BASE, PLAN_STATS, cost("a2", "checker", 0.0005), depth("a2", 60000)]);
  assert.deepEqual([b.drafterTurns, b.sourcePrints, b.tierFit], [[], null, []]);
});

test("--json: the projection sets the estimate beside the actual with the signed error", () => {
  const b = breakdownOf([...BASE, { ...PLAN_STATS, estUsd: 3 }]);
  assert.deepEqual([b.projection.estUsd, b.projection.actualUsd.toFixed(2), b.projection.errorPct], [3, "2.50", 19.9]);
  assert.deepEqual([b.taskSizes, b.gateLegs], [[], {}]);
});

test("--json: a run with no recorded estimate has an unknown estimate and error", () => {
  const { projection } = breakdownOf([...BASE, PLAN_STATS]);
  assert.deepEqual([projection.estUsd, projection.actualUsd.toFixed(2), projection.errorPct], [null, "2.50", null]);
});

const sent = (taskId, estimatedLines, extra = {}) => ({ kind: "dispatch", runId: RUN, taskId, agentType: "devcycle:implementer", model: "claude-sonnet-5-5",
  modelSource: "policy", startedAt: TS, endedAt: TS, outcome: "complete", reviewRound: 0, retryIndex: 0, role: "implementer",
  ...(estimatedLines === null ? {} : { estimatedLines }), ...extra });
const landed = (taskId, lines) => ({ kind: "commit", runId: RUN, taskId, sha: "a".repeat(40), ...(lines === null ? {} : { lines }) });
const sizesOf = (rows) => breakdownOf([...BASE, PLAN_STATS, ...rows]).taskSizes;

test("--json: task sizes sets each task's estimate beside its commit once", () => {
  assert.deepEqual(sizesOf([sent("1", 320), sent("1", 320, { reviewRound: 1 }), sent("2", 640), sent("3", 280), landed("1", 610), landed("2", 700), landed("3", 300)]), [
    { taskId: "1", estimated: 320, actual: 610 }, { taskId: "2", estimated: 640, actual: 700 }, { taskId: "3", estimated: 280, actual: 300 },
  ]);
});

test("--json: the task size summary totals the pairs, counts those above the bound and lists those that grew past it", () => {
  const b = breakdownOf([...BASE, PLAN_STATS, sent("1", 320), sent("2", 640), sent("3", TASK_LINE_BOUND), sent("4", TASK_LINE_BOUND),
    landed("1", 610), landed("2", 700), landed("3", TASK_LINE_BOUND), landed("4", TASK_LINE_BOUND + 1)]);
  assert.deepEqual(b.taskSizeSummary, {
    bound: TASK_LINE_BOUND, estimated: 1960, actual: 2311, errorPct: -15.2, aboveBoundPlanned: 1, aboveBoundActual: 3,
    grownPastBound: [{ taskId: "1", estimated: 320, actual: 610 }, { taskId: "4", estimated: TASK_LINE_BOUND, actual: TASK_LINE_BOUND + 1 }],
  });
});

test("--json: the task size summary reads unknown, not zero, with no task to total", () => {
  assert.deepEqual(breakdownOf([...BASE, PLAN_STATS]).taskSizeSummary, {
    bound: TASK_LINE_BOUND, estimated: null, actual: null, errorPct: null, aboveBoundPlanned: null, aboveBoundActual: null,
    grownPastBound: [],
  });
});

test("--json: task sizes counts only a task with both figures, and is empty with none", () => {
  assert.deepEqual(sizesOf([sent("1", 100), sent("2", null), sent("3", 50), landed("1", 80), landed("2", 40), landed("3", null)]),
    [{ taskId: "1", estimated: 100, actual: 80 }]);
  assert.deepEqual(sizesOf([sent("1", null), landed("1", 40)]), []);
  assert.deepEqual(sizesOf([sent("1", 100), { ...landed("1", 40), runId: "ffffffffffffffff" }]), []);
});

test("--json: task sizes takes the figures recorded last, whichever session's summary is listed first", () => {
  const later = "sess-planning-breakdown-2";
  const session = { kind: "session", runId: RUN, sessionHash: createHash("sha256").update(later).digest("hex") };
  const records = readRunRecords(runsDir([...BASE, PLAN_STATS, sent("1", 100), landed("1", 80), session, sent("1", 300), landed("1", 310)]));
  const summaries = [summarizeSession(later, [{ ...turn, sessionId: later }], records), summarizeSession(SESSION, [turn], records)];
  assert.deepEqual(buildJsonReport(summaries).planning_breakdowns[0].breakdown.taskSizes, [{ taskId: "1", estimated: 300, actual: 310 }]);
});

test("--json: P5 reads the plan-stats row's coordinator depth as a percent against the 15% bar", () => {
  const row = rubricRow(breakdownOf([...BASE, { ...PLAN_STATS, coordinatorDepthPct: 17.1 }]), "P5");
  assert.deepEqual([row.measure, row.value, row.bar, row.status], ["coordinator depth at handoff", 17.1, "<= 15%", "fail"]);
});
