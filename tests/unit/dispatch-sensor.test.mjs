import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { roleOf, roundOf, costDelta, namesModel, depthClass } from "../../hooks/dispatch-sensor.mjs";
import { drafterFactsTag } from "../../scripts/model-policy.mjs";
import { recordAgentWindow } from "../../hooks/lib/agent-windows.mjs";
import { HARD_STOP, OVER_BUDGET, windowFor } from "../../src/core/pure/depth-bands.mjs";
import platform from "../../workflows/lib/platform.js";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { makeRepo, writeInto } from "./helpers.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { repoSlug, hashSession } from "../../src/core/run-store.mjs";
import { readProcesses, recordProcess } from "../../scripts/process-registry.mjs";
import { acquireDriveLock, driveTokenHash, releaseDriveLock } from "../../src/execute/drive-lock.mjs";

const HOOK = fileURLToPath(new URL("../../hooks/dispatch-sensor.mjs", import.meta.url));
const SCHEMA = JSON.parse(readFileSync(new URL("../../data/run-record.schema.json", import.meta.url), "utf8"));
const ROW_SCHEMA = SCHEMA.oneOf.find((b) => b.title === "agent-depth").properties;
const RUN = "00000000000000a1";
const SESSION = "cycle-session-resumed";
const usage = (i, cc, cr, o) => ({ input_tokens: i, cache_creation_input_tokens: cc, cache_read_input_tokens: cr, output_tokens: o });
const HAIKU_WINDOW = windowFor("claude-haiku-4-5-20251001").window;

// `sessions` seeds the run file with the `session` rows cycle.md/continue.md append per real session.
function fixture({ depth = 16149, stage = "planning", run = RUN, model = "claude-haiku-4-5-20251001", sessions = [SESSION] } = {}) {
  const repo = makeRepo();
  writeInto(repo, ".devcycle/state.md", `# devcycle state\n- stage: ${stage}\n- run: ${run}\n`);
  const runsDir = makeTempDir("dispatch-sensor-runs");
  if (sessions.length) {
    const runFile = join(runsDir, repoSlug(gitToplevel(repo)), `${run}.jsonl`);
    mkdirSync(dirname(runFile), { recursive: true });
    writeFileSync(runFile, sessions.map((id) => JSON.stringify({ kind: "session", runId: run, sessionHash: hashSession(id) }) + "\n").join(""));
  }
  const transcript = join(makeTempDir("dispatch-sensor-t"), "agent-a3382414bf84c15db.jsonl");
  writeFileSync(transcript, [
    { type: "user", timestamp: "2026-10-07T07:18:05.680Z", message: { content: "go" } },
    { type: "assistant", timestamp: "2026-10-07T07:18:12.261Z",
      message: { model, usage: usage(depth, 0, 0, 38), content: [{ type: "tool_use", id: "t", name: "Bash", input: {} }] } },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");
  return { repo, runsDir, transcript };
}

function callHook({ repo, runsDir, transcript }, extra = {}) {
  return spawnSync("node", [HOOK], {
    input: JSON.stringify({ hook_event_name: "SubagentStop", agent_id: "a3382414bf84c15db", agent_type: "devcycle:plan-researcher",
      agent_transcript_path: transcript, cwd: repo, session_id: SESSION, stop_hook_active: false, ...extra }),
    encoding: "utf8", env: { ...process.env, DEVCYCLE_RUNS_DIR: runsDir } });
}

// The rows the hook appended: everything in the repo's runs dir except the seeded session rows.
function rows(repo, runsDir) {
  const dir = join(runsDir, repoSlug(gitToplevel(repo)));
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
    .filter((o) => o.kind !== "session");
}

test("a finished subagent leaves one agent-depth row with its final depth", () => {
  const fx = fixture();
  const r = callHook(fx);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  const [row, ...rest] = rows(fx.repo, fx.runsDir).filter((o) => o.kind === "agent-depth");
  assert.equal(rest.length, 0);
  assert.equal(row.kind, "agent-depth");
  assert.equal(row.stage, "planning");
  assert.equal(row.agentType, "devcycle:plan-researcher");
  assert.equal(row.agentId, "a3382414bf84c15db");
  assert.equal(row.model, "claude-haiku-4-5-20251001");
  assert.equal(row.tokens, 16149);
  assert.equal(row.toolUses, 1);
  assert.equal(row.durationMs, 6581);
  assert.equal(row.depth, "ok");
});

const depthRow = (fx) => rows(fx.repo, fx.runsDir).find((o) => o.kind === "agent-depth");
const warnAt = Math.ceil(OVER_BUDGET * HAIKU_WINDOW), breachAt = Math.ceil(HARD_STOP * HAIKU_WINDOW);

test("depth is classed against the model's window: warn from the over-budget fraction, breach from the hard stop, boundary included", () => {
  for (const [tokens, depth] of [[warnAt - 1, "ok"], [warnAt, "warn"], [breachAt - 1, "warn"]]) {
    const fx = fixture({ depth: tokens });
    callHook(fx);
    const row = depthRow(fx);
    assert.deepEqual([row.depth, row.window, row.windowSource], [depth, HAIKU_WINDOW, "pricing"], String(tokens));
    assert.deepEqual(rows(fx.repo, fx.runsDir).filter((o) => o.kind === "event"), []);
  }
  const breach = fixture({ depth: breachAt });
  callHook(breach);
  assert.equal(depthRow(breach).depth, "breach");
  assert.deepEqual(rows(breach.repo, breach.runsDir).filter((o) => o.kind === "event").map((o) => [o.event, o.stage]), [["depth-breach", "planning"]]);
});

test("a Vertex-dated id reaches both rows intact, resolves the window the limiter resolves, and the row's own window re-derives its class", () => {
  const fx = fixture({ depth: breachAt, model: "claude-haiku-4-5@20251001" });
  callHook(fx);
  const row = depthRow(fx);
  assert.deepEqual([row.depth, row.window, row.windowSource], ["breach", HAIKU_WINDOW, "pricing"]);
  assert.equal(depthClass(row.tokens, row.window), row.depth);
  assert.deepEqual(rows(fx.repo, fx.runsDir).filter((o) => o.kind !== "event").map((o) => [o.kind, o.model]),
    [["agent-depth", "claude-haiku-4-5@20251001"], ["agent-cost", "claude-haiku-4-5@20251001"]]);
  assert.match(row.model, new RegExp(ROW_SCHEMA.model.pattern));
  const older = fixture({ depth: 1000, model: "claude-sonnet-4-5@20250929" });
  callHook(older);
  assert.equal(depthRow(older).depth, "unknown");
});

test("a window the hooks module recorded for this agent wins over the pricing table's", () => {
  const fx = fixture({ depth: breachAt });
  recordAgentWindow(join(fx.repo, ".devcycle"), RUN, "a3382414bf84c15db", HAIKU_WINDOW * 5);
  recordAgentWindow(join(fx.repo, ".devcycle"), RUN, "someotheragent", HAIKU_WINDOW);
  callHook(fx);
  const row = depthRow(fx);
  assert.deepEqual([row.depth, row.window, row.windowSource], ["ok", HAIKU_WINDOW * 5, "platform"]);
});

test("no model, or one with no knowable window, is unknown at any depth: no window, no depth-breach event, never ok", () => {
  // "///" cleans to nothing, which the row records as the model "unknown"; a transcript line with no model at all is not measured.
  for (const model of ["///", "claude-sonnet-4-5-20250929"]) {
    const fx = fixture({ depth: HAIKU_WINDOW * 4, model });
    callHook(fx);
    const row = depthRow(fx);
    assert.equal(row.depth, "unknown", String(model));
    assert.ok(!("window" in row) && !("windowSource" in row), String(model));
    assert.deepEqual(rows(fx.repo, fx.runsDir).filter((o) => o.kind === "event"), [], String(model));
  }
});

test("an unpriced model counts with the assumed window", () => {
  const fx = fixture({ depth: 1000, model: "claude-zephyr-9" });
  callHook(fx);
  assert.deepEqual([depthRow(fx).depth, depthRow(fx).windowSource], ["ok", "assumed"]);
});

test("no state file, a run of none, a stage outside the enum, malformed input: silent exit 0, nothing written", () => {
  const fx = fixture({ run: "none" });
  assert.equal(callHook(fx).status, 0);
  const done = fixture({ stage: "done" });
  assert.equal(callHook(done).status, 0);
  const bare = { ...fixture({ sessions: [] }), repo: makeTempDir("dispatch-sensor-norepo") };
  assert.equal(callHook(bare).status, 0);
  const junkRuns = makeTempDir("dispatch-sensor-junk-runs");
  const junk = spawnSync("node", [HOOK], { input: "{not json", encoding: "utf8", env: { ...process.env, DEVCYCLE_RUNS_DIR: junkRuns } });
  assert.equal(junk.status, 0);
  assert.equal(junk.stdout + junk.stderr, "");
  assert.deepEqual(readdirSync(junkRuns), []);
  for (const f of [fx, done]) assert.deepEqual(rows(f.repo, f.runsDir), []);
  assert.deepEqual(readdirSync(bare.runsDir), []);
});

test("a parallel session that never joined the run records nothing, even past the breach line", () => {
  const fx = fixture({ depth: 250_000 });
  const r = callHook(fx, { session_id: "UNRELATED-PARALLEL-SESSION" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.deepEqual(rows(fx.repo, fx.runsDir), []);
});

test("after a /clear resume every session row of the run counts as the cycle's, not only the latest", () => {
  const before = "cycle-session-started";
  for (const sessionId of [before, SESSION]) {
    const fx = fixture({ sessions: [before, SESSION] });
    assert.equal(callHook(fx, { session_id: sessionId }).status, 0);
    assert.deepEqual(rows(fx.repo, fx.runsDir).map((o) => o.kind), ["agent-depth", "agent-cost"], sessionId);
  }
});

test("no session_id, a non-string one, or a run with no record yet: nothing written, silent exit 0", () => {
  for (const extra of [{ session_id: undefined }, { session_id: "" }, { session_id: 42 }]) {
    const fx = fixture();
    const r = callHook(fx, extra);
    assert.equal(r.status, 0);
    assert.equal(r.stdout + r.stderr, "");
    assert.deepEqual(rows(fx.repo, fx.runsDir), [], JSON.stringify(extra));
  }
  const unrecorded = fixture({ sessions: [] });
  assert.equal(callHook(unrecorded).status, 0);
  assert.deepEqual(readdirSync(unrecorded.runsDir), []);
});

test("model-authored strings are sanitized to the agent-depth schema: control characters stripped, length capped", () => {
  const fx = fixture({ model: "claude haiku/4\u001b[31m" + "m".repeat(200) });
  callHook(fx, { agent_type: "evil\u001b[31m\ntype" + "x".repeat(200), agent_id: "A3382414BF-x\u0007" + "f".repeat(60) });
  const row = rows(fx.repo, fx.runsDir)[0];
  for (const key of ["agentType", "agentId", "model"]) assert.match(row[key], new RegExp(ROW_SCHEMA[key].pattern), key);
  assert.ok(!row.agentType.includes("\u001b"));
});

test("an agent_id with nothing schema-valid left in it writes the row without an agentId", () => {
  const fx = fixture();
  callHook(fx, { agent_id: "--ABC--" });
  const [row, ...rest] = rows(fx.repo, fx.runsDir);
  assert.equal(rest.length, 0);
  assert.equal(row.kind, "agent-depth");
  assert.ok(!("agentId" in row));
});

test("importing the hook exposes depthClass without reading stdin or exiting the importer", () => {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e",
    `const m = await import(${JSON.stringify(pathToFileURL(HOOK).href)}); console.log(typeof m.depthClass, m.depthClass(1, null), m.depthClass(${breachAt}, ${HAIKU_WINDOW}));`],
  { input: "", encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "function unknown breach");
});

test("a stopped dispatch's record is marked ended with whether its owed output exists", () => {
  const fx = fixture({ stage: "execution" });
  writeInto(fx.repo, ".devcycle/dispatch/5-implementer-0-0.json", JSON.stringify({ startedAt: "2026-10-07T07:18:00Z", sessionId: SESSION, holds: 3 }) + "\n");
  writeFileSync(fx.transcript, [
    { type: "user", timestamp: "2026-10-07T07:18:05.680Z", message: { content: "Your brief is at .devcycle/briefs/5-implementer.md" } },
    { type: "assistant", timestamp: "2026-10-07T07:18:12.261Z", message: { model: "claude-haiku-4-5-20251001", usage: usage(100, 0, 0, 5), content: [{ type: "text", text: "done" }], stop_reason: "end_turn" } },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");
  assert.equal(callHook(fx).status, 0);
  const record = JSON.parse(readFileSync(join(fx.repo, ".devcycle/dispatch/5-implementer-0-0.json"), "utf8"));
  assert.equal(record.agentId, "a3382414bf84c15db");
  assert.match(record.endedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(record.outputPresent, false);
  assert.equal(rows(fx.repo, fx.runsDir).filter((r) => r.kind === "agent-depth").length, 1, "the depth row still lands");
});

function endedDispatch(fx) {
  writeInto(fx.repo, ".devcycle/dispatch/5-implementer-0-0.json", JSON.stringify({ startedAt: "2026-10-07T07:18:00Z", sessionId: SESSION }) + "\n");
  writeFileSync(fx.transcript, [
    { type: "user", timestamp: "2026-10-07T07:18:05.680Z", message: { content: "Your brief is at .devcycle/briefs/5-implementer.md" } },
    { type: "assistant", timestamp: "2026-10-07T07:18:12.261Z", message: { model: "claude-haiku-4-5-20251001", usage: usage(100, 0, 0, 5), content: [{ type: "text", text: "done" }], stop_reason: "end_turn" } },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");
  writeInto(fx.repo, ".devcycle/reports/5.md", "## Task report\n");
  assert.equal(callHook(fx).status, 0);
  return JSON.parse(readFileSync(join(fx.repo, ".devcycle/dispatch/5-implementer-0-0.json"), "utf8"));
}

test("under a live stop request or a stopped row the record is stamped stopped; otherwise it is plainly ended", () => {
  const underRequest = fixture({ stage: "execution" });
  writeInto(underRequest.repo, ".devcycle/stop-request", JSON.stringify({ requestedAt: new Date().toISOString(), sessions: [] }));
  assert.match(endedDispatch(underRequest).stopped ?? "", /^\d{4}-\d{2}-\d{2}T/);
  const underRow = fixture({ stage: "execution" });
  writeInto(underRow.repo, ".devcycle/state.md", `# devcycle state\n- stage: execution\n- run: ${RUN}\n- stopped: 2026-10-07T07:19:00Z .devcycle/stop.json\n`);
  assert.match(endedDispatch(underRow).stopped ?? "", /^\d{4}-\d{2}-\d{2}T/);
  const expired = fixture({ stage: "execution" });
  writeInto(expired.repo, ".devcycle/stop-request", JSON.stringify({ requestedAt: "2026-01-01T00:00:00Z", sessions: [] }));
  const plain = endedDispatch(expired);
  assert.equal(plain.stopped, undefined);
  assert.match(plain.endedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("a broken dispatch record never stops the depth row", () => {
  const fx = fixture({ stage: "execution" });
  writeInto(fx.repo, ".devcycle/dispatch/5-implementer-0-0.json", "{not json");
  assert.equal(callHook(fx).status, 0);
  assert.equal(rows(fx.repo, fx.runsDir).filter((r) => r.kind === "agent-depth").length, 1);
});

const IMPLEMENTER_STOP = [
  { type: "user", timestamp: "2026-10-07T07:18:05.680Z", message: { content: "Your brief is at .devcycle/briefs/5-implementer.md" } },
  { type: "assistant", timestamp: "2026-10-07T07:18:12.261Z", message: { model: "claude-haiku-4-5-20251001", usage: usage(100, 0, 0, 5), content: [{ type: "text", text: "waiting for the capture" }], stop_reason: "end_turn" } },
].map((r) => JSON.stringify(r)).join("\n") + "\n";
function implementerFixture() {
  const fx = fixture({ stage: "execution" });
  writeInto(fx.repo, ".devcycle/dispatch/5-implementer-0-0.json", JSON.stringify({ startedAt: "2026-10-07T07:18:00Z", sessionId: SESSION }) + "\n");
  writeFileSync(fx.transcript, IMPLEMENTER_STOP);
  return fx;
}
const recordOf = (fx) => JSON.parse(readFileSync(join(fx.repo, ".devcycle/dispatch/5-implementer-0-0.json"), "utf8"));

test("an implementer that stops before its report is held three times, then released and recorded", () => {
  const fx = implementerFixture();
  for (let n = 1; n <= 3; n += 1) {
    const r = callHook(fx);
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout);
    assert.equal(out.decision, "block");
    assert.match(out.reason, new RegExp(`hold ${n} of 3`));
    assert.equal(recordOf(fx).endedAt, undefined, `hold ${n} marks nothing ended`);
    assert.deepEqual(rows(fx.repo, fx.runsDir), [], `hold ${n} writes no run-record row`);
  }
  const released = callHook(fx);
  assert.equal(released.stdout, "");
  assert.match(recordOf(fx).endedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(rows(fx.repo, fx.runsDir).filter((o) => o.kind === "agent-depth").length, 1);
});

test("a running background capture in the stop's input puts its await command in the hold reason", () => {
  const fx = implementerFixture();
  const r = callHook(fx, { background_tasks: [{ id: "b1", type: "shell", status: "running", description: "capture", command: 'node "/p/scripts/capture-evidence.mjs" --task 5 --phase before' }] });
  assert.match(JSON.parse(r.stdout).reason, /--await --task 5 --phase before/);
});

test("inside a stop window nothing is held: the stop is stamped stopped", () => {
  const fx = implementerFixture();
  writeInto(fx.repo, ".devcycle/stop-request", JSON.stringify({ requestedAt: new Date().toISOString(), sessions: [] }));
  const r = callHook(fx);
  assert.equal(r.stdout, "");
  assert.match(recordOf(fx).stopped ?? "", /^\d{4}-\d{2}-\d{2}T/);
});

test("a held subagent stays open in the process registry; the stop that releases it retires it", () => {
  const fx = implementerFixture();
  const dir = join(fx.repo, ".devcycle");
  recordProcess(dir, { id: "a3382414bf84c15db", kind: "subagent", session: hashSession(SESSION), run: RUN, stage: "execution", startedAt: "2026-10-07T07:18:00Z" });
  const entry = () => readProcesses(dir).find((e) => e.id === "a3382414bf84c15db");
  callHook(fx);
  assert.equal(entry().endedAt, undefined, "/devcycle:stop must still list a held implementer");
  writeInto(fx.repo, ".devcycle/reports/5.md", "## Task report\n");
  assert.equal(callHook(fx).stdout, "");
  assert.equal(entry().endedBy, "finished");
});

test("a stop with a fresh report is released and the dispatch is marked ended", () => {
  const fx = implementerFixture();
  writeInto(fx.repo, ".devcycle/reports/5.md", "## Task report\n");
  const r = callHook(fx);
  assert.equal(r.stdout, "");
  assert.equal(recordOf(fx).holds, undefined);
  assert.match(recordOf(fx).endedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(recordOf(fx).outputPresent, true);
});

test("a reviewer stopping without its findings file is never held", () => {
  const fx = fixture({ stage: "execution" });
  writeInto(fx.repo, ".devcycle/dispatch/5-reviewer-1-0.json", JSON.stringify({ startedAt: "2026-10-07T07:18:00Z", sessionId: SESSION }) + "\n");
  writeFileSync(fx.transcript, IMPLEMENTER_STOP.replace("5-implementer.md", "5-reviewer-round-1.md"));
  const r = callHook(fx);
  assert.equal(r.stdout, "");
  const record = JSON.parse(readFileSync(join(fx.repo, ".devcycle/dispatch/5-reviewer-1-0.json"), "utf8"));
  assert.equal(record.holds, undefined);
  assert.match(record.endedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("a report older than the dispatch does not release the stop: it is still held", () => {
  const fx = implementerFixture();
  writeInto(fx.repo, ".devcycle/reports/5.md", "## Task report\n");
  const before = new Date(Date.parse("2026-10-07T07:18:00Z") - 60_000);
  utimesSync(join(fx.repo, ".devcycle/reports/5.md"), before, before);
  const r = callHook(fx);
  assert.equal(JSON.parse(r.stdout).decision, "block");
  assert.equal(recordOf(fx).endedAt, undefined);
});

test("a stop input with no transcript path still retires the subagent from the process registry", () => {
  const fx = implementerFixture();
  const dir = join(fx.repo, ".devcycle");
  recordProcess(dir, { id: "a3382414bf84c15db", kind: "subagent", session: hashSession(SESSION), run: RUN, stage: "execution", startedAt: "2026-10-07T07:18:00Z" });
  const r = callHook(fx, { agent_transcript_path: undefined });
  assert.equal(r.stdout, "");
  assert.equal(readProcesses(dir).find((e) => e.id === "a3382414bf84c15db").endedBy, "finished");
});

// #404: the live driver's own session may not end its turn while a dispatch it started is still
// working; a headless session that does exits ~600 s later and interrupts it (docs/platform-notes.md § (p)).
const DRIVE_TOKEN = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
function drivenFixture() {
  const fx = fixture({ stage: "execution" });
  writeInto(fx.repo, ".devcycle/ledger.md", "Plan: `docs/plan.md`\n\n- [2026-10-28T08:00:00Z] task=5 event=dispatched outcome=model x ref=.devcycle/briefs/5-implementer.md key=5/dispatched/0/0\n");
  writeInto(fx.repo, ".devcycle/dispatch/5-implementer-0-0.json", JSON.stringify({ startedAt: "2026-10-28T08:00:00Z", sessionId: SESSION }) + "\n");
  const config = makeTempDir("dispatch-sensor-config");
  const subagents = join(config, "projects", "-repo", SESSION, "subagents");
  mkdirSync(subagents, { recursive: true });
  writeFileSync(join(config, "projects", "-repo", `${SESSION}.jsonl`), "");
  writeFileSync(join(subagents, "agent-a1.jsonl"), readFileSync(new URL("../fixtures/dispatch-health/pending-tool.jsonl", import.meta.url), "utf8"));
  return { ...fx, config };
}
function callStop(fx, env = {}) {
  return spawnSync("node", [HOOK], {
    input: JSON.stringify({ hook_event_name: "Stop", cwd: fx.repo, session_id: SESSION, stop_hook_active: false, background_tasks: [] }),
    encoding: "utf8", env: { ...process.env, DEVCYCLE_RUNS_DIR: fx.runsDir, CLAUDE_CONFIG_DIR: fx.config, ...env } });
}
function withDriveLock(fx, fn) {
  const statePath = join(fx.repo, ".devcycle/state.md");
  const { lock } = acquireDriveLock(fx.repo, { statePath, logPath: join(fx.repo, ".devcycle/drive.log"), tokenHash: driveTokenHash(DRIVE_TOKEN) });
  try {
    return fn();
  } finally {
    releaseDriveLock(fx.repo, lock);
  }
}

test("Stop: the driver's own session is held while a dispatch works, with the foreground wait in the reason", () => {
  const fx = drivenFixture();
  const r = withDriveLock(fx, () => callStop(fx, { DEVCYCLE_DRIVE_TOKEN: DRIVE_TOKEN }));
  assert.equal(r.status, 0, r.stderr);
  assert.notEqual(r.stdout, "", "the driven turn was not held");
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, "block");
  assert.match(out.reason, /task 5 implementer in flight.*dispatch-health\.mjs" --record --wait 590000.*Bash tool's `timeout: 600000`/);
  const plugin = fileURLToPath(new URL("../..", import.meta.url)).replace(/[\\/]$/, "");
  assert.ok(out.reason.includes(`\`node "${platform.toPosixPath(plugin)}/src/execute/dispatch-health.mjs" --record`), out.reason);
});

test("Stop: a walked session, a wrong token or no lock is never held", () => {
  const fx = drivenFixture();
  assert.equal(callStop(fx, { DEVCYCLE_DRIVE_TOKEN: DRIVE_TOKEN }).stdout, "", "no lock");
  assert.equal(withDriveLock(fx, () => callStop(fx, { DEVCYCLE_DRIVE_TOKEN: "" })).stdout, "", "a walked session");
  assert.equal(withDriveLock(fx, () => callStop(fx, { DEVCYCLE_DRIVE_TOKEN: "not-the-token" })).stdout, "", "a wrong token");
});

test("Stop: a dispatch with its report, or a stop window, releases the driven turn", () => {
  const reported = drivenFixture();
  writeInto(reported.repo, ".devcycle/reports/5.md", "## Task report\n");
  writeFileSync(join(reported.config, "projects", "-repo", SESSION, "subagents", "agent-a1.meta.json"), JSON.stringify({ finished: true }));
  assert.equal(withDriveLock(reported, () => callStop(reported, { DEVCYCLE_DRIVE_TOKEN: DRIVE_TOKEN })).stdout, "");
  const stopping = drivenFixture();
  writeInto(stopping.repo, ".devcycle/stop-request", JSON.stringify({ requestedAt: new Date().toISOString(), sessions: [] }));
  assert.equal(withDriveLock(stopping, () => callStop(stopping, { DEVCYCLE_DRIVE_TOKEN: DRIVE_TOKEN })).stdout, "");
});

// Per-agent cost rows. The fixture's haiku turn is 16149 in / 38 out at $1 / $5 per million.
const costRows = (fx) => rows(fx.repo, fx.runsDir).filter((o) => o.kind === "agent-cost");
const writeSidecar = (fx, meta) => writeFileSync(fx.transcript.replace(/\.jsonl$/, ".meta.json"), JSON.stringify(meta));

test("roleOf: reads the plan-<role>: prefix of a dispatch description, and nothing else", () => {
  for (const role of ["spike", "research", "drafter", "checker", "repair"]) assert.equal(roleOf(`plan-${role}: map the call sites`), role);
  assert.equal(roleOf("Re-verify spec repo claims"), null);
  assert.equal(roleOf("plan-reviewer: map the call sites"), null);
  assert.equal(roleOf("plan-research map the call sites"), null);
  assert.equal(roleOf("map the call sites (plan-research: x)"), null);
  assert.equal(roleOf(undefined), null);
});

test("costDelta: a first stop is the totals; a continuation is the difference from the earlier rows", () => {
  const totals = { inputTokens: 1000, cacheWriteTokens: 200, cacheReadTokens: 500, outputTokens: 60, usd: 0.5, turns: 4 };
  assert.deepEqual(costDelta(totals, []), { ...totals, continuationOf: 0 });
  const earlier = [{ inputTokens: 400, cacheWriteTokens: 50, cacheReadTokens: 100, outputTokens: 20, usd: 0.125, turns: 1 },
    { inputTokens: 100, cacheWriteTokens: 0, cacheReadTokens: 100, outputTokens: 10, usd: 0.125, turns: 1 }];
  assert.deepEqual(costDelta(totals, earlier), { inputTokens: 500, cacheWriteTokens: 150, cacheReadTokens: 300, outputTokens: 30, usd: 0.25, turns: 2, continuationOf: 2 });
});

test("costDelta: an unmeasurable usd on either side stays null, and no count goes negative", () => {
  const totals = { inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 1, usd: 0.5, turns: 1 };
  const nullEarlier = { inputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, usd: null, turns: 1 };
  assert.equal(costDelta(totals, [nullEarlier]).usd, null);
  assert.equal(costDelta({ ...totals, usd: null }, []).usd, null);
  const shrunk = costDelta({ ...totals, inputTokens: 1, usd: 0.1 }, [{ ...nullEarlier, usd: 0.4, inputTokens: 5, turns: 3 }]);
  assert.equal(shrunk.inputTokens, 0);
  assert.equal(shrunk.turns, 0);
  assert.equal(shrunk.usd, 0);
});

test("a finished subagent also leaves one agent-cost row: tokens, usd, its role and that its dispatch named a model", () => {
  const fx = fixture();
  writeSidecar(fx, { agentType: "devcycle:plan-researcher", description: "plan-research: map the call sites", model: "haiku" });
  assert.equal(callHook(fx).status, 0);
  const [row, ...rest] = costRows(fx);
  assert.equal(rest.length, 0);
  assert.equal(row.stage, "planning");
  assert.equal(row.agentType, "devcycle:plan-researcher");
  assert.equal(row.agentId, "a3382414bf84c15db");
  assert.equal(row.model, "claude-haiku-4-5-20251001");
  assert.equal(row.role, "research");
  assert.equal(row.explicitModel, true);
  assert.deepEqual([row.inputTokens, row.cacheWriteTokens, row.cacheReadTokens, row.outputTokens, row.turns, row.continuationOf], [16149, 0, 0, 38, 1, 0]);
  assert.ok(Math.abs(row.usd - (16149 + 38 * 5) / 1e6) < 1e-12, `got ${row.usd}`);
  assert.equal(rows(fx.repo, fx.runsDir).filter((o) => o.kind === "agent-depth").length, 1, "the depth row is unchanged");
});

test("a second stop of the same agent writes only what it spent since the first, marked as a continuation", () => {
  const fx = fixture();
  writeSidecar(fx, { agentType: "devcycle:plan-researcher", description: "plan-checker: verify the plan", model: "haiku" });
  callHook(fx);
  const more = { type: "assistant", timestamp: "2026-10-07T07:19:00.000Z", message: { model: "claude-haiku-4-5-20251001", usage: usage(1000, 200, 500, 20), content: [{ type: "text", text: "more" }] } };
  writeFileSync(fx.transcript, readFileSync(fx.transcript, "utf8") + JSON.stringify(more) + "\n");
  callHook(fx);
  const [first, second, ...rest] = costRows(fx);
  assert.equal(rest.length, 0);
  assert.equal(first.continuationOf, 0);
  assert.equal(second.continuationOf, 1);
  assert.equal(second.role, "checker");
  assert.deepEqual([second.inputTokens, second.cacheWriteTokens, second.cacheReadTokens, second.outputTokens, second.turns], [1000, 200, 500, 20, 1]);
  // 1000 in + 200 cache-write at 1.25x + 500 cache-read at 0.1x + 20 out at $5, per million.
  assert.ok(Math.abs(second.usd - 1400 / 1e6) < 1e-12, `got ${second.usd}`);
});

test("a missing sidecar still writes the agent-cost row, with no role and explicitModel false", () => {
  const fx = fixture();
  assert.equal(callHook(fx).status, 0);
  const [row, ...rest] = costRows(fx);
  assert.equal(rest.length, 0);
  assert.ok(!("role" in row));
  assert.equal(row.explicitModel, false);
  assert.equal(row.inputTokens, 16149);
});

test("a sidecar with no model key or an unreadable body is explicitModel false, and a stop without an agent id writes no agent-cost row", () => {
  const noModel = fixture();
  writeSidecar(noModel, { agentType: "devcycle:plan-researcher", description: "plan-spike: probe the loader" });
  callHook(noModel);
  assert.deepEqual(costRows(noModel).map((r) => [r.role, r.explicitModel]), [["spike", false]]);
  const broken = fixture();
  writeFileSync(broken.transcript.replace(/\.jsonl$/, ".meta.json"), "{not json");
  callHook(broken);
  assert.deepEqual(costRows(broken).map((r) => [r.role ?? null, r.explicitModel]), [[null, false]]);
  const anonymous = fixture();
  callHook(anonymous, { agent_id: undefined });
  assert.equal(costRows(anonymous).length, 0, "per-agent deltas need an agentId to key on");
  assert.equal(rows(anonymous.repo, anonymous.runsDir).filter((o) => o.kind === "agent-depth").length, 1);
});

test("an unpriced model leaves a null-usd agent-cost row that names why; a priced row carries no measurement", () => {
  const unpriced = fixture({ model: "claude-foo-9" });
  callHook(unpriced);
  const [row] = costRows(unpriced);
  assert.equal(row.usd, null);
  assert.equal(row.measurement, "unpriced-model:claude-foo-9");
  const priced = fixture();
  callHook(priced);
  const [ok] = costRows(priced);
  assert.equal(typeof ok.usd, "number");
  assert.ok(!("measurement" in ok));
});

// Appends one Read or Bash call and its result to a fixture's transcript, run in the fixture repo.
function appendCall(fx, id, name, input, text) {
  const call = [
    { type: "assistant", cwd: fx.repo, timestamp: "2026-10-07T07:19:00.000Z", message: { model: "claude-haiku-4-5-20251001", usage: usage(10, 0, 0, 1), content: [{ type: "tool_use", id, name, input }] } },
    { type: "user", cwd: fx.repo, timestamp: "2026-10-07T07:19:01.000Z", message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] } },
  ];
  writeFileSync(fx.transcript, readFileSync(fx.transcript, "utf8") + call.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

test("costDelta: sourcePrints and reads are deltas; an earlier row written without them counts as nothing", () => {
  const totals = { inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 1, usd: 0.5, turns: 3,
    sourcePrints: 3, reads: { "a.mjs": 300, "b.mjs": 40, "c.mjs": 5 } };
  const legacy = { inputTokens: 4, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, usd: 0.25, turns: 1 };
  const measured = { ...legacy, sourcePrints: 1, reads: { "a.mjs": 100, "b.mjs": 40, "c.mjs": 9 } };
  const delta = costDelta(totals, [legacy, measured]);
  assert.equal(delta.sourcePrints, 2);
  assert.deepEqual(delta.reads, { "a.mjs": 200 });
  assert.equal(costDelta(totals, [legacy]).sourcePrints, 3);
});

test("a planning role row records its source prints and the tokens each path's reads cost; a continuation records only the growth", () => {
  const fx = fixture();
  writeSidecar(fx, { agentType: "devcycle:plan-drafter", description: "plan-drafter: draft task 3", model: "sonnet" });
  appendCall(fx, "r1", "Read", { file_path: join(fx.repo, "scripts/a.mjs") }, "x".repeat(400));
  appendCall(fx, "b1", "Bash", { command: "cat scripts/b.mjs" }, "y".repeat(40));
  assert.equal(callHook(fx).status, 0);
  appendCall(fx, "r2", "Read", { file_path: join(fx.repo, "scripts/a.mjs") }, "x".repeat(400));
  callHook(fx);
  const [first, second, ...rest] = costRows(fx);
  assert.equal(rest.length, 0);
  assert.equal(first.role, "drafter");
  assert.equal(first.sourcePrints, 1);
  assert.deepEqual(first.reads, { "scripts/a.mjs": 100, "scripts/b.mjs": 10 });
  assert.equal(second.sourcePrints, 0);
  assert.deepEqual(second.reads, { "scripts/a.mjs": 100 });
});

test("a role row that read nothing still records empty reads; a row without a role records neither field", () => {
  const roleFx = fixture();
  writeSidecar(roleFx, { agentType: "Explore", description: "plan-spike: time the parser", model: "haiku" });
  callHook(roleFx);
  const [spike] = costRows(roleFx);
  assert.equal(spike.sourcePrints, 0);
  assert.deepEqual(spike.reads, {});
  const plain = fixture();
  writeSidecar(plain, { agentType: "devcycle:implementer", description: "Task 3: implement", model: "sonnet" });
  appendCall(plain, "b1", "Bash", { command: "cat scripts/b.mjs" }, "y".repeat(40));
  callHook(plain);
  const [row] = costRows(plain);
  assert.equal(row.role, undefined);
  assert.ok(!("sourcePrints" in row) && !("reads" in row), JSON.stringify(row));
});

test("roundOf reads the checker round tag and nothing else", () => {
  assert.equal(roundOf("plan-checker: round 2 — Task 1 → Task 3"), 2);
  assert.equal(roundOf("plan-checker: Task 1 → Task 3"), null);
  assert.equal(roundOf("plan-drafter: round 2"), null);
  assert.equal(roundOf(undefined), null);
});

test("a checker dispatch's round tag lands on its agent-cost row; a drafter's row has no round", () => {
  const tagged = fixture();
  writeSidecar(tagged, { agentType: "Explore", description: "plan-checker: round 2 — Task 1 → Task 3", model: "haiku" });
  callHook(tagged);
  const [row] = costRows(tagged);
  assert.equal(row.role, "checker");
  assert.equal(row.round, 2);
  const untagged = fixture();
  writeSidecar(untagged, { agentType: "devcycle:plan-drafter", description: "plan-drafter: draft task 3", model: "sonnet" });
  callHook(untagged);
  assert.equal(Object.hasOwn(costRows(untagged)[0], "round"), false);
});

const appendTurn = (fx) => {
  const more = { type: "assistant", timestamp: "2026-10-07T07:19:00.000Z", message: { model: "claude-haiku-4-5-20251001", usage: usage(1000, 200, 500, 20), content: [{ type: "text", text: "more" }] } };
  writeFileSync(fx.transcript, readFileSync(fx.transcript, "utf8") + JSON.stringify(more) + "\n");
};

test("a drafter's first stop is role drafter, and its resumed stop (a SendMessage repair) is role repair", () => {
  const fx = fixture();
  writeSidecar(fx, { agentType: "devcycle:plan-drafter", description: "plan-drafter: task 3", model: "haiku" });
  callHook(fx);
  appendTurn(fx);
  callHook(fx);
  assert.deepEqual(costRows(fx).map((r) => [r.role, r.continuationOf]), [["drafter", 0], ["repair", 1]]);
});

test("a resumed checker stays checker: only a continued drafter is repair work", () => {
  const fx = fixture();
  writeSidecar(fx, { agentType: "devcycle:plan-researcher", description: "plan-checker: round 1", model: "haiku" });
  callHook(fx);
  appendTurn(fx);
  callHook(fx);
  assert.deepEqual(costRows(fx).map((r) => [r.role, r.continuationOf]), [["checker", 0], ["checker", 1]]);
});

test("a drafter's row records the routing facts its description tags; its repair row and an untagged row carry none", () => {
  const facts = { codePinned: false, newAbstraction: true, maxFiles: 4, crossPackage: false };
  const fx = fixture();
  writeSidecar(fx, { agentType: "devcycle:plan-drafter", description: `plan-drafter: Task 3 ${drafterFactsTag(facts)}`, model: "sonnet" });
  callHook(fx);
  appendTurn(fx);
  callHook(fx);
  const [first, repair] = costRows(fx);
  const recorded = (row) => Object.fromEntries(Object.keys(facts).filter((key) => key in row).map((key) => [key, row[key]]));
  assert.deepEqual(recorded(first), facts);
  assert.deepEqual(recorded(repair), {});
  const untagged = fixture();
  writeSidecar(untagged, { agentType: "devcycle:plan-drafter", description: "plan-drafter: Task 3", model: "sonnet" });
  callHook(untagged);
  assert.deepEqual(recorded(costRows(untagged)[0]), {});
});

test("namesModel: a named model is explicit; none, empty or inherit is not", () => {
  assert.equal(namesModel({ model: "haiku" }), true);
  assert.equal(namesModel({ model: "claude-sonnet-5-5" }), true);
  for (const sidecar of [{}, { model: "" }, { model: "inherit" }, { model: 3 }]) assert.equal(namesModel(sidecar), false, JSON.stringify(sidecar));
});

test("namesModel: the sidecar's own flags decide before its model string", () => {
  assert.equal(namesModel({ model: "claude-opus-5-6", modelNotNamed: true }), false);
  assert.equal(namesModel({ model: "sonnet", launchedOnNamedModel: true }), true);
  assert.equal(namesModel({ model: "inherit", launchedOnNamedModel: true }), true);
  assert.equal(namesModel({ model: "claude-opus-5-6", modelNotNamed: false }), true, "only true is the flag");
  assert.equal(namesModel({ model: "sonnet", modelNotNamed: true, launchedOnNamedModel: true }), false, "modelNotNamed is read first");
});

test("a dispatch that named no model has an agent-cost row saying so, though its sidecar holds the resolved id", () => {
  const fx = fixture();
  writeSidecar(fx, { agentType: "devcycle:plan-drafter", description: "plan-drafter: Task 1", model: "claude-opus-5-6", modelNotNamed: true });
  assert.equal(callHook(fx).status, 0);
  assert.equal(costRows(fx)[0].explicitModel, false);
});

test("a drafter that inherited its parent's model has an agent-cost row saying the model was not named", () => {
  const fx = fixture();
  writeSidecar(fx, { agentType: "fork", isFork: true, description: "plan-drafter: Tasks 1-3", model: "inherit" });
  assert.equal(callHook(fx).status, 0);
  const [row] = costRows(fx);
  assert.equal(row.role, "drafter");
  assert.equal(row.explicitModel, false);
});
