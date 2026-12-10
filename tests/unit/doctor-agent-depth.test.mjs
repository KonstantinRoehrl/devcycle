import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { readRunRecords, agentDepthTable, emitComplianceCandidates, formatComplianceCandidate,
  complianceCandidatesOf, impactScores, COMPLIANCE_TYPES, summarizeSession, renderReport } from "../../scripts/doctor.mjs";
import { CEILING, HARD_STOP, OVER_BUDGET, wholePercent } from "../../scripts/depth-bands.mjs";

const OB = wholePercent(OVER_BUDGET), HS = wholePercent(HARD_STOP);

const RUN = "0f1e2d3c4b5a6978";
const row = (stage, tokens, depth) => ({ kind: "agent-depth", runId: RUN, stage, agentType: "Explore", model: "claude-sonnet-5-5", tokens, depth, ts: "2026-10-07T07:00:00Z" });

function runsDir(lines) {
  const dir = makeTempDir("doctor-agent-depth");
  mkdirSync(join(dir, "repo-00000000"), { recursive: true });
  writeFileSync(join(dir, "repo-00000000", `${RUN}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

test("readRunRecords: agent-depth rows land in the session's window", () => {
  const dir = runsDir([
    { kind: "run", runId: RUN, schemaVersion: 1, pluginVersion: "0.23.0", repoSlug: "repo-00000000", startedAt: "2026-10-07T07:00:00Z" },
    { kind: "session", runId: RUN, sessionHash: "h1" },
    row("planning", 41091, "ok"),
    row("planning", 210000, "breach"),
  ]);
  const rec = readRunRecords(dir).get("h1");
  assert.deepEqual(rec.agentDepths.map((r) => r.tokens), [41091, 210000]);
});

test("agentDepthTable: count, p50, max, warns, breaches and unknowns per stage", () => {
  const summaries = [
    { agentDepths: [row("planning", 100000, "ok"), row("planning", 160000, "warn")] },
    { agentDepths: [row("planning", 210000, "breach"), row("execution", 50000, "ok"), row("execution", 40000, "unknown")] },
  ];
  assert.deepEqual(agentDepthTable(summaries), [
    { stage: "planning", count: 3, p50: 160000, max: 210000, warns: 1, breaches: 1, unknowns: 0 },
    { stage: "execution", count: 2, p50: 45000, max: 50000, warns: 0, breaches: 0, unknowns: 1 },
  ]);
});

// Planning and execution never share a session window — a Clear + /devcycle:continue sits between
// them — so the planning stage and the run's workload line land in different windows of one run.
const RUN_LINE = { kind: "run", runId: RUN, schemaVersion: 1, pluginVersion: "0.23.0", repoSlug: "repo-00000000", startedAt: "2026-10-07T07:00:00Z" };
const PLANNING = { kind: "stage", runId: RUN, stage: "planning", startedAt: "2026-10-07T07:00:00Z", endedAt: "2026-10-07T08:00:00Z" };
const WORKLOAD = { kind: "workload", runId: RUN, plannedTaskCount: 9 };
const sessionLine = (sessionHash) => ({ kind: "session", runId: RUN, sessionHash });
const sensorInactive = (lines) => [...readRunRecords(runsDir(lines)).values()]
  .flatMap((rec) => emitComplianceCandidates([], rec)).filter((c) => c.type === "sensor-inactive");

test("sensor-inactive: a run whose planning produced a plan but no agent-depth rows is flagged once", () => {
  assert.ok(COMPLIANCE_TYPES.includes("sensor-inactive"));
  const candidates = sensorInactive([RUN_LINE, sessionLine("hA"), PLANNING, sessionLine("hB"), WORKLOAD]);
  assert.deepEqual(candidates, [{ type: "sensor-inactive", stage: "planning", plannedTasks: 9, sessions_sampled: 1 }]);
  const [cohort] = complianceCandidatesOf([{ id: "s1", pluginVersion: "0.23.0", complianceCandidates: candidates }]);
  assert.match(formatComplianceCandidate(cohort), /^CANDIDATE: sensor-inactive stage=planning plannedTasks=9 sessions=1/);
});

test("sensor-inactive: a planning agent-depth row in either window of the run clears it", () => {
  assert.deepEqual(sensorInactive([RUN_LINE, sessionLine("hA"), PLANNING, row("planning", 1, "ok"), sessionLine("hB"), WORKLOAD]), []);
  assert.deepEqual(sensorInactive([RUN_LINE, sessionLine("hA"), PLANNING, sessionLine("hB"), WORKLOAD, row("planning", 1, "ok")]), []);
});

test("sensor-inactive: silent for a run predating the sensor, or one that planned no tasks", () => {
  assert.deepEqual(sensorInactive([{ ...RUN_LINE, pluginVersion: "0.22.1" }, sessionLine("hA"), PLANNING, sessionLine("hB"), WORKLOAD]), []);
  assert.deepEqual(sensorInactive([RUN_LINE, sessionLine("hA"), PLANNING, sessionLine("hB")]), []);
});

test("impactScores: a gate-ran event is a neutral marker, never an impact row", () => {
  const record = { events: [{ kind: "event", event: "gate-ran", stage: "planning", result: "pass", culprit: null, ts: "2026-10-07T07:00:00Z" }], stages: [] };
  assert.deepEqual(impactScores(record, {}).map((s) => s.event), []);
});

test("impactScores: a spec-review event is a neutral marker, while other brainstorm events still score", () => {
  const record = {
    events: [
      { kind: "event", event: "spec-review", stage: "brainstorm", result: "fail", culprit: null, ts: "2026-10-16T07:00:00Z" },
      { kind: "event", event: "user-correction-at-gate", stage: "brainstorm", culprit: null, ts: "2026-10-16T07:05:00Z" },
    ],
    stages: [],
  };
  assert.deepEqual(impactScores(record, {}).map((s) => s.event), ["user-correction-at-gate"]);
});

// The section as renderReport prints it: from its heading up to the next heading.
function agentDepthSection(report) {
  const lines = report.split("\n");
  const start = lines.indexOf("### Agent depth by stage (observed)");
  assert.ok(start >= 0, "the agent-depth section is rendered");
  const end = lines.findIndex((l, i) => i > start && /^#{2,3} /.test(l));
  return lines.slice(start, end).join("\n");
}

test("renderReport: the agent-depth section tables run-record rows per stage, and says so when there are none", () => {
  const SESSION = "sess-agent-depth-1";
  const dir = runsDir([
    { kind: "run", runId: RUN, schemaVersion: 1, pluginVersion: "0.23.0", repoSlug: "repo-00000000", startedAt: "2026-10-07T07:00:00Z" },
    { kind: "session", runId: RUN, sessionHash: createHash("sha256").update(SESSION).digest("hex") },
    row("planning", 41091, "ok"),
    row("planning", 210000, "breach"),
  ]);
  const turn = { sessionId: SESSION, isSidechain: false, type: "assistant", timestamp: "2026-10-07T07:05:00.000Z",
    message: { model: "claude-opus-5", usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20 } } };
  const ctx = { repo: "devcycle", today: "2026-10-07", scope: "every devcycle-tagged session" };

  const withRows = agentDepthSection(renderReport([summarizeSession(SESSION, [turn], readRunRecords(dir))], ctx));
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const header = `| Stage | Dispatches | p50 depth | Max depth | Warn (${OB}–${HS}% of window) | Breach (≥${HS}% of window) | Unknown window |`;
  assert.match(withRows, new RegExp(escape(header)));
  assert.match(withRows, /\| planning \| 2 \| 125545\.5 \| 210000 \| 0 \| 1 \| 0 \|/);
  assert.match(withRows, new RegExp(escape(`warn from ${OB}% of the subagent's context window, breach from ${HS}%, unknown when no window was known for it`)));
  assert.doesNotMatch(withRows, /150k|200k|150–200k/);
  assert.match(withRows, /agent-depth rows the dispatch-sensor hook writes/);

  const empty = agentDepthSection(renderReport([summarizeSession(SESSION, [turn])], ctx));
  assert.match(empty, /no agent-depth records \(the dispatch-sensor hook writes one per finished subagent\)/);
  assert.doesNotMatch(empty, /\| planning \|/);
});

test("renderReport: the depth disclosure and the bins appendix say the bins are absolute and the bands are window fractions", () => {
  const SESSION = "sess-depth-disclosure-1";
  const turn = { sessionId: SESSION, isSidechain: false, type: "assistant", timestamp: "2026-10-07T07:05:00.000Z",
    message: { model: "claude-opus-5", usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20 } } };
  const report = renderReport([summarizeSession(SESSION, [turn])], { repo: "devcycle", today: "2026-10-07", scope: "every devcycle-tagged session" });
  assert.ok(report.includes("Depth bins are absolute token counts, because cache-read cost grows with absolute tokens."));
  assert.ok(report.includes(`or at the ceiling of ${wholePercent(CEILING)}% of the window; its fallback, when no price or reset cost is known, is the depth bands`));
  assert.ok(report.includes(`a fraction of the model's context window — over budget from ${OB}%, hard stop from ${HS}% —`));
  assert.ok(report.includes(`These bins are not the context-depth bands, which are fractions of the model's window (over budget from ${OB}%, hard stop from ${HS}%).`));
  const lines = report.split("\n");
  const at = lines.indexOf("### Turns by depth bin (absolute tokens)");
  assert.ok(at >= 0, "the appendix heading names absolute depth bins");
  assert.match(lines[at + 2], /These bins are not the context-depth bands/);
  assert.doesNotMatch(report, /^#+ .*context.depth bands/im);
});

test("impactScores: research-verdict is a neutral marker, never an impact row", () => {
  const record = {
    events: [
      { kind: "event", event: "research-verdict", stage: "brainstorm", researchVerdict: "dispatched", signals: "prior-art", culprit: null, ts: "2026-12-08T07:00:00Z" },
      { kind: "event", event: "research-verdict", stage: "brainstorm", researchVerdict: "stopped", culprit: null, ts: "2026-12-08T07:05:00Z" },
    ],
    stages: [],
  };
  assert.deepEqual(impactScores(record, {}).map((s) => s.event), []);
});
