#!/usr/bin/env node
// Called once per implementer or reviewer dispatch, immediately before it: writes the brief the
// coordinator composed (stdin) — an implementer's with its matched lessons and gate command filled
// in (and, for a task a format migration restarted, a warning that its files may hold earlier edits,
// and, after an attempt that ended without its report, src/execute/attempt-note.mjs's note on it),
// every plugin-root placeholder replaced — appends the dispatch's ledger line, and keeps its start
// time and session for the `dispatch` run-record row task-intake writes later and for
// dispatch-health.mjs, which binds the agent to it. A session that dies mid-dispatch therefore still leaves the line that tells the
// resume table where the task stood. A reviewer dispatch takes the task's next review round only,
// and moves aside any findings file already at that round's path, so the verdict task-verdict
// reads back is this dispatch's reviewer's or none. A `--reattempt` dispatch re-sends the brief an
// earlier dispatch saved, at the next retry, so every attempt has its own ledger line and start record;
// an implementer's is re-sent with the note as it holds now.
// The dispatch also resolves its own model through scripts/model-policy.mjs: it passes the cycle's
// ceiling, the task's verified-failure count and plan facts and, for a reviewer, its implementer's
// class step. The policy's audit string is the ledger line's outcome; the facts go in the dispatch record.
// Two dispatches are refused before anything is written: one of waves the driver owns, and the cycle's
// first implementer while the plan's gate is unproven on the base (src/execute/base-proof.mjs).
// Contract: references/ledger.md § Task scripts.
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { atomicWrite } from "../../scripts/atomic-write.mjs";
import { attemptNote, withNote } from "./attempt-note.mjs";
import { baseProofState } from "./base-proof.mjs";
import { PLUGIN_ROOT_PLACEHOLDER } from "../../scripts/citation-grammar.mjs";
import { restartedFromSweep } from "../../scripts/cycle-format.mjs";
import { resolveDepth } from "../../scripts/depth-probe.mjs";
import { briefPathFor, dispatchRecordPath, roundFindingsPath } from "./dispatch-paths.mjs";
import { holdsDriveToken } from "../../scripts/drive-lock.mjs";
import { decidingRow } from "../../scripts/drive-row.mjs";
import { fileChanges } from "./gate-paths.mjs";
import { isMain } from "../../scripts/is-main.mjs";
import { matchedLessons } from "../../scripts/lesson-match.mjs";
import { fieldText } from "../../scripts/md-field.mjs";
import { loadTable, parsePin, rank } from "../../scripts/model-tiers.mjs";
import { ownScript } from "../../scripts/own-script.mjs";
import { attemptFacts, CAPPED_OUTCOME_RE, cappedOutcome, ceilingFrom, classStepOf, escalationPlanHash, escalationTarget, loadPolicy, parseEscalateToken, ranModelOf, resolveRole } from "../../scripts/model-policy.mjs";
import { parseRecordedLine } from "../../scripts/resolve-knobs.mjs";
import { CLOSED_STAGE, loadStages } from "../../scripts/stage-entry.mjs";
import { now } from "../../scripts/stamp.mjs";
import {
  UsageError, appendLedgerLine, checkIds, countFlag, latestKeyed, ledgerKey,
  ledgerPlanText, nextReviewRound, nextRetry, routingAudit, runTaskScript, taskEntries, taskFacts, taskFiles,
  taskFlags, taskGate, verifiedFailures, workTreeRoot,
} from "./task-ledger.mjs";
import { PLUGIN_ROOT } from "../core/plugin-root.mjs";
import { recordedValue } from "../core/pure/state-field.mjs";
import { LEDGER_REL, STATE_FILE } from "../core/pure/devcycle-paths.mjs";
import { ledgerEntries, ledgerPlan } from "../core/ledger.mjs";
import { readJson } from "../core/json-file.mjs";

const FLAGS = {
  "--run": "value", "--task": "value", "--role": "value", "--round": "value", "--ledger": "value",
  "--capture-cmd": "value", "--reattempt": "none", "--orchestrator": "value", "--steps-unspecified": "none", "--model": "value",
};
const ROLES = new Set(["implementer", "reviewer"]);
const LESSONS_LINE_RE = /^\*\*Lessons:\*\*.*$/m;
const LESSONS_HEADER = "**Lessons:** (pull a full record with a line's --lesson hint only if you are about to work in the area it names; a concern line carries none and is self-contained)";

// Where the before/after capture rule lives: every gated brief cites it rather than restating it.
const BEFORE_AFTER_OWNER = "references/evidence.md § File-backed evidence owns the before/after rule";
// Ends the gate line of a brief with a capture command, where the implementer has no run of the gate.
const GATE_IS_THE_COORDINATORS = " — the coordinator runs it when the task is committed; do not run it yourself (references/evidence.md § How wide to test)";

// A gated brief's tail: both captures run the gate. A test-class task whose after a sibling's
// uncommitted red forces narrower keeps the before on the gate and declares the narrowing; a
// convention report keeps identical headers, so its brief offers no narrowing.
const gateLine = (cmd, evidenceClass) =>
  `**Gate command:** \`${cmd}\` — capture both the before and the after with it` +
  (evidenceClass === "convention"
    ? `, byte for byte the same command (${BEFORE_AFTER_OWNER}).\n`
    : `; if a sibling's uncommitted red forces a narrower after, keep the before on this command ` +
      `and declare the narrowing with a \`- Narrowing:\` line (${BEFORE_AFTER_OWNER}).\n`);

// For a task restarted out of the removed sweep, whose implementer would otherwise apply an edit twice.
const EARLIER_EDITS = "**Earlier edits:** this task was part-way through the removed mechanical sweep, so its listed files " +
  "may already hold some of the sweep's edits. Check what each file holds before changing it, and apply no edit twice.\n";

// A task's own test command, pinned in the plan or named by its steps, is its capture command in every
// wave: the whole gate still runs at commit in an isolated worktree, where no sibling's edit reaches it.
const captureLines = (cmd) =>
  `**Capture command:** \`${cmd}\` — pass it as \`capture-evidence.mjs --cmd\` for both the before and the after capture (${BEFORE_AFTER_OWNER}), and copy this line into your report:\n` +
  `- Narrowing: ${cmd} — the task's own test command; the whole gate runs at commit in an isolated worktree\n`;

function briefTail(gate, captureCmd) {
  const gateTail = gate ? (captureCmd ? `**Gate command:** \`${gate.cmd}\`${GATE_IS_THE_COORDINATORS}\n` : gateLine(gate.cmd, gate.evidenceClass)) : "";
  return gateTail || captureCmd ? `\n${gateTail}${captureCmd ? captureLines(captureCmd) : ""}` : "";
}

// A dispatch's start record, or null with none.
export function readDispatchRecord(root, { task, role, round, retry }) {
  const record = join(root, dispatchRecordPath(task, role, round, retry));
  return existsSync(record) ? readJson(record) : null;
}

// What a dispatch was routed on, or null with no record or one written without it.
export const readDispatchFacts = (root, key) => readDispatchRecord(root, key)?.routing ?? null;

// When the dispatch behind a keyed `dispatched` line started: its record's time, else the line's own.
export function implementerStartedAt(root, task, { round, retry, stamp }) {
  const record = readDispatchRecord(root, { task, role: "implementer", round, retry });
  return record ? record.startedAt : stamp;
}

// A findings file already at the round's path is an earlier reviewer's: left there it would read as this
// reviewer's verdict.
function setAside(root, rel, retry) {
  const path = join(root, rel);
  if (existsSync(path)) renameSync(path, path.replace(/(\.md)?$/, `.stale-${retry}.md`));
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

// The state file beside the ledger, or null when there is none to read.
function stateBeside(ledger, cwd) {
  const path = join(dirname(resolve(cwd, ledger)), STATE_FILE);
  try {
    return { path, text: readFileSync(path, "utf8") };
  } catch {
    return null;
  }
}

// The state file beside the ledger records whose waves these are (references/drive.md § The drive row):
// an `auto` drive row, or no row under a recorded unattended knob, gives them to the driver, and
// only a session that driver started holds its token. The driver walks the execution stage alone,
// so at any other stage a dispatch proceeds; a stage missing or outside the enum refuses as if at
// execution. No state file records no mode, so nothing is refused.
function refuseDriverOwnedWaves(ledger, cwd) {
  const state = stateBeside(ledger, cwd);
  if (!state) return;
  const { path: statePath, text: stateText } = state;
  const stage = fieldText(stateText, "stage");
  if (stage !== "execution" && isStage(stage)) return;
  const written = fieldText(stateText, "drive");
  const row = decidingRow(written, ledgerPlanText(resolve(cwd, ledger)));
  const unattended = parseRecordedLine(fieldText(stateText, "knobs")).executionMode === "unattended";
  // A row the file holds but that does not decide is named, so the message agrees with what the file shows.
  const without = written
    ? `, and its \`drive: ${written}\` row is disregarded because it was recorded while the plan had one wave and the plan now has several`
    : " and no drive: row";
  const recorded = /^auto\b/.test(row) ? "a drive: auto row" : !row && unattended ? `executionMode=unattended${without}` : null;
  if (!recorded || holdsDriveToken(dirname(dirname(statePath)), statePath, process.env.DEVCYCLE_DRIVE_TOKEN)) return;
  throw new UsageError(
    `${statePath} records ${recorded}, so its waves run under the driver, and this session holds no live driver's token: ` +
      `run /devcycle:continue so its drive step starts or attaches to the driver, or answer "Walk the waves manually" there to record a manual walk`,
  );
}

// The cycle's first implementer waits for the plan's gate to be proven on the untouched base: a red
// there would otherwise surface as that task's failed commit, after it was built and reviewed. Only at
// execution; with no state file or no plan to read, nothing is refused.
function refuseUnprovenBase(ledger, run, cwd) {
  const stateText = stateBeside(ledger, cwd)?.text;
  if (!stateText || fieldText(stateText, "stage") !== "execution") return;
  const path = resolve(cwd, ledger);
  const planText = ledgerPlanText(path);
  if (planText === null) return;
  const { gate, status, needed } = baseProofState(planText, ledgerEntries(path));
  if (!needed) return;
  throw new UsageError(
    `the first implementer waits for the plan's gate \`${gate}\`, which has ${status ? `a proof recorded ${status}` : "no proof"} on the untouched base: ` +
      `run \`${ownScript("src/execute/base-proof.mjs")} --run ${run} --plan ${ledgerPlan(path)}\` and dispatch once it answers proceed`,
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

// The task's uncommitted diff over its own files, as the reviewer will see it.
export function diffStat(root, files) {
  const changes = fileChanges(root, files);
  return { lines: changes.reduce((sum, { added, removed }) => sum + added + removed, 0), files: changes.length };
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
  return { ...attemptFacts({ failures: verifiedFailures(taskEntries(ledger, task)), ceiling, env, cwd }), task: planned };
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

// The hash of the plan the state file names, or null when it names none or the file does not read.
function planHashOf(stateText, statePath) {
  const planPath = recordedValue(stateText, "plan");
  if (planPath === null) return null;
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
export function routeDispatch({ role, root, ledger, task, orchestrator, stepsUnspecified = false, requested, env = process.env, cwd = process.cwd(), policy = loadPolicy() }) {
  const statePath = join(dirname(resolve(cwd, ledger)), STATE_FILE);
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
  const { roles } = policy;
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
  const { model, dispatch, effort, tier, rung, outcome } = resolveRole(policyRole, { ceiling, driven, knob, facts, escalation, policy, env });
  const asked = requested || parsePin(knob);
  const routing = {
    role, ...(rung === null ? {} : { rung }), tier, effort, ceiling,
    ...(asked ? { requestedModel: asked } : {}),
    model, ...(dispatch ? { dispatchModel: dispatch } : {}), ...planned,
    stepsUnspecified: role === "reviewer" ? sentStepsUnspecified(root, ledger, task) : stepsUnspecified,
    ...(role === "reviewer" ? measuredDiff(root, files) : {}),
  };
  return { model, dispatchModel: dispatch, effort, rung, modelOutcome: cappedNote({ policyRole, ceiling, driven, knob, facts, escalation, token, planHash, model, outcome, targetKnob: recordedKnobs[roles.implementer.knob], asImplementer, policy, env }), routing };
}

// An unlisted task's outcome says which family the approval would have lifted it to: asked of the policy
// itself, so "would have gone higher" is its answer and no second routing rule exists here. The family is
// the one the user was asked about, which wave-setup derives from the implementer knob, so it is derived
// from that knob for either role.
function cappedNote({ policyRole, ceiling, driven, knob, facts, escalation, token, planHash, model, outcome, targetKnob, asImplementer, policy, env }) {
  if (!driven || escalation || !token || token.planHash !== planHash) return outcome;
  const target = escalationTarget({ ceiling, knob: targetKnob });
  if (!target) return outcome;
  const table = loadTable();
  // A capped round's reviewer is asked about the round the approval would have run, which need not be
  // on the approved family.
  const allowed = facts.capped
    ? { ...facts, ...roundFacts(resolveRole("implementer", { ceiling, driven, knob: targetKnob, facts: asImplementer(), escalation: target, policy, env }).outcome) }
    : facts;
  const lifted = resolveRole(policyRole, { ceiling, driven, knob, facts: allowed, escalation: target, policy, env });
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
  const roundFlag = reattempt ? undefined : countFlag(flags, "--round", role === "reviewer" ? 1 : 0);
  if (!reattempt && role === "reviewer" && roundFlag === undefined) throw new UsageError("--round is required for a reviewer dispatch");
  if (flags["--steps-unspecified"] && role !== "implementer") throw new UsageError("--steps-unspecified goes with an implementer dispatch: a reviewer's row takes it from there");
  if (captureCmd !== undefined && (role !== "implementer" || /\n/.test(captureCmd) || !captureCmd.trim()))
    throw new UsageError("--capture-cmd takes one line, on an implementer dispatch only");
  if (!reattempt && !brief.trim()) throw new UsageError("the brief text on stdin is empty");

  const root = workTreeRoot(cwd);
  const ledger = flags["--ledger"] ?? join(root, LEDGER_REL);
  refuseDriverOwnedWaves(ledger, cwd);
  if (role === "implementer") refuseUnprovenBase(ledger, run, cwd);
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
  mkdirSync(join(root, ".devcycle/briefs"), { recursive: true });
  mkdirSync(join(root, ".devcycle/dispatch"), { recursive: true });
  // Read before this dispatch's record and ledger line exist, so it is not taken for an earlier attempt.
  const note = role === "implementer" ? attemptNote({ root, ledgerPath: resolve(cwd, ledger), task }) : null;
  // The saved brief of a re-attempt already carries its lessons block and gate tail.
  let filled = {};
  if (!reattempt) {
    // An implementer brief carries the task's resolved gate, so the brief, the capture helper's cmd:
    // and the evidence check agree with no hand slicing (references/evidence.md § File-backed evidence).
    const gate = role === "implementer" ? taskGate(ledger, task) : null;
    // A note already on the composed brief goes first, or the lessons and gate would be added after it.
    filled = role === "implementer" ? withLessons(withNote(brief, null), root, ledger, task) : { text: brief };
    const warning = role === "implementer" && restartedFromSweep(resolve(cwd, ledger), task) ? `\n${EARLIER_EDITS}` : "";
    const tail = `${warning}${briefTail(gate, captureCmd)}`;
    const body = withPluginRoot(tail ? `${filled.text.replace(/\n*$/, "\n")}${tail}` : filled.text);
    atomicWrite(join(root, briefPath), role === "implementer" ? withNote(body, note) : body);
  } else if (role === "implementer") {
    atomicWrite(join(root, briefPath), withNote(readFileSync(join(root, briefPath), "utf8"), note));
  }
  if (role === "reviewer") setAside(root, roundFindingsPath(task, round), retry);
  atomicWrite(join(root, dispatchRecordPath(task, role, round, retry)),
    JSON.stringify({ startedAt: now(), sessionId: process.env.CLAUDE_CODE_SESSION_ID || null, routing }) + "\n");
  const { appended } = appendLedgerLine(ledger, { task, event, outcome: routed.modelOutcome, ref: briefPath, round, retry });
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
