// The timing bench behind `perf-baseline.mjs bench` (#650): what devcycle's own machinery costs per
// call, each measured as fresh processes (the hooks, the mod-sink and the boundary scripts) or in
// process (the nine handlers of the hooks module), with and without an active cycle. Every process
// runs in a throwaway git repository with its own run-record directory, so nothing here reads or
// writes the real ~/.claude, and a bench spends nothing: no model call, no network.
//
// Matching hooks of one event run in parallel and the tool call waits until all of them finish (the
// hooks reference, code.claude.com/docs/en/hooks), so an event costs its slowest hook plus the
// start-up contention of the others. The bench therefore times each event's whole hook set at once
// (`parallel`) beside each hook alone, and `mine --bench` charges a call that parallel median.
//
// Not measurable offline, and so reported as unknown: the harness's own dispatch around the hooks
// module (`harnessDispatchMs`), and a hook's cost when Claude Code itself spawns it.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { median } from "./doctor.mjs";
import { acquireDriveLock, driveTokenHash } from "./drive-lock.mjs";
import { mine } from "./perf-mine.mjs";
import { ROSTER } from "./resolve-knobs.mjs";
import { gitToplevel, hashSession, recordPath } from "./run-record.mjs";
import { makeTempDir } from "./temp-dir.mjs";
import platform from "../workflows/lib/platform.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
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

/**
 * The script basenames of an event's `hooks/hooks.json` entries that fire for `toolName`, in file
 * order. `*` and a missing matcher match every tool; any other matcher is a regex over the whole
 * name. Stop and SubagentStop carry no tool, so they take every entry.
 */
export function matchingScripts(hooksJson, hookEvent, toolName) {
  const toolless = hookEvent === "Stop" || hookEvent === "SubagentStop";
  return (hooksJson.hooks?.[hookEvent] ?? []).flatMap((group) => {
    const matcher = group.matcher ?? "*";
    const fires = toolless || matcher === "*" || (toolName !== null && new RegExp(`^(?:${matcher})$`).test(toolName));
    return fires ? (group.hooks ?? []).map(scriptOf).filter(Boolean) : [];
  });
}

/**
 * The hook time a stage's calls cost: each call its event's parallel median, per `eventKey`. Unknown
 * (null) as soon as one event a call needs was never benched.
 */
export function hooksMs(toolCalls, counts, bench, hooksJson) {
  const medians = new Map(bench.events.map((e) => [e.key, e.parallel.median]));
  let total = 0;
  const charge = (hookEvent, tool, calls) => {
    const scripts = matchingScripts(hooksJson, hookEvent, tool);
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
  const out = spawnSync("git", ["-c", "user.name=bench", "-c", "user.email=bench@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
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
 */
export function makeBenchRepo({ active, driven = false, sessionId }) {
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
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const runId = randomBytes(8).toString("hex");
  mkdirSync(join(root, ".devcycle"));
  const statePath = join(root, ".devcycle", "state.md");
  writeFileSync(statePath, [
    "# devcycle state", "- format: 2", "- stage: execution", `- root: ${root}`, `- branch: ${branch} (cut from ${branch} at ${sha.slice(0, 7)})`,
    "- request: bench", "- kind: chore", "- size: none", "- scope: none", "- audit: none", "- diagnosis: none", "- spec: none",
    "- plan: docs/plan.md", "- plan-counts: planned=1 waves=1", "- ledger: .devcycle/ledger.md", "- checklist: none", `- run: ${runId}`,
    "- configured: no", "- updated: 2026-12-20T10:00:00Z", "",
  ].join("\n"));
  writeFileSync(join(root, ".devcycle", "ledger.md"), `Plan: \`docs/plan.md\`\nRun: \`${runId}\`\nBranch: \`${branch}\` (cut from \`${branch}\` at \`${sha.slice(0, 7)}\`)\nProfile: \`standard\` (evidence tail 40 lines)\n\n`);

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
  return { root, runId, env };
}

// One timed run per sample; `exitCode` is the last run's, which `timeProcess` leaves out of its shape.
function timeRuns(argv, { cwd, env, input, runs }) {
  const [file, ...args] = argv;
  const once = () => {
    const t0 = nowMs();
    const out = spawnSync(file, args, { cwd, env, input: input ?? "", encoding: "utf8", windowsHide: true });
    return { ms: nowMs() - t0, out };
  };
  once();
  const samples = [];
  let last;
  for (let i = 0; i < runs; i++) {
    last = once();
    samples.push(last.ms);
  }
  return { samples, ...statsOf(samples), outputBytes: Buffer.byteLength(last.out.stdout ?? ""), exitCode: last.out.status };
}

/**
 * Times `argv` as a fresh process: one warm-up run is discarded, then `runs` timed ones.
 * @returns {{ samples: number[], median: number, p95: number, outputBytes: number }}
 */
export function timeProcess(argv, opts) {
  const { exitCode, ...timing } = timeRuns(argv, opts);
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

function engineDouble(repo) {
  const calls = { status: 0, run: 0 };
  const stateFile = join(repo.root, ".devcycle", "state.md");
  const read = (path) => readFileSync(path, "utf8");
  const $ = {
    session: {
      version: async () => ({ version: "2.1.292", base: "2.1.292" }),
      cwd: async () => repo.root,
      id: async () => SESSION_ID,
      surfaces: async () => ["terminal"],
    },
    env: { get: async () => undefined },
    fs: {
      exists: async (path) => path === stateFile || path === join(repo.root, ".git"),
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
  const sink = join(ROOT, "hooks", "mod-sink.mjs");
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

/** The sorted `<name>.mjs` of every `${CLAUDE_PLUGIN_ROOT}/scripts/<name>.mjs` the stages' prose invokes. */
export function boundaryScripts(repoRoot) {
  const names = new Set();
  for (const dir of ["commands", "playbooks", "references"]) {
    for (const file of readdirSync(join(repoRoot, dir)).filter((f) => f.endsWith(".md"))) {
      for (const [, name] of readFileSync(join(repoRoot, dir, file), "utf8").matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/([a-z0-9-]+)\.mjs/g)) names.add(`${name}.mjs`);
    }
  }
  return [...names].sort();
}

// What a boundary script is timed with, against the active bench repo's fixtures (see `scriptFixtures`).
const SCRIPT_ARGS = {
  "stage-entry.mjs": () => ["planning"],
  "handoff-mark.mjs": (f) => ["--state", f.state, "--pending"],
  "depth-probe.mjs": (f) => ["--transcript", f.transcript, "--stage", "execution"],
  "run-record.mjs": (f) => ["append", "--run", f.runId, "--kind", "session", "--sessionId", SESSION_ID, "--stage", "execution"],
  "wave-setup.mjs": (f) => ["--state", f.state],
  "plan-check.mjs": (f) => [f.plan, f.root],
  "resume-check.mjs": (f) => ["--state", f.state],
  "stage-log.mjs": (f) => ["log", "--state", f.state, "--stage", "execution", "--key", "bench", "--data", "{}"],
  "read-section.mjs": () => ["references/delegation.md", "return-envelopes"],
  "resolve-knobs.mjs": () => ROSTER.flatMap(({ key }) => [`--${key}`, ""]),
  "find-state-files.mjs": (f) => ["--dir", f.root],
  "capture-evidence.mjs": () => ["--task", "1", "--phase", "before", "--cmd", "true"],
};

// A script that needs more than the repo and the filesystem says so: its time would be the network's,
// `gh`'s or a model's, or it reads the person's whole ~/.claude corpus.
const NOT_OFFLINE = {
  "issue-intake.mjs": "needs gh and the network", "issue-triage.mjs": "needs gh and the network", "pr-review-intake.mjs": "needs gh and the network",
  "pr-review-post.mjs": "needs gh and the network", "pr-diff-anchor.mjs": "needs gh and the network", "platform-sources.mjs": "needs the network",
  "on-device-launch.mjs": "starts a claude session", "drive-execution.mjs": "starts claude sessions",
  "doctor.mjs": "reads the person's whole ~/.claude corpus", "dream.mjs": "reads the person's whole ~/.claude corpus",
};

const ONE_TASK_PLAN = [
  "# Bench plan", "", "**Verification gate:** `true`", "", "### Task 1: Only task", "**Files:**", "- Create: src/a.mjs",
  "**Interfaces:** none", "**Dependencies:** none (completely independent)", "**Evidence:** convention (`true`)", "**Quality constraints:** none", "**Lessons:**", "",
  "- [ ] Run `true` — expect exit 0.", "", "## Dispatch Map", "", "- Wave 1: Task 1 (file-disjoint)", "",
].join("\n");

// The plan and transcript the scripts above read, written into the bench repo.
function scriptFixtures(repo) {
  mkdirSync(join(repo.root, "docs"), { recursive: true });
  const plan = join(repo.root, "docs", "plan.md");
  writeFileSync(plan, ONE_TASK_PLAN);
  const transcript = join(repo.root, ".devcycle", "transcript.jsonl");
  writeFileSync(transcript, TRANSCRIPT_RECORD);
  return { root: repo.root, runId: repo.runId, state: join(repo.root, ".devcycle", "state.md"), plan, transcript };
}

/**
 * Each boundary script (or the names in `only`) timed as a fresh `node scripts/<name>` process in an
 * active bench repo. One that needs more than the repo, has no pinned arguments, or fails with them
 * reads unknown, with the reason.
 * @returns {Array<{ script: string, median: number|null, p95: number|null, unknown?: string }>}
 */
export function benchScripts({ runs, only }) {
  const repo = makeBenchRepo({ active: true, sessionId: SESSION_ID });
  const fixtures = scriptFixtures(repo);
  return (only ?? boundaryScripts(ROOT)).map((script) => {
    const unknown = (reason) => ({ script, median: null, p95: null, unknown: reason });
    if (NOT_OFFLINE[script]) return unknown(NOT_OFFLINE[script]);
    if (!SCRIPT_ARGS[script]) return unknown(NO_SCRIPT(script));
    const timing = timeRuns([process.execPath, join(ROOT, "scripts", script), ...SCRIPT_ARGS[script](fixtures)], { cwd: repo.root, env: repo.env, runs });
    return timing.exitCode === 0 ? { script, median: timing.median, p95: timing.p95 } : unknown(`exited ${timing.exitCode} with its pinned arguments`);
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
const hookArgv = (script) => [process.execPath, join(ROOT, "hooks", script)];

/**
 * Every hook timed alone with and without an active cycle (the git guard also in a driven one), and
 * each event's whole hook set timed together in the active repo.
 */
async function benchHooks({ runs, only, hooksJson }) {
  const active = makeBenchRepo({ active: true, sessionId: SESSION_ID });
  const idle = makeBenchRepo({ active: false, sessionId: SESSION_ID });
  let driven = null;
  const drivenRepo = () => (driven ??= makeBenchRepo({ active: true, driven: true, sessionId: SESSION_ID }));
  const hooks = [];
  const events = new Map();
  for (const c of HOOK_CASES) {
    const scripts = matchingScripts(hooksJson, c.event, c.tool);
    if (only && !scripts.includes(only)) continue;
    const timeIn = (repo, script) => timeProcess(hookArgv(script), { cwd: repo.root, env: repo.env, input: hookInput(c, repo.root), runs });
    for (const script of only ? [only] : scripts) {
      const inActive = timeIn(active, script);
      hooks.push({
        script, event: c.label, active: quote(inActive), idle: quote(timeIn(idle, script)),
        driven: script === "block-destructive-git.mjs" ? quote(timeIn(drivenRepo(), script)) : null, outputBytes: inActive.outputBytes,
      });
    }
    const key = eventKey(c.event, scripts);
    if (scripts.length && !events.has(key)) {
      const parallel = await timeParallel(scripts.map(hookArgv), { cwd: active.root, env: active.env, input: hookInput(c, active.root), runs });
      const singles = hooks.filter((h) => h.event === c.label && scripts.includes(h.script)).map((h) => h.active.median);
      events.set(key, {
        key, event: c.event, scripts, parallel: quote(parallel),
        sumMedian: singles.reduce((a, b) => a + b, 0), slowestMedian: Math.max(...singles),
      });
    }
  }
  return { hooks, events: [...events.values()] };
}

function environment() {
  const { machine, node, claude } = mine({ runsDir: makeTempDir("perf-bench-env-") }).env;
  return { machine, node, claude };
}

/**
 * @param {{ runs?: number, only?: string|null, hooksJson: object }} opts
 */
export async function bench({ runs = DEFAULT_RUNS, only = null, hooksJson }) {
  const start = loadavg();
  const env = environment();
  const { hooks, events } = await benchHooks({ runs, only, hooksJson });
  const full = only === null;
  const module = full ? await benchModule({ runs }) : null;
  const scripts = full ? benchScripts({ runs, only: undefined }) : null;
  return { env: { ...env, loadavg: { start, end: loadavg() } }, runs, hooks, events, module, scripts };
}

const UNKNOWN = "unknown";
const ms = (v) => (typeof v === "number" ? `${v.toFixed(1)} ms` : UNKNOWN);
const pair = (stat) => (stat ? `${ms(stat.median)} / ${ms(stat.p95)}` : UNKNOWN);
const table = (head, rows) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");

/** The bench as markdown. Every `null` prints as `unknown`. */
export function renderBench(result) {
  const { env, runs, hooks, events, module: mod, scripts } = result;
  const load = (l) => (l?.length ? l.map((n) => n.toFixed(2)).join(" ") : UNKNOWN);
  const out = [
    "# devcycle bench",
    "",
    `Environment: machine ${env.machine ?? UNKNOWN}; Node ${env.node ?? UNKNOWN}; Claude Code ${env.claude ?? UNKNOWN}. Load average (1, 5, 15 min) at the start ${load(env.loadavg?.start)}, at the end ${load(env.loadavg?.end)}.`,
    `Each figure is median / p95 over ${runs} fresh runs after one discarded warm-up, run by \`node scripts/perf-baseline.mjs bench\`.`,
    "",
    "## Hooks, one at a time",
    "",
    "Active is a cycle at execution with the fixture session joined to it; idle is a repo with no cycle; driven is an unattended session, timed for the git guard only.",
    "",
    table(["Hook", "Event", "Active", "Idle", "Driven", "Output bytes"], hooks.map((h) => [h.script, h.event, pair(h.active), pair(h.idle), pair(h.driven), String(h.outputBytes ?? UNKNOWN)])),
    "",
    "## Hook events, all matching hooks at once",
    "",
    "The tool call waits for every matching hook, so an event costs the parallel figure; the sum and the slowest hook alone are for comparison.",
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
  out.push(!scripts ? UNKNOWN : table(["Script", "Fresh process (median / p95)", "Why unknown"], scripts.map((s) => [s.script, s.median === null ? UNKNOWN : pair(s), s.unknown ?? ""])), "");
  return out.join("\n");
}
