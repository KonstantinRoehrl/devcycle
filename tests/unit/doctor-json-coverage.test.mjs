// `--json` carries every figure the text report shortens or drops (#695), and a version pair with
// unpriced requests is neither a rise nor a drop.
import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  emitCandidates, excessCost, recencyBand, runAggregates, withheldVersionChanges,
} from "../../src/measure/doctor-analysis.mjs";
import { buildJsonReport, renderReport } from "../../src/measure/doctor-report.mjs";
import { planningBreakdowns } from "../../src/measure/doctor-planning.mjs";
import { loadTable } from "../../scripts/model-tiers.mjs";
import { installedVersion, releaseDates } from "../../scripts/verification.mjs";

const RUN = "2222222222222222";
const sum = (id, over = {}) => ({ id, runId: null, costUSD: 1, costByStage: { execution: 1 }, pluginVersion: "0.41.0", profile: "standard",
  medianDepth: 40000, quality: null, inFlight: false, impact: null, culpritsByKey: {}, ...over });
const session = (id, pluginVersion, dollars, over = {}) => sum(id, { pluginVersion, costUSD: dollars, costByStage: { execution: dollars }, ...over });
const pair = (over = {}) => [
  session("a", "0.40.0", 10), session("b", "0.40.0", 10), session("c", "0.41.0", 4, over), session("d", "0.41.0", 4), session("e", "0.41.0", 4)];
const changes = (rows) => rows.filter((c) => c.type.startsWith("version-"));

test("a version drop names how many sessions stand on each side", () => {
  const [drop] = changes(emitCandidates(pair()));
  assert.deepEqual([drop.type, drop.sessions_from, drop.sessions_sampled], ["version-improvement", 2, 3]);
  assert.deepEqual(withheldVersionChanges(pair()), []);
});

for (const [name, over] of [
  ["unpriced", { unpriced: { "claude-zephyr-9": 5 } }],
  ["provisionally priced", { provisional: { "claude-opus-9": { requests: 5, dollars: 1, basedOn: "claude-opus-5-6" } } }],
])
  test(`a version pair with ${name} requests is withheld from rises, drops and wins, and its figures are kept`, () => {
    assert.deepEqual(changes(emitCandidates(pair(over))), []);
    const json = buildJsonReport(pair(over));
    assert.deepEqual(json.wins, []);
    const [held] = json.withheld_version_changes;
    assert.deepEqual([held.skill, held.version_from, held.version_to, held.from_dollars, held.dollars, held.delta_dollars],
      ["execution", "0.40.0", "0.41.0", 10, 4, -6]);
    assert.equal(held.reason, "5 requests on a model with no exact price excluded");
  });

test("--json has the full rows of every section the text shortens or drops", () => {
  const workload = { requestKind: "feature", filesChanged: 4, insertions: 80, deletions: 20, plannedTaskCount: 3, waveCount: 2 };
  const agentDepths = [{ kind: "agent-depth", runId: RUN, stage: "execution", agentId: "a1", agentType: "devcycle:implementer", tokens: 90000, depth: "warn" }];
  const rich = sum("rich", {
    runId: RUN, workload, agentDepths,
    quality: { tasks: 3, reviewRounds: 2, retries: 1, blockingFindings: 0, conformanceFailures: 0, roundsPerTask: 0.67 },
    costByModel: { "claude-opus-5": 1 }, costByAgentType: { main: 1 }, costByLens: { correctness: 0.5 },
    bandCounts: { "0-50k": 7 }, startupFloor: { main: [52000] }, carryWeighted: { Bash: 900 },
    dispatches: { total: 4, withoutModel: 1 }, unpriced: { "claude-zephyr-9": 3 },
    provisional: { "claude-opus-9": { requests: 2, dollars: 0.25, basedOn: "claude-opus-5-6" } },
    guardDenials: [{ rule: "substitution", agentType: "devcycle:implementer" }, { rule: "read-only", subcommand: "archive" }],
    planningRows: { hasPlanning: true, planningMs: 60000, agentCosts: [], planStats: [], events: [], blocked: 0, retried: 0, implementerDispatches: [], commits: [] },
    resetRuns: [{ runId: RUN, walked: ["h1"], latest: "h1", endings: [{ sessionHash: "h1", rule: "cost", ts: "2026-12-01T10:00:00Z" }] }],
    drive: "auto", driveRuns: [{ runId: RUN, rows: [{ exitReason: "stopped", stopReason: "needs-user", stallCount: 0 }, { exitReason: "handoff", stallCount: 0 }] }],
    redispatchCauses: { "fix-pass": 2, redo: 1, unknown: 0 },
  });
  // Through JSON.stringify, since a Map would lose its rows there.
  const json = JSON.parse(JSON.stringify(buildJsonReport([rich])));
  assert.deepEqual(json.runs, JSON.parse(JSON.stringify(runAggregates([rich]))));
  assert.deepEqual([json.runs[0].filesChanged, json.runs[0].reviewRounds, json.runs[0].conformancePass], [4, 2, true]);
  assert.deepEqual(json.excess_cost, JSON.parse(JSON.stringify(excessCost(runAggregates([rich])))));
  assert.deepEqual(json.matched_steps, []);
  assert.deepEqual(json.planning_breakdowns, JSON.parse(JSON.stringify(planningBreakdowns([rich], { tierTable: loadTable() }))));
  assert.deepEqual(json.lens_cost, [{ lens: "correctness", total: 0.5 }]);
  assert.deepEqual(json.agent_depth, [{ stage: "execution", count: 1, p50: 90000, max: 90000, warns: 1, breaches: 0, unknowns: 0 }]);
  assert.deepEqual(json.guard_denials, [
    { rule: "read-only", count: 1, who: { "main thread": 1 }, subcommands: { archive: 1 } },
    { rule: "substitution", count: 1, who: { "devcycle:implementer": 1 }, subcommands: {} },
  ]);
  assert.deepEqual(json.session_endings, { rules: [{ rule: "cost", count: 1 }], withoutRow: 0 });
  assert.deepEqual(json.drive_cohorts, { runs: { manual: 0, auto: 1 }, sessions: 2, exits: { stopped: 1, handoff: 1 },
    stops: { "needs-user": 1 }, stalled: 0, longestStallRun: 0 });
  assert.deepEqual(json.redispatch_causes, { "fix-pass": 2, redo: 1, unknown: 0 });
  assert.deepEqual([json.aggregate.costByModel, json.aggregate.costByAgentType, json.aggregate.bandCounts["0-50k"], json.aggregate.startupFloor,
    json.aggregate.carryWeighted, json.aggregate.dispatches, json.aggregate.unpriced, json.aggregate.provisional],
  [{ "claude-opus-5": 1 }, { main: 1 }, 7, { main: [52000] }, { Bash: 900 }, { total: 4, withoutModel: 1 }, { "claude-zephyr-9": 3 },
    { "claude-opus-9": { requests: 2, dollars: 0.25, basedOn: "claude-opus-5-6" } }]);
});

test("--json matched_steps carries every step, with its figures, past the rows the text shows", () => {
  const [vOldest, vOld, vNew] = recencyBand(installedVersion(),
    releaseDates(readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8")));
  // Each shape moves by its own amount, so no row can stand in for another.
  const shapes = [
    { from: vOldest, to: vOld, kind: "s1", move: 1, runs: 5, drive: "manual" },
    { from: vOldest, to: vOld, kind: "s2", move: 2, runs: 2, drive: "manual" },
    { from: vOldest, to: vOld, kind: "s3", move: 3, runs: 2, drive: "auto" },
    { from: vOld, to: vNew, kind: "s4", move: 4, runs: 2, drive: "manual" },
    { from: vOld, to: vNew, kind: "s5", move: 5, runs: 2, drive: "manual" },
    { from: vOld, to: vNew, kind: "s6", move: 6, runs: 2, drive: "auto" },
  ];
  const summaries = shapes.flatMap(({ from, to, kind, move, runs, drive }) => [[from, 0, 1], [to, move, 0]].flatMap(
    ([version, by, conformanceFailures]) => Array.from({ length: runs }, (_, i) => session(`${kind}-${version}-${i}`, version, 10 - by, {
      runId: `${kind}-${version}-${i}`, drive, mainTurns: 10 + by, subagentTurns: 4 + by, medianDepth: 40000 + by * 4000,
      quality: { conformanceFailures },
      workload: { requestKind: kind, filesChanged: 4, insertions: 100, deletions: 100, plannedTaskCount: 3 },
    }))));
  const text = renderReport(summaries, { repo: "devcycle", today: "2026-12-30", scope: "every devcycle-tagged session",
    vocab: [], promotions: [] });
  assert.match(text, /_1 more in `--json` under `matched_steps`\._/);

  const rows = JSON.parse(JSON.stringify(buildJsonReport(summaries))).matched_steps;
  const rounded = rows.map((r) => Object.fromEntries(Object.entries(r).map(
    ([key, value]) => [key, key.endsWith("Pct") ? Math.round(value) : value])));
  assert.deepEqual(rounded.sort((a, b) => a.matchKey.localeCompare(b.matchKey)), shapes.map(({ from, to, kind, move, runs, drive }) => ({
    from, to, drive, matchKey: `standard|${kind}|M`, n: runs, confidence: runs >= 5 ? "high" : "low", unpriced: false,
    costDeltaPct: -10 * move, mainTurnDeltaPct: 10 * move, subTurnDeltaPct: 25 * move, depthDeltaPct: 10 * move,
    conformanceDelta: 1,
  })));
});
