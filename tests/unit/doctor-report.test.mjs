// The report layer of scripts/doctor.mjs: the table seams, the markdown renderer, and the
// issue draft. Split from doctor.test.mjs, which is already 1882 lines and covers the metric
// computation underneath. No real session transcript is ever read and no test touches gh.
import "./helpers.mjs";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, appendFileSync, rmSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import {
  summarizeSession, journalEvents, cycleGroups, impactScores,
  versionProfileTable, stageByVersionTable, stageWindowTable, culpritTable, winTable, WIN_EVENTS,
  parseDraftedMarkers, outerLoop, compiledKnowledge, DEVCYCLE_UPSTREAM, doctorDir,
  renderReport, buildJsonReport, repoShape, issueBody, issueDraftLines, vocabEntry, parseArgs, revertCandidates, winCandidates,
  recencyBand, lifecycle, StaleCulpritError, emitCandidates, formatCandidate,
  matchedCohorts, excessCost, workloadAdjustedSteps,
  changelogEntry, regressionAttribution, excludedNote, formatReport,
  cohortTable, inferredUnknownDollars, overviewFor,
  COMPLIANCE_TYPES, UNPRICED_MODEL_SLUG, NoUnpricedModelError, unpricedModelIssueBody,
} from "../../scripts/doctor.mjs";
import { verify, releaseDates, defaultRunCheck, installedVersion } from "../../scripts/verification.mjs";
import { readPolicy } from "../../scripts/reinforcement-policy.mjs";
import { PRICING } from "../../scripts/pricing.mjs";
import { usd } from "../../scripts/doctor-format.mjs";
import { fileURLToPath } from "node:url";

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

const usage = (i, cw, cr, o) => ({
  input_tokens: i, cache_creation_input_tokens: cw,
  cache_read_input_tokens: cr, output_tokens: o,
});

const turn = (over = {}) => ({
  sessionId: "sess-abcdef123456", isSidechain: false, type: "assistant",
  timestamp: "2026-07-20T10:00:00.000Z",
  message: { model: "claude-opus-5", usage: usage(10, 100, 1000, 20) },
  ...over,
});

// A run record shaped exactly as readRunRecords returns one: the run-line fields flattened
// onto the per-session window. Matches tests/fixtures/run-record.schema.json.
const record = (over = {}) => ({
  runId: "0123456789abcdef",
  pluginVersion: "0.12.0",
  profile: "thorough",
  knobs: {},
  stages: [{ stage: "execution", startedAt: "2026-07-20T09:00:00.000Z", endedAt: "2026-07-20T11:00:00.000Z", outcome: "complete" }],
  dispatches: [{ taskId: "1", agentType: "devcycle:implementer", model: "claude-opus-5", modelSource: "explicit", startedAt: "2026-07-20T09:30:00.000Z", endedAt: "2026-07-20T10:30:00.000Z", outcome: "complete", reviewRound: 1, retryIndex: 0 }],
  verdicts: [],
  events: [],
  ...over,
});

const withRecord = (rec, sessionId = "sess-abcdef123456", records = [turn()]) =>
  summarizeSession(sessionId, records, new Map([[sha256(sessionId), rec]]));

test("journalEvents concatenates the journal with the derived signals", () => {
  const rec = record({
    events: [{ kind: "event", event: "gate-fail", stage: "execution", task: "1", culprit: "partial-evidence-capture", ts: "2026-07-20T10:00:00.000Z" }],
    verdicts: [{ taskId: "1", round: 1, blockingCount: 0, evidenceClass: "red-green", conformance: "pass" }],
  });
  const evs = journalEvents(rec);
  assert.deepEqual(evs.map((e) => e.event).sort(), ["first-round-accept", "gate-fail"]);
});

test("journalEvents returns nothing for a record-less session rather than throwing", () => {
  assert.deepEqual(journalEvents(null), []);
  assert.deepEqual(journalEvents(undefined), []);
});

test("impactScores reads the same event set journalEvents returns — one owner, no second walk", () => {
  const rec = record({
    events: [{ kind: "event", event: "gate-fail", stage: "execution", task: "1", culprit: null, ts: "2026-07-20T10:00:00.000Z" }],
  });
  const keys = impactScores(rec, { execution: 4 }).map((r) => r.key);
  const expected = [...new Set(journalEvents(rec).map((e) => `${e.event}:${e.stage}`))];
  assert.deepEqual(keys.sort(), expected.sort());
});

test("a summary carries the run id, so a cycle can be reconstructed after the fact", () => {
  assert.equal(withRecord(record()).runId, "0123456789abcdef");
});

test("a record-less summary carries a null run id, never a fabricated one", () => {
  assert.equal(summarizeSession("sess-abcdef123456", [turn()]).runId, null);
});

test("a summary carries its impact scores, and null when there is no record to score", () => {
  const s = withRecord(record({
    events: [{ kind: "event", event: "gate-fail", stage: "execution", task: "1", culprit: null, ts: "2026-07-20T10:00:00.000Z" }],
  }));
  assert.ok(Array.isArray(s.impact));
  assert.ok(s.impact.some((r) => r.event === "gate-fail"));
  assert.equal(summarizeSession("sess-abcdef123456", [turn()]).impact, null);
});

test("a summary carries the culprit slugs each impact key's events named", () => {
  const s = withRecord(record({
    events: [
      { kind: "event", event: "gate-fail", stage: "execution", task: "1", culprit: "partial-evidence-capture", ts: "2026-07-20T10:00:00.000Z" },
      { kind: "event", event: "gate-fail", stage: "execution", task: "2", culprit: "partial-evidence-capture", ts: "2026-07-20T10:05:00.000Z" },
    ],
  }));
  assert.deepEqual(s.culpritsByKey["partial-evidence-capture"], ["partial-evidence-capture"]);
  assert.equal(s.culpritsByKey["gate-fail:execution"], undefined);
});

test("an event with no culprit slug contributes no key rather than an empty-string slug", () => {
  const s = withRecord(record({
    events: [{ kind: "event", event: "gate-fail", stage: "execution", task: "1", culprit: null, ts: "2026-07-20T10:00:00.000Z" }],
  }));
  assert.equal(s.culpritsByKey["gate-fail:execution"], undefined);
});

test("cycleGroups folds every session of one run into a single cycle", () => {
  const groups = cycleGroups([
    { id: "aaaaaaaa", runId: "0123456789abcdef", costUSD: 1 },
    { id: "bbbbbbbb", runId: "0123456789abcdef", costUSD: 2 },
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].sessions.sort(), ["aaaaaaaa", "bbbbbbbb"]);
  assert.equal(groups[0].cost, 3);
});

test("a session joining no run record is its own cycle, never merged with the other record-less ones", () => {
  const groups = cycleGroups([
    { id: "aaaaaaaa", runId: null, costUSD: 1 },
    { id: "bbbbbbbb", runId: null, costUSD: 2 },
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.cost).sort(), [1, 2]);
});

// A summary carrying only the fields the table under test reads. Hand-built rather than routed
// through summarizeSession, so a table's inputs are visible in the test that pins its output.
const sum = (over = {}) => ({
  id: "aaaaaaaa", runId: null, costUSD: 1, costByStage: { execution: 1 },
  pluginVersion: "0.12.0", profile: "thorough", medianDepth: 40000, quality: null,
  inFlight: false, impact: null, culpritsByKey: {}, ...over,
});

test("versionProfileTable splits one version into a row per profile", () => {
  const rows = versionProfileTable([
    sum({ id: "a", profile: "thorough" }), sum({ id: "b", profile: "lean" }),
  ]);
  assert.deepEqual(rows.map((r) => `${r.version}/${r.profile}`).sort(), ["0.12.0/lean", "0.12.0/thorough"]);
});

test("a version×profile row with fewer than three sessions is low confidence", () => {
  const [row] = versionProfileTable([sum(), sum({ id: "b" })]);
  assert.equal(row.sessions, 2);
  assert.equal(row.lowConfidence, true);
});

test("a low-confidence row is used on neither side of a delta", () => {
  const rows = versionProfileTable([
    // 0.11.0/thorough: 3 sessions, comparable. 0.12.0/thorough: 2 sessions, not.
    sum({ id: "a", pluginVersion: "0.11.0" }), sum({ id: "b", pluginVersion: "0.11.0" }),
    sum({ id: "c", pluginVersion: "0.11.0" }),
    sum({ id: "d" }), sum({ id: "e" }),
  ]);
  const newest = rows.find((r) => r.version === "0.12.0");
  assert.equal(newest.delta.state, "not-compared");
  assert.equal(newest.delta.pct, null);
});

test("a row with no older same-profile row reads first-seen, not a zero delta", () => {
  const [row] = versionProfileTable([sum(), sum({ id: "b" }), sum({ id: "c" })]);
  assert.equal(row.delta.state, "first-seen");
  assert.equal(row.delta.pct, null);
});

test("a delta is computed when both sides carry three or more sessions", () => {
  const old = [1, 2, 3].map((n) => sum({ id: `o${n}`, pluginVersion: "0.11.0", costUSD: 10, costByStage: { execution: 10 } }));
  const now = [1, 2, 3].map((n) => sum({ id: `n${n}`, costUSD: 5, costByStage: { execution: 5 } }));
  const row = versionProfileTable([...old, ...now]).find((r) => r.version === "0.12.0");
  assert.equal(row.delta.state, "compared");
  assert.equal(Math.round(row.delta.pct), -50);
});

test("a session with no extractable version renders under unknown and keeps its cost", () => {
  const rows = versionProfileTable([
    sum({ costUSD: 7, costByStage: { execution: 7 } }),
    sum({ id: "b", pluginVersion: "unknown", costUSD: 11, costByStage: { execution: 11 } }),
  ]);
  const unknown = rows.find((r) => r.version === "unknown");
  assert.ok(unknown, "the unknown-version cohort was dropped");
  assert.equal(unknown.sessions, 1);
  // Its cost survives into the row rather than being silently excluded from the totals.
  assert.equal(unknown.medianCostPerCycle, 11);
  assert.equal(rows.reduce((n, r) => n + r.medianCostPerCycle, 0), 18);
  // Ordered last, so it never sits between two real versions.
  assert.equal(rows[rows.length - 1].version, "unknown");
});

test("a session with no run record renders under profile unknown rather than being dropped", () => {
  const rows = versionProfileTable([sum({ profile: "unknown" })]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].profile, "unknown");
});

test("cost per cycle is per cycle, not per session", () => {
  // Two sessions of one run are one $6 cycle, not two $3 sessions.
  const [row] = versionProfileTable([
    sum({ id: "a", runId: "0123456789abcdef", costUSD: 3 }),
    sum({ id: "b", runId: "0123456789abcdef", costUSD: 3 }),
  ]);
  assert.equal(row.cycles, 1);
  assert.equal(row.medianCostPerCycle, 6);
});

test("the priciest stage is the largest summed cost inside the row", () => {
  const [row] = versionProfileTable([sum({ costByStage: { execution: 1, planning: 9 } })]);
  assert.equal(row.priciestStage, "planning");
});

test("shipped names the culprits a version shipped, and only that version's", () => {
  const [row] = versionProfileTable([sum()], [
    { pluginVersion: "0.12.0", culpritId: "partial-evidence-capture" },
    { pluginVersion: "0.11.0", culpritId: "reviewer-role-confusion" },
  ]);
  assert.deepEqual(row.shipped, ["partial-evidence-capture"]);
});

test("a promotion carrying no culprit id contributes nothing rather than an empty entry", () => {
  // What today's records look like: recordPromotion does not write culprit-id yet, so the
  // column is empty because the data is, not because the parser cannot see the field.
  const [row] = versionProfileTable([sum()], [{ pluginVersion: "0.12.0", culpritId: null }]);
  assert.deepEqual(row.shipped, []);
});

// The workload sensor rewrites plannedTaskCount on every HEAD-advancing commit, so every session
// window of one run carries the same line: a run's planned tasks must be counted once, not once
// per session. Three 6-turn execution sessions of one 3-task run are 18 turns over 3 tasks.
test("versionProfileTable counts a run's planned tasks once across its task-bearing sessions", () => {
  const workload = { plannedTaskCount: 3 };
  const session = (id, runId) => sum({
    id, runId, workload, wroteWorkload: true, mainTurns: 6, subagentTurns: 0, turnsByStage: { execution: { main: 6, subagent: 0 } },
  });
  const [oneRun] = versionProfileTable([session("aaaaaaaa", "r1"), session("bbbbbbbb", "r1"), session("cccccccc", "r1")]);
  assert.equal(oneRun.execMainTurnsPerTask, 6);
  assert.equal(oneRun.turnsPerTask, 6);
  // Distinct runs add: 36 turns over 6 tasks.
  const [twoRuns] = versionProfileTable([
    session("aaaaaaaa", "r1"), session("bbbbbbbb", "r1"), session("cccccccc", "r1"),
    session("dddddddd", "r2"), session("eeeeeeee", "r2"), session("ffffffff", "r2"),
  ]);
  assert.equal(twoRuns.execMainTurnsPerTask, 6);
  assert.equal(twoRuns.turnsPerTask, 6);
  const [uneven] = versionProfileTable([session("aaaaaaaa", "r1"), session("bbbbbbbb", "r1"), session("dddddddd", "r2")]);
  assert.equal(uneven.execMainTurnsPerTask, 3, "18 turns over 6 tasks: r1 counted once and r2 counted once");
  // A session with no runId cannot be de-duplicated: each counts on its own.
  const [noRun] = versionProfileTable([session("aaaaaaaa", null), session("bbbbbbbb", null)]);
  assert.equal(noRun.execMainTurnsPerTask, 2);
  assert.equal(noRun.turnsPerTask, 2);
  // null, never 0, when no session carries a workload.
  const [none] = versionProfileTable([sum({ mainTurns: 6 })]);
  assert.equal(none.execMainTurnsPerTask, null);
  assert.equal(none.turnsPerTask, null);
});

test("versionProfileTable emits stratified $/turn that reconstructs cost, never blended", () => {
  const s = sum({ id:"aaaa", runId:"r".repeat(16), pluginVersion:"0.14.3", profile:"thorough",
    costUSD:15, mainTurns:100, subagentTurns:50,
    costByAgentType:{ main:10, subagent:5 } });
  const [row] = versionProfileTable([s]);
  assert.ok("dollarsPerMainTurn" in row && "dollarsPerSubTurn" in row);
  assert.ok(!("dollarsPerTurn" in row));
  assert.ok(Math.abs(row.dollarsPerMainTurn - 10/100) < 1e-9);
  assert.ok(Math.abs(row.dollarsPerSubTurn - 5/50) < 1e-9);
});

test("excessCost is a residual vs the matched cohort, and size-1 cohorts get no expectation", () => {
  const mk = (id, cost) => ({ runId:id.padEnd(16,"0"), version:"0.14.3", profile:"thorough",
    requestKind:"feature", workloadBand:"M", costUSD:cost, mainTurns:1, subagentTurns:0 });
  const runs = [mk("a",10), mk("b",12), mk("c",30)];        // one M-feature-thorough cohort, n=3
  const res = excessCost(runs);
  const c = res.find((r) => r.runId.startsWith("c"));
  assert.equal(c.expected, 12);                              // median(10,12,30)
  assert.equal(c.excess, 18);
  assert.equal(c.confidence, "low");                         // 2<=n<5
  const solo = excessCost([mk("z",99)])[0];
  assert.equal(solo.expected, null);
  assert.equal(solo.confidence, "insufficient");
});

test("matchedCohorts groups only runs carrying both a requestKind and a workload band", () => {
  const mk = (id, over) => ({ runId:id.padEnd(16,"0"), version:"0.14.3", profile:"thorough",
    requestKind:"feature", workloadBand:"M", costUSD:1, ...over });
  const cohorts = matchedCohorts([
    mk("a"), mk("b"),
    mk("c", { requestKind: null }),          // observational — no requestKind
    mk("d", { workloadBand: null }),         // observational — no band
  ]);
  assert.deepEqual([...cohorts.keys()], ["thorough|feature|M"]);
  assert.equal(cohorts.get("thorough|feature|M").length, 2);
});

test("workloadAdjustedSteps emits a delta only where both adjacent versions have >=2 matched runs", () => {
  const mk = (id, version, cost) => ({ runId:id.padEnd(16,"0"), version, profile:"thorough",
    requestKind:"feature", workloadBand:"M", costUSD:cost, mainTurns:10, subagentTurns:4,
    medianDepth:40000, conformancePass:true });
  const band = ["0.14.2", "0.14.3"];
  const runs = [
    mk("a","0.14.2",10), mk("b","0.14.2",10),
    mk("c","0.14.3",12), mk("d","0.14.3",12),
  ];
  const [step] = workloadAdjustedSteps(runs, band);
  assert.equal(step.from, "0.14.2");
  assert.equal(step.to, "0.14.3");
  assert.equal(step.matchKey, "thorough|feature|M");
  assert.ok(Math.abs(step.costDeltaPct - 20) < 1e-9);
  assert.equal(step.n, 2);
  assert.equal(step.confidence, "low");
  // A single run on one side fabricates no delta.
  assert.deepEqual(workloadAdjustedSteps(runs.slice(0, 3), band), []);
});

test("stageByVersionTable renders at most the six most recent versions, oldest first", () => {
  const summaries = ["0.6.0", "0.7.0", "0.8.0", "0.9.0", "0.10.0", "0.11.0", "0.12.0"]
    .map((v, i) => sum({ id: `s${i}`, pluginVersion: v }));
  const t = stageByVersionTable(summaries);
  assert.equal(t.versions.length, 6);
  assert.deepEqual(t.versions, ["0.7.0", "0.8.0", "0.9.0", "0.10.0", "0.11.0", "0.12.0"]);
});

const threeOf = (version, cost) =>
  [1, 2, 3].map((i) => sum({ id: `${version}-${i}`, pluginVersion: version, costByStage: { execution: cost } }));

test("a stage cell carries its sample count, and a trend needs three samples on both ends", () => {
  const t = stageByVersionTable([...threeOf("0.11.0", 10), ...threeOf("0.12.0", 5)]);
  const row = t.rows.find((r) => r.stage === "execution");
  assert.deepEqual(row.byVersion["0.11.0"], { median: 10, n: 3 });
  assert.deepEqual(row.byVersion["0.12.0"], { median: 5, n: 3 });
  assert.equal(row.trend, "down");
});

test("a stage that moved less than five percent across two three-sample versions is flat", () => {
  const t = stageByVersionTable([...threeOf("0.11.0", 100), ...threeOf("0.12.0", 102)]);
  assert.equal(t.rows.find((r) => r.stage === "execution").trend, "flat");
});

test("a version with fewer than three samples never anchors a trend; the reason names both counts", () => {
  const thin = stageByVersionTable([...threeOf("0.11.0", 10), sum({ id: "b", pluginVersion: "0.12.0", costByStage: { execution: 5 } })]);
  assert.equal(thin.rows.find((r) => r.stage === "execution").trend, "insufficient data (n=3→1)");
  const single = stageByVersionTable([sum({ costByStage: { execution: 5 } })]);
  assert.equal(single.rows.find((r) => r.stage === "execution").trend, "insufficient data (n=1→1)");
  const gap = stageByVersionTable([...threeOf("0.11.0", 10), sum({ id: "b", pluginVersion: "0.12.0", costByStage: { planning: 5 } })]);
  assert.equal(gap.rows.find((r) => r.stage === "execution").trend, "insufficient data (n=3→3)");
});

test("trend vs previous window reads n/a with no window, never a fabricated zero", () => {
  const rows = stageWindowTable([sum({ costByStage: { execution: 4 } })], null);
  assert.equal(rows[0].trend, "n/a (no window)");
});

test("trend vs previous window compares against the preceding window when there is one", () => {
  const rows = stageWindowTable(
    [sum({ costByStage: { execution: 5 } })],
    [sum({ id: "p", costByStage: { execution: 10 } })],
  );
  assert.equal(rows[0].trend, "down");
});

test("a stage absent from the previous window reads first seen, not a 100% rise", () => {
  const rows = stageWindowTable(
    [sum({ costByStage: { planning: 5 } })],
    [sum({ id: "p", costByStage: { execution: 10 } })],
  );
  assert.equal(rows.find((r) => r.stage === "planning").trend, "first seen");
});

test("stage percentages of the window sum to one hundred", () => {
  const rows = stageWindowTable([sum({ costByStage: { execution: 3, planning: 1 } })], null);
  assert.equal(Math.round(rows.reduce((n, r) => n + r.pctOfWindow, 0)), 100);
});

test("the window table counts turns per stage and keeps a stage whose turns were all unpriced", () => {
  const rows = stageWindowTable([
    sum({ costByStage: { execution: 4 }, turnsByStage: { execution: { main: 6, subagent: 2 }, "branch-review": { main: 3, subagent: 1 } } }),
    sum({ id: "b", costByStage: { execution: 2 }, turnsByStage: { execution: { main: 1, subagent: 0 } } }),
  ], [sum({ id: "p", costByStage: { execution: 3 } })]);
  assert.deepEqual(
    rows.map((r) => [r.stage, r.total, r.mainTurns, r.subagentTurns, r.priced, r.trend]),
    [["execution", 6, 7, 2, true, "up"], ["branch-review", 0, 3, 1, false, "n/a (unpriced)"]],
  );
});

const VOCAB = [
  { slug: "partial-evidence-capture", kind: "friction", desc: "Captured evidence covered less than the whole verification gate command." },
  { slug: "first-round-clean-accept", kind: "win", desc: "A task passed review and the green gate on its first round, with no rework." },
];

test("culpritTable prices a culprit from impactScores and names it from the vocabulary", () => {
  const rows = culpritTable([sum({
    impact: [{ key: "partial-evidence-capture", event: "gate-fail", stage: "execution", frequency: 2, impact: 6 }],
    culpritsByKey: { "partial-evidence-capture": ["partial-evidence-capture"] },
  })], VOCAB);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].culprit, "partial-evidence-capture");
  assert.equal(rows[0].attributed, true);
  assert.equal(rows[0].kind, "friction");
  assert.equal(rows[0].impact, 6);
  assert.equal(rows[0].occurrences, 2);
});

test("a culprit with no vocabulary slug is still offered, keyed by event and stage", () => {
  const rows = culpritTable([sum({
    impact: [{ key: "review-reject:execution", event: "review-reject", stage: "execution", frequency: 1, impact: 2 }],
  })], VOCAB);
  assert.equal(rows[0].culprit, "review-reject:execution");
  assert.equal(rows[0].kind, "unclassified");
  assert.equal(rows[0].attributed, false);
});

test("an unmeasurable impact stays null and sorts last, never zero", () => {
  const rows = culpritTable([sum({
    impact: [
      { key: "review-reject:execution", event: "review-reject", stage: "execution", frequency: 1, impact: null },
      { key: "re-dispatch:planning", event: "re-dispatch", stage: "planning", frequency: 1, impact: 3 },
    ],
  })], VOCAB);
  assert.equal(rows[0].impact, 3);
  assert.equal(rows[1].impact, null);
});

test("win events go to the wins table and never to the culprits table", () => {
  const summaries = [sum({
    impact: [{ key: "first-round-accept:execution", event: "first-round-accept", stage: "execution", frequency: 3, impact: 9 }],
  })];
  assert.deepEqual(culpritTable(summaries, VOCAB), []);
  const wins = winTable(summaries, VOCAB, []);
  assert.equal(wins[0].occurrences, 3);
  assert.equal(wins[0].impact, 9);
});

test("WIN_EVENTS names the classification once rather than leaving it to each render site", () => {
  assert.ok(WIN_EVENTS.has("gate-pass-clean"));
  assert.ok(WIN_EVENTS.has("first-round-accept"));
  assert.ok(!WIN_EVENTS.has("gate-fail"));
});

test("culprit impact figures come from impactScores and from no second formula", () => {
  // Spec §10 case 10, and the Global Constraint it enforces. The table's dollar figure is
  // compared against impactScores' own output for the same record, so a second formula quietly
  // growing beside it fails here rather than in a report nobody can reconcile.
  const rec = record({
    events: [
      { kind: "event", event: "gate-fail", stage: "execution", task: "1", culprit: "partial-evidence-capture", ts: "2026-07-20T10:00:00.000Z" },
      { kind: "event", event: "gate-fail", stage: "execution", task: "2", culprit: "partial-evidence-capture", ts: "2026-07-20T10:05:00.000Z" },
    ],
  });
  const s = withRecord(rec);
  const expected = impactScores(rec, s.costByStage).find((r) => r.key === "partial-evidence-capture");
  const [row] = culpritTable([s], VOCAB);
  assert.equal(row.impact, expected.impact);
  assert.equal(row.occurrences, expected.frequency);
});

test("the cross-version culprit delta is per-session, so more sessions alone is not a regression", () => {
  // Same culprit, equal per-session impact ($10) on both versions, but version B ran four times
  // as many sessions. The version-over-version delta must read ~0, not the +166% a summed total
  // would show — while the ranking/display impact still reflects the totals (30 + 80).
  const mk = (id, version) => sum({
    id, pluginVersion: version,
    impact: [{ key: "gate-fail:execution", event: "gate-fail", stage: "execution", frequency: 1, impact: 10 }],
    culpritsByKey: { "gate-fail:execution": ["culprit-x"] },
  });
  const a = [1, 2, 3].map((n) => mk(`a${n}`, "0.11.0"));
  const b = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => mk(`b${n}`, "0.12.0"));
  const [row] = culpritTable([...a, ...b], []);
  assert.equal(row.delta.state, "compared");
  assert.ok(Math.abs(row.delta.pct) < 1e-9, `expected ~0 per-session delta, got ${row.delta.pct}`);
  assert.equal(row.impact, 110);   // summed total, ranking value unchanged (GC1)
});

test("lifecycle classifies by occurrence versions against the band", () => {
  const dates = new Map([["0.12.0","2026-08-05"],["0.13.0","2026-08-10"],["0.14.0","2026-08-15"],
    ["0.14.1","2026-08-18"],["0.14.2","2026-08-20"],["0.14.3","2026-08-21"]]);
  const band = recencyBand("0.14.3", dates, 2);  // [0.14.1,0.14.2,0.14.3]
  assert.deepEqual(band, ["0.14.1", "0.14.2", "0.14.3"]);
  assert.equal(lifecycle(["0.14.2","0.14.3"], band, dates), "active");
  assert.equal(lifecycle(["0.14.3"], band, dates), "active");
  assert.equal(lifecycle(["0.12.0","0.14.1"], band, dates), "active"); // one in band
  assert.equal(lifecycle(["0.14.0"], band, dates), "unresolved");      // immediate pre-band
  assert.equal(lifecycle(["0.12.0"], band, dates), "legacy");          // far pre-band
});

test("emitCandidates gives a depth-outlier a version range and formatCandidate renders it", () => {
  const s = sum({ pluginVersion: "0.13.0", startupFloor: { main: [10000] }, medianDepth: 40000 });
  const depth = emitCandidates([s]).find((c) => c.type === "depth-outlier");
  assert.ok(depth, "no depth-outlier candidate");
  assert.deepEqual(depth.versions, ["0.13.0", "0.13.0"]);
  const line = formatCandidate(depth);
  assert.match(line, /versions=\[/);
  assert.match(line, /0\.13\.0/);
});

test("a version-improvement candidate is a win, not a neutral candidate", () => {
  const wins = winTable([sum()], VOCAB, [
    { type: "version-improvement", skill: "execution", version_from: "0.11.0", version_to: "0.12.0", delta_pct: -40, delta_dollars: -12, sessions_sampled: 4 },
    { type: "version-regression", skill: "planning", version_from: "0.11.0", version_to: "0.12.0", delta_pct: 40, delta_dollars: 12, sessions_sampled: 4 },
  ]);
  assert.equal(wins.length, 1);
  assert.match(wins[0].win, /execution/);
  assert.equal(wins[0].impact, 12);
});

test("winCandidates attaches the promotion a version shipped as the cause (D2)", () => {
  const cands = [{ type: "version-improvement", skill: "execution", version_from: "0.11.0",
    version_to: "0.12.0", delta_pct: -40, delta_dollars: -12, sessions_sampled: 4 }];
  const [w] = winCandidates(cands, [{ pluginVersion: "0.12.0", culpritId: "win:cheap-exec" }]);
  assert.deepEqual(w.cause, ["win:cheap-exec"]);
  const [u] = winCandidates(cands, []);
  assert.equal(u.cause, null);
});

const GH_RESPONSE = JSON.stringify([
  { number: 7, title: "[culprit:partial-evidence-capture] evidence capture", labels: [{ name: "from-doctor" }, { name: "culprit:partial-evidence-capture" }], createdAt: "2026-08-01T00:00:00Z", closedAt: "2026-08-07T00:00:00Z", state: "CLOSED" },
  { number: 8, title: "[culprit:reviewer-role-confusion] roles", labels: [{ name: "from-doctor" }, { name: "culprit:reviewer-role-confusion" }], createdAt: "2026-08-03T00:00:00Z", closedAt: null, state: "OPEN" },
]);

function reportsFixture(files) {
  const dir = makeTempDir("doctor-reports-");
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content, "utf8");
  return dir;
}

test("parseDraftedMarkers reads the slug and title out of the marker line", () => {
  const found = parseDraftedMarkers("prose\nDrafted: [culprit:partial-evidence-capture] Evidence capture is partial\nmore prose\n");
  assert.deepEqual(found, [{ slug: "partial-evidence-capture", title: "Evidence capture is partial" }]);
});

test("parseDraftedMarkers ignores prose that merely mentions the word drafted", () => {
  assert.deepEqual(parseDraftedMarkers("We drafted an issue about culprit: things\n"), []);
});

test("the slug stops at the closing bracket rather than swallowing it", () => {
  assert.deepEqual(
    parseDraftedMarkers("Drafted: [culprit:stale-brief] A title with a ] in it\n"),
    [{ slug: "stale-brief", title: "A title with a ] in it" }],
  );
});

test("releaseDates reads a version's date off the dated changelog heading", () => {
  const dates = releaseDates("# Changelog\n\n## 0.12.0 — 2026-08-07\n\n- feat\n\n## 0.11.0 — 2026-08-05\n\n- fix\n");
  assert.equal(dates.get("0.12.0"), "2026-08-07");
  assert.equal(dates.get("0.11.0"), "2026-08-05");
});

test("releaseDates omits an undated heading rather than inventing a date for it", () => {
  assert.equal(releaseDates("# Changelog\n\n## 0.1.0\n\n- feat\n").get("0.1.0"), undefined);
});

test("outerLoop counts the distinct culprits drafted across persisted reports", () => {
  const dir = reportsFixture({
    "2026-08-01-report.md": "Drafted: [culprit:partial-evidence-capture] one\n",
    // The re-drafted culprit below carries the same title as its first marker — culpritTitle is
    // deterministic per slug, so a real re-draft of the same culprit always repeats it verbatim.
    "2026-08-08-report.md": "Drafted: [culprit:reviewer-role-confusion] two\nDrafted: [culprit:partial-evidence-capture] one\n",
  });
  try {
    // Three marker lines, two culprits.
    assert.equal(outerLoop(dir, () => GH_RESPONSE).drafted, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// The marker records drafting rather than posting, so one culprit drafted, declined at a gate and
// drafted again writes two marker lines for what is still one drafted culprit — and a run that
// re-offers a recurring culprit in a later report writes another. Counting lines inflates Drafted
// against Filed, which is the one comparison this section exists to support.
test("a culprit drafted twice counts once, so Drafted cannot outrun Filed by re-drafting", () => {
  const dir = reportsFixture({
    "2026-08-01-report.md":
      "Drafted: [culprit:partial-evidence-capture] Evidence capture is partial\n" +
      "Drafted: [culprit:partial-evidence-capture] Evidence capture is partial\n",
  });
  try {
    assert.equal(outerLoop(dir, () => GH_RESPONSE).drafted, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// D-4: Drafted is an issue count, matching Filed and Resolved. The dedup above still holds — a
// re-drafted culprit is one draft — but the key is the draft, not the culprit alone, so two
// genuinely different issues opened for the same culprit are two drafts.
test("Drafted counts issues: two different issues for one culprit count twice", () => {
  const dir = reportsFixture({
    "2026-08-01-report.md":
      "Drafted: [culprit:friction:x] evidence tail truncated\n" +
      "Drafted: [culprit:friction:x] evidence file missing entirely\n",
  });
  try {
    assert.equal(outerLoop(dir, () => "[]").drafted, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Drafted still counts one draft once when its marker is repeated verbatim", () => {
  const dir = reportsFixture({
    "2026-08-01-report.md":
      "Drafted: [culprit:friction:x] evidence tail truncated\n" +
      "Drafted: [culprit:friction:x] evidence tail truncated\n",
  });
  try {
    assert.equal(
      outerLoop(dir, () => "[]").drafted, 1,
      "one culprit drafted, declined at a gate and drafted again is one draft, not two",
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("outerLoop queries devcycle's upstream, never the ambient repo, and filters by no label", () => {
  const dir = reportsFixture({});
  const seen = [];
  try {
    outerLoop(dir, (args) => { seen.push(args); return GH_RESPONSE; });
    const argv = seen[0];
    const i = argv.indexOf("--repo");
    assert.ok(i !== -1, "gh was invoked without --repo, so it resolves to the host repo");
    assert.equal(argv[i + 1], DEVCYCLE_UPSTREAM);
    assert.ok(argv.includes("--author") && argv.includes("@me"));
    // A label filter can never match for a filer without push access on the upstream: GitHub
    // drops the labels such a user supplies, so the query would return nothing for the very
    // people this loop exists to serve.
    assert.ok(
      !argv.includes("--label"),
      "the query still filters by a label only a maintainer can apply, so Filed reads zero for everyone else",
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a failing gh renders unavailable, never zero", () => {
  const dir = reportsFixture({ "2026-08-01-report.md": "Drafted: [culprit:x] one\n" });
  try {
    const r = outerLoop(dir, () => { const e = new Error("gh: command not found"); e.code = "ENOENT"; throw e; });
    assert.equal(r.filed, "unavailable");
    assert.equal(r.resolved, "unavailable");
    assert.equal(r.medianTurnaroundDays, "unavailable");
    // Drafted comes from local files, so it still renders.
    assert.equal(r.drafted, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("gh returning something that is not JSON renders unavailable rather than throwing", () => {
  const dir = reportsFixture({});
  try {
    assert.equal(outerLoop(dir, () => "gh: not logged in").filed, "unavailable");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a missing reports directory is no drafts, not a crash", () => {
  assert.equal(outerLoop(join(tmpdir(), "doctor-reports-absent-xyz"), () => GH_RESPONSE).drafted, 0);
});

// Spec §12: filed/resolved/turnaround render from a fixture gh response, never from the network.
// The vocabulary is injected on the same principle as the gh runner — references/culprits.json
// carries no `resolved-in:` today, so the resolved and turnaround arithmetic would otherwise run
// in no test at all.
//
// Release dates come from this repo's own CHANGELOG.md, whose 0.12.0 heading is dated
// 2026-08-07; each createdAt below is that date minus the turnaround it is meant to produce.
const TURNAROUND_VOCAB = [
  { slug: "partial-evidence-capture", kind: "friction", "resolved-in": "0.12.0" },
  { slug: "reviewer-role-confusion", kind: "friction", "resolved-in": "0.12.0" },
  { slug: "stale-brief", kind: "friction", "resolved-in": "0.12.0" },
  { slug: "fixed-but-unreleased", kind: "friction", "resolved-in": "99.0.0" },
  { slug: "still-open", kind: "friction" },
];

// A slug of null is an issue the author opened by hand: no `[culprit:…]` title prefix, and so no
// business in a count of what this report produced. The query carries no label filter any more,
// so every issue the author ever opened on the upstream comes back and the title is what sorts
// them.
const issue = (number, slug, createdAt) => ({
  number,
  title: slug ? `[culprit:${slug}] an issue` : "an issue this author filed by hand",
  labels: slug ? [{ name: "from-doctor" }, { name: `culprit:${slug}` }] : [],
  createdAt,
  closedAt: null,
  state: "OPEN",
});

const TURNAROUND_ISSUES = JSON.stringify([
  issue(1, "partial-evidence-capture", "2026-08-05T00:00:00Z"), // 2 days to 0.12.0
  issue(2, "reviewer-role-confusion", "2026-07-28T00:00:00Z"), // 10 days to 0.12.0
  issue(3, "stale-brief", "2026-07-08T00:00:00Z"), // 30 days to 0.12.0
  issue(4, "fixed-but-unreleased", "2026-08-01T00:00:00Z"), // resolved, but 99.0.0 has no date
  issue(5, "still-open", "2026-08-01T00:00:00Z"), // no resolved-in
  issue(6, null, "2026-08-01T00:00:00Z"), // not from this report at all
]);

test("outerLoop counts the issues this report produced, resolves the ones the vocabulary marks fixed, and medians their turnaround", () => {
  const dir = reportsFixture({});
  try {
    const r = outerLoop(dir, () => TURNAROUND_ISSUES, TURNAROUND_VOCAB);
    // Five of the six carry the title prefix; the hand-filed one is not this report's work.
    assert.equal(r.filed, 5);
    // The three dated ones plus the one fixed in an undated release; the other two are not fixed.
    assert.equal(r.resolved, 4);
    // Median of 2, 10 and 30 days — not their mean, which would be 14.
    assert.equal(r.medianTurnaroundDays, 10);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// The filer this loop exists to serve has no push access on the upstream, so their issue carries
// no labels at all — GitHub drops the ones they supply. Everything the section counts therefore
// has to be readable from the title, which is the one part of the draft they can always set.
test("an issue filed with no labels still counts and still resolves, read from its title", () => {
  const dir = reportsFixture({});
  const unlabelled = JSON.stringify([{
    number: 9, title: "[culprit:partial-evidence-capture] evidence capture",
    labels: [], createdAt: "2026-08-05T00:00:00Z", closedAt: null, state: "OPEN",
  }]);
  try {
    const r = outerLoop(dir, () => unlabelled, TURNAROUND_VOCAB);
    assert.equal(r.filed, 1);
    assert.equal(r.resolved, 1);
    assert.equal(r.medianTurnaroundDays, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an issue whose culprit is not marked fixed is excluded, never counted as an infinite turnaround", () => {
  const dir = reportsFixture({});
  try {
    const r = outerLoop(dir, () => JSON.stringify([issue(5, "still-open", "2026-08-01T00:00:00Z")]), TURNAROUND_VOCAB);
    assert.equal(r.filed, 1);
    assert.equal(r.resolved, 0);
    // null, not 0 and not "unavailable": gh answered, and no resolved culprit had a dated release.
    assert.equal(r.medianTurnaroundDays, null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("gh answering with JSON that is not a list of issues renders unavailable, never a count", () => {
  const dir = reportsFixture({});
  try {
    const r = outerLoop(dir, () => JSON.stringify({ message: "Not Found" }), TURNAROUND_VOCAB);
    assert.equal(r.filed, "unavailable");
    assert.equal(r.resolved, "unavailable");
    assert.equal(r.medianTurnaroundDays, "unavailable");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("compiled knowledge renders no rows and says why when no record carries a rung", () => {
  // A promotion parsed by readPromotions but predating rung: is a record with rung === null — it
  // contributes no row, and the note still names what fills the table in.
  const ck = compiledKnowledge([
    { culpritId: null, rung: null, pluginVersion: "0.12.0", lifecycle: null },
  ]);
  assert.deepEqual(ck.rows, []);
  assert.match(ck.note, /rung/);
});

test("compiled knowledge on no promotions renders the same no-data state", () => {
  const ck = compiledKnowledge([]);
  assert.deepEqual(ck.rows, []);
  assert.match(ck.note, /rung/);
});

test("compiled knowledge groups landed lessons by version and rung, excluding retired records", () => {
  const ck = compiledKnowledge([
    { culpritId: "friction:a", rung: "r2", pluginVersion: "0.12.0", lifecycle: null },
    { culpritId: "friction:b", rung: "r2", pluginVersion: "0.12.0", lifecycle: null },
    { culpritId: "friction:c", rung: "r3", pluginVersion: "0.12.0", lifecycle: null },
    // A retired lesson is a lifecycle record: counted as retired, never as a standing lesson.
    { culpritId: "friction:a", rung: "r2", pluginVersion: "0.12.0", lifecycle: "retirement", landed: "2026-07-01", at: "2026-08-10" },
  ]);
  const r2 = ck.rows.find((r) => r.rung === "r2");
  assert.equal(r2.version, "0.12.0");
  assert.equal(r2.lessons, 2);
  assert.ok(ck.rows.some((r) => r.rung === "r3" && r.lessons === 1));
});

// --- the markdown report ---

// A real fixture promotions set + journal, run through the shared verification engine so the
// "Previously promoted" section renders engine output rather than a mock. r2 recurred (escalates),
// r1 held, r1 unobserved (no event has ever carried its id), r2 unmeasurable (no run after it landed),
// r3 broken (a verify command that exits non-zero) — one of each verdict word the section renders. recurred-one is a
// journal-recurrence culprit, the only shape the engine escalates.
const PROMOTED_PROMOTIONS = [
  { culpritId: "friction:recurred-one", rung: "r2", landed: "2026-07-01", verify: "journal-recurrence", lifecycle: null, aliases: [] },
  { culpritId: "friction:held-one", rung: "r1", landed: "2026-07-01", lifecycle: null, aliases: [] },
  { culpritId: "friction:silent-one", rung: "r1", landed: "2026-07-01", lifecycle: null, aliases: [] },
  { culpritId: "friction:unmeasured-one", rung: "r2", landed: "2026-08-20", lifecycle: null, aliases: [] },
  { culpritId: "friction:broken-one", rung: "r3", verify: "false", landed: "2026-07-01", lifecycle: null, aliases: [] },
];
// recurred-one recurs enough times to clear the culprit recurrence bar, so it escalates on the
// recurrence floor alone — the count is read from the policy, never hardcoded, so it tracks the bar.
const PROMOTED_JOURNAL = [
  ...Array.from({ length: readPolicy().culpritRecurrenceBar }, (_, i) => ({
    event: "gate-fail", culprit: "recurred-one",
    ts: `2026-07-${String(15 + i).padStart(2, "0")}T10:00:00.000Z`, runId: `run-${i + 1}`,
  })),
  // Before held-one landed: proves its id can reach the journal, which is what makes it held.
  { event: "gate-fail", culprit: "held-one", ts: "2026-06-15T10:00:00.000Z", runId: "run-0" },
];
const PROMOTED_VERIFICATION = verify(PROMOTED_PROMOTIONS, PROMOTED_JOURNAL, "0.14.0", { runCheck: defaultRunCheck });

const ctx = (over = {}) => ({
  repo: "devcycle", today: "2026-08-13", scope: "every devcycle-tagged session",
  previousSummaries: null, vocab: VOCAB, promotions: [],
  outerLoop: { drafted: 0, draftedSince: "0.13.0", filed: "unavailable", resolved: "unavailable", medianTurnaroundDays: "unavailable" },
  compiledKnowledge: { rows: [], note: "No data yet — this table fills in from the release that records `rung:` on promotion records." },
  verification: PROMOTED_VERIFICATION,
  ...over,
});

// Two versions in the recency band, two same-shaped runs on each — the smallest corpus that
// yields one At-a-glance step. Shared by every test that needs a rendered step.
const matchedGlanceRuns = () => {
  const dates = releaseDates(readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8"));
  const band = recencyBand(installedVersion(), dates);
  const [vOld, vNew] = [band.at(-2), band.at(-1)];
  const workload = { requestKind: "feature", insertions: 100, deletions: 100, plannedTaskCount: 3 };
  const run = (id, version, cost) => sum({
    id, runId: id.padEnd(16, "0"), pluginVersion: version, profile: "thorough",
    costUSD: cost, mainTurns: 10, subagentTurns: 4, medianDepth: 40000, workload,
  });
  return { vOld, vNew, runs: [run("o1", vOld, 10), run("o2", vOld, 10), run("n1", vNew, 12), run("n2", vNew, 12)] };
};

test("both playbook anchors render, in their specified positions", () => {
  const out = renderReport([sum()], ctx());
  const at = (needle) => out.indexOf(needle);
  assert.ok(at("<!-- devcycle:highlights -->") !== -1, "the highlights anchor is missing");
  assert.ok(at("<!-- devcycle:findings -->") !== -1, "the findings anchor is missing");
  // At a glance sits between the caveat block and Highlights; Highlights before Cost by version.
  assert.ok(at("## Read this first") < at("## At a glance"));
  assert.ok(at("## At a glance") < at("<!-- devcycle:highlights -->"));
  assert.ok(at("<!-- devcycle:highlights -->") < at("## Cost by version"));
  // Findings sits between Compiled knowledge and the Appendix.
  assert.ok(at("## Compiled knowledge") < at("<!-- devcycle:findings -->"));
  assert.ok(at("<!-- devcycle:findings -->") < at("## Appendix"));
});

test("the section order is fixed", () => {
  const out = renderReport([sum()], ctx());
  const order = [
    "# Doctor Report", "## Read this first", "## At a glance", "## Highlights",
    "## Overview", "## Trend summary", "## Workload (observed)", "## Cost by version",
    "## Cost by stage", "### Cost by stage (this window)", "## Outcome (observed)",
    "## Your culprits", "### Compliance",
    "## Your wins", "## Cost anomalies", "## Previously promoted — did it hold",
    "## Compiled knowledge", "## Findings", "## Appendix",
  ];
  const positions = order.map((h) => out.indexOf(h));
  assert.ok(positions.every((p) => p !== -1), `a section is missing: ${order.filter((h, i) => positions[i] === -1)}`);
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), "sections are out of order");
});

test("the markdown report drops Outer loop and the resolved-in lines; --json keeps both", () => {
  const verification = {
    scoreboard: [], candidates: { escalation: [], retirement: [] },
    resolvedIn: [{ culpritId: "partial-evidence-capture", resolvedIn: "0.12.0", verdict: "held", runsObserved: 2 }],
  };
  const out = renderReport([sum()], ctx({ verification }));
  assert.ok(!out.includes("## Outer loop"), "the Outer loop section still renders");
  assert.ok(!/resolved in 0\.12\.0/.test(out), "a resolved-in line still renders");
  assert.match(out, /_No promoted lesson has been measured against a run yet\._/);
  const json = buildJsonReport([sum()], ctx({ verification }));
  assert.equal(json.outer_loop.drafted, 0);
  assert.equal(json.verification.resolvedIn[0].verdict, "held");
});

test("the culprit table names the slug, marks an unattributed key, and carries no Kind column", () => {
  const out = renderReport([sum({
    impact: [
      { key: "partial-evidence-capture", event: "gate-fail", stage: "execution", frequency: 2, impact: 6 },
      { key: "review-reject:execution", event: "review-reject", stage: "execution", frequency: 1, impact: 2 },
    ],
    culpritsByKey: { "partial-evidence-capture": ["partial-evidence-capture"] },
  })], ctx());
  const table = out.slice(out.indexOf("## Your culprits"), out.indexOf("### Compliance"));
  assert.match(table, /^\| Culprit \| Cost \(observed\) \|/m, "the header must start with Culprit then Cost");
  assert.ok(!/\| Kind \|/.test(table), "the Kind column still renders");
  assert.match(table, /^\| partial-evidence-capture \| \$6\.00 \|/m);
  assert.match(table, /^\| review-reject:execution \(unattributed\) \| \$2\.00 \|/m);
  assert.match(table, /^_Priced by references\/impact-scoring\.md's formula; "unmeasurable" could not be priced and is not \$0\._$/m);
});

test("the report leads with an At a glance workload-adjusted step, carrying its confidence", () => {
  const { vOld, vNew, runs } = matchedGlanceRuns();
  const out = renderReport(runs, ctx());
  const at = (needle) => out.indexOf(needle);
  assert.ok(at("## At a glance") !== -1, "the At a glance section is missing");
  assert.ok(at("## Read this first") < at("## At a glance"));
  assert.ok(at("## At a glance") < at("## Highlights"));
  const glance = out.slice(at("## At a glance"), at("## Highlights"));
  assert.match(glance, new RegExp(`${vOld}→${vNew}`), "the matched step is missing");
  assert.match(glance, /\+20\.0%/, "the cost delta is missing");
  assert.match(glance, /\blow\b/, "the confidence label is missing");
});

test("the At a glance percentage column carries no $ glyph over a percent (issue #114)", () => {
  const out = renderReport(matchedGlanceRuns().runs, ctx());
  const glance = out.slice(out.indexOf("## At a glance"), out.indexOf("## Highlights"));
  assert.ok(!/workload-adj \$ Δ/.test(glance), "a $ glyph still sits over the percentage cell");
  assert.match(glance, /workload-adj cost Δ% \(derived\)/, "the honest percentage header is missing");
});

test("an empty At a glance explains itself from the data instead of printing a placeholder row", () => {
  const out = renderReport([sum()], ctx());
  const glance = out.slice(out.indexOf("## At a glance"), out.indexOf("## Highlights"));
  assert.match(glance, /^No matched cohorts: 0 workload-bearing runs across 0 versions in the band; a row needs ≥2 same-shaped runs on two adjacent releases\.$/m);
  assert.ok(!/_No rows:/.test(glance), "the At a glance placeholder row still renders");
});

test("the cost-by-stage cell carries its sample count", () => {
  const out = renderReport([...threeOf("0.11.0", 10), ...threeOf("0.12.0", 5)], ctx());
  assert.match(out, /\| execution \| \$10\.00 \(n=3\) \| \$5\.00 \(n=3\) \| down \|/);
});

test("the cost-by-stage table says how much of each stage's money is forward-filled", () => {
  const out = renderReport([
    ...threeOf("0.11.0", 10),
    ...threeOf("0.12.0", 10).map((s, i) => (i === 0 ? { ...s, attributionSource: "forward-filled" } : s)),
  ], ctx());
  const stage = out.slice(out.indexOf("## Cost by stage"), out.indexOf("### Cost by stage (this window)"));
  assert.match(stage, /\| Forward-filled \(derived\) \|/);
  assert.match(stage, /^\| execution \| \$10\.00 \(n=3\) \| \$10\.00 \(n=3\) \| flat \| 17% \|$/m);
  const none = renderReport(threeOf("0.12.0", 10), ctx());
  assert.match(none, /^\| execution \| \$10\.00 \(n=3\) \| insufficient data \(n=3→3\) \| — \|$/m);
});

test("changelogEntry returns a version's body bullets, or null when absent", () => {
  const cl = "# Changelog\n\n## 0.12.0 — 2026-08-07\n\n- feat(x): a thing\n- fix(y): another\n\n## 0.11.0 — 2026-08-05\n\n- fix\n";
  assert.deepEqual(changelogEntry(cl, "0.12.0"), ["- feat(x): a thing", "- fix(y): another"]);
  assert.equal(changelogEntry(cl, "0.9.9"), null);
});

test("regressionAttribution cites the changelog only when no promotion explains the regression (QC4)", () => {
  const cl = "# Changelog\n\n## 0.12.0 — 2026-08-07\n\n- feat(x): a thing\n";
  const candidate = { type: "version-regression", skill: "planning", version_from: "0.11.0", version_to: "0.12.0" };
  // No matching promotion → a correlational citation of the version's own entry.
  const attr = regressionAttribution(candidate, [], cl);
  assert.equal(attr.correlational, true);
  assert.equal(attr.version, "0.12.0");
  assert.deepEqual(attr.entry, ["- feat(x): a thing"]);
  // A promotion that shipped a culprit fix for the regressed-to version → revertCandidates owns it.
  assert.equal(regressionAttribution(candidate, [{ pluginVersion: "0.12.0", culpritId: "a-culprit" }], cl), null);
});

// A version-regression the plugin's own promotions do not explain regresses "around the time of" a
// release; the render cites that release's changelog entry, labelled correlational and lower
// confidence than a revertCandidates hit (issue D1, QC4).
const REGRESSION_CORPUS = [
  sum({ id: "o1", pluginVersion: "0.11.0", costByStage: { planning: 1 }, costUSD: 1 }),
  sum({ id: "o2", pluginVersion: "0.11.0", costByStage: { planning: 1 }, costUSD: 1 }),
  sum({ id: "o3", pluginVersion: "0.11.0", costByStage: { planning: 1 }, costUSD: 1 }),
  sum({ id: "n1", pluginVersion: "0.12.0", costByStage: { planning: 10 }, costUSD: 10 }),
  sum({ id: "n2", pluginVersion: "0.12.0", costByStage: { planning: 10 }, costUSD: 10 }),
  sum({ id: "n3", pluginVersion: "0.12.0", costByStage: { planning: 10 }, costUSD: 10 }),
];

test("a version-regression with no explaining promotion carries a correlational changelog citation", () => {
  const out = renderReport(REGRESSION_CORPUS, ctx());
  const anomalies = out.slice(out.indexOf("## Cost anomalies"), out.indexOf("## Previously promoted"));
  assert.match(anomalies, /- CANDIDATE: version-regression skill=planning 0\.11\.0->0\.12\.0/);
  assert.match(anomalies, /↳ correlated change \(unverified\):/);
});

test("a version-regression a promotion already explains carries no correlational citation", () => {
  const out = renderReport(REGRESSION_CORPUS, ctx({ promotions: [{ pluginVersion: "0.12.0", culpritId: "a-culprit" }] }));
  const anomalies = out.slice(out.indexOf("## Cost anomalies"), out.indexOf("## Previously promoted"));
  assert.match(anomalies, /- CANDIDATE: version-regression skill=planning 0\.11\.0->0\.12\.0/);
  assert.ok(!/↳ correlated change \(unverified\):/.test(anomalies), "revertCandidates owns a promotion-sourced regression; no correlational line");
});

// A detected win (a version-improvement) is no longer dropped: after the wins table the report
// renders a positive Actionability line pointing at /devcycle:learn to mine WHY it improved, and
// names the promotion that shipped with the improved version as the (correlational) cause (D2, QC4).
const IMPROVEMENT_CORPUS = [
  sum({ id: "o1", pluginVersion: "0.11.0", costByStage: { execution: 10 }, costUSD: 10 }),
  sum({ id: "o2", pluginVersion: "0.11.0", costByStage: { execution: 10 }, costUSD: 10 }),
  sum({ id: "o3", pluginVersion: "0.11.0", costByStage: { execution: 10 }, costUSD: 10 }),
  sum({ id: "n1", pluginVersion: "0.12.0", costByStage: { execution: 5 }, costUSD: 5 }),
  sum({ id: "n2", pluginVersion: "0.12.0", costByStage: { execution: 5 }, costUSD: 5 }),
  sum({ id: "n3", pluginVersion: "0.12.0", costByStage: { execution: 5 }, costUSD: 5 }),
];

test("a detected win renders an investigate & generalize Actionability line citing its promotion (D2)", () => {
  const out = renderReport(IMPROVEMENT_CORPUS, ctx({ promotions: [{ pluginVersion: "0.12.0", culpritId: "win:cheap-exec" }] }));
  const wins = out.slice(out.indexOf("## Your wins"), out.indexOf("## Cost anomalies"));
  assert.match(wins, /Actionability — .*investigate & generalize/);
  assert.match(wins, /\/devcycle:learn/);
  assert.match(wins, /execution 0\.11\.0→0\.12\.0/);
  assert.match(wins, /shipped: win:cheap-exec/);
});

test("a detected win with no explaining promotion still surfaces, marked unattributed (D2)", () => {
  const out = renderReport(IMPROVEMENT_CORPUS, ctx());
  const wins = out.slice(out.indexOf("## Your wins"), out.indexOf("## Cost anomalies"));
  assert.match(wins, /Actionability — .*investigate & generalize/);
  assert.match(wins, /unattributed — investigate manually/);
});

// A win produced by a model's absence from the price table is not a win: the cheaper median may be
// the missing requests. The mark reaches both places the report names the win.
const improvementWithExcluded = () => IMPROVEMENT_CORPUS.map((s) =>
  s.id === "n1" ? { ...s, unpriced: { "claude-zephyr-9": 2 } } : s);
const winsSection = (text) => text.slice(text.indexOf("## Your wins"), text.indexOf("## Cost anomalies"));

test("an improvement whose cohorts exclude requests is marked inferred in the wins table and the Actionability line", () => {
  const wins = winsSection(renderReport(improvementWithExcluded(), ctx()));
  const mark = "\\(inferred: 2 requests on a model with no exact price excluded\\)";
  assert.match(wins, new RegExp(`\\| execution 0\\.11\\.0→0\\.12\\.0 ${mark} \\|`));
  assert.match(wins, new RegExp(`Actionability — .*0\\.12\\.0 improvement .*${mark}`));
  assert.equal(winTable(improvementWithExcluded(), [], emitCandidates(improvementWithExcluded()))[0].inferred,
    "2 requests on a model with no exact price excluded");
});

test("a clean improvement is shown without any inferred mark", () => {
  const wins = winsSection(renderReport(IMPROVEMENT_CORPUS, ctx()));
  assert.match(wins, /execution 0\.11\.0→0\.12\.0/);
  assert.doesNotMatch(wins, /inferred/);
});

test("the report renders observed workload and outcome families, each metric tagged observed", () => {
  const workload = {
    requestKind: "feature", filesChanged: 4, insertions: 80, deletions: 20,
    plannedTaskCount: 3, waveCount: 2,
  };
  const quality = {
    tasks: 3, reviewRounds: 2, retries: 1, blockingFindings: 0,
    conformanceFailures: 0, roundsPerTask: 0.67,
  };
  const runId = "r1".padEnd(16, "0");
  const out = renderReport([
    sum({ id: "r1aaaaaa", runId, pluginVersion: "0.12.0", profile: "thorough",
      costUSD: 10, mainTurns: 10, subagentTurns: 4, medianDepth: 40000, workload, quality }),
    sum({ id: "r1bbbbbb", runId, pluginVersion: "0.12.0", profile: "thorough",
      costUSD: 8, mainTurns: 8, subagentTurns: 3, medianDepth: 40000, workload, quality }),
  ], ctx());
  const at = (n) => out.indexOf(n);
  assert.ok(at("## Workload (observed)") !== -1, "the Workload (observed) section is missing");
  assert.ok(at("## Outcome (observed)") !== -1, "the Outcome (observed) section is missing");
  // Workload family: raw counts, tagged observed, the changed-lines total actually rendered.
  const wl = out.slice(at("## Workload (observed)"), at("## Cost by version"));
  assert.match(wl, /Changed lines \(observed\)/, "the changed-lines column is untagged or missing");
  assert.match(wl, /Tasks \(observed\)/, "the tasks column is untagged or missing");
  assert.match(wl, /\| 100 \|/, "the raw changed-lines figure (80+20) is not rendered");
  // Outcome family: raw verdicts/counts, tagged observed.
  const oc = out.slice(at("## Outcome (observed)"), at("## Your culprits"));
  assert.match(oc, /Conformance pass \(observed\)/, "the conformance column is untagged or missing");
  assert.match(oc, /Review rounds \(observed\)/, "the review-rounds column is untagged or missing");
});

test("every rendered metric column in the pre-existing tables is tagged observed or derived (spec C3)", () => {
  // Cost by version, Cost by stage (+ its window sibling), and Your culprits predate the
  // observed/derived convention; this pins that the whole report now meets it, not just the
  // two new observed families. Dimension/key columns (Version, Profile, Stage, Culprit, Kind)
  // stay untagged on purpose.
  const out = renderReport([sum()], ctx());
  const version = out.slice(out.indexOf("## Cost by version"), out.indexOf("## Cost by stage"));
  assert.match(version, /\| Sessions \(observed\) \| Cycles \(observed\) \| Median \$\/cycle \(derived\) \|/,
    "Sessions/Cycles/Median $/cycle are not tagged");
  assert.match(version, /Δ vs previous \(derived\)/, "Δ vs previous is not tagged");
  assert.match(version, /\| Turns\/task \(derived\) \| Exec main turns\/task \(derived\) \| Δ vs previous \(derived\) \|/,
    "Exec main turns/task is missing, untagged, or not beside Turns/task");
  assert.match(version, /Priciest stage \(derived\)/, "Priciest stage is not tagged");
  assert.match(version, /Median depth \(derived\)/, "Median depth is not tagged");
  assert.match(version, /Quality \(derived\)/, "Quality is not tagged");
  assert.match(version, /Shipped \(observed\)/, "Shipped is not tagged");

  const stage = out.slice(out.indexOf("## Cost by stage"), out.indexOf("### Cost by stage (this window)"));
  assert.match(stage, /\| Trend \(derived\) \|/, "Cost by stage's Trend column is not tagged");
  assert.match(stage, /\| Forward-filled \(derived\) \|/, "Cost by stage's Forward-filled column is not tagged");
  assert.ok(
    stage.includes(
      "_Dollar cells are derived per-version medians; Trend is derived. Forward-filled is the " +
        "share of the stage's settled dollars whose stage was inferred from the transcript rather " +
        "than read off a run record._",
    ),
    "the Cost by stage caption is missing",
  );

  const window = out.slice(
    out.indexOf("### Cost by stage (this window)"),
    out.indexOf("## Outcome (observed)"),
  );
  assert.match(
    window,
    /\| Cost \(observed\) \| Requests main\/sub \(observed\) \| % of window \(derived\) \| Median depth \(derived\) \| Trend vs previous window \(derived\) \|/,
    "Cost by stage (this window) columns are not tagged",
  );

  const culprits = out.slice(out.indexOf("## Your culprits"), out.indexOf("### Compliance"));
  assert.match(
    culprits,
    /\| Cost \(observed\) \| Occurrences \(observed\) \| Δ vs previous \(derived\) \| Trend \(derived\) \| Versions \(observed\) \| Lifecycle \(derived\) \|/,
    "Your culprits columns are not tagged",
  );
});

test("compliance candidates carry a session count like version-regression (#128)", () => {
  const out = renderReport([
    sum({ id: "z", pluginVersion: "0.12.0",
      complianceCandidates: [{ type: "inherited-model", inherited: 2, total: 5, sessions_sampled: 1 }] }),
  ], ctx());
  assert.match(out, /CANDIDATE: inherited-model inherited=2\/5 sessions=1 versions=\[0\.12\.0\.\.0\.12\.0\]/);
});

test("compliance candidates render one aggregated line per type across sessions (#128)", () => {
  const out = renderReport([
    sum({ id: "s1", pluginVersion: "0.12.0",
      complianceCandidates: [{ type: "inherited-model", inherited: 2, total: 5, sessions_sampled: 1 }] }),
    sum({ id: "s2", pluginVersion: "0.12.0",
      complianceCandidates: [{ type: "inherited-model", inherited: 3, total: 4, sessions_sampled: 1 }] }),
  ], ctx());
  const lines = out.split("\n").filter((l) => l.includes("CANDIDATE: inherited-model"));
  assert.equal(lines.length, 1, "two sessions of one type must render ONE aggregated candidate line");
  assert.match(lines[0], /inherited-model inherited=5\/9 sessions=2/);
});

test("the Workload (observed) warning counts cycles, and missing-workload candidates of the same requestKind collapse to one line (#128)", () => {
  const mk = (id, commits) => sum({ id, pluginVersion: "0.12.0",
    complianceCandidates: [{ type: "missing-workload", commits, requestKind: "feature", sessions_sampled: 1 }] });
  const out = renderReport([mk("m1", 1), mk("m2", 2)], ctx());
  assert.match(out, /> 2 cycle\(s\) committed work but recorded no workload/);
  const lines = out.split("\n").filter((l) => l.includes("CANDIDATE: missing-workload"));
  assert.equal(lines.length, 1, "two cycles of the same requestKind must render ONE aggregated candidate line, not two n=1 lines");
  assert.match(lines[0], /missing-workload commits=3 requestKind=feature cycles=2/);
});

test("every section carries a one-line gloss", () => {
  const out = renderReport([sum()], ctx());
  // Each `## ` or `### ` heading (except the two anchored ones, whose gloss precedes the
  // anchor, and the H1) is followed within three lines by an italic gloss line.
  const lines = out.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!/^#{2,3} /.test(lines[i])) continue;
    const window = lines.slice(i + 1, i + 4).join("\n");
    assert.match(window, /^\s*\*.+\*\s*$/m, `no gloss under "${lines[i]}"`);
  }
  assert.ok(!lines.some((l) => l.trim() === "*undefined*"), "a section rendered *undefined* as its gloss");
});

test("the report renders no path, no session id, and no machine identity", () => {
  const out = renderReport([sum()], ctx());
  assert.ok(!/\/Users\/|\/home\//.test(out), "the report leaked a home-directory path");
  assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(out), "the report leaked a session id");
});

// Spec §5's coverage fixture. Every metric class the report can render has to actually render a
// row here, or the coverage test below degrades into asserting that headings exist. Two adjacent
// version cohorts (so the version comparisons fire), one dear outlier session, one in-flight
// session, one session carrying the appendix's raw aggregates, one carrying a win, and one
// carrying a compliance breach.
const coverageSession = (over = {}) => sum({
  profile: "thorough", knobs: { gitPolicy: "open-pr" },
  turns: 20, mainTurns: 15, subagentTurns: 5, maxDepth: 60000,
  turnsByStage: { execution: { main: 10, subagent: 4 }, planning: { main: 5, subagent: 1 } },
  models: { "claude-opus-5": 1 }, tools: { Read: 2 },
  ...over,
});

// Quality is rendered in three cohort tables, and every one of them read "unavailable (no run
// record)" while the corpus carried no quality signal at all — so nothing pinned the column and
// deleting it broke no test. One session carries a real signal; these are the figures it makes
// each of those three tables render.
const COVERAGE_QUALITY_TEXT = "1.5 rounds/task (2 tasks, 1 retries, 4 blocking, 1 conformance fail)";

const COVERAGE_CORPUS = [
  // 0.11.0: the baseline cohort the 0.12.0 comparisons are taken against.
  ...[1, 2, 3].map((n) => coverageSession({
    id: `1111111${n}`, pluginVersion: "0.11.0",
    costUSD: 11, costByStage: { execution: 10, planning: 1 },
    costByModel: { "claude-opus-5": 11 }, costByAgentType: { main: 8, subagent: 3 },
  })),
  // execution got cheaper (a win), planning got dearer (an anomaly).
  coverageSession({
    id: "22222221", costUSD: 15, costByStage: { execution: 5, planning: 10 },
    costByModel: { "claude-opus-5": 15 }, costByAgentType: { main: 12, subagent: 3 },
    bandCounts: { "0-50k": 2, "50-100k": 1 },
    startupFloor: { main: [12000], subagent: [4000] },
    carryWeighted: { Read: 900, Bash: 400 },
    dispatches: { total: 5, withoutModel: 2 },
    unpriced: { "some-unpriced-model": 3 },
    // Its unpriced requests worked in a stage nothing was paid for: a window row at $0.0000, no Overview row.
    turnsByStage: { execution: { main: 10, subagent: 4 }, planning: { main: 2, subagent: 1 }, "branch-review": { main: 3, subagent: 0 } },
    attributionSource: "forward-filled",
    cacheBand: { point: 4, low: 3, high: 6, fallbackShare: 0.5, collapsed: false },
    impact: [{ key: "partial-evidence-capture", event: "gate-fail", stage: "execution", frequency: 2, impact: 6 }],
    culpritsByKey: { "partial-evidence-capture": ["partial-evidence-capture"] },
    complianceCandidates: [{ type: "inherited-model", inherited: 2, total: 5, sessions_sampled: 1 }],
  }),
  coverageSession({
    id: "22222222", costUSD: 15, costByStage: { execution: 5, planning: 10 },
    impact: [{ key: "first-round-clean-accept", event: "first-round-accept", stage: "execution", frequency: 3, impact: 9 }],
    culpritsByKey: { "first-round-clean-accept": ["first-round-clean-accept"] },
  }),
  coverageSession({
    id: "22222223", costUSD: 15, costByStage: { execution: 5, planning: 10 },
    quality: {
      tasks: 2, reviewRounds: 3, retries: 1, blockingFindings: 4,
      conformanceFailures: 1, roundsPerTask: 1.5,
    },
  }),
  // Far dearer than its peers for the same stage: the cost outlier.
  coverageSession({ id: "22222224", costUSD: 100, costByStage: { execution: 100 } }),
  coverageSession({ id: "33333333", costUSD: 2, costByStage: { execution: 2 }, inFlight: true }),
];

test("every legacy line-class still has a home in the rendered report", () => {
  // Spec §5's coverage test: a future change that silently drops a metric fails here rather
  // than passing review. Every needle is a rendered value, never a heading — a heading is
  // emitted unconditionally, so a needle pointed at one survives the deletion of the metric
  // underneath it.
  const out = renderReport(COVERAGE_CORPUS, ctx());
  for (const needle of [
    // Header
    "· Total cost: $180.00 ·",
    // Read this first
    "- UNPRICED MODEL: some-unpriced-model (3 requests)",
    "- Cache-write cost $4.00 (inferred: cache-write TTL, range $3.00–$6.00; 50.0% of cache-write tokens lack a TTL split).",
    "- 1 session(s) have inferred stage costs — predates run records",
    "- 1 session(s) still in flight (newest record < 30 min old) — in-flight sessions have only part of their cost recorded",
    // Cost by version — the whole row, out to its last cell: a needle that stopped at the depth
    // column still matched after the Quality and Shipped columns were deleted.
    `| 0.12.0 (inferred: 3 requests on a model with no exact price excluded) | thorough | 4 | 4 | $15.00 | $0.2000 | $6.65 | — | — | not compared (⚠ unpriced) | execution | 40000 | ${COVERAGE_QUALITY_TEXT} | — |`,
    // Cost by stage, across versions and within this window
    "| execution | $10.00 (n=3) | $5.00 (n=4) | down | 3% |",
    "| execution | $147.00 | 80/32 | 81.7% | 40000 | n/a (no window) |",
    // Your culprits — out to the row's end, for the same reason as the cohort row above: a
    // needle that stopped at the Δ column still matched after the Trend column was deleted.
    "| partial-evidence-capture | $6.00 | 2 | first seen | insufficient data | 0.12.0..0.12.0 | legacy |",
    // Compliance — now version-scoped from the source session (spec C5)
    "- CANDIDATE: inherited-model inherited=2/5 sessions=1 versions=[0.12.0..0.12.0]",
    // Your wins: a win event, and a version-over-version improvement
    "| first-round-clean-accept | $9.00 | 3 |",
    "| execution 0.11.0→0.12.0 (inferred: 3 requests on a model with no exact price excluded) | $5.00 | 4 | down |",
    // Cost anomalies, one line per candidate type the report can raise (the global-median
    // cost-outlier is retired — issue #114 — and its role is the matched-cohort EXCESS-COST residual,
    // which this run-less corpus produces no rows for).
    "- CANDIDATE: depth-outlier dollars=$15.00 sessions=1 versions=[0.12.0..0.12.0] low confidence: n=1",
    // The from->to span is canonical for a version-regression; the redundant versions=[..] is suppressed (item 6c).
    "- CANDIDATE: version-regression skill=planning 0.11.0->0.12.0 delta=+$9.00 (900.0%) dollars=$10.00 sessions=3",
    "- CANDIDATE: unpriced-model model=some-unpriced-model count=3 sessions=1 low confidence: n=1",
    // Appendix
    "claude-opus-5 $48.00",
    "main $36.00, subagent $12.00",
    "0-50k 2, 50-100k 1, 100-150k 0, 150-200k 0, 200-300k 0, 300k+ 0",
    "main median 12000 min 12000 (n=1), subagent median 4000 min 4000 (n=1)",
    "Read 900, Bash 400",
    "5 dispatched, 2 without an explicit model",
    `| 0.12.0 (inferred: 3 requests on a model with no exact price excluded) | 4 | $145.00 | $15.00 | 40000 | ${COVERAGE_QUALITY_TEXT} |`,
    // No session in this fixture carries a runId, so no run projection exists to score (#127).
    "Direction of travel: undetermined (no matched cohort spans two versions with n>=3)",
    "session 22222221 — turns 20 (main 15, subagent 5), depth median 40000 max 60000, cost $15.00, " +
      "models [claude-opus-5], tools [Read:2], quality: unavailable (no run record) " +
      "[stage costs inferred — forward-filled, no run record]",
    // The vintage itself, not the label: a report rendering "prices as of undefined" passed the
    // label-only needle, which is the failure the whole appendix footer exists to prevent.
    `prices as of ${PRICING.asOf}`, // appendix footer
    "forward-filled within each transcript", // the attribution disclosure
    "fraction of the model's context window", // the depth disclosure
  ]) assert.ok(out.includes(needle), `the rendered report dropped "${needle}"`);
  assert.ok(!out.includes("### Cohorts by reviewDepth"), "the reviewDepth cohort appendix is retired");
});

test("the cost-by-stage table names the unknown-version cohort it excluded", () => {
  // stageByVersionTable cannot place "unknown" on a version axis, so it drops that cohort. The
  // render site says so rather than letting the omission read as a clean bill of health.
  const out = renderReport([
    sum({ id: "a", costByStage: { execution: 3 } }),
    sum({ id: "b", pluginVersion: "unknown", costByStage: { execution: 4 } }),
    sum({ id: "c", pluginVersion: "unknown", costByStage: { planning: 1 } }),
  ], ctx());
  const line = "_Excluded from this table: 2 session(s), $5.00 (inferred: no version detectable). " +
    "Their cost is in Total cost by version, in the appendix._";
  assert.ok(out.includes(line), "the excluded unknown-version cohort is not named");
  // Under the across-versions table, not the window one.
  assert.ok(out.indexOf("## Cost by stage") < out.indexOf(line));
  assert.ok(out.indexOf(line) < out.indexOf("### Cost by stage (this window)"));
  // Nothing dropped, nothing claimed: no line at all rather than a zero.
  assert.ok(!renderReport([sum()], ctx()).includes("Excluded from this table"));
});

// Every needle above pins the Shipped cell as `—`, the placeholder an empty shipped list renders
// as — which a deleted cell would produce too. This is the one assertion on a rendered non-empty
// Shipped value, so the column has to actually carry what the promotion record named.
test("the Shipped cell renders the culprit id the version's promotion recorded", () => {
  const out = renderReport([sum(), sum({ id: "b" }), sum({ id: "c" })], ctx({
    promotions: [
      { pluginVersion: "0.12.0", culpritId: "partial-evidence-capture" },
      { pluginVersion: "0.11.0", culpritId: "reviewer-role-confusion" },
    ],
  }));
  assert.ok(
    out.includes(
      "| 0.12.0 | thorough | 3 | 3 | $1.00 | — | — | — | — | first seen | execution | 40000 | " +
        "unavailable (no run record) | partial-evidence-capture |",
    ),
    "the cohort row does not carry the culprit its version shipped",
  );
  // The other version's promotion belongs to its own row and must not bleed into this one.
  assert.ok(!out.includes("reviewer-role-confusion"), "a promotion from another version was rendered here");
});

test("compiled knowledge and the shipped column render empty rather than throwing", () => {
  const out = renderReport([sum()], ctx());
  assert.match(out, /## Compiled knowledge/);
  assert.match(out, /fills in from the release that records/);
  // The Shipped column exists and its cell is the em dash, never a blank that reads as
  // "nothing shipped".
  assert.match(out, /\| Shipped \(observed\) \|/);
});

// The shipped report's own direction-of-travel line. Its only assertion used to sit on
// formatReport, which main() no longer prints — so the line a reader actually sees could have
// been dropped without failing anything.
test("the rendered report states the corpus direction of travel, under the cohort table it summarises", () => {
  // Normalized (#127): the trend only fires within one matched (profile|requestKind|
  // workloadBand) cohort, reliable (n>=3) on both ends — so every run below shares one workload.
  const wl = { requestKind: "feature", insertions: 100, deletions: 100, plannedTaskCount: 3 };
  const run = (id, version, cost) => sum({
    id, runId: id.padEnd(16, "0"), pluginVersion: version, profile: "thorough",
    costUSD: cost, workload: wl,
  });
  const out = renderReport([
    run("a", "0.11.0", 10), run("b", "0.11.0", 10), run("c", "0.11.0", 10),
    run("d", "0.12.0", 5), run("e", "0.12.0", 5), run("f", "0.12.0", 5),
  ], ctx());
  // The Overview states the direction first; the appendix line this test is about is the last one.
  const directionAt = out.lastIndexOf("Direction of travel:");
  assert.ok(directionAt !== -1, "the shipped report states no direction of travel");
  const line = out.slice(directionAt, out.indexOf("\n", directionAt));
  assert.match(line, /Direction of travel: down \(-50\.0% median cost, .+, 0\.11\.0→0\.12\.0\)/);
  assert.ok(out.indexOf("### Total cost by version") < directionAt, "the direction precedes the table it summarises");
  assert.ok(directionAt < out.indexOf("### Per-session detail"));
});

test("one known version is insufficient data, never a flat trend", () => {
  // Even a reliable (n>=3) cohort on a single version cannot show a trend — a trend needs two.
  const wl = { requestKind: "feature", insertions: 10, deletions: 5, plannedTaskCount: 1 };
  const run = (id) => sum({
    id, runId: id.padEnd(16, "0"), pluginVersion: "0.12.0", profile: "thorough",
    costUSD: 1, workload: wl,
  });
  const out = renderReport([run("a"), run("b"), run("c")], ctx());
  assert.ok(out.includes("Direction of travel: undetermined (no matched cohort spans two versions with n>=3)"));
  assert.ok(!out.includes("Direction of travel: insufficient data"));
});

test("an in-flight session cannot set the direction of travel", () => {
  // A part-recorded session carries part of its cost, so letting it count toward a version's
  // reliable-cohort size (n>=3) would report a trend the corpus never reliably made.
  const wl = { requestKind: "feature", insertions: 100, deletions: 100, plannedTaskCount: 3 };
  const run = (id, version, cost, over = {}) => sum({
    id, runId: id.padEnd(16, "0"), pluginVersion: version, profile: "thorough",
    costUSD: cost, workload: wl, ...over,
  });
  const out = renderReport([
    run("a", "0.11.0", 10), run("b", "0.11.0", 10), run("c", "0.11.0", 10),
    run("d", "0.12.0", 5), run("e", "0.12.0", 5),
    run("f", "0.12.0", 90, { inFlight: true }),
  ], ctx());
  assert.ok(out.includes("Direction of travel: undetermined (no matched cohort spans two versions with n>=3)"));
});

test("direction of travel normalizes and never anchors on an n<3 endpoint (#127)", () => {
  // Same workload on every run (mirrors the At-a-glance test :793-814) so runAggregates derives
  // one matched cohort; requestKind/workloadBand come from `workload`, never set directly.
  const wl = { requestKind: "feature", insertions: 100, deletions: 100, plannedTaskCount: 3 };
  const run = (id, version, cost) => sum({
    id, runId: id.padEnd(16, "0"), pluginVersion: version, profile: "thorough",
    costUSD: cost, workload: wl,
  });
  const out = renderReport([
    run("a", "0.10.0", 1), run("b", "0.10.0", 1),                            // n=2 outlier — ignored
    run("c", "0.11.0", 10), run("d", "0.11.0", 10), run("e", "0.11.0", 10),  // n=3 reliable
    run("f", "0.12.0", 13), run("g", "0.12.0", 13), run("h", "0.12.0", 13),  // n=3 reliable, +30%
  ], ctx());
  assert.match(out, /Direction of travel: up \(\+?30\.0% median/);
  assert.doesNotMatch(out, /900\.0%|1200\.0%/);
});

test("an outer-loop query that hits its limit says so rather than under-reporting silently", () => {
  const dir = reportsFixture({});
  const issues = Array.from({ length: 200 }, (_, i) => ({
    number: i + 1, title: `[culprit:friction:x] issue ${i}`, labels: [],
    createdAt: "2026-08-01T00:00:00Z", closedAt: null, state: "open",
  }));
  try {
    const l = outerLoop(dir, () => JSON.stringify(issues));
    assert.equal(l.truncated, true);
    assert.equal(buildJsonReport([sum()], ctx({ outerLoop: l })).outer_loop.truncated, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a query below the limit carries no truncation marker", () => {
  const dir = reportsFixture({});
  const issues = [{
    number: 1, title: "[culprit:friction:x] one", labels: [],
    createdAt: "2026-08-01T00:00:00Z", closedAt: null, state: "open",
  }];
  try {
    const l = outerLoop(dir, () => JSON.stringify(issues));
    assert.equal(l.truncated, false);
    const out = renderReport([sum()], ctx({ outerLoop: l }));
    assert.doesNotMatch(out, /lower bound/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the empty corpus renders a report rather than throwing", () => {
  const out = renderReport([], ctx());
  assert.match(out, /# Doctor Report/);
  assert.match(out, /no sessions matched/i);
});

// The cache-band caveat lines, pinned as whole strings rather than by shape. They are shipped
// prose a reader acts on, and until now neither was asserted anywhere — which is exactly how the
// affirmation came to be dropped from this report while formatReport still emitted it.
const EXACT_LINE = "- Cache-write cost is exact: every cache write in this corpus carries its TTL split.";
const NO_CAVEATS_LINE = "- No caveats apply to this corpus.";
// sum() carries pluginVersion "0.12.0", which predates the run record, so its forward-filled
// caveat is the "predates run records" one of the three splitReason buckets.
const FORWARD_FILLED_LINE =
  "- 1 session(s) have inferred stage costs — predates run records; the session ids " +
  "are in the appendix's per-session detail.";

test("a collapsed cache band affirms the cost is exact even when another caveat applies", () => {
  // The real corpus's shape: the band is collapsed while forward-filled sessions do produce a
  // caveat, so the no-caveat fallback cannot be what carries the exactness claim.
  const out = renderReport([sum({ attributionSource: "forward-filled" })], ctx());
  assert.ok(out.includes(EXACT_LINE), "a collapsed band claimed no exactness");
  assert.ok(out.includes(FORWARD_FILLED_LINE), "the forward-filled caveat is missing");
  assert.ok(!out.includes(NO_CAVEATS_LINE), "the fallback fired although a caveat applies");
});

test("the no-caveat fallback still fires, alongside the exactness affirmation", () => {
  // Reachability: the fallback is keyed off the caveat classes, so an unconditional band line
  // does not turn it into dead code. Both lines render for a corpus with nothing to qualify.
  const out = renderReport([sum()], ctx());
  assert.ok(out.includes(EXACT_LINE), "a collapsed band claimed no exactness");
  assert.ok(out.includes(NO_CAVEATS_LINE), "the no-caveat fallback is unreachable");
});

test("an uncollapsed cache band renders its range and claims no exactness", () => {
  const out = renderReport(
    [sum({ cacheBand: { point: 4, low: 3, high: 6, fallbackShare: 0.5, collapsed: false } })],
    ctx(),
  );
  assert.ok(
    out.includes(
      "- Cache-write cost $4.00 (inferred: cache-write TTL, range $3.00–$6.00; 50.0% of cache-write tokens lack a TTL split).",
    ),
    "the inferred cache-band range is missing",
  );
  assert.ok(!out.includes(EXACT_LINE), "an inferred band was reported as exact");
  assert.ok(!out.includes(NO_CAVEATS_LINE), "an inferred band was reported as carrying no caveat");
});

test("the caveat block splits forward-filled sessions three ways and names each reason", () => {
  const out = renderReport([
    sum({ id: "a", attributionSource: "forward-filled", firstTag: "devcycle:doctor", pluginVersion: "0.19.0" }),
    sum({ id: "b", attributionSource: "forward-filled", pluginVersion: "0.12.0" }),
    sum({ id: "c", attributionSource: "forward-filled", firstTag: "devcycle:cycle", pluginVersion: "0.19.0" }),
    sum({ id: "d", attributionSource: "forward-filled", firstTag: "devcycle:cycle", pluginVersion: "0.19.0" }),
  ], ctx());
  assert.ok(out.includes("- 1 session(s) have inferred stage costs — standalone command (no run by design);"));
  assert.ok(out.includes("- 1 session(s) have inferred stage costs — predates run records;"));
  assert.ok(out.includes("- 2 session(s) have inferred stage costs — record expected, missing;"));
});

// --- the issue draft ---

// repoShape reads the tracked files of a checkout, so the shape under test comes from a tree this
// file builds and owns rather than from whichever checkout the suite happens to run in: one commit,
// JavaScript sources, no package manifest.
let shapeRepo;
before(() => {
  shapeRepo = makeTempDir("doctor-shape-repo-");
  mkdirSync(join(shapeRepo, "scripts"), { recursive: true });
  writeFileSync(join(shapeRepo, "README.md"), "# Fixture\n");
  writeFileSync(join(shapeRepo, "scripts", "tool.mjs"), "export {};\n");
  const identity = ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false"];
  for (const args of [["init", "--quiet"], ["add", "."], ["commit", "--quiet", "-m", "fixture"]]) {
    const res = spawnSync("git", ["-C", shapeRepo, ...identity, ...args], { encoding: "utf8" });
    assert.equal(res.status, 0, `${args[0]}: ${res.stderr}`);
  }
});
after(() => rmSync(shapeRepo, { recursive: true, force: true }));

test("repoShape reports three enums and never a path or a name", () => {
  const shape = repoShape(shapeRepo);
  assert.deepEqual(Object.keys(shape).sort(), ["language", "monorepo", "testRunner"]);
  for (const v of Object.values(shape))
    assert.ok(typeof v === "boolean" || /^[a-z]+$/.test(v), `"${v}" is not an enum`);
});

test("a repo with no package manifest is not a monorepo, has no known test runner and is named by its sources", () => {
  const shape = repoShape(shapeRepo);
  assert.equal(shape.monorepo, false);
  assert.equal(shape.testRunner, "unknown");
  assert.equal(shape.language, "javascript");
});

// A draftable culprit must have been seen inside the recency band, or issueBody's version guard
// refuses it as stale. The installed version is by definition the newest band member, so the draft
// fixtures are pinned to it rather than to a literal that would fall out of band on the next release.
const DRAFT_VERSION = installedVersion();

const draftSummaries = [1, 2, 3].map((n) => sum({
  id: `s${n}`, pluginVersion: DRAFT_VERSION, costUSD: 4, costByStage: { execution: 4 },
  impact: [{ key: "gate-fail:execution", event: "gate-fail", stage: "execution", frequency: 2, impact: 6 }],
  culpritsByKey: { "gate-fail:execution": ["partial-evidence-capture"] },
}));

const draftTables = () => ({
  versionProfile: versionProfileTable(draftSummaries),
  culprits: culpritTable(draftSummaries, VOCAB),
});

test("the issue title and labels follow the fixed form", () => {
  const d = issueBody("partial-evidence-capture", draftSummaries, draftTables(), repoShape(shapeRepo));
  assert.equal(d.title, "[culprit:partial-evidence-capture] Captured evidence covered less than the whole verification gate command.");
  assert.deepEqual(d.labels.sort(), ["culprit:partial-evidence-capture", "from-doctor"]);
});

test("the draft carries the same cohort figure the report renders for that row", () => {
  const tables = draftTables();
  const d = issueBody("partial-evidence-capture", draftSummaries, tables, repoShape(shapeRepo));
  const row = tables.versionProfile.find((r) => r.version === DRAFT_VERSION && r.profile === "thorough");
  assert.ok(d.body.includes(row.medianCostPerCycle.toFixed(2)), "the draft's cohort figure differs from the table's");
  assert.ok(d.body.includes(String(row.sessions)));
});

// A cohort the report qualifies must not be quoted bare here: an issue filed from a two-session
// cohort would otherwise state a figure the report that produced it declines to stand behind.
test("a low-confidence cohort carries the report's own qualifier, not a bare count", () => {
  const summaries = [1, 2].map((n) => sum({
    id: `s${n}`, pluginVersion: DRAFT_VERSION, costUSD: 4, costByStage: { execution: 4 },
    impact: [{ key: "gate-fail:execution", event: "gate-fail", stage: "execution", frequency: 2, impact: 6 }],
    culpritsByKey: { "gate-fail:execution": ["partial-evidence-capture"] },
  }));
  const tables = { versionProfile: versionProfileTable(summaries), culprits: culpritTable(summaries, VOCAB) };
  const row = tables.versionProfile.find((r) => r.version === DRAFT_VERSION && r.profile === "thorough");
  assert.equal(row.lowConfidence, true);
  const d = issueBody("partial-evidence-capture", summaries, tables, repoShape(shapeRepo));
  assert.ok(d.body.includes("2 (low confidence: n<3)"), "the draft quotes a count the report qualifies");
});

// The read half (outerLoop) already queries DEVCYCLE_UPSTREAM. The write half has to reach the
// same repo or the two never meet: a bare `gh issue create` resolves to whatever repo the run
// happened in, so the draft would land in the user's own tracker and Filed would stay zero.
// A filer without push access on the upstream cannot set labels — GitHub drops them on an issue
// opened by a non-collaborator. The printed labels are still declared (the draft's whole point),
// but the page must not imply the filer can apply them.
test("the printed draft states the labels are the maintainer's to apply at triage", () => {
  const lines = issueDraftLines({
    repo: "KonstantinRoehrl/devcycle", title: "[culprit:friction:x] thing",
    labels: ["culprit:friction:x", "from-doctor"], body: "body",
  });
  const text = lines.join("\n");
  assert.match(
    text,
    /^labels: culprit:friction:x, from-doctor \(suggested — the maintainer applies these at triage; an issue opened without push access cannot set them\)$/m,
  );
});

test("the printed draft names the upstream it must be filed against, and owns that slug alone", () => {
  const d = issueBody("partial-evidence-capture", draftSummaries, draftTables(), repoShape(shapeRepo));
  assert.equal(d.repo, DEVCYCLE_UPSTREAM);
  assert.ok(
    issueDraftLines(d).includes(`repo: ${DEVCYCLE_UPSTREAM}`),
    "the printed draft names no repo, so the filing step has nothing to pass to gh --repo",
  );
  const playbook = readFileSync(join(process.cwd(), "playbooks/profiling-sessions.md"), "utf8");
  assert.ok(
    !playbook.includes(DEVCYCLE_UPSTREAM),
    "the playbook spells the upstream slug itself — a second owner, free to drift from the one " +
      "outerLoop reads",
  );
});

test("the draft carries no path, no machine identity, and no free text beyond the placeholder", () => {
  const d = issueBody("partial-evidence-capture", draftSummaries, draftTables(), repoShape(shapeRepo));
  assert.ok(!/\/Users\/|\/home\//.test(d.body));
  assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(d.body));
  assert.match(d.body, /<!-- add anything you want to say here -->/);
});

test("a culprit with no vocabulary entry is still offered a draft", () => {
  const summaries = [sum({
    pluginVersion: DRAFT_VERSION,
    impact: [{ key: "review-reject:execution", event: "review-reject", stage: "execution", frequency: 1, impact: 2 }],
  })];
  const tables = { versionProfile: versionProfileTable(summaries), culprits: culpritTable(summaries, VOCAB) };
  const d = issueBody("review-reject:execution", summaries, tables, repoShape(shapeRepo));
  assert.match(d.title, /^\[culprit:/);
});

// The version guard: a culprit last seen outside the recency band names a problem a newer
// release may already have addressed, so drafting an issue for it would file stale noise.
const staleCulpritCorpus = (versions) => versions.map((v, n) => sum({
  id: `st${n}`, pluginVersion: v, costUSD: 4, costByStage: { execution: 4 },
  impact: [{ key: "gate-fail:execution", event: "gate-fail", stage: "execution", frequency: 2, impact: 6 }],
  culpritsByKey: { "gate-fail:execution": ["partial-evidence-capture"] },
}));
const staleCulpritTables = (corpus) => ({
  versionProfile: versionProfileTable(corpus),
  culprits: culpritTable(corpus, VOCAB),
});

test("issueBody refuses a wholly-stale culprit and warns on a partial one", () => {
  // Derive the fixture versions from the LIVE recency band issueBody computes internally, so this
  // survives every version bump. Pinning absolute versions here silently rots: a version in-band at
  // release N falls out of the (fixed-width) band at N+1, turning the partial case wholly-stale.
  // `IN_BAND` is the band's oldest member (below installed whenever ≥2 prior releases exist); `OUT`
  // sorts below every real release, so it is always out of band.
  const band = recencyBand(
    installedVersion(),
    releaseDates(readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8")),
  );
  const IN_BAND = band[0];
  const OUT = "0.0.1";

  // a culprit seen only outside the band -> throws StaleCulpritError
  const STALE_CORPUS = staleCulpritCorpus([OUT, OUT]);
  assert.throws(
    () => issueBody("partial-evidence-capture", STALE_CORPUS, staleCulpritTables(STALE_CORPUS), repoShape(shapeRepo)),
    (e) => e instanceof StaleCulpritError,
  );
  // a culprit seen once out of band and once in band -> draft carries the STALE banner and the range
  const MIXED_CORPUS = staleCulpritCorpus([OUT, IN_BAND]);
  const body = issueDraftLines(
    issueBody("partial-evidence-capture", MIXED_CORPUS, staleCulpritTables(MIXED_CORPUS), repoShape(shapeRepo)),
  ).join("\n");
  assert.match(body, /⚠ STALE/);
  const expectedRange = `versions=[${OUT}..${IN_BAND}]`.replace(/[.[\]]/g, "\\$&");
  assert.match(body, new RegExp(expectedRange));
});

test("vocabEntry resolves by slug before observes", () => {
  const vocab = [{ slug: "a-friction", kind: "friction", observes: ["x:execution"] }, { slug: "x:execution", kind: "correction" }];
  assert.equal(vocabEntry(vocab, "x:execution").kind, "correction");
  assert.equal(vocabEntry(vocab, null, "x:execution").slug, "a-friction");
  assert.equal(vocabEntry(vocab, "nothing"), null);
});

const SHIPPED_VOCAB = JSON.parse(readFileSync(new URL("../../references/culprits.json", import.meta.url), "utf8"));
const redispatchSummaries = [1, 2, 3].map((n) => sum({
  id: `rd${n}`, pluginVersion: DRAFT_VERSION, costUSD: 4, costByStage: { execution: 4 },
  impact: [{ key: "re-dispatch:execution", event: "re-dispatch", stage: "execution", frequency: 1, impact: 5 }],
}));

test("re-dispatch:execution is classified through its observing entry, in the culprit table and the draft alike", () => {
  const tables = { versionProfile: versionProfileTable(redispatchSummaries), culprits: culpritTable(redispatchSummaries, SHIPPED_VOCAB) };
  const row = tables.culprits.find((r) => r.culprit === "re-dispatch:execution");
  assert.deepEqual([row.kind, row.attributed], ["friction", false]);
  assert.notEqual(row.impact, null);
  const d = issueBody("re-dispatch:execution", redispatchSummaries, tables, repoShape(shapeRepo));
  assert.match(d.body, /^Culprit: re-dispatch:execution \(friction\)$/m);
  assert.match(d.body, /^- Cost attributed to this culprit: .+ over 3 occurrence\(s\)$/m);
  assert.equal(d.title, "[culprit:re-dispatch:execution] A task was dispatched again from the same brief because an earlier attempt produced nothing usable.");
});

test("the stale banner reads PARTLY STALE when the newest occurrence is the installed version", () => {
  const installed = installedVersion();
  const band = recencyBand(installed, releaseDates(readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8")));
  const draft = (corpus) => issueDraftLines(issueBody("partial-evidence-capture", corpus, staleCulpritTables(corpus), repoShape(shapeRepo))).join("\n");
  const esc = (v) => v.replace(/\./g, "\\.");
  const current = draft(staleCulpritCorpus(["0.0.1", installed]));
  assert.match(current, new RegExp(`^> ⚠ PARTLY STALE — first seen 0\\.0\\.1, before the recency band; still seen on installed ${esc(installed)}, so older occurrences may describe behaviour a newer release changed$`, "m"));
  assert.doesNotMatch(current, /last seen .*, installed/);
  const older = band.find((v) => v !== installed);
  assert.ok(older, "the recency band holds a release older than the installed one");
  assert.match(draft(staleCulpritCorpus(["0.0.1", older])), new RegExp(`^> ⚠ STALE — last seen ${esc(older)}, installed ${esc(installed)}$`, "m"));
});

// Everything above exercises the draft as a value. The flag itself prints it, and what a filer
// pastes into gh is that printed form — which nothing read until this test: the comment above
// issueDraftLines claims the printed form is pinned by a test rather than by nothing.
const SCRIPT = fileURLToPath(new URL("../../scripts/doctor.mjs", import.meta.url));

// Every doctor spawn gets fresh run-record, output and home directories unless the caller names its
// own: a report run writes revert-candidates.json under DEVCYCLE_DOCTOR_DIR and reads run records
// from DEVCYCLE_RUNS_DIR, and both default to the real ~/.claude/devcycle, so an unisolated spawn
// would overwrite the developer's own sidecar and read their own records.
const spawnDoctor = (args, { env = {}, ...options } = {}) => {
  const dirs = [makeTempDir("doctor-spawn-runs-"), makeTempDir("doctor-spawn-out-"), makeTempDir("doctor-spawn-home-")];
  try {
    return spawnSync(process.execPath, [SCRIPT, ...args], {
      encoding: "utf8",
      ...options,
      env: {
        ...process.env,
        DEVCYCLE_RUNS_DIR: dirs[0], DEVCYCLE_DOCTOR_DIR: dirs[1], HOME: dirs[2], USERPROFILE: dirs[2],
        ...env,
      },
    });
  } finally {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
};

// One transcript carrying a devcycle attribution, and the run record that gives its cost a stage
// and names a culprit — the smallest corpus in which a culprit is rankable and so draftable.
function issueBodyFixture() {
  const dir = makeTempDir("doctor-issue-body-");
  const proj = join(dir, "projects", "-some-project");
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, "sess-abcdef123456.jsonl"),
    JSON.stringify(turn({ attributionSkill: "devcycle:cycle" })) + "\n");
  const runs = join(dir, "runs", "some-repo");
  mkdirSync(runs, { recursive: true });
  writeFileSync(join(runs, "run.jsonl"), [
    { kind: "run", schemaVersion: 1, runId: "0123456789abcdef", pluginVersion: DRAFT_VERSION, profile: "thorough", knobs: {} },
    { kind: "session", sessionHash: sha256("sess-abcdef123456") },
    { kind: "stage", stage: "execution", startedAt: "2026-07-20T09:00:00.000Z", endedAt: "2026-07-20T11:00:00.000Z", outcome: "complete" },
    { kind: "event", event: "gate-fail", stage: "execution", task: "1", culprit: "partial-evidence-capture", ts: "2026-07-20T10:00:00.000Z" },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

test("--issue-body prints the whole draft and nothing else, naming the upstream and the fixed-form title", () => {
  const dir = issueBodyFixture();
  try {
    // PATH is emptied so nothing here can reach gh; node is spawned by its absolute path.
    const res = spawnDoctor(
      ["--dir", join(dir, "projects"), "--issue-body", "partial-evidence-capture"],
      { env: { PATH: "", CLAUDE_CODE_SESSION_ID: "", DEVCYCLE_RUNS_DIR: join(dir, "runs") } },
    );
    assert.equal(res.status, 0, res.stderr);
    const desc = JSON.parse(readFileSync(join(process.cwd(), "references/culprits.json"), "utf8"))
      .find((e) => e.slug === "partial-evidence-capture").desc;
    const lines = res.stdout.split("\n");
    // The repo line leads: it is the one field the filing step acts on rather than pastes.
    assert.equal(lines[0], `repo: ${DEVCYCLE_UPSTREAM}`);
    assert.equal(lines[1], `title: [culprit:partial-evidence-capture] ${desc}`);
    assert.equal(
      lines[2],
      "labels: culprit:partial-evidence-capture, from-doctor (suggested — the maintainer applies " +
        "these at triage; an issue opened without push access cannot set them)",
    );
    assert.equal(lines[3], "");
    assert.equal(lines[4], "Culprit: partial-evidence-capture (friction)");
    // "and nothing else": the draft's own last line is the last line printed.
    assert.equal(lines.at(-2), "<!-- add anything you want to say here -->");
    assert.equal(lines.at(-1), "");
    assert.ok(!/\/Users\/|\/home\//.test(res.stdout), "the printed draft leaked a path");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// One transcript carrying a devcycle attribution, and a run record whose dispatch inherited its
// model — the smallest corpus in which the inherited-model compliance candidate is draftable.
function complianceFixture() {
  const dir = makeTempDir("doctor-compliance-body-");
  const proj = join(dir, "projects", "-some-project");
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, "sess-abcdef123456.jsonl"),
    JSON.stringify(turn({ attributionSkill: "devcycle:cycle" })) + "\n");
  const runs = join(dir, "runs", "some-repo");
  mkdirSync(runs, { recursive: true });
  writeFileSync(join(runs, "run.jsonl"), [
    { kind: "run", schemaVersion: 1, runId: "0123456789abcdef", pluginVersion: DRAFT_VERSION, profile: "thorough", knobs: {} },
    { kind: "session", sessionHash: sha256("sess-abcdef123456") },
    { kind: "stage", stage: "execution", startedAt: "2026-07-20T09:00:00.000Z", endedAt: "2026-07-20T11:00:00.000Z", outcome: "complete" },
    { kind: "dispatch", taskId: "1", agentType: "devcycle:implementer", model: "claude-opus-5", modelSource: "inherited", startedAt: "2026-07-20T09:10:00.000Z", endedAt: "2026-07-20T09:40:00.000Z", outcome: "ok", reviewRound: 0, retryIndex: 0 },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

test("--issue-body inherited-model drafts a [compliance:…] issue", () => {
  const dir = complianceFixture();
  const res = spawnDoctor(["--dir", join(dir, "projects"), "--issue-body", "inherited-model"],
    { env: { PATH: "", CLAUDE_CODE_SESSION_ID: "", DEVCYCLE_RUNS_DIR: join(dir, "runs") } });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /title: \[compliance:inherited-model\]/);
  assert.match(res.stdout, /CANDIDATE: inherited-model/);
});

// complianceFixture() plus one hooks-module trace: an implementer spawned with no model override.
function observedFixture() {
  const dir = complianceFixture();
  const trace = { kind: "agent-trace", stage: "execution", agentId: "a1", agentType: "devcycle:implementer",
    requestedModel: null, resolvedModel: "claude-opus-5", fork: false };
  appendFileSync(join(dir, "runs", "some-repo", "run.jsonl"), JSON.stringify(trace) + "\n");
  return dir;
}

test("--issue-body inherited-model prints the observed pair when a run carries governed traces", () => {
  const dir = observedFixture();
  const res = spawnDoctor(["--dir", join(dir, "projects"), "--issue-body", "inherited-model"],
    { env: { PATH: "", CLAUDE_CODE_SESSION_ID: "", DEVCYCLE_RUNS_DIR: join(dir, "runs") } });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /CANDIDATE: inherited-model observed=1\/1 sessions=1/);
  assert.match(res.stdout, /not comparable with the self-reported figures/);
  assert.doesNotMatch(res.stdout, /inherited=\d/);
});

test("--issue-body inherited-model prints selfReportDisagrees when a dispatch's modelSource contradicts its trace", () => {
  const dir = complianceFixture();
  const runFile = join(dir, "runs", "some-repo", "run.jsonl");
  const trace = { kind: "agent-trace", stage: "execution", agentId: "a1", agentType: "devcycle:implementer",
    requestedModel: "claude-sonnet-5", resolvedModel: "claude-sonnet-5", fork: false };
  const dispatch = { kind: "dispatch", taskId: "2", agentId: "a1", agentType: "devcycle:implementer", model: "claude-opus-5",
    modelSource: "inherited", startedAt: "2026-07-20T09:50:00.000Z", endedAt: "2026-07-20T10:10:00.000Z",
    outcome: "ok", reviewRound: 0, retryIndex: 0 };
  appendFileSync(runFile, [trace, dispatch].map((l) => JSON.stringify(l)).join("\n") + "\n");
  const res = spawnDoctor(["--dir", join(dir, "projects"), "--issue-body", "inherited-model"],
    { env: { PATH: "", CLAUDE_CODE_SESSION_ID: "", DEVCYCLE_RUNS_DIR: join(dir, "runs") } });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /CANDIDATE: inherited-model observed=0\/1 selfReportDisagrees=1 sessions=1/);
});

test("--issue-body rejects an unknown slug as neither culprit nor compliance", () => {
  const dir = complianceFixture();
  const res = spawnDoctor(["--dir", join(dir, "projects"), "--issue-body", "not-a-real-slug"],
    { env: { PATH: "", CLAUDE_CODE_SESSION_ID: "", DEVCYCLE_RUNS_DIR: join(dir, "runs") } });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /no culprit or compliance candidate "not-a-real-slug"/);
});

// FIX E (spec Testing #216): regression guard over already-correct behavior — a KNOWN compliance
// type with zero occurrences in the corpus errors DISTINCTLY from an unknown slug. The fixture
// carries only an inherited-model candidate, so main-thread-browser is a real type with no cohort.
test("--issue-body errors distinctly for a known compliance type absent from the corpus", () => {
  const dir = complianceFixture();
  const res = spawnDoctor(["--dir", join(dir, "projects"), "--issue-body", "main-thread-browser"],
    { env: { PATH: "", CLAUDE_CODE_SESSION_ID: "", DEVCYCLE_RUNS_DIR: join(dir, "runs") } });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /no compliance candidate "main-thread-browser" in this corpus/);
  // Distinct from the unknown-slug message: a real-but-empty type must not read as "not a slug".
  assert.doesNotMatch(res.stderr, /no culprit or compliance candidate/);
});

test("parseArgs reads --issue-body", () => {
  assert.equal(parseArgs(["--issue-body", "partial-evidence-capture"]).issueBody, "partial-evidence-capture");
  // The report path is unaffected when the flag is absent.
  assert.equal(parseArgs(["--all"]).issueBody, null);
});

// The marker is written by playbooks/profiling-sessions.md and parsed by doctor.mjs, with
// nothing else binding the two. This pins the contract on behaviour rather than on regex source:
// the literal is extracted from the playbook and fed to the parser. Drift in either file fails.
test("the Drafted: marker round-trips from the playbook's own literal to the parser", () => {
  const playbook = readFileSync(join(process.cwd(), "playbooks/profiling-sessions.md"), "utf8");
  const literal = playbook.split("\n").find((l) => l.trim().startsWith("Drafted: [culprit:"));
  assert.ok(literal, "playbooks/profiling-sessions.md no longer states the Drafted: marker form");
  // Fed exactly as the playbook states it — indentation included. Trimming it here is what hid
  // the parser's column-0 anchor from this test in the first place.
  const filled = literal
    .replace("<slug>", "partial-evidence-capture")
    .replace("<title>", "Evidence capture is partial");
  assert.deepEqual(
    parseDraftedMarkers(filled),
    [{ slug: "partial-evidence-capture", title: "Evidence capture is partial" }],
    "the playbook's marker form no longer parses — the writer and the reader have drifted",
  );
});

test("the playbook names both splice anchors the renderer emits", () => {
  const playbook = readFileSync(join(process.cwd(), "playbooks/profiling-sessions.md"), "utf8");
  assert.match(playbook, /<!-- devcycle:highlights -->/);
  assert.match(playbook, /<!-- devcycle:findings -->/);
});

// The consent path is the only route from a doctor finding to a public issue, and it has been
// dropped once already: the playbook ended at "filing is theirs to do", so nothing was ever filed
// and the Outer loop section could only ever read zero. This pins the whole path — two distinct
// gates, a marker written when the draft is made rather than when it is posted, and a filing that
// reaches the repo Outer loop reads.
test("the playbook's consent path keeps both gates and files a runnable command", () => {
  const playbook = readFileSync(join(process.cwd(), "playbooks/profiling-sessions.md"), "utf8");
  // The path is the Actionability section's numbered list: each gate, the marker and the filing
  // are items of it, and their order is their item order.
  const section = playbook.slice(playbook.indexOf("\n## Actionability"), playbook.indexOf("\n## Config-drift mode"));
  const items = section.split(/\n(?=\d+\. )/);
  const itemWhere = (test) => items.findIndex(test);
  const hasLine = (prefix) => (item) => item.split("\n").some((l) => l.trim().startsWith(prefix));
  const firstGate = itemWhere((i) => /\bfirst gate\b/.test(i));
  const secondGate = itemWhere((i) => /\bsecond gate\b/.test(i));
  const filing = itemWhere(hasLine("gh issue create"));
  const marker = itemWhere(hasLine("Drafted: [culprit:"));
  assert.ok(firstGate !== -1, "the playbook no longer names a first confirmation gate");
  assert.ok(
    secondGate > firstGate,
    "the two confirmations are no longer stated as separate, ordered gates",
  );
  assert.ok(
    filing > secondGate,
    "the consent path files nothing after the second gate — a run that posts nothing leaves " +
      "the Outer loop section counting zero forever",
  );
  assert.ok(
    marker !== -1 && marker < firstGate,
    "the Drafted: marker is written after a consent gate, so a draft declined at one leaves no " +
      "record and Drafted can never exceed Filed",
  );
  // Bound to the numbered item that spells the command, never to the whole procedure: the items
  // carry no blank line between them, so a "\n\n" split checks the entire path at once and a flag
  // named anywhere in it would pass.
  const step = items[filing];
  // The command itself, not the prose around it: a sentence mentioning `gh issue create` is not
  // an invocation, and only an invocation can carry a flag.
  const commands = step.split("\n").map((l) => l.trim());
  const create = commands.find((l) => l.startsWith("gh issue create"));
  assert.ok(create, "the filing step names no gh issue create command to run");
  assert.match(
    create,
    /--repo/,
    "gh issue create runs without --repo, so the draft is filed into whatever repo the run " +
      "happened in and Outer loop never sees it",
  );
  // Without both, gh run non-interactively answers "must provide --title and --body" and files
  // nothing — after both consent gates have already been given.
  assert.match(create, /--title/, "gh issue create carries no --title, so it cannot run non-interactively");
  assert.match(create, /--body/, "gh issue create carries no body, so it cannot run non-interactively");
  // Labels are the maintainer's triage step, never the filer's: creating one on the upstream
  // needs push access, and GitHub drops labels supplied by a user without it. A filing step that
  // attempts either dead-ends after both gates, with the Drafted: marker already on disk.
  assert.doesNotMatch(
    create,
    /--label/,
    "the filing step supplies labels a filer without push access cannot set — GitHub drops them, " +
      "so the flag buys nothing and Outer loop must not be counting by them",
  );
  assert.ok(
    !commands.some((l) => l.startsWith("gh label create")),
    "the filing step creates a label on the upstream, which needs push access: a filer who is " +
      "not a collaborator gets HTTP 403 and the run halts with nothing filed",
  );
});

// --- the "Previously promoted — did it hold" section renders the verification engine ---

// The section between its own heading and the next one — so a verdict word matched here cannot
// have leaked in from a different section.
const promotedSection = (out) =>
  out.slice(out.indexOf("## Previously promoted — did it hold"), out.indexOf("## Compiled knowledge"));

test("the previously-promoted section renders every verdict word from the engine scoreboard", () => {
  const section = promotedSection(renderReport([sum()], ctx()));
  // Against the line shape: a bare \\bheld\\b would keep passing on the culprit id friction:held-one.
  for (const verdict of ["held", "unobserved", "recurred", "unmeasurable", "broken"])
    assert.match(section, new RegExp(`\\(r\\d\\): ${verdict}\\b`), `verdict "${verdict}" is not rendered`);
  assert.match(section, /friction:silent-one \(r1\): unobserved over \d+ runs? — id never journaled/);
  assert.match(section, /friction:recurred-one/);
});

test("a recurred r2 promotion reaches the Actionability menu as a /devcycle:cycle entry point", () => {
  const out = renderReport([sum()], ctx());
  const line = out.split("\n").find((l) => l.includes("/devcycle:cycle") && l.includes("friction:recurred-one"));
  assert.ok(line, "no /devcycle:cycle entry point names the recurred culprit");
});

test("a corpus with nothing measured yet renders the section without throwing", () => {
  const section = promotedSection(renderReport([sum()], ctx({
    verification: { scoreboard: [], candidates: { escalation: [], retirement: [] }, resolvedIn: [] },
  })));
  assert.match(section, /## Previously promoted — did it hold/);
});

// A win the engine flagged for reinforcement becomes its own Actionability entry — the positive
// mirror of the escalation menu above, naming the held win, its reason, and the rung to reinforce.
test("a reinforcement candidate reaches the Actionability menu as a reinforce entry point", () => {
  const section = promotedSection(renderReport([sum()], ctx({
    verification: {
      scoreboard: [{ culpritId: "friction:held-win", rung: "r2", verdict: "held", runsObserved: 3, recurrences: 2, detail: null }],
      candidates: { escalation: [], retirement: [], reinforcement: [{ culpritId: "friction:held-win", rung: "r2", reason: "held 2×" }] },
      resolvedIn: [],
    },
  })));
  assert.match(section, /Actionability — reinforce friction:held-win \(held 2×\) at r2/);
});

// The render path must never read undefined for verification.candidates.reinforcement: a null
// verification falls back to a default literal carrying reinforcement: [], and a verification
// predating the reinforcement key (with a measured scoreboard, so the Actionability loop runs)
// renders without throwing.
test("the reinforcement Actionability loop reads no undefined for null or pre-reinforcement verifications", () => {
  assert.doesNotThrow(() => renderReport([sum()], ctx({ verification: null })));
  assert.doesNotThrow(() => renderReport([sum()], ctx({
    verification: {
      scoreboard: [{ culpritId: "friction:legacy", rung: "r2", verdict: "held", runsObserved: 3, recurrences: 0, detail: null }],
      candidates: { escalation: [], retirement: [] },
      resolvedIn: [],
    },
  })));
});

// The engine annotates WHY a check produced its verdict. Dropping that annotation left a reader
// of a bare "unmeasurable" with no way to learn that --run-checks exists, which made the opt-in
// invisible in the one place it needed to be visible.
test("a skipped r3 check renders its reason, not a bare unmeasurable", () => {
  const section = promotedSection(renderReport([sum()], ctx({
    verification: {
      scoreboard: [{
        culpritId: "friction:skipped-one", rung: "r3", verdict: "unmeasurable",
        runsObserved: 0, recurrences: 0, detail: "tests/unit/x.test.mjs (not run: pass --run-checks)",
      }],
      candidates: { escalation: [], retirement: [] }, resolvedIn: [],
    },
  })));
  assert.match(section, /not run: pass --run-checks/);
});

test("an errored r3 check renders the errored verdict and its reason", () => {
  const section = promotedSection(renderReport([sum()], ctx({
    verification: {
      scoreboard: [{
        culpritId: "friction:errored-one", rung: "r3", verdict: "errored",
        runsObserved: 0, recurrences: 0, detail: "npm test (errored: ETIMEDOUT)",
      }],
      candidates: { escalation: [], retirement: [] }, resolvedIn: [],
    },
  })));
  assert.match(section, /\berrored\b/);
  assert.match(section, /ETIMEDOUT/);
});

test("a row with no detail renders unchanged, with no trailing separator", () => {
  const section = promotedSection(renderReport([sum()], ctx({
    verification: {
      scoreboard: [{
        culpritId: "friction:plain-one", rung: "r2", verdict: "held",
        runsObserved: 3, recurrences: 0, detail: null,
      }],
      candidates: { escalation: [], retirement: [] }, resolvedIn: [],
    },
  })));
  assert.match(section, /- friction:plain-one \(r2\): held over 3 runs\n/);
});

// --- revert candidates: cost-driven, same-profile, stage-scoped, written as a sidecar ---

test("revertCandidates emits a same-profile stage-scoped regression with the sidecar fields", () => {
  const root = makeTempDir("doctor-revert-");
  try {
    const summaries = [
      sum({ id: "o1", pluginVersion: "0.11.0", profile: "thorough", costByStage: { execution: 5 } }),
      sum({ id: "o2", pluginVersion: "0.11.0", profile: "thorough", costByStage: { execution: 5 } }),
      sum({ id: "n1", pluginVersion: "0.12.0", profile: "thorough", costByStage: { execution: 20 } }),
      sum({ id: "n2", pluginVersion: "0.12.0", profile: "thorough", costByStage: { execution: 20 } }),
    ];
    const promotions = [
      { culpritId: "friction:regressor", rung: "r2", pluginVersion: "0.12.0", commit: "abc1234", lifecycle: null },
    ];
    const result = revertCandidates(summaries, promotions, { dir: root });
    const c = result.candidates[0];
    assert.equal(c.culpritId, "friction:regressor");
    assert.equal(c.rung, "r2");
    assert.equal(c.profile, "thorough");
    assert.equal(c.stage, "execution");
    assert.ok(c.deltaPct < 0, "a regression is a negative deltaPct");
    // The sidecar is written to the pinned path under the given root, in the same shape.
    const written = JSON.parse(readFileSync(join(root, "revert-candidates.json"), "utf8"));
    assert.equal(written.candidates[0].culpritId, "friction:regressor");
    assert.ok("generatedAt" in written && "installedVersion" in written);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("revertCandidates never fires on a profile-mix shift — the regression is compared within one profile", () => {
  const root = makeTempDir("doctor-revert-mix-");
  try {
    // The dearer newer cohort is a different profile: same-profile scoping means no candidate.
    const summaries = [
      sum({ id: "o1", pluginVersion: "0.11.0", profile: "lean", costByStage: { execution: 5 } }),
      sum({ id: "n1", pluginVersion: "0.12.0", profile: "thorough", costByStage: { execution: 20 } }),
    ];
    const promotions = [
      { culpritId: "friction:regressor", rung: "r2", pluginVersion: "0.12.0", commit: "abc1234", lifecycle: null },
    ];
    assert.deepEqual(revertCandidates(summaries, promotions, { dir: root }).candidates, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("doctorDir resolves DEVCYCLE_DOCTOR_DIR when set", () => {
  const prior = process.env.DEVCYCLE_DOCTOR_DIR;
  process.env.DEVCYCLE_DOCTOR_DIR = "/tmp/custom-doctor-dir";
  try {
    assert.equal(doctorDir(), "/tmp/custom-doctor-dir");
  } finally {
    if (prior === undefined) delete process.env.DEVCYCLE_DOCTOR_DIR;
    else process.env.DEVCYCLE_DOCTOR_DIR = prior;
  }
});

test("doctorDir falls back to ~/.claude/devcycle/doctor when unset", () => {
  const prior = process.env.DEVCYCLE_DOCTOR_DIR;
  delete process.env.DEVCYCLE_DOCTOR_DIR;
  try {
    assert.equal(doctorDir(), join(homedir(), ".claude", "devcycle", "doctor"));
  } finally {
    if (prior !== undefined) process.env.DEVCYCLE_DOCTOR_DIR = prior;
  }
});

test("revertCandidates skips a pair whose cohorts exclude requests, and records why", () => {
  const root = makeTempDir("doctor-revert-excluded-");
  try {
    const summaries = [
      sum({ id: "o1", pluginVersion: "0.11.0", profile: "thorough", costByStage: { execution: 5 } }),
      sum({ id: "n1", pluginVersion: "0.12.0", profile: "thorough", costByStage: { execution: 20 },
            unpriced: { "claude-zephyr-9": 4 } }),
    ];
    const promotions = [
      { culpritId: "friction:regressor", rung: "r2", pluginVersion: "0.12.0", commit: "abc1234", lifecycle: null },
    ];
    const result = revertCandidates(summaries, promotions, { dir: root });
    assert.deepEqual(result.candidates, [], "a figure a missing model distorted must not propose a revert");
    assert.equal(result.skipped.length, 1);
    assert.equal(result.skipped[0].culpritId, "friction:regressor");
    assert.equal(result.skipped[0].from, "0.11.0");
    assert.equal(result.skipped[0].to, "0.12.0");
    assert.match(result.skipped[0].reason, /4 requests on a model with no exact price excluded/);
    const written = JSON.parse(readFileSync(join(root, "revert-candidates.json"), "utf8"));
    assert.equal(written.skipped.length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("revertCandidates: with no excluded requests the same pair still produces its candidate", () => {
  const root = makeTempDir("doctor-revert-clean-");
  try {
    const summaries = [
      sum({ id: "o1", pluginVersion: "0.11.0", profile: "thorough", costByStage: { execution: 5 } }),
      sum({ id: "n1", pluginVersion: "0.12.0", profile: "thorough", costByStage: { execution: 20 } }),
    ];
    const promotions = [
      { culpritId: "friction:regressor", rung: "r2", pluginVersion: "0.12.0", commit: "abc1234", lifecycle: null },
    ];
    const result = revertCandidates(summaries, promotions, { dir: root });
    assert.equal(result.candidates.length, 1);
    assert.deepEqual(result.skipped, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const REVERT_PROMOTIONS = [
  { culpritId: "friction:regressor", rung: "r2", pluginVersion: "0.12.0", commit: "abc1234", lifecycle: null },
];
const revertCorpus = (newUnpriced = {}) => [
  sum({ id: "o1", pluginVersion: "0.11.0", profile: "thorough", costByStage: { execution: 5 } }),
  sum({ id: "n1", pluginVersion: "0.12.0", profile: "thorough", costByStage: { execution: 20 }, unpriced: newUnpriced }),
];
const costAnomalies = (text) => text.slice(text.indexOf("## Cost anomalies"), text.indexOf("## Previously promoted"));

test("renderReport: a revert comparison skipped for excluded requests is named in Cost anomalies with its reason", () => {
  const root = makeTempDir("doctor-revert-render-");
  try {
    const summaries = revertCorpus({ "claude-zephyr-9": 4 });
    const { skipped } = revertCandidates(summaries, REVERT_PROMOTIONS, { dir: root });
    assert.equal(skipped.length, 1, "guard: the pair must really be skipped for the assertion below to mean anything");
    const text = renderReport(summaries, ctx({ promotions: REVERT_PROMOTIONS, revertSkipped: skipped }));
    assert.match(
      costAnomalies(text),
      /- Revert check skipped for friction:regressor 0\.11\.0→0\.12\.0 \(thorough profile\): 4 requests on a model with no exact price excluded in the compared cohorts — those versions cannot be compared on dollars\./,
    );
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("renderReport: a revert pair with no excluded requests renders no skip line", () => {
  const root = makeTempDir("doctor-revert-render-clean-");
  try {
    const summaries = revertCorpus();
    const { skipped } = revertCandidates(summaries, REVERT_PROMOTIONS, { dir: root });
    assert.deepEqual(skipped, []);
    const text = renderReport(summaries, ctx({ promotions: REVERT_PROMOTIONS, revertSkipped: skipped }));
    assert.doesNotMatch(text, /Revert check skipped/);
    assert.doesNotMatch(renderReport(summaries, ctx()), /Revert check skipped/, "a context with no revertSkipped renders none either");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("buildJsonReport: skipped revert comparisons are carried beside the other report sections", () => {
  const skipped = [{ culpritId: "friction:regressor", profile: "thorough", from: "0.11.0", to: "0.12.0", reason: "r" }];
  assert.deepEqual(buildJsonReport([sum()], ctx({ revertSkipped: skipped })).revert_skipped, skipped);
  assert.deepEqual(buildJsonReport([sum()]).revert_skipped, []);
});

test("--json totals carry the provisional figure; costUSD stays measured-only and no top-level provisional key remains", () => {
  const dir = makeTempDir("doctor-json-provisional-");
  const slug = join(dir, "-Users-x-proj");
  mkdirSync(slug, { recursive: true });
  writeFileSync(
    join(slug, "sess-pppp.jsonl"),
    JSON.stringify(turn({ attributionSkill: "devcycle:cycle", message: { model: "claude-opus-5", usage: usage(1_000_000, 0, 0, 0) } })) + "\n" +
      JSON.stringify(turn({ message: { model: "claude-opus-5-9", usage: usage(1_000_000, 0, 0, 0) } })) + "\n",
  );
  try {
    const out = spawnDoctor(["--dir", dir, "--json"],
      { env: { PATH: "", CLAUDE_CODE_SESSION_ID: "" } });
    assert.equal(out.status, 0, out.stderr);
    const parsed = JSON.parse(out.stdout);
    assert.deepEqual(parsed.totals.provisional, { "claude-opus-5-9": { requests: 1, dollars: 4, basedOn: "claude-opus-5-6" } });
    assert.equal(parsed.totals.costUSD, 5, "provisional dollars must not enter the measured total");
    assert.equal("provisional" in parsed, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// The report path writes the revert sidecar and must also show what it skipped: the two are one
// result, so a run whose pair was skipped says so in the report it prints, not only in the sidecar.
test("a report run prints the revert comparison it skipped, and why", () => {
  const dir = makeTempDir("doctor-revert-cli-");
  try {
    const proj = join(dir, "projects", "-some-project");
    mkdirSync(proj, { recursive: true });
    const runs = join(dir, "runs", "some-repo");
    mkdirSync(runs, { recursive: true });
    const promos = join(dir, "repo", "docs", "devcycle", "promotions");
    mkdirSync(promos, { recursive: true });
    writeFileSync(join(promos, "2026-07-21-regressor.md"), [
      "# A lesson that landed on 0.12.0",
      "- promotion-type: enforcement-gap", "- cluster-signature: x", "- files-touched: references/evidence.md",
      "- landed: 2026-07-21", "- commit: abc1234", "- plugin-version: 0.12.0",
      "- culprit-id: friction:regressor", "- rung: r2", "- audience: repo-devs", "- verify: journal-recurrence", "- aliases:", "",
    ].join("\n"));
    for (const [id, version, model, runId] of [
      ["sess-aaaaaaaaaaaa", "0.11.0", "claude-opus-5", "0123456789abcdef"],
      ["sess-bbbbbbbbbbbb", "0.12.0", "claude-zephyr-9", "fedcba9876543210"],
    ]) {
      writeFileSync(join(proj, `${id}.jsonl`), [
        turn({ sessionId: id, attributionSkill: "devcycle:cycle" }),
        turn({ sessionId: id, message: { model, usage: usage(1_000_000, 0, 0, 0) } }),
      ].map((l) => JSON.stringify(l)).join("\n") + "\n");
      writeFileSync(join(runs, `${runId}.jsonl`), [
        { kind: "run", schemaVersion: 1, runId, pluginVersion: version, profile: "thorough", knobs: {} },
        { kind: "session", sessionHash: sha256(id) },
        { kind: "stage", stage: "execution", startedAt: "2026-07-20T09:00:00.000Z", endedAt: "2026-07-20T11:00:00.000Z", outcome: "complete" },
      ].map((l) => JSON.stringify(l)).join("\n") + "\n");
    }
    const res = spawnDoctor(["--dir", join(dir, "projects")], {
      cwd: join(dir, "repo"),
      env: { PATH: "", CLAUDE_CODE_SESSION_ID: "", DEVCYCLE_RUNS_DIR: join(dir, "runs"), DEVCYCLE_DOCTOR_DIR: join(dir, "doctor") },
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /- Revert check skipped for friction:regressor 0\.11\.0→0\.12\.0 \(thorough profile\): 1 request on a model with no exact price excluded in the compared cohorts/);
    const sidecar = JSON.parse(readFileSync(join(dir, "doctor", "revert-candidates.json"), "utf8"));
    assert.equal(sidecar.skipped.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("renderReport: the Cost by version table marks a version whose cost excludes requests", () => {
  const text = renderReport([
    sum({ id: "a1", pluginVersion: "0.22.0", profile: "standard", costByStage: { execution: 1 },
          unpriced: { "claude-zephyr-9": 4 } }),
  ], ctx());
  assert.match(text, /0\.22\.0 \(inferred: 4 requests on a model with no exact price excluded\)/);
});

const PROVISIONAL = { "claude-opus-5-9": { requests: 12, dollars: 3.5, basedOn: "claude-opus-5-6" } };

test("renderReport: a provisional model gets its own caveat and the headline shows it apart from measured cost", () => {
  const text = renderReport([
    sum({ id: "a1", pluginVersion: "0.22.0", profile: "standard", costUSD: 10, costByStage: { execution: 10 },
          provisional: PROVISIONAL }),
  ], ctx());
  assert.match(text, /- PROVISIONAL PRICE: claude-opus-5-9 \(12 requests, ≈\$3\.50\) priced as claude-opus-5-6 — not in scripts\/pricing\.mjs; add a row/);
  assert.match(text, /Total cost: \$10\.00 measured \+ ≈\$3\.50 provisional/);
  assert.doesNotMatch(text, /No caveats apply to this corpus/);
});

test("renderReport: the appendix Cost by model block lists provisional spend apart from the ranked models", () => {
  const text = renderReport([
    sum({ id: "a1", pluginVersion: "0.22.0", profile: "standard", costUSD: 10, costByStage: { execution: 10 },
          costByModel: { "claude-opus-5": 10 }, provisional: PROVISIONAL }),
  ], ctx());
  const block = text.slice(text.indexOf("### Cost by model"), text.indexOf("### Cost by agent type"));
  assert.match(block, /claude-opus-5 \$10\.00/);
  assert.match(block, /provisional \(estimated, not in the ranking above\): claude-opus-5-9 ≈\$3\.50 as claude-opus-5-6/);
});

test("renderReport: with no provisional usage the headline and caveats read as before", () => {
  const text = renderReport([
    sum({ id: "a1", pluginVersion: "0.22.0", profile: "standard", costUSD: 10, costByStage: { execution: 10 } }),
  ], ctx());
  assert.match(text, /Total cost: \$10\.00 ·/);
  assert.doesNotMatch(text, /PROVISIONAL|provisional/);
});

test("formatReport: the plain-text report carries the provisional caveat and the split total", () => {
  const text = formatReport([
    { pluginVersion: "0.22.0", costUSD: 10, costByStage: { a: 10 }, medianDepth: 10, provisional: PROVISIONAL },
  ]);
  assert.match(text, /total cost \$10\.00 measured \+ ≈\$3\.50 provisional over 1 session/);
  assert.match(text, /PROVISIONAL PRICE: claude-opus-5-9 \(12 requests, ≈\$3\.50\) priced as claude-opus-5-6/);
});

test("buildJsonReport: a session's provisional figure stays beside, never inside, its measured cost", () => {
  const json = buildJsonReport([
    sum({ id: "a1", pluginVersion: "0.22.0", costUSD: 10, costByStage: { execution: 10 }, provisional: PROVISIONAL }),
  ]);
  assert.deepEqual(json.sessions[0].provisional, PROVISIONAL);
  assert.equal(json.sessions[0].costUSD, 10);
  assert.equal("provisional" in json, false, "the aggregate lives under totals, which the CLI owns");
});

test("cacheBandLine: an inferred band is labelled as cache-write cost, not as the total", () => {
  const text = formatReport([
    { pluginVersion: "0.22.0", costByStage: { a: 1 }, medianDepth: 10,
      cacheBand: { point: 1, low: 0.8, high: 1.2, fallbackShare: 0.5, collapsed: false } },
  ]);
  assert.match(text, /Cache-write cost \$1\.00 \(inferred: cache-write TTL, range \$0\.80–\$1\.20; 50\.0% of cache-write tokens lack a TTL split\)/);
});

const unpricedCorpus = () => [
  sum({ id: "a1", pluginVersion: "0.21.0", unpriced: { "claude-zephyr-9": 4 } }),
  sum({ id: "a2", pluginVersion: "0.22.0", unpriced: { "claude-zephyr-9": 3 },
        provisional: { "claude-opus-5-9": { requests: 12, dollars: 3.5, basedOn: "claude-opus-5-6" } } }),
];

test("unpricedModelIssueBody drafts one issue covering every affected model, as enums and counts", () => {
  const draft = unpricedModelIssueBody(unpricedCorpus(), { monorepo: false, language: "javascript", testRunner: "node" });
  assert.equal(draft.repo, DEVCYCLE_UPSTREAM);
  assert.equal(draft.title, "[doctor:unpriced-model] claude-opus-5-9, claude-zephyr-9 not in scripts/pricing.mjs");
  assert.deepEqual(draft.labels, ["unpriced-model", "from-doctor"]);
  assert.match(draft.body, /claude-zephyr-9: 7 requests across 2 sessions versions=\[0\.21\.0\.\.0\.22\.0\] — excluded from every dollar figure/);
  assert.match(draft.body, /claude-opus-5-9: 12 requests across 1 session versions=\[0\.22\.0\.\.0\.22\.0\] — priced provisionally as claude-opus-5-6/);
  assert.match(draft.body, /add a row for each model to scripts\/pricing\.mjs/);
  assert.doesNotMatch(draft.body, /\$\d/, "no dollar figure belongs in a public draft");
});

test("unpricedModelIssueBody: a request with no model id is not a table gap and is left out of the draft", () => {
  assert.throws(() => unpricedModelIssueBody([sum({ id: "a1", unpriced: { "(none)": 3 } })], {}), NoUnpricedModelError);
  const draft = unpricedModelIssueBody([
    sum({ id: "a1", pluginVersion: "0.22.0", unpriced: { "(none)": 3, "claude-zephyr-9": 2 } }),
  ], {});
  assert.equal(draft.title, "[doctor:unpriced-model] claude-zephyr-9 not in scripts/pricing.mjs");
  assert.doesNotMatch(draft.body, /\(none\)/);
});

test("unpricedModelIssueBody: a corpus with nothing unpriced throws the typed error", () => {
  assert.throws(() => unpricedModelIssueBody([sum({ id: "a1", pluginVersion: "0.22.0" })], {}), NoUnpricedModelError);
  assert.throws(() => unpricedModelIssueBody([], {}), /no unpriced or provisionally priced model in this corpus/);
});

test("emitCandidates: a provisionally priced model is a candidate too, carrying its basis", () => {
  const candidates = emitCandidates(unpricedCorpus());
  const provisional = candidates.find((c) => c.type === "unpriced-model" && c.model === "claude-opus-5-9");
  assert.ok(provisional, "expected a candidate for the provisional model");
  assert.equal(provisional.basedOn, "claude-opus-5-6");
  assert.match(formatCandidate(provisional), /provisional-as=claude-opus-5-6/);
  const plain = candidates.find((c) => c.model === "claude-zephyr-9");
  assert.doesNotMatch(formatCandidate(plain), /provisional-as/);
});

test("--issue-body unpriced-model: prints the draft on a corpus that has an unpriced model", () => {
  const dir = makeTempDir("doctor-issue-unpriced-");
  const slug = join(dir, "-Users-x-proj");
  mkdirSync(slug, { recursive: true });
  writeFileSync(
    join(slug, "sess-uuuu.jsonl"),
    JSON.stringify(turn({ attributionSkill: "devcycle:cycle" })) + "\n" +
      JSON.stringify({ type: "assistant",
        message: { model: "claude-zephyr-9", usage: usage(1_000_000, 0, 0, 0), content: [] } }) + "\n",
  );
  const out = spawnDoctor(["--dir", dir, "--issue-body", "unpriced-model"]);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /title: \[doctor:unpriced-model\] claude-zephyr-9 not in scripts\/pricing\.mjs/);
  assert.match(out.stdout, /labels: unpriced-model, from-doctor/);
});

test("--issue-body unpriced-model: a corpus with nothing unpriced exits non-zero and says so", () => {
  const dir = makeTempDir("doctor-issue-clean-");
  const slug = join(dir, "-Users-x-proj");
  mkdirSync(slug, { recursive: true });
  writeFileSync(join(slug, "sess-cccc.jsonl"), JSON.stringify(turn({ attributionSkill: "devcycle:cycle" })) + "\n");
  const out = spawnDoctor(["--dir", dir, "--issue-body", "unpriced-model"]);
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /no unpriced or provisionally priced model in this corpus/);
  assert.doesNotMatch(out.stderr, /no culprit or compliance candidate/);
});

test("the unpriced-model slug is not a compliance type", () => {
  assert.equal(COMPLIANCE_TYPES.includes(UNPRICED_MODEL_SLUG), false);
});

// A run record can name any slug as a culprit, so a culprit called `unpriced-model` is reachable.
// The route check has to win over the culprit lookup or this corpus would draft a culprit issue.
test("--issue-body unpriced-model takes the unpriced route even when a culprit carries that slug", () => {
  const dir = makeTempDir("doctor-issue-shadow-");
  const slug = join(dir, "projects", "-Users-x-proj");
  mkdirSync(slug, { recursive: true });
  const records = [
    turn({ attributionSkill: "devcycle:cycle" }),
    turn({ message: { model: "claude-zephyr-9", usage: usage(1_000_000, 0, 0, 0) } }),
  ];
  writeFileSync(join(slug, "sess-abcdef123456.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const runs = join(dir, "runs", "some-repo");
  mkdirSync(runs, { recursive: true });
  const runLines = [
    { kind: "run", schemaVersion: 1, runId: "0123456789abcdef", pluginVersion: DRAFT_VERSION, profile: "thorough", knobs: {} },
    { kind: "session", sessionHash: sha256("sess-abcdef123456") },
    { kind: "stage", stage: "execution", startedAt: "2026-07-20T09:00:00.000Z", endedAt: "2026-07-20T11:00:00.000Z", outcome: "complete" },
    { kind: "event", event: "gate-fail", stage: "execution", task: "1", culprit: UNPRICED_MODEL_SLUG, ts: "2026-07-20T10:00:00.000Z" },
  ];
  writeFileSync(join(runs, "run.jsonl"), runLines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  try {
    const summaries = [withRecord(record({ events: [runLines[3]] }), "sess-abcdef123456", records)];
    assert.ok(culpritTable(summaries, []).some((r) => r.culprit === UNPRICED_MODEL_SLUG),
      "guard: the corpus must really offer a culprit with this slug, or the route check is never exercised");
    const res = spawnDoctor(["--dir", join(dir, "projects"), "--issue-body", UNPRICED_MODEL_SLUG],
      { env: { PATH: "", CLAUDE_CODE_SESSION_ID: "", DEVCYCLE_RUNS_DIR: join(dir, "runs") } });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /title: \[doctor:unpriced-model\] claude-zephyr-9 not in scripts\/pricing\.mjs/);
    assert.doesNotMatch(res.stdout, /Culprit: /);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("outerLoop counts a filed [doctor:unpriced-model] issue as Filed", () => {
  const dir = reportsFixture({});
  try {
    const filed = JSON.stringify([
      { number: 11, title: "[doctor:unpriced-model] claude-zephyr-9 not in scripts/pricing.mjs", labels: [],
        createdAt: "2026-08-05T00:00:00Z", closedAt: null, state: "OPEN" },
      { number: 12, title: "unpriced-model: something the author typed by hand", labels: [],
        createdAt: "2026-08-05T00:00:00Z", closedAt: null, state: "OPEN" },
    ]);
    assert.equal(outerLoop(dir, () => filed, TURNAROUND_VOCAB).filed, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the playbook states the doctor Drafted: marker form, and it parses", () => {
  const playbook = readFileSync(join(process.cwd(), "playbooks/profiling-sessions.md"), "utf8");
  const literal = playbook.split("\n").find((l) => l.trim().startsWith("Drafted: [doctor:"));
  assert.ok(literal, "playbooks/profiling-sessions.md no longer states the doctor Drafted: marker form");
  const filled = literal.replace("<slug>", "unpriced-model").replace("<title>", "A model is not priced");
  assert.deepEqual(parseDraftedMarkers(filled), [{ slug: "unpriced-model", title: "A model is not priced" }]);
});

// --- the overview every reply carries (#302) ---

// The unpriced rule is implemented once, in deltaAgainstPrevious, and both the Cost-by-version table and
// the overview read it. Every row below is hand-built, so a table's inputs sit in the test that pins it.
const unpricedModel = { "some-unpriced-model": 3 };
const trio = (version, over = {}) => ["a", "b", "c"].map((id) => sum({ id: `${version}${id}`, pluginVersion: version, ...over }));

test("a version×profile row and a cohort row carry the count of requests left out for want of a price", () => {
  const summaries = [...trio("0.11.0"), ...trio("0.12.0"), sum({ id: "x", pluginVersion: "0.12.0", unpriced: unpricedModel })];
  assert.deepEqual(versionProfileTable(summaries).map((r) => r.excluded), [0, 3]);
  assert.deepEqual(cohortTable(summaries).map((r) => r.excluded), [0, 3]);
});

test("a delta against or from a row with unpriced requests is withheld, ahead of the sample-size rule", () => {
  const unpricedNew = versionProfileTable([...trio("0.11.0"), ...trio("0.12.0", { unpriced: unpricedModel })]);
  assert.deepEqual(unpricedNew[1].delta, { state: "not-compared", pct: null, reason: "unpriced" });
  const unpricedOld = versionProfileTable([...trio("0.11.0", { unpriced: unpricedModel }), ...trio("0.12.0")]);
  assert.deepEqual(unpricedOld[1].delta, { state: "not-compared", pct: null, reason: "unpriced" });
  // Two sessions is also low confidence, which is the older reason: unpriced is the one named.
  const thin = versionProfileTable([...trio("0.11.0"), sum({ id: "t1", pluginVersion: "0.12.0", unpriced: unpricedModel })]);
  assert.deepEqual(thin[1].delta, { state: "not-compared", pct: null, reason: "unpriced" });
  // A clean pair is compared as before, and the first row of a profile stays first seen.
  const clean = versionProfileTable([...trio("0.11.0"), ...trio("0.12.0")]);
  assert.equal(clean[0].delta.state, "first-seen");
  assert.equal(clean[1].delta.state, "compared");
  assert.deepEqual(versionProfileTable([...trio("0.11.0", { unpriced: unpricedModel })])[0].delta, { state: "first-seen", pct: null });
});

test("the culprit table, whose rows carry no unpriced count, is not affected by the unpriced rule", () => {
  const rows = culpritTable([...trio("0.11.0", { unpriced: unpricedModel }), ...trio("0.12.0", { unpriced: unpricedModel })], VOCAB);
  assert.ok(rows.every((r) => r.delta.reason === undefined));
});

// The issue draft quotes the Δ and the median the Cost-by-version table renders, so a cohort whose
// requests include an unpriced model must reach a filed issue as "not compared" with its median
// qualified the way the table qualifies the row, never as a bare percentage or a bare dollar figure.
test("the issue draft quotes a cohort with unpriced requests as not compared, with its median qualified", () => {
  const older = [1, 2, 3].map((n) => sum({ id: `o${n}`, pluginVersion: "0.0.1", costUSD: 2, costByStage: { execution: 2 } }));
  const newer = [1, 2, 3].map((n) => sum({
    id: `s${n}`, pluginVersion: DRAFT_VERSION, costUSD: 4, costByStage: { execution: 4 }, unpriced: unpricedModel,
    impact: [{ key: "gate-fail:execution", event: "gate-fail", stage: "execution", frequency: 2, impact: 6 }],
    culpritsByKey: { "gate-fail:execution": ["partial-evidence-capture"] },
  }));
  const summaries = [...older, ...newer];
  const tables = { versionProfile: versionProfileTable(summaries), culprits: culpritTable(summaries, VOCAB) };
  const row = tables.versionProfile.find((r) => r.version === DRAFT_VERSION && r.profile === "thorough");
  assert.deepEqual(row.delta, { state: "not-compared", pct: null, reason: "unpriced" });
  const d = issueBody("partial-evidence-capture", summaries, tables, repoShape(shapeRepo));
  assert.ok(d.body.includes("- Δ vs previous: not compared (⚠ unpriced)"), "the draft quotes a delta the report withholds");

  // The median line carries the same `inferred` text the report's Version cell carries for this row.
  const medianLine = (body) => body.split("\n").find((l) => l.startsWith("- Median $/cycle:"));
  assert.ok(row.inferred, "the fixture cohort carries no unpriced qualifier, so nothing below would be checked");
  const report = renderReport(summaries, ctx());
  assert.ok(
    report.slice(report.indexOf("## Cost by version"), report.indexOf("## Cost by stage"))
      .includes(`${DRAFT_VERSION} (inferred: ${row.inferred})`),
    "the report no longer qualifies this row, so the draft has nothing to match",
  );
  assert.equal(medianLine(d.body), `- Median $/cycle: ${usd(row.medianCostPerCycle)} (inferred: ${row.inferred})`);

  // A fully priced cohort's median line stays bare.
  const pricedTables = draftTables();
  const pricedRow = pricedTables.versionProfile.find((r) => r.version === DRAFT_VERSION && r.profile === "thorough");
  assert.equal(pricedRow.inferred, null);
  const priced = issueBody("partial-evidence-capture", draftSummaries, pricedTables, repoShape(shapeRepo));
  assert.equal(medianLine(priced.body), `- Median $/cycle: ${usd(pricedRow.medianCostPerCycle)}`);
});

test("inferredUnknownDollars counts a forward-filled session whole and a record session's unattributed dollars once", () => {
  assert.equal(inferredUnknownDollars([
    sum({ id: "a", attributionSource: "forward-filled", costByStage: { "entry (stage unknown)": 3, execution: 2 } }),
    sum({ id: "b", attributionSource: "record", costByStage: { execution: 4, unattributed: 1 } }),
    sum({ id: "c", costByStage: { execution: 7 } }),
  ]), 6);
  // A forward-filled session can carry an unattributed bucket too; counting it whole counts that once.
  assert.equal(inferredUnknownDollars([
    sum({ id: "a", attributionSource: "forward-filled", costByStage: { "entry (stage unknown)": 3, unattributed: 1 } }),
  ]), 4);
  assert.equal(inferredUnknownDollars([]), 0);
});

const overviewSection = (out) => out.slice(out.indexOf("## Overview"), out.indexOf("## Trend summary"));
const trendSection = (out) => out.slice(out.indexOf("## Trend summary"), out.indexOf("## Workload (observed)"));
// The cells of one markdown table in a section, row by row, from the row after its separator.
const tableRows = (section, firstHeader) => {
  const lines = section.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`| ${firstHeader} |`));
  assert.ok(start !== -1, `no table headed ${firstHeader}`);
  const rows = [];
  for (let i = start + 2; i < lines.length && lines[i].startsWith("| "); i++) rows.push(lines[i].slice(2, -2).split(" | "));
  return rows;
};

test("the Overview and the Trend summary follow Highlights and precede Workload, on every report", () => {
  for (const summaries of [[], [sum()], COVERAGE_CORPUS]) {
    const out = renderReport(summaries, ctx());
    const at = (needle) => out.indexOf(needle);
    assert.ok(at("<!-- devcycle:highlights -->") < at("## Overview"), "the Overview does not follow Highlights");
    assert.ok(at("## Overview") < at("## Trend summary"));
    assert.ok(at("## Trend summary") < at("## Workload (observed)"), "the Trend summary does not precede Workload");
  }
});

test("the Overview states the corpus direction in the same words as the appendix line", () => {
  const out = renderReport(COVERAGE_CORPUS, ctx());
  const line = "Direction of travel: undetermined (no matched cohort spans two versions with n>=3)";
  assert.ok(overviewSection(out).includes(line), "the Overview carries no direction line");
  assert.ok(out.indexOf(line, out.indexOf("### Total cost by version")) !== -1, "the appendix lost its direction line");
});

test("a version with unpriced requests reads ⚠ and not compared in the Overview and in Cost by version alike", () => {
  const out = renderReport(COVERAGE_CORPUS, ctx());
  const row = tableRows(overviewSection(out), "Version").find((cells) => cells[0].includes("0.12.0"));
  assert.equal(row[0], "⚠ 0.12.0");
  assert.equal(row[5], "not compared (⚠ unpriced)");
  assert.ok(row.slice(2, 4).every((cell) => cell.endsWith("⚠")), "the Total and Median cells carry no ⚠");
  assert.ok(!/-100\.0%/.test(overviewSection(out)));
  assert.match(out, /\| 0\.12\.0 \(inferred: [^|]+\| thorough \| [^\n]*\| not compared \(⚠ unpriced\) \| execution \|/);
  assert.match(trendSection(out), /Trust: ⚠ Δ withheld for 0\.12\.0/);
});

test("a stage with turns but no priced cost is in the window table and not in the Overview", () => {
  const out = renderReport(COVERAGE_CORPUS, ctx());
  assert.ok(out.includes("| branch-review | $0.0000 | 3/0 | 0.0% | 40000 | n/a (no window) |"), "the turns-only stage has no window row");
  assert.ok(!tableRows(overviewSection(out), "Stage").some((cells) => cells[0] === "branch-review"),
    "the Overview, a dollar view, shows a stage nothing was paid for");
});

test("an in-flight session is in no overview figure and is named in the reconciliation line", () => {
  const out = renderReport([sum({ id: "a", costUSD: 1 }), sum({ id: "b", costUSD: 4, costByStage: { execution: 4 }, inFlight: true })], ctx());
  assert.match(overviewSection(out), /Total sums to \$1\.00, the settled sessions' spend\. 1 in-flight session \(\$4\.00\) is not in these tables/);
});

// A settled corpus with no stage left unattributed: two versions of three sessions, one session whose
// version cannot be read, and a stage that exists only in that session.
const CROSS_CHECK_CORPUS = [
  ...["a", "b", "c"].map((id) => sum({ id: `o${id}`, pluginVersion: "0.11.0", costUSD: 10, costByStage: { execution: 8, planning: 2 } })),
  ...["a", "b", "c"].map((id) => sum({ id: `n${id}`, pluginVersion: "0.12.0", costUSD: 12, costByStage: { execution: 6, planning: 6 } })),
  sum({ id: "u", pluginVersion: "unknown", costUSD: 5, costByStage: { "entry (stage unknown)": 5 } }),
];

test("every number the Overview prints is a number the report's own tables carry", () => {
  const out = renderReport(CROSS_CHECK_CORPUS, ctx());
  const json = buildJsonReport(CROSS_CHECK_CORPUS, ctx());
  const section = overviewSection(out);

  const versionRows = tableRows(section, "Version");
  assert.equal(versionRows.length, json.version_cohorts.length);
  for (const c of json.version_cohorts) {
    const row = versionRows.find((cells) => cells[0] === (c.version === "unknown" ? "no version detectable" : c.version));
    assert.ok(row, `no overview row for ${c.version}`);
    assert.equal(row[1].split(" ")[0], String(c.sessions));
    assert.equal(row[2], usd(c.total));
    assert.equal(row[3], usd(c.medianPerSession));
  }
  const profile = json.version_profile_cohorts.find((r) => r.version === "0.12.0");
  assert.equal(versionRows.find((cells) => cells[0] === "0.12.0")[4], usd(profile.medianCostPerCycle));

  const stageRows = tableRows(section, "Stage");
  for (const w of json.stage_window) {
    const row = stageRows.find((cells) => cells[0] === w.stage);
    assert.equal(row[1], usd(w.total));
    assert.equal(row[2], `${w.pctOfWindow.toFixed(1)}%`);
  }
  // Each stage's version medians are the bullet beneath the table, in the report's version order.
  const bulletOf = (stage) => section.split("\n").find((l) => l.startsWith(`- ${stage}: `));
  const bulletEntries = json.stage_by_version.rows.map((r) => json.stage_by_version.versions.flatMap((v) => {
    const cell = r.byVersion[v];
    return cell ? [`${v} ${usd(cell.median)} (n=${cell.n})`] : [];
  }));
  // Vacuity guard: at least one stage has a cell, or the bullet assertions below compare empty lists.
  assert.ok(bulletEntries.some((entries) => entries.length > 0), "no stage in the corpus has a version cell");
  json.stage_by_version.rows.forEach((r, i) => {
    const cells = stageRows.find((cells) => cells[0] === r.stage);
    assert.equal(cells.length, 4, "the stage table is wider than four columns");
    assert.equal(bulletOf(r.stage), `- ${r.stage}: ${bulletEntries[i].length ? bulletEntries[i].join(" · ") : "—"}`);
    assert.equal(cells.at(-1), r.trend);
  });

  // The two Total columns and the stated total are one figure.
  const dollars = (cell) => Number(cell.replace(/[^0-9.]/g, ""));
  const total = json.overview.reconciliation.settledTotal;
  assert.ok(Math.abs(versionRows.reduce((n, cells) => n + dollars(cells[2]), 0) - total) < 0.01);
  assert.ok(Math.abs(stageRows.reduce((n, cells) => n + dollars(cells[1]), 0) - total) < 0.01);
  assert.equal(total, json.stage_window.reduce((n, r) => n + r.total, 0));
});

test("--json's overview pre-renders the two blocks exactly as the markdown report carries them", () => {
  const out = renderReport(CROSS_CHECK_CORPUS, ctx());
  const { overview } = buildJsonReport(CROSS_CHECK_CORPUS, ctx());
  assert.ok(out.includes(overview.markdown.overview));
  assert.ok(out.includes(overview.markdown.trendSummary));
  assert.ok(overview.markdown.overview.startsWith("## Overview\n"));
  assert.ok(overview.markdown.trendSummary.startsWith("## Trend summary\n"));
});

test("--json carries the overview first, and every key the report had still has its name", () => {
  const json = buildJsonReport([sum()], ctx());
  assert.equal(Object.keys(json)[0], "overview");
  for (const key of [
    "pricesAsOf", "sessions", "candidates", "version_cohorts", "direction_of_travel",
    "inFlight", "cost_band", "version_profile_cohorts", "stage_by_version", "stage_window", "culprits", "wins",
    "outer_loop", "verification", "compiled_knowledge", "cycles", "revert_skipped",
  ]) assert.ok(key in json, `the report lost its ${key} key`);
  assert.ok(!("review_depth_cohorts" in json));
  assert.deepEqual(
    Object.keys(json.overview),
    ["scope", "bands", "reconciliation", "versions", "stages", "summary", "markdown"],
  );
  assert.deepEqual(Object.keys(json.overview.markdown), ["overview", "trendSummary"]);
  assert.equal(json.overview.scope, "every devcycle-tagged session");
  assert.equal(overviewFor([sum()]).scope, null);
});

test("the Overview names the spend no version column holds, in words that are not the report's own excluded-table line", () => {
  const out = renderReport([sum({ id: "a" }), sum({ id: "b", pluginVersion: "unknown" })], ctx());
  assert.match(overviewSection(out), /of settled spend\) sits in sessions with no detectable version/);
  assert.ok(!overviewSection(out).includes("Excluded from this table"));
  // A corpus with every version known has nothing to say here, and the report's clean-report rule holds.
  assert.ok(!overviewSection(renderReport([sum()], ctx())).includes("sits in sessions with no detectable version"));
  assert.ok(!renderReport([sum()], ctx()).includes("Excluded from this table"));
});

test("the Sessions cell covers every profile while $/cycle and the Δ are the main profile's", () => {
  const corpus = [
    ...["a", "b", "c"].map((id) => sum({ id: `t${id}`, pluginVersion: "0.11.0", profile: "thorough", costUSD: 6, costByStage: { execution: 6 } })),
    sum({ id: "l1", pluginVersion: "0.11.0", profile: "lean", costUSD: 2, costByStage: { execution: 2 } }),
    ...["a", "b", "c"].map((id) => sum({ id: `u${id}`, pluginVersion: "0.12.0", profile: "thorough", costUSD: 9, costByStage: { execution: 9 } })),
  ];
  const out = renderReport(corpus, ctx());
  const json = buildJsonReport(corpus, ctx());
  const section = overviewSection(out);
  const row = tableRows(section, "Version").find((cells) => cells[0] === "0.11.0");
  assert.equal(row[1], String(json.version_cohorts.find((c) => c.version === "0.11.0").sessions));
  assert.equal(row[1], "4");
  const thorough = json.version_profile_cohorts.find((r) => r.version === "0.11.0" && r.profile === "thorough");
  assert.equal(row[4], usd(thorough.medianCostPerCycle));
  assert.match(section, /Median \$\/cycle and Δ are the thorough profile's\. Other profiles: lean \(1 cycle, 1 session\)\./);
  const newer = tableRows(section, "Version").find((cells) => cells[0] === "0.12.0");
  const newerRow = json.version_profile_cohorts.find((r) => r.version === "0.12.0");
  assert.equal(newer[5], `+${newerRow.delta.pct.toFixed(1)}%`);
});

test("the playbook names the two overview headings the report emits and the --json keys that carry them", () => {
  const playbook = readFileSync(new URL("../../playbooks/profiling-sessions.md", import.meta.url), "utf8");
  const out = renderReport([sum()], ctx());
  for (const heading of ["## Overview", "## Trend summary"]) {
    assert.ok(out.includes(`\n${heading}\n`), `renderReport no longer emits ${heading}`);
    assert.ok(playbook.includes(`\`${heading}\``), `the playbook does not name ${heading}`);
  }
  const { overview } = buildJsonReport([sum()], ctx());
  for (const key of Object.keys(overview.markdown))
    assert.ok(playbook.includes(`overview.markdown.${key}`), `the playbook does not name overview.markdown.${key}`);
});

test("the playbook's overview section names the reply's parts in order: Highlights, Overview, findings, Trend summary, Actionability", () => {
  const playbook = readFileSync(new URL("../../playbooks/profiling-sessions.md", import.meta.url), "utf8");
  const headings = playbook.split("\n").filter((l) => l.startsWith("## "));
  assert.ok(headings.includes("## The overview blocks"), "the playbook no longer has its overview section");
  const section = playbook.slice(playbook.indexOf("\n## The overview blocks"), playbook.indexOf("\n## The splice rule"));
  // The reply-order paragraph is the one that names every part; the section's first paragraph names
  // only some of them, so it cannot stand in for it.
  const parts = ["Highlights", "Overview", "ranked findings", "Trend summary", "Actionability"];
  // A part's name can wrap across a line in the source, so the paragraph is compared unwrapped.
  const order = section.split("\n\n").map((p) => p.replace(/\s+/g, " ")).find((p) => parts.every((part) => p.includes(part)));
  assert.ok(order, "no paragraph of the overview section names every part of the reply");
  const at = parts.map((part) => order.indexOf(part));
  assert.deepEqual(at, [...at].sort((a, b) => a - b), `the reply's parts are no longer named in order: ${parts.join(", ")}`);
});
