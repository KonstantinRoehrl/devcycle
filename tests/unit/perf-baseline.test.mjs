import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { hashSession } from "../../scripts/run-record.mjs";
import { DEFINITIONS, PLUGIN_SCRIPT_RE, hookCalls, mine, renderMine, unionWindows, withHooks } from "../../scripts/perf-mine.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "scripts", "perf-baseline.mjs");
const HOOKS = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8"));
const T0 = Date.parse("2026-12-10T10:00:00Z");
const at = (min, sec = 0) => new Date(T0 + min * 60_000 + sec * 1000).toISOString();
const iso = (min) => at(min).replace(/\.\d{3}Z$/, "Z");
const PLUGIN = "/opt/claude/plugins/cache/devcycle/devcycle/0.41.3";
const S_ATT = "s-attended";
const S_DRV_A = "s-driven-a";
const S_DRV_B = "s-driven-b";
const S_MISSING = "s-missing";

const userText = (min, sec, text) => ({ type: "user", timestamp: at(min, sec), message: { role: "user", content: text } });
const tool = (min, sec, id, name, input) => ({ type: "assistant", timestamp: at(min, sec), message: { id: `m-${id}`, role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
const result = (min, sec, id, extra = {}) => ({ type: "user", timestamp: at(min, sec), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, ...extra });
const said = (min, sec) => ({ type: "assistant", timestamp: at(min, sec), message: { id: `m-said-${min}-${sec}`, role: "assistant", content: [{ type: "text", text: "done" }] } });
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

// Run r1 (0.41.3, devcycle): brainstorm 0-10 min; execution 10-40 min as a partial row and an
// overlapping complete row; a drive window 25-40. Sessions: attended 0-20, driven 25-30, driven 32-40.
// Run r4 (0.41.0, web app): execution 0-60, its only session's transcript missing.
// Run r2 (0.39.9) is below --since; run r3 (0.41.0) never reached execution.
function fixture() {
  const home = makeTempDir("perf-mine-");
  const runsDir = join(home, "runs");
  const configDir = join(home, "config");
  const project = join(configDir, "projects", "-repo");
  mkdirSync(join(project, S_DRV_B, "subagents"), { recursive: true });
  const r1 = [
    { kind: "run", runId: "r1", pluginVersion: "0.41.3", repoSlug: "devcycle-cc59abf5", startedAt: iso(0) },
    { kind: "session", runId: "r1", sessionHash: hashSession(S_ATT), driven: false },
    { kind: "session", runId: "r1", sessionHash: hashSession(S_DRV_A), driven: true },
    { kind: "session", runId: "r1", sessionHash: hashSession(S_DRV_B), driven: true },
    { kind: "stage", runId: "r1", stage: "brainstorm", outcome: "complete", startedAt: iso(0), endedAt: iso(10) },
    { kind: "stage", runId: "r1", stage: "execution", outcome: "partial", startedAt: iso(10), endedAt: iso(20) },
    { kind: "stage", runId: "r1", stage: "execution", outcome: "complete", startedAt: iso(10), endedAt: iso(40) },
    { kind: "drive", runId: "r1", sessionHash: hashSession(S_DRV_A), startedAt: iso(25), endedAt: iso(40) },
    { kind: "agent-depth", runId: "r1", stage: "execution", agentType: "devcycle:implementer", agentId: "ag1", durationMs: 18_000 },
    { kind: "agent-depth", runId: "r1", stage: "execution", agentType: "devcycle:task-reviewer", agentId: "rv1", durationMs: 90_000 },
  ];
  const r4 = [
    { kind: "run", runId: "r4", pluginVersion: "0.41.0", repoSlug: "webapp-1234abcd", startedAt: iso(0) },
    { kind: "session", runId: "r4", sessionHash: hashSession(S_MISSING), driven: false },
    { kind: "stage", runId: "r4", stage: "execution", outcome: "complete", startedAt: iso(0), endedAt: iso(60) },
  ];
  const r2 = [
    { kind: "run", runId: "r2", pluginVersion: "0.39.9", repoSlug: "devcycle-cc59abf5", startedAt: iso(0) },
    { kind: "stage", runId: "r2", stage: "execution", outcome: "complete", startedAt: iso(0), endedAt: iso(5) },
  ];
  const r3 = [
    { kind: "run", runId: "r3", pluginVersion: "0.41.0", repoSlug: "devcycle-cc59abf5", startedAt: iso(0) },
    { kind: "stage", runId: "r3", stage: "brainstorm", outcome: "complete", startedAt: iso(0), endedAt: iso(5) },
  ];
  for (const [slug, id, rows] of [["devcycle-cc59abf5", "r1", r1], ["webapp-1234abcd", "r4", r4], ["devcycle-cc59abf5", "r2", r2], ["devcycle-cc59abf5", "r3", r3]]) {
    mkdirSync(join(runsDir, slug), { recursive: true });
    writeFileSync(join(runsDir, slug, `${id}.jsonl`), jsonl(rows));
  }
  writeFileSync(join(project, `${S_ATT}.jsonl`), jsonl([
    userText(0, 0, "/devcycle:cycle build it"),
    tool(1, 0, "t1", "Bash", { command: `node "${PLUGIN}/scripts/stage-entry.mjs" brainstorm` }),
    result(1, 30, "t1"),
    tool(2, 0, "q1", "AskUserQuestion", { questions: [] }),
    result(7, 0, "q1"),
    tool(8, 0, "t2", "Read", { file_path: `${PLUGIN}/playbooks/planning-waves.md` }),
    result(8, 10, "t2"),
    tool(9, 0, "w1", "Write", { file_path: "/repo/src/a.mjs", content: "x" }),
    result(9, 5, "w1"),
    userText(12, 0, "go on"),
    tool(13, 0, "c1", "Bash", { command: `node "${PLUGIN}/scripts/capture-evidence.mjs" --task 1 --phase before` }),
    result(16, 0, "c1"),
    { type: "system", subtype: "stop_hook_summary", timestamp: at(20, 0), hookCount: 3, hookInfos: [] },
    said(20, 0),
  ]));
  writeFileSync(join(project, `${S_DRV_A}.jsonl`), jsonl([
    userText(25, 0, "drive wave 1"),
    tool(26, 0, "t3", "Bash", { command: "ls -la" }),
    result(26, 2, "t3"),
    said(30, 0),
  ]));
  writeFileSync(join(project, `${S_DRV_B}.jsonl`), jsonl([
    userText(32, 0, "drive wave 2"),
    tool(32, 30, "a1", "Agent", { subagent_type: "devcycle:implementer", prompt: "do task 1" }),
    result(33, 0, "a1", { toolUseResult: { agentId: "ag1", status: "completed" } }),
    said(40, 0),
  ]));
  writeFileSync(join(project, S_DRV_B, "subagents", "agent-ag1.jsonl"), jsonl([
    userText(32, 40, "brief"),
    tool(32, 50, "b1", "Bash", { command: "npm test" }),
    result(32, 55, "b1"),
    said(32, 58),
  ]));
  return { runsDir, configDir, env: { ...process.env, CLAUDE_CONFIG_DIR: configDir } };
}

const r1Of = (res) => res.runs.find((r) => r.runId === "r1");

test("unionWindows merges overlapping and touching intervals, sorted", () => {
  assert.deepEqual(unionWindows([[10, 20], [0, 5], [10, 40], [40, 45]]), [[0, 5], [10, 45]]);
  assert.deepEqual(unionWindows([]), []);
});

test("PLUGIN_SCRIPT_RE names a plugin script by its installed or ${CLAUDE_PLUGIN_ROOT} path, and ignores a project script", () => {
  assert.equal(PLUGIN_SCRIPT_RE.exec(`node "${PLUGIN}/scripts/handoff-mark.mjs" --ready`)[1], "handoff-mark");
  assert.equal(PLUGIN_SCRIPT_RE.exec('node "${CLAUDE_PLUGIN_ROOT}/scripts/stage-entry.mjs" planning')[1], "stage-entry");
  assert.equal(PLUGIN_SCRIPT_RE.exec("node scripts/validate.mjs"), null);
});

test("mine keeps runs at or above --since that reached execution, and says why it excluded the rest", () => {
  const { runsDir, env } = fixture();
  const res = mine({ runsDir, env });
  assert.deepEqual(res.runs.map((r) => r.runId).sort(), ["r1", "r4"]);
  assert.deepEqual(res.excluded.sort((a, b) => a.runId.localeCompare(b.runId)), [{ runId: "r2", reason: "version" }, { runId: "r3", reason: "no-execution" }]);
  assert.equal(res.since, "0.40.0");
});

test("a stage's wall-clock is the union of its stage rows, never their sum", () => {
  const { runsDir, env } = fixture();
  const r1 = r1Of(mine({ runsDir, env }));
  assert.equal(r1.stages.brainstorm.wallMs, 600_000);
  assert.equal(r1.stages.execution.wallMs, 1_800_000);
});

test("user wait counts prompts and question answers; a gap between sessions inside a drive window is driver hand-off", () => {
  const { runsDir, env } = fixture();
  const r1 = r1Of(mine({ runsDir, env }));
  assert.equal(r1.stages.brainstorm.userWaitMs, 300_000);
  assert.equal(r1.stages.execution.userWaitMs, 175_000 + 300_000);
  assert.equal(r1.stages.execution.machine.driverHandoffMs, 120_000);
  assert.equal(r1.stages.execution.agentActiveMs, 1_800_000 - 475_000);
  assert.equal(r1.stages.execution.attendedMs, 600_000);
  assert.equal(r1.stages.execution.unattendedMs, 300_000 + 480_000);
});

test("plugin scripts, captures, start-up, dispatch, devcycle-driven turns and review rounds land in their own columns", () => {
  const { runsDir, env } = fixture();
  const r1 = r1Of(mine({ runsDir, env }));
  const b = r1.stages.brainstorm;
  assert.equal(b.machine.scriptsMs, 30_000);
  assert.equal(b.machine.captureMs, 0);
  assert.equal(b.machine.startupMs, 60_000);
  assert.equal(b.drivenModelMs, 30_000 + 60_000);
  assert.equal(b.agentWorkMs, 300_000 - 30_000 - 60_000 - 90_000);
  const e = r1.stages.execution;
  assert.equal(e.machine.captureMs, 180_000);
  assert.equal(e.machine.scriptsMs, 0);
  assert.equal(e.machine.startupMs, 60_000 + 30_000);
  assert.equal(e.machine.dispatchMs, 10_000 + 2_000);
  assert.equal(e.drivenModelMs, 60_000);
  assert.equal(e.reviewRoundsMs, 90_000);
  assert.equal(e.machine.hooksMs, null);
  assert.ok(e.unknown.includes("machine.hooksMs"));
  assert.equal(e.agentWorkMs, 1_325_000 - (180_000 + 12_000 + 90_000 + 120_000) - 60_000 - 90_000);
  assert.deepEqual(r1.scripts, { "stage-entry": [30_000] });
  assert.deepEqual(r1.captures, [180_000]);
});

test("tool calls, Stop and SubagentStop counts map through hooks.json to calls per hook", () => {
  const { runsDir, env } = fixture();
  const r1 = r1Of(mine({ runsDir, env }));
  assert.deepEqual(r1.stages.execution.toolCalls, { Bash: 3, Agent: 1 });
  assert.equal(r1.stages.execution.stops, 1);
  assert.equal(r1.stages.execution.subagents, 1);
  assert.deepEqual(r1.toolCalls, { Bash: 4, AskUserQuestion: 1, Read: 1, Write: 1, Agent: 1 });
  const calls = (event, script) => r1.hookCalls.filter((h) => h.event === event && h.script === script).reduce((n, h) => n + h.calls, 0);
  assert.equal(calls("PreToolUse", "block-destructive-git.mjs"), 4);
  assert.equal(calls("PreToolUse", "stop-guard.mjs"), 8);
  assert.equal(calls("PreToolUse", "answer-recorder.mjs"), 1);
  assert.equal(calls("PreToolUse", "block-main-thread-browser.mjs"), 0);
  assert.equal(calls("PostToolUse", "workload-sensor.mjs"), 4);
  assert.equal(calls("PostToolUse", "process-sensor.mjs"), 5);
  assert.equal(calls("PostToolUse", "answer-recorder.mjs"), 1);
  assert.equal(calls("Stop", "proceed-guard.mjs"), 1);
  assert.equal(calls("SubagentStop", "dispatch-sensor.mjs"), 1);
  assert.equal(hookCalls(HOOKS, { Monitor: 2 }, { stops: 0, subagents: 0 }).find((h) => h.event === "PostToolUse" && h.script === "process-sensor.mjs").calls, 2);
});

test("a run whose transcripts are missing reads unknown, never zero, and the aggregate counts only known values", () => {
  const { runsDir, env } = fixture();
  const res = mine({ runsDir, env });
  const r4 = res.runs.find((r) => r.runId === "r4");
  assert.equal(r4.stages.execution.wallMs, 3_600_000);
  assert.equal(r4.stages.execution.userWaitMs, null);
  assert.equal(r4.stages.execution.machine.captureMs, null);
  assert.equal(r4.stages.execution.reviewRoundsMs, null);
  assert.deepEqual(res.aggregate.execution.wallMs, { median: 2_700_000, p90: 3_600_000, n: 2 });
  assert.deepEqual(res.aggregate.execution.userWaitMs, { median: 475_000, p90: 475_000, n: 1 });
  assert.match(renderMine(res), /unknown/);
});

test("withHooks fills the hooks column and recomputes agent work and the unknown list", () => {
  const { runsDir, env } = fixture();
  const res = withHooks(mine({ runsDir, env }), (stage) => (stage.toolCalls.Bash ? 1000 : null));
  const e = r1Of(res).stages.execution;
  assert.equal(e.machine.hooksMs, 1000);
  assert.ok(!e.unknown.includes("machine.hooksMs"));
  assert.equal(e.agentWorkMs, 1_325_000 - (180_000 + 12_000 + 90_000 + 120_000 + 1000) - 60_000 - 90_000);
  assert.equal(res.aggregate.execution["machine.hooksMs"].n, 1);
});

test("repos print as labels by default and as slugs only with raw; no session id reaches the report", () => {
  const { runsDir, env } = fixture();
  const byLabel = mine({ runsDir, env });
  assert.deepEqual(byLabel.runs.map((r) => r.repo).sort(), ["devcycle", "repo 1234abcd"]);
  assert.equal(mine({ runsDir, env, labels: { "webapp-1234abcd": "web app A" } }).runs.find((r) => r.runId === "r4").repo, "web app A");
  assert.ok(mine({ runsDir, env, raw: true }).runs.some((r) => r.repo === "webapp-1234abcd"));
  const md = renderMine(byLabel);
  assert.ok(md.includes(DEFINITIONS) && DEFINITIONS.startsWith("## Definitions"));
  for (const id of [S_ATT, S_DRV_A, S_DRV_B, "webapp-1234abcd"]) assert.ok(!md.includes(id), `report leaks ${id}`);
});

test("the CLI's mine subcommand prints JSON with --json, and an unknown subcommand exits 2 with usage", () => {
  const { runsDir, configDir } = fixture();
  const ok = spawnSync(process.execPath, [CLI, "mine", "--runs-dir", runsDir, "--config-dir", configDir, "--json"], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  const parsed = JSON.parse(ok.stdout);
  assert.equal(parsed.runs.length, 2);
  assert.equal(parsed.definitions, DEFINITIONS);
  const bad = spawnSync(process.execPath, [CLI, "nope"], { encoding: "utf8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^usage: perf-baseline\.mjs/m);
});
