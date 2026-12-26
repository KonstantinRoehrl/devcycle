import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { readRunRecords, summarizeSession, renderReport } from "../../scripts/doctor.mjs";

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

function planningSection(report) {
  const lines = report.split("\n");
  const start = lines.indexOf("### Planning breakdown (observed)");
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && /^#{2,3} /.test(l));
  return lines.slice(start, end).join("\n");
}

test("renderReport: the planning breakdown tables roles, the coordinator remainder and the P1-P12 rubric", () => {
  const dir = runsDir([...BASE, PLAN_STATS, cost("a1", "drafter", 0.001), cost("a2", "checker", 0.0005), depth("a1", 90000), depth("a2", 60000)]);
  const section = planningSection(renderReport([summarizeSession(SESSION, [turn], readRunRecords(dir))], ctx));
  assert.ok(section, "the planning breakdown section is rendered");
  assert.match(section, /Run 0f1e2d3c/);
  assert.match(section, /\| Role \| Cost \(observed\) \|/);
  assert.match(section, /\| drafter \| \$0\.0010 \|/);
  assert.match(section, /\| checker \| \$0\.0005 \|/);
  assert.match(section, /\| coordinator \| \$2\.\d\d \|/);
  assert.match(section, /\| P1 \| planning \$ \/ task \| [\d.]+ \| <= 2\.0 \| pass \|/);
  assert.match(section, /\| P2 \| .* \| — \| <= 1\.0 \| n\/a \|/);
  assert.match(section, /\| P12 \| .* \| pass \|/);
  assert.equal((section.match(/^\| P\d+ \|/gm) ?? []).length, 12);
});

test("renderReport: no planning breakdown for a run without planning data", () => {
  const noPlanning = runsDir([BASE[0], BASE[1], { ...BASE[2], stage: "execution" }]);
  assert.equal(planningSection(renderReport([summarizeSession(SESSION, [turn], readRunRecords(noPlanning))], ctx)), null);
  assert.equal(planningSection(renderReport([summarizeSession(SESSION, [turn])], ctx)), null);
});

const gateFail = (legs) => ({ kind: "event", runId: RUN, stage: "planning", event: "gate-ran", result: "fail", legs, ts: TS });

test("renderReport: roles whose subagents ran with no cost row read unknown, not $0.0000", () => {
  const dir = runsDir([...BASE, { ...PLAN_STATS, subagentUsd: 0 }, depth("a1", 90000)]);
  const section = planningSection(renderReport([summarizeSession(SESSION, [turn], readRunRecords(dir))], ctx));
  assert.match(section, /\| drafter \| unknown \|/);
  assert.match(section, /\| coordinator \| unknown \|/);
  assert.doesNotMatch(section, /\$0\.0000/);
});

test("renderReport: the section ends with one corpus-wide line of failing plan-check legs", () => {
  const dir = runsDir([...BASE, PLAN_STATS, gateFail("Drift,Blast"), gateFail("Drift")]);
  const section = planningSection(renderReport([summarizeSession(SESSION, [turn], readRunRecords(dir))], ctx));
  assert.match(section, /Failing plan-check legs: Drift 2, Blast 1\./);
  assert.match(section, /^Failing plan-check legs, all runs: Drift 2, Blast 1\.$/m);
  assert.equal((section.match(/all runs/g) ?? []).length, 1);
});

test("renderReport: no corpus legs line when no run has a failing leg", () => {
  const dir = runsDir([...BASE, PLAN_STATS, cost("a1", "drafter", 0.001), depth("a1", 90000)]);
  const section = planningSection(renderReport([summarizeSession(SESSION, [turn], readRunRecords(dir))], ctx));
  assert.match(section, /Failing plan-check legs: none\./);
  assert.doesNotMatch(section, /all runs/);
});

test("renderReport: per-drafter turns with models, the source-print count and the tier-fit flag follow the sensor gaps", () => {
  const measured = (agentId, role, model, turns) => ({ ...cost(agentId, role, 0.001), model, turns, sourcePrints: 2, reads: {} });
  const dir = runsDir([...BASE, PLAN_STATS, measured("a1", "drafter", "claude-sonnet-5-5", 3), measured("a3", "drafter", "claude-opus-5", 3),
    measured("a2", "checker", "claude-opus-5", 1), depth("a1", 90000)]);
  const section = planningSection(renderReport([summarizeSession(SESSION, [turn], readRunRecords(dir))], ctx));
  assert.match(section, /^Sensor gaps: .*\.\ndrafters: 2 · turns 3 \(claude-sonnet-5-5\), 3 \(claude-opus-5\)\nsource prints: 6\ntier-fit: checker a2 ran claude-opus-5, fast tier expected\n/m);
});

test("renderReport: a run recorded before reads shows no drafters, an unknown print count and tier-fit ok", () => {
  const dir = runsDir([...BASE, PLAN_STATS, cost("a2", "checker", 0.0005), depth("a2", 60000)]);
  const section = planningSection(renderReport([summarizeSession(SESSION, [turn], readRunRecords(dir))], ctx));
  assert.match(section, /^drafters: 0\nsource prints: —\ntier-fit: ok$/m);
});

test("renderReport: the projection line follows the failing legs line, setting the estimate beside the actual with the signed error", () => {
  const dir = runsDir([...BASE, { ...PLAN_STATS, estUsd: 3 }]);
  const section = planningSection(renderReport([summarizeSession(SESSION, [turn], readRunRecords(dir))], ctx));
  assert.match(section, /^Failing plan-check legs: none\.\nprojection: est \$3\.00 · actual \$2\.50 · error \+19\.9%\ntask sizes: unknown\nPlan defects: /m);
});

test("renderReport: a run with no recorded estimate prints the projection line with unknown estimate and error", () => {
  const dir = runsDir([...BASE, PLAN_STATS]);
  const section = planningSection(renderReport([summarizeSession(SESSION, [turn], readRunRecords(dir))], ctx));
  assert.match(section, /^projection: est unknown · actual \$2\.50 · error unknown$/m);
});

const sent = (taskId, estimatedLines, extra = {}) => ({ kind: "dispatch", runId: RUN, taskId, agentType: "devcycle:implementer", model: "claude-sonnet-5-5",
  modelSource: "policy", startedAt: TS, endedAt: TS, outcome: "complete", reviewRound: 0, retryIndex: 0, role: "implementer",
  ...(estimatedLines === null ? {} : { estimatedLines }), ...extra });
const landed = (taskId, lines) => ({ kind: "commit", runId: RUN, taskId, sha: "a".repeat(40), ...(lines === null ? {} : { lines }) });
const sizeLines = (rows) => {
  const section = planningSection(renderReport([summarizeSession(SESSION, [turn], readRunRecords(runsDir([...BASE, PLAN_STATS, ...rows])))], ctx));
  return section.split("\n").filter((l) => /^(task sizes|estimated within)/.test(l));
};

test("renderReport: task sizes sets each task's estimate beside its commit once, and names one that grew past the bound", () => {
  assert.deepEqual(sizeLines([sent("1", 320), sent("1", 320, { reviewRound: 1 }), sent("2", 640), sent("3", 280), landed("1", 610), landed("2", 700), landed("3", 300)]), [
    "task sizes: 3 tasks · estimated 1240 · actual 1610 lines · error -23.0% · above 500: 1 planned, 2 actual",
    "estimated within the bound, committed above it: 1 (320 → 610)",
  ]);
});

test("renderReport: task sizes counts only a task with both figures, and is unknown with none", () => {
  assert.deepEqual(sizeLines([sent("1", 100), sent("2", null), sent("3", 50), landed("1", 80), landed("2", 40), landed("3", null)]),
    ["task sizes: 1 task · estimated 100 · actual 80 lines · error +25.0% · above 500: 0 planned, 0 actual"]);
  assert.deepEqual(sizeLines([sent("1", null), landed("1", 40)]), ["task sizes: unknown"]);
  assert.deepEqual(sizeLines([sent("1", 100), { ...landed("1", 40), runId: "ffffffffffffffff" }]), ["task sizes: unknown"]);
});

test("renderReport: task sizes takes the figures recorded last, whichever session's summary is listed first", () => {
  const later = "sess-planning-breakdown-2";
  const session = { kind: "session", runId: RUN, sessionHash: createHash("sha256").update(later).digest("hex") };
  const records = readRunRecords(runsDir([...BASE, PLAN_STATS, sent("1", 100), landed("1", 80), session, sent("1", 300), landed("1", 310)]));
  const summaries = [summarizeSession(later, [{ ...turn, sessionId: later }], records), summarizeSession(SESSION, [turn], records)];
  assert.match(planningSection(renderReport(summaries, ctx)), /^task sizes: 1 task · estimated 300 · actual 310 lines /m);
});

test("renderReport: P5 reads the plan-stats row's coordinator depth as a percent against the 15% bar", () => {
  const dir = runsDir([...BASE, { ...PLAN_STATS, coordinatorDepthPct: 17.1 }]);
  const section = planningSection(renderReport([summarizeSession(SESSION, [turn], readRunRecords(dir))], ctx));
  assert.match(section, /^\| P5 \| coordinator depth at handoff \| 17\.1 \| <= 15% \| fail \| — \|$/m);
});
