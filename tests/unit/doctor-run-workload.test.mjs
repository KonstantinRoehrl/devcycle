import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import {
  runAggregates, matchedCohorts, versionProfileTable, complianceCandidatesOf,
} from "../../src/measure/doctor-analysis.mjs";
import { readRunRecords, summarizeSession } from "../../src/measure/doctor-corpus.mjs";
import { formatComplianceCandidate } from "../../src/measure/doctor-format.mjs";
import { renderReport, buildJsonReport } from "../../src/measure/doctor-report.mjs";

const RUN = "0f1e2d3c4b5a6978";
const OTHER_RUN = "1f1e2d3c4b5a6978";
const runLine = (runId = RUN) => ({ kind: "run", runId, schemaVersion: 1, pluginVersion: "0.24.0", profile: "standard", knobs: {} });
const triage = (requestKind = "feature") => ({ kind: "triage", requestKind, entryStage: "planning" });
const session = (id) => ({ kind: "session", sessionHash: createHash("sha256").update(id).digest("hex") });
const commit = { kind: "commit", taskId: "1", sha: "a".repeat(40) };
const workload = (over = {}) => ({ kind: "workload", requestKind: "feature", filesChanged: 3, filesCreated: 1, filesDeleted: 0,
  insertions: 100, deletions: 50, plannedTaskCount: 2, waveCount: 1, ...over });
const turn = (sessionId) => ({ sessionId, isSidechain: false, type: "assistant", timestamp: "2026-10-07T07:05:00.000Z",
  message: { model: "claude-opus-5", usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20 } } });

// One summary per named session, joined to run files whose rows are given in file order.
function summaries(ids, ...files) {
  const dir = makeTempDir("doctor-run-workload-");
  mkdirSync(join(dir, "repo-00000000"));
  for (const rows of files)
    writeFileSync(join(dir, "repo-00000000", `${rows[0].runId}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const records = readRunRecords(dir);
  return ids.map((id) => summarizeSession(id, [turn(id)], records));
}
const missing = (sums) => complianceCandidatesOf(sums).filter((c) => c.type === "missing-workload");
const report = (sums) => renderReport(sums, { repo: "x", today: "2026-12-23", scope: "all" });

test("a run's size is its last workload row, whichever session wrote it", () => {
  const first = workload({ insertions: 10, deletions: 0 });
  const last = workload({ insertions: 600, deletions: 0, filesChanged: 9 });
  const oneSession = summaries(["a"], [runLine(), triage(), session("a"), first, last]);
  const twoSessions = summaries(["a", "b"], [runLine(), triage(), session("a"), first, session("b"), last]);
  const backInTheFirst = summaries(["a", "b"], [runLine(), triage(), session("a"), first, session("b"), first, session("a"), last]);
  for (const sums of [oneSession, twoSessions, twoSessions.toReversed(), backInTheFirst]) {
    const [run] = runAggregates(sums);
    assert.deepEqual([run.changedLines, run.filesChanged, run.workloadBand], [600, 9, "L"]);
  }
});

test("a session in two runs takes no size from the run it is not counted under", () => {
  const [summary] = summaries(["a"], [runLine(), session("a"), workload()], [runLine(OTHER_RUN), session("a")]);
  assert.equal(summary.runId, OTHER_RUN);
  assert.equal(summary.workload, null);
});

test("turns per task count only the sessions that wrote a workload row", () => {
  const sums = summaries(["plan", "build"], [runLine(), triage(), session("plan"), session("build"), workload()]);
  assert.deepEqual(sums.map((s) => s.wroteWorkload), [false, true]);
  assert.equal(versionProfileTable(sums)[0].turnsPerTask, 0.5);
});

test("turns per task leave out a session whose workload row belongs to the run it is not counted under", () => {
  const sums = summaries(["a", "b"], [runLine(), session("a"), workload()], [runLine(OTHER_RUN), session("a")],
    [runLine("2f1e2d3c4b5a6978"), session("b"), workload()]);
  assert.equal(versionProfileTable(sums)[0].turnsPerTask, 0.5);
});

test("planned tasks with nothing changed is an unknown size: no band, no cohort, one count line", () => {
  const sums = summaries(["a", "b"], [runLine(), triage(), session("a"), workload(), workload({ filesChanged: 0, insertions: 0, deletions: 0 })],
    [runLine(OTHER_RUN), triage(), session("b"), workload()]);
  const run = runAggregates(sums).find((r) => r.runId === RUN);
  assert.deepEqual([run.workloadBand, run.changedLines, run.filesChanged], [null, null, null]);
  assert.deepEqual([run.tasks, run.requestKind, run.costUSD > 0], [2, "feature", true]);
  assert.deepEqual([...matchedCohorts(runAggregates(sums)).values()].flat().map((r) => r.runId), [OTHER_RUN]);
  const lines = report(sums).split("\n").filter((l) => l.includes("size is unknown"));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^- 1 cycle\(s\) have planned tasks/);
});

test("a corpus whose every recorded size is unknown says so, and one with no record does not", () => {
  const unknown = summaries(["a"], [runLine(), triage(), session("a"), workload({ filesChanged: 0, insertions: 0, deletions: 0 })]);
  assert.match(report(unknown), /size is unknown/);
  assert.equal(buildJsonReport(unknown).runs[0].sizeUnknown, true);
  assert.doesNotMatch(report(summaries(["a"], [runLine(), triage(), session("a")])), /size is unknown/);
});

test("a run with no planned tasks and nothing changed keeps its size, and no count line is printed", () => {
  const sums = summaries(["a"], [runLine(), triage(), session("a"), workload({ plannedTaskCount: 0, filesChanged: 0, insertions: 0, deletions: 0 })]);
  assert.equal(runAggregates(sums)[0].workloadBand, "XS");
  assert.doesNotMatch(report(sums), /size is unknown/);
});

test("a commit booked two sessions after its workload is no missing workload (#668)", () => {
  assert.deepEqual(missing(summaries(["a", "b", "c"], [runLine(), triage(), session("a"), workload(), session("b"), session("c"), commit])), []);
});

test("a run with commits and no workload row is one missing-workload cycle, however many sessions committed", () => {
  const sums = summaries(["a", "b"], [runLine(), triage(), session("a"), commit, session("b"), commit]);
  const [cohort, ...rest] = missing(sums);
  assert.deepEqual(rest, []);
  assert.deepEqual([cohort.commits, cohort.sessions_sampled], [2, 1]);
  assert.match(formatComplianceCandidate(cohort), /^CANDIDATE: missing-workload commits=2 requestKind=feature cycles=1 /);
  assert.match(report(sums), /COLLECTION GAP — 1 committing cycle\(s\) recorded no workload/);
  assert.deepEqual(missing(summaries(["a"], [runLine(), triage("audit"), session("a"), commit])), [], "an audit records none by design");
  assert.deepEqual(missing(summaries(["a"], [runLine(), session("a"), commit])), [], "a run from before the triage row stays silent");
});

test("missing workloads count distinct runs, also when one session committed in two of them", () => {
  const [cohort] = missing(summaries(["a"], [runLine(), triage(), session("a"), commit], [runLine(OTHER_RUN), triage(), session("a"), commit]));
  assert.deepEqual([cohort.commits, cohort.sessions_sampled], [2, 2]);
});

test("a record line's number counts the damaged lines before it, and a torn last line is skipped", () => {
  const dir = makeTempDir("doctor-run-workload-");
  mkdirSync(join(dir, "repo-00000000"));
  const dispatch = (taskId) => ({ kind: "dispatch", taskId, retryIndex: 0, agentType: "devcycle:implementer", startedAt: "2026-10-07T07:05:00.000Z" });
  writeFileSync(join(dir, "repo-00000000", `${RUN}.jsonl`),
    [runLine(), session("torn"), dispatch("1"), "{ torn", "not json", dispatch("2"), commit, '{"kind":"disp'].map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n"));
  const record = readRunRecords(dir).get(session("torn").sessionHash);
  assert.deepEqual([...record.dispatches, ...record.commits].map((r) => r.fileLine), [2, 5, 6]);
});
