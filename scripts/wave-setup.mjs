#!/usr/bin/env node
// /devcycle:continue's execution resume path in one call (spec 4.A.3): the ownership check and
// resume-check, the knob comparison, the branch verdict, the depth probe, the plan's overview, the
// ledger slot and the drive action, then every current-wave task's position per references/resume.md
// § Resuming a wave's per-task position with its brief inputs until it is committed, and the next
// implementer dispatches — one JSON object, written whole to DETAIL_FILE beside the state file and
// trimmed on stdout. It never appends the run's session row: the hooks module (hooks/devcycle-mod.mjs)
// joins a session to its run only when it sees that append as a main-loop Bash call of its own, so
// commands/continue.md keeps it so.
import { readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { isMain } from "./is-main.mjs";
import { atomicWrite } from "./atomic-write.mjs";
import { UNREADABLE_PLUGIN_VERSION, installedVersion } from "./verification.mjs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { describe } from "./find-state-files.mjs";
import { checkState } from "./resume-check.mjs";
import { uncontrolledStop } from "./cycle-position.mjs";
import { settleFormat } from "./cycle-format.mjs";
import { parseHandoff } from "./handoff-mark.mjs";
import { compareKnobs, parseRecordedLine, resolveKnobs, sameRecorded } from "./resolve-knobs.mjs";
import { resolveDepth } from "./depth-probe.mjs";
import {
  ceilingFamily, escalationPlanHash, escalationTarget, familyOf, listedTasks, loadPolicy, parseEscalateToken, resolveRole,
} from "./model-policy.mjs";
import { loadTable, rank } from "./model-tiers.mjs";
import { decidingRow, rowField } from "./drive-row.mjs";
import { walksInSession } from "./drive-row-core.mjs";
import { fieldValue, gateCommand, parseDispatchMap, planTaskFacts, taskBlocks, taskDependencies, taskFileMap, taskTestCommand } from "./task-files.mjs";
import {
  GATE_EVENT, RESET_OUTCOME, depthReading, heldStatus, isNoVerdict, ledgerPlan, nextReviewRound, noVerdictReason, ownTestReds, parseLedgerLine, retryCount, runTaskScript, taskFlags, workTreeRoot, UsageError,
} from "./task-ledger.mjs";
import { ledgerSlotState } from "./ledger-slot.mjs";
import { executionRefusal } from "./spec-claims.mjs";
import { ROUND_CAP, pendingReviewLoop, reviewLoopId } from "./review-loop.mjs";
import { driveLockUnavailable, holdsDriveToken, lockNamesState, readLiveDriveLock } from "./drive-lock.mjs";
import { classifyDrive } from "./drive-result.mjs";
import { isProtectedBranch } from "./branch-names.mjs";
import { DISPATCH_ENDED, deathRoute, endedRole } from "./dispatch-health.mjs";

const NONE = new Set(["none", "<tbd>", ""]);
// A recorded field's value without its annotation (`feat/x (cut from dev at abc1234)`), or null.
const known = (raw) => {
  const value = (raw ?? "").split(/\s+/)[0];
  return NONE.has(value) ? null : value;
};

// The loops their own text leaves uncapped get two retries per task (spec 4.A.2); the third such
// outcome is the user's decision.
export const RETRY_CAP = 2;
const CAPPED_OUTCOMES = ["rejected (intake bounce)", "rejected (missing report file)"];
const RESET_REPORT_RE = new RegExp(`^${RESET_OUTCOME} \\d+ of \\d+`);
// The events a reset report was written under, and the role each one re-attempts: a ledger written
// before the hand-over protocol was removed still carries them, and reads as a fresh attempt from the brief.
const RESET_REPORT_ROLE = { "report-received": "implementer", "review-verdict": "reviewer" };
const IMPLEMENTER_NEXT = new Set(["dispatch-implementer", "redispatch-implementer", "fix", "implement"]);
// The stops continue's own gates compute and answer on the very call that reads the driver's result,
// so a driver that stopped on one needs no question of its own.
const SETTLED_REASONS = new Set(["knob-drift", "foreign-state", "resume-check", "branch", "depth-at-start", "no-driver", "not-opted-in"]);
// A driven start stops on the ceiling or on the fallback band, never on a cost reset.
const STARTS_TOO_DEEP = new Set(["reset", "reset-at-boundary"]);
const startsTooDeep = (reset) => STARTS_TOO_DEEP.has(reset.action) && reset.rule !== "cost";
const NO_WALK = { wave: null, tasks: [], dispatchable: [], entryLines: [] };
const DRIVER_STARTS = new Set(["start", "gate", "ask"]);

// The position of an outcome a retry cap bounds, or null for any other outcome.
function cappedPosition(outcome, retries) {
  // Both no-verdict outcomes — an absent findings file and an unparseable one — spend one cap.
  const capped = isNoVerdict(outcome) ? isNoVerdict : CAPPED_OUTCOMES.find((prefix) => outcome.startsWith(prefix));
  if (!capped) return null;
  if (retries(capped) > RETRY_CAP) return { position: "retry-cap", next: "needs-user" };
  if (capped === isNoVerdict) return { position: "missing-findings", next: "redispatch-reviewer", reason: noVerdictReason(outcome) };
  if (capped === "rejected (missing report file)") return { position: "missing-report", next: "redispatch-implementer" };
  return { position: "intake-bounce", next: "fix" };
}

// references/resume.md § Resuming a wave's per-task position, most specific row first. `lines` are
// one task's parsed ledger lines in file order; `retries(match)` counts that task's lines whose
// outcome starts with a prefix or satisfies a predicate.
export function taskPosition(lines, { pendingLoop = null, retries = () => 0 } = {}) {
  if (pendingLoop) return { position: "exhausted-unresolved", next: "needs-user" };
  const last = lines.at(-1);
  if (!last) return { position: "not-dispatched", next: "dispatch-implementer" };
  const { event, outcome } = last;
  if (event === "committed") return { position: "committed", next: "done" };
  if (event === "user-decision") return { position: "user-decision", next: "follow-decision" };
  if (event === GATE_EVENT) return heldStatus(outcome) === null ? { position: "gate-noted", next: "commit" } : { position: "gate-held", next: "needs-user" };
  if (event === DISPATCH_ENDED) {
    const role = endedRole(outcome);
    const next = deathRoute(lines, role);
    return next === "needs-user" ? { position: "death-cap", next } : { position: `dead-${role}`, next };
  }
  const reset = Object.hasOwn(RESET_REPORT_ROLE, event) ? RESET_REPORT_RE.exec(outcome) : null;
  if (reset) {
    const role = RESET_REPORT_ROLE[event];
    return { position: `reset-${role}`, next: `redispatch-${role}` };
  }
  const cappedAt = cappedPosition(outcome, retries);
  if (cappedAt) return cappedAt;
  if (event === "report-received" && outcome.startsWith("blocked")) return { position: "blocked", next: "needs-user" };
  // A ledger from before the per-commit proof can end on a deferral. task-commit now proves the commit
  // in its own worktree, where a sibling's edit cannot reach, so the task is simply committed again.
  if (event === "review-verdict" && outcome.startsWith("deferred")) return { position: "deferred", next: "commit" };
  if (event === "review-verdict" && outcome.startsWith("accepted")) return { position: "accepted", next: "commit" };
  if (event === "review-verdict" && outcome.startsWith("rejected")) return { position: "rejected", next: "fix" };
  if (event === "review-round") return { position: "review-round", next: "redispatch-reviewer" };
  if (event === "report-received") return { position: "report-received", next: "dispatch-reviewer" };
  if (event === "dispatched") return { position: "dispatched", next: "redispatch-implementer" };
  return { position: "unknown", next: "needs-user" };
}

// This cycle's ledger lines. A stale slot, or a ledger whose `Plan:` preamble names another plan, is a
// previous cycle's (references/resume.md § The state file): none of its lines is this cycle's.
function readLedger(ledgerPath, plan, slot) {
  if (!plan || slot === "stale" || ledgerPlan(ledgerPath) !== plan) return [];
  return readFileSync(ledgerPath, "utf8").split("\n").map(parseLedgerLine).filter(Boolean);
}

// The declaration forms playbooks/planning-waves.md allows — `none (…)`, `Task 2 (…)`, `Tasks 1+4
// committed`: the numbers before any parenthesis are the tasks that must be committed first.
const dependenciesOf = (block) => taskDependencies(block).map(String);

// `protectedAnswer` is checkState's, when it asked about the same branch in this root's checkout.
function branchVerdict(root, recordedRaw, protectedAnswer) {
  const recorded = known(recordedRaw);
  const head = spawnSync("git", ["-C", root, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" });
  const current = head.status === 0 ? head.stdout.trim() : null;
  // A recorded default or integration branch means the topic branch was never cut (references/resume.md
  // § Settle the branch first): branch discipline applies.
  const verdict = !recorded || (protectedAnswer ?? isProtectedBranch(root, recorded)) ? "integration" : current === recorded ? "ok" : "switch-needed";
  return { recorded, current, verdict };
}

// The fresh live knobs, resolved from the --knobs line; a missing or unknown value is the knob's fallback.
const liveKnobs = (knobsLine) => resolveKnobs(knobsLine ? parseRecordedLine(knobsLine) : {}).knobs;

// The reported drive status.
function driveStatus(root, statePath, stateText, planText, lines, knobsLine) {
  const row = decidingRow(field(stateText, "drive") ?? "", planText);
  const [model, recordedVia, escalate] = ["model", "via", "escalate"].map((key) => rowField(row, key));
  // A row recorded before the knob existed carries no via=, and every such row was an answer.
  const via = recordedVia ?? (row ? "answer" : undefined);
  const live = readLiveDriveLock(root);
  const holder = live && lockNamesState(root, live, statePath) ? live : null;
  const optInLogged = lines.some((l) => l.task === "drive" && l.event === "user-decision");
  const lock = holder ? { pid: holder.pid, log: holder.log } : null;
  const { executionMode: mode, driveWatch: watch, drivePlugins: plugins } = liveKnobs(knobsLine);
  return { opted: /^auto\b/.test(row), ...(model ? { model } : {}), ...(via ? { via } : {}), ...(escalate ? { escalate } : {}),
    lock, optInLogged, row: row.match(/^(auto|manual)\b/)?.[1] ?? null, walk: walksInSession(row) ? "session" : null, mode, watch, plugins };
}

// A recorded row decides whether the waves run unattended or are walked; with no row the live knob
// decides: `manual` writes a `manual` row, `unattended` writes an `auto` row and starts the driver
// (docs/decisions/README.md, 2026-10-29), `ask` asks. A one-wave plan overrides the last two: it has
// no wave boundary for a driver to cross (docs/decisions/README.md, 2026-12-23), so with no row it is
// walked, unless a driver end still needs an answer, which takes the same path as with two waves. Under
// the unattended knob a start asks no confirm, and neither does a stop this session's own gates
// settled; a stop that waits on a person is always asked. A stop on the task whose review loop is
// pending is that decision: the gate carries it, so it is asked once. `writeVia` is the written row's
// `via=`, so the session never derives the reason.
function driveAction({ row, mode }, driver, pending, waves) {
  const written = (writeRow, via = "knob") => ({ writeRow, writeVia: writeRow ? via : null });
  const manual = row === "manual" || (row === null && mode === "manual");
  if (manual) return { action: "manual", ...written(row === null ? "manual" : null), confirm: null, gate: null };
  if (row === null && waves === 1 && driver.next !== "answer-gate") return { action: "manual", ...written("manual", "one-wave"), confirm: null, gate: null };
  const knob = mode === "unattended";
  if ((row === "auto" || knob) && driver.next === "answer-gate") {
    const { reason, detail, task } = driver;
    const settled = SETTLED_REASONS.has(reason);
    const pendingDecision = task !== null && task === pending?.task ? pending : null;
    const writeRow = settled && knob && row === null ? "auto" : null;
    return { action: "gate", ...written(writeRow), confirm: settled ? !knob : null, gate: { reason, detail, task, settled, pendingDecision } };
  }
  if (row === null && !knob) return { action: "ask", ...written(null), confirm: null, gate: null };
  return { action: "start", ...written(row === null ? "auto" : null), confirm: !knob, gate: null };
}

function readPlan(root, plan) {
  try {
    return plan ? readFileSync(isAbsolute(plan) ? plan : join(root, plan), "utf8") : "";
  } catch {
    // A plan that vanished reads as no waves; resume-check is what names it.
    return "";
  }
}

// Every Dispatch Map task's position, in Map wave order.
function mapPositions(root, planText, lines, ledgerPath) {
  const waves = [...(parseDispatchMap(planText) ?? new Map())].sort(([a], [b]) => a - b);
  const byTask = Map.groupBy(lines, (l) => l.task);
  const positions = new Map();
  for (const [, nums] of waves)
    for (const num of nums) {
      const task = String(num);
      const own = byTask.get(task) ?? [];
      positions.set(task, taskPosition(own, { pendingLoop: pendingReviewLoop(root, task, own), retries: (match) => retryCount(ledgerPath, task, match) }));
    }
  return { waves, positions };
}

function overviewOf({ waves, positions }) {
  const perWave = waves.map(([wave, nums]) => {
    const tasks = nums.map(String);
    return { wave, tasks, committed: tasks.filter((task) => positions.get(task).position === "committed").length };
  });
  return {
    waves: perWave.length, tasks: perWave.flatMap((w) => w.tasks).length, committed: perWave.reduce((n, w) => n + w.committed, 0),
    nextWave: perWave.find((w) => w.committed < w.tasks.length)?.wave ?? null, perWave,
  };
}

// The drive band's view of the plan (scripts/drive-progress.mjs): the overview and every Dispatch Map
// task's position with its ledger lines, read as waveSetup reads them. null when the state names no
// plan with a Dispatch Map, or the ledger slot is a previous cycle's.
export function planProgress({ root, statePath, ledgerPath = null }) {
  const stateText = readFileSync(resolve(statePath), "utf8");
  const plan = known(field(stateText, "plan"));
  const slot = ledgerSlotState({ root, plan, run: known(field(stateText, "run")) });
  const planText = readPlan(root, plan);
  if (!plan || slot === "stale" || !parseDispatchMap(planText)) return null;
  const ledger = ledgerPath ? resolve(ledgerPath) : join(root, ".devcycle", "ledger.md");
  const lines = readLedger(ledger, plan, slot);
  const map = mapPositions(root, planText, lines, ledger);
  const byTask = Map.groupBy(lines, (l) => l.task);
  return { overview: overviewOf(map), positions: map.positions, entries: new Map([...map.positions.keys()].map((task) => [task, byTask.get(task) ?? []])) };
}

// Under a walk=session row no task has its own agents, so the last ledger event does not pick the step:
// the session implements the task until its own tests have been red ROUND_CAP times since the user
// last decided on it (references/resume.md § Resuming a wave's per-task position).
const sessionNext = (entries) => (ownTestReds(entries) < ROUND_CAP ? "implement" : "needs-user");

function wavePosition(root, planText, { waves, positions }, lines, inSession) {
  const blocks = new Map(taskBlocks(planText).map(({ num, text }) => [String(num), text]));
  const files = taskFileMap(planText);
  const byTask = Map.groupBy(lines, (l) => l.task);
  const done =new Set([...positions].filter(([, p]) => p.position === "committed").map(([task]) => task));
  const current = waves.find(([, nums]) => nums.some((num) => !done.has(String(num))));
  if (!current) return { wave: null, tasks: [], dispatchable: [], pendingDecision: null };
  const [wave, nums] = current;
  const ready = (task) => dependenciesOf(blocks.get(task) ?? "").every((dep) => done.has(dep));
  const filesOf = (task) => [...(files.get(Number(task)) ?? [])];
  // What playbooks/executing-waves.md's per-task steps take from the plan. Every task still to commit
  // carries them, so one resumed at a reviewer dispatch, the commit or a re-gate has its evidence class,
  // test command and gate command too, with the round its next review takes.
  const briefInputs = (task) => {
    const block = blocks.get(task) ?? "";
    const taskFiles = filesOf(task);
    const evidence = fieldValue(block, "Evidence");
    return { files: taskFiles, evidence, evidenceClass: evidence?.split(/\s+/)[0] ?? null, testCmd: taskTestCommand(block, taskFiles),
      gateCmd: gateCommand(planText, Number(task))?.cmd ?? null };
  };
  const withInputs = (task, position) => position.next === "done" ? { task, ...position }
    : { task, ...position, ...(inSession && { next: sessionNext(byTask.get(task) ?? []) }), ...briefInputs(task), reviewRound: nextReviewRound(byTask.get(task) ?? []) };
  // playbooks/executing-waves.md § Wave formation runs by readiness, never by written order: a later
  // Map wave's task whose dependencies are committed joins the current one's.
  const early = waves.filter(([w]) => w > wave).flatMap(([, n]) => n.map(String)).filter((task) => !done.has(task) && ready(task));
  const tasks = [...nums.map(String), ...early].map((task) => withInputs(task, positions.get(task)));
  const rowOf = new Map(waves.flatMap(([w, n]) => n.map((num) => [String(num), { wave: w, tasks: n }])));
  // ...and never beside a task whose files overlap its own: an undispatched task waits while a task
  // in flight, or one picked before it, holds one of its files.
  const held = new Set(tasks.filter((t) => t.position !== "not-dispatched" && t.position !== "committed").flatMap((t) => filesOf(t.task)));
  const dispatchable = [];
  for (const { task, position, next } of tasks) {
    if (!IMPLEMENTER_NEXT.has(next) || !ready(task)) continue;
    const taskFiles = filesOf(task);
    if (position === "not-dispatched" && taskFiles.some((f) => held.has(f))) continue;
    for (const f of taskFiles) held.add(f);
    dispatchable.push({ task, ...briefInputs(task), dependencies: dependenciesOf(blocks.get(task) ?? ""), mapRow: rowOf.get(task) });
  }
  const pending = tasks.find((t) => t.position === "exhausted-unresolved");
  return { wave, tasks, dispatchable, pendingDecision: pending ? { task: pending.task, loopId: reviewLoopId(pending.task) } : null };
}

export const pluginUpdateDetail = (from, to) =>
  `The devcycle plugin updated from ${from} to ${to} while the driver was running, so this session did no work. Restart Claude Code, then run /devcycle:continue to carry on with ${to}.`;

// No update is known here, only that nothing can be compared.
const UNREADABLE_DRIVER_VERSION_DETAIL =
  "The driver could not read its devcycle plugin version when it started, so this session cannot confirm it matches and did no work. Restart Claude Code, then run /devcycle:continue.";

// null when the file cannot be read, which differs from any text the first read held.
const stateTextAt = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

// The start path's escalation question reads this (references/drive.md): which uncommitted tasks'
// implementers a qualified list rule would place above the session's model. It reads the plan, not the
// ledger, whose preamble may not exist yet on a first start. It decides no model: every model it reports
// is resolveRole's.
function predictEscalation({ planText, map, stateText, recordedKnobs, sessionModel, policy }) {
  if (!sessionModel) return null;
  const planHash = escalationPlanHash(planText);
  const answered = parseEscalateToken(field(stateText, "drive") ?? "");
  if (answered?.planHash === planHash && answered.ceilingFamily === ceilingFamily(sessionModel)) return null;
  const knob = parseRecordedLine(recordedKnobs ?? "")[policy.roles.implementer.knob];
  const target = escalationTarget({ ceiling: sessionModel, knob });
  if (!target) return null;
  const table = loadTable();
  const facts = new Map([...map.positions].filter(([, { position }]) => position !== "committed")
    .map(([task]) => [task, planTaskFacts(planText, task) ?? {}]));
  // A pinned knob can hold a listed task at or below the session, where there is nothing to approve.
  const tasks = listedTasks([...facts].map(([task, own]) => ({ task, facts: own })), policy).filter(({ task }) => {
    const { model } = resolveRole("implementer", { ceiling: sessionModel, driven: true, knob, facts: { task: facts.get(task) }, escalation: target, policy });
    return rank(model, table) > rank(sessionModel, table);
  });
  return tasks.length ? { family: target.family, model: target.id, sessionModel, planHash, tasks } : null;
}

// The interactive session's model, or null when its transcript cannot be read.
function liveModel(env, cwd) {
  try {
    return resolveDepth(env, cwd, {}).model ?? null;
  } catch {
    return null;
  }
}

const NO_START_QUESTIONS = { escalation: null, ceilingMismatch: null };

// What a driver start may have to ask a person first (references/drive.md).
function startQuestions({ drive, env, cwd, ...plan }) {
  const live = liveModel(env, cwd);
  const recorded = drive.row === "auto" ? drive.model ?? null : null;
  const sessionModel = drive.row === "auto" ? recorded : live;
  const switched = recorded && live && familyOf(live) !== familyOf(recorded);
  return {
    escalation: predictEscalation({ ...plan, sessionModel }),
    ceilingMismatch: switched ? { row: recorded, live } : null,
  };
}

// Whether `dir` is `checkout` itself or lies inside it, by real path; false with no checkout.
function withinCheckout(dir, checkout) {
  if (checkout === null) return false;
  const down = relative(realpathSync.native(checkout), realpathSync.native(dir));
  return !down.startsWith("..") && !isAbsolute(down);
}

// `settle(checked)` is the format settle (see waveSetup): given the state's resume-check verdict it
// returns scripts/cycle-format.mjs's settleFormat result, and null skips it.
function readSetup(opts) {
  const { statePath, drive = false, knobsLine = null, ledgerPath = null, env = process.env, cwd = process.cwd(), pluginVersion = installedVersion(), settle = null,
    lockUnavailable = driveLockUnavailable, policy = loadPolicy() } = opts;
  const abs = resolve(cwd, statePath);
  let stateText;
  try {
    stateText = readFileSync(abs, "utf8");
  } catch {
    throw new Error(`cannot read state file: ${abs}`);
  }
  // The checkout the state file belongs to: the directory holding its .devcycle/, where the ledger,
  // the findings and the drive lock live too.
  const root = dirname(dirname(abs));
  const summary = describe(abs);
  // describe has asked git for the state file's checkout. That answers for `root` too only when `root`
  // is inside it: a state file not under a .devcycle/ can put `root` above the repository.
  const inCheckout = withinCheckout(root, summary.checkout);
  if (!inCheckout) workTreeRoot(root); // throws `not a git repository: <root>` — an environment error, exit 3

  const plan = known(field(stateText, "plan"));
  const recordedKnobs = field(stateText, "knobs");
  const declined = field(stateText, "knobs-declined");
  const state = {
    stage: summary.stage, branch: summary.branch, request: summary.request, plan, run: known(field(stateText, "run")),
    knobsLine: recordedKnobs, knobsDeclined: Boolean(declined && knobsLine && sameRecorded(declined, knobsLine)), stopped: null,
  };
  const ledger = ledgerPath ? resolve(cwd, ledgerPath) : join(root, ".devcycle", "ledger.md");
  const slot = ledgerSlotState({ root, plan, run: state.run });
  const lines = readLedger(ledger, plan, slot);
  const driver = classifyDrive({ statePath: abs });
  const planText = readPlan(root, plan);
  // Beside a running driver nothing is acted on, so nothing is judged: not even the depth.
  const attach = !drive && driver.running;
  const depth = attach ? null : depthReading(env, cwd);
  const result = {
    ok: true, action: "resume", state, knobDrift: [], branch: null, depth, wave: null, tasks: [], dispatchable: [],
    pendingDecision: null, drive: driveStatus(root, abs, stateText, planText, lines, knobsLine), entryLines: [], appended: [], depthBand: depth?.band ?? null,
    handoff: { ...parseHandoff(field(stateText, "handoff")), ask: false, uncontrolled: null }, formatQuestion: null, formatReport: [],
  };
  // A stop on one task's pending decision names it, so the answer is recorded as that task's.
  const stop = (stopReason, stopDetail, stopTask = null) => ({ ...result, action: "stop", stopReason, stopDetail, stopTask });

  // A live lock is not proof enough: only a session the lock's driver started carries the token
  // whose hash the lock holds, so `--drive` typed in any other session is refused (spec 4.B.3).
  const token = env.DEVCYCLE_DRIVE_TOKEN;
  if (drive && !holdsDriveToken(root, abs, token))
    return stop("no-driver", `no live driver lock names ${abs} with this session's drive token`);
  if (drive && !result.drive.opted) return stop("not-opted-in", "the state file carries no drive: auto row");
  // A driver from before this variable existed rejects any reason its own schema lacks, and would end
  // `failed` and restart, so needs-user is the one route that reaches it as a stop for a person. An
  // installed version that cannot be read confirms nothing and blocks nothing. A driver that could not
  // read its own is a stop for a person whatever this session reads: nothing can be compared.
  const started = env.DEVCYCLE_DRIVER_PLUGIN_VERSION;
  if (drive && started === UNREADABLE_PLUGIN_VERSION) return stop("needs-user", UNREADABLE_DRIVER_VERSION_DETAIL);
  if (drive && pluginVersion) {
    if (started === undefined) return stop("needs-user", pluginUpdateDetail("an earlier version", pluginVersion));
    if (started !== pluginVersion) return stop("plugin-updated", pluginUpdateDetail(started, pluginVersion));
  }
  // A branch held by another worktree is an ok result here (not a failure) so the entry lines and stale
  // checks still run for it; the verdict below carries it.
  const checked = checkState(abs, { cwd, allowBranchHeld: true, stateCheckout: summary.checkout });
  // The format settles here, after the gates that decide whether this session may act at all and
  // before any verdict reads the cycle: a migration may rename the stage or rewrite the ledger, so
  // what it changes is read again from the top.
  const settled = settle ? settle(checked) : { status: "none" };
  if (settled.status === "driver-live") result.formatReport = settled.report;
  if (settled.status === "locked" || settled.status === "failed") return stop("cycle-format", settled.detail);
  if (settled.status === "question" && drive) return stop("needs-user", settled.question);
  // Every migration rewrites state.md last, so state text that is not what this read started from means a
  // migration (this session's, or another's that finished in the gap since the first read) has
  // changed the cycle under it. That is the whole staleness, so it is the one test. The read is
  // repeated to refresh the data and never to discard what the check decided: a question or a live
  // driver is replayed into it, since neither wrote anything.
  if (settle && (settled.status === "migrated" || stateTextAt(abs) !== stateText)) {
    const replay = settled.status === "question" || settled.status === "driver-live";
    const again = readSetup({ ...opts, settle: replay ? () => settled : null });
    return { ...again, formatReport: settled.report ?? again.formatReport };
  }
  if (settled.status === "question") result.formatQuestion = settled.question;
  state.stopped = checked.stopped ?? null;
  if (checked.kind === "foreign") return stop("foreign-state", `its root: ${checked.recordedRoot} is not this checkout (${checked.actualRoot})`);
  if (checked.kind === "elsewhere") {
    const holds = checked.rule === "other-checkout" ? ` — your checkout ${checked.holdsBranch ? "holds" : "does not hold"} the recorded branch` : "";
    return stop("foreign-state", `${checked.errors[0]}${holds}`);
  }

  const map = mapPositions(root, planText, lines, ledger);
  Object.assign(result, { overview: overviewOf(map), ledgerSlot: slot });
  const decided = (decision) => ({ ...result.drive, ...decision, result: driver });
  if (attach) return { ...result, action: "drive", drive: decided({ lock: { pid: driver.pid, log: driver.log }, action: "attach", writeRow: null, writeVia: null, confirm: null, gate: null }) };
  if (checked.kind === "format") return stop("cycle-format", checked.errors[0]);
  if (!checked.ok) return stop("resume-check", checked.errors.join("; "));
  if (state.stage !== "execution")
    return result.formatQuestion ? result : stop("resume-check", `the state file is at stage ${state.stage}, not execution`);

  // A format question still waiting comes first: before its answer the ledger may not read as this cycle's.
  if (!result.formatQuestion) {
    // Started: this plan's own ledger exists. Without a plan or a ledger both sides are empty, which is no start.
    const begun = Boolean(plan) && slot !== "stale" && ledgerPlan(ledger) === plan;
    const refusal = executionRefusal(stateText, root, { started: begun });
    if (refusal) return stop("needs-user", refusal);
  }

  result.entryLines = checked.lines;
  result.knobDrift = recordedKnobs && knobsLine
    ? compareKnobs(parseRecordedLine(recordedKnobs), parseRecordedLine(knobsLine)).map((c) => `${c.key}: ${c.old} → ${c.new}`)
    : [];
  result.branch = branchVerdict(root, field(stateText, "branch"), inCheckout ? checked.protectedBranch : undefined);
  if (checked.branchHeld) result.branch = { ...result.branch, verdict: "elsewhere", worktree: checked.branchHeld.worktree };
  Object.assign(result, wavePosition(root, planText, map, lines, result.drive.walk === "session"));
  if (!drive) {
    let decision = driveAction(result.drive, driver, result.pendingDecision, result.overview.waves);
    // Windows only (scripts/drive-lock.mjs): a lock this machine cannot take would fail the start after
    // the row is written (#417), so the session asks before writing anything.
    const reason = DRIVER_STARTS.has(decision.action) ? lockUnavailable() : null;
    if (reason) decision = { action: "unavailable", writeRow: null, writeVia: null, confirm: null, gate: null, reason };
    // A recorded driver end or stop asks its own question instead (references/resume.md § The state file).
    const ask = result.handoff.state === "pending" && !state.stopped && decision.action !== "gate" && !(decision.action === "start" && driver.next !== "none");
    // Only a manual walk reads the wave. Any other action is the drive step's, so the output carries
    // no walk fields a session could act on instead (commands/continue.md § Execution resume).
    const walk = decision.action === "manual" ? {} : { action: "drive", ...NO_WALK };
    // The not-ready question becomes the recovery gate when the session before this one ended uncontrolled.
    const interrupted = ask ? uncontrolledStop({ statePath: abs, env }) : null;
    const uncontrolled = interrupted && { since: interrupted.since, label: interrupted.label };
    const questions = DRIVER_STARTS.has(decision.action)
      ? startQuestions({ planText, map, stateText, recordedKnobs, drive: result.drive, env, cwd, policy }) : NO_START_QUESTIONS;
    return { ...result, ...walk, handoff: { ...result.handoff, ask, uncontrolled }, drive: decided({ ...decision, ...questions }) };
  }

  // Drive mode: every gate continue would ask about is a stop (spec 4.B.3).
  result.drive = decided({ action: "none", writeRow: null, writeVia: null, confirm: null, gate: null });
  if (result.knobDrift.length && !state.knobsDeclined) return stop("knob-drift", result.knobDrift.join("; "));
  if (result.branch.verdict !== "ok")
    return stop("branch", `recorded ${result.branch.recorded ?? "none"}, current ${result.branch.current ?? "unknown"}: ${result.branch.verdict}${result.branch.worktree ? ` (checked out in ${result.branch.worktree})` : ""}`);
  if (startsTooDeep(depth.reset))
    return stop("depth-at-start", `the session starts at ${depth.tokens} tokens (${depth.reset.action} by the ${depth.reset.rule} rule, band ${depth.band})`);
  const waiting = result.tasks.find((t) => t.next === "needs-user");
  if (waiting) return stop("needs-user", `task ${waiting.task}: ${waiting.position}`, waiting.task);
  return result;
}

// The token, opt-in and driver-version stops are decided before anything is written; then the format
// settles (scripts/cycle-format.mjs) and the cycle is read as the migration left it.
export function waveSetup(opts) {
  const { statePath, drive = false, formatAnswer = null, cwd = process.cwd() } = opts;
  const abs = resolve(cwd, statePath);
  return readSetup({ ...opts, settle: (checked) => settleFormat(abs, { checked, answer: formatAnswer, driven: drive }) });
}

export const DETAIL_FILE = "wave-setup.json";

// A stop and an attach are acted on as they stand. Beside a running driver the detail file is also the
// driven session's, which an attaching session must not overwrite.
const trimmable = (result) => result.action !== "stop" && result.drive?.action !== "attach";

// The CLI's print: the fields the next step acts on, `detail` naming the file that holds the whole result.
export function printedSetup(result, detail) {
  if (!trimmable(result) || !detail) return result;
  const { state, depth, dispatchable, drive: { result: driver, ...drive }, overview: { perWave, ...overview } } = result;
  const uncommitted = result.tasks.filter((t) => t.next !== "done");
  const sharedGate = uncommitted.length > 0 && uncommitted.every((t) => t.gateCmd === uncommitted[0].gateCmd);
  return {
    ...result,
    detail,
    state: { ...state, knobsLine: state.knobsLine ? "recorded" : null },
    depth: depth?.reset.action === "continue" ? { reset: { action: "continue" } } : depth,
    tasks: result.tasks.map(({ evidence, gateCmd, ...task }) => sharedGate || gateCmd === undefined ? task : { ...task, gateCmd }),
    ...(sharedGate && { gateCmd: uncommitted[0].gateCmd }),
    dispatchable: dispatchable.map((d) => d.task),
    drive: driver?.next === "none" ? drive : { ...drive, result: driver },
    // Only the drive step's start path prints the per-wave lines.
    overview: result.action === "drive" ? { ...overview, perWave } : overview,
  };
}

// The written file's path, or null when nothing was written and the print has to carry everything.
function writeDetail(result, statePath) {
  if (!trimmable(result)) return null;
  const path = join(dirname(resolve(statePath)), DETAIL_FILE);
  try {
    atomicWrite(path, JSON.stringify(result) + "\n");
    return path;
  } catch {
    return null;
  }
}

const FLAGS = { "--state": "value", "--drive": "none", "--knobs": "value", "--ledger": "value", "--format-answer": "value" };

function cli(argv) {
  const flags = taskFlags(argv, FLAGS, ["--state"]);
  const formatAnswer = flags["--format-answer"] ?? null;
  if (formatAnswer !== null && formatAnswer !== "yes" && formatAnswer !== "no") throw new UsageError(`--format-answer takes yes or no, got ${JSON.stringify(formatAnswer)}`);
  const result = waveSetup({ statePath: flags["--state"], drive: flags["--drive"] === true, knobsLine: flags["--knobs"] ?? null, ledgerPath: flags["--ledger"] ?? null, formatAnswer });
  return printedSetup(result, writeDetail(result, flags["--state"]));
}

if (isMain(import.meta.url, process.argv[1])) runTaskScript("wave-setup", () => cli(process.argv.slice(2)));
