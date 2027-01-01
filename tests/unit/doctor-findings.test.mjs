// Doctor's findings section (#691): severity and outcome per catch point, cost per confirmed finding, missed defects, red gates.
import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { readRunRecords, summarizeSession } from "../../src/measure/doctor-corpus.mjs";
import { buildJsonReport, renderReport } from "../../src/measure/doctor-report.mjs";
import { findingsReport } from "../../src/measure/doctor-findings.mjs";
import { compareVersions } from "../../src/core/pure/versions.mjs";

const RUN = "0f1e2d3c4b5a6978";
const turn = (sessionId) => ({ sessionId, isSidechain: false, type: "assistant", timestamp: "2026-12-30T07:05:00.000Z",
  message: { model: "claude-opus-5", usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20 } } });

// `runs` maps a run id to its rows, or to `{ version, sessions: [rows, rows] }`.
function summariesOf(runs) {
  const dir = makeTempDir("doctor-findings-");
  mkdirSync(join(dir, "repo-00000000"), { recursive: true });
  const ids = [];
  for (const [runId, given] of Object.entries(runs)) {
    const { version = "0.42.0", sessions } = Array.isArray(given) ? { sessions: [given] } : given;
    const rows = sessions.flatMap((own, i) => {
      ids.push(`${runId}-${i}`);
      return [{ kind: "session", sessionHash: createHash("sha256").update(`${runId}-${i}`).digest("hex") }, ...own];
    });
    writeFileSync(join(dir, "repo-00000000", `${runId}.jsonl`),
      [{ kind: "run", schemaVersion: 1, pluginVersion: version, repoSlug: "repo-00000000", startedAt: "2026-12-30T07:00:00Z" }, ...rows]
        .map((row) => JSON.stringify({ runId, ...row })).join("\n") + "\n");
  }
  const records = readRunRecords(dir);
  return ids.map((id) => summarizeSession(id, [turn(id)], records));
}
const report = (runs) => findingsReport(summariesOf(runs), { compareVersions });
const section = (runs) => {
  const out = renderReport(summariesOf(runs), { repo: "devcycle", today: "2026-12-30", scope: "every devcycle-tagged session" });
  const at = out.indexOf("### Findings by where they were caught");
  return at === -1 ? null : out.slice(at, out.indexOf("## Your culprits"));
};

const found = (caughtAt, round, counts, over = {}) => ({ kind: "findings", caughtAt, round, counts, ts: `2026-12-30T08:00:0${round}Z`, ...over });
const cost = (stage, agentType, usd) => ({ kind: "agent-cost", stage, agentType, usd, ts: "2026-12-30T08:00:00Z" });
const event = (name, stage, over = {}) => ({ kind: "event", event: name, stage, ts: "2026-12-30T08:00:00Z", ...over });
const taskVerdict = { kind: "verdict", taskId: "1", round: 1, blockingCount: 0, evidenceClass: "red-green", conformance: "pass" };

test("findings at two stages are shown by severity and stage, with the reviewers' cost per confirmed finding", () => {
  const text = section({ [RUN]: [
    taskVerdict,
    found("task-review", 1, { "high-fixed": 1, "low-unverified": 2 }, { task: "1" }), found("task-review", 1, {}, { task: "2" }),
    found("branch-review", 1, { "high-fixed": 1, "medium-deferred": 2, "low-refuted": 1 }),
    cost("execution", "devcycle:task-reviewer", 1), cost("execution", "devcycle:implementer", 40), cost("branch-review", "devcycle:red-team-reviewer", 3),
  ] });
  assert.match(text, /^\| Version \| Caught at \| critical · high · medium · low \(observed\) \| fixed \| deferred \| refuted \| unverified \| Passes \|/m);
  const rows = text.split("\n").filter((line) => line.startsWith("| 0.42.0"));
  assert.deepEqual(rows, [
    "| 0.42.0 | task review | 0 · 1 · 0 · 2 | 1 | 0 | 0 | 2 | 2 | 1 | 1 of 1 | $1.00 | $1.00 |",
    "| 0.42.0 | branch review | 0 · 1 · 2 · 1 | 1 | 2 | 1 | 0 | 1 | 0 | 1 of 1 | $3.00 | $1.00 |",
  ]);
  assert.match(text, /neither good nor bad by itself/);
  assert.match(text, /Not seen here: defects that got past every check/);
});

test("a valid pull request comment counts as missed, and a run without a reconcile is not known, never nothing missed", () => {
  const missed = (runs) => /^- Missed .*$/m.exec(section(runs) ?? "")?.[0];
  const pr = found("pull-request", 1, { "high-fixed": 1, "medium-deferred": 1, "low-refuted": 1 }, { pass: "0a1b2c3d4e5f" });
  assert.equal(missed({ [RUN]: [pr] }), "- Missed (valid defects raised in the pull request): 2 in 1 run(s).");
  assert.equal(missed({ [RUN]: [taskVerdict] }), "- Missed (valid defects raised in the pull request): not known for 1 run(s) with no recorded reconcile.");
  assert.equal(missed({ [RUN]: [pr], aaaaaaaaaaaaaaaa: [taskVerdict] }), "- Missed (valid defects raised in the pull request): 2 in 1 run(s); not known for 1 run(s) with no recorded reconcile.");
  const [row] = report({ [RUN]: [pr] }).rows;
  assert.deepEqual([row.costUsd, row.usdPerConfirmed], [null, null], "a pull request has no recorded cost");
});

test("the newest row of a pass counts, across the run's sessions", () => {
  const later = found("branch-review", 1, { "high-fixed": 1 }, { ts: "2026-12-30T09:00:00Z" });
  // The newer row is read first, so reading order alone would pick the older one.
  const { rows } = report({ [RUN]: { sessions: [[later], [found("branch-review", 1, { "high-deferred": 1 })]] } });
  assert.deepEqual(rows.map((r) => [r.passes, r.outcomes.fixed, r.outcomes.deferred]), [[1, 1, 0]]);
});

test("a review recorded before this row existed is not recorded, and a pass with unobserved items did not find nothing", () => {
  const { rows, notRecorded } = report({
    [RUN]: [taskVerdict, event("review-depth", "branch-review"), { kind: "stage", stage: "on-device", startedAt: "2026-12-30T07:01:00Z", endedAt: "2026-12-30T07:02:00Z", outcome: "complete" }],
    aaaaaaaaaaaaaaaa: [taskVerdict, found("task-review", 1, {}, { task: "1" }), found("on-device", 1, {}, { unobserved: 3 })],
  });
  assert.deepEqual(notRecorded, { "task-review": 1, "branch-review": 1, "on-device": 1 });
  assert.deepEqual(rows.map((r) => [r.caughtAt, r.passes, r.foundNothing]), [["task-review", 1, 1], ["on-device", 1, 0]]);
});

test("one task or round without its row is not recorded, and its run is out of the ratio on both sides", () => {
  const verdictOf = (taskId, round) => ({ ...taskVerdict, taskId, round });
  const row = (fixed) => found("task-review", 1, { "high-fixed": fixed }, { task: "1" });
  const reviewer = (usd) => cost("execution", "devcycle:task-reviewer", usd);
  const { rows, notRecorded } = report({
    [RUN]: [verdictOf("1", 1), verdictOf("2", 1), row(1), reviewer(1)],
    bbbbbbbbbbbbbbbb: [verdictOf("1", 1), verdictOf("1", 2), row(1), reviewer(1)],
    aaaaaaaaaaaaaaaa: [verdictOf("1", 1), row(2), reviewer(4)],
  });
  assert.deepEqual(notRecorded, { "task-review": 2 });
  assert.deepEqual(rows.map((r) => [r.passes, r.outcomes.fixed, r.runs, r.pricedRuns, r.costUsd, r.usdPerConfirmed]), [[3, 4, 3, 1, 4, 2]]);
});

test("a run with an unpriced reviewer is out of the ratio on both sides, and nothing confirmed gives no ratio", () => {
  const reviewer = (usd) => cost("branch-review", "devcycle:red-team-reviewer", usd);
  const { rows } = report({ [RUN]: [found("branch-review", 1, { "high-fixed": 2 }), reviewer(4)], aaaaaaaaaaaaaaaa: [found("branch-review", 1, { "high-fixed": 6 }), reviewer(4), reviewer(null)] });
  assert.deepEqual(rows.map((r) => [r.outcomes.fixed, r.runs, r.pricedRuns, r.costUsd, r.usdPerConfirmed]), [[8, 2, 1, 4, 2]]);
  assert.equal(report({ [RUN]: [found("branch-review", 1, { "low-refuted": 1 }), reviewer(4)] }).rows[0].usdPerConfirmed, null);
});

test("a row says how many of its runs the two cost columns cover", () => {
  const reviewer = (usd) => cost("branch-review", "devcycle:red-team-reviewer", usd);
  const rowsOf = (runs) => section(runs).split("\n").filter((line) => line.startsWith("|"));
  const [header, , row] = rowsOf({ [RUN]: [found("branch-review", 1, { "high-fixed": 2 }), reviewer(4)], aaaaaaaaaaaaaaaa: [found("branch-review", 1, { "high-fixed": 6 }), reviewer(null)] });
  assert.match(header, /\| Runs costed \| Reviewer cost \(observed\) \| Cost per confirmed finding \(derived\) \|$/);
  assert.equal(row, "| 0.42.0 | branch review | 0 · 8 · 0 · 0 | 8 | 0 | 0 | 0 | 2 | 0 | 1 of 2 | $4.00 | $2.00 |");
  assert.match(rowsOf({ [RUN]: [found("pull-request", 1, { "high-fixed": 1 }, { pass: "0a1b2c3d4e5f" })] })[2], /\| none of 1 \| — \| — \|$/);
});

const stage = (name) => ({ kind: "stage", stage: name, startedAt: "2026-12-30T07:01:00Z", endedAt: "2026-12-30T07:02:00Z", outcome: "complete" });

test("a completed branch review stage with no findings row is not recorded, review-depth event or not", () => {
  const runs = { [RUN]: [stage("branch-review")] };
  assert.deepEqual(report(runs).notRecorded, { "branch-review": 1 });
  assert.match(section(runs), /^- Not recorded .*: branch review 1 run\(s\)\.$/m);
});

test("a pass written as not recorded is shown so, and keeps its run out of the ratio", () => {
  const reviewer = cost("branch-review", "devcycle:red-team-reviewer", 3);
  const oneRound = report({ [RUN]: [found("branch-review", 1, null), found("branch-review", 2, { "high-fixed": 1 }), reviewer] });
  assert.deepEqual(oneRound.notRecorded, { "branch-review": 1 });
  assert.deepEqual(oneRound.rows.map((r) => [r.passes, r.foundNothing, r.outcomes.fixed, r.pricedRuns, r.costUsd, r.usdPerConfirmed]), [[1, 0, 1, 0, null, null]]);

  // With no other sign that the check ran, the row alone says it, and the run is one the record holds.
  const alone = report({ [RUN]: [found("on-device", 1, null)] });
  assert.deepEqual([alone.rows, alone.notRecorded, alone.missed.unknownRuns], [[], { "on-device": 1 }, 1]);
});

test("the newest row of a pass counts, whether it holds counts or says not recorded", () => {
  const at = (hour, counts) => found("branch-review", 1, counts, { ts: `2026-12-30T${hour}:00:00Z` });
  const stale = report({ [RUN]: [at("08", { "high-deferred": 1 }), at("09", null)] });
  assert.deepEqual([stale.rows, stale.notRecorded], [[], { "branch-review": 1 }]);
  const superseded = report({ [RUN]: [at("08", null), at("09", { "high-fixed": 1 })] });
  assert.deepEqual([superseded.rows.map((r) => [r.passes, r.outcomes.fixed]), superseded.notRecorded], [[[1, 1]], {}]);
});

test("red gates are counted for task commits and for review fixes, and a review-fix gate is no friction and no win", () => {
  const runs = { [RUN]: [event("gate-pass-clean", "execution", { task: "1" }), event("gate-fail", "execution", { task: "2" }), event("gate-pass-clean", "branch-review"),
    event("fix-round-gate", "branch-review", { result: "fail" }), event("fix-round-gate", "branch-review", { result: "pass" })] };
  assert.match(section(runs), /^- Gate runs that came back red \(observed\): task commits 1 red of 2 · branch-review fixes 1 red of 2\.$/m);
  // A branch review that needed no fix round records no gate event, which is not a lost one.
  assert.match(section({ [RUN]: [event("gate-fail", "execution", { task: "1" })] }), /task commits 1 red of 1 · branch-review fixes none recorded\.$/m);
  assert.ok(summariesOf(runs).every((s) => !s.impact.some((i) => i.event === "fix-round-gate")));
});

test("versions are ordered as versions, --json carries the same figures, and a corpus with no review has no section", () => {
  const runs = { [RUN]: { version: "0.42.0", sessions: [[found("task-review", 1, {}, { task: "1" })]] }, aaaaaaaaaaaaaaaa: { version: "0.9.0", sessions: [[found("task-review", 1, {}, { task: "1" })]] } };
  assert.deepEqual(report(runs).rows.map((r) => r.version), ["0.9.0", "0.42.0"]);
  assert.deepEqual(JSON.parse(JSON.stringify(buildJsonReport(summariesOf(runs)).findings_by_catch_point)), JSON.parse(JSON.stringify(report(runs))));
  assert.equal(section({ [RUN]: [] }), null);
});
