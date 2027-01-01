#!/usr/bin/env node
// Called once the reviewer's envelope returns: reads the findings file's verdict block, telling an
// absent file from one with no usable verdict (references/evidence.md § Reviewer verdicts), then writes the `review-verdict`
// ledger line, the reviewer's `dispatch` run-record row, the `verdict` row and, on needs-changes, the
// `review-reject` event row — all against the round's `review-round` line, so a re-run after a crash
// adds nothing twice.
// A rejected round 3 is the review loop's exhaustion: its status file is written per
// references/loops.md and the task becomes a user decision (references/resume.md). task-commit.mjs
// writes the same status when the green gate rejects round 3's acceptance.
// A rejection also cancels the task's early gate proof (src/execute/early-proof.mjs) and starts the next
// waiting task's.
// Given task-commit.mjs's --subject, an accepted verdict commits in the same call, and the result is
// the commit's with this verdict under `verdict`. A task that declares its output untracked is recorded
// by that call without a commit, gate or trailer.
// Contract: references/ledger.md § Task scripts.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import platform from "../../workflows/lib/platform.js";
import { DISPATCH_ENDED } from "./dispatch-health.mjs";
import { roundFindingsPath } from "./dispatch-paths.mjs";
import { cancelEarlyProof, startNextEarlyProof } from "./early-proof.mjs";
import { gitToplevel } from "../core/git-identity.mjs";
import { LEDGER_REL } from "../core/pure/devcycle-paths.mjs";
import { RETRY_CAP } from "../core/pure/retry-cap.mjs";
import { SEVERITIES } from "../core/pure/severities.mjs";
import { ledgerEntries, ledgerPlan, parseLedgerLine } from "../core/ledger.mjs";
import { isMain } from "../../scripts/is-main.mjs";
import { ROUND_CAP, exhaustReviewLoop } from "../../scripts/review-loop.mjs";
import { validateCulprit } from "../../scripts/run-record.mjs";
import { now } from "../../scripts/stamp.mjs";
import { commitArgs, taskCommit } from "./task-commit.mjs";
import { readDispatchRecord } from "./task-dispatch.mjs";
import {
  MISSING_FINDINGS, UsageError, appendLedgerLine, appendRunRecordOnce, checkIds, countFlag, distinctRejections, isNoVerdict,
  latestKeyed, ledgerKey, nextRetry, rejectedBlocking, rejectedOutcome, retryCount,
  runTaskScript, taskFacts, taskFlags, taskGate, unparseableFindings, workTreeRoot,
} from "./task-ledger.mjs";
import { testProofProblem } from "../../scripts/test-evidence.mjs";

const FLAGS = {
  "--run": "value", "--task": "value", "--round": "value", "--findings": "value", "--evidence-class": "value",
  "--ledger": "value", "--plan": "value", "--test-cmd": "value", "--subject": "value", "--trailers": "value",
  "--culprit": "value",
};
const REQUIRED = ["--run", "--task"];
const COMMIT_FLAGS = ["--plan", "--test-cmd", "--subject", "--trailers", "--culprit"];
const COMMIT_REQUIRED = ["--plan", "--test-cmd", "--subject"];
const EVIDENCE_CLASSES = new Set(["red-green", "green-green", "convention"]);
// The verdict outcomes this script writes, beside its no-verdict (isNoVerdict) one;
// task-commit.mjs's green-gate lines share the event. A bare `rejected` predates the blocking count.
const isOwnRejection = (outcome) => outcome === "rejected" || rejectedBlocking(outcome) !== null;
const isOwnVerdict = (outcome) => outcome === "accepted" || isOwnRejection(outcome);
// Blocking-ness is derived from severity (references/findings.md § Severity): critical and high block.
const BLOCKING_RE = /^\s*\d+\.\s*\[(critical|high)\]/i;
const FINDING_RE = new RegExp(`^\\s*\\d+\\.\\s*\\[(${SEVERITIES.join("|")})\\]`, "i");

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
// Whether `line` is a fence marker that closes the block the `open` marker began.
const closesFence = (line, open) => {
  const marker = line.match(FENCE_RE)?.[1];
  return Boolean(marker) && marker[0] === open[0] && marker.length >= open.length;
};

// The lines outside fenced code blocks: inside one, a reviewer quotes a verdict or a finding without
// giving it.
function unfencedLines(text) {
  let fence = null;
  return text.split("\n").filter((line) => {
    if (fence ? closesFence(line, fence) : FENCE_RE.test(line)) {
      fence = fence ? null : line.match(FENCE_RE)[1];
      return false;
    }
    return !fence;
  });
}

// A file that is one fenced block and nothing else — references/evidence.md's verdict shape copied
// with its fence — is read as the block's text.
function unwrapWholeFence(text) {
  const lines = text.replace(/^\s*\n/, "").trimEnd().split("\n");
  const open = lines[0].match(FENCE_RE)?.[1];
  const inner = lines.slice(1, -1);
  const whole = open && lines.length > 1 && closesFence(lines.at(-1), open) && !inner.some((line) => closesFence(line, open));
  return whole ? inner.join("\n") : text;
}

// A re-review's note that an earlier finding is resolved: the word, alone or after the finding's
// label and a colon, then a full stop or the end of the line (a colon only after the emphasised
// word), with no contrast opening what follows. Every other line counts: a dropped finding is worse
// than a counted note.
const RESOLVED_NOTE_RE = /^\s*(?:(?:`[^`]*`|\.(?!\s)|[^`.:])*:)?\s*(?:(?:[*_]+resolved[*_]+:|[*_]*resolved[*_]*\.(?=[*_]*(?:\s|$)))(?![*_\s]*(?:but|however|yet|although|though|still|only|except|partly|partially)\b)|[*_]*resolved[*_]*\s*$)/i;

const HEADING_RE = /^\s*#{1,6}\s/;

// Each numbered finding in file order, with its text up to the next one or a heading; a resolved note is
// none.
export function numberedFindings(text) {
  const findings = [];
  let open = null;
  for (const line of unfencedLines(unwrapWholeFence(text))) {
    const m = FINDING_RE.exec(line);
    if (m) {
      const first = line.slice(m[0].length);
      open = RESOLVED_NOTE_RE.test(first) ? null : { severity: m[1].toLowerCase(), text: first.trim() };
      if (open) findings.push(open);
    } else if (HEADING_RE.test(line)) open = null;
    else if (open && line.trim()) open.text += ` ${line.trim()}`;
  }
  return findings;
}

export const findingSeverities = (text) => numberedFindings(text).map(({ severity }) => severity);

const VERDICT_WORD = "accept|accepted|approve|approved|needs-changes";
const VERDICT_RE = new RegExp(`^\\s*Verdict:\\s*(${VERDICT_WORD})\\s*$`, "i");
const VERDICT_HEADING_RE = /^\s*#{1,6}\s+Verdict:?\s*$/i;
const WORD_RE = new RegExp(`^\\s*(${VERDICT_WORD})\\s*$`, "i");
const CULPRIT_RE = /^\s*Culprit:\s*(\S+)\s*$/i;
// A heading (`#`…`######`) or list (`-`, `+`) marker before a verdict block line is markup; `*` is
// already gone with the emphasis.
const unmarked = (line) => line.replace(/^\s*(?:#{1,6}\s+|[-+]\s+)/, "");

const UNPROVEN_ACCEPT = "accept without proof that a test ran";
const EXPECTED_VERDICT ="Verdict: accept, or Verdict: needs-changes with a Culprit: <slug> line under it (references/evidence.md § Reviewer verdicts)";

// The verdict block's two header lines, tolerating the emphasis, code spans and heading or list
// markers a markdown author wraps them in, either case, and the `approve` / `approved` / `accepted` a
// reviewer writes for accept; a `Verdict` heading may carry its word alone on the next line. A file
// with no usable verdict returns `{ reason }`, one of a fixed set the ledger outcome names.
export function parseVerdict(text) {
  const lines = unfencedLines(unwrapWholeFence(text));
  const plain = lines.map((line) => line.replace(/[*`]/g, ""));
  const verdicts = new Set(plain.flatMap((line, i) => {
    const word = unmarked(line).match(VERDICT_RE)?.[1] ?? (VERDICT_HEADING_RE.test(line) ? plain[i + 1]?.match(WORD_RE)?.[1] : undefined);
    const lower = word?.toLowerCase();
    return word ? [lower === "needs-changes" ? lower : "accept"] : [];
  }));
  if (!verdicts.size) return { reason: "no verdict line" };
  if (verdicts.size > 1) return { reason: "conflicting verdicts" };
  const [verdict] = verdicts;
  const blocking = lines.filter((line) => BLOCKING_RE.test(line)).length;
  if (verdict === "accept") return blocking ? { reason: "accept lists a blocking finding" } : { verdict, culprit: null, blocking };
  const culprit = plain.map((line) => unmarked(line).match(CULPRIT_RE)?.[1]).find(Boolean);
  if (!culprit || validateCulprit(culprit).length) return { reason: "needs-changes without a valid culprit" };
  return { verdict, culprit, blocking };
}

// `report` is the implementer's, null when the ledger names none: an accept of a run nobody could read is no
// verdict until it quotes proof that a test ran.
function readVerdict(root, findingsAbs, report, evidenceClass) {
  if (!existsSync(findingsAbs)) return { reason: "absent file", absent: true };
  const text = readFileSync(findingsAbs, "utf8");
  const parsed = parseVerdict(text);
  const problem = parsed.verdict === "accept" && report ? proofProblem(root, report, text, evidenceClass) : null;
  return problem ? { reason: UNPROVEN_ACCEPT, expected: `${EXPECTED_VERDICT}; ${problem}` } : parsed;
}

// The report the ledger names for the task, its text null when the file is gone.
function latestReport(root, ledger, task) {
  const ref = latestKeyed(ledger, task, "report-received")?.ref;
  if (!ref || ref === "none") return null;
  const path = join(root, ref);
  return { ref, text: existsSync(path) ? readFileSync(path, "utf8") : null };
}

// A report that is gone takes its after capture with it: for a test class that is no proof, not no need of one.
function proofProblem(root, { ref, text }, findings, evidenceClass) {
  if (text !== null) return testProofProblem(root, text, findings, ref);
  return evidenceClass === "convention" ? null : `the report ${ref} cannot be read, so nothing shows that a test ran`;
}

function verdictOutcome(parsed) {
  if (!parsed.verdict) return parsed.absent ? MISSING_FINDINGS : unparseableFindings(parsed.reason);
  return parsed.verdict === "accept" ? "accepted" : rejectedOutcome(parsed.blocking);
}

// A round with no verdict re-dispatches its reviewer, saying what the file lacked and what it should
// hold; absent and unparseable files spend one retry cap between them.
function noVerdictResult(ledger, task, base, parsed, appended) {
  const result = { ...base, reason: parsed.reason, expected: parsed.expected ?? EXPECTED_VERDICT, verdict: null, culprit: null, blocking: null, appended };
  return retryCount(ledger, task, isNoVerdict) > RETRY_CAP
    ? { ...result, action: "needs-user", reason: `retry cap: a third findings file with no verdict (${parsed.reason})` }
    : { ...result, action: "missing-findings" };
}

// The reviewer's `dispatch` row, or null with no routing record: its model is then unknown.
function reviewerDispatch(root, task, { round, retry, stamp }, outcome) {
  const record = readDispatchRecord(root, { task, role: "reviewer", round, retry });
  if (!record?.routing) return null;
  const { model, ...facts } = record.routing;
  return {
    taskId: task, agentType: "devcycle:task-reviewer", model: model ?? facts.ceiling, modelSource: model ? "explicit" : "inherited",
    startedAt: record.startedAt ?? stamp, endedAt: now(), outcome, reviewRound: round, retryIndex: retry, role: "reviewer", ...facts,
  };
}

// The task's ledger lines after the round's review-round line, in file order.
function linesSince(ledger, task, reviewRound) {
  const entries = ledgerEntries(ledger);
  const at = entries.findLastIndex((e) => e.key === reviewRound.key);
  return entries.slice(at + 1).filter((e) => e.task === task);
}

// task-commit.mjs's green-gate lines share the `review-verdict` key space, so a reviewer's verdict
// takes the task's next review-verdict retry rather than its review-round's. A crash re-run finds its
// outcome already the round's latest line and reuses that key; a file that reads otherwise now — one
// that turned up after the round logged it missing — gets a line of its own, so the ledger ends on
// what this run reports.
function verdictRetry(ledger, task, later, outcome) {
  const written = later.findLast((e) => e.event === "review-verdict" && e.key);
  return written?.outcome === outcome ? Number(written.key.split("/")[3]) : nextRetry(ledger, task, "review-verdict");
}

// task-commit.mjs's argv for the commit an accept runs in-process, checked as that script checks it;
// null when no commit flag is given. With --subject, --plan defaults to the ledger's plan and
// --test-cmd to the task's gate. A flag's `=` form keeps a value that starts with `--` its own.
function commitArgv(flags, ledger, cwd) {
  const given = COMMIT_FLAGS.filter((name) => Object.hasOwn(flags, name));
  if (!given.length) return null;
  if (!given.includes("--subject")) {
    const missing = COMMIT_REQUIRED.filter((name) => !given.includes(name));
    throw new UsageError(`${given.join(", ")} needs ${missing.join(", ").replace(/, ([^,]+)$/, " and $1")} too: `
      + "an accepted verdict commits only given --subject, and --plan and --test-cmd then default to the ledger's plan and the task's gate");
  }
  const task = flags["--task"];
  const plan = ledgerPlan(ledger);
  // The ledger's plan path is relative to the checkout whose .devcycle/ holds the ledger.
  const values = {
    "--plan": plan && resolve(cwd, dirname(dirname(ledger)), plan),
    "--test-cmd": taskGate(ledger, task)?.cmd,
    ...flags,
  };
  if (values["--plan"] == null) throw new UsageError("--plan is required: the ledger names no plan");
  if (values["--test-cmd"] == null) throw new UsageError(`--test-cmd is required: the plan names no gate for task ${task}`);
  const argv = ["--run", flags["--run"], "--task", task,
    ...[...COMMIT_FLAGS, "--ledger"].filter((name) => values[name] !== undefined).map((name) => `${name}=${values[name]}`)];
  commitArgs(argv);
  return argv;
}

// A commit that failed after the verdict was recorded: carries what the verdict wrote, so the failure
// output does not read as though nothing was.
class CommitFailed extends Error {
  constructor(cause, verdictFields, appended) {
    super(cause.message, { cause });
    this.verdictFields = verdictFields;
    this.appended = appended;
  }
}

// The commit's result, with the verdict it followed under `verdict` and the verdict's keys first.
function committed(commit, cwd, verdictFields, appended) {
  let result;
  try {
    result = taskCommit(commit, cwd);
  } catch (err) {
    throw new CommitFailed(err, verdictFields, appended);
  }
  return { ...result, verdict: verdictFields, appended: [...appended, ...result.appended] };
}

export function verdict(argv, cwd = process.cwd()) {
  const flags = taskFlags(argv, FLAGS, REQUIRED);
  const { "--run": run, "--task": task } = flags;
  checkIds({ run, task });
  const askedRound = countFlag(flags, "--round", 1);
  const root = workTreeRoot(cwd);
  const ledger = flags["--ledger"] ?? join(root, LEDGER_REL);
  // A plan's **Evidence:** field may carry a gloss after the class ("green-green (behavior-preserving)").
  const evidenceClass = flags["--evidence-class"]?.trim().split(/\s+/)[0] || taskFacts(ledger, task)?.evidenceClass;
  if (!evidenceClass) throw new UsageError(`--evidence-class is required: the plan names none for task ${task}`);
  if (!EVIDENCE_CLASSES.has(evidenceClass))
    throw new UsageError(`--evidence-class must be red-green, green-green or convention, got "${evidenceClass}"`);
  const commit = commitArgv(flags, ledger, cwd);

  const reviewRound = latestKeyed(ledger, task, "review-round", { round: askedRound });
  if (!reviewRound) {
    const asked = askedRound === undefined ? "" : ` round ${askedRound}`;
    throw new Error(`no review-round line for task ${task}${asked} in ${ledger} — dispatch the reviewer through task-dispatch.mjs first`);
  }
  const { round } = reviewRound;
  const later = linesSince(ledger, task, reviewRound);
  // Once the coordinator acted on the round's verdict — any later line of the task but this script's
  // own: the green gate's rejection of it, the fix's dispatch — the round is closed, and reading it
  // again would hand what followed it, an unreviewed fix among them, that round's accept.
  // A dispatch that ended without its output is no action on the round's verdict: its redispatch
  // reviews the same round. Nor is a user's answer given before the verdict is recorded — to a stop
  // for a green gate that could not run, say — since there was no verdict yet to decide on.
  const recordedAt = later.findIndex((e) => e.event === "review-verdict" && !isNoVerdict(e.outcome));
  const closing = later.find((e, i) => e.event !== DISPATCH_ENDED
    && !(e.event === "user-decision" && (recordedAt < 0 || i < recordedAt))
    && !(e.event === "review-verdict" && (isOwnVerdict(e.outcome) || isNoVerdict(e.outcome))));
  // A commit call re-run once the round's accept committed: the accept stands as the ledger holds it,
  // and task-commit.mjs's own re-run adds only what the commit still lacks.
  const accept = commit && closing?.event === "committed" && later.findLast((e) => e.event === "review-verdict" && e.outcome === "accepted");
  if (accept)
    return committed(commit, cwd,
      { verdict: "accept", round, retry: Number(accept.key.split("/")[3]), findingsPath: accept.ref, blocking: 0, culprit: null }, []);
  if (closing)
    throw new UsageError(`round ${round} of task ${task} is closed: its verdict was acted on (${closing.event} ${closing.outcome})`);
  const findingsRel = platform.repoPath(root, flags["--findings"] ? resolve(cwd, flags["--findings"]) : join(root, roundFindingsPath(task, round)));
  const findingsAbs = join(root, findingsRel);
  const parsed = readVerdict(root, findingsAbs, latestReport(root, ledger, task), evidenceClass);
  const accepted = parsed.verdict === "accept";
  const outcome = verdictOutcome(parsed);
  const retry = verdictRetry(ledger, task, later, outcome);

  const appended = [];
  const ledgerLine = () => {
    const r = appendLedgerLine(ledger, { task, event: "review-verdict", outcome, ref: findingsRel, round, retry });
    if (r.appended) appended.push(ledgerKey({ task, event: "review-verdict", round, retry }));
    return parseLedgerLine(r.line);
  };
  const base = { task, round, retry, findingsPath: findingsRel };
  const toplevel = gitToplevel(root);
  const row = (kind, fields, matchKeys) => {
    if (appendRunRecordOnce({ toplevel, run, kind, fields, matchKeys }).appended) appended.push(`rr:${kind}`);
  };
  const dispatchRow = (rowOutcome) => {
    const fields = reviewerDispatch(root, task, reviewRound, rowOutcome);
    if (fields) row("dispatch", fields, ["taskId", "role", "reviewRound", "retryIndex"]);
  };

  if (!parsed.verdict) {
    ledgerLine();
    dispatchRow("rejected");
    return noVerdictResult(ledger, task, base, parsed, appended);
  }

  // The status goes first, so a rejected round 3 never stands in the ledger without it — a line that
  // would read as one more fix to make. A crash between the two leaves the round to read again.
  const loopId = !accepted && round >= ROUND_CAP ? exhaustReviewLoop(root, task, round, parsed.blocking) : null;
  const line = ledgerLine();
  dispatchRow("complete");
  row("verdict", { taskId: task, round, blockingCount: parsed.blocking, evidenceClass, conformance: accepted ? "pass" : "fail" },
    ["taskId", "round", "conformance"]);
  const result = { ...base, verdict: parsed.verdict, culprit: parsed.culprit, blocking: parsed.blocking, appended };
  if (accepted)
    return commit
      ? committed(commit, cwd, { verdict: parsed.verdict, round, retry, findingsPath: findingsRel, blocking: parsed.blocking, culprit: parsed.culprit }, appended)
      : { ...result, action: "accepted" };

  // The event's time is the stamp of the line that first rejected the round, so a re-run after a
  // crash, or the findings file read again, matches the row and is skipped, while a later round's
  // rejection — a review round later and so never within the same second — is not.
  const [first] = distinctRejections([...later, line], isOwnRejection);
  row("event", { event: "review-reject", stage: "execution", task, culprit: parsed.culprit, attributedBy: "coordinator", ts: first.stamp },
    ["event", "task", "ts"]);
  // A fix will change the rejected content, so its early proof could never be used.
  cancelEarlyProof(root, { task });
  startNextEarlyProof({ root, ledger, run });
  if (!loopId) return { ...result, action: "rejected" };
  return { ...result, action: "needs-user", reason: "review loop exhausted-unresolved", loopId };
}

// A failed commit is runTaskScript's failure output, with the recorded verdict beside the error.
function verdictOrCommitFailure(argv) {
  try {
    return verdict(argv);
  } catch (err) {
    if (!(err instanceof CommitFailed)) throw err;
    const usage = err.cause instanceof UsageError;
    process.exitCode = usage ? 2 : 3;
    return {
      ok: false, action: usage ? "usage-error" : "environment-error",
      error: `task-verdict: ${err.message}`, verdict: err.verdictFields, appended: err.appended,
    };
  }
}

if (isMain(import.meta.url, process.argv[1])) runTaskScript("task-verdict", () => verdictOrCommitFailure(process.argv.slice(2)));
