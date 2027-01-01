// `doctor.mjs --run <id>` reports one run: its sessions are found through the run records, tagged or not, and the
// scope line says what is missing, shared with another run or still in progress (#603).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hashSession } from "../../src/core/run-store.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { writeInto } from "./helpers.mjs";

const SCRIPT = fileURLToPath(new URL("../../src/measure/doctor.mjs", import.meta.url));
const [RUN, OTHER, GONE, TWICE, SPLIT] = ["00000000000000a1", "00000000000000a2", "00000000000000a3", "00000000000000a4", "00000000000000a5"];
// One priced request each: 1,000 output tokens of claude-opus-5-5 per unit, so a session's share is easy to read off.
const session = (id, units, over = {}) => JSON.stringify({ type: "assistant", sessionId: id, timestamp: "2026-12-01T10:00:00.000Z",
  message: { id: `m-${id}`, model: "claude-opus-5-5", content: [], usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: units * 1000 } }, ...over });
const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
const sessionRows = (ids) => ids.map((id) => ({ kind: "session", sessionHash: hashSession(id) }));
const record = (runId, ids) => jsonl([{ kind: "run", runId, schemaVersion: 1, pluginVersion: "0.41.15", profile: "standard" }, ...sessionRows(ids)]);

const root = makeTempDir("doctor-run-filter-");
const transcript = (id, ...rows) => writeInto(root, `projects/p/${id}.jsonl`, rows.join("\n") + "\n");
transcript("tagged", session("tagged", 1, { attributionSkill: "devcycle:cycle" }));
writeInto(root, "projects/p/tagged/subagents/agent-x.jsonl", session("tagged", 2, { isSidechain: true, agentId: "x", message: { ...JSON.parse(session("x", 2)).message, id: "m-sub" } }) + "\n");
transcript("untagged", session("untagged", 4));
transcript("shared", session("shared", 8, { attributionSkill: "devcycle:cycle" }));
transcript("elsewhere", session("elsewhere", 16, { attributionSkill: "devcycle:cycle" }));
transcript("live", session("live", 32, { attributionSkill: "devcycle:cycle", timestamp: new Date().toISOString() }));
for (const [id, units] of [["early", 64], ["owner", 128], ["both", 256], ["late", 512]])
  transcript(id, session(id, units));
writeInto(root, `runs/repo-1/${RUN}.jsonl`, record(RUN, ["tagged", "untagged", "shared", "deleted"]));
writeInto(root, `runs/repo-1/${OTHER}.jsonl`, record(OTHER, ["shared", "elsewhere"]));
writeInto(root, `runs/repo-1/${GONE}.jsonl`, record(GONE, ["deleted"]));
writeInto(root, `runs/repo-1/${TWICE}.jsonl`, record(TWICE, ["elsewhere"]));
writeInto(root, `runs/repo-2/${TWICE}.jsonl`, record(TWICE, ["live"]));
// Only the folder that minted a run holds its `run` row. The other folders' files are read both before and after it.
writeInto(root, `runs/repo-0/${SPLIT}.jsonl`, jsonl(sessionRows(["early"])));
writeInto(root, `runs/repo-1/${SPLIT}.jsonl`, record(SPLIT, ["owner", "both"]));
writeInto(root, `runs/repo-2/${SPLIT}.jsonl`, jsonl(sessionRows(["late", "both"])));
writeInto(root, "checkout/.devcycle/state.md", `# devcycle state\n- stage: done\n- run: ${TWICE}\n`);
writeInto(root, "no-cycle/note.txt", "");

const doctor = (args, cwd = root) => spawnSync(process.execPath, [SCRIPT, "--dir", join(root, "projects"), ...args], {
  cwd, encoding: "utf8", env: { ...process.env, PATH: "", CLAUDE_CODE_SESSION_ID: "", DEVCYCLE_RUNS_DIR: join(root, "runs"), DEVCYCLE_DOCTOR_DIR: join(root, "doctor"), HOME: root, USERPROFILE: root },
});
const json = (args, cwd) => {
  const r = doctor([...args, "--json"], cwd);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const ids = (report) => report.sessions.map((s) => s.id).sort();
const unit = () => json(["--run", OTHER]).totals.costUSD / 24;

test("--run reports the run's own sessions, subagents and untagged ones included, and no other", () => {
  const report = json(["--run", RUN]);
  assert.deepEqual(ids(report), ["shared", "tagged", "untagged"]);
  assert.equal(Math.round(report.totals.costUSD / unit()), 1 + 2 + 4 + 8);
});

test("the scope line names the run, the sessions with no transcript and the session another run shares", () => {
  const scope = `run ${RUN}, 3 of 4 sessions read (the others have no transcript left), 1 session also in another run and counted whole`;
  assert.ok(doctor(["--run", RUN]).stdout.includes(`Scope: ${scope} · Sessions: 3`));
  assert.equal(json(["--run", RUN]).overview.scope, scope);
});

test("a session shared with another run is reported under the run that was asked for", () => {
  for (const run of [RUN, OTHER]) assert.equal(json(["--run", run]).sessions.find((s) => s.id === "shared").runId, run);
});

test("a run recorded under two repositories is read from both, and a session in progress counts in the overview", () => {
  const report = json(["--run", TWICE]);
  assert.deepEqual(ids(report), ["elsewher", "live"]);
  assert.match(report.overview.scope, /1 session also in another run and counted whole, 1 session still in progress$/);
  assert.equal(report.sessions.find((s) => s.id === "live").inProgress, true);
  assert.equal(report.inFlight.excluded, 0);
  assert.equal(Math.round(report.overview.reconciliation.settledTotal / unit()), 16 + 32);
});

test("the run's id, version and profile reach every session, though only one repository's file holds the `run` row", () => {
  const report = json(["--run", SPLIT]);
  assert.deepEqual(ids(report), ["both", "early", "late", "owner"]);
  for (const s of report.sessions) assert.deepEqual([s.runId, s.pluginVersion, s.profile], [SPLIT, "0.41.15", "standard"], s.id);
  assert.equal(report.cycles.length, 1);
  assert.deepEqual(report.runs.map((r) => Math.round(r.costUSD / unit())), [64 + 128 + 256 + 512]);
});

test("--run current takes the run from this checkout's state file", () => {
  assert.deepEqual(ids(json(["--run", "current"], join(root, "checkout"))), ["elsewher", "live"]);
});

test("a run that cannot be reported exits 1 with one line that says why", () => {
  for (const [args, cwd, line] of [
    [["--run", "00000000000000ff"], root, "doctor: no run record holds run 00000000000000ff"],
    [["--run", "../repo-1/x"], root, "doctor: no run record holds run ../repo-1/x"],
    [["--run", GONE], root, `doctor: run ${GONE} cannot be reported: none of its 1 session(s) has a transcript left`],
    [["--run", "current"], join(root, "no-cycle"), "doctor: --run current needs a .devcycle/state.md here that names a run"],
  ]) {
    const r = doctor(args, cwd);
    assert.deepEqual([r.status, r.stdout, r.stderr.trim()], [1, "", line]);
  }
});

test("a report on one run leaves the revert candidates of the whole corpus alone", () => {
  assert.equal(doctor(["--run", RUN]).status, 0);
  assert.equal(existsSync(join(root, "doctor", "revert-candidates.json")), false);
  doctor([]);
  assert.equal(existsSync(join(root, "doctor", "revert-candidates.json")), true);
});
