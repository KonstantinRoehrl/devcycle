import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { readRunRecords, rejectsByDepthBand, renderReport, resetReport, summarizeSession } from "../../scripts/doctor.mjs";

const RUN = "0f1e2d3c4b5a6978", OLD_RUN = "1f1e2d3c4b5a6978";
const runLine = (runId) => ({ kind: "run", runId, schemaVersion: 1, pluginVersion: "0.39.0", repoSlug: "repo-00000000", startedAt: "2026-12-03T07:00:00Z" });
const session = (sessionHash, runId = RUN) => ({ kind: "session", runId, sessionHash });
const implementer = (taskId, agentId, reviewRound = 0, retryIndex = 0) => ({ kind: "dispatch", runId: RUN, taskId, agentType: "devcycle:implementer",
  ...(agentId ? { agentId } : {}), model: "claude-sonnet-5-5", modelSource: "explicit", startedAt: "2026-12-03T07:00:00Z",
  endedAt: "2026-12-03T07:10:00Z", outcome: "complete", reviewRound, retryIndex });
const reviewer = (taskId, agentId, reviewRound) => ({ ...implementer(taskId, agentId, reviewRound), agentType: "devcycle:task-reviewer" });
const trace = (agentId, peakBand) => ({ kind: "agent-trace", runId: RUN, agentId, agentType: "devcycle:implementer", peakBand });
const verdict = (taskId, round, blockingCount, conformance = "pass") => ({ kind: "verdict", runId: RUN, taskId, round, blockingCount, evidenceClass: "red-green", conformance });
const sessionEnd = (sessionHash, rule) => ({ kind: "session-end", runId: RUN, sessionHash, stage: "execution", rule, action: "reset" });

function runsDir(files) {
  const dir = makeTempDir("doctor-reset");
  mkdirSync(join(dir, "repo-00000000"), { recursive: true });
  for (const [runId, lines] of Object.entries(files))
    writeFileSync(join(dir, "repo-00000000", `${runId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

test("rejectsByDepthBand joins each review to its implementer's worst depth band and counts what it cannot join", () => {
  const dispatches = [
    implementer("1", "a1"),
    implementer("2", "a2", 0, 0), implementer("2", "a3", 0, 1), implementer("2", "a4", 1),
    reviewer("2", "r9", 1),
    implementer("3", null), implementer("4", "a9"),
  ];
  const agentTraces = [trace("a1", "ok"), trace("a2", "hard-stop"), trace("a3", "ok"), trace("a3", "over-budget"), trace("a4", "")];
  const verdicts = [
    verdict("1", 1, 0), verdict("1", 1, 2), // the later verdict of one round is the one that counts
    verdict("2", 1, 0, "fail"), verdict("2", 2, 0),
    verdict("3", 1, 0), verdict("4", 1, 0), verdict("5", 1, 1),
  ];
  assert.deepEqual(rejectsByDepthBand({ dispatches, agentTraces, verdicts }), {
    rows: [
      { band: "ok", reviewed: 1, rejected: 1 },
      { band: "over-budget", reviewed: 1, rejected: 1 },
      { band: "unknown", reviewed: 1, rejected: 0 },
    ],
    unjoined: 3,
  });
});

test("resetReport: the join spans a run's session windows; rules are counted and sessions without a row only where a run writes them", () => {
  const dir = runsDir({
    [RUN]: [
      runLine(RUN),
      session("h1"), sessionEnd("h1", "table"),
      session("h2"), implementer("1", "a1"),
      session("h3"), trace("a1", "over-budget"), verdict("1", 1, 1), sessionEnd("h3", "cost"),
      session("h4"),
    ],
    [OLD_RUN]: [runLine(OLD_RUN), session("h9", OLD_RUN), session("h8", OLD_RUN)],
  });
  const records = readRunRecords(dir);
  assert.deepEqual(records.get("h3").sessionEnds.map((r) => r.rule), ["cost"]);
  assert.deepEqual(resetReport([...records.values()]), {
    rejects: { rows: [{ band: "over-budget", reviewed: 1, rejected: 1 }], unjoined: 0 },
    rules: [{ rule: "cost", count: 1 }, { rule: "table", count: 1 }],
    withoutRow: 2,
  });
});

test("resetReport: a session's several endings at one stage count once, under the later rule; another stage counts apart", () => {
  const dir = runsDir({
    [RUN]: [
      runLine(RUN), session("h1"), session("h2"),
      sessionEnd("h1", "table"), // lands in h2's window, yet is the earlier ending
      session("h1"), sessionEnd("h1", "cost"), { ...sessionEnd("h1", "table"), stage: "planning" },
    ],
  });
  assert.deepEqual(resetReport([...readRunRecords(dir).values()]).rules, [{ rule: "cost", count: 1 }, { rule: "table", count: 1 }]);
});

// The section as renderReport prints it: from its heading up to the next heading.
function sectionOf(report, heading) {
  const lines = report.split("\n");
  const start = lines.indexOf(heading);
  assert.ok(start >= 0, `${heading} is rendered`);
  const end = lines.findIndex((l, i) => i > start && /^#{2,3} /.test(l));
  return lines.slice(start, end).join("\n");
}

test("renderReport: the rejects-by-depth and session-end sections table the run's rows, and say so when there are none", () => {
  const SESSION = "sess-doctor-reset-1";
  const hash = createHash("sha256").update(SESSION).digest("hex");
  const dir = runsDir({ [RUN]: [runLine(RUN), session(hash), implementer("1", "a1"), trace("a1", "hard-stop"), verdict("1", 1, 1), sessionEnd(hash, "ceiling")] });
  const turn = { sessionId: SESSION, isSidechain: false, type: "assistant", timestamp: "2026-12-03T07:05:00.000Z",
    message: { model: "claude-opus-5", usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20 } } };
  const ctx = { repo: "devcycle", today: "2026-12-03", scope: "every devcycle-tagged session" };

  const report = renderReport([summarizeSession(SESSION, [turn], readRunRecords(dir))], ctx);
  const rejects = sectionOf(report, "### Task-review rejects by implementer depth band (observed)");
  assert.match(rejects, /\| Implementer peak band \| Reviewed \| Rejected \| Reject rate \|/);
  assert.match(rejects, /\| hard-stop \| 1 \| 1 \| 100% \|/);
  assert.match(rejects, /0 verdict\(s\) could not be joined/);
  const rules = sectionOf(report, "### Which rule ended each session (observed)");
  assert.match(rules, /\| ceiling \| 1 \|/);
  assert.match(rules, /0 session\(s\) in runs that record session ends wrote none/);

  const empty = renderReport([summarizeSession(SESSION, [turn])], ctx);
  assert.match(sectionOf(empty, "### Task-review rejects by implementer depth band (observed)"), /no review joined to an implementer's agent-trace row/);
  assert.match(sectionOf(empty, "### Which rule ended each session (observed)"), /no session-end records/);
});
