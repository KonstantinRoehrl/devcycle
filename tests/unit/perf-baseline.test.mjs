import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { hashSession } from "../../src/core/run-store.mjs";
import { DEFINITIONS, PLUGIN_SCRIPT_RE, REVIEW_REVISIT, hookCalls, mine, mineRun, renderMine, reviewerContext, unionWindows, withHooks, withPluginPaths } from "../../scripts/perf-mine.mjs";
import { runStore } from "./perf-timeline-fixture.mjs";
import "./helpers.mjs";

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
    { kind: "agent-depth", runId: "r1", stage: "execution", agentType: "devcycle:task-reviewer", agentId: "rv1", durationMs: 90_000, ts: iso(38) },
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
  writeFileSync(join(project, S_DRV_B, "subagents", "agent-rv1.jsonl"), jsonl([userText(36, 30, "review"), said(38, 0)]));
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
  assert.equal(PLUGIN_SCRIPT_RE.exec(`node "${PLUGIN}/src/plan/plan-check.mjs" plan.md`)?.[1], "plan-check", "a script moved to src/<domain>/");
  assert.equal(PLUGIN_SCRIPT_RE.exec("node scripts/validate.mjs"), null);
  assert.equal(PLUGIN_SCRIPT_RE.exec("node src/plan/plan-check.mjs plan.md"), null);
});

test("withPluginPaths writes out a variable the command sets to the plugin's directory, and no other", () => {
  assert.equal(withPluginPaths(`P=${PLUGIN}; node "$P/scripts/stamp.mjs" now`), `P=${PLUGIN}; node "${PLUGIN}/scripts/stamp.mjs" now`);
  assert.equal(withPluginPaths(`P='${PLUGIN}/scripts' && node ${"${P}"}/stamp.mjs $PATH`), `P='${PLUGIN}/scripts' && node ${PLUGIN}/scripts/stamp.mjs $PATH`);
  for (const plain of ["P=/repo; node $P/scripts/stamp.mjs", "node $P/scripts/stamp.mjs", ""]) assert.equal(withPluginPaths(plain), plain);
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
  // The 175 s wait before "go on" starts at 09:05, in brainstorm: only its 120 s inside execution counts.
  assert.equal(r1.stages.execution.userWaitMs, 120_000 + 300_000);
  assert.equal(r1.stages.execution.machine.driverHandoffMs, 120_000);
  assert.equal(r1.stages.execution.agentActiveMs, 1_800_000 - 420_000);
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
  assert.equal(e.agentWorkMs, 1_380_000 - (180_000 + 12_000 + 90_000 + 120_000) - 60_000 - 90_000);
  assert.deepEqual(r1.scripts, { "stage-entry": [30_000] });
  assert.deepEqual(r1.captures, [180_000]);
});

test("tool calls, Stop and SubagentStop counts map through hooks.json to calls per hook", () => {
  const { runsDir, env } = fixture();
  const r1 = r1Of(mine({ runsDir, env }));
  assert.deepEqual(r1.stages.execution.toolCalls, { Bash: 3, Agent: 1 });
  assert.equal(r1.stages.execution.stops, 1);
  assert.equal(r1.stages.execution.subagents, 2);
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
  assert.equal(calls("SubagentStop", "dispatch-sensor.mjs"), 2);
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
  assert.equal(r4.stages.execution.waitSpans, null);
  assert.deepEqual(r4.stages.execution.windows, [[T0, T0 + 60 * 60_000]]);
  assert.deepEqual(res.aggregate.execution.wallMs, { median: 2_700_000, p90: 3_600_000, n: 2 });
  assert.deepEqual(res.aggregate.execution.userWaitMs, { median: 420_000, p90: 420_000, n: 1 });
  assert.match(renderMine(res), /unknown/);
});

test("withHooks fills the hooks column and recomputes agent work and the unknown list", () => {
  const { runsDir, env } = fixture();
  const res = withHooks(mine({ runsDir, env }), (stage) => (stage.toolCalls.Bash ? 1000 : null));
  const e = r1Of(res).stages.execution;
  assert.equal(e.machine.hooksMs, 1000);
  assert.ok(!e.unknown.includes("machine.hooksMs"));
  assert.equal(e.agentWorkMs, 1_380_000 - (180_000 + 12_000 + 90_000 + 120_000 + 1000) - 60_000 - 90_000);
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

// A hand-built run: one stage window and in-memory sessions, so a case needs no files.
const scenario = ({ from, to, sessions, rows = [], stage = "execution" }) => mineRun({
  rows: [{ kind: "run", runId: "x", pluginVersion: "0.41.3" }, { kind: "stage", stage, startedAt: iso(from), endedAt: iso(to) }, ...rows],
  label: "test",
  sessions: sessions.map((s, i) => ({ sessionHash: `s${i}`, driven: false, subagents: [], ...s })),
}).stages[stage];
const captureCall = (min, id) => tool(min, 0, id, "Bash", { command: `node "${PLUGIN}/scripts/capture-evidence.mjs" --task 1 --phase after` });

test("a task-notification record is not a user prompt: the gap before it is not user wait", () => {
  const home = makeTempDir("perf-mine-notify-");
  const configDir = join(home, "config");
  const project = join(configDir, "projects", "-repo");
  mkdirSync(project, { recursive: true });
  mkdirSync(join(home, "runs", "repo-1234abcd"), { recursive: true });
  writeFileSync(join(home, "runs", "repo-1234abcd", "n.jsonl"), jsonl([
    { kind: "run", runId: "n", pluginVersion: "0.41.3", startedAt: iso(0) },
    { kind: "session", runId: "n", sessionHash: hashSession("s-notify"), driven: false },
    { kind: "stage", runId: "n", stage: "execution", outcome: "complete", startedAt: iso(0), endedAt: iso(40) },
  ]));
  const notification = { type: "user", timestamp: at(30), origin: { kind: "task-notification" }, message: { role: "user", content: "<task-notification>done</task-notification>" } };
  writeFileSync(join(project, "s-notify.jsonl"), jsonl([userText(0, 0, "build it"), said(1, 0), notification, said(31, 0), userText(36, 0, "next"), said(37, 0)]));
  const stage = mine({ runsDir: join(home, "runs"), env: { ...process.env, CLAUDE_CONFIG_DIR: configDir } }).runs[0].stages.execution;
  assert.equal(stage.userWaitMs, 5 * 60_000);
  assert.deepEqual(stage.idle, []);
});

test("a meta record adds no user wait", () => {
  const stage = scenario({ from: 0, to: 30, sessions: [{ records: [userText(0, 0, "go"), said(1, 0), { ...userText(20, 0, "meta"), isMeta: true }, said(21, 0)] }] });
  assert.equal(stage.userWaitMs, 0);
});

test("a wait that spans a stage edge is cut to the stage window, so user wait never exceeds wall-clock", () => {
  const stage = scenario({ from: 10, to: 20, sessions: [{ records: [userText(0, 0, "go"), said(1, 0), userText(15, 0, "back after a long pause"), said(16, 0)] }] });
  assert.equal(stage.wallMs, 600_000);
  assert.equal(stage.userWaitMs, 5 * 60_000);
  assert.equal(stage.agentActiveMs, 5 * 60_000);
});

test("a wait over 20 minutes lands in the idle list at its length inside the stage", () => {
  const stage = scenario({ from: 0, to: 60, sessions: [{ records: [userText(0, 0, "go"), said(1, 0), userText(27, 0, "back"), said(28, 0)] }] });
  assert.equal(stage.userWaitMs, 26 * 60_000);
  assert.deepEqual(stage.idle, [{ ms: 26 * 60_000 }]);
  assert.equal(scenario({ from: 0, to: 60, sessions: [{ records: [userText(0, 0, "go"), said(1, 0), userText(20, 0, "back"), said(21, 0)] }] }).idle.length, 0);
});

test("concurrent machine items count once toward agent work: parallel captures never make it negative", () => {
  const sub = (id) => ({ agentId: id, records: [userText(10, 0, "brief"), captureCall(11, `c-${id}`), result(21, 0, `c-${id}`), said(20, 5)] });
  const stage = scenario({
    from: 10, to: 30,
    sessions: [{ records: [userText(10, 0, "go"), said(10, 30), said(30, 0)], subagents: [sub("a"), sub("b")] }],
  });
  assert.equal(stage.machine.captureMs, 20 * 60_000);
  // Busy from 10:00 to 21:00 once: the start-up and the two devcycle-driven turns before each call lie inside it.
  assert.equal(stage.agentWorkMs, 20 * 60_000 - 11 * 60_000);
  assert.ok(stage.agentWorkMs >= 0);
});

test("agent work is unknown, never negative or zero, when a remainder cannot be computed", () => {
  const records = [userText(10, 0, "go"), said(10, 30), said(30, 0)];
  const unplaced = scenario({ from: 10, to: 30, sessions: [{ records }], rows: [{ kind: "agent-depth", stage: "execution", agentType: "devcycle:task-reviewer", agentId: "r", durationMs: 60_000 }] });
  assert.equal(unplaced.agentWorkMs, null, "a review row whose reviewer has no transcript has no interval");
  assert.ok(unplaced.unknown.includes("agentWorkMs"));
  const result = { definitions: DEFINITIONS, env: { machine: "m", node: "n", claude: "c" }, since: "0.40.0", excluded: [], aggregate: {}, runs: [{ runId: "x", repo: "test", pluginVersion: "0.41.3", toolCalls: {}, hookCalls: [], scripts: {}, captures: [], unknownShapes: 0, stages: { execution: scenario({ from: 10, to: 30, sessions: [{ records }] }) } }] };
  const hooked = withHooks(result, () => 3_600_000);
  assert.equal(hooked.runs[0].stages.execution.agentWorkMs, null, "hooks longer than the remainder");
  const md = renderMine(hooked);
  assert.ok(!/-\d+ s/.test(md), "no negative seconds in the report");
  assert.equal(scenario({ from: 10, to: 30, sessions: [{ records }] }).agentWorkMs, 20 * 60_000 - 30_000);
});

test("every stage figure on the shared fixture is non-negative or unknown, and user wait stays within wall-clock", () => {
  const { runsDir, env } = fixture();
  for (const run of mine({ runsDir, env }).runs) {
    for (const stage of Object.values(run.stages)) {
      assert.ok(stage.userWaitMs === null || stage.userWaitMs <= stage.wallMs);
      for (const field of ["agentActiveMs", "agentWorkMs", "attendedActiveMs", "unattendedActiveMs"]) assert.ok(stage[field] === null || stage[field] >= 0, field);
    }
  }
});

test("user wait and agent-active split into attended, unattended and between sessions", () => {
  const stage = scenario({
    from: 0, to: 50,
    sessions: [
      { driven: false, records: [userText(0, 0, "go"), said(1, 0), userText(15, 0, "ok"), said(20, 0)] },
      { driven: true, records: [userText(30, 0, "drive"), said(31, 0), userText(40, 0, "more"), said(50, 0)] },
    ],
  });
  assert.equal(stage.attendedMs, 20 * 60_000);
  assert.equal(stage.attendedWaitMs, 14 * 60_000);
  assert.equal(stage.attendedActiveMs, 6 * 60_000);
  assert.equal(stage.unattendedMs, 20 * 60_000);
  assert.equal(stage.unattendedWaitMs, 9 * 60_000);
  assert.equal(stage.unattendedActiveMs, 11 * 60_000);
  assert.equal(stage.betweenSessionsWaitMs, 10 * 60_000);
  assert.equal(stage.userWaitMs, 33 * 60_000);
});

test("DEFINITIONS states the union rule, the unknown rule and the attended split once", () => {
  assert.match(DEFINITIONS, /union of their time intervals/);
  assert.match(DEFINITIONS, /task-notification/);
  assert.match(DEFINITIONS, /never negative/);
  assert.match(DEFINITIONS, /between sessions/);
});

// One run whose branch-review reviewers rv1 and rv2 have transcripts and rv3 has none.
function reviewFixture() {
  const home = makeTempDir("perf-review-");
  const [runsDir, configDir] = [join(home, "runs"), join(home, "config")];
  const project = join(configDir, "projects", "-repo");
  const reviewer = (agentId, depth, extra = {}) => ({ kind: "agent-depth", runId: "v1", stage: "branch-review", agentType: "devcycle:red-team-reviewer", agentId, depth, tokens: 1, ts: iso(8), ...extra });
  mkdirSync(join(project, S_ATT, "subagents"), { recursive: true });
  mkdirSync(join(runsDir, "devcycle-cc59abf5"), { recursive: true });
  writeFileSync(join(runsDir, "devcycle-cc59abf5", "v1.jsonl"), jsonl([
    { kind: "run", runId: "v1", pluginVersion: "0.41.4", repoSlug: "devcycle-cc59abf5", startedAt: iso(0) },
    { kind: "session", runId: "v1", sessionHash: hashSession(S_ATT), driven: false },
    { kind: "stage", runId: "v1", stage: "execution", outcome: "complete", startedAt: iso(0), endedAt: iso(5) },
    { kind: "stage", runId: "v1", stage: "branch-review", outcome: "complete", startedAt: iso(5), endedAt: iso(10) },
    reviewer("rv1", "ok"), reviewer("rv2", "breach"), reviewer("rv3", "unknown"),
    reviewer("im1", "breach", { agentType: "devcycle:implementer" }), reviewer("tr1", "breach", { stage: "execution" }),
  ]));
  const request = (min, [input, read, write]) => ({ type: "assistant", timestamp: at(min), message: { model: "claude-opus-5-6", role: "assistant", content: [{ type: "text", text: "x" }],
    usage: { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: 9 } } });
  writeFileSync(join(project, `${S_ATT}.jsonl`), jsonl([userText(0, 0, "go"), said(9, 0)]));
  // rv1's last request is low again, as after a compaction: its peak is the middle one.
  writeFileSync(join(project, S_ATT, "subagents", "agent-rv1.jsonl"), jsonl([request(6, [10, 0, 60_000]), request(7, [10, 60_000, 440_000]), request(8, [10, 20_000, 0])]));
  writeFileSync(join(project, S_ATT, "subagents", "agent-rv2.jsonl"), jsonl([request(6, [5, 0, 70_000])]));
  return { runsDir, env: { ...process.env, CLAUDE_CONFIG_DIR: configDir } };
}

test("reviewer context: the peak is the largest request, the breach share counts known depths, only branch-review reviewers count", () => {
  const res = mine(reviewFixture());
  assert.deepEqual(res.runs[0].reviewers, [{ peak: 500_010, depth: "ok" }, { peak: 70_005, depth: "breach" }, { peak: null, depth: "unknown" }]);
  assert.deepEqual(res.reviewerContext, { rows: 3, peak: { median: 285_007.5, p90: 500_010, n: 2 }, depthKnown: 2, breaches: 1, breachShare: 0.5, revisit: true });
  const md = renderMine(res);
  assert.match(md, /\| Peak context, p90 \| 500,010 tokens \(median .*, 2 of 3 reviewers with a transcript\) \| 400,000 tokens \|/);
  assert.match(md, /\| Depth breaches \| 50\.0% \(1 of 2\) \| 2% \|/);
  assert.match(md, /Revisit the no-splitting decision: yes\./);
});

test("reviewer context: a reviewer that stopped twice counts once, at its worst depth and largest peak", () => {
  const stop = (agentId, depth) => ({ kind: "agent-depth", stage: "branch-review", agentType: "devcycle:red-team-reviewer", ...(agentId && { agentId }), depth });
  const session = (context) => ({ sessionHash: "h", driven: false, records: null, subagents: [{ agentId: "a", records: [{ context }] }] });
  const rows = [stop("a", "breach"), stop("a", "unknown"), stop("a", "ok"), stop("b", "ok"), stop("b", "warn"), stop(undefined, "ok"), stop(undefined, "ok")];
  const { reviewers } = mineRun({ rows, label: "l", sessions: [session(9_000), session(4_000)] });
  assert.deepEqual(reviewers, [{ peak: 9_000, depth: "breach" }, { peak: null, depth: "warn" }, { peak: null, depth: "ok" }, { peak: null, depth: "ok" }]);
});

test("reviewer context: each threshold reopens the decision alone, at neither it stays closed, and no reviewer reads unknown", () => {
  const run = (...reviewers) => [{ reviewers }];
  const { peakP90 } = REVIEW_REVISIT;
  assert.deepEqual(REVIEW_REVISIT, { peakP90: 400_000, breachShare: 0.02 });
  assert.equal(reviewerContext(run({ peak: peakP90, depth: "ok" })).revisit, false);
  assert.equal(reviewerContext(run({ peak: peakP90 + 1, depth: "ok" })).revisit, true);
  const fifty = (breaches) => run(...Array.from({ length: 50 }, (_, i) => ({ peak: 1, depth: i < breaches ? "breach" : "ok" })));
  assert.deepEqual([1, 2].map((n) => reviewerContext(fifty(n)).revisit), [false, true]);
  const { runsDir, env } = fixture();
  const md = renderMine(mine({ runsDir, env }));
  assert.match(md, /\| Peak context, p90 \| unknown/);
  assert.match(md, /Revisit the no-splitting decision: unknown\./);
});

const reviewRun = (depthRows, subagents) => mineRun({
  label: "devcycle",
  rows: [
    { kind: "run", runId: "rr", pluginVersion: "0.41.9" },
    { kind: "stage", runId: "rr", stage: "branch-review", startedAt: iso(0), endedAt: iso(60) },
    ...depthRows,
  ],
  sessions: [{ sessionHash: "h", driven: false, records: [userText(0, 0, "go"), said(59, 0)], subagents }],
}).stages["branch-review"];
const depthRow = (agentId, min) => ({ kind: "agent-depth", runId: "rr", stage: "branch-review", agentType: "devcycle:red-team-reviewer", agentId, durationMs: 50 * 60_000, ts: iso(min) });

test("review rounds take the agent's own duration from its transcript, not the recorded one", () => {
  const stage = reviewRun([depthRow("a1", 14)], [{ agentId: "a1", records: [userText(10, 0, "review"), said(14, 0)] }]);
  assert.equal(stage.reviewRoundsMs, 4 * 60_000);
});

test("an agent with two depth rows counts once in review rounds", () => {
  const stage = reviewRun([depthRow("a1", 12), depthRow("a1", 14)], [{ agentId: "a1", records: [userText(10, 0, "review"), said(14, 0)] }]);
  assert.equal(stage.reviewRoundsMs, 4 * 60_000);
});

test("a review round with no transcript reads unknown, and so does agent work", () => {
  const stage = reviewRun([depthRow("gone", 14)], []);
  assert.equal(stage.reviewRoundsMs, null);
  assert.equal(stage.agentWorkMs, null);
});

test("a review row with no agent id reads unknown, and so does agent work", () => {
  const stage = reviewRun([depthRow(undefined, 14)], [{ agentId: "a1", records: [userText(10, 0, "review"), said(14, 0)] }]);
  assert.equal(stage.reviewRoundsMs, null);
  assert.equal(stage.agentWorkMs, null);
});

test("a reviewer belongs to the stage of its first row: whole interval in review rounds, only the part inside that stage is busy", () => {
  const row = (stage, min) => ({ kind: "agent-depth", stage, agentType: "devcycle:task-reviewer", agentId: "a1", ts: iso(min) });
  const { stages } = mineRun({
    label: "devcycle",
    rows: [
      { kind: "stage", stage: "planning", startedAt: iso(0), endedAt: iso(10) },
      { kind: "stage", stage: "execution", startedAt: iso(10), endedAt: iso(20) },
      row("planning", 14), row("execution", 15),
    ],
    sessions: [{ sessionHash: "h", driven: false, records: [userText(0, 0, "go"), said(0, 30), said(20, 0)], subagents: [{ agentId: "a1", records: [userText(8, 0, "review"), said(14, 0)] }] }],
  });
  assert.equal(stages.planning.reviewRoundsMs, 6 * 60_000);
  assert.equal(stages.execution.reviewRoundsMs, 0);
  assert.equal(stages.planning.agentWorkMs, 10 * 60_000 - 30_000 - 2 * 60_000);
  assert.equal(stages.execution.agentWorkMs, 10 * 60_000);
});

test("a stage carries its windows and the user waits inside them", () => {
  const { stages } = mineRun({
    label: "devcycle",
    rows: [{ kind: "run", runId: "w" }, { kind: "stage", stage: "planning", startedAt: iso(0), endedAt: iso(10) }],
    sessions: [{ sessionHash: "h", driven: false, subagents: [], records: [userText(0, 0, "go"), said(2, 0), userText(5, 0, "next"), said(10, 0)] }],
  });
  assert.deepEqual(stages.planning.windows, [[T0, T0 + 10 * 60_000]]);
  assert.deepEqual(stages.planning.waitSpans, [[T0 + 2 * 60_000, T0 + 5 * 60_000]]);
});

test("mine: --until bounds the sample, and runIds selects a run the default sample leaves out", () => {
  const { runsDir, configDir } = fixture();
  const env = { ...process.env, CLAUDE_CONFIG_DIR: configDir };
  assert.deepEqual(mine({ runsDir, env, until: "0.41.0" }).runs.map((r) => r.runId), ["r4"]);
  assert.deepEqual(mine({ runsDir, env, runIds: ["r3"] }).runs.map((r) => r.runId), ["r3"]);
});

test("report and timeline --since read a pinned sample of finished runs", () => {
  const { runsDir, configDir } = runStore();
  const source = ["--runs-dir", runsDir, "--config-dir", configDir, "--since", "0.41.5", "--as-of", new Date(Date.parse("2026-12-10T10:16:40Z")).toISOString()];
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  const target = cli("report", ...source, "--table", "target");
  assert.equal(target.status, 0, target.stderr);
  assert.match(target.stdout, /^\| Stage wall-clock summed per run, finished runs \| 4\.0 \| 2\.0 \|$/m);
  const range = cli("timeline", ...source, "--finished");
  assert.equal(range.status, 0, range.stderr);
  assert.match(range.stdout, /: 1 read; 2 left out: 1 that started after --as-of, 1 that never reached a finish stage\./);
  assert.match(range.stdout, /Reached over inferred links: \d+\.\d% of all critical-path time\./);
  assert.equal(cli("report").status, 2);
  const captures = join(configDir, "captures.json");
  writeFileSync(captures, JSON.stringify({ "app X": [configDir] }));
  const timed = cli("report", "--captures", captures);
  assert.equal(timed.status, 0, timed.stderr);
  assert.match(timed.stdout, /^## captures$/m);
  assert.equal(cli("report", ...source, "--table", "nope").status, 2);
});

test("the CLI's mine takes --until, and the report's sample line names the version range", () => {
  const { runsDir, configDir } = fixture();
  const ok = spawnSync(process.execPath, [CLI, "mine", "--runs-dir", runsDir, "--config-dir", configDir, "--until", "0.41.0"], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^Runs on 0\.40\.0 to 0\.41\.0 that reached execution: 1\.$/m);
  assert.match(ok.stdout, /^Excluded: 2 outside that version range; 1 never reached execution \(r3\)\.$/m);
  assert.match(spawnSync(process.execPath, [CLI, "nope"], { encoding: "utf8" }).stderr, /--until <version>/);
});

test("profile finds a script's own run in scripts/ and in a src/ domain folder", () => {
  const dir = makeTempDir("perf-profile-");
  const profile = (url) => JSON.stringify({
    startTime: 0, endTime: 2000, samples: [1, 1], timeDeltas: [1000, 1000],
    nodes: [{ id: 1, callFrame: { functionName: "main", scriptId: "1", url, lineNumber: 0, columnNumber: 0 }, hitCount: 2, children: [] }],
  });
  writeFileSync(join(dir, "a.cpuprofile"), profile("file:///x/scripts/stamp.mjs"));
  writeFileSync(join(dir, "b.cpuprofile"), profile("file:///x/src/plan/plan-check.mjs"));
  for (const script of ["stamp", "plan-check"]) {
    const out = spawnSync(process.execPath, [CLI, "profile", "--dir", dir, "--script", script], { encoding: "utf8" });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, new RegExp(`^${script}: 2 ms profiled`));
  }
});
