import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { hashSession } from "../../scripts/run-record.mjs";
import { runContext, sessionJoined } from "../../hooks/lib/run-context.mjs";
import { benchModule, benchScripts, boundaryScripts, eventKey, hooksMs, makeBenchRepo, matchingScripts, timeParallel, timeProcess } from "../../scripts/perf-bench.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "scripts", "perf-baseline.mjs");
const HOOKS = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8"));
const SID = "s-bench";

test("matchingScripts lists a tool event's devcycle hooks in hooks.json order", () => {
  assert.deepEqual(matchingScripts(HOOKS, "PreToolUse", "Bash"), ["block-destructive-git.mjs", "stop-guard.mjs"]);
  assert.deepEqual(matchingScripts(HOOKS, "PostToolUse", "Bash"), ["workload-sensor.mjs", "process-sensor.mjs", "leftover-sensor.mjs"]);
  assert.deepEqual(matchingScripts(HOOKS, "PreToolUse", "mcp__claude-in-chrome__navigate"), ["block-main-thread-browser.mjs", "stop-guard.mjs"]);
  assert.deepEqual(matchingScripts(HOOKS, "PreToolUse", "Read"), ["stop-guard.mjs"]);
  assert.deepEqual(matchingScripts(HOOKS, "PostToolUse", "Read"), []);
  assert.deepEqual(matchingScripts(HOOKS, "Stop", null), ["process-sensor.mjs", "dispatch-sensor.mjs", "proceed-guard.mjs"]);
  assert.equal(eventKey("PostToolUse", ["workload-sensor.mjs", "leftover-sensor.mjs"]), "PostToolUse:leftover-sensor.mjs+workload-sensor.mjs");
});

test("hooksMs charges each call its event's parallel median, and is unknown when an event was not benched", () => {
  const bench = { events: [
    { key: "PreToolUse:block-destructive-git.mjs+stop-guard.mjs", parallel: { median: 100 } },
    { key: "PostToolUse:leftover-sensor.mjs+process-sensor.mjs+workload-sensor.mjs", parallel: { median: 200 } },
    { key: "PreToolUse:stop-guard.mjs", parallel: { median: 50 } },
    { key: "Stop:dispatch-sensor.mjs+proceed-guard.mjs+process-sensor.mjs", parallel: { median: 300 } },
    { key: "SubagentStop:dispatch-sensor.mjs", parallel: { median: 40 } },
  ] };
  assert.equal(hooksMs({ Bash: 2, Read: 3 }, { stops: 1, subagents: 1 }, bench, HOOKS), 2 * (100 + 200) + 3 * 50 + 300 + 40);
  assert.equal(hooksMs({ Write: 1 }, { stops: 0, subagents: 0 }, bench, HOOKS), null);
  assert.equal(hooksMs({}, { stops: 0, subagents: 0 }, bench, HOOKS), 0);
});

test("an active bench repo is a run the hooks act for, joined by the fixture session; an idle one is not", () => {
  const active = makeBenchRepo({ active: true, sessionId: SID });
  const idle = makeBenchRepo({ active: false, sessionId: SID });
  assert.match(active.runId, /^[0-9a-f]{16}$/);
  const saved = process.env.DEVCYCLE_RUNS_DIR;
  process.env.DEVCYCLE_RUNS_DIR = active.env.DEVCYCLE_RUNS_DIR;
  try {
    const context = runContext(active.root);
    assert.equal(context?.run, active.runId);
    assert.equal(sessionJoined(context, SID), true);
    assert.equal(sessionJoined(context, "s-other"), false);
  } finally {
    if (saved === undefined) delete process.env.DEVCYCLE_RUNS_DIR;
    else process.env.DEVCYCLE_RUNS_DIR = saved;
  }
  assert.equal(runContext(idle.root), null);
  assert.equal(idle.runId, null);
  assert.ok(!existsSync(join(idle.root, ".devcycle")));
});

test("timeProcess discards a warm-up run and reports runs samples; timeParallel overlaps its processes", async () => {
  const cwd = makeTempDir("perf-bench-time-");
  const one = timeProcess([process.execPath, "-e", "process.stdout.write('hi')"], { cwd, env: process.env, runs: 3 });
  assert.equal(one.samples.length, 3);
  assert.ok(one.median > 0 && one.p95 >= one.median);
  assert.equal(one.outputBytes, 2);
  const sleeper = [process.execPath, "-e", "setTimeout(() => {}, 500)"];
  const both = await timeParallel([sleeper, sleeper], { cwd, env: process.env, runs: 1 });
  assert.equal(both.samples.length, 1);
  assert.ok(both.median < 950, `two 500 ms processes took ${both.median} ms, so they ran one after the other`);
});

test("benchModule times all nine registered handlers and both mod-sink modes", async () => {
  const m = await benchModule({ runs: 1 });
  assert.deepEqual(m.handlers.map((h) => h.event).sort(), ["agent.spawn", "session.end", "session.measure", "session.start", "tool.call", "turn.complete", "turn.start", "turn.step", "ui.render"]);
  assert.deepEqual(m.sink.map((s) => s.mode).sort(), ["append", "check-joined"]);
  for (const row of [...m.handlers, ...m.sink]) assert.ok(Number.isFinite(row.median), `${row.event ?? row.mode} has no median`);
  assert.equal(m.harnessDispatchMs, null);
});

test("boundaryScripts finds the scripts stages invoke, and benchScripts times them or says why not", () => {
  const names = boundaryScripts(ROOT);
  for (const s of ["stage-entry.mjs", "handoff-mark.mjs", "plan-check.mjs", "wave-setup.mjs", "run-record.mjs"]) assert.ok(names.includes(s), `missing ${s}`);
  assert.deepEqual(names, [...names].sort());
  const rows = benchScripts({ runs: 1, only: ["stage-entry.mjs", "handoff-mark.mjs", "no-such-script.mjs"] });
  const by = Object.fromEntries(rows.map((r) => [r.script, r]));
  assert.ok(by["stage-entry.mjs"].median > 0);
  assert.ok(by["handoff-mark.mjs"].median > 0);
  assert.equal(by["no-such-script.mjs"].median, null);
  assert.equal(typeof by["no-such-script.mjs"].unknown, "string");
});

test("the CLI's bench --only times one hook with and without a cycle", () => {
  const out = spawnSync(process.execPath, [CLI, "bench", "--runs", "1", "--only", "stop-guard.mjs", "--json"], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const res = JSON.parse(out.stdout);
  assert.ok(res.hooks.length > 0);
  for (const h of res.hooks) {
    assert.equal(h.script, "stop-guard.mjs");
    assert.ok(h.active.median > 0 && h.idle.median > 0);
  }
  assert.equal(res.module, null);
  assert.equal(res.scripts, null);
  assert.equal(res.env.loadavg.start.length, 3);
});

test("mine --bench fills the per-stage hooks column from a bench file", () => {
  const home = makeTempDir("perf-bench-mine-");
  const runsDir = join(home, "runs");
  const configDir = join(home, "config");
  const project = join(configDir, "projects", "-repo");
  mkdirSync(join(runsDir, "devcycle-cc59abf5"), { recursive: true });
  mkdirSync(project, { recursive: true });
  const t = (min, sec = 0) => new Date(Date.parse("2026-12-10T10:00:00Z") + min * 60_000 + sec * 1000).toISOString();
  const rows = [
    { kind: "run", runId: "r1", pluginVersion: "0.41.3", repoSlug: "devcycle-cc59abf5", startedAt: "2026-12-10T10:00:00Z" },
    { kind: "session", runId: "r1", sessionHash: hashSession("s-a"), driven: false },
    { kind: "stage", runId: "r1", stage: "execution", outcome: "complete", startedAt: "2026-12-10T10:00:00Z", endedAt: "2026-12-10T10:10:00Z" },
  ];
  writeFileSync(join(runsDir, "devcycle-cc59abf5", "r1.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  writeFileSync(join(project, "s-a.jsonl"), [
    { type: "user", timestamp: t(0), message: { role: "user", content: "go" } },
    { type: "assistant", timestamp: t(1), message: { id: "m1", role: "assistant", content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "ls" } }] } },
    { type: "user", timestamp: t(1, 5), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "b1", content: "ok" }] } },
    { type: "assistant", timestamp: t(2), message: { id: "m2", role: "assistant", content: [{ type: "text", text: "done" }] } },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");
  const benchFile = join(home, "bench.json");
  writeFileSync(benchFile, JSON.stringify({ events: [
    { key: "PreToolUse:block-destructive-git.mjs+stop-guard.mjs", parallel: { median: 100, p95: 100 } },
    { key: "PostToolUse:leftover-sensor.mjs+process-sensor.mjs+workload-sensor.mjs", parallel: { median: 200, p95: 200 } },
  ] }));
  const out = spawnSync(process.execPath, [CLI, "mine", "--runs-dir", runsDir, "--config-dir", configDir, "--bench", benchFile, "--json"], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const e = JSON.parse(out.stdout).runs[0].stages.execution;
  assert.equal(e.machine.hooksMs, 300);
  assert.ok(!e.unknown.includes("machine.hooksMs"));
});
