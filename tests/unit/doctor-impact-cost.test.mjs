// What one problem cost (#696): the priced part of a sum is shown with what is missing, a repeated
// dispatch costs what it recorded itself, and a cost row written before its model had a price is
// priced when it is read.
import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { costUSD } from "../../src/core/pure/pricing.mjs";
import { aggregateKeys, costPerOccurrence } from "../../scripts/impact-ledger.mjs";
import { planningBreakdown } from "../../src/measure/doctor-planning.mjs";
import { culpritTable, winTable } from "../../src/measure/doctor-analysis.mjs";
import { impactScores, readRunRecords } from "../../src/measure/doctor-corpus.mjs";
import { issueBody } from "../../src/measure/doctor-issues.mjs";
import { buildJsonReport, renderReport } from "../../src/measure/doctor-report.mjs";
import { findingsLines, findingsReport } from "../../src/measure/doctor-findings.mjs";
import { compareVersions } from "../../src/core/pure/versions.mjs";

const RUN = "1111111111111111";
const IMPL = "devcycle:implementer";
const at = (minute) => `2026-12-01T10:${String(minute).padStart(2, "0")}:00.000Z`;
const STAGES = [{ stage: "execution", startedAt: at(0), endedAt: at(59), outcome: "complete" }];
const dispatch = (taskId, retryIndex, minute, agentId) => ({ kind: "dispatch", runId: RUN, taskId, agentType: IMPL,
  ...(agentId ? { agentId } : {}), model: "claude-sonnet-5-5", modelSource: "explicit", startedAt: at(minute), endedAt: at(minute + 4),
  outcome: "complete", reviewRound: 0, retryIndex });
const cost = (agentId, usd, minute, over = {}) => ({ kind: "agent-cost", runId: RUN, stage: "execution", agentType: IMPL, agentId,
  model: "claude-sonnet-5-5", inputTokens: 10, cacheWriteTokens: 100, cacheReadTokens: 1000, outputTokens: 20, usd, turns: 3,
  explicitModel: true, continuationOf: 0, ts: at(minute), ...over });
const record = (dispatches, agentCosts, events = []) =>
  ({ pluginVersion: "0.41.0", stages: STAGES, dispatches, agentCosts, verdicts: [], events });
const scoreOf = (rec, key = "re-dispatch:execution", costByStage = { execution: 40 }) =>
  impactScores(rec, costByStage).find((r) => r.key === key);
const summary = (impact, over = {}) => ({ id: "aaaaaaaa", runId: null, costUSD: 1, costByStage: { execution: 1 }, pluginVersion: "0.41.0",
  profile: "standard", medianDepth: 40000, quality: null, inFlight: false, impact, culpritsByKey: {}, ...over });
const ctx = { repo: "devcycle", today: "2026-12-30", scope: "every devcycle-tagged session" };
const UNPRICED = { usd: null, measurement: "unpriced-model:claude-zephyr-9", model: "claude-zephyr-9" };

const PARTLY = [dispatch("1", 0, 0, "agent-a10"), dispatch("1", 1, 5, "agent-a11"), dispatch("2", 0, 10, "agent-a20"), dispatch("2", 1, 15, "agent-a21")];

test("a repeated dispatch costs what its own rows say, not the stage average", () => {
  const got = scoreOf(record(PARTLY.slice(0, 2), [cost("a10", 9, 3), cost("a11", 2.5, 8), cost("a11", 0.5, 9)]));
  assert.deepEqual([got.impact, got.pricedImpact, got.priced, got.estimated, got.repriced], [3, 3, 1, 0, 0]);
});

test("one priced and one unpriced event keep the priced sum and leave impact null", () => {
  const got = scoreOf(record(PARTLY, [cost("a11", 3, 8), cost("a21", null, 18, UNPRICED)]));
  assert.deepEqual([got.frequency, got.impact, got.pricedImpact, got.priced], [2, null, 3, 1]);
});

test("when one agent answers for two dispatches, each row belongs to the dispatch it followed", () => {
  const got = scoreOf(record([dispatch("1", 0, 0, "a10"), dispatch("1", 1, 10, "a10")], [cost("a10", 7, 4), cost("a10", 1, 14, { continuationOf: 1 })]));
  assert.equal(got.impact, 1);
});

test("a row written after a later dispatch started is not an earlier dispatch's", () => {
  const got = scoreOf(record([dispatch("1", 0, 0, "a10"), dispatch("1", 1, 10, "a10"), dispatch("1", 2, 20, "a10")],
    [cost("a10", 7, 4), cost("a10", 1, 14, { continuationOf: 1 }), cost("a10", 2, 24, { continuationOf: 2 })]));
  assert.deepEqual([got.impact, got.priced, got.estimated], [3, 2, 0]);
});

test("a repeated dispatch with no row of its own takes the stage average, counted as estimated", () => {
  const got = scoreOf(record([dispatch("1", 0, 0), dispatch("1", 1, 5)], []));
  assert.deepEqual([got.impact, got.priced, got.estimated], [20, 1, 1]);
});

test("an event that stands for no single dispatch is estimated", () => {
  const got = scoreOf(record([dispatch("1", 0, 0, "a10")], [cost("a10", 2, 3)],
    [{ kind: "event", event: "gate-fail", stage: "execution", task: "1", ts: at(6) }]), "gate-fail:execution");
  assert.deepEqual([got.impact, got.estimated], [40, 1]);
});

test("a problem row shows the priced sum from N of M, in the text and in --json", () => {
  const impact = impactScores(record(PARTLY, [cost("a11", 3, 8), cost("a21", null, 18, UNPRICED)]), { execution: 40 });
  const [row] = culpritTable([summary(impact)], []);
  assert.deepEqual([row.impact, row.pricedImpact, row.priced, row.occurrences], [null, 3, 1, 2]);
  assert.match(renderReport([summary(impact)], ctx), /\| re-dispatch:execution \(unattributed\) \| \$3\.00 from 1 of 2 \| 2 \|/);
  assert.equal(buildJsonReport([summary(impact)]).culprits[0].pricedImpact, 3);
});

test("a row nobody could price reads unmeasurable, never $0, and ranks below a partly priced one", () => {
  const rows = [
    { key: "a:execution", event: "a", stage: "execution", frequency: 2, impact: null, pricedImpact: null, priced: 0, estimated: 0, repriced: 0 },
    { key: "b:execution", event: "b", stage: "execution", frequency: 2, impact: null, pricedImpact: 1, priced: 1, estimated: 1, repriced: 0 },
  ];
  assert.deepEqual(culpritTable([summary(rows)], []).map((r) => r.culprit), ["b:execution", "a:execution"]);
  const report = renderReport([summary(rows)], ctx);
  assert.match(report, /\| a:execution \(unattributed\) \| unmeasurable \|/);
  assert.match(report, /\| b:execution \(unattributed\) \| \$1\.00 from 1 of 2 \(1 estimated\) \|/);
});

test("a win row carries the same counts", () => {
  const rows = [{ key: "first-round-accept:execution", event: "first-round-accept", stage: "execution", frequency: 3, impact: null,
    pricedImpact: 2, priced: 2, estimated: 2, repriced: 0 }];
  const [win] = winTable([summary(rows)], []);
  assert.deepEqual([win.pricedImpact, win.priced, win.occurrences], [2, 2, 3]);
});

test("the trend reads only sessions whose every event is priced", () => {
  const session = (id, version, impact, pricedImpact = impact) => summary([{ key: "gate-fail:execution", event: "gate-fail", stage: "execution",
    frequency: 2, impact, pricedImpact, priced: impact === null ? 1 : 2, estimated: 0, repriced: 0 }], { id, pluginVersion: version });
  const [row] = culpritTable([
    ...["a", "b", "c"].map((id) => session(id, "0.40.0", 10)),
    session("d", "0.41.0", 10), ...["e", "f"].map((id) => session(id, "0.41.0", null, 1)),
  ], []);
  // The two partial sums outnumber the one priced session, so reading them would move the median to 1.
  assert.deepEqual([row.trend, row.delta], ["flat", { state: "compared", pct: 0 }]);
});

test("the learning loop still treats a partly priced key as having no price", () => {
  const impact = impactScores(record(PARTLY, [cost("a11", 3, 8), cost("a21", null, 18, UNPRICED)]), { execution: 40 });
  assert.equal(costPerOccurrence("re-dispatch:execution", aggregateKeys([summary(impact)])), null);
});

function costsRead(rows) {
  const dir = makeTempDir("doctor-impact-cost");
  mkdirSync(join(dir, "repo-00000000"), { recursive: true });
  const hash = createHash("sha256").update("sess-1").digest("hex");
  const lines = [
    { kind: "run", runId: RUN, schemaVersion: 1, pluginVersion: "0.41.0", repoSlug: "repo-00000000", startedAt: at(0) },
    { kind: "session", runId: RUN, sessionHash: hash }, ...rows,
  ];
  writeFileSync(join(dir, "repo-00000000", `${RUN}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return readRunRecords(dir).get(hash).agentCosts;
}

test("a cost row written before its model had a price is priced from its tokens and marked", () => {
  const [row] = costsRead([cost("a1", null, 5, { measurement: "unpriced-model:claude-sonnet-5-5" })]);
  assert.equal(row.repriced, true);
  assert.equal(row.usd, costUSD({ input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20 }, "claude-sonnet-5-5"));
});

test("a summed row of a model with a long-prompt tier is priced only when its tier is certain", () => {
  const haiku = (agentId, turns, cacheReadTokens) => cost(agentId, null, 5, { measurement: "unpriced-model:claude-haiku-5-5", model: "claude-haiku-5-5",
    turns, inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens, outputTokens: 0 });
  const rows = costsRead([haiku("a1", 9, 100_000), haiku("a2", 9, 100_001), haiku("a3", 1, 200_000)]);
  assert.deepEqual(rows.map((r) => [r.usd, r.repriced]), [[0.001, true], [null, undefined], [0.01, true]]);
});

test("a null row stays null when its model has no price, or when price was not the reason", () => {
  const rows = costsRead([
    cost("a1", null, 5, UNPRICED),
    cost("a2", null, 6, { measurement: "unpriced-model:claude-zephyr-9" }),
    cost("a3", null, 7, { measurement: "missing-transcript", inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0 }),
    cost("a4", null, 8, { measurement: "earlier-row-unpriced" }),
    cost("a5", 1.5, 9),
  ]);
  assert.deepEqual(rows.map((r) => [r.usd, r.repriced]), [[null, undefined], [null, undefined], [null, undefined], [null, undefined], [1.5, undefined]]);
});

test("a repriced row is counted wherever its dollars are shown", () => {
  const repriced = cost("a11", 3, 8, { repriced: true });
  const rec = record(PARTLY.slice(0, 2), [repriced]);
  assert.equal(scoreOf(rec).repriced, 1);
  const summaries = [summary(impactScores(rec, { execution: 40 }), { pluginVersion: "unknown" })];
  assert.match(renderReport(summaries, ctx), /\| re-dispatch:execution \(unattributed\) \| \$3\.00 \(1 repriced\) \| 1 \|/);
  const { body } = issueBody("re-dispatch:execution", summaries, { culprits: culpritTable(summaries, []), versionProfile: [] }, {});
  assert.match(body, /Cost attributed to this culprit: \$3\.00 \(1 repriced\) over 1 occurrence\(s\)/);
  const planning = planningBreakdown({ agentCosts: [cost("p1", 1, 5, { stage: "planning", role: "spike", repriced: true })], planStats: null,
    events: [], agentDepths: [], planningUsd: 2, executionUsd: null, planningMinutes: null, blocked: null, retried: null,
    implementerDispatches: [], commits: [] });
  assert.equal(planning.repriced, 1);
  const reviewer = cost("r1", 2, 20, { agentType: "devcycle:task-reviewer", repriced: true });
  const pass = { runId: RUN, caughtAt: "task-review", task: "1", round: 1, counts: { "high-fixed": 1 }, ts: at(21) };
  const found = findingsReport([summary(null, { runId: RUN, planningRows: { agentCosts: [reviewer] },
    reviewRows: { findings: [pass], gates: [], reviewed: [] } })], { compareVersions });
  assert.equal(found.rows[0].repricedRows, 1);
  assert.match(findingsLines(found).join("\n"), /\| \$2\.00 \(1 repriced\) \|/);
});

test("an issue draft says how much of a culprit's cost is priced", () => {
  const rows = [{ key: "gate-fail:execution", event: "gate-fail", stage: "execution", frequency: 2, impact: null, pricedImpact: 3, priced: 1,
    estimated: 0, repriced: 0 }];
  const summaries = [summary(rows, { pluginVersion: "unknown" })];
  const { body } = issueBody("gate-fail:execution", summaries, { culprits: culpritTable(summaries, []), versionProfile: [] }, {});
  assert.match(body, /Cost attributed to this culprit: \$3\.00 from 1 of 2 over 2 occurrence\(s\)/);
});
