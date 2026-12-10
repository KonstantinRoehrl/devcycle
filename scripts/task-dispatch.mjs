#!/usr/bin/env node
// Called once per implementer or reviewer dispatch, immediately before it: writes the brief the
// coordinator composed (stdin) — an implementer's with its matched lessons and gate command filled
// in, every plugin-root placeholder replaced — appends the dispatch's ledger line, and keeps its start time and session for the
// `dispatch` run-record row task-intake writes later and for dispatch-health.mjs, which binds the
// agent to it. A session that dies mid-dispatch therefore still leaves the line that tells the
// resume table where the task stood. A reviewer dispatch takes the task's next review round only,
// and moves aside any findings file already at that round's path, so the verdict task-verdict
// reads back is this dispatch's reviewer's or none. A `--reattempt` dispatch re-sends the brief an
// earlier dispatch saved, at the next retry, so every attempt has its own ledger line and start record;
// with `--continuation` it carries a reset agent's continuation into that brief and counts against the
// reset cap, not the retry caps. A file at an implementer's continuation path never outlives the next
// dispatch, and a plain re-attempt first carries one the agent it re-attempts wrote.
// The dispatch also resolves its own model through scripts/model-policy.mjs: it passes the cycle's
// ceiling, the task's verified-failure count and plan facts and, for a reviewer, its implementer's
// class step. The policy's audit string is the ledger line's outcome; the facts go in the dispatch record.
// Contract: references/ledger.md § Task scripts.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import platform from "../workflows/lib/platform.js";
import { spawnSync } from "node:child_process";
import { advisorUseOfRun } from "./advisor-use.mjs";
import { atomicWrite } from "./atomic-write.mjs";
import { PLUGIN_ROOT_PLACEHOLDER } from "./citation-grammar.mjs";
import { perDispatchEffort, resolveEffort } from "./claude-settings.mjs";
import { resolveDepth } from "./depth-probe.mjs";
import { holdsDriveToken } from "./drive-lock.mjs";
import { isMain } from "./is-main.mjs";
import { matchedLessons } from "./lesson-match.mjs";
import { fieldText } from "./md-field.mjs";
import { loadTable, parsePool, rank } from "./model-pool.mjs";
import { CAPPED_OUTCOME_RE, cappedOutcome, ceilingFrom, classStepOf, escalationPlanHash, escalationTarget, loadPolicy, parseEscalateToken, ranModelOf, resolveRole, runAdvisor } from "./model-policy.mjs";
import { installedVersion } from "./platform-sources.mjs";
import { PLANNING_DEFAULT_MODELS } from "./pricing.mjs";
import { writeResetFigures } from "./reset-figures.mjs";
import { parseRecordedLine } from "./resolve-knobs.mjs";
import { runRows } from "./run-record.mjs";
import { CLOSED_STAGE, PLUGIN_ROOT, loadStages } from "./stage-entry.mjs";
import { now } from "./stamp.mjs";
import {
  RESET_CAP, UsageError, appendLedgerLine, checkIds, countFlag, latestKeyed, ledgerKey, nextReviewRound,
  nextRetry, resetCount, resetOutcome, routingAudit, runTaskScript, taskEntries, taskFacts, taskFiles, taskFlags, taskGate,
  verifiedFailures, workTreeRoot,
} from "./task-ledger.mjs";

const FLAGS = {
  "--run": "value", "--task": "value", "--role": "value", "--round": "value", "--ledger": "value",
  "--capture-cmd": "value", "--reattempt": "none", "--orchestrator": "value", "--steps-unspecified": "none", "--model": "value",
  "--continuation": "value",
};
const ROLES = new Set(["implementer", "reviewer"]);
const LESSONS_LINE_RE = /^\*\*Lessons:\*\*.*$/m;
const LESSONS_HEADER = "**Lessons:** (pull a full record with a line's --lesson hint only if you are about to work in the area it names; a concern line carries none and is self-contained)";

// The brief's path for a dispatch: dispatch-health.mjs binds a subagent's transcript to its dispatch by
// finding this path in the dispatch prompt.
export const briefPathFor = (task, role, round) => `.devcycle/briefs/${task}-${role}${round ? `-round-${round}` : ""}.md`;

// The file a reset agent writes, named in its brief.
export const continuationPathFor = (briefPath) => briefPath.replace(/\.md$/, "-continuation.md");
// The heading a re-attempt carries the continuation under.
export const CONTINUATION_HEADING = "## Where the agent before you stopped";

// Where the before/after capture rule lives: every gated brief cites it rather than restating it.
const BEFORE_AFTER_OWNER = "references/evidence.md § File-backed evidence owns the before/after rule";

// A gated brief's tail: both captures run the gate. A test-class task whose after a sibling's
// uncommitted red forces narrower keeps the before on the gate and declares the narrowing; a
// convention report keeps identical headers, so its brief offers no narrowing.
const gateLine = (cmd, evidenceClass) =>
  `**Gate command:** \`${cmd}\` — capture both the before and the after with it` +
  (evidenceClass === "convention"
    ? `, byte for byte the same command (${BEFORE_AFTER_OWNER}).\n`
    : `; if a sibling's uncommitted red forces a narrower after, keep the before on this command ` +
      `and declare the narrowing with a \`- Narrowing:\` line (${BEFORE_AFTER_OWNER}).\n`);

// A concurrent wave's implementer captures its own test command: a sibling's uncommitted red tests
// share the checkout, and the whole gate still runs at commit in an isolated worktree.
const captureLines = (cmd) =>
  `**Capture command:** \`${cmd}\` — pass it as \`capture-evidence.mjs --cmd\` for both the before and the after capture (${BEFORE_AFTER_OWNER}), and copy this line into your report:\n` +
  `- Narrowing: ${cmd} — concurrent wave: siblings' uncommitted edits share the checkout; the whole gate runs at commit in an isolated worktree\n`;

function briefTail(gate, captureCmd) {
  const gateTail = gate ? (captureCmd ? `**Gate command:** \`${gate.cmd}\`\n` : gateLine(gate.cmd, gate.evidenceClass)) : "";
  return gateTail || captureCmd ? `\n${gateTail}${captureCmd ? captureLines(captureCmd) : ""}` : "";
}

// The round's findings path, as references/delegation.md names it: the reviewer writes its verdict
// there, and task-verdict reads it back.
export const roundFindingsPath = (task, round) => `.devcycle/findings/${task}-round-${round}.md`;

const dispatchRecordPath = (task, role, round, retry) => `.devcycle/dispatch/${task}-${role}-${round}-${retry}.json`;

// A dispatch's start record, or null with none.
export function readDispatchRecord(root, { task, role, round, retry }) {
  const record = join(root, dispatchRecordPath(task, role, round, retry));
  return existsSync(record) ? JSON.parse(readFileSync(record, "utf8")) : null;
}

// What a dispatch was routed on, or null with no record or one written without it.
export const readDispatchFacts = (root, key) => readDispatchRecord(root, key)?.routing ?? null;

// When the dispatch behind a keyed `dispatched` line started: its record's time, else the line's own.
export function implementerStartedAt(root, task, { round, retry, stamp }) {
  const record = readDispatchRecord(root, { task, role: "implementer", round, retry });
  return record ? record.startedAt : stamp;
}

// Whether the file at `rel` can be the work of an agent dispatched at `startedAt`: an older one is an
// earlier agent's.
export function writtenSince(root, rel, startedAt) {
  const stat = statSync(join(root, rel), { throwIfNoEntry: false });
  return Boolean(stat?.isFile()) && stat.mtimeMs >= Date.parse(startedAt);
}

// A file already there before a dispatch is an earlier agent's: left at a round's findings path it would
// read as this reviewer's verdict, at a continuation path as proof that this agent reset.
function setAside(root, rel, retry) {
  const path = join(root, rel);
  if (existsSync(path)) renameSync(path, path.replace(/(\.md)?$/, `.stale-${retry}.md`));
}

// The reset a `--continuation` re-attempt carries: the file, and which reset of the round this is.
function carriedReset(path, { root, ledger, task, round, cwd }) {
  const rel = platform.repoPath(root, resolve(cwd, path));
  if (rel.startsWith("..") || !statSync(join(root, rel), { throwIfNoEntry: false })?.isFile())
    throw new UsageError(`no continuation file at ${path}`);
  const spent = resetCount(ledger, task, round);
  if (spent >= RESET_CAP)
    throw new UsageError(`task ${task} has spent its ${RESET_CAP} reset re-dispatches in round ${round}: the next reset is a user decision`);
  return { rel, n: spent + 1 };
}

// An earlier reset's section is replaced, so a brief never stacks stale continuations.
function withContinuation(brief, continuation) {
  const at = brief.indexOf(`\n${CONTINUATION_HEADING}\n`);
  const kept = (at < 0 ? brief : brief.slice(0, at)).replace(/\n*$/, "\n");
  return `${kept}\n${CONTINUATION_HEADING}\n\n${continuation}`;
}

// An implementer brief's `**Lessons:**` line, filled in place with the execution lessons its task's
// **Files:** match, or the block added last when the brief carries no such line. `lessons` is the
// matched line count, null when no plan or Files set resolves and the brief stays as composed.
function withLessons(brief, root, ledger, task) {
  const files = taskFiles(ledger, task);
  if (!files) return { text: brief, lessons: null };
  const matched = matchedLessons({ root, stage: "execution", files: [...files] });
  const block = matched ? `${LESSONS_HEADER}\n${matched}` : "**Lessons:** none";
  const text = LESSONS_LINE_RE.test(brief) ? brief.replace(LESSONS_LINE_RE, () => block) : `${brief.replace(/\n*$/, "\n")}\n${block}\n`;
  return { text, lessons: matched ? matched.split("\n").length : 0 };
}

const withPluginRoot = (text) => text.replaceAll(PLUGIN_ROOT_PLACEHOLDER, () => resolve(PLUGIN_ROOT));

// A stage the cycle enum names: references/stages.json's keys plus the closed stage.
function isStage(stage) {
  try {
    return stage === CLOSED_STAGE || Object.hasOwn(loadStages(), stage);
  } catch {
    return false;
  }
}

// The state file beside the ledger records whose waves these are (references/drive.md § Drive actions):
// an `auto` drive row, or no row under a recorded unattended knob, gives them to the driver, and
// only a session that driver started holds its token. The driver walks the execution stage alone,
// so at any other stage a dispatch proceeds; a stage missing or outside the enum refuses as if at
// execution. No state file records no mode, so nothing is refused.
function refuseDriverOwnedWaves(ledger, cwd) {
  const statePath = join(dirname(resolve(cwd, ledger)), "state.md");
  let stateText;
  try {
    stateText = readFileSync(statePath, "utf8");
  } catch {
    return;
  }
  const stage = fieldText(stateText, "stage");
  if (stage !== "execution" && isStage(stage)) return;
  const row = fieldText(stateText, "drive");
  const unattended = parseRecordedLine(fieldText(stateText, "knobs")).executionMode === "unattended";
  const recorded = /^auto\b/.test(row) ? "a drive: auto row" : !row && unattended ? "executionMode=unattended and no drive: row" : null;
  if (!recorded || holdsDriveToken(dirname(dirname(statePath)), statePath, process.env.DEVCYCLE_DRIVE_TOKEN)) return;
  throw new UsageError(
    `${statePath} records ${recorded}, so its waves run under the driver, and this session holds no live driver's token: ` +
      `run /devcycle:continue so its drive step starts or attaches to the driver, or answer "Walk the waves manually" there to record a manual walk`,
  );
}

// A re-attempt re-sends the round an earlier dispatch of this task and role was sent at: a reviewer's
// open round, an implementer's latest dispatched round (0, or the fix pass's).
function reattemptRound(ledger, task, role) {
  if (role === "reviewer") return nextReviewRound(taskEntries(ledger, task));
  const last = latestKeyed(ledger, task, "dispatched");
  if (!last) throw new UsageError(`task ${task} has no implementer dispatch to re-attempt`);
  return last.round;
}

// The task's uncommitted diff over its own files, as the reviewer will see it: tracked edits from
// numstat, plus each new (untracked) file's lines, since diff cannot see a file the index lacks.
export function diffStat(root, files) {
  const git = (args) => {
    const r = spawnSync("git", ["-C", root, ...args, "--", ...files], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${root}: ${r.stderr ?? r.error?.message}`);
    return r.stdout;
  };
  let lines = 0;
  let changed = 0;
  for (const row of git(["diff", "--numstat", "HEAD"]).split("\n").filter(Boolean)) {
    const [add, del] = row.split("\t");
    changed += 1;
    lines += (add === "-" ? 0 : Number(add)) + (del === "-" ? 0 : Number(del));
  }
  for (const path of git(["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean)) {
    changed += 1;
    const text = readFileSync(join(root, path), "utf8");
    lines += (text.match(/\n/g)?.length ?? 0) + (text && !text.endsWith("\n") ? 1 : 0);
  }
  return { lines, files: changed };
}

// The diff a reviewer is sent to, for the record only: it never changes the model.
function measuredDiff(root, files) {
  if (!files.length) return { diffMeasured: false };
  try {
    const { lines, files: changed } = diffStat(root, files);
    return { diffLines: lines, diffFiles: changed, diffMeasured: true };
  } catch {
    return { diffMeasured: false };
  }
}

function implementerFacts({ ledger, task, planned, ceiling, env, cwd }) {
  const failures = verifiedFailures(taskEntries(ledger, task));
  // Only a retry can use them, so no first attempt pays for a `claude --version`.
  const retried = failures > 0;
  return {
    failures,
    task: planned,
    baseEffort: retried ? resolveEffort({ env, cwd, model: ceiling }).effort : null,
    effortReachable: retried && perDispatchEffort({ env, version: installedVersion().version }).reachable,
  };
}

// What a reviewer is routed on, read off the audit of the implementer round it reviews.
const roundFacts = (audit) => ({ classStep: classStepOf(audit), ranModel: ranModelOf(audit) });

function reviewerFacts(ledger, task, planned) {
  const sent = latestKeyed(ledger, task, "dispatched");
  const audit = sent ? routingAudit(sent.outcome) : "";
  return { ...roundFacts(audit), capped: CAPPED_OUTCOME_RE.test(audit), task: planned };
}

// Whether the task's latest implementer dispatch was sent with --steps-unspecified: its reviewer's row,
// and a re-attempt of the same brief, record what it recorded.
function sentStepsUnspecified(root, ledger, task) {
  const sent = latestKeyed(ledger, task, "dispatched");
  return Boolean(sent && readDispatchFacts(root, { task, role: "implementer", round: sent.round, retry: sent.retry })?.stepsUnspecified);
}

const POLICY_ROLES = { implementer: "implementer", reviewer: "task-reviewer" };

// The advisor calls the run has used so far, read from its record; Infinity where they cannot be counted.
function advisorUsedBy(statePath, stateText) {
  return advisorUseOfRun(runRows(dirname(dirname(statePath)), fieldText(stateText, "run"))).used;
}

// The hash of the plan the state file names, or null when it names none or the file does not read.
function planHashOf(stateText, statePath) {
  const planPath = fieldText(stateText, "plan").split(/\s+/)[0];
  if (!planPath || planPath === "none") return null;
  try {
    return escalationPlanHash(readFileSync(resolve(dirname(dirname(statePath)), planPath), "utf8"));
  } catch {
    return null;
  }
}

// The model a dispatch runs on, resolved through the policy. The ceiling is the state file's drive row
// (a driven run's recorded model, read only by a session holding the live driver's token), else
// --orchestrator, else the running session's transcript; a `requested` model above it is refused, and one
// at or below it is the policy's pin. An `escalate=` token on that row lifts a listed task's escalations to
// its approved family, and notes an unlisted task's capped one.
export function routeDispatch({ role, root, ledger, task, orchestrator, stepsUnspecified = false, requested, env = process.env, cwd = process.cwd() }) {
  const statePath = join(dirname(resolve(cwd, ledger)), "state.md");
  const stateText = existsSync(statePath) ? readFileSync(statePath, "utf8") : "";
  const driveRow = fieldText(stateText, "drive");
  const token = parseEscalateToken(driveRow);
  const planHash = token ? planHashOf(stateText, statePath) : null;
  const { ceiling, driven, escalation } = ceilingFrom({
    driveRow, callerDriven: holdsDriveToken(dirname(dirname(statePath)), statePath, env.DEVCYCLE_DRIVE_TOKEN),
    orchestrator, transcriptModel: () => resolveDepth(env, cwd, {}).model, task, planHash,
  });
  const policyRole = POLICY_ROLES[role];
  const files = [...(taskFiles(ledger, task) ?? [])];
  const planned = taskFacts(ledger, task)
    ?? { files: files.length, newFiles: 0, deps: false, depCount: 0, steps: 0, evidenceClass: null };
  const asImplementer = () => implementerFacts({ ledger, task, planned, ceiling, env, cwd });
  const facts = role === "implementer" ? asImplementer() : reviewerFacts(ledger, task, planned);
  const recordedKnobs = parseRecordedLine(fieldText(stateText, "knobs"));
  const { roles } = loadPolicy();
  let knob = recordedKnobs[roles[policyRole].knob];
  if (requested) {
    const table = loadTable();
    const [requestedRank, limitRank] = [rank(requested, table), rank(escalation ? escalation.id : ceiling, table)];
    if (requestedRank !== null && limitRank !== null && requestedRank > limitRank)
      throw new Error(escalation
        ? `--model ${requested} is above ${escalation.id}, the model task ${task} may escalate to: request a model at or below it, or drop --model to dispatch on the policy's choice`
        : `--model ${requested} is above this cycle's ceiling ${ceiling}: request a model at or below it, or drop --model to dispatch on the policy's choice`);
    knob = requested;
  }
  const { model, dispatch, effort, tier, rung, outcome } = resolveRole(policyRole, { ceiling, driven, knob, facts, escalation });
  const asked = requested || (parsePool(knob).kind === "unset" ? undefined : knob);
  const routing = {
    role, ...(rung === null ? {} : { rung }), tier, effort, ceiling,
    ...(driven ? { advisor: runAdvisor(driveRow, env, { used: advisorUsedBy(statePath, stateText) }).advisor ?? "none" } : {}),
    ...(asked ? { requestedModel: asked } : {}),
    model, ...(dispatch ? { dispatchModel: dispatch } : {}), ...planned,
    stepsUnspecified: role === "reviewer" ? sentStepsUnspecified(root, ledger, task) : stepsUnspecified,
    ...(role === "reviewer" ? measuredDiff(root, files) : {}),
  };
  return { model, dispatchModel: dispatch, effort, rung, modelOutcome: cappedNote({ policyRole, ceiling, driven, knob, facts, escalation, token, planHash, model, outcome, targetKnob: recordedKnobs[roles.implementer.knob], asImplementer }), routing };
}

// An unlisted task's outcome says which family the approval would have lifted it to: asked of the policy
// itself, so "would have gone higher" is its answer and no second routing rule exists here. The family is
// the one the user was asked about, which wave-setup derives from the implementer knob, so it is derived
// from that knob for either role.
function cappedNote({ policyRole, ceiling, driven, knob, facts, escalation, token, planHash, model, outcome, targetKnob, asImplementer }) {
  if (!driven || escalation || !token || token.planHash !== planHash) return outcome;
  const target = escalationTarget({ ceiling, knob: targetKnob });
  if (!target) return outcome;
  const table = loadTable();
  // A capped round's reviewer is asked about the round the approval would have run, which need not be
  // on the approved family.
  const allowed = facts.capped
    ? { ...facts, ...roundFacts(resolveRole("implementer", { ceiling, driven, knob: targetKnob, facts: asImplementer(), escalation: target }).outcome) }
    : facts;
  const lifted = resolveRole(policyRole, { ceiling, driven, knob, facts: allowed, escalation: target });
  return rank(lifted.model ?? ceiling, table) > rank(model ?? ceiling, table) ? cappedOutcome(outcome, target.family) : outcome;
}

export function dispatch(argv, brief, cwd = process.cwd()) {
  const flags = taskFlags(argv, FLAGS, ["--run", "--task", "--role"]);
  const { "--run": run, "--task": task, "--role": role } = flags;
  checkIds({ run, task });
  if (!ROLES.has(role)) throw new UsageError(`--role must be implementer or reviewer, got "${role}"`);
  const reattempt = flags["--reattempt"] === true;
  const captureCmd = flags["--capture-cmd"];
  if (reattempt && (flags["--round"] !== undefined || captureCmd !== undefined))
    throw new UsageError("--reattempt reads the round and the brief from the earlier dispatch: drop --round and --capture-cmd");
  const continuation = flags["--continuation"];
  if (!reattempt && continuation !== undefined)
    throw new UsageError("--continuation goes with --reattempt: it carries a reset agent's continuation into the brief the re-attempt re-sends");
  const roundFlag = reattempt ? undefined : countFlag(flags, "--round", role === "reviewer" ? 1 : 0);
  if (!reattempt && role === "reviewer" && roundFlag === undefined) throw new UsageError("--round is required for a reviewer dispatch");
  if (flags["--steps-unspecified"] && role !== "implementer") throw new UsageError("--steps-unspecified goes with an implementer dispatch: a reviewer's row takes it from there");
  if (captureCmd !== undefined && (role !== "implementer" || /\n/.test(captureCmd) || !captureCmd.trim()))
    throw new UsageError("--capture-cmd takes one line, on an implementer dispatch only");
  if (!reattempt && !brief.trim()) throw new UsageError("the brief text on stdin is empty");

  const root = workTreeRoot(cwd);
  const ledger = flags["--ledger"] ?? join(root, ".devcycle/ledger.md");
  refuseDriverOwnedWaves(ledger, cwd);
  const event = role === "implementer" ? "dispatched" : "review-round";
  const round = reattempt ? reattemptRound(ledger, task, role) : roundFlag ?? 0;
  if (role === "reviewer") {
    const expected = nextReviewRound(taskEntries(ledger, task));
    if (round !== expected) throw new UsageError(`task ${task}'s next review is round ${expected}, not ${round}`);
  }
  const { routing, ...routed } = routeDispatch({
    role, root, ledger, task, orchestrator: flags["--orchestrator"],
    stepsUnspecified: flags["--steps-unspecified"] === true || (reattempt && sentStepsUnspecified(root, ledger, task)),
    requested: flags["--model"], cwd,
  });
  const retry = nextRetry(ledger, task, event);
  const briefPath = briefPathFor(task, role, round);
  if (reattempt && !existsSync(join(root, briefPath))) throw new UsageError(`no saved brief at ${briefPath} to re-attempt`);
  const reset = continuation === undefined ? null : carriedReset(continuation, { root, ledger, task, round, cwd });
  const notePath = role === "implementer" ? continuationPathFor(briefPath) : null;
  // A plain re-attempt's agent may have written its continuation and then died, or hit the reset cap:
  // the note is carried all the same, as no reset.
  const leftBehind = !reset && reattempt && notePath !== null
    && writtenSince(root, notePath, implementerStartedAt(root, task, latestKeyed(ledger, task, "dispatched")));
  const carried = reset?.rel ?? (leftBehind ? notePath : null);
  mkdirSync(join(root, ".devcycle/briefs"), { recursive: true });
  mkdirSync(join(root, ".devcycle/dispatch"), { recursive: true });
  // The saved brief of a re-attempt already carries its lessons block and gate tail.
  let filled = {};
  if (!reattempt) {
    // An implementer brief ends with the task's resolved gate, so the brief, the capture helper's cmd:
    // and the evidence check agree with no hand slicing (references/evidence.md § File-backed evidence).
    const gate = role === "implementer" ? taskGate(ledger, task) : null;
    filled = role === "implementer" ? withLessons(brief, root, ledger, task) : { text: brief };
    const tail = briefTail(gate, captureCmd);
    const body = withPluginRoot(tail ? `${filled.text.replace(/\n*$/, "\n")}${tail}` : filled.text);
    // A reset reviewer's continuation is its findings file, so only an implementer's brief names one.
    atomicWrite(join(root, briefPath),
      role === "implementer" ? `${body.replace(/\n*$/, "\n")}\nContinuation file: ${notePath}\n` : body);
  } else if (carried) {
    const saved = readFileSync(join(root, briefPath), "utf8");
    atomicWrite(join(root, briefPath), withContinuation(saved, readFileSync(join(root, carried), "utf8")));
  }
  if (notePath && notePath !== carried) setAside(root, notePath, retry);
  if (role === "reviewer" && roundFindingsPath(task, round) !== carried) setAside(root, roundFindingsPath(task, round), retry);
  if (role === "implementer") {
    try {
      // The hooks module rescales from the file's model, so any priced one serves when the policy names none.
      writeResetFigures(root, { model: routed.model ?? PLANNING_DEFAULT_MODELS.implementer });
    } catch {
      // Not worth failing a dispatch: with no file the hooks module falls back to the labelled figures.
    }
  }
  atomicWrite(join(root, dispatchRecordPath(task, role, round, retry)),
    JSON.stringify({ startedAt: now(), sessionId: process.env.CLAUDE_CODE_SESSION_ID || null, routing }) + "\n");
  const outcome = reset ? resetOutcome(reset.n, routed.modelOutcome) : routed.modelOutcome;
  const { appended } = appendLedgerLine(ledger, { task, event, outcome, ref: briefPath, round, retry });
  // Moved aside only once the line is written: until then a re-run of this call reads it again.
  if (carried) setAside(root, carried, retry);
  return {
    action: "dispatch", task, role, round, retry, briefPath, ...("lessons" in filled ? { lessons: filled.lessons } : {}), ...routed,
    appended: appended ? [ledgerKey({ task, event, round, retry })] : [],
  };
}

// --help and --reattempt are answered before stdin is read, so neither waits on a brief.
function dispatchMain(argv) {
  runTaskScript("task-dispatch", () => dispatch(argv, argv.includes("--help") || argv.includes("--reattempt") ? "" : readFileSync(0, "utf8")));
}

if (isMain(import.meta.url, process.argv[1])) dispatchMain(process.argv.slice(2));
