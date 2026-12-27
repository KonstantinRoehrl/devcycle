#!/usr/bin/env node
// The driver. Started by /devcycle:continue on a cycle the user opted in at execution start, it walks
// the stages the cycle's `drive:` row allows (scripts/drive-row-core.mjs), one fresh `claude -p`
// session at a time — the session a manual /clear + /devcycle:continue would start — and stands in for
// the user at the boundaries between those sessions only: wave → wave (docs/decisions/README.md,
// 2026-10-13), and, for a row that runs past the waves, execution → branch review → finish
// (2026-12-27). Every gate stops it: a driven session writes .devcycle/drive-stop.json through
// scripts/drive-signal.mjs, and the driver exits 4 with that reason. A signal reaches a session
// through its process group on POSIX; Windows has none, so there a `--stop` is a request file the
// driver polls, and the session's process tree is ended with taskkill.
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import agentCli from "../workflows/lib/agent-cli.js";
import platformLayer from "../workflows/lib/platform.js";
import { defaultBranches, isProtectedBranch } from "./branch-names.mjs";
import { EFFORT_CHOICES, resolveEffort } from "./claude-settings.mjs";
import { parseFlags, requireCount, requireValue } from "./cli-flags.mjs";
import { contextDepth, OVER_BUDGET, windowFor } from "./depth-bands.mjs";
import { claudeProjectsDir, resolveReset, SYNTHETIC_MODEL } from "./depth-probe.mjs";
import { DISPATCH_ENDED, dispatchHealth, recordDeath, sessionSlugDir } from "./dispatch-health.mjs";
import { acquireDriveLock, DRIVE_LOCK_REL, driveLockUnavailable, driveTokenHash, lockNamesState, readDriveLockHolder, readLiveDriveLock, releaseDriveLock } from "./drive-lock.mjs";
import { buildProgress, removeProgress, roundOf, WAIT_KIND, writeProgress } from "./drive-progress.mjs";
import { drivesStage, rowField, stagesOf, stageText } from "./drive-row.mjs";
import { driverTier } from "./drive-watcher.mjs";
import { holderLiveness, LOG_REL, markResultHandled, noProgressEndsAfter, RESULT_REL, STOP_REQUEST_REL, writeCrashedResult, writeDriveResult } from "./drive-result.mjs";
import { readPluginList, surfaceArgs } from "./drive-surface.mjs";
import { stopWindowOpen } from "./stop-files.mjs";
import { follow, statusReport, WATCH_LEVELS, waitForEnd } from "./drive-watch.mjs";
import { atomicWrite } from "./atomic-write.mjs";
import { endingLimit, pendingRetry, rejectedLimit, resetWaitMs, textLimit } from "./usage-limit.mjs";
import { isMain } from "./is-main.mjs";
import { coordinatorRole, describeEscalation, escalationPlanHash, resolveRole } from "./model-policy.mjs";
import { UNREADABLE_PLUGIN_VERSION, installedVersion } from "./verification.mjs";
import { field } from "./md-field.mjs";
import { gitToplevel, hashSession } from "./run-record.mjs";
import { eachRecord } from "./jsonl.mjs";
import { costUSD, PRICING, provisionalCostUSD } from "./pricing.mjs";
import { allowedSet, inSet, ROSTER } from "./resolve-knobs.mjs";
import { now } from "./stamp.mjs";
import { parseDispatchMap, taskFileMap } from "./task-files.mjs";
import { GATE_EVENT, appendRunRecordOnce, ledgerEntries as readLedgerEntries } from "./task-ledger.mjs";
import { ledgerSlotState } from "./ledger-slot.mjs";
import { planProgress } from "./wave-setup.mjs";

const { spawnStreaming, killGroup } = agentCli;

// Measured over 69 execution sessions (2026-10-08): a session holds ~55k tokens before it reads
// anything. A window that puts that in the over-budget band cannot carry a wave.
export const SESSION_START_TOKENS = 55_000;
const STOP_REL = ".devcycle/drive-stop.json";
const LEDGER_REL = ".devcycle/ledger.md";
const REVIEW_REL = ".devcycle/review";
const LEDGER_SLOT = fileURLToPath(new URL("./ledger-slot.mjs", import.meta.url));
const RUN_ID = /^[0-9a-f]{16}$/;
// The last of the three usage-limit signals, after a rejected rate_limit_event and the result
// text: a session silent this long is taken to be held by a limit. DEVCYCLE_DRIVE_IDLE_MS shortens
// it for tests.
const IDLE_LIMIT_MS = Number(process.env.DEVCYCLE_DRIVE_IDLE_MS) || 30 * 60_000;
// How often the drive band's progress file is rewritten while nothing is logged: the band reads a file
// 120 s old as a silent driver. DEVCYCLE_DRIVE_HEARTBEAT_MS shortens it for tests.
const HEARTBEAT_MS = Number(process.env.DEVCYCLE_DRIVE_HEARTBEAT_MS) || 30_000;
// How long a dead dispatch must stay dead, with nothing else live, before the watchdog stops the
// session: the session's own health check gets the first chance.
const WATCHDOG_GRACE_MS = Number(process.env.DEVCYCLE_DRIVE_WATCHDOG_GRACE_MS) || 5 * 60_000;
const DEAD_STATES = new Set(["ended-without-output", "quiet"]);
const DEFAULT_BACKOFF_MS = 5 * 60_000;
export const SIGNAL_GRACE_MS = 10_000;
const { isWindows, repoPath, signalTree, treeTarget } = platformLayer;
// Windows has no signal a --stop can send (process.kill there is TerminateProcess, which would leave the
// session running), so the driver reads the stop request itself this often, in a session and a wait alike.
const STOP_POLL_MS = 1000;
// How long a Windows stop waits for the session to go idle before it ends the session's process tree.
// DEVCYCLE_DRIVE_STOP_GRACE_MS shortens it for tests.
const STOP_GRACE_MS = Number(process.env.DEVCYCLE_DRIVE_STOP_GRACE_MS) || SIGNAL_GRACE_MS;
const IDLE_POLL_MS = 250;
const DETACH_POLL_MS = 50;
// The plugin version this driver started on. A running process keeps its code across an update, so
// each session it starts compares this with its own (scripts/wave-setup.mjs). A version this driver
// could not read goes out as UNREADABLE_PLUGIN_VERSION, which stops each session for a person.
const DRIVER_PLUGIN_VERSION = installedVersion();
// Every wait is a wall-clock deadline checked in slices, so a machine that sleeps through a deadline
// starts the next session on wake. DEVCYCLE_DRIVE_SLICE_MS and DEVCYCLE_DRIVE_CLOCK_FILE (a file
// holding epoch milliseconds) let tests run hours of waiting in milliseconds.
const SLICE_MS = Number(process.env.DEVCYCLE_DRIVE_SLICE_MS) || 60_000;
// A failure that says nothing about the work: an overloaded or unreachable API. An HTTP status decides
// on its own, read from the text only where the stream states none and the text calls it one, so "500
// tokens" is none: a 5xx (529 is overloaded), a 408 or a 429 passes. A refused key, an unknown model or
// a low credit balance fails the same way in every session, and a 400 is taken to. Any other 4xx, such
// as a request too large, came from the one session's transcript, which the next session does not carry.
const API_STATUS = /(?:api error|status(?: code)?|HTTP(?:\/[\d.]+)?):?\s*(\d{3})\b|\b(5\d\d) (?:internal server error|bad gateway|service unavailable|gateway time-?out)\b/i;
const PASSING_4XX = new Set([408, 429]);
const REFUSED_4XX = new Set([401, 403, 404]);
const REFUSED_TEXT = /credit balance|billing|invalid model/i;
// A conversation grown too long can answer with a 400 too, and the next session does not carry it.
const TOO_LONG_TEXT = /prompt is too long/i;
const TRANSIENT_TEXT = /api error|overloaded|connection|timed? ?out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|fetch failed/i;
const AUTH_TEXT = /\/login|not logged in|invalid api key|authentication_error|oauth token (has )?expired/i;
// Minutes before the k-th consecutive transient retry; every later one waits the last figure.
const BACKOFF_MINUTES = [1, 2, 4, 8, 16, 30];
const MID_WAVE_LABEL = "Session ended mid-wave:";
// The ledger events that mean a task moved: a session that adds lines but none of these is churn.
const OUTCOME_EVENTS = new Set(["committed", "report-received", "review-verdict", GATE_EVENT]);
// An implementer's and a reviewer's dispatch: a session whose only lines are these made no progress,
// it sent work out and never saw it back.
const DISPATCH_EVENTS = new Set(["dispatched", "review-round"]);
// A dispatch, or a dispatch that ended without its output: neither moves a task.
const NO_PROGRESS_EVENTS = new Set([...DISPATCH_EVENTS, DISPATCH_ENDED]);
// A request on a model with no price is charged as the dearest priced model, so an estimate never
// falls short.
const DEAREST_MODEL = Object.keys(PRICING.models).reduce((a, b) => (PRICING.models[b].out > PRICING.models[a].out ? b : a));

const KNOWN_FLAGS = {
  "--state": "value",
  "--model": "value",
  "--effort": "value",
  "--max-stalls": "value",
  "--max-churn": "value",
  "--max-backoff": "value",
  "--dry-run": "none",
  "--claude": "value",
  "--check-sandbox": "none",
  "--detach": "none",
  "--stop": "none",
  "--mark-handled": "none",
  "--status": "none",
  "--follow": "none",
  "--wait": "none",
  "--since": "value",
  "--plugins": "value",
  "--level": "value",
};

// The drivePlugins knob's own check, so the flag the start path passes reads exactly as the knob does.
const DRIVE_PLUGINS = ROSTER.find(({ key }) => key === "drivePlugins");

class Exit extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function parseArgs(argv) {
  const { flags } = parseFlags(argv, KNOWN_FLAGS);
  const watches = ["--status", "--follow", "--wait"].filter((f) => f in flags);
  if (watches.length > 1) throw new Error("--status, --follow and --wait are exclusive");
  const since = requireCount(flags, "--since", { min: 0, noun: "a byte offset" });
  if (since !== undefined && watches[0] !== "--follow") throw new Error("--since applies to --follow only");
  const level = requireValue(flags, "--level", `one of ${WATCH_LEVELS.join(" | ")}`);
  if (level !== undefined && watches[0] !== "--follow") throw new Error("--level applies to --follow only");
  if (level !== undefined && !WATCH_LEVELS.includes(level))
    throw new Error(`--level requires one of ${WATCH_LEVELS.join(" | ")}, got ${JSON.stringify(level)}`);
  const pluginsValue = requireValue(flags, "--plugins", allowedSet(DRIVE_PLUGINS));
  const plugins = pluginsValue === undefined ? DRIVE_PLUGINS.fallback : inSet(DRIVE_PLUGINS, pluginsValue);
  if (plugins === null) throw new Error(`--plugins requires ${allowedSet(DRIVE_PLUGINS)}, got ${JSON.stringify(pluginsValue)}`);
  const checkSandbox = "--check-sandbox" in flags;
  const state = requireValue(flags, "--state");
  if (!state && !checkSandbox) throw new Error("--state <path to .devcycle/state.md> is required");
  const effort = requireValue(flags, "--effort", `one of ${EFFORT_CHOICES.join(" | ")}`);
  if (effort !== undefined && !EFFORT_CHOICES.includes(effort))
    throw new Error(`--effort requires one of ${EFFORT_CHOICES.join(" | ")}, got ${JSON.stringify(effort)}`);
  return {
    watch: watches[0] ?? null,
    since: since ?? null,
    level: level ?? "all",
    plugins,
    checkSandbox,
    state,
    model: requireValue(flags, "--model", "a model id"),
    effort,
    maxStalls: requireCount(flags, "--max-stalls") ?? 2,
    maxChurn: requireCount(flags, "--max-churn") ?? 3,
    maxBackoffMs: (requireCount(flags, "--max-backoff", { min: 0 }) ?? 360) * 60_000,
    dryRun: "--dry-run" in flags,
    detach: "--detach" in flags,
    stop: "--stop" in flags,
    markHandled: "--mark-handled" in flags,
    bin: requireValue(flags, "--claude", "an executable") ?? "claude",
  };
}

function readState(statePath) {
  const text = readFileSync(statePath, "utf8");
  const first = (key) => field(text, key)?.split(/\s+/)[0] || null;
  const drive = field(text, "drive") ?? "";
  return {
    stage: first("stage"),
    checklist: field(text, "checklist"),
    spec: first("spec"),
    branch: first("branch"),
    plan: first("plan"),
    run: first("run"),
    opted: /^auto\b/.test(drive),
    model: rowField(drive, "model"),
    effort: rowField(drive, "effort"),
    driveRow: drive,
  };
}

// A ledger another plan or run left is a previous cycle's (references/resume.md), so none of its lines count.
function ledgerEntries(root, { plan, run }) {
  const path = join(root, LEDGER_REL);
  // Read on every stream event: with no ledger yet, the slot is not judged, which would list every per-task file.
  if (!plan || !existsSync(path) || ledgerSlotState({ root, plan, run }) === "stale") return [];
  return readLedgerEntries(path);
}

const progressOf = (entries) => ({
  lines: entries.length,
  advanced: entries.filter((e) => !NO_PROGRESS_EVENTS.has(e.event)).length,
  committed: entries.filter((e) => e.event === "committed").length,
  outcomes: entries.filter((e) => OUTCOME_EVENTS.has(e.event)).length,
});

// The `task=branch` lines of this cycle's spec, so an earlier cycle's rounds are not counted; 0 before any.
const reviewRoundOf = (entries, spec) => roundOf(entries.filter((e) => e.task === "branch" && e.ref === spec));

// Each name carries the file's mtime, so a result written again counts. An underscore marks the review
// engine's bookkeeping (workflows/lib/result-store.js), of which only the refutation's file is a result.
function reviewResults(root) {
  const rounds = listed(join(root, REVIEW_REL), (entry) => entry.isDirectory() && entry.name.startsWith("round-"));
  const result = (entry) => entry.name.endsWith(".json") && (!entry.name.startsWith("_") || entry.name === "_refutation.json");
  return rounds.flatMap((dir) => listed(dir, result)).map((path) => `${path}@${statSync(path).mtimeMs}`);
}

// What a session started at `stage` can move, read before and after it. Past the waves the ledger no
// longer carries the work: a review fix is a commit, a lens or a refutation leaves a result file, and
// finish only commits.
function reachOf(ctx, stage, ledger) {
  const counted = stage === "finish" ? { advanced: 0, outcomes: 0 } : ledger;
  return {
    stage: readState(ctx.statePath).stage,
    advanced: counted.advanced,
    outcomes: counted.outcomes,
    commits: stage === "execution" ? 0 : Number(git(ctx.root, ["rev-list", "--count", "HEAD"])),
    results: stage === "branch-review" ? reviewResults(ctx.root) : [],
  };
}

// An outcome is progress too; a result file, or a ledger line that is no outcome, is progress alone.
function movement(from, to) {
  const outcome = to.stage !== from.stage || to.commits > from.commits || to.outcomes > from.outcomes;
  const advanced = outcome || to.advanced > from.advanced || to.results.some((name) => !from.results.includes(name));
  return { advanced, outcome };
}

// The current wave is the first Dispatch-Map wave holding an uncommitted task; those tasks are in
// flight, and so is any later wave's uncommitted task the ledger already names (wave-setup.mjs
// dispatches by readiness). Their Files blocks are where a crashed session's implementer edits may
// still sit.
export function inFlightFiles(planText, entries) {
  const committed = new Set(entries.filter((e) => e.event === "committed").map((e) => String(e.task)));
  const started = new Set(entries.map((e) => String(e.task)));
  const filesOf = taskFileMap(planText);
  const waves = [...(parseDispatchMap(planText) ?? new Map())].sort(([a], [b]) => a - b);
  for (const [wave, tasks] of waves) {
    const open = tasks.filter((t) => !committed.has(String(t)));
    if (!open.length) continue;
    const early = waves.filter(([w]) => w > wave).flatMap(([, later]) => later).filter((t) => !committed.has(String(t)) && started.has(String(t)));
    return { wave, files: new Set([...open, ...early].flatMap((t) => [...(filesOf.get(t) ?? [])])) };
  }
  return { wave: null, files: new Set() };
}

// #351: a dirty tracked path an in-flight task writes is a crashed session's edit, and stays. One a
// task still to come writes would be overwritten or committed under it, so it refuses the start,
// naming the lowest such task. Any other path is no task's to touch, and is left alone.
export function classifyTrackedChanges(planText, entries, paths) {
  const committed = new Set(entries.filter((e) => e.event === "committed").map((e) => String(e.task)));
  const inFlight = inFlightFiles(planText, entries).files;
  const remaining = [...taskFileMap(planText)].filter(([task]) => !committed.has(String(task))).sort(([a], [b]) => a - b);
  const refused = [];
  const leftAlone = [];
  for (const path of paths) {
    if (inFlight.has(path)) continue;
    const owner = remaining.find(([, files]) => files.has(path));
    if (owner) refused.push({ path, task: String(owner[0]) });
    else leftAlone.push(path);
  }
  return { refused, leftAlone };
}

function git(root, args) {
  const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
}

function trackedChanges(root) {
  const r = spawnSync("git", ["-C", root, "status", "--porcelain=v1", "-z", "--untracked-files=no"], { encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Exit(3, `git status failed in ${root}: ${(r.stderr ?? "").trim()}`);
  const tokens = r.stdout.split("\0").filter(Boolean);
  const paths = [];
  for (let i = 0; i < tokens.length; i++) {
    paths.push(tokens[i].slice(3));
    // A rename or copy carries its source path as the next token.
    if (/^[RC]/.test(tokens[i])) paths.push(tokens[++i]);
  }
  return paths.filter((p) => !p.startsWith(".devcycle/"));
}

// Claude Code's Bash sandbox lets a command write in the checkout but not under ~/.claude, and a
// driver started inside it would start every session sandboxed too.
function sandboxed() {
  const dir = join(homedir(), ".claude", "devcycle");
  const probe = join(dir, `.drive-probe-${process.pid}`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(probe, "");
    rmSync(probe, { force: true });
    return false;
  } catch {
    return true;
  }
}

// The variables a driven session's env never carries over from the driver's: the subagent model and
// effort overrides docs/platform-notes.md § (s) removes from it; what each does is row
// `subagent-model-precedence` of references/platform-sources.md § Facts.
export const SCRUBBED_ENV = Object.freeze(["CLAUDE_CODE_SUBAGENT_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL_FORCE", "CLAUDE_CODE_SUBAGENT_EFFORT"]);

// The coordinator is the model a driven session runs on. The ceiling is the model the user opted in on;
// the policy names each stage's role, and a tier below the ceiling is used only if it has a known window.
export function pickCoordinator({ ceiling, override, stage = "execution", refuse = modelRefusal }) {
  if (override) return { model: override, refusal: refuse(override) };
  const { model } = resolveRole(coordinatorRole(stage), { ceiling, driven: true });
  if (model !== ceiling && refuse(model) === null) return { model, refusal: null };
  return { model: ceiling, refusal: refuse(ceiling) };
}

function modelRefusal(model) {
  const w = windowFor(model);
  if (!w) return `no context window is known for ${model} — add it to scripts/pricing.mjs`;
  if (SESSION_START_TOKENS / w.window >= OVER_BUDGET)
    return `${model}'s ${w.window}-token window puts a session start (~${SESSION_START_TOKENS} tokens) in the over-budget band`;
  return null;
}

const heldBy = (h) =>
  `a driver already runs for this checkout (pid ${h.pid}, log ${h.log}) — stop it, or wait for it to end; ` +
  `if pid ${h.pid} is no longer running (after a reboot, say), remove ${DRIVE_LOCK_REL}`;

const SANDBOX_REFUSAL =
  "the Claude Code Bash sandbox blocks ~/.claude — /devcycle:continue retries the start outside the sandbox through a " +
  'permission prompt; from a terminal, use one that is not a Claude Code session ("!" runs inside the session)';

// --effort beats the row's effort=, and a row written before effort= was recorded is resolved here
// from the settings, never written back (docs/decisions/README.md, 2026-10-25).
function driveEffort(root, state, opts, model) {
  const override = `pass --effort <${EFFORT_CHOICES.join("|")}>`;
  if (opts.effort) return opts.effort;
  if (state.effort) {
    if (!EFFORT_CHOICES.includes(state.effort))
      throw new Exit(3, `the drive row records effort=${state.effort}, not one of ${EFFORT_CHOICES.join(", ")} — ${override}`);
    return state.effort;
  }
  const { effort, problem } = resolveEffort({ env: process.env, cwd: root, model });
  if (effort === null) throw new Exit(3, `the effort level cannot be resolved: ${problem} — correct it, or ${override}`);
  return effort;
}

// Why a run whose row is `row` starts no session at `stage`. A stage the row names but still refuses is
// finish after an on-device check.
function notDriven(row, stage) {
  const stages = stagesOf(row);
  return stages.includes(stage)
    ? `the state is at ${stageText(stage)} after an on-device check, which stays yours — run /devcycle:continue`
    : `the state is at stage ${stage}, not ${stages.join(", ")}`;
}

function checkEnvironment(root, state, opts) {
  if (!state.opted)
    throw new Exit(3, "the state file has no `drive: auto` row — run /devcycle:continue and answer Start unattended");
  if (!drivesStage(state.driveRow, state.stage, state.checklist)) throw new Exit(3, notDriven(state.driveRow, state.stage));
  if (!RUN_ID.test(state.run ?? "")) throw new Exit(3, "the state file names no run id, so no drive record could be written");
  if (!state.model && !opts.model) throw new Exit(3, "no model: the drive row records none and --model is absent");
  const current = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (current !== state.branch) throw new Exit(3, `the checkout is on ${current}, but the state records ${state.branch}`);
  if (!defaultBranches(root).length)
    throw new Exit(3, "cannot resolve the default branch to keep cycle work off it — set origin/HEAD (`git remote set-head origin --auto`) or `git config init.defaultBranch <name>`");
  if (isProtectedBranch(root, current))
    throw new Exit(3, `${current} is the default or an integration branch — cycle work runs on a topic branch`);
  let planText;
  try {
    planText = readFileSync(join(root, state.plan), "utf8");
  } catch {
    throw new Exit(3, `the plan ${state.plan} cannot be read`);
  }
  if (ledgerSlotState({ root, plan: state.plan, run: state.run }) === "stale")
    throw new Exit(3, `the ledger slot holds files of another plan or run — archive them first: node "${LEDGER_SLOT}" --state "${resolve(opts.state)}" --reset`);
  const { refused, leftAlone } = classifyTrackedChanges(planText, ledgerEntries(root, state), trackedChanges(root));
  if (refused.length) {
    const each = refused.map(({ path, task }) => `${path}: commit, stash or revert it — task ${task} writes this file`);
    throw new Exit(3, `tracked changes a remaining task would overwrite: ${each.join("; ")}`);
  }
  const ceiling = state.model ?? opts.model;
  // Settled for every stage now: a model that cannot be used refuses the start, never ends a run midway.
  const models = new Map(stagesOf(state.driveRow).map((stage) => {
    const { model, refusal } = pickCoordinator({ ceiling, override: opts.model, stage });
    if (refusal) throw new Exit(3, refusal);
    return [stage, model];
  }));
  const model = models.get(state.stage);
  const effort = driveEffort(root, state, opts, model);
  const unavailable = driveLockUnavailable();
  if (unavailable) throw new Exit(3, unavailable);
  if (sandboxed()) throw new Exit(3, SANDBOX_REFUSAL);
  const escalationNote = describeEscalation({ driveRow: state.driveRow ?? "", planHash: escalationPlanHash(planText) });
  return { ceiling, model, models, driveRow: state.driveRow, effort, planText, plan: state.plan, run: state.run, leftAlone, escalationNote };
}

function release(ctx) {
  if (ctx.lock) releaseDriveLock(ctx.root, ctx.lock);
  ctx.lock = null;
}

// Fail closed: every refusal exits 3 and leaves no lock behind — and leaves the last run's result and
// a stop request where they are, since only a run that starts supersedes them. The checks come
// before the lock, so a lock naming a driver means its pre-flight passed, which detach relies on.
function preflight(opts, { readList = true } = {}) {
  let statePath;
  try {
    statePath = realpathSync(resolve(opts.state));
  } catch {
    throw new Exit(3, `no state file at ${opts.state}`);
  }
  if (basename(dirname(statePath)) !== ".devcycle") throw new Exit(2, "--state must name a .devcycle/state.md");
  const root = dirname(dirname(statePath));
  // The token proves to wave-setup.mjs that a session was started by this driver; the lock keeps
  // only its hash, and only the sessions this driver starts are handed the token itself.
  // stateRel goes into each session's prompt, which a driven session pastes unquoted into Git Bash, where
  // a backslash is an escape; lockNamesState resolves either form.
  const ctx = { root, statePath, stateRel: repoPath(root, statePath), lock: null, session: null, progressed: false, token: randomBytes(16).toString("hex") };
  const holder = readLiveDriveLock(root);
  if (holder) throw new Exit(3, heldBy(holder));
  Object.assign(ctx, checkEnvironment(root, readState(statePath), opts));
  // Read once per run, before the lock, so --dry-run's command is the argv a session gets.
  if (readList) ctx.surface = surfaceArgs({ drivePlugins: opts.plugins, list: readPluginList({ bin: opts.bin, cwd: root }) });
  if (opts.dryRun) return ctx;
  const got = acquireDriveLock(root, { statePath: ctx.stateRel, logPath: LOG_REL, tokenHash: driveTokenHash(ctx.token) });
  if (!got.ok) throw new Exit(3, heldBy(got.holder));
  ctx.lock = got.lock;
  // Only once no live driver remains, which a racing --stop or a result being written could belong to.
  markResultHandled(root);
  rmSync(join(root, STOP_REQUEST_REL), { force: true });
  if (ctx.leftAlone.length) {
    const log = makeLog(root);
    log(`${ctx.leftAlone.length} tracked change(s) no remaining task writes are left alone`);
    for (const path of ctx.leftAlone) log(path);
  }
  return ctx;
}

export function sessionArgs(ctx) {
  const args = ["-p", `/devcycle:continue --drive ${ctx.stateRel}`, "--model", ctx.model];
  if (ctx.effort !== "default") args.push("--effort", ctx.effort);
  args.push("--permission-mode", "auto", "--output-format", "stream-json", "--verbose", ...ctx.surface.args);
  return args;
}

export function childEnv(ctx, pluginVersion = DRIVER_PLUGIN_VERSION) {
  const env = { ...process.env, DEVCYCLE_DRIVE_TOKEN: ctx.token, DEVCYCLE_DRIVER_PLUGIN_VERSION: pluginVersion || UNREADABLE_PLUGIN_VERSION };
  // agent-cli's claudeStructured sets DEVCYCLE_NESTED_RUN for its own children, and a driver
  // started from one of them inherits it; a driven session that kept it would run with the hooks
  // module inert — no agent tracing. CLAUDECODE is there because
  // /devcycle:continue starts the driver from inside its own session.
  delete env.DEVCYCLE_NESTED_RUN;
  delete env.CLAUDECODE;
  // CLAUDE_CODE_EFFORT_LEVEL would take away a subagent's per-dispatch effort, and --effort alone sets
  // the session's: row `agent-effort-parameter` of references/platform-sources.md § Facts. CLAUDE_EFFORT
  // is only output, set in a session's Bash and hook children, and would misreport the effort if it stayed.
  delete env.CLAUDE_CODE_EFFORT_LEVEL;
  delete env.CLAUDE_EFFORT;
  // Claude Code reads these to override a subagent's model and effort, which would bypass the policy's
  // dispatch choice (references/model-routing.md).
  for (const name of SCRUBBED_ENV) delete env[name];
  // Headless -p stops background subagents 10 minutes after the last turn (docs/platform-notes.md § (p)).
  env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS = "0";
  return env;
}

// killGroup is safe only while the child is unreaped (workflows/lib/agent-cli.js).
function stopSession(handle) {
  if (handle && handle.child.exitCode === null && handle.child.signalCode === null) killGroup(handle.child);
}

// Stream-json repeats a request's assistant event once per content block and reports its output
// tokens before they are generated. So a request is priced once, with its output taken as no less
// than half the characters it streamed or logged: an over-count rather than an under-count.
function estimateUsd(requests, sessionModel) {
  let usd = 0;
  for (const { usage, model = sessionModel, chars } of requests.values()) {
    const priced = { ...usage, output_tokens: Math.max(usage.output_tokens ?? 0, Math.ceil(chars / 2)) };
    usd += costUSD(priced, model) ?? provisionalCostUSD(priced, model)?.dollars ?? costUSD(priced, DEAREST_MODEL);
  }
  return usd;
}

// A request seen more than once keeps the usage of whichever record counts more output.
const moreOutput = (a, b) => ((b.output_tokens ?? 0) > (a.output_tokens ?? 0) ? b : a);

function tallyRequest(requests, message) {
  if (!message?.usage) return;
  const key = message.id ?? Symbol("unnamed request");
  const request = requests.get(key) ?? { usage: message.usage, model: message.model, chars: 0 };
  request.usage = moreOutput(request.usage, message.usage);
  request.chars += JSON.stringify(message.content ?? []).length;
  requests.set(key, request);
}

// A folder that is missing or cannot be listed adds no transcript.
function listed(dir, pick) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter(pick).map((entry) => join(dir, entry.name));
  } catch {
    return [];
  }
}

// <projects>/<slug>/<session>.jsonl, then each agent's agent-<id>.jsonl: a subagent's in
// <session>/subagents/, a Workflow agent's in <session>/subagents/workflows/<run>/. The
// slug is found by the session id rather than derived from the checkout's path, whose escaping
// is Claude Code's to change.
function sessionTranscripts(sessionId) {
  const slugDir = sessionSlugDir(sessionId);
  if (!slugDir) return [];
  const agents = join(slugDir, sessionId, "subagents");
  const folders = [agents, ...listed(join(agents, "workflows"), (entry) => entry.isDirectory())];
  const transcript = (entry) => entry.name.startsWith("agent-") && entry.name.endsWith(".jsonl");
  return [join(slugDir, `${sessionId}.jsonl`), ...folders.flatMap((dir) => listed(dir, transcript))];
}

// Claude Code appends these transcripts as a session runs, so they outlive a killed one, and they
// hold what the stream lacks: the main session's final output counts, and any subagent or Workflow
// agent request the stream did not carry. A request is logged once per content block. A subagent's rows carry the
// output count from before it generated anything (Claude Code 2.1.296), so, as for the stream, the
// characters it logged are what floor its output.
function tallyTranscripts(requests, sessionId) {
  if (!/^[A-Za-z0-9-]+$/.test(sessionId ?? "")) return;
  const logged = new Map();
  const visit = (r) => {
    if (r.type === "assistant" && r.message?.id) tallyRequest(logged, r.message);
  };
  for (const file of sessionTranscripts(sessionId)) {
    try {
      eachRecord(file, visit, { lineFilter: (line) => line.includes('"usage"') });
    } catch {
      // An unreadable transcript leaves the estimate to the stream.
    }
  }
  // A request the stream carried too is priced once, on whichever record of it says more.
  for (const [id, request] of logged) {
    const known = requests.get(id);
    if (!known) requests.set(id, request);
    else {
      known.usage = moreOutput(known.usage, request.usage);
      known.chars = Math.max(known.chars, request.chars);
    }
  }
}

// Only devcycle's own errors stop a session; an entry that names no plugin is counted, not guessed away.
const devcycleErrors = (errors) =>
  errors.filter((err) => {
    const name = err?.plugin ?? err?.name;
    return typeof name !== "string" || /^devcycle(@|$)/.test(name);
  });

// The status the stream states (row `result-failure-fields` of references/platform-sources.md § Facts),
// else the one the text names.
function failureStatus({ result, resultText, retry }) {
  if (typeof result.api_error_status === "number") return result.api_error_status;
  if (typeof retry?.error_status === "number") return retry.error_status;
  const match = resultText.match(API_STATUS);
  return Number(match?.[1] ?? match?.[2]);
}

// "transient" backs off, "refused" and "invalid" (a 400) end the run, and null leaves the session to be
// judged on its progress like any other, which bounds a 4xx that does recur by --max-stalls.
export function apiFailure({ result, resultText = "", retry = null }) {
  if (!result?.is_error) return null;
  // A stated reason outranks the wording.
  const reason = result.terminal_reason;
  if (reason === "prompt_too_long" || (reason == null && TOO_LONG_TEXT.test(resultText))) return null;
  const status = failureStatus({ result, resultText, retry });
  if (status >= 500 || PASSING_4XX.has(status)) return "transient";
  if (REFUSED_4XX.has(status) || REFUSED_TEXT.test(resultText)) return "refused";
  if (status === 400) return "invalid";
  if (status >= 400 || result.stop_reason === "refusal") return null;
  // An `api_error` with no status passes on its own: row `result-failure-fields` says when it has none.
  return result.terminal_reason === "api_error" || TRANSIENT_TEXT.test(resultText) ? "transient" : null;
}

const FATAL_FAILURES = {
  refused: { what: "the API refused the session's request, and retrying cannot fix that", fix: "fix what it names (the account's credit balance, the model id, the key's access)" },
  invalid: { what: "the API rejected the session's request as invalid (HTTP 400), so the run stopped", fix: "if it names something you can change, fix that" },
};

function finalize(s, model) {
  const r = s.result;
  // Row `result-failure-fields`: the streamed error turn stands in for a message the result does not carry.
  s.resultText = (typeof r?.result === "string" && r.result) || (r?.is_error && s.errorText) || "";
  s.costUsd = typeof r?.total_cost_usd === "number" ? r.total_cost_usd : null;
  // A session killed or crashed before its result event still spent money.
  if (s.costUsd === null) tallyTranscripts(s.requests, s.sessionId);
  s.spentUsd = s.costUsd ?? estimateUsd(s.requests, model);
  s.denials = Array.isArray(r?.permission_denials) ? r.permission_denials.length : 0;
  if (!s.environment && r?.is_error && AUTH_TEXT.test(s.resultText))
    s.environment = `authentication failed: ${s.resultText.split("\n")[0]}`;
  s.limit = endingLimit({ seen: s.limit, retry: s.retry, result: r && { ...r, result: s.resultText } });
  s.limitEvent = s.limitEvent && s.limit !== null;
  const fatal = !s.environment && !s.limit ? FATAL_FAILURES[apiFailure(s)] : undefined;
  if (fatal)
    s.environment = `${fatal.what}: ${s.resultText.split("\n")[0] || "(it gave no message)"} — ${fatal.fix}, then restart the run from /devcycle:continue`;
  return s;
}

// Once the run progresses, the crashed result a death from here on would leave says so.
function markProgressed(ctx) {
  if (ctx.progressed) return;
  ctx.progressed = true;
  writeCrashedResult(ctx.root, { startedAt: ctx.startedAt, progressed: true });
}

function runSession(ctx, bin, args, log, n) {
  const s = { sessionId: null, environment: null, result: null, limit: null, limitEvent: false, retry: null, errorText: "", silent: false, tools: 0, depthTokens: null, model: null, requests: new Map(),
    pending: new Set(), deadDispatch: null };
  let seen = ledgerEntries(ctx.root, ctx).length;
  return new Promise((settle, fail) => {
    let handle;
    let idle;
    let broken = null;
    const armIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => {
        // After its result a session has nothing left to say: silence then is a slow exit, not a limit.
        if (!s.result) s.silent = true;
        stopSession(handle);
      }, IDLE_LIMIT_MS);
    };
    const onEvent = (e) => {
      s.retry = pendingRetry(s.retry, e);
      if (e.type === "system" && e.subtype === "init") {
        s.sessionId = e.session_id ?? null;
        // `plugin_errors` is absent, not [], when there are none (docs/platform-notes.md § (k)).
        const loaded = (e.plugins ?? []).some((p) => p?.name === "devcycle");
        const errors = devcycleErrors(e.plugin_errors ?? []);
        if (!loaded || errors.length) {
          s.environment = loaded
            ? `the driven session reports ${errors.length} plugin error(s)`
            : "devcycle is not loaded in the driven session";
          stopSession(handle);
        }
      } else if (e.type === "assistant") {
        tallyRequest(s.requests, e.message);
        if (!e.parent_tool_use_id) {
          s.tools += (e.message?.content ?? []).filter((c) => c?.type === "tool_use").length;
          // A <synthetic> turn (an API error) carries an all-zero usage block, which is no depth.
          if (e.message?.model !== SYNTHETIC_MODEL) {
            s.depthTokens = contextDepth(e.message?.usage) ?? s.depthTokens;
            if (typeof e.message?.model === "string" && e.message.model) s.model = e.message.model;
            // The session got past whatever API error it streamed.
            s.errorText = "";
          } else s.errorText = (e.message.content ?? []).map((c) => c?.text ?? "").join("");
          for (const c of e.message?.content ?? []) if (c?.type === "tool_use" && typeof c.id === "string") s.pending.add(c.id);
        }
      } else if (e.type === "user" && !e.parent_tool_use_id) {
        for (const c of e.message?.content ?? []) if (c?.type === "tool_result") s.pending.delete(c.tool_use_id);
      } else if (rejectedLimit(e)) {
        s.limit = rejectedLimit(e);
        s.limitEvent = true;
      } else if (e.type === "result") {
        s.result = e;
      }
    };
    const readLine = (line) => {
      armIdle();
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      onEvent(event);
      const entries = ledgerEntries(ctx.root, ctx);
      for (const entry of entries.slice(seen)) {
        // A reviewer's outcome is its routing decision, so a keyed line's review round rides in the
        // relayed line: scripts/drive-watch.mjs counts review rounds from it.
        const round = entry.key ? ` round=${entry.key.split("/")[2]}` : "";
        log(`session ${n} · ${s.tools} tool calls · task=${entry.task} event=${entry.event}${round} outcome=${entry.outcome}`);
        if (!NO_PROGRESS_EVENTS.has(entry.event)) markProgressed(ctx);
      }
      seen = Math.max(seen, entries.length);
    };
    // This runs inside the stream's data handler, where a throw would end the driver with no result.
    const onStdoutLine = (line) => {
      if (broken) return;
      try {
        readLine(line);
      } catch (err) {
        broken = err;
        stopSession(handle);
      }
    };
    let startError = null;
    try {
      handle = spawnStreaming(bin, args, { cwd: ctx.root, env: childEnv(ctx), onStdoutLine, onStderrLine: armIdle });
    } catch (err) {
      s.environment = `cannot run ${bin}: ${err.message}`;
      settle(finalize(s, ctx.model));
      return;
    }
    ctx.session = handle;
    ctx.live = { s, handle, n, deadSince: null };
    handle.child.once("error", (err) => {
      startError = err;
    });
    armIdle();
    // Neither an exit code nor a signal: the binary never started (workflows/lib/agent-cli.js).
    handle.done.then(({ code, signal }) => {
      clearTimeout(idle);
      ctx.session = null;
      ctx.live = null;
      if (broken)
        fail(new Error(`session ${n}'s output broke the driver (${broken.message}) — the session was stopped; the next /devcycle:continue restarts the run`));
      else {
        if (code === null && signal === null) s.environment = `cannot run ${bin}: ${startError?.message ?? "it never started"}`;
        settle(finalize(s, ctx.model));
      }
    });
  });
}

function readStop(root) {
  const path = join(root, STOP_REL);
  if (!existsSync(path)) return null;
  try {
    const stop = JSON.parse(readFileSync(path, "utf8"));
    return { reason: String(stop.reason), detail: String(stop.detail ?? ""), task: stop.task == null ? null : String(stop.task) };
  } catch {
    return { reason: "needs-user", detail: `${STOP_REL} is unreadable`, task: null };
  }
}

// A rejected event followed by a non-error result means the session carried on, whatever the unprobed
// fields say; the last rejected event decides, since credits running out later arrive as a further one.
const limitHolds = (s) => Boolean(s.limit) && s.limit.credits !== "in-use" && (s.result === null || s.result.is_error === true);

function holdReason(limit) {
  if (limit.credits !== "unavailable") return "no usage credits reported";
  return limit.reason ? `credits unavailable: ${limit.reason}` : "credits unavailable";
}

function limitSignalPart(s) {
  const signal = s.limit.signal ? s.limit.signal : s.silent ? "idle" : s.result?.is_error && textLimit(s.resultText) ? "result text" : "rate_limit_event";
  const info = Object.entries(s.limit.info ?? {}).map(([key, value]) => `${key}=${value}`).join(" ");
  return `; limit signal ${signal}: ${info}`;
}

const backoffMs = (attempt) => BACKOFF_MINUTES[Math.min(attempt, BACKOFF_MINUTES.length) - 1] * 60_000;

// A limit with no reset time, an API error that passes, or a session that ended with no result, no ledger
// line and no progress (a connection lost across a sleep): the next session is likely to get further once
// it passes, so it is backed off and never counted as a stall or churn.
function transientKind(s, before, after, { advanced }) {
  if (limitHolds(s) && !s.limit.resetAt) return "usage-limit";
  if (apiFailure(s) === "transient") return "api-error";
  if (s.result === null && !s.environment && !s.silent && !s.deadDispatch && after.lines === before.lines && !advanced) return "no-result";
  return null;
}

// The Dispatch-Map waves a session finished: from the one in flight at its start up to, not
// including, the one in flight after it — all of them once nothing is left in flight.
function waveEnds(planText, waveAtStart, waveAfter) {
  if (waveAtStart === null) return [];
  const waves = [...(parseDispatchMap(planText)?.keys() ?? [])].sort((a, b) => a - b);
  return waves.filter((w) => w >= waveAtStart && (waveAfter === null || w < waveAfter)).map((w) => `wave ${w} of ${waves.at(-1)} complete`);
}

// Progress, judged the same however a session ended: it resets the stall count, and an outcome the
// churn count too: churn is progress with no outcome. A session a usage limit held adds to neither count.
function progressCounts({ advanced, outcome }, { stalls, churn }, limited) {
  const step = limited ? 0 : 1;
  return {
    stalls: advanced ? 0 : stalls + step,
    churn: outcome ? 0 : advanced ? churn + step : churn,
  };
}

// The evaluation order the driver promises: an interrupt, a broken environment, a stop the session
// signalled, then a usage limit with a known reset, a transient failure or a silent session (which
// checks its stall and churn counts before any wait), the stage changing, then progress.
function judge({ ctx, opts, s, stage, before, after, moved, stalls, churn, waited, attempts, interrupted }) {
  const verdict = (exitReason, code, message, extra = {}) => ({ exitReason, code, message, stalls, churn, ...extra });
  if (interrupted) return verdict("interrupted", 130, "interrupted — the session was stopped and the lock released");
  if (s.environment) return verdict("environment", 3, s.environment);
  const stop = readStop(ctx.root);
  if (stop) return verdict("stopped", 4, `stopped for you — ${stop.reason}: ${stop.detail}`, { stopReason: stop.reason, stop });
  const transient = transientKind(s, before, after, moved);
  const counts = progressCounts(moved, { stalls, churn }, limitHolds(s) || Boolean(transient));
  const said = `The last session said:\n${s.resultText || "(no result)"}`;
  const past = stageText(stage);
  const unmoved = past ? `moved the ${past} no further` : "added no ledger line beyond a dispatch's start or ending";
  const unfinished = past ? "left review results but no verdict or commit" : "added ledger lines but no report, verdict or commit";
  const stalled = (how = "") => verdict("stalled", 5, `stalled: ${counts.stalls} sessions in a row ${unmoved}${how}. ${said}`, counts);
  const churned = () => verdict("stalled", 5, `stalled: ${counts.churn} sessions in a row ${unfinished}. ${said}`, counts);
  if (limitHolds(s) && s.limit.resetAt) {
    const ms = resetWaitMs(s.limit.resetAt, clockNow());
    return verdict("budget", null, null, { ...counts, wait: { ms, what: `usage limit until its reset (${holdReason(s.limit)})`, charged: false, kind: WAIT_KIND.usageLimit } });
  }
  if (transient) {
    const attempt = attempts + 1;
    const ms = backoffMs(attempt);
    if (waited + ms > opts.maxBackoffMs)
      return verdict("budget", 6,
        `transient failure (${transient}), attempt ${attempt}: backing off ${ms / 60_000} more min would pass --max-backoff — the next /devcycle:continue restarts the run`,
        { ...counts, reason: "wait-cap" });
    return verdict("transient", null, null, { ...counts, attempts: attempt, wait: { ms, what: `transient failure (${transient === "usage-limit" ? `usage-limit; ${holdReason(s.limit)}` : transient}), attempt ${attempt}`, charged: true, kind: transient === "usage-limit" ? WAIT_KIND.usageLimit : WAIT_KIND.backoff } });
  }
  if (s.silent) {
    // Silence with no usage-limit signal may be a limit — or a session that hangs every time, so it
    // also counts toward a stall or churn, as an ended session would.
    if (counts.stalls >= opts.maxStalls) return stalled("; the last went silent with no usage-limit signal until the driver stopped it");
    if (counts.churn >= opts.maxChurn) return churned();
    if (waited + DEFAULT_BACKOFF_MS > opts.maxBackoffMs)
      return verdict("budget", 6, "a silent session: waiting it out would pass --max-backoff — the next /devcycle:continue restarts the run", { ...counts, reason: "wait-cap" });
    return verdict("budget", null, null, { ...counts, wait: { ms: DEFAULT_BACKOFF_MS, what: "silent session", charged: true, kind: WAIT_KIND.backoff } });
  }
  if (s.deadDispatch) {
    if (counts.stalls >= opts.maxStalls) return stalled("; the last was stopped by the watchdog on a dispatch that ended without its output or went quiet");
    if (counts.churn >= opts.maxChurn) return churned();
    return verdict("dead-dispatch", null, null, counts);
  }
  const crashed = s.result === null;
  if (readState(ctx.statePath).stage !== stage) return verdict(crashed ? "error" : "handoff", null, null, counts);
  if (counts.stalls >= opts.maxStalls) return stalled();
  if (counts.churn >= opts.maxChurn) return churned();
  const reason = crashed ? "error" : counts.stalls ? "stalled" : s.resultText.includes(MID_WAVE_LABEL) ? "valve" : "handoff";
  return verdict(reason, null, null, counts);
}

// A session its depth ended, at a mid-wave valve or a start it found too deep, names the rule its
// transcript reads, where that is the ceiling or the fallback; a wave handoff is the handoff table's
// fixed clear.
function endRuleOf(root, s, { exitReason, stopReason, stage }) {
  if (exitReason === "handoff") return "table";
  const byDepth = exitReason === "valve" || stopReason === "depth-at-start";
  if (!byDepth || !s.sessionId) return exitReason;
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: s.sessionId, CLAUDE_DOCTOR_PROJECTS: claudeProjectsDir(process.env) };
  try {
    const { rule } = resolveReset(env, root, { stage }).reset;
    return rule === "ceiling" || rule === "fallback" ? rule : exitReason;
  } catch {
    return exitReason;
  }
}

// A session that died before its init event has no id. Its stand-in must differ per session —
// such sessions start within one second, too close for any timestamp — and the record keeps only
// its hash, so the drive token never lands there.
function writeRecord(ctx, s, r, n) {
  const fields = {
    sessionHash: hashSession(s.sessionId ?? `drive:${ctx.token}:${n}`),
    startedAt: r.startedAt,
    endedAt: now(),
    model: ctx.model,
    effort: ctx.effort,
    ledgerLinesBefore: r.before.lines,
    ledgerLinesAfter: r.after.lines,
    committedBefore: r.before.committed,
    committedAfter: r.after.committed,
    exitReason: r.exitReason,
    endRule: endRuleOf(ctx.root, s, r),
    stallCount: r.stalls,
    guardDenials: s.denials,
  };
  if (r.stopReason) fields.stopReason = r.stopReason;
  // A measured cost and an estimate never share one field (references/ledger.md § The run record).
  if (s.costUsd !== null) fields.costUsd = s.costUsd;
  else fields.costUsdEstimated = s.spentUsd;
  if (s.depthTokens !== null) fields.depthTokens = s.depthTokens;
  if (r.waveAtStart !== null) fields.waveAtStart = r.waveAtStart;
  appendRunRecordOnce({ toplevel: gitToplevel(ctx.root), run: ctx.run, kind: "drive", fields, matchKeys: ["sessionHash"] });
}

// A stop found between sessions ended no session, so it leaves an event row, never a drive row.
function recordStopRequest(ctx) {
  const fields = { event: "stop-request", stage: readState(ctx.statePath).stage, ts: now() };
  appendRunRecordOnce({ toplevel: gitToplevel(ctx.root), run: ctx.run, kind: "event", fields, matchKeys: ["event", "ts"] });
}

// Idle: no main-thread tool call awaits its result and no dispatch of the session is running
// (scripts/dispatch-health.mjs), so ending it now cuts short no commit and no task that could finish.
function sessionIdle(ctx) {
  const live = ctx.live;
  if (!live) return true;
  if (live.s.pending.size) return false;
  if (!live.s.sessionId) return true;
  try {
    return !dispatchHealth({ root: ctx.root, sessionId: live.s.sessionId, now: clockNow() }).some((d) => d.state === "running");
  } catch {
    return true; // the grace still bounds the wait; an unreadable tracker only ends it sooner
  }
}

function trapSignals(ctx) {
  const trap = { interrupted: false, wake: () => {} };
  const interrupt = () => {
    if (trap.interrupted) return false;
    trap.interrupted = true;
    trap.wake();
    return true;
  };
  const onSignal = (sig) => {
    const handle = ctx.session;
    if (!interrupt()) {
      stopSession(handle);
      return;
    }
    if (!handle) return;
    let outcome;
    try {
      outcome = signalTree(treeTarget(handle.child, { viaMsysSh: false }), sig);
    } catch {
      outcome = "failed";
    }
    if (outcome !== "delivered") stopSession(handle);
    setTimeout(() => {
      if (ctx.session === handle) stopSession(handle);
    }, SIGNAL_GRACE_MS).unref();
  };
  // Windows: the stop request on disk is the stop. A running session is ended once it is idle, or when
  // the grace runs out.
  const onStopRequest = () => {
    if (!stopRequested(ctx.root) || !interrupt()) return;
    const handle = ctx.session;
    if (!handle) return;
    const deadline = Date.now() + STOP_GRACE_MS;
    const check = setInterval(() => {
      if (ctx.session !== handle) clearInterval(check);
      else if (sessionIdle(ctx) || Date.now() >= deadline) {
        clearInterval(check);
        stopSession(handle);
      }
    }, IDLE_POLL_MS);
  };
  const poll = isWindows() ? setInterval(onStopRequest, STOP_POLL_MS) : null;
  poll?.unref();
  const names = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const name of names) process.on(name, onSignal);
  trap.dispose = () => {
    for (const name of names) process.off(name, onSignal);
    clearInterval(poll);
  };
  return trap;
}

function sleep(trap, ms) {
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    trap.wake = () => {
      clearTimeout(timer);
      done();
    };
  });
}

function clockNow() {
  const file = process.env.DEVCYCLE_DRIVE_CLOCK_FILE;
  if (file) {
    try {
      const text = readFileSync(file, "utf8").trim();
      if (/^\d+$/.test(text)) return Number(text);
    } catch {
      // An unreadable clock file leaves the real clock.
    }
  }
  return Date.now();
}

// A --stop whose signal could not be delivered leaves its request on disk, and the driver ends on it
// between sessions and in every slice of a wait.
const stopRequested = (root) => existsSync(join(root, STOP_REQUEST_REL));

async function waitUntil(trap, deadlineMs, root) {
  while (!trap.interrupted && !stopRequested(root)) {
    const left = deadlineMs - clockNow();
    if (left <= 0) return;
    await sleep(trap, Math.min(SLICE_MS, left));
  }
}

function isStdout(path) {
  try {
    const out = fstatSync(process.stdout.fd);
    const file = statSync(path);
    return out.dev === file.dev && out.ino === file.ino;
  } catch {
    return false;
  }
}

function makeLog(root) {
  // The lock names .devcycle/drive.log as where to watch, so the driver always writes it; started
  // detached, its stdout already is that file.
  const path = join(root, LOG_REL);
  const tee = isStdout(path) ? null : path;
  return (msg) => {
    const line = `[drive ${now()}] ${msg}\n`;
    process.stdout.write(line);
    if (tee) appendFileSync(tee, line);
  };
}

// One heartbeat's look at the live session's dispatches (scripts/dispatch-health.mjs): the band's
// per-task health and, once a dispatch has been dead past the grace with no dispatch running and no
// main-thread tool call pending, the session stopped so a fresh one redispatches. A dispatch that ended
// without its output is recorded first, spending its cap, unless /devcycle:stop ended it; a quiet one
// dies with the session and is redispatched uncapped by the resume path.
function watchdogBeat(ctx, log) {
  const live = ctx.live;
  if (!live?.s.sessionId || live.s.deadDispatch) return null;
  const dispatches = dispatchHealth({ root: ctx.root, sessionId: live.s.sessionId, now: clockNow() }).filter((d) => d.kind === "task");
  const health = new Map(dispatches.map((d) => [d.task, { state: d.state, elapsedMs: d.elapsedMs, toolUses: d.toolUses, sinceActivityMs: d.sinceActivityMs,
    role: d.role, model: d.model, effort: d.effort, tokens: d.tokens }]));
  const dead = dispatches.filter((d) => DEAD_STATES.has(d.state));
  if (!dead.length || dispatches.some((d) => d.state === "running") || live.s.pending.size) {
    live.deadSince = null;
    return health;
  }
  live.deadSince ??= clockNow();
  if (clockNow() - live.deadSince < WATCHDOG_GRACE_MS) return health;
  const stopping = stopWindowOpen(dirname(ctx.statePath), readFileSync(ctx.statePath, "utf8"), clockNow());
  for (const d of stopping ? [] : dead.filter((x) => x.state === "ended-without-output"))
    recordDeath({ ledgerPath: join(ctx.root, LEDGER_REL), task: d.task, role: d.role, round: d.round, recordPath: d.recordPath });
  live.s.deadDispatch = dead.map((d) => d.task);
  log(`watchdog: session ${live.n} — task ${live.s.deadDispatch.join(", ")} ended without its output or went quiet, and nothing else is live; stopping the session for a fresh one`);
  stopSession(live.handle);
  return health;
}

// The drive band's data (scripts/drive-progress.mjs), rewritten before every log line and on a
// heartbeat. The band is a view of the run: a write that fails never stops it, and the next line or
// beat writes it again. The driver session's tier is read on the heartbeat only, the driven session's
// comes from the stream the driver already parses.
function trackProgress(ctx, beat = () => null) {
  const run = { state: "running", session: 0, model: ctx.ceiling, effort: ctx.effort, startedAt: ctx.startedAt, sessionStartedAt: null,
    waitUntil: null, waitWhat: null, waitKind: null, stopDetail: null, outcome: null };
  let health = null;
  const readDriver = () => {
    try {
      return driverTier({ statePath: ctx.statePath });
    } catch {
      return null;
    }
  };
  let driver;
  // A state file caught mid-write leaves what was last read.
  const readStage = () => {
    try {
      const { stage, spec } = readState(ctx.statePath);
      if (!stage) return;
      const reviewRound = stage === "branch-review" ? reviewRoundOf(ledgerEntries(ctx.root, ctx), spec) || null : null;
      Object.assign(run, { stage, reviewRound });
    } catch {
      // As above.
    }
  };
  const write = () => {
    if (driver === undefined) driver = readDriver();
    readStage();
    const session = run.state === "running" && run.sessionStartedAt
      ? { startedAt: run.sessionStartedAt, model: ctx.live?.s.model ?? ctx.model, effort: ctx.effort, tokens: ctx.live?.s.depthTokens ?? null }
      : null;
    try {
      writeProgress(ctx.root, buildProgress({ run, plan: planProgress({ root: ctx.root, statePath: ctx.statePath }), health, tiers: { driver, session } }));
    } catch {
      // Left as it was.
    }
  };
  const heartbeat = setInterval(() => {
    try {
      health = beat();
    } catch {
      health = null;
    }
    driver = readDriver();
    write();
  }, HEARTBEAT_MS);
  heartbeat.unref();
  return {
    run,
    write,
    stop: () => clearInterval(heartbeat),
    // A stop for the user is `stopped`, with the line the log printed; every other end is `ended`, with
    // the outcome the result file records.
    end: (end, outcome) => {
      Object.assign(run, { waitUntil: null, waitWhat: null, waitKind: null },
        end.outcome === "gate-stop" ? { state: "stopped", stopDetail: `${end.reason}: ${end.detail}` } : { state: "ended", outcome });
      write();
    },
  };
}

const OUTCOME_OF = { interrupted: "interrupted", environment: "environment", stalled: "stalled", budget: "budget" };
const ended = (code, outcome, detail = "") => ({ code, outcome, reason: null, detail, task: null });

function endOf(verdict) {
  if (verdict.stop) return { code: 4, outcome: "gate-stop", reason: verdict.stop.reason, detail: verdict.stop.detail, task: verdict.stop.task };
  return { ...ended(verdict.code, OUTCOME_OF[verdict.exitReason], verdict.message ?? ""), reason: verdict.reason ?? null };
}

// Where a run ends without a failure, by the stage it starts no session for: a row that stops at the
// waves ends at the branch review, and one that runs past them where the person takes over or the cycle
// is done.
const WAVE_ENDS = new Map([["branch-review", "execution is complete — the branch is ready for branch review"]]);
const PAST_WAVE_ENDS = new Map([
  ["on-device", "the branch review is complete — the on-device check is yours to start"],
  ["done", "the cycle is finished"],
]);

function endAt(row, stage, log) {
  const complete = (stagesOf(row).length > 1 ? PAST_WAVE_ENDS : WAVE_ENDS).get(stage);
  if (complete) {
    log(complete);
    return ended(0, "complete");
  }
  const left = stagesOf(row).includes(stage) ? notDriven(row, stage) : `the state moved to stage ${stage}, which this run does not drive`;
  log(`${left}; stopping`);
  return ended(1, "left-execution", left);
}

async function walk(ctx, opts, log, trap, runState) {
  let stalls = 0;
  let churn = 0;
  let waited = 0;
  let attempts = 0;
  for (let n = 1; ; n++) {
    // A --stop signals as well as writing its request, so the signal can end a wait before the request
    // is read: either way the request on disk is recorded, once.
    const requested = stopRequested(ctx.root);
    if (requested || trap.interrupted) {
      if (requested) {
        log("a --stop request is on disk; stopping before the next session");
        recordStopRequest(ctx);
      }
      return ended(130, "interrupted");
    }
    const { stage, checklist, spec } = readState(ctx.statePath);
    if (!drivesStage(ctx.driveRow, stage, checklist)) return endAt(ctx.driveRow, stage, log);
    ctx.model = ctx.models.get(stage);
    rmSync(join(ctx.root, STOP_REL), { force: true });
    const entriesBefore = ledgerEntries(ctx.root, ctx);
    const before = progressOf(entriesBefore);
    const from = reachOf(ctx, stage, before);
    const waveAtStart = stage === "execution" ? inFlightFiles(ctx.planText, entriesBefore).wave : null;
    const startedAt = now();
    Object.assign(runState, { state: "running", session: n, sessionStartedAt: startedAt, waitUntil: null, waitWhat: null, waitKind: null });
    if (n === 1 && ctx.surface.note) log(ctx.surface.note);
    const at = stageText(stage, reviewRoundOf(entriesBefore, spec)) ?? `wave ${waveAtStart ?? "?"}`;
    log(`session ${n} starts — ${at}, model ${ctx.model} (ceiling ${ctx.ceiling}${ctx.escalationNote}), effort ${ctx.effort}, plugins ${ctx.surface.plugins}, mcp ${ctx.surface.mcp}`);
    const s = await runSession(ctx, opts.bin, sessionArgs(ctx), log, n);
    runState.sessionStartedAt = null;
    const entriesAfter = ledgerEntries(ctx.root, ctx);
    const after = progressOf(entriesAfter);
    const to = reachOf(ctx, stage, after);
    const moved = movement(from, to);
    if (moved.advanced) {
      markProgressed(ctx);
      waited = 0;
      attempts = 0;
    }
    const verdict = judge({ ctx, opts, s, stage, before, after, moved, stalls, churn, waited, attempts, interrupted: trap.interrupted });
    ({ stalls, churn } = verdict);
    attempts = verdict.attempts ?? 0;
    writeRecord(ctx, s, { startedAt, stage, before, after, waveAtStart, ...verdict }, n);
    const cost = s.costUsd !== null ? `, $${s.costUsd.toFixed(2)}` : s.spentUsd > 0 ? `, ~$${s.spentUsd.toFixed(2)} estimated` : "";
    if (s.limitEvent && !limitHolds(s)) log(`session ${n} · usage limit reached, continuing on usage credits`);
    // Past the waves a commit leaves no `committed` ledger line, so git's own count is the one to show.
    const commits = stage === "execution" ? after.committed - before.committed : to.commits - from.commits;
    log(`session ${n} ended — ${verdict.exitReason}; ledger +${after.lines - before.lines}, commits +${commits}${cost}${s.limitEvent || s.limit?.signal ? limitSignalPart(s) : ""}`);
    for (const waveEnd of waveEnds(ctx.planText, waveAtStart, inFlightFiles(ctx.planText, entriesAfter).wave)) log(waveEnd);
    if (verdict.message) log(verdict.message);
    if (verdict.code !== null) return endOf(verdict);
    if (verdict.wait) {
      const deadline = clockNow() + verdict.wait.ms;
      Object.assign(runState, { state: "waiting", waitUntil: new Date(deadline).toISOString(), waitWhat: verdict.wait.what, waitKind: verdict.wait.kind });
      log(`wait: ${verdict.wait.what} — resuming at ${runState.waitUntil}`);
      await waitUntil(trap, deadline, ctx.root);
      if (verdict.wait.charged) waited += verdict.wait.ms;
    }
  }
}

// A 130 is a --stop when its request is on disk, and otherwise a signal from elsewhere (a terminal
// closing, a shutdown), which the next /devcycle:continue restarts.
function recordEnd(ctx, end, startedAt) {
  const request = join(ctx.root, STOP_REQUEST_REL);
  const outcome = end.code === 130 && existsSync(request) ? "stopped" : end.outcome;
  const { progressed } = ctx;
  writeDriveResult(ctx.root, {
    code: end.code, outcome, reason: end.reason, task: end.task, detail: end.detail, startedAt, endedAt: now(),
    progressed, noProgressEnds: noProgressEndsAfter(ctx.root, { progressed, outcome, reason: end.reason }),
  });
  rmSync(request, { force: true });
  return outcome;
}

async function drive(opts) {
  const ctx = preflight(opts);
  if (opts.dryRun) {
    console.log(JSON.stringify({ dryRun: true, command: [opts.bin, ...sessionArgs(ctx)] }));
    return 0;
  }
  const trap = trapSignals(ctx);
  const startedAt = now();
  ctx.startedAt = startedAt;
  const log = makeLog(ctx.root);
  const progress = trackProgress(ctx, () => watchdogBeat(ctx, log));
  let end = ended(1, "failed");
  try {
    writeCrashedResult(ctx.root, { startedAt, progressed: false });
    end = await walk(ctx, opts, (msg) => {
      progress.write();
      log(msg);
    }, trap, progress.run);
    return end.code;
  } catch (err) {
    end = ended(1, "failed", err.message);
    throw err;
  } finally {
    progress.stop();
    trap.dispose();
    try {
      progress.end(end, recordEnd(ctx, end, startedAt));
    } finally {
      release(ctx);
    }
  }
}

// The child's stderr is the log, so its refusal is the `drive-execution: ` lines the log gained.
function relayRefusal(root, logOffset) {
  let gained = "";
  try {
    gained = readFileSync(join(root, LOG_REL)).subarray(logOffset).toString("utf8");
  } catch {
    // No log: the child said nothing.
  }
  for (const l of gained.split("\n")) if (l.startsWith("drive-execution: ")) process.stderr.write(`${l}\n`);
}

// Runs the pre-flight here, so a refusal still exits 3 in the caller's terminal, then starts the
// driver again without --detach as a new session's leader (`detached: true` calls setsid on POSIX;
// on Windows it starts the driver with no console, so every process on the driver path passes windowsHide or
// would open a window of its own):
// no terminal's hangup reaches it, unlike a `nohup … &` child of the caller's session. It returns
// only once the child holds the lock and has handed off the last run's result, so a watch armed next
// never reads a run not yet begun as ended; however long that takes, since a driver left running
// unreported runs unwatched. The child's pre-flight is bounded, so the wait ends. The plugin list is
// the child's to read: its fallback note reaches the log, and a hung `claude plugin list` is waited on once.
async function detach(opts, argv) {
  const { root } = preflight({ ...opts, dryRun: true }, { readList: false });
  const logPath = join(root, LOG_REL);
  const logOffset = existsSync(logPath) ? statSync(logPath).size : 0;
  // The child renames the result away, or replaces it with its own: either changes its inode.
  const resultIno = () => {
    try {
      return statSync(join(root, RESULT_REL)).ino;
    } catch {
      return null;
    }
  };
  const staleResult = resultIno();
  const log = openSync(logPath, "a");
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...argv.filter((a) => a !== "--detach")], {
    detached: true,
    stdio: ["ignore", log, log],
    windowsHide: true,
  });
  closeSync(log);
  let exited = null;
  child.once("exit", (code) => {
    exited = { code };
  });
  for (;;) {
    // A short run can begin and end between two polls, its lock already released: exit 0 says it ran.
    if (exited?.code === 0 || (readDriveLockHolder(root)?.pid === child.pid && (staleResult === null || resultIno() !== staleResult))) {
      child.unref();
      console.log(JSON.stringify({ pid: child.pid, log: LOG_REL, logOffset }));
      return 0;
    }
    if (exited) {
      relayRefusal(root, logOffset);
      return exited.code ?? 1;
    }
    await new Promise((done) => setTimeout(done, DETACH_POLL_MS));
  }
}

// The way to stop a driver on purpose: the request on disk is what makes its 130 read as stopped,
// which /devcycle:continue never restarts unasked. out and say take what it says, for a caller whose
// own stdout is one JSON object (scripts/stop-cycle.mjs).
export function stopDriver(state, { kill = (pid, signal) => process.kill(pid, signal), out = console.log, say = console.error, platform } = {}) {
  const statePath = resolve(state);
  const root = dirname(dirname(statePath));
  const request = join(root, STOP_REQUEST_REL);
  const notRunning = () => {
    rmSync(request, { force: true });
    say(`drive-execution: no driver is running for ${state}`);
    return 3;
  };
  const requestStays = `the stop request stays in ${STOP_REQUEST_REL}, so the driver stops before its next session or within a minute of a wait (within a second on Windows)`;
  // The watcher's liveness (scripts/drive-result.mjs): a sandbox that runs no ps still finds the driver.
  const holder = readDriveLockHolder(root);
  const liveness = holder && lockNamesState(root, holder, statePath) ? holderLiveness(root, holder) : "gone";
  if (liveness === "gone") return notRunning();
  atomicWrite(request, `${now()}\n`);
  // Windows: process.kill would be TerminateProcess, which ends the driver and leaves its session
  // running, so the request alone is the stop; the driver polls for it (trapSignals).
  if (isWindows({ platform })) {
    out(JSON.stringify({ stopped: true, pid: holder.pid }));
    return 0;
  }
  // A pid ps cannot vouch for may be a later process that reused a dead driver's pid: never signal it.
  if (liveness === "unverified") {
    say(`drive-execution: cannot confirm pid ${holder.pid} is still the driver, because ps does not run here, so it was not signalled — ` +
      `${requestStays}; to stop it now, run kill ${holder.pid} from a shell where ps shows that pid is the driver`);
    return 1;
  }
  try {
    kill(holder.pid, "SIGTERM");
  } catch (err) {
    if (err.code === "ESRCH") return notRunning();
    say(`drive-execution: could not signal the driver (pid ${holder.pid}: ${err.code ?? err.message}) — ` +
      `${requestStays}; to stop it now, run kill ${holder.pid} from a shell allowed to signal it`);
    return 1;
  }
  out(JSON.stringify({ stopped: true, pid: holder.pid }));
  return 0;
}

// /devcycle:continue's hand-off once it has acted on a result: a gate answered, a restart begun, or the
// handoff after a completed run emitted. The drive band goes with it.
function markHandled(state) {
  const root = dirname(dirname(resolve(state)));
  removeProgress(root);
  console.log(JSON.stringify({ handled: markResultHandled(root) }));
  return 0;
}

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`drive-execution: ${err.message}`);
    return 2;
  }
  if (opts.watch) {
    const pollMs = Number(process.env.DEVCYCLE_DRIVE_POLL_MS) || undefined;
    const statePath = opts.state;
    if (opts.watch === "--follow") await follow({ statePath, since: opts.since, pollMs, level: opts.level });
    else console.log(JSON.stringify(opts.watch === "--wait" ? await waitForEnd({ statePath, pollMs }) : statusReport({ statePath })));
    return 0;
  }
  if (opts.checkSandbox) {
    console.log(JSON.stringify({ sandboxed: sandboxed() }));
    return 0;
  }
  try {
    if (opts.stop) return stopDriver(opts.state);
    if (opts.markHandled) return markHandled(opts.state);
    // D5 (docs/decisions/README.md, 2026-10-13): only /devcycle:continue starts a driver; this is the part the driver can enforce.
    if (process.env.DEVCYCLE_DRIVE_TOKEN) throw new Exit(3, "a driven session never starts a driver; /devcycle:continue does");
    return opts.detach && !opts.dryRun ? await detach(opts, argv) : await drive(opts);
  } catch (err) {
    console.error(`drive-execution: ${err.message}`);
    return err instanceof Exit ? err.code : 1;
  }
}

if (isMain(import.meta.url, process.argv[1]))
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
