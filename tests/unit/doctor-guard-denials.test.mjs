// The guard-denial row (#742): its schema, and doctor's count of denials per rule.
import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { readRunRecords, renderReport, summarizeSession } from "../../scripts/doctor.mjs";
import { recordPath } from "../../scripts/run-record.mjs";

const RUN = "0f1e2d3c4b5a6978";
const SESSION = "sess-guard-denials-1";
const hash = createHash("sha256").update(SESSION).digest("hex");
const RUN_LINE = { kind: "run", runId: RUN, schemaVersion: 1, pluginVersion: "0.42.0", repoSlug: "repo-00000000", startedAt: "2026-12-26T07:00:00Z" };
const denial = (rule, agentType, subcommand) => ({ kind: "guard-denial", runId: RUN, stage: "execution", rule, agentType, subcommand, ts: "2026-12-26T07:01:00Z" });
const turn = { sessionId: SESSION, isSidechain: false, type: "assistant", timestamp: "2026-12-26T07:05:00.000Z",
  message: { model: "claude-opus-5", usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20 } } };

function report(rows) {
  const dir = makeTempDir("doctor-guard-denials-");
  mkdirSync(join(dir, "repo-00000000"), { recursive: true });
  writeFileSync(join(dir, "repo-00000000", `${RUN}.jsonl`), [RUN_LINE, { kind: "session", runId: RUN, sessionHash: hash }, ...rows].map((row) => JSON.stringify(row)).join("\n") + "\n");
  return renderReport([summarizeSession(SESSION, [turn], readRunRecords(dir))], { repo: "devcycle", today: "2026-12-26", scope: "every devcycle-tagged session" });
}

test("doctor counts the git guard's denials per rule, with who ran them and which subcommands", () => {
  const out = report([
    denial("read-only", "devcycle:task-reviewer", "init"), denial("read-only", "devcycle:task-reviewer", "init"), denial("read-only", "devcycle:implementer", "stash"),
    denial("stash", null, "stash"), denial("poll-loop", "devcycle:implementer", null),
  ]);
  const at = out.indexOf("### Git guard denials");
  assert.ok(at !== -1, "the section is rendered");
  const rows = out.slice(at).split("\n").filter((line) => line.startsWith("| ")).slice(0, 5);
  assert.match(rows[0], /^\| Rule \| Denials \(observed\) \| Who \| Git subcommands \|$/);
  const body = rows.filter((line) => !/^\| (?:Rule|-)/.test(line));
  assert.match(body[0], /^\| read-only \| 3 \| devcycle:task-reviewer 2, devcycle:implementer 1 \| init 2, stash 1 \|$/);
  assert.match(body[1], /^\| poll-loop \| 1 \| devcycle:implementer 1 \| — \|$/);
  assert.match(body[2], /^\| stash \| 1 \| main thread 1 \| stash 1 \|$/);
});

test("doctor renders no denial section when no run recorded a denial", () => {
  assert.doesNotMatch(report([]), /Git guard denials/);
});

test("run-record appends a guard-denial row, stamps it, and refuses a rule or subcommand that is no plain name", () => {
  const RUN_RECORD = fileURLToPath(new URL("../../scripts/run-record.mjs", import.meta.url));
  const runs = makeTempDir("guard-denial-runs-");
  const repo = "/tmp/demo-guard-denial";
  const append = (...flags) => spawnSync(process.execPath, [RUN_RECORD, "append", "--run", RUN, "--repo", repo, "--kind", "guard-denial", "--stage", "execution", ...flags],
    { encoding: "utf8", env: { ...process.env, DEVCYCLE_RUNS_DIR: runs } });
  assert.equal(append("--rule", "read-only", "--agentType", "null", "--subcommand", "null").status, 0);
  for (const flags of [["--rule", "git stash", "--agentType", "null", "--subcommand", "null"], ["--rule", "stash", "--agentType", "null", "--subcommand", "$X"], ["--agentType", "null", "--subcommand", "null"]])
    assert.equal(append(...flags).status, 1, flags.join(" "));
  process.env.DEVCYCLE_RUNS_DIR = runs;
  const rows = readFileSync(recordPath(repo, RUN), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(rows.length, 1);
  const [{ ts, ...row }] = rows;
  assert.match(ts, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(row, { kind: "guard-denial", runId: RUN, stage: "execution", rule: "read-only", agentType: null, subcommand: null });
});
