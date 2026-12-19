#!/usr/bin/env node
// Commits one accepted execution-stage task: the coordinator's green gate and the acceptance commit
// in one call (playbooks/executing-waves.md steps 6-7, references/commit-convention.md § The task
// commit), run on its own or by task-verdict.mjs for the verdict it accepts. The gate is this
// script's own run of the task's gate command (--test-cmd), never a
// report's word, against the commit it has just made: scripts/commit-proof.mjs runs it in a scratch
// worktree detached at that commit, where no sibling's uncommitted edit reaches it, and a red proof
// takes the commit back.
// Each commit carries a `Devcycle-Task: <run>/<task>` trailer, so a re-run after a crash finds it
// and appends only the ledger and run-record lines still missing instead of committing twice.
import { readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { requireValue } from "./cli-flags.mjs";
import { gateCommand, proofPaths, taskFileMap } from "./task-files.mjs";
import { field } from "./md-field.mjs";
import { writeCapture } from "./evidence-capture.mjs";
import { LIMIT_PREFIX, proofLine, proveCommit, provesGreen } from "./commit-proof.mjs";
import { LockTimeoutError, withFileLock } from "./file-lock.mjs";
import { eachRecord } from "./jsonl.mjs";
import { ANSWERS_FILE, narrowingAnswered, readAnswerRecords } from "./hold-answers.mjs";
import { gitToplevel, recordPath, validateCulprit } from "./run-record.mjs";
import { isMain } from "./is-main.mjs";
import { INTEGRATION_BRANCHES, defaultBranches } from "./branch-names.mjs";
import {
  ROUND_CAP, exhaustReviewLoop, narrowCommandProblem, narrowDecision, narrowingDecided, pendingReviewLoop, reviewLoopId,
} from "./review-loop.mjs";
import {
  GATE_EVENT, GATE_RED_OPENING, GATE_RETRIED_OUTCOME, UsageError, appendLedgerLine, appendRunRecordOnce, checkIds, gateHeldOutcome,
  gateNarrowedOutcome, heldStatus, isNoVerdict, latestKeyed, ledgerKey, nextRetry, runTaskScript, taskEntries, taskFlags, workTreeRoot,
} from "./task-ledger.mjs";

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
  spawnSync("git", ["--literal-pathspecs", "-C", cwd, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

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
  const line = field(stateText, "branch") ?? "";
  return { name: line.split(/\s+/)[0] || null, cut: line.match(/\(cut from .+ at ([0-9a-f]{7,40})\)/)?.[1] ?? null };
}

// The commits since the branch was cut: from the recorded cut sha, else everything no sanctioned
// cut-point reaches, which is the nearest merge-base by ancestry, as references/branch.md's Base rule
// picks it.
function sinceCut(cwd, cut) {
  if (cut) return [`${cut}..HEAD`];
  // No recorded cut: exclude every cut-point references/branch.md names (§ Committing's integration
  // branches and the default branch, each candidate when it is unresolved).
  const cutPoints = new Set([...INTEGRATION_BRANCHES, ...defaultBranches(cwd), "main", "master"]);
  const exclude = ["refs/remotes/origin/HEAD", ...[...cutPoints].flatMap((n) => [`refs/heads/${n}`, `refs/remotes/origin/${n}`])]
    .filter((ref) => git(cwd, ["rev-parse", "--verify", "--quiet", ref]).status === 0);
  return exclude.length ? ["HEAD", "--not", ...exclude] : ["HEAD"];
}

function findTaskCommit(cwd, range, value, files) {
  const log = gitOut(cwd, ["log", `--format=%H%x09%(trailers:key=${TRAILER_KEY},valueonly,separator=%x2C)`, ...range]);
  for (const line of log.split("\n").filter(Boolean)) {
    const [sha, values = ""] = line.split("\t");
    if (!values.split(",").map((v) => v.trim()).includes(value)) continue;
    const touched = gitOut(cwd, ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", sha]).split("\n").filter(Boolean);
    if (touched.every((p) => files.has(p))) return sha;
  }
  return null;
}

const currentBranch = (root) => gitOut(root, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();

const gateCapture = (task) => `.devcycle/evidence/${task}-gate.txt`;
const PARENT_PREFIX = "# devcycle-proof-parent:";
const PARENT_CMD_PREFIX = "# devcycle-proof-parent-cmd:";
const NARROWED_PREFIX = "# devcycle-proof-narrowed:";
const PROOF_PATHS_PREFIX = "# devcycle-proof-paths:";

function provenAlready(root, task, sha) {
  try {
    return provesGreen(readFileSync(join(root, gateCapture(task)), "utf8"), sha);
  } catch {
    return false;
  }
}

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

// The task's changed Files the commit names, and those `git add` must take: all but a path already
// gone from the index — a staged deletion, a staged rename's source — which `git add` refuses as
// matching nothing. A path new to the index and since deleted from the work tree — added, renamed or
// copied, then removed — is no change against HEAD: `git add` drops it from the index, after which
// git knows it nowhere and a commit naming it fails. `-z` keeps paths verbatim; a rename's or copy's
// source path follows its entry as a field of its own. Either status column may carry the R — X for a
// staged rename, Y for a work-tree one `git add -N <new>` made visible — and a renamed-away Files path
// is a deletion the commit takes.
function changedTaskFiles(cwd, files) {
  const fields = gitOut(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ...files]).split("\0");
  const changed = [];
  const toAdd = [];
  const take = (path, { add = true, commit = true } = {}) => {
    if (!files.has(path)) return;
    if (commit) changed.push(path);
    if (add) toAdd.push(path);
  };
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry) continue;
    const [x, y] = entry;
    take(entry.slice(3), { add: x !== "D", commit: !(/[ARC]/.test(x) && y === "D") });
    if (!/[RC]/.test(x + y)) continue;
    const source = fields[++i];
    if (y === "R") take(source);
    else if (x === "R") take(source, { add: false });
  }
  return { changed, toAdd };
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

// The directory a `cd`, `--prefix`, `-C`, `--cwd` or `--dir` gives, quoted or bare.
const GATE_DIRECTORY = /(?:(?:^|[;&|(])\s*cd\s+|(?:^|\s)(?:--prefix|-C|--cwd|--dir)(?:\s+|=))("[^"]*"|'[^']*'|[^\s;&|()'"]+)/g;

// What a gate command may name: each of its words — split at blanks, quotes and shell operators,
// without a `--flag=` or `VAR=` opening or a `::test` or `:line` selector, a Go `dir/...` pattern
// read as its directory — read from the root and from each such directory, one at a time, never
// chained. A Python dotted module name (`tests.test_new`) is not read as a path.
function gatePaths(testCmd) {
  const words = testCmd.split(/[\s;&|()<>'"`]+/).map((w) => w.replace(/^[^=]*=/, "").replace(/(::.*|(:\d+)+)$/, "")).filter(Boolean);
  const bases = ["", ...[...testCmd.matchAll(GATE_DIRECTORY)].map((m) => m[1].replace(/^["']|["']$/g, ""))];
  return bases.flatMap((base) => words.map((w) => posix.join(base, w).replace(/\/+$/, "").replace(/\/\.\.\.$/, "")));
}

// A path with every directory above it, as `ls-tree -t` lists a commit's.
const withDirectories = (path) => path.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));

// Whether the gate command names a file or directory the task has — in its commit, or in or above
// an entry of its **Files:** though never written — that `parent` lacks. A wildcard is lacking when
// it matches nothing there.
function namesMissingPath(ctx, sha, parent) {
  const tree = (commit) => gitOut(ctx.root, ["ls-tree", "-r", "-t", "-z", "--name-only", commit]).split("\0").filter(Boolean);
  const own = [...tree(sha), ...[...ctx.files].flatMap(withDirectories)];
  const base = tree(parent);
  const holds = (paths, name) => (/[*?]/.test(name) ? paths.some((p) => posix.matchesGlob(p, name)) : paths.includes(name));
  return gatePaths(ctx.proofCmd).some((name) => holds(own, name) && !holds(base, name));
}

// Whether a red gate is environmental, not the task's own: the parent lacks nothing the task has
// that the command names, and is red without the task's change too. A run that could not happen
// says nothing. `parentRun` is the parent's run, null when none happened.
function environmentalRed(ctx, sha, parent) {
  if (parent === "none" || namesMissingPath(ctx, sha, parent)) return { environmental: false, parentRun: null };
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

function recordCommit(ctx, sha) {
  const { ledgerPath, task } = ctx;
  const appended = [];
  if (appendLedgerLine(ledgerPath, { task, event: "committed", outcome: "green gate passed", ref: sha }).appended)
    appended.push(ledgerKey({ task, event: "committed" }));
  const committed = latestKeyed(ledgerPath, task, "committed");
  appended.push(...appendRows(ctx, [
    ["event", { event: "gate-pass-clean", stage: "execution", task, culprit: null, ts: committed.stamp }, ["event", "task"]],
    ["commit", { taskId: task, sha }, ["taskId", "sha"]],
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
  const first = proveCommit(root, sha, ctx.proofCmd, { proofPaths: ctx.proofPaths });
  // A runnable red runs once more: one the rerun turns green was the machine's, never the task's.
  const rerun = first.run.status !== 0 && !first.unrunnable ? proveCommit(root, sha, ctx.proofCmd, { proofPaths: ctx.proofPaths }) : null;
  const { run, proof, limits, unrunnable } = rerun ?? first;
  const runs = rerun ? [first.run, rerun.run] : [first.run];
  const footer = [
    proofLine(proof),
    ...(ctx.narrowTestCmd === undefined ? [] : [`${NARROWED_PREFIX} plan gate=${ctx.testCmd}`]),
    ...(ctx.proofPaths.length ? [`${PROOF_PATHS_PREFIX} ${ctx.proofPaths.map(({ mode, glob }) => `${mode} ${glob}`).join("; ")}`] : []),
    ...limits.map((l) => `${LIMIT_PREFIX} ${l}`),
  ];
  const evidenceRef = writeCapture(root, gateCapture(task), runs, footer);
  if (run.status === 0) {
    const retried = rerun ? recordGateNote(ctx, GATE_RETRIED_OUTCOME, evidenceRef) : [];
    const narrowed = ctx.narrowTestCmd === undefined ? [] : recordGateNote(ctx, gateNarrowedOutcome(ctx.testCmd), evidenceRef);
    return result(action, { gate: "pass", sha, ...(rerun && { retried: true }), appended: [...retried, ...narrowed, ...recordCommit(ctx, sha)] });
  }
  if (latestKeyed(ctx.ledgerPath, task, "committed")?.ref === sha)
    return result(unrunnable ? "proof-unrunnable" : "unproven-commit", { gate: "fail", sha, ...(unrunnable && { reason: run.output.trim() }), appended: [] });
  const current = currentBranch(root);
  if (current !== ctx.branchName)
    return result("branch-mismatch", { gate: "fail", sha, recorded: ctx.branchName, current, appended: [] });
  if (!undoCommit(root, ctx.branchName, sha)) return result("unproven-commit", { gate: "fail", sha, appended: [] });
  // A proof that never ran rejects no round: the user decides, and the accept still stands.
  if (unrunnable) return result("proof-unrunnable", { gate: "fail", reason: run.output.trim(), appended: [] });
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
    throw new UsageError(`a narrowed gate needs a recorded answer newer than task ${task}'s latest verdict: an AskUserQuestion question naming ${reviewLoopId(task)} answered "Narrow the gate: ${cmd}" (${ANSWERS_FILE}, written by hooks/answer-recorder.mjs)`);
}

function commitTask(ctx, branch, result) {
  const { root, task, run, files } = ctx;
  if (ctx.narrowTestCmd !== undefined) checkNarrowing(ctx);
  if (ctx.bookHeld) return bookHeld(ctx, result);
  const found = findTaskCommit(root, sinceCut(root, branch.cut), `${run}/${task}`, files);
  if (found) {
    if (provenAlready(root, task, found)) return result("already-committed", { gate: "pass", sha: found, appended: recordCommit(ctx, found) });
    return proveAndRecord(ctx, found, "already-committed", result);
  }
  const entries = taskEntries(ctx.ledgerPath, task);
  const waiting = pendingReviewLoop(root, task, entries);
  if (waiting) return result("needs-user", { reason: "review loop exhausted-unresolved", loopId: waiting, appended: [] });
  const blocker = unaccepted(entries, task);
  if (blocker)
    throw new UsageError(`task ${task} has no open accept to commit (its latest verdict: ${blocker}) — a fix after a red gate needs the next round's review first, or a user-decision line naming ${reviewLoopId(task)}`);

  const current = currentBranch(root);
  if (current !== branch.name) return result("branch-mismatch", { recorded: branch.name, current, appended: [] });
  const { changed, toAdd } = changedTaskFiles(root, files);
  if (!changed.length) return result("nothing-to-commit", { appended: [] });
  if (toAdd.length) gitOut(root, ["add", "--", ...toAdd]);
  const trailers = [...ctx.trailers, `${TRAILER_KEY}: ${run}/${task}`].flatMap((t) => ["--trailer", t]);
  const commit = git(root, ["commit", "--quiet", "-m", ctx.subject, ...trailers, "--", ...changed]);
  if (commit.status !== 0) {
    process.stderr.write(commit.stderr ?? "");
    return result("commit-failed", { appended: [] });
  }
  return proveAndRecord(ctx, gitOut(root, ["rev-parse", "HEAD"]).trim(), "committed", result);
}

export function taskCommit(argv, cwd = process.cwd()) {
  const args = commitArgs(argv);
  const root = workTreeRoot(cwd);
  const ledgerPath = args.ledger ? resolve(cwd, args.ledger) : join(root, ".devcycle", "ledger.md");
  const planText = readText(resolve(cwd, args.plan), "plan");
  const files = taskFileMap(planText).get(Number(args.task));
  if (!files?.size) throw new UsageError(`task ${args.task} has no **Files:** block in ${args.plan}`);
  const gate = gateCommand(planText, Number(args.task));
  if (gate && gate.cmd !== args.testCmd)
    throw new UsageError(`--test-cmd "${args.testCmd}" is not task ${args.task}'s gate "${gate.cmd}" (${gate.source}); a narrower gate goes in --narrow-test-cmd, which needs the user's recorded answer`);
  let entries;
  try {
    entries = proofPaths(planText);
  } catch (err) {
    throw new UsageError(err.message);
  }
  const branch = recordedBranch(readText(join(root, ".devcycle", "state.md"), "state file"));
  if (!branch.name) throw new Error("the state file records no branch: line");
  const ctx = { ...args, proofCmd: args.narrowTestCmd ?? args.testCmd, proofPaths: entries, root, files, branchName: branch.name, toplevel: gitToplevel(root), ledgerPath };
  const result = (action, extra) => ({ action, task: args.task, ...extra });
  const lockTarget = join(dirname(ledgerPath), "task-commit");
  try {
    return withFileLock(lockTarget, () => commitTask(ctx, branch, result), { timeoutMs: PROOF_LOCK_WAIT_MS });
  } catch (err) {
    if (err instanceof LockTimeoutError && err.lockPath === `${lockTarget}.lock`) return result("busy", { appended: [] });
    throw err;
  }
}

if (isMain(import.meta.url, process.argv[1])) runTaskScript("task-commit", () => taskCommit(process.argv.slice(2)));
