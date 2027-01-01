import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { classifyCycle, cycleSettings, runAll, validateRuns } from "../../scripts/cycle-bench.mjs";
import { cutClone, legArgs, parseLeg, runLegs } from "../../src/plan/plan-bench-pass.mjs";
import { HANG_MS, makeFakeBin, writeInto } from "./helpers.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "cycle-bench.mjs");
const ok = { isError: false, text: "done" };
const state = (stage, handoff = "pending 2026-12-26T10:00:00Z") => `- stage: ${stage}\n- handoff: ${handoff}\n`;
const READY = "ready 2026-12-26T10:00:00Z";

test("a devcycle run ends at stage done, goes on at a ready handoff, and is otherwise asking", () => {
  for (const path of ["routine", "full"]) {
    assert.equal(classifyCycle({ path, stateText: state("done", READY), headMoved: true, leg: ok }), "end:done");
    assert.equal(classifyCycle({ path, stateText: state("finish", READY), headMoved: true, leg: ok }), "next");
    assert.equal(classifyCycle({ path, stateText: state("finish"), headMoved: true, leg: ok }), "question");
    assert.equal(classifyCycle({ path, stateText: "", headMoved: false, leg: ok }), "question");
  }
});

test("a run that took the other path ends at once, so no more is spent on it", () => {
  assert.equal(classifyCycle({ path: "full", stateText: state("fast-path"), headMoved: false, leg: ok }), "end:wrong-path");
  assert.equal(classifyCycle({ path: "routine", stateText: state("planning"), headMoved: false, leg: ok }), "end:wrong-path");
});

test("the triage question's state is not a wrong path, whatever the run is pinned to", () => {
  for (const path of ["routine", "full"]) assert.equal(classifyCycle({ path, stateText: state("scoping"), headMoved: false, leg: ok }), "question");
});

test("a run without devcycle ends when it has committed; an error ends any run", () => {
  assert.equal(classifyCycle({ path: "plain", stateText: "", headMoved: true, leg: ok }), "end:done");
  assert.equal(classifyCycle({ path: "plain", stateText: "", headMoved: false, leg: ok }), "question");
  assert.equal(classifyCycle({ path: "full", stateText: state("planning"), headMoved: false, leg: { isError: true, text: null } }), "error");
});

const result = (cost) => JSON.stringify({ type: "result", session_id: "s1", total_cost_usd: cost, result: "ok", is_error: false, duration_ms: 9000, duration_api_ms: 4000 });

test("runLegs adds what was spent outside the legs and stops at the budget", () => {
  const verdicts = ["next", "next", "end:done"];
  let calls = 0;
  const out = runLegs({
    prompt: "go", answers: [], budgetUsd: 10, legCap: 9,
    classify: () => ({ verdict: verdicts[calls - 1] }),
    settle: () => (calls === 1 ? 7 : 0),
    spawnLeg: () => { calls += 1; return result(2); },
  });
  assert.equal(calls, 2);
  assert.equal(out.outcome, "budget-stop");
  assert.equal(out.usd, 11);
});

test("parseLeg reads the leg's own durations, unknown when the result has none", () => {
  assert.equal(parseLeg(result(1)).durationMs, 9000);
  assert.equal(parseLeg(result(1)).durationApiMs, 4000);
  assert.equal(parseLeg('{"type":"result","result":"x"}').durationMs, null);
});

test("legArgs leaves the plugin directory out when the installed plugin is under test", () => {
  const args = legArgs({ prompt: "p", resume: null, pluginDir: null, settings: {}, model: "m", maxBudgetUsd: 5, effort: "high" });
  assert.equal(args.includes("--plugin-dir"), false);
  assert.equal(args[args.indexOf("--effort") + 1], "high");
});

function repo() {
  const dir = makeTempDir("cycle-bench-repo-");
  const git = (...args) => spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  spawnSync("git", ["init", "--quiet", "-b", "topic", dir]);
  writeFileSync(join(dir, "a.txt"), "a\n");
  git("add", "a.txt");
  git("commit", "--quiet", "-m", "chore: base");
  return { dir, sha: git("rev-parse", "HEAD").stdout.trim() };
}

test("cutClone without a spec adds the default branch the driver needs and no remote", () => {
  const { dir, sha } = repo();
  const clone = cutClone({ repoPath: dir, baseSha: sha, parent: makeTempDir("cycle-bench-"), defaultBranch: "main" });
  const git = (...args) => spawnSync("git", ["-C", clone.dir, ...args], { encoding: "utf8" }).stdout.trim();
  assert.equal(git("rev-parse", "main"), sha);
  assert.equal(git("rev-parse", "--abbrev-ref", "HEAD"), "dev");
  assert.equal(git("remote"), "");
});

test("settings: a devcycle run keeps the user's setup but never pushes; a plain run turns both plugins off", () => {
  const plugins = [{ id: "devcycle@devcycle", enabled: true }, { id: "superpowers@market", enabled: true }, { id: "other@market", enabled: true }];
  const full = cycleSettings({ path: "full", plugins });
  assert.equal(full.enabledPlugins, undefined);
  assert.equal(full.pluginConfigs["devcycle@devcycle"].options.gitPolicy, "local-commits-only");
  assert.equal(full.pluginConfigs["devcycle@devcycle"].options.handoffNotification, "off");
  assert.equal(full.pluginConfigs["devcycle@devcycle"].options.executionMode, "unattended");
  assert.deepEqual(cycleSettings({ path: "plain", plugins }).enabledPlugins, { "devcycle@devcycle": false, "superpowers@market": false });
});

const run = (id, path, expectedUsd) => ({ id, path, ticket: "t.md", expectedUsd });

test("validateRuns names each bad field", () => {
  assert.deepEqual(validateRuns({ runs: [run("a1", "full", 30)], repoPath: "/r", baseSha: "95b4bd8b", pluginVersion: "0.41.9" }).errors, []);
  const { errors } = validateRuns({ runs: [run("A 1", "fast", -1)], repoPath: "", baseSha: "x", pluginVersion: "" });
  assert.equal(errors.length, 6);
});

test("runAll starts a run only while its expected cost still fits, and names what it dropped", () => {
  const started = [];
  const outcomes = runAll(
    { runs: [run("a", "full", 30), run("b", "full", 30), run("c", "plain", 5)], budget: 70 },
    { runOne: (r) => { started.push(r.id); return { id: r.id, outcome: "done", usd: 45 }; } },
  );
  assert.deepEqual(started, ["a", "c"]);
  assert.deepEqual(outcomes.map((o) => [o.id, o.outcome]), [["a", "done"], ["b", "dropped"], ["c", "done"]]);
});

test("cli run refuses inside a driven session and without the matching go-ahead", () => {
  const { dir, sha } = repo();
  writeFileSync(join(dir, "t.md"), "fix it\n");
  const manifest = join(dir, "m.json");
  writeFileSync(manifest, JSON.stringify({ repoPath: dir, baseSha: sha, pluginVersion: "0.41.9", runs: [run("a", "plain", 5)] }));
  const cli = (env) => spawnSync(process.execPath, [CLI, "run", "--manifest", manifest, "--pass", "p1", "--budget", "10"], { cwd: dir, encoding: "utf8", env: { ...process.env, DEVCYCLE_DRIVE_TOKEN: "", PLAN_BENCH_STUB_ONLY: "1", ...env } });
  assert.match(cli({ DEVCYCLE_DRIVE_TOKEN: "x" }).stderr, /never starts inside a driven session/);
  const refused = cli({});
  assert.equal(refused.status, 3);
  assert.match(refused.stdout, /go-ahead: [0-9a-f]{12}/);
  assert.equal(existsSync(join(dir, ".devcycle", "cycle-bench", "passes", "p1")), false);
});

test("the command is documented where contributors look", () => {
  assert.match(readFileSync(join(dirname(CLI), "..", "CONTRIBUTING.md"), "utf8"), /^node scripts\/cycle-bench\.mjs .*`overhead --pairs/m);
});

// A fake `claude` for whole runs. CB_LEG names what the session does: `commit` commits a change and
// writes the records a session leaves; `execution` stops at the execution stage without starting a
// driver; `driver-in-leg` starts one and, as a headless session does, stays up until it has ended. A
// `/devcycle:continue` leg finds the cycle done. CB_BREAK=diff leaves the runner unable to write the diff.
const FAKE_CLAUDE = `
const { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const argv = process.argv.slice(2);
// The real CLI takes its prompt from stdin when any arrived, as a Windows .cmd shim sends it.
const piped = (() => { if (!argv.includes("-p")) return ""; try { return readFileSync(0, "utf8"); } catch { return ""; } })();
const args = piped ? [argv[0], piped, ...argv.slice(1)] : argv;
const log = (row) => appendFileSync(process.env.CB_LOG, JSON.stringify(row) + "\\n");
// Posts one span to wherever the session's tracing points, as Claude Code's exporter would.
const sendSpan = (name) => {
  const url = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const body = JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [{ name }] }] }] });
  if (url) spawnSync(process.execPath, ["-e", "fetch(process.argv[1] + '/v1/traces', { method: 'POST', body: process.argv[2] })", url, body]);
};
// What the driver itself starts is only noted: it must reach this fake with the run's settings.
if (process.env.DEVCYCLE_DRIVE_TOKEN) {
  log({ driven: args });
  if (args[0] === "-p" && !process.env.CB_NO_DRIVEN_SPANS) sendSpan("driven");
  process.exit(0);
}
if (args[0] === "--version") { console.log("2.1.358 (Claude Code)"); process.exit(0); }
if (args[0] === "plugin") {
  console.log(JSON.stringify([{ id: "devcycle@devcycle", version: "0.41.9", enabled: true, installPath: process.env.CB_PLUGIN }]));
  process.exit(0);
}
const telemetry = Object.fromEntries(Object.entries(process.env).filter(([key]) => /TELEMETRY|^OTEL_|BETA_TRACING/.test(key)));
// An overhead session: ten Bash calls, and 300 ms more outside the API when it is traced.
if (args[1].startsWith("Run these")) {
  const traced = telemetry.CLAUDE_CODE_ENABLE_TELEMETRY === "1";
  log({ args, traced });
  // The first session of a CB_LIMIT pass ends on a usage limit that resets in half a minute.
  if (process.env.CB_LIMIT && !existsSync(process.env.CB_LOG + ".limited")) {
    writeFileSync(process.env.CB_LOG + ".limited", "");
    console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 30 } }));
    console.log(JSON.stringify({ type: "result", total_cost_usd: 0, result: "usage limit", is_error: true }));
    return;
  }
  sendSpan("overhead");
  for (let i = 0; i < 10; i++)
    console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu" + i, name: "Bash" }] } }));
  console.log(JSON.stringify({ type: "result", session_id: "sid-o", total_cost_usd: 0.01, result: "done", is_error: false, duration_ms: traced ? 9300 : 9000, duration_api_ms: 5000 }));
  return;
}
log({ args, path0: process.env.PATH.split(require("node:path").delimiter)[0], envFile: process.env.CLAUDE_ENV_FILE, telemetry });
const resumed = args.includes("--resume");
// CB_SPANS=none exports nothing; CB_SPANS=unwritable leaves the collector unable to write what it is sent.
if (process.env.CB_SPANS === "unwritable") {
  const spans = join(process.env.DEVCYCLE_RUNS_DIR, "..", "spans.jsonl");
  rmSync(spans);
  mkdirSync(spans);
}
if (process.env.CB_SPANS !== "none") sendSpan("leg");
if (process.env.CB_BREAK === "collector") mkdirSync(join(process.env.DEVCYCLE_RUNS_DIR, "..", "..", "b", "spans.jsonl"), { recursive: true });
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
mkdirSync(".devcycle", { recursive: true });
const answer = (total) => console.log(JSON.stringify({ type: "result", session_id: "sid-1", total_cost_usd: total, result: "ok", is_error: false, duration_ms: 9000, duration_api_ms: 4000 }));
const projectDir = (name) => {
  const dir = join(process.env.CLAUDE_CONFIG_DIR, "projects", name);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const costState = (...totals) => writeFileSync(join(projectDir("-fake"), "sid-1.jsonl"), totals.map((totalCostUSD) => JSON.stringify({ type: "cost-state", sessionId: "sid-1", totalCostUSD }) + "\\n").join(""));
// $8 of Opus output in the session's transcript, under the clone's own project directory, as a running session has it.
const spend = () => writeFileSync(join(projectDir(process.cwd().replace(/[^A-Za-z0-9]/g, "-")), "sid-1.jsonl"), JSON.stringify({ type: "assistant", sessionId: "sid-1", timestamp: new Date().toISOString(), message: { id: "m1", role: "assistant", model: "claude-opus-5-6", usage: { input_tokens: 0, output_tokens: 400000 }, content: [] } }) + "\\n");
const executing = () => writeFileSync(".devcycle/state.md", "- stage: execution\\n- drive: auto model=m effort=high\\n- knobs: drivePlugins=all\\n- handoff: pending 2026-12-26T10:00:00Z\\n");
const asking = () => writeFileSync(".devcycle/state.md", "- stage: scoping\\n- handoff: pending 2026-12-26T10:00:00Z\\n");
const driveHere = () => {
  spawnSync(process.execPath, [join(process.env.CB_PLUGIN, "scripts", "drive-execution.mjs"), "--state", join(process.cwd(), ".devcycle", "state.md"), "--detach"]);
  // By pid, not by the lock file: Windows ends a signalled process without letting it remove the file.
  const { pid } = JSON.parse(readFileSync(".devcycle/drive.lock", "utf8"));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let i = 0; i < ${HANG_MS / 100} && alive(); i++) sleep(100);
  appendFileSync(process.env.CB_LOG, JSON.stringify({ driverEndedDuringLeg: !alive() }) + "\\n");
};
let mode = args[1] === "/devcycle:continue" ? "done" : process.env.CB_LEG;
// The first leg asks a gate; its resume commits and, as the CLI does, reports the session's running total.
if (mode === "ask-then-commit") {
  if (!resumed) { asking(); answer(0.25); return; }
  spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "--allow-empty", "-m", "fix: change"]);
  answer(0.5);
  return;
}
// The first leg spends $4 and asks; its resume dies after it started, with no result.
if (mode === "die-on-resume") {
  if (resumed) { console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "sid-1" })); return; }
  costState(4);
  asking();
  answer(4);
  return;
}
if (mode === "spend-then-drive") {
  if (!resumed) { spend(); executing(); driveHere(); answer(0.25); return; }
  mode = "done";
}
if (mode === "ask-then-drive") {
  const stage = existsSync(".devcycle/state.md") ? readFileSync(".devcycle/state.md", "utf8") : null;
  if (stage === null) { spend(); asking(); answer(0.25); return; }
  if (stage.includes("scoping")) { executing(); driveHere(); answer(0.5); return; }
  mode = "done";
}
if (mode === "done") {
  writeFileSync(".devcycle/state.md", "- stage: done\\n");
} else if (mode === "commit") {
  if (process.env.CB_BREAK === "diff") mkdirSync(join(process.env.DEVCYCLE_RUNS_DIR, "..", "diff.patch"));
  writeFileSync(".devcycle/state.md", "- stage: done\\n- run: 0123456789abcdef\\n- handoff: ready 2026-12-26T10:00:00Z\\n");
  writeFileSync("a.txt", "changed\\n");
  spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-am", "fix: change"]);
  costState(0.5, 1.5);
  const runs = join(process.env.DEVCYCLE_RUNS_DIR, "repo-slug");
  mkdirSync(runs, { recursive: true });
  writeFileSync(join(runs, "0123456789abcdef.jsonl"), JSON.stringify({ kind: "session", sessionHash: createHash("sha256").update("sid-1").digest("hex") }) + "\\n");
} else {
  executing();
  if (mode === "driver-in-leg") driveHere();
}
answer(0.25);
`;

// A fake installed driver: `--detach` leaves a process holding the drive lock, which starts one session
// and one command through whatever `claude` its PATH finds, has one driven session in the run record,
// and costs $100 (CB_DRIVER_USD) until it is stopped, or says it gave up after 20 s. CB_DRIVER=complete ends execution
// for $1 instead. `--stop` is the real driver's own.
const moduleUrl = (relative) => JSON.stringify(pathToFileURL(join(dirname(CLI), relative)).href);
const fakeDriver = () => `
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import agentCli from ${moduleUrl("../workflows/lib/agent-cli.js")};
import { stopDriver } from ${moduleUrl("../src/execute/drive-execution.mjs")};
import { acquireDriveLock, readDriveLockHolder } from ${moduleUrl("../src/execute/drive-lock.mjs")};
const args = process.argv.slice(2);
const state = args[args.indexOf("--state") + 1];
const root = dirname(dirname(state));
const lock = join(root, ".devcycle", "drive.lock");
const log = (row) => appendFileSync(process.env.CB_LOG, JSON.stringify(row) + "\\n");
log({ driver: args, traced: Boolean(process.env.CLAUDE_CODE_ENABLE_TELEMETRY) });
const pause = () => new Promise((done) => setTimeout(done, 50));
if (args.includes("--stop")) {
  process.exit(stopDriver(state));
} else if (args.includes("--detach")) {
  const child = spawn(process.execPath, [process.argv[1], "--run", "--state", state], { detached: true, stdio: "ignore" });
  let exited = false;
  child.once("exit", () => { exited = true; });
  while (!exited && !existsSync(lock)) await pause();
  child.unref();
} else if (args.includes("--run")) {
  const request = join(root, ".devcycle", "drive-stop-request");
  const end = () => {
    log({ stopRequested: existsSync(request) });
    rmSync(request, { force: true });
    rmSync(lock, { force: true });
    process.exit(0);
  };
  process.on("SIGTERM", end);
  const complete = process.env.CB_DRIVER === "complete";
  const runs = join(process.env.DEVCYCLE_RUNS_DIR, "repo-slug");
  mkdirSync(runs, { recursive: true });
  appendFileSync(join(runs, "0123456789abcdef.jsonl"), JSON.stringify({ kind: "drive", sessionHash: "d".repeat(64), costUsd: complete ? 1 : Number(process.env.CB_DRIVER_USD ?? 100) }) + "\\n");
  acquireDriveLock(root, { statePath: state, logPath: join(root, ".devcycle", "drive.log") });
  // The test-runner guard wants a fake's marker beside \`claude\`; only the run's own launcher gets one.
  const first = process.env.PATH.split(delimiter)[0];
  if (basename(first) === "launcher") writeFileSync(join(first, ".devcycle-fake-bin"), "");
  const env = { ...process.env, DEVCYCLE_DRIVE_TOKEN: "t" };
  const own = JSON.stringify({ enabledPlugins: { "other@market": false } });
  for (const command of [["-p", "/devcycle:continue --drive .devcycle/state.md", "--model", "m", "--settings", own], ["plugin", "list", "--json"]]) {
    const spec = agentCli.spawnSpec("claude", command, { env });
    spawnSync(spec.file, spec.args, { env, stdio: "ignore", windowsHide: true, ...spec.options });
  }
  if (complete) {
    writeFileSync(state, readFileSync(state, "utf8").replace("stage: execution", "stage: branch-review"));
    setTimeout(end, 300);
  } else {
    // Windows has no signal a --stop can send, so the request on disk is the stop.
    setInterval(() => { if (existsSync(request)) end(); }, 50);
    setTimeout(() => { log({ driverGaveUp: true }); end(); }, ${HANG_MS});
  }
} else {
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  while (alive(readDriveLockHolder(root)?.pid ?? -1)) await pause();
}
`;

// The fake `claude` and installed driver, and the environment that leads to them.
function fakes(extraEnv) {
  const plugin = makeTempDir("cycle-bench-plugin-");
  writeInto(plugin, "scripts/drive-execution.mjs", fakeDriver());
  const log = join(makeTempDir("cycle-bench-log-"), "calls.jsonl");
  const fakeBin = makeFakeBin("claude", FAKE_CLAUDE);
  const bin = join(fakeBin, "claude");
  // The fake is first on PATH too, so nothing here can reach a real `claude` by name.
  const env = {
    ...process.env, DEVCYCLE_DRIVE_TOKEN: "", PLAN_BENCH_STUB_ONLY: "1", DEVCYCLE_DRIVE_POLL_MS: "100",
    CB_LOG: log, CB_PLUGIN: plugin, CLAUDE_CONFIG_DIR: makeTempDir("cycle-bench-config-"),
    PATH: [fakeBin, process.env.PATH].join(delimiter), ...extraEnv,
  };
  return { bin, env, calls: () => (existsSync(log) ? jsonLines(log) : []) };
}

const jsonLines = (file) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

// One run through the CLI: estimate for the token, then run with it, both against the fakes.
function benchRun({ path = "plain", leg = "commit", budget = "10", pluginVersion = "0.41.9", pass = "p1", more: moreRuns = [], extraEnv = {} } = {}) {
  const { dir, sha } = repo();
  writeFileSync(join(dir, "t.md"), "Change a.txt\n");
  const manifest = join(dir, "m.json");
  writeFileSync(manifest, JSON.stringify({ repoPath: dir, baseSha: sha, pluginVersion, runs: [run("a", path, 5), ...moreRuns] }));
  const { bin, env, calls } = fakes({ CB_LEG: leg, ...extraEnv });
  const cli = (sub, ...more) => spawnSync(process.execPath, [CLI, sub, "--manifest", manifest, "--pass", pass, "--budget", budget, ...more], { cwd: dir, encoding: "utf8", env, timeout: 120_000 });
  const token = /^go-ahead: ([0-9a-f]{12})$/m.exec(cli("estimate").stdout)?.[1];
  const r = cli("run", "--go-ahead", token, "--claude", bin);
  const out = join(dir, ".devcycle", "cycle-bench", "passes", pass, "a");
  return { r, out, calls: calls(), outcome: () => JSON.parse(readFileSync(join(out, "outcome.json"), "utf8")), rerun: () => cli("run", "--go-ahead", token, "--claude", bin) };
}

test("cli run takes a plain ticket to its commit and keeps what the run left", () => {
  const { r, out, calls, outcome, rerun } = benchRun();
  assert.equal(r.status, 0, r.stderr);
  const o = outcome();
  assert.deepEqual(
    [o.outcome, o.usd, o.usdSource, o.legsUsd, o.driverUsd, o.driverStartedBy, o.pluginVersion, o.claudeCodeVersion],
    ["done", 1.5, "cost-state", 0.25, 0, null, "0.41.9", "2.1.358"],
  );
  assert.deepEqual([o.legs[0].durationMs, o.legs[0].durationApiMs, o.legs[0].verdict, o.effort], [9000, 4000, "end:done", null]);
  assert.match(o.model, /^claude-/);
  for (const key of ["startedAt", "endedAt"]) assert.match(o[key], /^\d{4}-\d{2}-\d{2}T/);
  for (const key of ["loadBefore", "loadAfter"]) assert.equal(o[key] === null, process.platform === "win32", key);
  for (const f of ["leg-1.jsonl", "state.md", "corpus/-fake/sid-1.jsonl", "diff.patch"]) assert.ok(existsSync(join(out, f)), f);
  assert.ok(readdirSync(join(out, "runs")).length, "the run record is kept");
  assert.match(readFileSync(join(out, "diff.patch"), "utf8"), /^\+changed$/m);
  const prompt = calls[0].args[1];
  assert.match(prompt, /^Change a\.txt\n[\s\S]*skip the planning pipeline[\s\S]*CONTRIBUTING\.md § Before opening a PR[\s\S]*commit/);
  assert.equal(calls[0].args.includes("--plugin-dir"), false);
  assert.match(r.stdout, /^a plain: done, \$1\.50/m);
  assert.equal(o.driverThroughLauncher, null);
  assert.doesNotMatch(r.stdout, /--stop/);
  const again = rerun();
  assert.equal(again.status, 2);
  assert.match(again.stderr, /already holds a run/);
});

test("cli run starts a devcycle run with the cycle command and says when a session left no cost record", () => {
  const { r, calls, outcome } = benchRun({ path: "full", leg: "execution", budget: "10" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(calls[0].args[1], /^\/devcycle:cycle Change a\.txt/);
  assert.equal(outcome().usdSource, "legs-and-driver");
  assert.match(r.stdout, /no cost-state record/);
});

test("a driver that no session started is started once by the runner and stopped at the pass budget", () => {
  const { r, calls, outcome } = benchRun({ path: "full", leg: "execution", budget: "10" });
  assert.equal(r.status, 0, r.stderr);
  const starts = calls.filter((c) => c.driver?.includes("--detach"));
  assert.equal(starts.length, 1);
  assert.equal(starts[0].traced, false, "only the launcher traces a driven session, together with its --settings");
  assert.deepEqual(starts[0].driver.slice(2, 5), ["--detach", "--plugins", "all"]);
  assert.equal(calls.some((c) => c.driverGaveUp), false, "the runner stopped the driver");
  assert.ok(calls.some((c) => c.driver?.includes("--stop")), "stopped with the driver's own --stop, not a bare signal");
  assert.deepEqual(calls.filter((c) => "stopRequested" in c), [{ stopRequested: true }]);
  assert.match(r.stdout, /interrupting this runner.*--stop --state ".*state\.md"/);
  const o = outcome();
  assert.deepEqual([o.outcome, o.driverStartedBy, o.driverUsd, o.legsUsd, o.usd], ["budget-stop", "runner", 100, 0.25, 100.25]);
});

test("a driver that runs while its session is still up is stopped at the pass budget", () => {
  const { r, calls, outcome } = benchRun({ path: "full", leg: "driver-in-leg", budget: "10" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(calls.filter((c) => "driverEndedDuringLeg" in c), [{ driverEndedDuringLeg: true }]);
  assert.equal(calls.some((c) => c.driverGaveUp), false, "the runner signalled the driver");
  assert.deepEqual([outcome().outcome, outcome().driverStartedBy], ["budget-stop", "session"]);
});

test("a leg's own spend counts against the pass budget while its driver runs", () => {
  const { calls } = benchRun({ path: "full", leg: "spend-then-drive", extraEnv: { CB_DRIVER_USD: "5" } });
  assert.deepEqual(calls.filter((c) => "driverEndedDuringLeg" in c), [{ driverEndedDuringLeg: true }]);
  assert.equal(calls.some((c) => c.driverGaveUp), false, "the runner stopped the driver");
  assert.ok(calls.some((c) => c.driver?.includes("--stop")));
});

test("spend an earlier leg made is not counted again while a later leg's driver runs", () => {
  const { calls } = benchRun({ path: "full", leg: "ask-then-drive", budget: "9", extraEnv: { CB_DRIVER: "complete" } });
  assert.ok(calls.some((c) => c.driver?.includes("--detach")));
  assert.equal(calls.some((c) => c.driver?.includes("--stop")), false);
});

test("a resumed leg is counted for its own spend, not the session's running total again", () => {
  const o = benchRun({ leg: "ask-then-commit" }).outcome();
  assert.deepEqual([o.outcome, o.legsUsd, o.legs.map((l) => l.costUsd)], ["done", 0.5, [0.25, 0.25]]);
});

test("a leg that dies on resume stays charged, whatever an earlier leg's cost record says", () => {
  const { r, outcome } = benchRun({ leg: "die-on-resume", more: [run("b", "plain", 5)] });
  const o = outcome();
  assert.deepEqual([o.usd, o.usdSource, o.legsUsd], [10, "legs-and-driver", 10]);
  assert.match(r.stdout, /^b plain: dropped/m, "the charge leaves nothing for the next run");
  assert.match(r.stdout, /^a plain: error.*a leg never reported its cost and was charged its spend cap/m);
});

const settingsOf = (args) => JSON.parse(args[args.indexOf("--settings") + 1]);

test("the driver's own sessions start the real claude with the legs' plugin options", () => {
  const { calls, outcome } = benchRun({ path: "full", leg: "execution" });
  const [session, list] = calls.filter((c) => c.driven).map((c) => c.driven);
  const { env: legTracing, ...legSettings } = settingsOf(calls[0].args);
  const { env: drivenTracing, ...drivenSettings } = settingsOf(session);
  assert.deepEqual(drivenSettings, { ...legSettings, enabledPlugins: { "other@market": false } });
  assert.equal(drivenTracing?.BETA_TRACING_ENDPOINT, `${legTracing?.BETA_TRACING_ENDPOINT}/driven`);
  assert.equal(session.filter((a) => a === "--settings").length, 1);
  assert.deepEqual(list, ["plugin", "list", "--json"], "only a session takes --settings");
  assert.equal(outcome().driverThroughLauncher, true);
});

test("a leg's session finds the launcher first on PATH, also after a shell profile reordered it", { skip: process.platform === "win32" }, () => {
  const earlier = join(makeTempDir("cycle-bench-env-"), "env.sh");
  writeFileSync(earlier, "CB_MARK=kept\n");
  const { out, calls } = benchRun({ extraEnv: { CLAUDE_ENV_FILE: earlier } });
  assert.equal(calls[0].path0, join(out, "launcher"));
  const sourced = spawnSync("sh", ["-c", 'PATH=/usr/bin:/bin; . "$1"; command -v claude; echo "$CB_MARK"', "sh", calls[0].envFile], { encoding: "utf8" });
  assert.deepEqual(sourced.stdout.trim().split("\n"), [join(out, "launcher", "claude"), "kept"]);
});

// The driver stops a session by signalling its process group, which the launcher shares with `claude`. Resolves once
// `body`, run as `claude` behind the launcher, has printed its first line.
async function launched(body, env = {}) {
  const dir = makeTempDir("cycle-bench-launch-");
  const config = join(dir, "launch.json");
  writeFileSync(config, JSON.stringify({ real: join(makeFakeBin("claude", body), "claude"), settings: {}, log: join(dir, "calls.jsonl") }));
  const launcher = spawn(process.execPath, [CLI, "launch", config, "-p", "x"], { detached: true, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, ...env } });
  await once(launcher.stdout, "data");
  return launcher;
}

const STOPS = ["SIGINT", "SIGTERM", "SIGHUP"];
// Each fake gives up by itself, so a failing test leaves nothing behind.
const SLOW_TO_STOP = `
for (const signal of ${JSON.stringify(STOPS)})
  process.on(signal, () => setTimeout(() => { require("node:fs").writeFileSync(process.env.CB_FINISHED, signal); process.exit(0); }, 500));
setTimeout(() => process.exit(3), 20_000);
console.log("ready");
`;
const ENDED_BY_THE_SIGNAL = `
setTimeout(() => process.exit(3), 20_000);
console.log("ready");
`;
const signals = { skip: process.platform === "win32", timeout: 60_000 };

test("a stop to the launcher's group leaves claude the time to shut down", signals, async () => {
  for (const signal of STOPS) {
    const finished = join(makeTempDir("cycle-bench-stop-"), "finished");
    const launcher = await launched(SLOW_TO_STOP, { CB_FINISHED: finished });
    const exited = once(launcher, "exit");
    process.kill(-launcher.pid, signal);
    const [code] = await exited;
    assert.ok(existsSync(finished), `${signal}: the launcher left before claude had finished`);
    assert.equal(code, 0, signal);
  }
});

test("a claude that a signal ends takes the launcher the same way", signals, async () => {
  for (const signal of STOPS) {
    const launcher = await launched(ENDED_BY_THE_SIGNAL);
    const exited = once(launcher, "exit");
    process.kill(-launcher.pid, signal);
    assert.deepEqual(await exited, [null, signal], signal);
  }
});

test("after a driver the runner started, a fresh /devcycle:continue leg takes over", () => {
  const { calls, outcome } = benchRun({ path: "full", leg: "execution", extraEnv: { CB_DRIVER: "complete" } });
  const legs = calls.filter((c) => c.args).map((c) => c.args);
  assert.equal(legs[1]?.[1], "/devcycle:continue");
  assert.equal(legs[1].includes("--resume"), false);
  assert.deepEqual([outcome().outcome, outcome().legs.map((l) => l.verdict)], ["done", ["next", "end:done"]]);
});

test("a run whose files cannot be kept still reports what its legs did", () => {
  const { r, outcome } = benchRun({ extraEnv: { CB_BREAK: "diff" } });
  assert.equal(r.status, 0, r.stderr);
  const o = outcome();
  assert.deepEqual([o.outcome, o.usd, o.usdSource, o.legsUsd, o.legs.length, o.legs[0]?.durationMs], ["done", 0.25, "legs-and-driver", 0.25, 1, 9000]);
  assert.match(o.error, /diff\.patch/);
});

test("cli run refuses another installed plugin version, before any session starts", () => {
  const { r, calls } = benchRun({ pluginVersion: "0.1.0" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /installed devcycle is 0\.41\.9, the manifest wants 0\.1\.0/);
  assert.deepEqual(calls, []);
});

const spanNames = (runDir) => jsonLines(join(runDir, "spans.jsonl")).map((s) => s.name);

test("every leg is traced to its run's collector, whatever telemetry the caller had set", async () => {
  const { r, out, calls, outcome } = benchRun({ extraEnv: { OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://example.invalid", OTEL_LOG_USER_PROMPTS: "1" } });
  assert.equal(r.status, 0, r.stderr);
  const { telemetry } = calls[0];
  assert.match(telemetry.OTEL_EXPORTER_OTLP_ENDPOINT ?? "", /^http:\/\/127\.0\.0\.1:\d+$/);
  const endpoint = telemetry.OTEL_EXPORTER_OTLP_ENDPOINT;
  assert.deepEqual([telemetry.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, telemetry.OTEL_LOG_USER_PROMPTS], [`${endpoint}/v1/traces`, "0"]);
  assert.equal(telemetry.ENABLE_BETA_TRACING_DETAILED, "1");
  // A settings file's env overrides the inherited one, and --settings outranks the user's and the clone's files.
  const { env } = settingsOf(calls[0].args);
  assert.deepEqual(
    [env?.OTEL_EXPORTER_OTLP_ENDPOINT, env?.BETA_TRACING_ENDPOINT, env?.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, env?.ENABLE_BETA_TRACING_DETAILED],
    [endpoint, endpoint, `${endpoint}/v1/traces`, "1"],
  );
  assert.deepEqual(["USER_PROMPTS", "ASSISTANT_RESPONSES", "TOOL_DETAILS", "TOOL_CONTENT", "RAW_API_BODIES"].map((what) => env?.[`OTEL_LOG_${what}`]), ["0", "0", "0", "0", "0"]);
  assert.deepEqual(spanNames(out), ["leg"]);
  const { legTraced, driverTraced, spanWriteError } = outcome();
  assert.deepEqual([legTraced, driverTraced, spanWriteError], [true, null, null]);
  // The collector is gone with the run.
  await assert.rejects(fetch(`${telemetry.OTEL_EXPORTER_OTLP_ENDPOINT}/v1/traces`, { method: "POST", body: "{}" }));
});

test("a driver's sessions are traced through the launcher, and the run says whether their spans arrived", () => {
  const traced = benchRun({ path: "full", leg: "execution" });
  assert.ok(spanNames(traced.out).includes("driven"), "the driven session's span is kept");
  assert.equal(traced.outcome().driverTraced, true);
  const silent = benchRun({ path: "full", leg: "execution", extraEnv: { CB_NO_DRIVEN_SPANS: "1" } });
  assert.equal(silent.outcome().driverTraced, false);
});

test("a run whose spans were lost says so", () => {
  const silent = benchRun({ extraEnv: { CB_SPANS: "none" } });
  assert.equal(silent.outcome().legTraced, false);
  assert.match(silent.r.stdout, /no spans arrived from a leg session/);
  const unwritable = benchRun({ extraEnv: { CB_SPANS: "unwritable" } });
  assert.match(unwritable.r.stdout, /the span collector could not write every span: /);
  assert.ok(unwritable.outcome().spanWriteError);
});

test("a span collector that cannot start stops the pass before that run spends anything", () => {
  const { r, out, calls } = benchRun({ budget: "20", more: [run("b", "plain", 5)], extraEnv: { CB_BREAK: "collector" } });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /span collector did not start/);
  assert.equal(calls.filter((c) => c.args).length, 1, "only the first run started a session");
  assert.equal(existsSync(join(out, "..", "b", "outcome.json")), false);
});

// One overhead pass through the CLI: the first call shows the token, the second spends against the fake.
function overheadPass({ pairs = "2", budget = "5", extraEnv = {} } = {}) {
  const { dir } = repo();
  const { bin, env, calls } = fakes(extraEnv);
  const cli = (...more) => spawnSync(process.execPath, [CLI, "overhead", "--pairs", pairs, "--pass", "o1", "--budget", budget, ...more], { cwd: dir, encoding: "utf8", env, timeout: 120_000 });
  const token = /^go-ahead: ([0-9a-f]{12})$/m.exec(cli().stdout)?.[1];
  const r = cli("--go-ahead", token, "--claude", bin);
  return { r, out: join(dir, ".devcycle", "cycle-bench", "passes", "o1"), calls: calls(), cli };
}

test("overhead runs each pair with tracing off and on in alternating order and prints the extra time per call", () => {
  const { r, out, calls } = overheadPass();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(calls.map((c) => c.traced), [false, true, true, false]);
  for (const { args, traced } of calls) {
    assert.equal(args[args.indexOf("--model") + 1], "claude-haiku-5-5");
    assert.equal(settingsOf(args).env?.BETA_TRACING_ENDPOINT !== undefined, traced, "a traced session is pinned by its --settings");
  }
  const o = JSON.parse(readFileSync(join(out, "overhead.json"), "utf8"));
  assert.deepEqual([o.perCallMs, o.pairs, o.usd, o.measured.map((p) => p.calls)], [30, 2, 0.04, [10, 10]]);
  assert.deepEqual(spanNames(out), ["overhead", "overhead"]);
  assert.match(r.stdout, /30\.0 ms per tool call .*2 of 2 pairs/);
});

test("overhead says how long it waits on a usage limit", () => {
  const preload = join(makeTempDir("cycle-bench-preload-"), "skip-limit-wait.mjs");
  // A limit's wait is a minute at least, so this runner returns from such a wait at once.
  writeFileSync(preload, `const wait = Atomics.wait;\nAtomics.wait = (a, i, v, ms) => (ms >= 60_000 ? "timed-out" : wait(a, i, v, ms));\n`);
  const { r } = overheadPass({ pairs: "1", extraEnv: { CB_LIMIT: "1", NODE_OPTIONS: `--import=${pathToFileURL(preload)}` } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /overhead hit a usage limit; waiting 2 min for its reset/);
});

test("overhead keeps run's spend rules: no pair past the budget, and none inside a driven session", () => {
  const { r, out, calls } = overheadPass({ budget: "0.1" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(calls, []);
  assert.equal(JSON.parse(readFileSync(join(out, "overhead.json"), "utf8")).perCallMs, null);
  assert.match(r.stdout, /unknown.*0 of 2 pairs/);
  const driven = overheadPass({ extraEnv: { DEVCYCLE_DRIVE_TOKEN: "x" } });
  assert.match(driven.r.stderr, /never starts inside a driven session/);
  assert.deepEqual(driven.calls, []);
});
