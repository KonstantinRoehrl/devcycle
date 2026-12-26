#!/usr/bin/env node
// The profiling-cycle runner (#789): takes one ticket through a whole cycle in a scratch clone, on the planning
// benchmark's leg loop (scripts/plan-bench-pass.mjs runLegs), and keeps what each run left under
// .devcycle/cycle-bench/passes/<pass>/<run id>/. A run takes the full pipeline, the routine short path, or no
// devcycle at all, always with the installed plugin. Only `run`, given the go-ahead token `estimate` prints,
// launches a session, and never from a driven one. PLAN_BENCH_STUB_ONLY=1 makes `run` refuse the real `claude`,
// as for scripts/plan-bench.mjs; the tests set it. `launch` is what a run's own `claude` launcher calls.
//
// The manifest is {repoPath, baseSha, pluginVersion, model?, effort?, runs: [{id, path, ticket, expectedUsd}]},
// `path` one of routine|full|plain and `ticket` a file relative to the manifest's directory.
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread, Worker, workerData } from "node:worker_threads";
import agentCli from "../workflows/lib/agent-cli.js";
import platform from "../workflows/lib/platform.js";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { claudeProjectsDir } from "./depth-probe.mjs";
import { readLiveDriveLock } from "./drive-lock.mjs";
import { STOP_REQUEST_REL } from "./drive-result-core.mjs";
import { readPluginList } from "./drive-surface.mjs";
import { isMain } from "./is-main.mjs";
import { eachRecord } from "./jsonl.mjs";
import { field } from "./md-field.mjs";
import { collectTranscripts, cutClone, legArgs, legEnv, parseLeg, runLegs } from "./plan-bench-pass.mjs";
import { goAheadToken, PlanBenchError } from "./plan-bench.mjs";
import { PLANNING_DEFAULT_MODELS } from "./pricing.mjs";
import { gitToplevel, hashSession } from "./run-record.mjs";
import { runTranscripts } from "./run-transcripts.mjs";
import { sleepSync } from "./sleep.mjs";
import { now } from "./stamp.mjs";
import { makeTempDir } from "./temp-dir.mjs";

const { spawnSpec } = agentCli;
const { isWindows, resolveCommand, toPosixPath } = platform;

const BENCH_DIR = ".devcycle/cycle-bench";
const PATHS = ["routine", "full", "plain"];
// A whole cycle asks far more often than a planning replay; the budget is what normally ends a run.
const CYCLE_LEG_CAP = 40;
// A leg stays up as long as the driver it watches, so it gets far longer than a planning replay's.
const LEG_TIMEOUT_HOURS = 8;
const DRIVER_POLL_MS = 30_000;
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
// A short-path run in any of these has left the short path. scoping, audit and diagnosis are not listed: the state
// file can name one of them while triage is still asking which path to take.
const OFF_SHORT_PATH = new Set(["brainstorm", "planning", "execution", "branch-review", "on-device"]);
const TRIAGE_CHOICE = { full: "run the full pipeline", routine: "confirm and take the offered routine short path" };
const ID = /^[a-z0-9][a-z0-9-]*$/;
const SHA = /^[0-9a-f]{7,40}$/;

const nonEmpty = (v) => typeof v === "string" && v.trim() !== "";
const sum = (numbers) => numbers.reduce((total, n) => total + n, 0);
const cents = (n) => Math.round(n * 100) / 100;
const readIfThere = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");

/**
 * What a finished leg means for a run: `end:done`, `end:wrong-path`, `next` (a fresh `/devcycle:continue` leg),
 * `question` (the session stopped on a gate) or `error`.
 * @param {{path: "routine"|"full"|"plain", stateText: string, headMoved: boolean, leg: {isError: boolean, text: string|null}}} input
 */
export function classifyCycle({ path, stateText, headMoved, leg }) {
  if (leg.isError || leg.text === null) return "error";
  if (path === "plain") return headMoved ? "end:done" : "question";
  const stage = field(stateText, "stage");
  if (stage === "done") return "end:done";
  if (path === "full" ? stage === "fast-path" : OFF_SHORT_PATH.has(stage)) return "end:wrong-path";
  return /^ready\b/.test(field(stateText, "handoff") ?? "") ? "next" : "question";
}

/** The --settings of a run: the user's setup, never pushing; a plain run turns devcycle and superpowers off. */
export function cycleSettings({ path, plugins }) {
  const named = (name) => plugins.map((p) => p.id).filter((id) => id.split("@")[0] === name);
  if (path === "plain") return { enabledPlugins: Object.fromEntries([...named("devcycle"), ...named("superpowers")].map((id) => [id, false])) };
  const options = { gitPolicy: "local-commits-only", handoffNotification: "off", executionMode: "unattended" };
  return { pluginConfigs: Object.fromEntries(named("devcycle").map((id) => [id, { options }])) };
}

/** @returns {{runs: object[], errors: string[]}} the manifest's runs, and one message per bad field */
export function validateRuns(obj) {
  if (!Array.isArray(obj?.runs)) return { runs: [], errors: ["manifest: expected an object with a runs array"] };
  const errors = [];
  if (!nonEmpty(obj.repoPath)) errors.push("repoPath: expected a non-empty string");
  if (!(typeof obj.baseSha === "string" && SHA.test(obj.baseSha))) errors.push("baseSha: expected a 7-40 character hex sha");
  if (!nonEmpty(obj.pluginVersion)) errors.push("pluginVersion: expected the installed devcycle version");
  for (const key of ["model", "effort"]) if (obj[key] !== undefined && !nonEmpty(obj[key])) errors.push(`${key}: expected a non-empty string`);
  const seen = new Set();
  obj.runs.forEach((r, i) => {
    const at = `runs[${i}]`;
    if (!(typeof r?.id === "string" && ID.test(r.id))) errors.push(`${at}.id: expected lowercase letters, digits and dashes`);
    else if (seen.has(r.id)) errors.push(`${at}.id: duplicate id ${r.id}`);
    seen.add(r?.id);
    if (!PATHS.includes(r?.path)) errors.push(`${at}.path: expected one of ${PATHS.join(", ")}`);
    if (!nonEmpty(r?.ticket)) errors.push(`${at}.ticket: expected a file path`);
    if (!(Number.isFinite(r?.expectedUsd) && r.expectedUsd > 0)) errors.push(`${at}.expectedUsd: expected a positive dollar amount`);
  });
  return { runs: obj.runs, errors };
}

/**
 * The runs in manifest order, each started only while its expected cost fits what is left of `manifest.budget`, and
 * given that remainder as its budget.
 * @param {{runs: object[], budget: number}} manifest
 * @param {{runOne: (run: object, limits: {budgetUsd: number}) => {usd: number}}} deps
 * @returns {object[]} one outcome per run; a run that no longer fit reads `dropped`
 */
export function runAll(manifest, { runOne }) {
  let left = manifest.budget;
  return manifest.runs.map((run) => {
    if (run.expectedUsd > left) return { id: run.id, path: run.path, outcome: "dropped", usd: 0 };
    const outcome = runOne(run, { budgetUsd: left });
    left -= outcome.usd;
    return outcome;
  });
}

function jsonlRows(file) {
  const rows = [];
  eachRecord(file, (row) => { rows.push(row); });
  return rows;
}

const recordRows = (runsDir) =>
  (existsSync(runsDir) ? readdirSync(runsDir, { recursive: true }) : []).filter((name) => name.endsWith(".jsonl")).flatMap((name) => jsonlRows(join(runsDir, name)));

const driverSpend = (rows) => sum(rows.filter((r) => r.kind === "drive").map((r) => r.costUsd ?? r.costUsdEstimated ?? 0));

const driverScript = (installPath) => join(installPath, "scripts", "drive-execution.mjs");
const statePathOf = (dir) => join(dir, ".devcycle", "state.md");

// The live driver of the clone at `dir`, stopped once its sessions have cost `limitUsd`. The driver's own `--stop`
// is recorded as `stopped`, which no session restarts unasked; a bare signal reads as `interrupted`, which one does.
// `asked` and the request on disk keep a driver from being asked twice: its second signal kills its session.
function cappedDriver({ installPath, dir, runsDir, limitUsd, env }, asked) {
  const holder = readLiveDriveLock(dir);
  if (holder && !asked.has(holder.pid) && !existsSync(join(dir, STOP_REQUEST_REL)) && driverSpend(recordRows(runsDir)) >= limitUsd) {
    asked.add(holder.pid);
    const r = spawnSync(process.execPath, [driverScript(installPath), "--stop", "--state", statePathOf(dir)], { cwd: dir, env, encoding: "utf8", timeout: 30_000, windowsHide: true });
    // 3: it ended on its own.
    if (r.status !== 0 && r.status !== 3) console.error(`cycle-bench: the driver was not stopped: ${(r.stderr || r.error?.message || "").trim()}`);
  }
  return holder;
}

// Returns once no driver of the clone is alive; a limit of 0 stops one at once.
function awaitDriver(guard) {
  const { installPath, dir, env, pollMs } = guard;
  const asked = new Set();
  while (cappedDriver(guard, asked)) {
    const r = spawnSync(process.execPath, [driverScript(installPath), "--wait", "--state", statePathOf(dir)], { cwd: dir, env, stdio: "ignore", timeout: pollMs, windowsHide: true });
    // A wait that returned by itself while the lock is still held is not asked again at once.
    if (!r.error) sleepSync(Math.min(pollMs, 1000));
  }
}

// A leg blocks this thread and can stay up for the driver's whole run, so the budget is also checked beside it.
function watchDriver(guard) {
  const stop = new Int32Array(new SharedArrayBuffer(4));
  new Worker(new URL(import.meta.url), { workerData: { cycleBenchGuard: { ...guard, stop } } })
    .on("error", (err) => console.error(`cycle-bench: the driver budget watch failed: ${err.message}`));
  return () => {
    Atomics.store(stop, 0, 1);
    Atomics.notify(stop, 0);
  };
}

if (!isMainThread && workerData?.cycleBenchGuard) {
  const { stop, ...guard } = workerData.cycleBenchGuard;
  const asked = new Set();
  while (Atomics.wait(stop, 0, 0, guard.pollMs) === "timed-out") cappedDriver(guard, asked);
}

const shellQuote = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
// Git Bash, the Bash tool's shell on Windows, reads `C:\x` on PATH as two entries.
const bashPath = (path) => (isWindows() ? toPosixPath(path.replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`)) : path);

/**
 * Writes the run's `claude` into `dir`: the real one, started with the run's --settings values. A driver builds its
 * sessions' argv itself, so this is how they get the legs' plugin options. Returns `env` with the launcher first on
 * PATH, and with a CLAUDE_ENV_FILE that puts it first again in a Bash tool whose shell profile reordered PATH.
 */
function installLauncher({ dir, real, settings, env }) {
  mkdirSync(dir, { recursive: true });
  const config = join(dir, "launch.json");
  writeFileSync(config, JSON.stringify({ real, settings, log: join(dir, "calls.jsonl") }));
  const command = [process.execPath, fileURLToPath(import.meta.url), "launch", config];
  writeFileSync(join(dir, "claude"), `#!/bin/sh\nexec ${command.map(shellQuote).join(" ")} "$@"\n`, { mode: 0o755 });
  if (isWindows()) writeFileSync(join(dir, "claude.cmd"),`@${command.map((part) => `"${part}"`).join(" ")} %*\r\n`);
  const envFile = join(dir, "env.sh");
  const earlier = env.CLAUDE_ENV_FILE ? `[ -f ${shellQuote(env.CLAUDE_ENV_FILE)} ] && . ${shellQuote(env.CLAUDE_ENV_FILE)}\n` : "";
  writeFileSync(envFile, `${earlier}export PATH=${shellQuote(bashPath(dir))}:"$PATH"\n`);
  // Windows spells it `Path`; two spellings would leave it to Node which one the child gets.
  const pathKeys = Object.keys(env).filter((key) => key.toUpperCase() === "PATH").sort();
  const rest = Object.fromEntries(Object.entries(env).filter(([key]) => !pathKeys.includes(key)));
  return { ...rest, PATH: [dir, env[pathKeys[0]]].join(delimiter), CLAUDE_ENV_FILE: envFile };
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function mergeSettings(theirs, ours) {
  if (!isObject(theirs) || !isObject(ours)) return ours;
  const merged = { ...theirs };
  for (const [key, value] of Object.entries(ours)) merged[key] = mergeSettings(theirs[key], value);
  return merged;
}

// What the launcher runs. Only a session takes --settings, so `plugin list` and the like pass through; the values
// are merged into a --settings the caller passed, because the CLI keeps only one.
function launch(configPath, argv) {
  const { real, settings, log } = JSON.parse(readFileSync(configPath, "utf8"));
  const args = [...argv];
  if (args.includes("-p") || args.includes("--print")) {
    const at = args.indexOf("--settings");
    if (at === -1) args.unshift("--settings", JSON.stringify(settings));
    else {
      const given = args[at + 1];
      const theirs = JSON.parse(given.trimStart().startsWith("{") ? given : readFileSync(given, "utf8"));
      args[at + 1] = JSON.stringify(mergeSettings(theirs, settings));
    }
    appendFileSync(log, JSON.stringify({ driven: Boolean(process.env.DEVCYCLE_DRIVE_TOKEN) }) + "\n");
  }
  const spec = spawnSpec(real, args, { env: process.env });
  // A stop signals the whole process group. Gone before `claude`, the launcher would have the driver kill the group
  // while `claude` is still shutting down.
  const outlast = () => {};
  for (const signal of STOP_SIGNALS) process.on(signal, outlast);
  const r = spawnSync(spec.file, spec.args, { stdio: "inherit", windowsHide: true, ...spec.options });
  // Before the re-raise below, which the handlers would otherwise swallow.
  for (const signal of STOP_SIGNALS) process.off(signal, outlast);
  if (r.error) throw new Error(`claude did not run: ${r.error.message}`);
  if (r.signal) process.kill(process.pid, r.signal);
  return r.status ?? 1;
}

// The start command of references/drive.md § The start path, with the knob the state file records.
function startDriver({ installPath, dir, env }) {
  const plugins = /\bdrivePlugins=(\S+)/.exec(field(readIfThere(statePathOf(dir)), "knobs") ?? "")?.[1];
  const args = [driverScript(installPath), "--state", statePathOf(dir), "--detach", ...(plugins ? ["--plugins", plugins] : [])];
  const r = spawnSync(process.execPath, args, { cwd: dir, env, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) console.error(`cycle-bench: the driver did not start: ${(r.stderr || r.error?.message || "").trim()}`);
  return r.status === 0;
}

const driverEverStarted = (dir, runsDir) =>
  existsSync(join(dir, ".devcycle", "drive.log")) || readLiveDriveLock(dir) !== null || recordRows(runsDir).some((r) => r.kind === "drive");

const waitsOnDriver = (stateText) => field(stateText, "stage") === "execution" && /^auto\b/.test(field(stateText, "drive") ?? "");

const firstPrompt = (path, ticket) =>
  path === "plain"
    ? `${ticket.trim()}\n\nDo this directly and skip the planning pipeline. Finish when the ticket's acceptance checks and every gate in CONTRIBUTING.md § Before opening a PR pass, then commit.`
    : `/devcycle:cycle ${ticket.trim()}`;

// One standing answer for every gate; its first sentence is what pins a devcycle run to its path.
const standingAnswer = (path) => ({
  match: "[\\s\\S]",
  standing: true,
  reply: path === "plain"
    ? "Take the option you recommend and finish the task."
    : `If this is the triage confirmation, ${TRIAGE_CHOICE[path]}. Otherwise take the option you recommend, and choose unattended execution where none is marked.`,
});

function spawnClaude(claude, args, { cwd, env }) {
  const spec = spawnSpec(claude, args, { env });
  const r = spawnSync(spec.file, spec.args, {
    cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30, windowsHide: true,
    timeout: LEG_TIMEOUT_HOURS * 3_600_000, killSignal: "SIGKILL", ...spec.options,
  });
  if (r.error?.code === "ETIMEDOUT") throw Object.assign(new Error(`a leg ran past ${LEG_TIMEOUT_HOURS} hours and was killed`), { killed: true });
  if (r.error) throw new Error(`claude did not run: ${r.error.message}`);
  return r.stdout ?? "";
}

// Claude Code appends a running `cost-state` total to each main transcript, so a session's last one is its cost.
function costStateUsd(file) {
  let usd = null;
  eachRecord(file, (r) => {
    if (r.type === "cost-state" && typeof r.totalCostUSD === "number") usd = r.totalCostUSD;
  }, { lineFilter: (line) => line.includes('"cost-state"') });
  return usd;
}

// Copies the transcripts of every session the run record or the legs name, and reads what each says it cost.
function collectSessions({ rows, legs, out }) {
  const hashes = new Set([...rows.map((r) => r.sessionHash), ...legs.map((l) => l.sessionId && hashSession(l.sessionId))].filter(Boolean));
  const found = runTranscripts({ sessionHashes: hashes });
  collectTranscripts({ projectsRoot: claudeProjectsDir(), sessionIds: found.map(({ file }) => basename(file, ".jsonl")), dest: join(out, "corpus") });
  const costs = new Map();
  for (const { sessionHash, file } of found) {
    const usd = costStateUsd(file);
    if (usd !== null) costs.set(sessionHash, Math.max(usd, costs.get(sessionHash) ?? 0));
  }
  // A leg that died without naming its session is a session with no record too.
  const sessions = hashes.size + legs.filter((l) => !l.sessionId).length;
  return { sessions, sessionsWithCostState: costs.size, costStateUsd: cents(sum([...costs.values()])) };
}

function writeDiff(dir, baseSha, out) {
  const git = (...args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 1 << 30, windowsHide: true });
  const paths = ["--", ".", ":(exclude).devcycle"];
  git("add", "--intent-to-add", ...paths);
  writeFileSync(join(out, "diff.patch"), git("diff", "--binary", baseSha, ...paths).stdout ?? "");
}

const load = () => (isWindows() ? null : loadavg());

// Drives one run's sessions in its clone, and whatever driver they leave running.
function driveSessions({ run, ticket, dir, out, budgetUsd, claude, installed, plugins, model, effort }) {
  const runsDir = join(out, "runs");
  const launcherDir = join(out, "launcher");
  const settings = cycleSettings({ path: run.path, plugins });
  const env = installLauncher({ dir: launcherDir, real: claude, settings, env: legEnv(process.env, runsDir) });
  const driverEnv = Object.fromEntries(Object.entries(env).filter(([key]) => key !== "CLAUDE_CODE_SESSION_ID"));
  const pollMs = Number(process.env.DEVCYCLE_DRIVE_POLL_MS) || DRIVER_POLL_MS;
  const supervised = { installPath: installed.installPath, dir, runsDir, env: driverEnv, pollMs };
  const head = () => spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8", windowsHide: true }).stdout.trim();
  const base = head();
  const durations = [];
  let legsUsd = 0;
  let counted = 0;
  let lastLeg = null;
  let startTried = false;
  let startedByRunner = false;
  let startedAfterThisLeg = false;

  const spawnLeg = ({ prompt, resume, maxBudgetUsd }) => {
    const args = legArgs({ prompt, resume, pluginDir: null, settings, model, effort, maxBudgetUsd });
    const unwatch = run.path === "plain" ? () => {} : watchDriver({ ...supervised, limitUsd: budgetUsd - legsUsd });
    lastLeg = null;
    let stdout;
    try {
      stdout = spawnClaude(claude, args, { cwd: dir, env });
    } catch (err) {
      if (err.killed) {
        durations.push({ durationMs: null, durationApiMs: null });
        legsUsd += maxBudgetUsd;
      }
      throw err;
    } finally {
      unwatch();
    }
    writeFileSync(join(out, `leg-${durations.length + 1}.jsonl`), stdout);
    lastLeg = parseLeg(stdout);
    durations.push({ durationMs: lastLeg.durationMs, durationApiMs: lastLeg.durationApiMs });
    legsUsd += lastLeg.costUsd ?? maxBudgetUsd;
    return stdout;
  };

  // What the driven sessions cost since the last call, after any driver this run has is gone.
  const settle = () => {
    startedAfterThisLeg = false;
    const sound = lastLeg !== null && !lastLeg.isError && !lastLeg.limit;
    if (sound && run.path === "full" && !startTried && waitsOnDriver(readIfThere(statePathOf(dir))) && !driverEverStarted(dir, runsDir)) {
      startTried = true;
      startedByRunner = startedAfterThisLeg = startDriver(supervised);
    }
    awaitDriver({ ...supervised, limitUsd: budgetUsd - legsUsd });
    const total = driverSpend(recordRows(runsDir));
    const since = total - counted;
    counted = total;
    return since;
  };

  let result;
  try {
    result = runLegs({
      prompt: firstPrompt(run.path, ticket), answers: [standingAnswer(run.path)], budgetUsd, legCap: CYCLE_LEG_CAP, spawnLeg, settle,
      classify: ({ leg }) => {
        const verdict = classifyCycle({ path: run.path, stateText: readIfThere(statePathOf(dir)), headMoved: head() !== base, leg });
        // Driven sessions never mark the handoff, so after the runner's own driver the leg's `pending` still stands:
        // what follows is a fresh leg that reads the driver's result, not an answer to the old session.
        return { verdict: startedAfterThisLeg && verdict === "question" ? "next" : verdict, error: leg.isError ? leg.text : null };
      },
      sleep: (ms) => {
        console.error(`cycle-bench: ${run.id} hit a usage limit; waiting ${Math.ceil(ms / 60_000)} min for its reset`);
        sleepSync(ms);
      },
    });
  } finally {
    // Nothing keeps spending after its run is over.
    awaitDriver({ ...supervised, limitUsd: 0 });
  }
  const rows = recordRows(runsDir);
  const legs = result.legs.map((l, i) => ({ ...l, ...durations[i] }));
  const driverStartedBy = startedByRunner ? "runner" : driverEverStarted(dir, runsDir) ? "session" : null;
  const driverThroughLauncher = driverStartedBy === null ? null : jsonlRows(join(launcherDir, "calls.jsonl")).some((call) => call.driven);
  return { ...result, legs, legsUsd: cents(sum(legs.map((l) => l.costUsd))), driverUsd: cents(driverSpend(rows)), driverStartedBy, driverThroughLauncher, rows };
}

// Copies what the run left out of its clone and reads its sessions' own cost. A failure here costs the files only:
// the run's legs, verdicts and durations are already known.
function keepRun({ dir, out, baseSha, rows, driven }) {
  const reported = cents(driven.legsUsd + driven.driverUsd);
  try {
    if (existsSync(statePathOf(dir))) cpSync(statePathOf(dir), join(out, "state.md"));
    writeDiff(dir, baseSha, out);
    const collected = collectSessions({ rows, legs: driven.legs, out });
    const costKnown = collected.sessions > 0 && collected.sessionsWithCostState === collected.sessions;
    return {
      ...driven,
      usd: costKnown ? collected.costStateUsd : reported,
      usdSource: costKnown ? "cost-state" : "legs-and-driver",
      sessions: collected.sessions,
      sessionsWithCostState: collected.sessionsWithCostState,
    };
  } catch (err) {
    const error = [driven.error, `the run's files were not kept: ${err.message}`].filter(Boolean).join("; ");
    return { ...driven, usd: reported, usdSource: "legs-and-driver", sessions: null, sessionsWithCostState: null, error };
  }
}

// One run, from its clone to its outcome.json.
function takeRun({ run, ticket, passDir, manifest, ...context }) {
  const out = join(passDir, run.id);
  mkdirSync(join(out, "runs"), { recursive: true });
  const about = {
    id: run.id, path: run.path, ticket: run.ticket, model: context.model, effort: context.effort,
    pluginVersion: context.installed.version, claudeCodeVersion: context.claudeCodeVersion, startedAt: now(), loadBefore: load(),
  };
  let outcome;
  let dir = null;
  try {
    ({ dir } = cutClone({ repoPath: manifest.repoPath, baseSha: manifest.baseSha, parent: makeTempDir("cycle-bench-"), defaultBranch: "main" }));
    // No signal handler: it would not run while this process waits on a leg, and a detached driver outlives it.
    if (run.path !== "plain")
      console.log(`cycle-bench: ${run.id}: interrupting this runner does not stop a detached driver, which keeps spending; stop it with: ` +
        `node "${driverScript(context.installed.installPath)}" --stop --state "${statePathOf(dir)}"`);
    const { rows, ...driven } = driveSessions({ ...context, run, ticket, dir, out });
    outcome = keepRun({ dir, out, baseSha: manifest.baseSha, rows, driven });
  } catch (err) {
    // Past the clone the run's spend is unknown, so it counts as having used all it was given.
    outcome = { outcome: "error", error: err.message, usd: dir === null ? 0 : context.budgetUsd, usdSource: null, legs: [], legsUsd: null, driverUsd: null };
  }
  return { ...about, ...outcome, endedAt: now(), loadAfter: load() };
}

// readPluginList drops the version and install path, which this runner needs.
function installedDevcycle(claude, cwd) {
  const spec = spawnSpec(claude, ["plugin", "list", "--json"], { env: process.env });
  const r = spawnSync(spec.file, spec.args, { cwd, encoding: "utf8", timeout: 15_000, windowsHide: true, ...spec.options });
  try {
    return JSON.parse(r.stdout).find((p) => p.id.split("@")[0] === "devcycle" && (p.enabled || p.projectEnabled)) ?? null;
  } catch {
    return null;
  }
}

function claudeCodeVersionOf(claude, cwd) {
  const spec = spawnSpec(claude, ["--version"], { env: process.env });
  const r = spawnSync(spec.file, spec.args, { cwd, encoding: "utf8", timeout: 15_000, windowsHide: true, ...spec.options });
  return /\d+\.\d+\.\d+/.exec(r.stdout ?? "")?.[0] ?? null;
}

const KNOWN_FLAGS = { "--manifest": "value", "--pass": "value", "--budget": "value" };
const RUN_FLAGS = { ...KNOWN_FLAGS, "--go-ahead": "value", "--claude": "value" };

function readPass(flags, root) {
  const manifestPath = requireValue(flags, "--manifest");
  const passId = requireValue(flags, "--pass", "a pass id");
  const budgetText = requireValue(flags, "--budget", "a dollar amount");
  if (!manifestPath || !passId || !budgetText) throw new PlanBenchError("--manifest, --pass and --budget are required");
  const budget = Number(budgetText);
  if (!(budget > 0)) throw new PlanBenchError(`--budget ${budgetText}: expected a positive dollar amount`);
  if (!ID.test(passId)) throw new PlanBenchError(`--pass ${passId}: expected lowercase letters, digits and dashes`);
  let manifestText;
  let manifest;
  try { manifestText = readFileSync(manifestPath, "utf8"); } catch { throw new PlanBenchError(`no manifest at ${manifestPath}`); }
  try { manifest = JSON.parse(manifestText); } catch { throw new PlanBenchError(`${manifestPath} is not JSON`); }
  const { runs, errors } = validateRuns(manifest);
  if (errors.length) throw new PlanBenchError(errors.join("\n"));
  const tickets = runs.map((r) => {
    const path = resolve(dirname(manifestPath), r.ticket);
    try { return readFileSync(path, "utf8"); } catch { throw new PlanBenchError(`${r.id}: no ticket at ${path}`); }
  });
  const totalUsd = cents(sum(runs.map((r) => r.expectedUsd)));
  const token = goAheadToken({ manifestText, answersTexts: tickets, arms: runs.map((r) => r.id), passId, budget, totalUsd });
  return { manifest, runs, tickets, budget, passId, totalUsd, token, passDir: join(root, BENCH_DIR, "passes", passId) };
}

// What would make a pass die after money is spent; prints each problem and says whether there was one.
function refusedByPreflight({ manifest, passDir }) {
  const git = (...args) => spawnSync("git", ["-C", manifest.repoPath, ...args], { stdio: "ignore", windowsHide: true }).status === 0;
  const problems = [];
  if (existsSync(passDir) && readdirSync(passDir).length > 0) problems.push(`pass directory ${passDir} already holds a run; pick a new --pass id`);
  if (!git("rev-parse", "--git-dir")) problems.push(`repoPath ${manifest.repoPath} is not a git repository`);
  else if (!git("cat-file", "-e", `${manifest.baseSha}^{commit}`)) problems.push(`baseSha ${manifest.baseSha} does not exist in ${manifest.repoPath}`);
  for (const problem of problems) console.error(`cycle-bench: ${problem}`);
  return problems.length > 0;
}

function estimateText({ runs, totalUsd, budget, passId, token }) {
  return [
    "| Order | Run | Path | Expected $ |",
    "| --- | --- | --- | --- |",
    ...runs.map((r, i) => `| ${i + 1} | ${r.id} | ${r.path} | ${r.expectedUsd.toFixed(2)} |`),
    "",
    `estimate: $${totalUsd.toFixed(2)} for pass ${passId} (budget $${budget.toFixed(2)})`,
    ...(totalUsd > budget ? ["The estimate is over the budget: a run whose expected dollars no longer fit what is left is dropped."] : []),
    `go-ahead: ${token}`,
  ].join("\n");
}

function outcomeLine(o, run) {
  if (o.outcome === "dropped") return `${o.id} ${o.path}: dropped, its expected $${run.expectedUsd.toFixed(2)} no longer fit the budget`;
  const spend = o.legsUsd === null ? "" : ` (legs $${o.legsUsd.toFixed(2)}, driver $${o.driverUsd.toFixed(2)})`;
  const notes = [
    o.driverStartedBy === "runner" ? "the runner started the driver" : null,
    o.driverThroughLauncher === false ? "no driver session went through the launcher, so none got the run's plugin options" : null,
    o.usdSource === "legs-and-driver" && o.sessions !== null
      ? `no cost-state record for ${o.sessions - o.sessionsWithCostState} of ${o.sessions} sessions, so the dollars are what the legs and the driver reported`
      : null,
    o.question ? `unanswered: ${o.question.slice(0, 200)}` : null,
    o.error ? `error: ${o.error.slice(0, 200)}` : null,
  ].filter(Boolean);
  return [`${o.id} ${o.path}: ${o.outcome}, $${o.usd.toFixed(2)}${spend}, ${o.legs.length} legs`, ...notes].join("; ");
}

function estimate(argv, root) {
  const pass = readPass(parseFlags(argv, KNOWN_FLAGS).flags, root);
  if (refusedByPreflight(pass)) return 2;
  console.log(estimateText(pass));
  return 0;
}

// The paid subcommand. The order of the refusals is the consent contract: nothing is spent before the last one passed.
function run(argv, root) {
  if (process.env.DEVCYCLE_DRIVE_TOKEN) throw new PlanBenchError("run never starts inside a driven session: a paid run needs the user's go-ahead in an interactive session (estimate is still allowed)");
  const { flags } = parseFlags(argv, RUN_FLAGS);
  const pass = readPass(flags, root);
  if (refusedByPreflight(pass)) return 2;
  console.log(estimateText(pass));
  if (requireValue(flags, "--go-ahead", "the go-ahead token the estimate printed") !== pass.token) {
    console.log("no go-ahead: show the user this estimate, and rerun with --go-ahead <token> only once they approve this pass");
    return 3;
  }
  const bin = requireValue(flags, "--claude", "a claude binary") ?? "claude";
  if (process.env.PLAN_BENCH_STUB_ONLY && !("--claude" in flags)) throw new PlanBenchError("refusing to launch the real claude: PLAN_BENCH_STUB_ONLY is set; pass --claude <stub>");
  // Resolved before any launcher is on PATH, so a launcher can never start itself.
  const found = resolveCommand(bin, { env: process.env });
  if (!found) throw new PlanBenchError(`no claude binary at ${bin}`);
  const claude = resolve(found);
  const installed = installedDevcycle(claude, root);
  const list = readPluginList({ bin: claude, cwd: root });
  if (!installed || !list.ok) throw new PlanBenchError("cannot read the installed devcycle from `claude plugin list --json`");
  if (installed.version !== pass.manifest.pluginVersion)
    throw new PlanBenchError(`the installed devcycle is ${installed.version}, the manifest wants ${pass.manifest.pluginVersion}`);
  const context = {
    manifest: pass.manifest, passDir: pass.passDir, claude, installed, plugins: list.plugins,
    claudeCodeVersion: claudeCodeVersionOf(claude, root),
    model: pass.manifest.model ?? PLANNING_DEFAULT_MODELS.session, effort: pass.manifest.effort ?? null,
  };
  const outcomes = runAll({ runs: pass.runs, budget: pass.budget }, {
    runOne: (r, { budgetUsd }) => {
      const outcome = takeRun({ ...context, run: r, ticket: pass.tickets[pass.runs.indexOf(r)], budgetUsd });
      writeFileSync(join(pass.passDir, r.id, "outcome.json"), JSON.stringify(outcome, null, 2) + "\n");
      return outcome;
    },
  });
  outcomes.forEach((o, i) => {
    if (o.outcome === "dropped") {
      mkdirSync(join(pass.passDir, o.id), { recursive: true });
      writeFileSync(join(pass.passDir, o.id, "outcome.json"), JSON.stringify(o, null, 2) + "\n");
    }
    console.log(outcomeLine(o, pass.runs[i]));
  });
  console.log(`pass ${pass.passId}: ${pass.passDir}`);
  return 0;
}

const SUBCOMMANDS = {
  estimate: (argv) => estimate(argv, gitToplevel(process.cwd())),
  run: (argv) => run(argv, gitToplevel(process.cwd())),
  launch: ([config, ...args]) => launch(config, args),
};
const USAGE = "usage: cycle-bench.mjs <estimate|run> --manifest <path> --pass <id> --budget <usd> [run: --go-ahead <token> --claude <bin>]";

function main(argv) {
  const [sub, ...rest] = argv;
  if (!SUBCOMMANDS[sub]) {
    console.error(USAGE);
    return 1;
  }
  try {
    return SUBCOMMANDS[sub](rest);
  } catch (err) {
    console.error(`cycle-bench: ${err.message}`);
    return 1;
  }
}

// The budget-watch worker shares the main thread's argv, so it must not run the command again.
if (isMainThread && isMain(import.meta.url, process.argv[1])) process.exit(main(process.argv.slice(2)));
