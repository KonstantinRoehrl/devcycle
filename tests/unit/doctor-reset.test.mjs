import { slowTier } from "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { readRunRecords, renderReport, resetReport, summarizeSession } from "../../scripts/doctor.mjs";

const RUN = "0f1e2d3c4b5a6978", OLD_RUN = "1f1e2d3c4b5a6978";
const runLine = (runId) => ({ kind: "run", runId, schemaVersion: 1, pluginVersion: "0.39.0", repoSlug: "repo-00000000", startedAt: "2026-12-03T07:00:00Z" });
const session = (sessionHash, runId = RUN) => ({ kind: "session", runId, sessionHash, driven: false });
const driven = (sessionHash) => ({ ...session(sessionHash), driven: true });
const sessionEnd = (sessionHash, rule) => ({ kind: "session-end", runId: RUN, sessionHash, stage: "execution", rule, action: "reset" });

function runsDir(files) {
  const dir = makeTempDir("doctor-reset");
  mkdirSync(join(dir, "repo-00000000"), { recursive: true });
  for (const [runId, lines] of Object.entries(files))
    writeFileSync(join(dir, "repo-00000000", `${runId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

test("resetReport: only a walked session that another followed is a missing row", slowTier(), () => {
  const dir = runsDir({
    [RUN]: [
      runLine(RUN),
      session("h1"), sessionEnd("h1", "table"),
      session("h2"), // walked, followed, wrote none
      driven("d1"), // a driven session records its ending on the drive row instead
      session("d2"), // recorded before session ends were: its row says nothing about driving
      session("h3"), sessionEnd("h3", "cost"),
      session("h4"), // the run's latest session may still be running
    ].map((line) => (line.sessionHash === "d2" ? { kind: "session", runId: RUN, sessionHash: "d2" } : line)),
    [OLD_RUN]: [runLine(OLD_RUN), { kind: "session", runId: OLD_RUN, sessionHash: "h9" }, { kind: "session", runId: OLD_RUN, sessionHash: "h8" }],
  });
  const records = readRunRecords(dir);
  assert.deepEqual(records.get("h3").sessionEnds.map((r) => r.rule), ["cost"]);
  assert.deepEqual(resetReport([...records.values()]), {
    rules: [{ rule: "cost", count: 1 }, { rule: "table", count: 1 }],
    withoutRow: 1,
  });
});

test("resetReport: a walked session that wrote none in a run with no session-end row at all is still missing", () => {
  const dir = runsDir({ [RUN]: [runLine(RUN), session("h1"), session("h2")] });
  assert.equal(resetReport([...readRunRecords(dir).values()]).withoutRow, 1);
});

test("resetReport: a session counts once, under its last ending, across stages and runs", () => {
  const at = (row, ts) => ({ ...row, ts });
  const dir = runsDir({
    [RUN]: [
      runLine(RUN), session("h1"), session("h2"),
      at({ ...sessionEnd("h1", "cost"), stage: "planning", action: "continue" }, "2026-12-03T08:00:00Z"), // in h2's window
      session("h1"), at(sessionEnd("h1", "table"), "2026-12-03T09:00:00Z"),
      session("h2"), at(sessionEnd("h2", "ceiling"), "2026-12-03T10:00:00Z"),
    ],
    [OLD_RUN]: [runLine(OLD_RUN), session("h2", OLD_RUN), at(sessionEnd("h2", "stopped"), "2026-12-03T11:00:00Z")],
  });
  const report = resetReport([...readRunRecords(dir).values()]);
  assert.deepEqual(report.rules, [{ rule: "stopped", count: 1 }, { rule: "table", count: 1 }]);
  assert.equal(report.withoutRow, 0);
});

// The section as renderReport prints it: from its heading up to the next heading.
function sectionOf(report, heading) {
  const lines = report.split("\n");
  const start = lines.indexOf(heading);
  assert.ok(start >= 0, `${heading} is rendered`);
  const end = lines.findIndex((l, i) => i > start && /^#{2,3} /.test(l));
  return lines.slice(start, end).join("\n");
}

test("renderReport: the session-end section tables the run's rows and says so when there are none", () => {
  const SESSION = "sess-doctor-reset-1";
  const hash = createHash("sha256").update(SESSION).digest("hex");
  const dir = runsDir({ [RUN]: [runLine(RUN), session(hash), sessionEnd(hash, "ceiling")] });
  const turn = { sessionId: SESSION, isSidechain: false, type: "assistant", timestamp: "2026-12-03T07:05:00.000Z",
    message: { model: "claude-opus-5", usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20 } } };
  const ctx = { repo: "devcycle", today: "2026-12-03", scope: "every devcycle-tagged session" };

  const report = renderReport([summarizeSession(SESSION, [turn], readRunRecords(dir))], ctx);
  assert.doesNotMatch(report, /Task-review rejects by implementer depth band/);
  const rules = sectionOf(report, "### Which rule ended each session (observed)");
  assert.match(rules, /\| ceiling \| 1 \|/);
  assert.match(rules, /0 walked session\(s\) that a later session followed wrote no session-end row/);

  const empty = renderReport([summarizeSession(SESSION, [turn])], ctx);
  assert.match(sectionOf(empty, "### Which rule ended each session (observed)"), /no session-end records/);
});
