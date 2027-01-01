#!/usr/bin/env node
// Commits one accepted execution-stage task: the coordinator's green gate and the acceptance commit
// in one call (references/per-task-cycle.md steps 6-7, references/commit-convention.md § The task
// commit), run on its own or by task-verdict.mjs for the verdict it accepts. The gate is this
// script's own run of the task's gate command (--test-cmd), never a
// report's word, against the commit it has just made: src/execute/commit-proof.mjs runs it in a scratch
// worktree detached at that commit, where no sibling's uncommitted edit reaches it, and a red proof
// takes the commit back. A proof src/execute/early-proof.mjs started for that same content stands in for the
// first run; a narrowed gate never takes one. A commit that lands, or whose red gate rejects its round,
// takes the task off that script's waiting list and starts the next one.
// Each commit carries a `Devcycle-Task: <run>/<task>` trailer, so a re-run after a crash finds it
// and appends only the ledger and run-record lines still missing instead of committing twice.
// A task that declares its output untracked is recorded without a commit, gate or trailer
// (references/ledger.md § Task scripts).
// Under a walk=session drive row there is no reviewer and no plan gate: the task's own test command
// proves the commit and a red-green task's captures must be on disk. An untracked output has no commit,
// so its after capture is that proof. A red proof or a red after capture counts a try, and at the cap
// nothing commits until the user decides.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { requireValue } from "../../scripts/cli-flags.mjs";
import { gateCommand, planTaskFacts, proofPaths, taskBlocks, taskFileMap, taskTestCommand, taskUntrackedOutput } from "./task-files.mjs";
import { isTestClass, testEvidence } from "../../scripts/test-evidence.mjs";
import { walksInSession } from "../../scripts/drive-row-core.mjs";
import { capturePaths, readCapture } from "../../scripts/capture-evidence.mjs";
import { outputProblem } from "./untracked-output.mjs";
import { field } from "../core/pure/md-field-core.mjs";
import { writeCapture } from "../../scripts/evidence-capture.mjs";
import { proofFooter, proveCommit, proveTwice, provesGreen } from "./commit-proof.mjs";
import { changedTaskFiles, commitPaths, missingGatePaths } from "./gate-paths.mjs";
import { cancelEarlyProof, endEarlyRun, startNextEarlyProof, takeEarlyProof } from "./early-proof.mjs";
import { LockTimeoutError, withFileLock } from "../../scripts/file-lock.mjs";
import { eachRecord } from "../core/jsonl.mjs";
import { narrowingAnswered, readAnswerRecords } from "./hold-answers.mjs";
import { validateCulprit } from "../../scripts/run-record.mjs";
import { gitToplevel } from "../core/git-identity.mjs";
import { recordPath } from "../core/run-store.mjs";
import { stateWord } from "../core/pure/state-field.mjs";
import { ANSWERS_REL, LEDGER_REL, STATE_REL } from "../core/pure/devcycle-paths.mjs";
import { committedTasks, ledgerEntries } from "../core/ledger.mjs";
import { isMain } from "../../scripts/is-main.mjs";
import { STDERR_TAIL_CHARS } from "./verdict-step.mjs";
import { INTEGRATION_BRANCHES, USUAL_DEFAULT_BRANCHES, defaultBranches } from "../../scripts/branch-names.mjs";
import {
  ROUND_CAP, exhaustReviewLoop, narrowCommandProblem, narrowDecision, narrowingDecided, pendingReviewLoop, reviewLoopId,
} from "../../scripts/review-loop.mjs";
import {
  GATE_EVENT, GATE_RED_OPENING, GATE_RETRIED_OUTCOME, UNTRACKED_OUTCOME, UsageError, appendLedgerLine, appendRunRecordOnce, checkIds, gateHeldOutcome,
  gateNarrowedOutcome, heldStatus, isNoVerdict, latestKeyed, ledgerKey, nextRetry, ownTestReds, OWN_TESTS_IDLE, ownTestsRed, runTaskScript,
  taskEntries, taskFlags, workTreeRoot,
} from "./task-ledger.mjs";
import { runGit } from "../core/git.mjs";

const TRAILER_KEY = "Devcycle-Task";
const TRAILER_LINE = /^[A-Za-z][A-Za-z0-9-]*: \S/;
// Read, never written: a ledger from before the per-commit proof can still hold one.
const DEFERRED_OUTCOME = "deferred (concurrent sibling edits)";
// One call proves at a time, from its commit through any undo. A second one returns `busy` rather
// than blocking its caller for a whole gate run.
const PROOF_LOCK_WAIT_MS = 2000;
const FLAGS = {
  "--run": "value", "--task": "value", "--plan": "value", "--test-cmd": "value", "--subject": "value",
  "--culprit": "value", "--trailers": "value", "--ledger": "value", "--narrow-test-cmd": "value", "--book-held": "none",
};
const REQUIRED = ["--run", "--task", "--plan", "--test-cmd", "--subject"];

// An optional flag given with no value is the same operator mistake as a missing required one.
function optionalFlag(flags, name, noun) {
  try {
    return requireValue(flags, name, noun);
  } catch (err) {
    throw new UsageError(err.message);
  }
}

// The flags as this script takes them, checked; task-verdict.mjs checks its commit flags with it
// before it writes the verdict an accepted commit follows.
export function commitArgs(argv) {
  const flags = taskFlags(argv, FLAGS, REQUIRED);
  const args = {
    run: flags["--run"], task: flags["--task"], plan: flags["--plan"], testCmd: flags["--test-cmd"],
    subject: flags["--subject"],
    culprit: optionalFlag(flags, "--culprit", "a culprit slug") ?? "gate-caught-regression",
    trailers: (optionalFlag(flags, "--trailers", "trailer lines") ?? "").split("\n").map((l) => l.trim()).filter(Boolean),
    ledger: optionalFlag(flags, "--ledger"),
    narrowTestCmd: optionalFlag(flags, "--narrow-test-cmd", "a narrowed gate command"),
    bookHeld: flags["--book-held"] === true,
  };
  checkIds(args);
  if (/[\r\n]/.test(args.subject)) throw new UsageError("--subject must be a single line");
  for (const t of args.trailers)
    if (!TRAILER_LINE.test(t) || t.toLowerCase().startsWith(`${TRAILER_KEY.toLowerCase()}:`))
      throw new UsageError(`--trailers line "${t}" is not a "Key: value" trailer other than ${TRAILER_KEY}`);
  if (args.bookHeld && args.narrowTestCmd !== undefined) throw new UsageError("--narrow-test-cmd and --book-held cannot be given together");
  const narrowProblem = args.narrowTestCmd === undefined ? null : narrowCommandProblem(args.narrowTestCmd, args.testCmd);
  if (narrowProblem) throw new UsageError(`--narrow-test-cmd ${narrowProblem}`);
  const culpritErrors = validateCulprit(args.culprit);
  if (culpritErrors.length) throw new UsageError(culpritErrors.join("; "));
  return args;
}

// Plan paths are literal file names: as a pathspec, `src/[id].tsx` would also stage `src/i.tsx`.
const git = (cwd, args) =>
  runGit(["--literal-pathspecs", "-C", cwd, ...args], { maxBuffer: 64 * 1024 * 1024 });

function gitOut(cwd, args) {
  const r = git(cwd, args);
  if (r.error || r.status !== 0)
    throw new Error(`git ${args[0]} failed: ${(r.stderr ?? "").trim() || r.error?.message || `exit ${r.status}`}`);
  return r.stdout;
}

function readText(path, what) {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(`cannot read the ${what} at ${path}: ${err.code ?? err.message}`);
  }
}

function recordedBranch(stateText) {
  return { name: stateWord(stateText, "branch"), cut: (field(stateText, "branch") ?? "").match(/\(cut from .+ at ([0-9a-f]{7,40})\)/)?.[1] ?? null };
}

// The commits since the branch was cut: from the recorded cut sha, else everything no sanctioned
// cut-point reaches, which is the nearest merge-base by ancestry, as references/branch.md's Base rule
// picks it.
function sinceCut(cwd, cut) {
  if (cut) return [`${cut}..HEAD`];
  // No recorded cut: exclude every cut-point references/branch.md names (§ Committing's integration
  // branches and the default branch, each candidate when it is unresolved).
  const cutPoints = new Set([...INTEGRATION_BRANCHES, ...defaultBranches(cwd), ...USUAL_DEFAULT_BRANCHES]);
  const exclude = ["refs/remotes/origin/HEAD", ...[...cutPoints].flatMap((n) => [`refs/heads/${n}`, `refs/remotes/origin/${n}`])]
    .filter((ref) => git(cwd, ["rev-parse", "--verify", "--quiet", ref]).status === 0);
  return exclude.length ? ["HEAD", "--not", ...exclude] : ["HEAD"];
}

function findTaskCommit(cwd, range, value, files) {
  const log = gitOut(cwd, ["log", `--format=%H%x09%(trailers:key=${TRAILER_KEY},valueonly,separator=%x2C)`, ...range]);
  for (const line of log.split("\n").filter(Boolean)) {
    const [sha, values = ""] = line.split("\t");
    if (!values.split(",").map((v) => v.trim()).includes(value)) continue;
    const touched = gitOut(cwd, ["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", "--root", sha]).split("\0").filter(Boolean);
    if (touched.every((p) => files.has(p))) return sha;
  }
  return null;
}

const currentBranch = (root) => gitOut(root, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();

const gateCapture = (task) => `.devcycle/evidence/${task}-gate.txt`;
const PARENT_PREFIX = "# devcycle-proof-parent:";
const PARENT_CMD_PREFIX = "# devcycle-proof-parent-cmd:";
const NARROWED_PREFIX = "# devcycle-proof-narrowed:";
const EARLY_PREFIX = "# devcycle-proof-early:";

function provenAlready(root, task, sha) {
  try {
    return provesGreen(readFileSync(join(root, gateCapture(task)), "utf8"), sha);
  } catch {
    return false;
  }
}

// Under a session walk no reviewer judges the output, so a test task's green has to show that a test ran.
const showsNoTest = ({ inSession, evidenceClass }, output) => inSession && isTestClass(evidenceClass) && testEvidence(output) === "none";

// A red proof takes its commit back: the branch moves to the parent only while it still points at the
// commit — a compare-and-swap, so a commit made on top since is never dropped — and the index entries
// the commit changed return to the parent's, a file it added staying intent-to-add as the implementer
// left it. The work tree is never touched: the task's edits stay for the fix round.
function undoCommit(root, branchName, sha) {
  const [parent] = gitOut(root, ["show", "-s", "--format=%P", sha]).trim().split(" ");
  if (!parent) return false;
  const moved = git(root, ["update-ref", "-m", "devcycle: undo a commit whose proof was red", `refs/heads/${branchName}`, parent, sha]);
  if (moved.status !== 0) return false;
  const paths = (filter) => gitOut(root, ["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", `--diff-filter=${filter}`, sha])
    .split("\0").filter(Boolean);
  const touched = paths("ACDMRT");
  if (touched.length) gitOut(root, ["reset", "-q", parent, "--", ...touched]);
  const added = paths("A");
  if (added.length) gitOut(root, ["add", "-N", "--", ...added]);
  return true;
}

function appendRows({ toplevel, run }, specs) {
  const appended = [];
  for (const [kind, fields, matchKeys] of specs)
    if (appendRunRecordOnce({ toplevel, run, kind, fields, matchKeys }).appended) appended.push(`rr:${kind}`);
  return appended;
}

function acceptedVerdict({ toplevel, run, task }, round) {
  let hit = null;
  eachRecord(recordPath(toplevel, run), (r) => {
    if (r.kind === "verdict" && r.taskId === task && r.round === round && r.conformance === "pass") hit = r;
  });
  return hit;
}

// Every gate line of this task in the ledger gets its run-record rows, keyed by the line's own stamp,
// so rows a crash cut off after their ledger line are written by the task's next call.
function reconcileGateRows(ctx) {
  const { ledgerPath, task, culprit } = ctx;
  const specs = [];
  for (const e of taskEntries(ledgerPath, task)) {
    if (e.event !== "review-verdict" || !e.key || !e.outcome.startsWith(GATE_RED_OPENING)) continue;
    specs.push(["event", { event: "gate-fail", stage: "execution", task, culprit, attributedBy: "coordinator", ts: e.stamp }, ["event", "task", "ts"]]);
    const round = Number(e.key.split("/")[2]);
    // Only a round whose own reviewer wrote conformance=pass gets the gate's conformance=fail line.
    const accepted = round > 0 ? acceptedVerdict(ctx, round) : null;
    if (accepted)
      specs.push(["verdict", { taskId: task, round, blockingCount: 0, evidenceClass: accepted.evidenceClass, conformance: "fail" }, ["taskId", "round", "conformance"]]);
  }
  return appendRows(ctx, specs);
}

// Whether a red gate is environmental, not the task's own: the parent lacks nothing the task has
// that the command names, and is red without the task's change too. A run that could not happen
// says nothing. `parentRun` is the parent's run, null when none happened.
function environmentalRed(ctx, sha, parent) {
  if (parent === "none" || missingGatePaths(ctx.proofCmd, { files: ctx.files, held: commitPaths(ctx.root, sha), base: commitPaths(ctx.root, parent) }).length)
    return { environmental: false, parentRun: null };
  const { run, unrunnable } = proveCommit(ctx.root, parent, ctx.proofCmd, { proofPaths: ctx.proofPaths });
  return { environmental: run.status !== 0 && !unrunnable, parentRun: run };
}

// The parent's run, labelled as such and written after the proof line, with no `# exit` line of its
// own: the line before the proof line stays the task commit's own exit, so a held capture proves nothing.
const parentFooter = (parent, run) => [
  `${PARENT_PREFIX} parent=${parent} exit ${run.status}`,
  `${PARENT_CMD_PREFIX} ${run.cmd}`,
  ...run.output.replace(/\n$/, "").split("\n"),
];

const latestRound = (ledgerPath, task) => latestKeyed(ledgerPath, task, "review-round")?.round ?? 0;

// A gate line is no verdict on the round, so the accept stands past it.
function recordGateNote(ctx, outcome, evidenceRef) {
  const { ledgerPath, task } = ctx;
  const round = latestRound(ledgerPath, task);
  const retry = nextRetry(ledgerPath, task, GATE_EVENT);
  const line = appendLedgerLine(ledgerPath, { task, event: GATE_EVENT, outcome, ref: evidenceRef, round, retry });
  return line.appended ? [ledgerKey({ task, event: GATE_EVENT, round, retry })] : [];
}

function recordGate(ctx, status, evidenceRef, round) {
  const { ledgerPath, task } = ctx;
  const retry = nextRetry(ledgerPath, task, "review-verdict");
  const outcome = `${GATE_RED_OPENING} exit ${status})`;
  const line = appendLedgerLine(ledgerPath, { task, event: "review-verdict", outcome, ref: evidenceRef, round, retry });
  return [...(line.appended ? [ledgerKey({ task, event: "review-verdict", round, retry })] : []), ...reconcileGateRows(ctx)];
}

// The verdict that keeps the task from its commit, or null. What commits is the reviewer's accept with
// no red gate since — what fixes a red has had no review yet — or the user's decision on the task's
// review loop after its latest verdict. A deferral or a findings file with no verdict decides nothing.
function unaccepted(entries, task) {
  const at = entries.findLastIndex((e) =>
    e.event === "review-verdict" && e.outcome !== DEFERRED_OUTCOME && !isNoVerdict(e.outcome));
  const verdict = entries[at]?.outcome ?? "none";
  if (verdict.startsWith("accepted")) return null;
  const decided = entries.findLastIndex((e) => e.event === "user-decision" && e.outcome.includes(reviewLoopId(task)));
  return decided > at ? null : verdict;
}

// The lines the commit changed, added plus deleted: review fixes are in it, and a rename stays
// unpaired so a moved file counts on both sides. A binary file counts as none, and a failed git call
// leaves the figure out rather than recording 0.
function committedLines(root, sha) {
  const r = git(root, ["diff-tree", "--no-commit-id", "--numstat", "--no-renames", "-r", "--root", sha]);
  if (r.error || r.status !== 0) return undefined;
  return r.stdout.split("\n").filter(Boolean)
    .reduce((sum, line) => sum + line.split("\t").slice(0, 2).reduce((n, count) => n + (Number(count) || 0), 0), 0);
}

function recordCommit(ctx, sha, proof, freshReason) {
  const { ledgerPath, task } = ctx;
  const appended = [];
  if (appendLedgerLine(ledgerPath, { task, event: "committed", outcome: "green gate passed", ref: sha }).appended)
    appended.push(ledgerKey({ task, event: "committed" }));
  const committed = latestKeyed(ledgerPath, task, "committed");
  const lines = committedLines(ctx.root, sha);
  appended.push(...appendRows(ctx, [
    ["event", { event: "gate-pass-clean", stage: "execution", task, culprit: null, ts: committed.stamp }, ["event", "task"]],
    ["commit", { taskId: task, sha, ...(proof && { proof }), ...(freshReason && { freshReason }), ...(lines !== undefined && { lines }) }, ["taskId", "sha"]],
  ]));
  return [...appended, ...reconcileGateRows(ctx)];
}

// The gate: `sha` proven in its own worktree, the capture naming the tree it ran against. A red runs once
// more. Green records the commit; red twice undoes it and, unless the parent is red too, rejects the
// accepted round — or stops when the branch has moved past the commit or the ledger already records it,
// whose `committed` line would then name a sha the branch no longer has. An undo resets the checked-out
// branch's index, so with another branch checked out a red stops at `branch-mismatch` and the commit stays.
function proveAndRecord(ctx, sha, action, result) {
  const { root, task } = ctx;
  // A session walk queues no early proof, so it takes none.
  let taken = { early: null, freshReason: ctx.inSession ? "not-queued" : "narrowed" };
  if (ctx.narrowTestCmd !== undefined) endEarlyRun(root);
  else if (!ctx.inSession) taken = takeEarlyProof(root, { run: ctx.run, task, sha, gate: ctx.proofCmd, proofPaths: ctx.proofPaths });
  // With an early run in hand, a proof can only be `fresh` because the rerun decided.
  const { early, freshReason = "rerun" } = taken;
  const { proof, limits, unrunnable, run, runs, earlySha } = proveTwice(root, sha, ctx.proofCmd, { proofPaths: ctx.proofPaths, first: early });
  const rerun = runs.length > 1;
  // Only the early run carries `earlySha`: a rerun that decides is a fresh one.
  const source = earlySha ? "early" : "fresh";
  const notes = [
    ...(ctx.narrowTestCmd === undefined ? [] : [`${NARROWED_PREFIX} plan gate=${ctx.testCmd}`]),
    ...(earlySha ? [`${EARLY_PREFIX} sha=${earlySha}`] : []),
  ];
  const footer = proofFooter({ proof, limits, proofPaths: ctx.proofPaths, notes });
  const evidenceRef = writeCapture(root, gateCapture(task), runs, footer);
  const idle = run.status === 0 && showsNoTest(ctx, run.output);
  if (run.status === 0 && !idle) {
    const retried = rerun ? recordGateNote(ctx, GATE_RETRIED_OUTCOME, evidenceRef) : [];
    const narrowed = ctx.narrowTestCmd === undefined ? [] : recordGateNote(ctx, gateNarrowedOutcome(ctx.testCmd), evidenceRef);
    const appended = [...retried, ...narrowed, ...recordCommit(ctx, sha, source, source === "fresh" ? freshReason : undefined)];
    return result(action, { gate: "pass", sha, proof: source, ...(rerun && { retried: true }), appended });
  }
  if (latestKeyed(ctx.ledgerPath, task, "committed")?.ref === sha)
    return result(unrunnable ? "proof-unrunnable" : "unproven-commit", { gate: "fail", sha, ...(unrunnable && { reason: run.output.trim() }), appended: [] });
  const current = currentBranch(root);
  if (current !== ctx.branchName)
    return result("branch-mismatch", { gate: "fail", sha, recorded: ctx.branchName, current, appended: [] });
  if (!undoCommit(root, ctx.branchName, sha)) return result("unproven-commit", { gate: "fail", sha, appended: [] });
  // A proof that never ran rejects no round: the user decides, and the accept still stands.
  if (unrunnable) return result("proof-unrunnable", { gate: "fail", reason: run.output.trim(), appended: [] });
  if (ctx.inSession) return countOwnRed(ctx, { status: run.status, evidenceRef, idle }, result);
  const { environmental, parentRun } = environmentalRed(ctx, sha, proof.parent);
  // A red the parent shares is no verdict on the task: a gate line, not a review-verdict, so the accept,
  // any decision after it and the round all stand, and the user decides.
  if (environmental) {
    writeCapture(root, gateCapture(task), runs, [...footer, ...parentFooter(proof.parent, parentRun)]);
    const appended = recordGateNote(ctx, gateHeldOutcome(run.status), evidenceRef);
    return result("gate-environmental", { gate: "fail", status: run.status, evidence: evidenceRef, appended });
  }
  return rejectRound(ctx, run.status, evidenceRef, result);
}

const triesSpent = (tries) => `the task's own tests failed or ran no test ${tries} times`;

// A red of the task's own tests under a session walk has no round to reject: it counts as a try, and at
// the cap the user decides.
function countOwnRed(ctx, { status, evidenceRef, idle }, result) {
  const { ledgerPath, task } = ctx;
  const appended = recordGateNote(ctx, idle ? OWN_TESTS_IDLE : ownTestsRed(status), evidenceRef);
  const extra = { gate: "fail", status, evidence: evidenceRef, appended, ...(idle && { reason: "no test ran" }) };
  const tries = ownTestReds(taskEntries(ledgerPath, task));
  if (tries < ROUND_CAP) return result("own-tests-red", extra);
  return result("needs-user", { ...extra, reason: triesSpent(tries) });
}

// A red gate rejects the round its reviewer accepted, so it counts toward the review loop's cap;
// past it, the red gate is the one item left unresolved. The status goes before the gate's line,
// so that line never stands without it as one more fix round; a crash between them leaves the
// accept to gate again.
function rejectRound(ctx, status, evidenceRef, result) {
  const { root, task } = ctx;
  const round = latestRound(ctx.ledgerPath, task);
  const loopId = round >= ROUND_CAP ? exhaustReviewLoop(root, task, round, 1) : null;
  const appended = recordGate(ctx, status, evidenceRef, round);
  if (!loopId) return result("gate-fail", { gate: "fail", appended });
  return result("needs-user", { gate: "fail", reason: "review loop exhausted-unresolved", loopId, appended });
}

// The user's call that a held red is the task's own: the hold becomes today's rejection.
function bookHeld(ctx, result) {
  const { task } = ctx;
  const entries = taskEntries(ctx.ledgerPath, task);
  const held = entries.findLast((e) => e.event === GATE_EVENT);
  const status = held ? heldStatus(held.outcome) : null;
  if (typeof status !== "number" || entries.indexOf(held) < entries.findLastIndex((e) => e.event === "review-verdict"))
    throw new UsageError(`task ${task} has no held gate to book (a gate line "held (environmental: …)" after its latest verdict)`);
  if (entries.indexOf(held) < entries.findLastIndex((e) => e.event === "committed"))
    throw new UsageError(`task ${task} has no held gate to book: it committed after the hold`);
  return rejectRound(ctx, status, held.ref, result);
}

// A narrowing runs only on the user's recorded answer, newer than the task's latest verdict, plus the
// decision line the answer recorder wrote from it; a hand-appended ledger line alone unlocks nothing.
function checkNarrowing({ root, task, ledgerPath, narrowTestCmd: cmd }) {
  const entries = taskEntries(ledgerPath, task);
  if (!narrowingDecided(entries, task, cmd))
    throw new UsageError(`a narrowed gate needs a user-decision line newer than task ${task}'s latest verdict, its outcome ending with: ${narrowDecision(task, cmd)}`);
  const verdict = entries.findLast((e) => e.event === "review-verdict" && !isNoVerdict(e.outcome));
  if (!narrowingAnswered(readAnswerRecords(root), task, cmd, verdict?.stamp ?? ""))
    throw new UsageError(`a narrowed gate needs a recorded answer newer than task ${task}'s latest verdict: an AskUserQuestion question naming ${reviewLoopId(task)} answered "Narrow the gate: ${cmd}" (${ANSWERS_REL}, written by hooks/answer-recorder.mjs)`);
}

// Under a session walk no reviewer reads the captures, so the call asks for them itself: for a red-green
// task and, in every class, for an untracked output, which no commit proves. `red` is the finished after
// capture that failed, whatever the before holds; else `missing` says what proof is not there; else null.
// A red-green task needs a red before, for which a red capture stands in, and a green after. `idle` is the
// green after capture of a test task's output that shows no test ran.
function evidenceGap({ root, task, evidenceClass, output, testCmd }) {
  const provenByCommit = evidenceClass === "green-green" || evidenceClass === "convention";
  if (provenByCommit && !output) return null;
  const capture = (phase) => {
    const { rel, abs } = capturePaths(root, task, phase);
    if (!existsSync(abs)) return { rel, status: null };
    const text = readFileSync(abs, "utf8");
    return { rel, text, ...readCapture(text) };
  };
  const after = capture("after");
  if (after.status > 0) return { red: after };
  if (!provenByCommit) {
    const before = capture("before");
    if (before.status === null) return { missing: `no finished capture at ${before.rel}` };
    const red = capture("red");
    if (before.status === 0 && !(red.status > 0)) return { missing: `${before.rel} is green and no red capture at ${red.rel} stands in for it` };
  }
  // Nothing runs an output's command again, so its capture has to be of that command.
  if (output && after.cmd !== testCmd) return { missing: `no finished green capture of "${testCmd}" at ${after.rel}` };
  if (after.status !== 0) return { missing: `no finished green capture at ${after.rel}` };
  return output && isTestClass(evidenceClass) && testEvidence(after.text) === "none" ? { idle: after } : null;
}

// What the captures answer in place of the commit or the record, or null to go on.
function captureAnswer(ctx, result) {
  const gap = ctx.inSession ? evidenceGap(ctx) : null;
  if (gap?.red) return countOwnRed(ctx, { status: gap.red.status, evidenceRef: gap.red.rel }, result);
  if (gap?.idle) return countOwnRed(ctx, { status: 0, evidenceRef: gap.idle.rel, idle: true }, result);
  return gap ? result("evidence-missing", { reason: gap.missing, appended: [] }) : null;
}

// Where an untracked output's check starts: the task's first dispatch, or under a session walk, which
// dispatches nothing, the last step the ledger records.
function outputSince({ ledgerPath, task, inSession }) {
  let step = taskEntries(ledgerPath, task).find((e) => e.event === "dispatched");
  if (!step && inSession) step = ledgerEntries(ledgerPath).findLast((e) => e.event === "committed" || e.task === "base");
  return step ? Date.parse(step.stamp) : 0;
}

// A task whose only output git ignores has no commit to prove: the checks on that file stand in for
// the gate.
function recordOutput(ctx, result) {
  const { root, task, ledgerPath, output, taskFiles } = ctx;
  const committed = committedTasks(ledgerEntries(ledgerPath));
  if (committed.has(task)) return result("recorded", { output, appended: [] });
  const held = captureAnswer(ctx, result);
  if (held) return held;
  const except = new Set([...taskFiles]
    .filter(([num]) => String(num) !== task && !committed.has(String(num)))
    .flatMap(([, files]) => [...files]));
  const reason = outputProblem(root, output, { since: outputSince(ctx), except });
  if (reason) return result("output-check-failed", { reason, appended: [] });
  const line = appendLedgerLine(ledgerPath, { task, event: "committed", outcome: UNTRACKED_OUTCOME, ref: output });
  return result("recorded", { output, appended: line.appended ? [ledgerKey({ task, event: "committed" })] : [] });
}

function commitTask(ctx, branch, result) {
  const { root, task, run, files } = ctx;
  if (ctx.narrowTestCmd !== undefined) checkNarrowing(ctx);
  if (ctx.bookHeld) return bookHeld(ctx, result);
  const found = findTaskCommit(root, sinceCut(root, branch.cut), `${run}/${task}`, files);
  if (found) {
    // A refused commit that stayed on the branch keeps its green capture, so that is judged again.
    if (provenAlready(root, task, found) && !showsNoTest(ctx, readFileSync(join(root, gateCapture(task)), "utf8")))
      return result("already-committed", { gate: "pass", sha: found, appended: recordCommit(ctx, found) });
    return proveAndRecord(ctx, found, "already-committed", result);
  }
  const entries = taskEntries(ctx.ledgerPath, task);
  const waiting = pendingReviewLoop(root, task, entries);
  if (waiting) return result("needs-user", { reason: "review loop exhausted-unresolved", loopId: waiting, appended: [] });
  const tries = ctx.inSession ? ownTestReds(entries) : 0;
  if (tries >= ROUND_CAP) return result("needs-user", { reason: triesSpent(tries), appended: [] });
  const blocker = ctx.inSession ? null : unaccepted(entries, task);
  if (blocker)
    throw new UsageError(`task ${task} has no open accept to commit (its latest verdict: ${blocker}) — a fix after a red gate needs the next round's review first, or a user-decision line naming ${reviewLoopId(task)}`);

  const current = currentBranch(root);
  if (current !== branch.name) return result("branch-mismatch", { recorded: branch.name, current, appended: [] });
  if (ctx.output) return recordOutput(ctx, result);
  const { changed, toAdd } = changedTaskFiles(root, files);
  if (!changed.length) return result("nothing-to-commit", { appended: [] });
  const held = captureAnswer(ctx, result);
  if (held) return held;
  if (toAdd.length) gitOut(root, ["add", "--", ...toAdd]);
  const trailers = [...ctx.trailers, `${TRAILER_KEY}: ${run}/${task}`].flatMap((t) => ["--trailer", t]);
  const commit = git(root, ["commit", "--quiet", "-m", ctx.subject, ...trailers, "--", ...changed]);
  if (commit.status !== 0) {
    process.stderr.write(commit.stderr ?? "");
    // A verdict step's stderr file goes with its answer, so the result carries why.
    const said = (commit.stderr ?? "").trim().slice(-STDERR_TAIL_CHARS);
    const ended = commit.error?.message ?? `exit ${commit.status}`;
    return result("commit-failed", { reason: said || `git commit ended with ${ended} and nothing on stderr`, appended: [] });
  }
  return proveAndRecord(ctx, gitOut(root, ["rev-parse", "HEAD"]).trim(), "committed", result);
}

// The command a commit is proven with: the task's gate, or under a session walk its own tests — a
// convention task's command, else the one its plan block names.
function provingCommand(planText, task, files, inSession) {
  const gate = gateCommand(planText, Number(task));
  if (!inSession || gate?.source === "convention") return gate;
  const block = taskBlocks(planText, { stopAtPlanSection: true }).find((b) => b.num === Number(task)).text;
  const cmd = taskTestCommand(block, [...files]);
  return cmd ? { cmd, source: "own tests" } : null;
}

export function taskCommit(argv, cwd = process.cwd()) {
  const args = commitArgs(argv);
  const root = workTreeRoot(cwd);
  const ledgerPath = args.ledger ? resolve(cwd, args.ledger) : join(root, LEDGER_REL);
  const planText = readText(resolve(cwd, args.plan), "plan");
  const taskFiles = taskFileMap(planText);
  const files = taskFiles.get(Number(args.task));
  if (!files?.size) throw new UsageError(`task ${args.task} has no **Files:** block in ${args.plan}`);
  const stateText = readText(join(root, STATE_REL), "state file");
  const inSession = walksInSession(field(stateText, "drive"));
  if (inSession && (args.narrowTestCmd !== undefined || args.bookHeld))
    throw new UsageError("--narrow-test-cmd and --book-held do not apply under a walk=session drive row");
  const output = taskUntrackedOutput(planText, args.task);
  const proving = provingCommand(planText, args.task, files, inSession);
  // An untracked output runs no command; anything else must not be proven by whatever --test-cmd says.
  if (inSession && !proving && !output)
    throw new UsageError(`task ${args.task} has no test command of its own: add a **Test command:** line to it in ${args.plan}`);
  if (proving && proving.cmd !== args.testCmd)
    throw new UsageError(inSession
      ? `--test-cmd "${args.testCmd}" is not task ${args.task}'s own test command "${proving.cmd}" (${proving.source})`
      : `--test-cmd "${args.testCmd}" is not task ${args.task}'s gate "${proving.cmd}" (${proving.source}); a narrower gate goes in --narrow-test-cmd, which needs the user's recorded answer`);
  let entries;
  try {
    entries = proofPaths(planText);
  } catch (err) {
    throw new UsageError(err.message);
  }
  const branch = recordedBranch(stateText);
  if (!branch.name) throw new Error("the state file records no branch: line");
  const ctx = {
    ...args, proofCmd: args.narrowTestCmd ?? args.testCmd, proofPaths: entries, root, files, taskFiles,
    output, branchName: branch.name, toplevel: gitToplevel(root), ledgerPath, inSession,
    evidenceClass: planTaskFacts(planText, args.task).evidenceClass,
  };
  const result = (action, extra) => ({ action, task: args.task, ...extra });
  const lockTarget = join(dirname(ledgerPath), "task-commit");
  let done;
  try {
    done = withFileLock(lockTarget, () => commitTask(ctx, branch, result), { timeoutMs: PROOF_LOCK_WAIT_MS });
  } catch (err) {
    if (err instanceof LockTimeoutError && err.lockPath === `${lockTarget}.lock`) return result("busy", { appended: [] });
    throw err;
  }
  // The task has landed or its round is rejected. Outside the lock, which the start takes itself.
  const rejected = done.action === "gate-fail" || (done.action === "needs-user" && done.gate === "fail");
  if (done.gate === "pass" || rejected) {
    // The commit or the rejection stands, so a cancel that fails is said, not thrown: all it can leave
    // behind is a gate run nobody takes.
    try {
      cancelEarlyProof(root, { task: args.task });
    } catch (err) {
      process.stderr.write(`task ${args.task}: its early proof was not cancelled (${err.message})\n`);
    }
    startNextEarlyProof({ root, ledger: ledgerPath, run: args.run });
  }
  return done;
}

if (isMain(import.meta.url, process.argv[1])) runTaskScript("task-commit", () => taskCommit(process.argv.slice(2)));
