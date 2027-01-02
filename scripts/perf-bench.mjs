// The timing bench behind `perf-baseline.mjs bench` (#650): what devcycle's own machinery costs per
// call, each measured as fresh processes (the hooks, the mod-sink and the boundary scripts) or in
// process (the nine handlers of the hooks module), with and without an active cycle. Every process
// runs in a throwaway git repository with its own run-record directory, so nothing here reads or
// writes the real ~/.claude, and a bench spends nothing: no model call, no network.
//
// Matching hooks of one event run in parallel and the tool call waits until all of them finish (the
// hooks reference, code.claude.com/docs/en/hooks), so an event costs its slowest hook plus the
// start-up contention of the others. The bench therefore times each event's whole hook set at once
// (`parallel`) beside each hook alone, and `mine --bench` charges a call that parallel median. A hook
// registered `async` runs in the background, so it is timed alone and left out of its event.
//
// Not measurable offline, and so reported as unknown: the harness's own dispatch around the hooks
// module (`harnessDispatchMs`), and a hook's cost when Claude Code itself spawns it.
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { dirname, join } from "node:path";
import { baseProofState, greenOutcome } from "../src/execute/base-proof.mjs";
import { acquireDriveLock, driveTokenHash } from "../src/execute/drive-lock.mjs";
import { withHandoffRow, withStateRow } from "./handoff-mark.mjs";
import { SCRIPT_DIR, mine } from "./perf-mine.mjs";
import { recordProcess, readProcesses } from "./process-registry.mjs";
import { ROSTER } from "./resolve-knobs.mjs";
import { gitToplevel } from "../src/core/git-identity.mjs";
import { hashSession, recordPath } from "../src/core/run-store.mjs";
import { stopPaths } from "./stop-files.mjs";
import { makeTempDir } from "./temp-dir.mjs";
import platform from "../workflows/lib/platform.js";
import { PLUGIN_ROOT } from "../src/core/plugin-root.mjs";
import { allRecords } from "../src/core/jsonl.mjs";
import { ANSWERS_REL, LEDGER_REL, STATE_REL } from "../src/core/pure/devcycle-paths.mjs";
import { runGit } from "../src/core/git.mjs";
import { median } from "../src/core/pure/median.mjs";
import { readJson } from "../src/core/json-file.mjs";

const DEFAULT_RUNS = 15;
const SESSION_ID = "perf-bench-session";
const NO_SCRIPT = (name) => `no realistic arguments are pinned for ${name}`;

// One assistant turn with a usage block: what the depth probe measures a session by.
const TRANSCRIPT_RECORD = JSON.stringify({ type: "assistant", timestamp: "2026-12-20T10:00:00Z", message: { id: "m1", role: "assistant", model: "claude-haiku-4-5-20251001", content: [], usage: { input_tokens: 10_000, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }) + "\n";

const nowMs = () => Number(process.hrtime.bigint()) / 1e6;
// Nearest-rank, as the hook timings of the audit are quoted.
const p95Of = (samples) => [...samples].sort((a, b) => a - b)[Math.ceil(0.95 * samples.length) - 1];
const statsOf = (samples) => ({ median: median(samples), p95: p95Of(samples) });
const quote = ({ median: m, p95 }) => ({ median: m, p95 });

/** The key one event's hook set is benched under, and `mine --bench` looks a call's cost up by. */
export function eventKey(hookEvent, scripts) {
  return `${hookEvent}:${[...scripts].sort().join("+")}`;
}

const scriptOf = (hook) => /([^/\\"'\s]+\.mjs)/.exec(hook.command ?? "")?.[1];

// An event's `hooks/hooks.json` entries that fire for `toolName`, in file order. `*` and a missing
// matcher match every tool; any other matcher is a regex over the whole name. Stop and SubagentStop
// carry no tool, so they take every entry.
function matchingHooks(hooksJson, hookEvent, toolName) {
  const toolless = hookEvent === "Stop" || hookEvent === "SubagentStop";
  return (hooksJson.hooks?.[hookEvent] ?? []).flatMap((group) => {
    const matcher = group.matcher ?? "*";
    const fires = toolless || matcher === "*" || (toolName !== null && new RegExp(`^(?:${matcher})$`).test(toolName));
    return fires ? (group.hooks ?? []).filter(scriptOf) : [];
  });
}
/** The script basenames of the hooks that fire for `toolName`, in file order. */
export const matchingScripts = (hooksJson, hookEvent, toolName) => matchingHooks(hooksJson, hookEvent, toolName).map(scriptOf);
/** Those the call waits for: every one not registered `async`. */
export const waitedScripts = (hooksJson, hookEvent, toolName) =>
  matchingHooks(hooksJson, hookEvent, toolName).filter((hook) => hook.async !== true).map(scriptOf);

/**
 * The hook time a stage's calls cost: each call its event's parallel median, per `eventKey`. Unknown
 * (null) as soon as one event a call needs was never benched.
 */
export function hooksMs(toolCalls, counts, bench, hooksJson) {
  const medians = new Map(bench.events.map((e) => [e.key, e.parallel.median]));
  let total = 0;
  const charge = (hookEvent, tool, calls) => {
    const scripts = waitedScripts(hooksJson, hookEvent, tool);
    if (!scripts.length || calls === 0) return true;
    const ms = medians.get(eventKey(hookEvent, scripts));
    if (ms === undefined) return false;
    total += calls * ms;
    return true;
  };
  for (const [tool, calls] of Object.entries(toolCalls)) {
    if (!charge("PreToolUse", tool, calls) || !charge("PostToolUse", tool, calls)) return null;
  }
  return charge("Stop", null, counts.stops) && charge("SubagentStop", null, counts.subagents) ? total : null;
}

const git = (cwd, args) => {
  const out = runGit(["-c", "user.name=bench", "-c", "user.email=bench@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd });
  if (out.status !== 0) throw new Error(`git ${args[0]} failed in the bench repo: ${out.stderr.trim()}`);
  return out.stdout.trim();
};

/**
 * A throwaway git repository for the bench. Active: a cycle at execution (state file, ledger, and a run
 * record with the fixture session joined to it); driven: also a live drive lock held by this process
 * and the token its sessions carry; idle: no `.devcycle/`. Its `env` is the process environment with
 * `DEVCYCLE_RUNS_DIR` aimed at the repo's own run-record directory, the session, transcript root and
 * config home aimed at fixtures, so no script reads the person's live session or `~/.claude`, and any
 * inherited drive token removed, so an idle or attended row is never measured as a driven session.
 * `ahead` adds a commit after the one the cycle was cut from, so a hook that reads the cycle's diff has
 * one; `recordFile` is the run record the active repo's rows are appended to.
 */
export function makeBenchRepo({ active, driven = false, ahead = false, sessionId }) {
  const root = makeTempDir("perf-bench-repo-");
  git(root, ["init", "-q"]);
  const runsDir = makeTempDir("perf-bench-runs-");
  const projects = makeTempDir("perf-bench-projects-");
  const env = {
    ...process.env, DEVCYCLE_RUNS_DIR: runsDir, CLAUDE_CODE_SESSION_ID: sessionId, CLAUDE_DOCTOR_PROJECTS: projects,
    CLAUDE_CONFIG_DIR: makeTempDir("perf-bench-config-"),
  };
  delete env.DEVCYCLE_DRIVE_TOKEN;
  if (!active) return { root, runId: null, env };
  const transcriptDir = join(projects, platform.projectSlug(root));
  mkdirSync(transcriptDir, { recursive: true });
  writeFileSync(join(transcriptDir, `${sessionId}.jsonl`), TRANSCRIPT_RECORD);

  git(root, ["commit", "-q", "--allow-empty", "-m", "bench"]);
  const sha = git(root, ["rev-parse", "HEAD"]);
  const cutFrom = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  // A cycle works on a topic branch: the workload sensor records nothing on a default branch.
  const branch = "bench-topic";
  git(root, ["checkout", "-q", "-b", branch]);
  const runId = randomBytes(8).toString("hex");
  mkdirSync(join(root, ".devcycle"));
  const statePath = join(root, STATE_REL);
  writeFileSync(statePath, [
    "# devcycle state", "- format: 2", "- stage: execution", `- root: ${root}`, `- branch: ${branch} (cut from ${cutFrom} at ${sha.slice(0, 7)})`,
    "- request: bench", "- kind: chore", "- size: none", "- scope: none", "- audit: none", "- diagnosis: none", "- spec: none",
    "- plan: docs/plan.md", "- plan-counts: planned=1 waves=1", "- ledger: .devcycle/ledger.md", "- checklist: none", `- run: ${runId}`,
    "- configured: no", "- updated: 2026-12-20T10:00:00Z", "",
  ].join("\n"));
  writeFileSync(join(root, LEDGER_REL), `Plan: \`docs/plan.md\`\nRun: \`${runId}\`\nBranch: \`${branch}\` (cut from \`${cutFrom}\` at \`${sha.slice(0, 7)}\`)\n\n${provenBaseLine()}`);

  // recordPath reads DEVCYCLE_RUNS_DIR from the process environment, so it is set for this one call.
  const saved = process.env.DEVCYCLE_RUNS_DIR;
  process.env.DEVCYCLE_RUNS_DIR = runsDir;
  let file;
  try {
    file = recordPath(gitToplevel(root), runId);
  } finally {
    if (saved === undefined) delete process.env.DEVCYCLE_RUNS_DIR;
    else process.env.DEVCYCLE_RUNS_DIR = saved;
  }
  mkdirSync(dirname(file), { recursive: true });
  if (ahead) git(root, ["commit", "-q", "--allow-empty", "-m", "bench work"]);
  const rows = [
    { kind: "run", runId, schemaVersion: 1, pluginVersion: "0.0.0", pluginSha: sha.slice(0, 7), repoSlug: "bench-00000000", profile: "standard", knobs: {}, startedAt: "2026-12-20T10:00:00Z" },
    { kind: "session", runId, sessionHash: hashSession(sessionId), driven, stage: "execution" },
  ];
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");

  if (driven) {
    const token = randomBytes(16).toString("hex");
    const got = acquireDriveLock(root, { statePath, logPath: join(root, ".devcycle", "drive.log"), tokenHash: driveTokenHash(token) });
    if (!got.ok) throw new Error("the bench repo's drive lock was already held");
    env.DEVCYCLE_DRIVE_TOKEN = token;
  }
  return { root, runId, env, recordFile: file };
}

// One run per sample, preceded outside the clock by `before` (a state restore, a file removed). Every
// run's exit status is kept, the warm-up's first: a script that fails on some runs must not be timed as
// one that succeeded.
function timeRuns(argv, { cwd, env, input, runs, before, watch }) {
  const [file, ...args] = argv;
  const once = () => {
    before?.();
    const t0 = nowMs();
    const out = spawnSync(file, args, { cwd, env, input: input ?? "", encoding: "utf8", windowsHide: true });
    return { ms: nowMs() - t0, out };
  };
  const exitCodes = [once().out.status];
  // What `watch` reads after the warm-up and after the last run: whether the timed runs changed anything.
  const watchedBefore = watch?.();
  const samples = [];
  let last;
  let firstFailure = null;
  for (let i = 0; i < runs; i++) {
    last = once();
    samples.push(last.ms);
    exitCodes.push(last.out.status);
    if (last.out.status !== 0) firstFailure ??= (last.out.stderr || last.out.stdout || "").trim().split("\n")[0].slice(0, 160);
  }
  return {
    samples, ...statsOf(samples), outputBytes: Buffer.byteLength(last.out.stdout ?? ""), stdout: last.out.stdout ?? "", exitCodes, firstFailure,
    changed: watch ? watch() !== watchedBefore : null,
  };
}

/**
 * Times `argv` as a fresh process: one warm-up run is discarded, then `runs` timed ones. `before` runs
 * ahead of each of them, off the clock. `exitCodes` holds the warm-up's exit status, then each timed run's.
 * @returns {{ samples: number[], median: number, p95: number, outputBytes: number, stdout: string, exitCodes: Array<number|null> }}
 */
export function timeProcess(argv, opts) {
  const { firstFailure, ...timing } = timeRuns(argv, opts);
  return timing;
}

function runTogether(argvs, { cwd, env, input }) {
  return new Promise((resolve) => {
    const t0 = nowMs();
    let left = argvs.length;
    for (const [file, ...args] of argvs) {
      // A child that fails to start emits `error` and may also emit `close`; it counts once.
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        left -= 1;
        if (left === 0) resolve(nowMs() - t0);
      };
      const child = spawn(file, args, { cwd, env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
      child.stdout.resume();
      child.stdin.on("error", () => {});
      child.once("error", done);
      child.once("close", done);
      child.stdin.end(input ?? "");
    }
  });
}

/**
 * Times every `argv` started at once, each sample until the last of them exits; one warm-up is discarded.
 * @returns {Promise<{ samples: number[], median: number, p95: number }>}
 */
export async function timeParallel(argvs, opts) {
  await runTogether(argvs, opts);
  const samples = [];
  for (let i = 0; i < opts.runs; i++) samples.push(await runTogether(argvs, opts));
  return { samples, ...statsOf(samples) };
}

// The nine events the hooks module registers a handler for, with the event each is timed on. The
// double answers like the engine for a joined session in a live cycle; its host calls cost nothing,
// so a timing here is the module's own JS, not the harness's dispatch (`harnessDispatchMs`).
const USAGE = { input_tokens: 10_000, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: "claude-haiku-4-5-20251001" };

// The hooks module builds every path with "/", also on Windows, so the double answers in "/" and
// compares paths with their separators normalised.
const slashed = (path) => path.replaceAll("\\", "/");

function engineDouble(repo) {
  const calls = { status: 0, run: 0 };
  const root = slashed(repo.root);
  const stateFile = `${root}/${STATE_REL}`;
  const read = (path) => readFileSync(path, "utf8");
  const $ = {
    session: {
      version: async () => ({ version: "2.1.354", base: "2.1.354" }),
      cwd: async () => root,
      id: async () => SESSION_ID,
      surfaces: async () => ["terminal"],
    },
    env: { get: async () => undefined },
    fs: {
      exists: async (path) => slashed(path) === stateFile || slashed(path) === `${root}/.git`,
      stat: async (path) => ({ kind: "file", size: read(path).length, mtimeMs: 1, isLink: false }),
      read: async (path) => read(path),
    },
    process: { run: async () => { calls.run += 1; return { exitCode: 0, stdout: "joined\n", stderr: "" }; } },
    ui: {
      status: async () => { calls.status += 1; },
      notify: async () => ({ isSent: true }),
      resolve: () => ({ Box: "Box", Text: "Text" }),
    },
    agent: { list: async () => [{ id: "agent-1", description: "agent-1", type: "devcycle:implementer", status: "running", contextWindowSize: 200_000 }] },
    clock: { every: () => ({ stop() {} }), now: async () => Date.parse("2026-12-20T10:01:00Z") },
    state: { set: async () => {}, get: async () => ({ value: { progress: BAND_PROGRESS, frame: 1, now: Date.parse("2026-12-20T10:01:00Z") } }) },
  };
  return { $, calls };
}

const BAND_PROGRESS = {
  v: 1, state: "running", currentWave: 1, committed: 0, total: 1, session: "bench", model: "bench-model", effort: "medium",
  startedAt: "2026-12-20T10:00:00Z", updatedAt: "2026-12-20T10:00:30Z",
  waves: [{ wave: 1, committed: 0, tasks: [{ task: 1, step: "implementing", round: 0, rejections: 0 }] }],
};

// A chain's next: resolves with `value`; a streaming hook's next is an async iterable carrying `.result`.
const nextOf = (value) => async () => value;
function streamOf(value) {
  const stream = (async function* () { yield { kind: "stop", stopReason: "end_turn", usage: value.usage }; })();
  stream.result = Promise.resolve(value);
  return stream;
}

const MODULE_EVENTS = [
  { event: "turn.start", e: { text: "go", turnId: "t1" }, next: nextOf({ turnId: "t1" }) },
  { event: "session.end", e: { reason: "clear" }, next: nextOf({}) },
  { event: "agent.spawn", e: { subagentType: "devcycle:implementer", model: null, description: "agent-1" }, next: nextOf({ agentId: "agent-1", model: "claude-haiku-4-5-20251001" }) },
  { event: "turn.step", e: { agentId: "agent-1", turnId: "t1", index: 1, model: USAGE.model }, next: () => streamOf({ usage: USAGE }), drain: true },
  { event: "tool.call", e: { tool: "Bash", command: "ls -la" }, next: nextOf({ result: { stdout: "" }, text: "" }) },
  { event: "turn.complete", e: { agentId: "agent-1", reason: "answer", isAborted: false }, next: nextOf({ text: "" }) },
  { event: "session.start", e: {}, next: nextOf({}) },
  { event: "ui.render", e: { component: "AbovePrompt", props: { hasSurvey: false, bodyColumns: 100, maxRows: 10 } }, next: nextOf(null) },
  { event: "session.measure", e: { context: { percent: 42 } }, next: nextOf({}) },
];

async function timeHandlers(runs, repo) {
  const { register } = await import("../hooks/devcycle-mod.mjs");
  const handlers = new Map();
  const on = (event, ...rest) => {
    handlers.set(event, rest.at(-1));
    const registered = { catch: () => registered };
    return registered;
  };
  register(on, undefined);
  const { $, calls } = engineDouble(repo);
  const savedH = globalThis.h;
  globalThis.h = (type, props, ...children) => ({ type, props, children });
  try {
    const rows = [];
    for (const { event, e, next, drain } of MODULE_EVENTS) {
      const handler = handlers.get(event);
      if (!handler) throw new Error(`the hooks module registered no ${event} handler`);
      const call = async () => {
        const out = handler($, e, next);
        if (drain) for await (const chunk of out) void chunk;
        else await out;
      };
      // Registrations before this one set up what it reads: a spawned agent, then a stepped one.
      await call();
      const samples = [];
      for (let i = 0; i < runs; i++) {
        const t0 = nowMs();
        await call();
        samples.push(nowMs() - t0);
      }
      rows.push({ event, ...statsOf(samples) });
    }
    // A module that went inert would be timed doing nothing: it must have drawn the status line and asked the sink.
    if (calls.status === 0 || calls.run === 0) throw new Error("the hooks module stayed inert against the bench double, so its timings measure nothing");
    return rows;
  } finally {
    if (savedH === undefined) delete globalThis.h;
    else globalThis.h = savedH;
  }
}

/**
 * The hooks module's nine handlers timed in process, and hooks/mod-sink.mjs's two modes as fresh
 * processes, against an active bench repo.
 * @returns {Promise<{ handlers: Array<{ event: string, median: number, p95: number }>, sink: Array<{ mode: string, median: number, p95: number }>, harnessDispatchMs: null }>}
 */
export async function benchModule({ runs }) {
  const repo = makeBenchRepo({ active: true, sessionId: SESSION_ID });
  const handlers = await timeHandlers(runs, repo);
  const sink = join(PLUGIN_ROOT, "hooks", "mod-sink.mjs");
  const opts = { cwd: repo.root, env: repo.env, runs };
  const record = { agentId: "agent1", reason: "answer", steps: 1, peakDepth: 10_000, toolResultChars: 10 };
  const modes = [
    ["check-joined", [process.execPath, sink, "check-joined", "--run", repo.runId, "--session", SESSION_ID, "--cwd", repo.root], undefined],
    ["append", [process.execPath, sink, "append"], JSON.stringify({ run: repo.runId, session: SESSION_ID, cwd: repo.root, record })],
  ];
  return {
    handlers,
    sink: modes.map(([mode, argv, input]) => ({ mode, ...quote(timeProcess(argv, { ...opts, input })) })),
    harnessDispatchMs: null,
  };
}

/** The sorted `<name>.mjs` of every plugin script the stages' prose invokes, in scripts/ or a src/ domain folder. */
export function boundaryScripts(repoRoot) {
  const cited = new RegExp(String.raw`\$\{CLAUDE_PLUGIN_ROOT\}/${SCRIPT_DIR}/([a-z0-9-]+)\.mjs`, "g");
  const names = new Set();
  for (const dir of ["commands", "playbooks", "references"]) {
    for (const file of readdirSync(join(repoRoot, dir)).filter((f) => f.endsWith(".md"))) {
      for (const [, name] of readFileSync(join(repoRoot, dir, file), "utf8").matchAll(cited)) names.add(`${name}.mjs`);
    }
  }
  return [...names].sort();
}

/** Where a script lives. One moved to a src/ domain folder is named there, not by the stub it left in scripts/. */
export function scriptPath(name, root = PLUGIN_ROOT) {
  const domains = readdirSync(join(root, "src"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(root, "src", d.name, name));
  return domains.find((file) => existsSync(file)) ?? join(root, "scripts", name);
}

// A boundary script that is not timed, and why: the spec exempts one that needs the network, gh or claude;
// doctor and dream were also tried against a fixture corpus, and that times an empty one, not the person's.
// A script absent from both this table and `SCRIPT_RUNS` fails the coverage test, so a new boundary script
// cannot go unlisted.
const NOT_BENCHED = {
  "issue-intake.mjs": "needs gh and the network", "issue-triage.mjs": "needs gh and the network", "pr-review-intake.mjs": "needs gh and the network",
  "pr-review-post.mjs": "needs gh and the network", "after-merge.mjs": "needs gh and the network", "merge-check.mjs": "needs gh and the network", "pr-diff-anchor.mjs": "needs gh and the network", "platform-sources.mjs": "needs the network",
  "on-device-launch.mjs": "starts a claude session", "drive-execution.mjs": "starts claude sessions",
  "fast-path.mjs": "needs a cycle in mid fast path, and close moves it on, so a second run would not repeat the first",
  "repo-instructions.mjs": "its time is that of the command the repo declares",
  "open-worktree.mjs": "its time is the size of the person's local files and the answer of their remote",
  "close-worktrees.mjs": "its time is the size of the person's worktrees and the answer of gh",
  "doctor.mjs": "its time is the size of the person's whole ~/.claude corpus, which the bench must not read; on a fixture corpus it times an empty one",
  "dream.mjs": "its time is the size of the person's whole ~/.claude corpus, which the bench must not read; on a fixture corpus it times an empty one",
};

const TASK_BLOCK = [
  "### Task 1: Only task", "**Files:**", "- Create: src/a.mjs",
  "**Interfaces:** none", "**Dependencies:** none (completely independent)", "**Evidence:** convention (`true`)", "**Estimated lines:** 10", "**Quality constraints:** none", "**Lessons:**", "",
  "- [ ] Run `true` — expect exit 0.", "",
].join("\n");
const PLAN_HEADER = ["# Bench plan", "", "**Verification gate:** `true`", "", ""].join("\n");
const DISPATCH_MAP = ["## Dispatch Map", "", "- Wave 1: Task 1 (file-disjoint)", ""].join("\n");
// The base proof a cycle at execution holds, without which no implementer dispatch is timed.
const provenBaseLine = () =>
  `- [2026-12-20T10:00:00Z] task=base event=gate outcome=${greenOutcome(baseProofState(PLAN_HEADER, []).key)} ref=none key=base/gate/0/0\n`;
const ONE_TASK_PLAN = PLAN_HEADER + TASK_BLOCK + "\n" + DISPATCH_MAP;

const SPEC = ["# Bench spec", "", "## Goal", "", "- Time one call.", ""].join("\n");
const TICKET = ["# Bench ticket", "", "## Acceptance criteria", "", "- [ ] `scripts/a.mjs` exits 0.", ""].join("\n");
const REPORT = [
  "## Task report", "- Files changed: src/a.mjs", "- Evidence: convention | cmd: true", "- Before: .devcycle/evidence/1-before.txt (exit 0)",
  "- After: .devcycle/evidence/1-after.txt (exit 0)", "- Tail (after, last 20 lines):", "  ok", "- Deviations: none", "- Claims: every prose claim carries its backing command, or is labeled an assumption", "- On-device items: none", "",
].join("\n");
const EVIDENCE_FILE = "# devcycle-cmd: true\n# devcycle-duration-ms: 1\n# exit 0\n";
const FINDINGS = ["Verdict: accept", "", "1. [low] nothing to report", ""].join("\n");

const nodeIn = (cwd, env, script, args, input = "") => {
  const out = spawnSync(process.execPath, [join(PLUGIN_ROOT, "scripts", script), ...args], { cwd, env, input, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`${script} ${args.join(" ")} failed while the bench fixtures were built: ${(out.stderr || out.stdout).trim()}`);
  return out.stdout;
};

// Task 1 dispatched to an implementer and then a reviewer for round 1, who wrote its findings: the ledger a
// verdict is read against. The reviewer's dispatch moves aside any findings file already there, so they come last.
function dispatchedReview(g) {
  nodeIn(g.root, g.env, "task-dispatch.mjs", ["--run", g.runId, "--task", "1", "--role", "implementer"], "# Brief\n");
  nodeIn(g.root, g.env, "task-dispatch.mjs", ["--run", g.runId, "--task", "1", "--role", "reviewer", "--round", "1"], "# Brief\n");
  mkdirSync(dirname(g.findings), { recursive: true });
  writeFileSync(g.findings, FINDINGS);
}

// The same, with the reviewer's accept recorded: what a commit of task 1 is called after.
function acceptedReview(g) {
  dispatchedReview(g);
  nodeIn(g.root, g.env, "task-verdict.mjs", ["--run", g.runId, "--task", "1", "--round", "1", "--findings", g.findings, "--evidence-class", "convention"]);
}

// The plan, spec, report and the other files the scripts read, written into the bench repo.
function scriptFixtures(repo) {
  const at = (...parts) => join(repo.root, ...parts);
  const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };
  const workDir = at(".devcycle", "plan-work", repo.runId);
  put(join(workDir, "tasks", "task-1.md"), TASK_BLOCK);
  put(join(workDir, "plan-header.md"), PLAN_HEADER);
  put(join(workDir, "dispatch-map.md"), DISPATCH_MAP);
  const cut = put(join(workDir, "task-cut.json"), JSON.stringify([{ num: 1, wave: 1, deps: [], files: ["src/a.mjs"], produces: 0 }]));
  return {
    root: repo.root, runId: repo.runId, env: repo.env, state: at(STATE_REL), plan: put(at("docs", "plan.md"), ONE_TASK_PLAN),
    transcript: put(at(".devcycle", "transcript.jsonl"), TRANSCRIPT_RECORD), spec: put(at("docs", "spec.md"), SPEC), ticket: put(at("docs", "ticket.md"), TICKET),
    report: put(at(".devcycle", "reports", "1.md"), REPORT), findings: at(".devcycle", "findings", "1-round-1.md"),
    before: put(at(".devcycle", "evidence", "1-before.txt"), EVIDENCE_FILE), after: put(at(".devcycle", "evidence", "1-after.txt"), EVIDENCE_FILE),
    lensSet: put(at(".devcycle", "lens-set.json"), JSON.stringify({ lenses: [{ key: "spec", charter: "spec compliance" }] })),
    workDir, cut, ledger: at(LEDGER_REL), resultDir: at(".devcycle", "review", "round-1"),
  };
}

// What a boundary script is timed with: the arguments the stage's prose gives it, against the fixtures of
// the active bench repo. An entry returns the arguments, or `{ args, input, cwd, setup, mutates }`: `input`
// is its stdin, `cwd` defaults to the bench repo, `setup` runs once off the clock to put the repo in the
// state the script is called in, and `mutates` restores the repo's files before every run, so each run
// does what the first did.
const SCRIPT_RUNS = {
  "stage-entry.mjs": () => ["planning"],
  "stage-boundary.mjs": (f) => ({ args: ["--state", f.state, "--completed", "execution", "--next", "branch-review"], mutates: true }),
  "handoff-mark.mjs": (f) => ["--state", f.state, "--pending"],
  "depth-probe.mjs": (f) => ["--transcript", f.transcript, "--stage", "execution"],
  "run-record.mjs": (f) => ({ args: ["append", "--run", f.runId, "--kind", "session", "--sessionId", SESSION_ID, "--stage", "execution"], mutates: true }),
  "wave-setup.mjs": (f) => ["--state", f.state],
  "plan-check.mjs": (f) => [f.plan, f.root],
  "resume-check.mjs": (f) => ["--state", f.state],
  "stage-log.mjs": (f) => ({ args: ["log", "--state", f.state, "--stage", "execution", "--key", "bench", "--data", "{}"], mutates: true }),
  "read-section.mjs": () => ["references/delegation.md", "return-envelopes"],
  "resolve-knobs.mjs": () => ROSTER.flatMap(({ key }) => [`--${key}`, ""]),
  "find-state-files.mjs": (f) => ["--dir", f.root],
  "capture-evidence.mjs": () => ({ args: ["--task", "1", "--phase", "before", "--cmd", "true"], mutates: true }),
  "accepted-findings.mjs": (f) => ({ args: ["--dir", f.resultDir], mutates: true, setup: acceptedReview }),
  "authored-claims-check.mjs": (f) => [f.report],
  "base-proof.mjs": (f) => ({
    args: ["--run", f.runId, "--plan", "docs/plan.md"], mutates: true,
    // Without the recorded proof, so each run proves the gate rather than reading that it was proven.
    setup: (g) => writeFileSync(g.ledger, readFileSync(g.ledger, "utf8").replace(provenBaseLine(), "")),
  }),
  "blast-radius-check.mjs": (f) => [f.plan, f.root],
  "chain-plan.mjs": (f) => ["offer", "--plan", f.plan],
  "clean-copy.mjs": () => ["--cmd", "true"],
  "dead-export-check.mjs": () => ({ args: ["--dir", PLUGIN_ROOT], cwd: PLUGIN_ROOT }),
  "dispatch-health.mjs": () => [],
  "drive-row.mjs": (f) => ({
    args: ["--state", f.state, "--ceiling", "claude-sonnet-5-5", "--effort", "medium"], mutates: true,
    setup: (g) => writeFileSync(g.state, withStateRow(readFileSync(g.state, "utf8"), "drive", "auto model=claude-opus-5-5 effort=high opted=2026-12-05T09:00:00Z via=answer")),
  }),
  "drive-signal.mjs": (f) => ({ args: ["needs-user", "--detail", "bench", "--state", f.state], mutates: true }),
  "duplication-check.mjs": () => ({ args: [], cwd: PLUGIN_ROOT }),
  "evidence-completeness-check.mjs": (f) => [f.report, "--task", "1", "--ledger", f.ledger],
  "fix-round-gate.mjs": () => ({ args: ["--round", "1", "--ref", "bench", "--cmd", "true"], mutates: true }),
  "foreign-change-check.mjs": () => [".devcycle/", "docs/"],
  "git-policy.mjs": (f) => ["--state", f.state],
  "graph-availability.mjs": (f) => ["--repo", f.root, "--plugin-root", PLUGIN_ROOT],
  "hygiene-sweep.mjs": () => ["run", "--out", join(makeTempDir("perf-bench-sweep-"), "sweep"), "--repo", PLUGIN_ROOT],
  "ledger-slot.mjs": (f) => ({ args: ["--state", f.state], mutates: true }),
  "leftover-processes.mjs": () => [],
  "lens-results.mjs": (f) => ({
    args: ["missing", "--dir", f.resultDir],
    setup: (g) => nodeIn(g.root, g.env, "lens-results.mjs", ["save-lenses", "--dir", g.resultDir, "--ref", "HEAD..HEAD", "--from", g.lensSet]),
  }),
  "maintenance-findings.mjs": () => ["stranded", "--base", "HEAD"],
  "model-policy.mjs": () => ["--role", "implementer", "--ceiling", "claude-sonnet-5-5"],
  "move-cycle.mjs": (f) => {
    const target = makeTempDir("perf-bench-worktree-");
    return { args: ["--state", f.state, "--to", target], setup: (g) => git(g.root, ["worktree", "add", "-q", "--detach", target]) };
  },
  "on-device-routing.mjs": (f) => ["--state", f.state],
  "plan-assemble.mjs": (f) => ({ args: [f.workDir, "--out", join(f.root, "docs", "assembled.md"), "--state", f.state], mutates: true }),
  "plan-resume.mjs": (f) => ["--state", f.state],
  "plan-stats.mjs": (f) => ({ args: ["--state", f.state, "--plan", f.plan, "--spec", f.spec, "--strategy", "inline"], mutates: true }),
  "plan-strategy.mjs": (f) => [f.cut],
  "recovery-inventory.mjs": (f) => ["--state", f.state],
  // The finish stage's own screen: machine identity in the local `.devcycle/` is advisory there, and the bench repo's
  // state file names a temp directory, which on Windows sits under a user's home.
  "redaction-check.mjs": () => ["--advisory-identity", "--own-repo", "--dir", ".devcycle"],
  "review-conventions.mjs": () => ["--base", "HEAD", "--branch", "HEAD"],
  "pr-findings.mjs": (f) => ["--dir", f.resultDir, "--reconcile", "bench", "--base", "HEAD", "--branch", "HEAD"],
  "review-risk.mjs": () => ["scan", "--base", "HEAD"],
  "self-dev-check.mjs": () => ["--is-source"],
  "spec-claims.mjs": (f) => ["check", "--spec", f.spec],
  "stamp.mjs": () => ["now"],
  "stop-cycle.mjs": (f) => ["list", "--state", f.state],
  "task-commit.mjs": (f) => ({
    args: ["--run", f.runId, "--task", "1", "--plan", "docs/plan.md", "--test-cmd", "true", "--subject", "chore: bench"], mutates: true,
    setup: (g) => {
      mkdirSync(join(g.root, "src"), { recursive: true });
      writeFileSync(join(g.root, "src", "a.mjs"), "export const a = 1;\n");
      acceptedReview(g);
    },
  }),
  "task-dispatch.mjs": (f) => ({ args: ["--run", f.runId, "--task", "1", "--role", "implementer"], input: "# Brief\n", mutates: true }),
  // With nothing in flight: a step it did start would be an intake or a verdict, timed under their own names.
  "task-next.mjs": (f) => ["--run", f.runId],
  "task-intake.mjs": (f) => ({
    args: ["--run", f.runId, "--task", "1", "--report", f.report, "--status", "complete", "--agent-type", "devcycle:implementer", "--model", "claude-sonnet-5-5", "--model-source", "explicit"],
    setup: (g) => nodeIn(g.root, g.env, "task-dispatch.mjs", ["--run", g.runId, "--task", "1", "--role", "implementer"], "# Brief\n"), mutates: true,
  }),
  "task-verdict.mjs": (f) => ({
    args: ["--run", f.runId, "--task", "1", "--round", "1", "--findings", f.findings, "--evidence-class", "convention"], mutates: true,
    setup: (g) => dispatchedReview(g),
  }),
  "ticket-readiness.mjs": (f) => [f.ticket],
  "validate.mjs": () => ({ args: ["--check", "4,40,41"], cwd: PLUGIN_ROOT }),
};

/** Every boundary script the bench times, and every one it lists as not benched with its reason. */
export const scriptCoverage = () => ({ timed: Object.keys(SCRIPT_RUNS).sort(), notBenched: { ...NOT_BENCHED } });

// Every file under the given directories, `.git` left out, by path: what a run may change and a restore puts back.
function snapshotOf(dirs) {
  const files = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== ".git") walk(path); } else files.set(path, readFileSync(path));
    }
  };
  dirs.forEach(walk);
  return files;
}

function restore(snapshot, dirs) {
  const now = snapshotOf(dirs);
  for (const path of now.keys()) if (!snapshot.has(path)) rmSync(path, { force: true });
  for (const [path, bytes] of snapshot) if (!now.get(path)?.equals(bytes)) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes); }
}

/**
 * Each boundary script (or the names in `only`) timed as a fresh `node scripts/<name>` process in an
 * active bench repo. A script that cannot run offline, one with no pinned arguments, and one that exits
 * non-zero on any run is not timed: its row says so, with the reason or the exit statuses. `pins` and
 * `scriptsDir` are the seam a test uses to hand it scripts that fail.
 * @returns {Array<{ script: string, median: number|null, p95: number|null, exitCodes?: Array<number|null>, unknown?: string }>}
 */
export function benchScripts({ runs, only, pins = SCRIPT_RUNS, scriptsDir }) {
  const repo = makeBenchRepo({ active: true, sessionId: SESSION_ID });
  const fixtures = scriptFixtures(repo);
  const dirs = [repo.root, repo.env.DEVCYCLE_RUNS_DIR];
  const pristine = snapshotOf(dirs);
  const pristineHead = git(repo.root, ["rev-parse", "HEAD"]);
  // A run that commits is undone with the files it wrote: the bench repo's own history goes back too.
  const rewind = (snapshot, head) => { git(repo.root, ["reset", "-q", "--mixed", head]); restore(snapshot, dirs); };
  return (only ?? boundaryScripts(PLUGIN_ROOT)).map((script) => {
    const unknown = (reason) => ({ script, median: null, p95: null, unknown: reason });
    if (NOT_BENCHED[script]) return unknown(`not benched: ${NOT_BENCHED[script]}`);
    if (!pins[script]) return unknown(`not benched: ${NO_SCRIPT(script)}`);
    const pinned = pins[script](fixtures);
    const { args, input, cwd = repo.root, setup, mutates } = Array.isArray(pinned) ? { args: pinned } : pinned;
    try {
      setup?.(fixtures);
      const baseline = snapshotOf(dirs);
      const baselineHead = git(repo.root, ["rev-parse", "HEAD"]);
      const timing = timeRuns([process.execPath, scriptsDir ? join(scriptsDir, script) : scriptPath(script), ...args], {
        cwd, env: repo.env, input, runs, before: mutates ? () => rewind(baseline, baselineHead) : undefined,
      });
      const failed = timing.exitCodes.filter((code) => code !== 0).length;
      if (failed) return { ...unknown(`failed: exit status ${[...new Set(timing.exitCodes)].join("/")}, non-zero on ${failed} of ${timing.exitCodes.length} runs (${timing.firstFailure})`), exitCodes: timing.exitCodes };
      return { script, median: timing.median, p95: timing.p95, outputBytes: timing.outputBytes, exitCodes: timing.exitCodes };
    } catch (error) {
      return unknown(`not benched: its fixture could not be built (${error.message.split("\n")[0].slice(0, 160)})`);
    } finally {
      rewind(pristine, pristineHead);
    }
  });
}

const BASH_COMMIT = 'git commit -m "x"';
// The hook inputs, one per (event, tool), each also carrying session_id, cwd and hook_event_name.
const HOOK_CASES = [
  { label: "PreToolUse Bash", event: "PreToolUse", tool: "Bash", fields: { tool_input: { command: "ls -la" } } },
  { label: "PreToolUse Bash (commit)", event: "PreToolUse", tool: "Bash", fields: { tool_input: { command: BASH_COMMIT } } },
  { label: "PostToolUse Bash", event: "PostToolUse", tool: "Bash", fields: { tool_input: { command: "ls -la" }, tool_response: { stdout: "", stderr: "" } } },
  { label: "PreToolUse Write", event: "PreToolUse", tool: "Write", fields: { tool_input: { file_path: "notes.txt", content: "x" } } },
  { label: "PreToolUse Read", event: "PreToolUse", tool: "Read", fields: { tool_input: { file_path: "notes.txt" } } },
  { label: "PreToolUse Agent", event: "PreToolUse", tool: "Agent", fields: { tool_input: { description: "bench", prompt: "bench", subagent_type: "devcycle:implementer" } } },
  { label: "PreToolUse AskUserQuestion", event: "PreToolUse", tool: "AskUserQuestion", fields: { tool_input: { questions: [] } } },
  { label: "PostToolUse Agent", event: "PostToolUse", tool: "Agent", fields: { tool_input: { description: "bench", prompt: "bench" }, tool_response: { status: "completed" } } },
  { label: "PostToolUse AskUserQuestion", event: "PostToolUse", tool: "AskUserQuestion", fields: { tool_input: { questions: [] }, tool_response: { answers: { question: "answer" } } } },
  { label: "PreToolUse mcp navigate", event: "PreToolUse", tool: "mcp__claude-in-chrome__navigate", fields: { tool_input: { url: "https://example.invalid" } } },
  { label: "Stop", event: "Stop", tool: null, fields: { stop_hook_active: false, background_tasks: [] } },
  { label: "SubagentStop", event: "SubagentStop", tool: null, fields: { agent_id: "agent1", agent_type: "devcycle:implementer" } },
];

const hookInput = (c, cwd) => JSON.stringify({ session_id: SESSION_ID, cwd, hook_event_name: c.event, ...(c.tool ? { tool_name: c.tool } : {}), ...c.fields });
const hookArgv = (script) => [process.execPath, join(PLUGIN_ROOT, "hooks", script)];

// What the files under `dirs` hold, as one string: two reads differ exactly when a run wrote something.
const contentOf = (dirs) => [...snapshotOf(dirs)].map(([path, bytes]) => `${path} ${createHash("sha1").update(bytes).digest("hex")}`).join("\n");

/**
 * Every hook timed alone with and without an active cycle (the git guard also in a driven one), and
 * the hooks each event's call waits for timed together in the active repo. Each active row says whether
 * the call did anything (`acts`): a sensor that finds nothing to record, or a guard that allows, is
 * timing its no-op path, and `benchActing` times the path that does the work.
 */
async function benchHooks({ runs, only, hooksJson }) {
  const active = makeBenchRepo({ active: true, sessionId: SESSION_ID });
  const idle = makeBenchRepo({ active: false, sessionId: SESSION_ID });
  let driven = null;
  const drivenRepo = () => (driven ??= makeBenchRepo({ active: true, driven: true, sessionId: SESSION_ID }));
  const watched = [active.root, active.env.DEVCYCLE_RUNS_DIR];
  const hooks = [];
  const events = new Map();
  for (const c of HOOK_CASES) {
    const scripts = matchingScripts(hooksJson, c.event, c.tool);
    if (only && !scripts.includes(only)) continue;
    const timeIn = (repo, script, extra) => timeProcess(hookArgv(script), { cwd: repo.root, env: repo.env, input: hookInput(c, repo.root), runs, ...extra });
    for (const script of only ? [only] : scripts) {
      const inActive = timeIn(active, script, { watch: () => contentOf(watched) });
      hooks.push({
        script, event: c.label, active: quote(inActive), idle: quote(timeIn(idle, script)), acts: inActive.changed || inActive.outputBytes > 0,
        driven: script === "block-destructive-git.mjs" ? quote(timeIn(drivenRepo(), script)) : null, outputBytes: inActive.outputBytes,
      });
    }
    const waited = waitedScripts(hooksJson, c.event, c.tool);
    const key = eventKey(c.event, waited);
    if (waited.length && (!only || waited.includes(only)) && !events.has(key)) {
      const parallel = await timeParallel(waited.map(hookArgv), { cwd: active.root, env: active.env, input: hookInput(c, active.root), runs });
      const singles = hooks.filter((h) => h.event === c.label && waited.includes(h.script)).map((h) => h.active.median);
      events.set(key, {
        key, event: c.event, scripts: waited, parallel: quote(parallel),
        sumMedian: singles.reduce((a, b) => a + b, 0), slowestMedian: Math.max(...singles),
      });
    }
  }
  return { hooks, events: [...events.values()] };
}

const recordRows = (repo) => allRecords(repo.recordFile, { mustExist: true, onDamaged: (line, error) => { throw error; } });
const devcycleFile = (repo, name) => join(repo.root, ".devcycle", name);
const askedDeny = ({ stdout }) => stdout.includes('"permissionDecision":"deny"');
const SHELL_TASK = (repo) => ({ id: "bg-bench", kind: "shell", session: hashSession(SESSION_ID), run: repo.runId, stage: "execution", startedAt: "2026-12-20T10:00:00Z" });

// One input per hook that makes it do its work, in an active repo of its own. `before` puts that repo
// back before every run (off the clock), so each run does what the first did; `proves` says what `proof`
// found afterwards, and a hook that left nothing of it behind fails the bench instead of being timed.
const ACTING_CASES = [
  {
    script: "workload-sensor.mjs", label: "PostToolUse Bash (a commit landed)", event: "PostToolUse", tool: "Bash", ahead: true,
    fields: () => ({ tool_input: { command: BASH_COMMIT }, tool_response: { stdout: "", stderr: "" } }),
    before: (repo) => rmSync(devcycleFile(repo, "workload-cursor.json"), { force: true }),
    proves: "wrote a workload row to the run record", proof: (repo) => recordRows(repo).some((row) => row.kind === "workload"),
  },
  {
    script: "process-sensor.mjs", label: "PostToolUse Bash (a background shell started)", event: "PostToolUse", tool: "Bash",
    fields: () => ({ tool_input: { command: "sleep 1 &", run_in_background: true }, tool_response: { stdout: "", stderr: "", backgroundTaskId: "bg-bench" } }),
    before: (repo) => rmSync(stopPaths(devcycleFile(repo, "")).processes, { force: true }),
    proves: "recorded the shell in processes.jsonl", proof: (repo) => readProcesses(devcycleFile(repo, "")).some((entry) => entry.id === "bg-bench"),
  },
  {
    script: "process-sensor.mjs", label: "Stop (a recorded shell is gone)", event: "Stop", tool: null,
    fields: () => ({ stop_hook_active: false, background_tasks: [] }),
    before: (repo) => { rmSync(stopPaths(devcycleFile(repo, "")).processes, { force: true }); recordProcess(devcycleFile(repo, ""), SHELL_TASK(repo)); },
    proves: "retired the missing shell in processes.jsonl", proof: (repo) => readProcesses(devcycleFile(repo, "")).some((entry) => entry.id === "bg-bench" && entry.endedBy === "absent"),
  },
  {
    script: "dispatch-sensor.mjs", label: "SubagentStop (an agent with a transcript)", event: "SubagentStop", tool: null,
    setup: (repo) => writeFileSync(devcycleFile(repo, "agent-transcript.jsonl"), TRANSCRIPT_RECORD),
    fields: (repo) => ({ agent_id: "agent1", agent_type: "devcycle:implementer", agent_transcript_path: devcycleFile(repo, "agent-transcript.jsonl") }),
    proves: "wrote an agent-depth row to the run record", proof: (repo) => recordRows(repo).some((row) => row.kind === "agent-depth"),
  },
  {
    script: "leftover-sensor.mjs", label: "PostToolUse Bash (past its 30 s throttle)", event: "PostToolUse", tool: "Bash",
    fields: () => ({ tool_input: { command: "ls -la" }, tool_response: { stdout: "", stderr: "" } }),
    before: (repo) => rmSync(devcycleFile(repo, "leftovers-reported.json"), { force: true }),
    proves: "wrote leftovers-reported.json for the run", proof: (repo) => readJson(devcycleFile(repo, "leftovers-reported.json")).run === repo.runId,
  },
  {
    script: "stop-guard.mjs", label: "PreToolUse Read (during a /devcycle:stop)", event: "PreToolUse", tool: "Read",
    fields: () => ({ tool_input: { file_path: "notes.txt" } }),
    before: (repo) => writeFileSync(stopPaths(devcycleFile(repo, "")).request, JSON.stringify({ requestedAt: new Date().toISOString(), sessions: [hashSession(SESSION_ID)] })),
    proves: "denied the call and wrote its stop-ack line", proof: (repo, run) => askedDeny(run) && readFileSync(stopPaths(devcycleFile(repo, "")).ack, "utf8").includes(hashSession(SESSION_ID)),
  },
  {
    script: "block-destructive-git.mjs", label: "PreToolUse Bash (git stash in a live cycle)", event: "PreToolUse", tool: "Bash",
    fields: () => ({ tool_input: { command: "git stash" } }),
    proves: "denied the call", proof: (_, run) => askedDeny(run),
  },
  {
    script: "dispatch-guard.mjs", label: "PreToolUse Agent (a dispatch with no brief)", event: "PreToolUse", tool: "Agent",
    fields: () => ({ tool_input: { description: "bench", prompt: "bench", subagent_type: "devcycle:implementer" } }),
    proves: "denied the call", proof: (_, run) => askedDeny(run),
  },
  {
    script: "proceed-guard.mjs", label: "Stop (at a Continue boundary, no mark run)", event: "Stop", tool: null,
    setup: (repo) => {
      const statePath = join(repo.root, STATE_REL);
      writeFileSync(statePath, withHandoffRow(readFileSync(statePath, "utf8"), "ready", "2026-12-20T09:00:00Z"));
      const row = { kind: "session-end", runId: repo.runId, sessionHash: hashSession(SESSION_ID), action: "continue", rule: "cost", stage: "execution", ts: "2026-12-20T10:00:00Z" };
      appendFileSync(repo.recordFile, `${JSON.stringify(row)}\n`);
    },
    fields: () => ({ stop_hook_active: false, background_tasks: [] }),
    proves: "blocked the stop", proof: (_, run) => run.stdout.includes('"decision":"block"'),
  },
  {
    script: "block-main-thread-browser.mjs", label: "PreToolUse mcp navigate (main thread)", event: "PreToolUse", tool: "mcp__claude-in-chrome__navigate",
    fields: () => ({ tool_input: { url: "https://example.invalid" } }),
    proves: "denied the call", proof: (_, run) => askedDeny(run),
  },
  {
    script: "answer-recorder.mjs", label: "PostToolUse AskUserQuestion (an answer)", event: "PostToolUse", tool: "AskUserQuestion",
    fields: () => ({ tool_input: { questions: [] }, tool_response: { answers: { question: "answer" } } }),
    proves: "wrote .devcycle/answers.jsonl", proof: (repo) => readFileSync(join(repo.root, ANSWERS_REL), "utf8").includes("answer"),
  },
  {
    script: "answer-recorder.mjs", label: "PreToolUse Write (to answers.jsonl)", event: "PreToolUse", tool: "Write",
    fields: () => ({ tool_input: { file_path: ANSWERS_REL, content: "x" } }),
    proves: "denied the call", proof: (_, run) => askedDeny(run),
  },
];

/** The hook scripts `benchActing` has an acting case for. */
export const actingScripts = () => [...new Set(ACTING_CASES.map((c) => c.script))].sort();

/**
 * Each hook timed on an input that makes it act, in an active repo of its own, with proof that it did:
 * the row it wrote, the file it changed or the decision it gave. A hook that stays inert on that input,
 * or exits non-zero, throws, as the hooks-module bench does for an inert double, so a timing of an early
 * return is never reported as the hook's cost. `cases` and `hooksDir` are the seam a test uses to hand it
 * a hook that does nothing.
 * @returns {Array<{ script: string, event: string, median: number, p95: number, proves: string }>}
 */
export function benchActing({ runs, only = null, cases = ACTING_CASES, hooksDir = join(PLUGIN_ROOT, "hooks") }) {
  return cases.filter((c) => only === null || c.script === only).map((c) => {
    const repo = makeBenchRepo({ active: true, ahead: c.ahead === true, sessionId: SESSION_ID });
    c.setup?.(repo);
    const input = hookInput({ ...c, fields: c.fields(repo) }, repo.root);
    const timing = timeRuns([process.execPath, join(hooksDir, c.script)], { cwd: repo.root, env: repo.env, input, runs, before: c.before ? () => c.before(repo) : undefined });
    const failed = timing.exitCodes.find((code) => code !== 0);
    if (failed !== undefined) throw new Error(`${c.script} exited ${failed} on its acting input (${c.label}): ${timing.firstFailure}`);
    let acted = false;
    try {
      acted = c.proof(repo, timing);
    } catch {
      // A file it should have written is absent: the same as not acting.
    }
    if (!acted) throw new Error(`${c.script} stayed inert on its acting input (${c.label}): it never ${c.proves}, so its timing would measure an early return`);
    return { script: c.script, event: c.label, ...quote(timing), proves: c.proves };
  });
}

function environment() {
  const { machine, node, claude } = mine({ runsDir: makeTempDir("perf-bench-env-") }).env;
  return { machine, node, claude };
}

/**
 * `only` names one hook or one boundary script (`.mjs` optional) and times just that; a hook is timed
 * on its normal and its acting inputs, a boundary script alone.
 * @param {{ runs?: number, only?: string|null, hooksJson: object }} opts
 */
export async function bench({ runs = DEFAULT_RUNS, only = null, hooksJson }) {
  const name = only === null || only.endsWith(".mjs") ? only : `${only}.mjs`;
  const hookNames = new Set(Object.values(hooksJson.hooks ?? {}).flat().flatMap((group) => (group.hooks ?? []).map(scriptOf)));
  const isHook = name !== null && hookNames.has(name);
  const isScript = name !== null && boundaryScripts(PLUGIN_ROOT).includes(name);
  if (name !== null && !isHook && !isScript) throw new Error(`--only names neither a hook nor a boundary script: ${only}`);
  const start = loadavg();
  const env = environment();
  const { hooks, events } = isScript ? { hooks: [], events: [] } : await benchHooks({ runs, only: name, hooksJson });
  const acting = isScript ? [] : benchActing({ runs, only: name });
  const module = name === null ? await benchModule({ runs }) : null;
  const scripts = name === null ? benchScripts({ runs, only: undefined }) : isScript ? benchScripts({ runs, only: [name] }) : null;
  return { env: { ...env, loadavg: { start, end: loadavg() } }, runs, hooks, events, acting, module, scripts };
}

const UNKNOWN = "unknown";
const ms = (v) => (typeof v === "number" ? `${v.toFixed(1)} ms` : UNKNOWN);
const pair = (stat) => (stat ? `${ms(stat.median)} / ${ms(stat.p95)}` : UNKNOWN);
const table = (head, rows) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");

const exitStatus = (codes) => (codes ? `${[...new Set(codes)].join("/")} on ${codes.length} runs` : UNKNOWN);

/** The bench as markdown. Every `null` prints as `unknown`. */
export function renderBench(result) {
  const { env, runs, hooks, events, acting, module: mod, scripts } = result;
  const load = (l) => (l?.length ? l.map((n) => n.toFixed(2)).join(" ") : UNKNOWN);
  const out = [
    "# devcycle bench",
    "",
    `Environment: machine ${env.machine ?? UNKNOWN}; Node ${env.node ?? UNKNOWN}; Claude Code ${env.claude ?? UNKNOWN}. Load average (1, 5, 15 min) at the start ${load(env.loadavg?.start)}, at the end ${load(env.loadavg?.end)}.`,
    `Each figure is median / p95 over ${runs} fresh runs after one discarded warm-up, run by \`node scripts/perf-baseline.mjs bench\`.`,
    "",
    "## Hooks, one at a time",
    "",
    "Active is a cycle at execution with the fixture session joined to it; idle is a repo with no cycle; driven is an unattended session, timed for the git guard only. Path says what the active call did: `no-op` is the early return a normal call takes (it wrote nothing and printed nothing), `acts` is a call that changed a file or gave a decision. The acting path of every hook is timed below.",
    "",
    table(["Hook", "Event", "Path", "Active", "Idle", "Driven", "Output bytes"], hooks.map((h) => [h.script, h.event, h.acts === undefined ? UNKNOWN : h.acts ? "acts" : "no-op", pair(h.active), pair(h.idle), pair(h.driven), String(h.outputBytes ?? UNKNOWN)])),
    "",
    "## Hooks, acting path",
    "",
    "Each hook on an input that makes it act, in an active repo of its own. A hook that did not do what the last column says fails the bench, so none of these is the time of an early return.",
    "",
    table(["Hook", "Input", "Active (median / p95)", "Proof the hook acted"], (acting ?? []).map((a) => [a.script, a.event, pair(a), a.proves])),
    "",
    "## Hook events, all matching hooks at once",
    "",
    "The tool call waits for every matching hook not registered `async`, so an event costs the parallel figure; the sum and the slowest hook alone are for comparison.",
    "",
    table(["Event", "Hooks", "Sum (median)", "Slowest (median)", "Parallel (median / p95)"], events.map((e) => [e.event, e.scripts.join(", "), ms(e.sumMedian), ms(e.slowestMedian), pair(e.parallel)])),
    "",
    "## Hooks module",
    "",
  ];
  if (!mod) out.push(UNKNOWN);
  else {
    out.push(table(["Handler", "In process (median / p95)"], mod.handlers.map((h) => [h.event, pair(h)])), "",
      table(["mod-sink mode", "Fresh process (median / p95)"], mod.sink.map((s) => [s.mode, pair(s)])), "",
      `The harness's own dispatch around the module: ${UNKNOWN} (not measurable offline).`);
  }
  out.push("", "## Boundary scripts", "");
  out.push(!scripts ? UNKNOWN : [
    "Each script runs with the arguments its stage gives it, against the active fixture. One that cannot run offline, or that exits non-zero on any run, is listed with the reason and no time.",
    "",
    table(["Script", "Fresh process (median / p95)", "Exit status", "Note"], scripts.map((s) => [s.script, s.median === null ? UNKNOWN : pair(s), exitStatus(s.exitCodes), s.unknown ?? ""])),
  ].join("\n"), "");
  return out.join("\n");
}
