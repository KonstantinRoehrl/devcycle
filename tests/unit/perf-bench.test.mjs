import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { hashSession } from "../../src/core/run-store.mjs";
import { runContext, sessionJoined } from "../../hooks/lib/run-context.mjs";
import { actingScripts, benchActing, benchModule, benchScripts, boundaryScripts, eventKey, hooksMs, makeBenchRepo, matchingScripts, renderBench, scriptCoverage, scriptPath, timeParallel, timeProcess, waitedScripts } from "../../scripts/perf-bench.mjs";
import { HANG_MS } from "./helpers.mjs";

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

test("waitedScripts leaves out a hook registered async, which no tool call waits for", () => {
  assert.deepEqual(waitedScripts(HOOKS, "PostToolUse", "Bash"), ["process-sensor.mjs", "leftover-sensor.mjs"]);
  assert.deepEqual(waitedScripts(HOOKS, "PreToolUse", "Bash"), matchingScripts(HOOKS, "PreToolUse", "Bash"));
});

test("hooksMs charges each call its event's parallel median, and is unknown when an event was not benched", () => {
  const bench = { events: [
    { key: "PreToolUse:block-destructive-git.mjs+stop-guard.mjs", parallel: { median: 100 } },
    { key: "PostToolUse:leftover-sensor.mjs+process-sensor.mjs", parallel: { median: 200 } },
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
  // Each process says it is here and waits for the other as often: only two that run at once both get there.
  const here = (name) => join(cwd, `${name}.here`);
  const gaveUp = join(cwd, "gave up");
  const meets = (mine, other) => [process.execPath, "-e", `
const fs = require("node:fs");
const count = (file) => { try { return fs.readFileSync(file, "utf8").split("\\n").length; } catch { return 0; } };
fs.appendFileSync(${JSON.stringify(here(mine))}, "here\\n");
const until = Date.now() + ${HANG_MS};
const wait = () => {
  if (count(${JSON.stringify(here(other))}) >= count(${JSON.stringify(here(mine))})) return;
  if (Date.now() > until) return fs.writeFileSync(${JSON.stringify(gaveUp)}, "");
  setTimeout(wait, 10);
};
wait();`];
  const both = await timeParallel([meets("a", "b"), meets("b", "a")], { cwd, env: process.env, runs: 1 });
  assert.equal(both.samples.length, 1);
  assert.ok(!existsSync(gaveUp), "one process waited out the other, so they ran one after the other");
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
  assert.match(by["no-such-script.mjs"].unknown, /^not benched: /);
});

test("a script under a src/ domain folder is found in the stages' prose and run from there, not from its stub", () => {
  const repo = makeTempDir("perf-bench-domain-");
  for (const dir of ["commands", "playbooks", "references", "scripts", "src/plan"]) mkdirSync(join(repo, dir), { recursive: true });
  writeFileSync(join(repo, "playbooks/p.md"), 'Run `node "${CLAUDE_PLUGIN_ROOT}/src/plan/moved.mjs"`, then `node "${CLAUDE_PLUGIN_ROOT}/scripts/flat.mjs"`.\n');
  for (const file of ["scripts/flat.mjs", "scripts/moved.mjs", "src/plan/moved.mjs"]) writeFileSync(join(repo, file), "");
  assert.deepEqual(boundaryScripts(repo), ["flat.mjs", "moved.mjs"]);
  assert.equal(scriptPath("moved.mjs", repo), join(repo, "src/plan/moved.mjs"));
  assert.equal(scriptPath("flat.mjs", repo), join(repo, "scripts/flat.mjs"));
});

test("timeProcess keeps the exit status of every run, the warm-up's first", () => {
  const cwd = makeTempDir("perf-bench-exit-");
  const marker = join(cwd, "ran-once");
  // Succeeds the first time it is called (the warm-up), fails every time after.
  const flaky = [process.execPath, "-e", `const fs = require("fs"); if (fs.existsSync(${JSON.stringify(marker)})) process.exit(7); fs.writeFileSync(${JSON.stringify(marker)}, "")`];
  assert.deepEqual(timeProcess(flaky, { cwd, env: process.env, runs: 3 }).exitCodes, [0, 7, 7, 7]);
  assert.deepEqual(timeProcess([process.execPath, "-e", ""], { cwd, env: process.env, runs: 2 }).exitCodes, [0, 0, 0]);
});

test("benchScripts times a script that exits 0, and reports one that failed on any run instead of timing it", () => {
  const dir = makeTempDir("perf-bench-scripts-");
  writeFileSync(join(dir, "fine.mjs"), "process.exit(0);\n");
  writeFileSync(join(dir, "broken.mjs"), "console.error('broken: bad arguments'); process.exit(2);\n");
  // Succeeds on the warm-up, fails on every timed run after it.
  writeFileSync(join(dir, "flaky.mjs"), "import { existsSync, writeFileSync } from 'node:fs';\nconst marker = process.argv[2];\nif (existsSync(marker)) process.exit(9);\nwriteFileSync(marker, '');\n");
  const pins = { "fine.mjs": () => [], "broken.mjs": () => [], "flaky.mjs": () => [join(dir, "ran-once")] };
  const rows = Object.fromEntries(benchScripts({ runs: 2, only: Object.keys(pins), pins, scriptsDir: dir }).map((r) => [r.script, r]));
  assert.ok(rows["fine.mjs"].median > 0);
  assert.deepEqual(rows["fine.mjs"].exitCodes, [0, 0, 0]);
  assert.equal(rows["broken.mjs"].median, null);
  assert.match(rows["broken.mjs"].unknown, /^failed: exit status 2, non-zero on 3 of 3 runs \(broken: bad arguments\)$/);
  assert.equal(rows["flaky.mjs"].median, null, "a script that failed on some runs was timed as a success");
  assert.match(rows["flaky.mjs"].unknown, /^failed: exit status 0\/9, non-zero on 2 of 3 runs/);
  assert.deepEqual(rows["flaky.mjs"].exitCodes, [0, 9, 9]);
});

test("every boundary script is timed or listed as not benched with a reason, and the timed ones all exit 0", () => {
  const { timed, notBenched } = scriptCoverage();
  const names = boundaryScripts(ROOT);
  for (const name of names) assert.ok(timed.includes(name) || notBenched[name], `${name} is neither timed nor listed as not benched`);
  for (const name of [...timed, ...Object.keys(notBenched)]) assert.ok(names.includes(name), `${name} is pinned but no stage invokes it`);
  for (const name of timed) assert.ok(!notBenched[name], `${name} is both timed and listed as not benched`);
  for (const [name, reason] of Object.entries(notBenched)) assert.ok(reason.length > 0, `${name} is listed without a reason`);
  // Not a hand-picked sample: the scripts the review found without a time are timed now.
  for (const name of ["task-intake.mjs", "task-dispatch.mjs", "task-verdict.mjs", "authored-claims-check.mjs", "stamp.mjs", "lens-results.mjs", "drive-row.mjs"]) assert.ok(timed.includes(name), `${name} has no pinned arguments`);
  const rows = benchScripts({ runs: 1, only: undefined });
  assert.deepEqual(rows.map((r) => r.script), names);
  for (const row of rows) {
    if (notBenched[row.script]) assert.equal(row.unknown, `not benched: ${notBenched[row.script]}`);
    else {
      assert.equal(row.unknown, undefined, `${row.script}: ${row.unknown}`);
      assert.ok(row.median > 0, `${row.script} has no time`);
      assert.ok(row.exitCodes.every((code) => code === 0), `${row.script} exited ${row.exitCodes}`);
    }
  }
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
  assert.deepEqual(res.acting.map((a) => a.script), ["stop-guard.mjs"]);
  for (const h of res.hooks) assert.equal(h.acts, false, `${h.event}: a normal call is the no-op path of stop-guard`);
});

test("the CLI's bench --only names a boundary script with or without .mjs, and refuses a name that is neither a hook nor a script", () => {
  for (const name of ["task-intake", "task-intake.mjs"]) {
    const out = spawnSync(process.execPath, [CLI, "bench", "--runs", "1", "--only", name, "--json"], { encoding: "utf8" });
    assert.equal(out.status, 0, out.stderr);
    const res = JSON.parse(out.stdout);
    assert.deepEqual(res.hooks, []);
    assert.deepEqual(res.acting, []);
    assert.equal(res.module, null);
    assert.equal(res.scripts.length, 1);
    assert.equal(res.scripts[0].script, "task-intake.mjs");
    assert.ok(res.scripts[0].median > 0);
    assert.deepEqual(res.scripts[0].exitCodes, [0, 0]);
  }
  const bad = spawnSync(process.execPath, [CLI, "bench", "--runs", "1", "--only", "no-such-thing", "--json"], { encoding: "utf8" });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /neither a hook nor a boundary script: no-such-thing/);
});

const hookScripts = () => [...new Set(Object.values(HOOKS.hooks).flat().flatMap((g) => g.hooks.map((h) => /([^/\\"']+\.mjs)/.exec(h.command)[1])))].sort();

test("every hook in hooks.json has an acting case, and each acting case proves its hook acted", () => {
  assert.deepEqual(actingScripts(), hookScripts());
  const rows = benchActing({ runs: 1 });
  assert.deepEqual([...new Set(rows.map((r) => r.script))].sort(), hookScripts());
  // What each one did, as the bench found it in the repo: a missing row or file would have thrown.
  const proves = Object.fromEntries(rows.map((r) => [`${r.script} ${r.event}`, r.proves]));
  assert.equal(proves["workload-sensor.mjs PostToolUse Bash (a commit landed)"], "wrote a workload row to the run record");
  assert.equal(proves["process-sensor.mjs PostToolUse Bash (a background shell started)"], "recorded the shell in processes.jsonl");
  assert.equal(proves["process-sensor.mjs Stop (a recorded shell is gone)"], "retired the missing shell in processes.jsonl");
  assert.equal(proves["dispatch-sensor.mjs SubagentStop (an agent with a transcript)"], "wrote an agent-depth row to the run record");
  assert.equal(proves["leftover-sensor.mjs PostToolUse Bash (past its 30 s throttle)"], "wrote leftovers-reported.json for the run");
  assert.equal(proves["stop-guard.mjs PreToolUse Read (during a /devcycle:stop)"], "denied the call and wrote its stop-ack line");
  assert.equal(proves["block-destructive-git.mjs PreToolUse Bash (git stash in a live cycle)"], "denied the call");
  assert.equal(proves["proceed-guard.mjs Stop (at a Continue boundary, no mark run)"], "blocked the stop");
  for (const row of rows) assert.ok(row.median > 0 && row.p95 >= row.median, `${row.script} ${row.event}`);
});

test("a hook that stays inert on its acting input fails the bench loudly, for every hook", () => {
  // A hook that reads its input and does nothing is the early return the acting input exists to get past.
  const inert = makeTempDir("perf-bench-inert-");
  for (const script of hookScripts()) writeFileSync(join(inert, script), "process.exit(0);\n");
  for (const script of actingScripts()) assert.throws(() => benchActing({ runs: 1, only: script, hooksDir: inert }), new RegExp(`^Error: ${script.replace(".", "\\.")} stayed inert on its acting input`), script);
  // One that exits non-zero fails just as loudly.
  const crashing = makeTempDir("perf-bench-crash-");
  writeFileSync(join(crashing, "workload-sensor.mjs"), "process.exit(3);\n");
  assert.throws(() => benchActing({ runs: 1, only: "workload-sensor.mjs", hooksDir: crashing }), /workload-sensor\.mjs exited 3 on its acting input/);
});

test("the bench labels a normal call that does nothing as the no-op path, and one that wrote or decided as acting", () => {
  const run = (only) => JSON.parse(spawnSync(process.execPath, [CLI, "bench", "--runs", "1", "--only", only, "--json"], { encoding: "utf8" }).stdout).hooks;
  assert.deepEqual(run("workload-sensor.mjs").map((h) => h.acts), [false]);
  assert.deepEqual(Object.fromEntries(run("answer-recorder.mjs").map((h) => [h.event, h.acts])), { "PreToolUse Write": false, "PostToolUse AskUserQuestion": true });
});

test("renderBench says which path each hook timing is, lists the acting path, and gives each script's reason or exit status", () => {
  const stat = { median: 10, p95: 12 };
  const text = renderBench({
    env: { machine: "m", node: "n", claude: "c", loadavg: { start: [1, 1, 1], end: [1, 1, 1] } }, runs: 3,
    hooks: [{ script: "a.mjs", event: "PostToolUse Bash", acts: false, active: stat, idle: stat, driven: null, outputBytes: 0 }, { script: "b.mjs", event: "Stop", acts: true, active: stat, idle: stat, driven: null, outputBytes: 2 }],
    events: [], module: null,
    acting: [{ script: "a.mjs", event: "PostToolUse Bash (a commit landed)", ...stat, proves: "wrote a workload row to the run record" }],
    scripts: [
      { script: "ok.mjs", ...stat, exitCodes: [0, 0, 0] },
      { script: "net.mjs", median: null, p95: null, unknown: "not benched: needs the network" },
      { script: "bad.mjs", median: null, p95: null, unknown: "failed: exit status 2, non-zero on 3 of 3 runs (usage)", exitCodes: [2, 2, 2] },
    ],
  });
  assert.match(text, /\| a\.mjs \| PostToolUse Bash \| no-op \|/);
  assert.match(text, /\| b\.mjs \| Stop \| acts \|/);
  assert.match(text, /## Hooks, acting path/);
  assert.match(text, /\| a\.mjs \| PostToolUse Bash \(a commit landed\) \| 10\.0 ms \/ 12\.0 ms \| wrote a workload row to the run record \|/);
  assert.match(text, /\| ok\.mjs \| 10\.0 ms \/ 12\.0 ms \| 0 on 3 runs \| {2}\|/);
  assert.match(text, /\| net\.mjs \| unknown \| unknown \| not benched: needs the network \|/);
  assert.match(text, /\| bad\.mjs \| unknown \| 2 on 3 runs \| failed: exit status 2, non-zero on 3 of 3 runs \(usage\) \|/);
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
    { key: "PostToolUse:leftover-sensor.mjs+process-sensor.mjs", parallel: { median: 200, p95: 200 } },
  ] }));
  const out = spawnSync(process.execPath, [CLI, "mine", "--runs-dir", runsDir, "--config-dir", configDir, "--bench", benchFile, "--json"], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const e = JSON.parse(out.stdout).runs[0].stages.execution;
  assert.equal(e.machine.hooksMs, 300);
  assert.ok(!e.unknown.includes("machine.hooksMs"));
});
