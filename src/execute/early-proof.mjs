#!/usr/bin/env node
// One run of a task's gate started before its commit exists (#661), so the commit need not wait for a
// second one. This owns the snapshot (an unreferenced commit of HEAD plus the task's changed Files, made
// through a throwaway index, so the shared index, work tree, refs and HEAD are never touched), the one
// run file a checkout holds, the list of tasks waiting for it, the detached process that proves the
// snapshot, and when its result may stand in for a proof of the real commit: tree, parent, gate command
// and proof paths all equal. How a commit is proven stays src/execute/commit-proof.mjs's;
// src/execute/task-commit.mjs takes the result. It also owns how a detached run is launched and ended,
// which src/execute/verdict-step.mjs uses for its own.
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import platform from "../../workflows/lib/platform.js";
import { atomicWrite } from "../../scripts/atomic-write.mjs";
import { WORKTREE_PREFIX, gitOut, proofFooter, proveCommit, removeProofWorktree } from "./commit-proof.mjs";
import { writeCapture } from "../../scripts/evidence-capture.mjs";
import { LockTimeoutError, isLiveHolder, processStartTime, withFileLock } from "../../scripts/file-lock.mjs";
import { changedTaskFiles } from "./gate-paths.mjs";
import { isMain } from "../../scripts/is-main.mjs";
import { sleepSync } from "../../scripts/sleep.mjs";
import { makeTempDir, sweepTempDirs } from "../../scripts/temp-dir.mjs";
import { readJsonOrNull } from "../core/json-file.mjs";

export const EARLY_RUN_FILE = ".devcycle/evidence/early-gate.run.json";
// `{ run, entries }`: the cycle's tasks whose report still waits for a run to serve its commit, in turn.
export const EARLY_QUEUE_FILE = ".devcycle/evidence/early-gate.queue.json";
// An entry's mark says why no early run served its commit, and a new run clears it. Only an entry whose
// run died or could not run is not started again, so it holds up no other.
const LOST = "run-lost";
const OVERTAKEN = "overtaken";
const SUBJECT = "chore: early gate proof";
const SELF = fileURLToPath(import.meta.url);
export const LAUNCH = "--launch";
// A start is only worth making while nothing else proves, so it barely waits for the commit lock.
const START_LOCK_WAIT_MS = 200;
// The run file's lock is held across a process start-time read, which on Windows can take a PowerShell
// start, and across the kill of a run.
const RUN_FILE_LOCK_WAIT_MS = 60_000;
const POLL_MS = 200;
const STOP_WAIT_MS = 10_000;

export const readRun = (file) => readJsonOrNull(file);

// Every write of the run file, and of the list, happens under the run file's lock, so none lands between
// another's read and write.
const withRunLock = (file, fn) => withFileLock(file, fn, { timeoutMs: RUN_FILE_LOCK_WAIT_MS });

// A run can outlive its cancel, and by then the path holds a later run's file. So the launcher, the run,
// take and cancel change the file only while it carries their run's `id`; the snapshot's sha cannot name
// a run, since two starts within one second make the same commit.
const isOf = (file, id) => readRun(file)?.id === id;
const merge = (file, id, fields) => {
  const run = readRun(file);
  if (run?.id === id) atomicWrite(file, JSON.stringify({ ...run, ...fields }));
};
const dropRun = (file, id) =>
  withRunLock(file, () => {
    if (isOf(file, id)) rmSync(file, { force: true });
  });

// Only a recorded start time tells a run from a later process with its pid.
export const isRunning = (run) => Number.isInteger(run.pid) && typeof run.startTime === "string" && isLiveHolder(run);

const sameCommand = (run, { gate, proofPaths }) =>
  run.gate === gate && JSON.stringify(run.proofPaths) === JSON.stringify(proofPaths);
const sameProof = (run, { tree, parent, ...command }) =>
  run.tree === tree &&
  run.parent === parent && sameCommand(run, command);

// Why the run cannot stand in for a commit holding `facts`, or null when it can.
const outdatedBy = (run, facts) => {
  if (sameProof(run, facts)) return null;
  if (!sameCommand(run, facts)) return "gate-changed";
  return run.parent === facts.parent ? "content-changed" : OVERTAKEN;
};

// A process seen gone may have recorded its result since `run` was read, so the file is read once more.
function isLost(file, run) {
  if (!run.result && isRunning(run)) return false;
  const { result } = run.result ? run : (readRun(file) ?? run);
  return !result || Boolean(result.unrunnable);
}

const storedList = (root) => readRun(join(root, EARLY_QUEUE_FILE));

// An earlier cycle's list is never used.
const waitingIn = (root, run) => {
  const list = storedList(root);
  return list && list.run === run ? list.entries : [];
};

// Whether the report `task` and `key` name is still waiting.
const isWaiting = (root, run, { task, key }) => waitingIn(root, run).some((e) => e.task === task && e.key === key);

// Every change of the list goes through here; an empty one leaves no file.
function writeList(root, change) {
  const file = join(root, EARLY_QUEUE_FILE);
  mkdirSync(dirname(file), { recursive: true });
  withRunLock(join(root, EARLY_RUN_FILE), () => {
    const { run, entries } = change(storedList(root) ?? { run: null, entries: [] });
    if (entries.length) atomicWrite(file, JSON.stringify({ run, entries }));
    else rmSync(file, { force: true });
  });
}

// Changes the entries on record, whichever cycle's. With no list there is nothing to change, and its
// directory may not exist. A failed write is reported, never thrown: the list only orders early runs and
// says why one was missed, and no proof counts by it, so a commit, verdict or stop goes on without it.
function editEntries(root, edit) {
  if (!storedList(root)) return;
  try {
    writeList(root, ({ run, entries }) => ({ run, entries: edit(entries) }));
  } catch (err) {
    process.stderr.write(`the early gate's waiting list was not updated (${err.message})\n`);
  }
}

// Takes `task` off the list, or every task given none.
const dropTask = (root, task) =>
  editEntries(root, (entries) => (task === undefined ? [] : entries.filter((e) => e.task !== task)));

// Marks the entry of the report a run was made for, never a later report's.
const markEntry = (root, { task, key }, mark) =>
  editEntries(root, (entries) => entries.map((e) => (e.task === task && e.key === key ? { ...e, mark } : e)));

// The same report again keeps its entry's place and mark; any other report of a task goes to the end.
function joinList(root, run, entry) {
  writeList(root, (list) => {
    const entries = list.run === run ? list.entries : [];
    const held = entries.find((e) => e.task === entry.task && e.key === entry.key);
    if (held) return { run, entries: entries.map((e) => (e === held ? { ...entry, mark: held.mark } : e)) };
    return { run, entries: [...entries.filter((e) => e.task !== entry.task), entry] };
  });
}

// HEAD plus the task's changed Files as a commit no ref names, or null when the task changed nothing.
function snapshot(root, files) {
  const { changed } = changedTaskFiles(root, files, { optionalLocks: false });
  if (!changed.length) return null;
  const parent = gitOut(root, ["rev-parse", "HEAD"]).trim();
  const dir = makeTempDir("devcycle-early-index-");
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
    const git = (...args) => gitOut(root, args, { env }).trim();
    git("read-tree", parent);
    git("--literal-pathspecs", "add", "-A", "--", ...changed);
    const tree = git("write-tree");
    return { sha: git("commit-tree", tree, "-p", parent, "-m", SUBJECT), tree, parent };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A detached run is started by a process that exits at once, never by the caller: a killed child stays a
// zombie that still reads as alive until its parent reaps it, which a caller waiting synchronously never
// does. Runs `script` as that process and returns the pid it put on the record, read by `recordedPid`.
export function runLauncher(script, args, recordedPid) {
  const r = spawnSync(process.execPath, [script, LAUNCH, ...args], { stdio: "ignore", windowsHide: true });
  const pid = recordedPid();
  return r.status === 0 && pid ? { pid } : { failure: r.error?.message ?? `exit ${r.status}` };
}

// Inside that process: starts `node <argv>` detached and returns what a run record holds of it, or null
// after ending it.
export function spawnDetached(argv, { cwd, stdio = "ignore" } = {}) {
  const child = spawn(process.execPath, argv, { cwd, stdio, detached: true, windowsHide: true });
  // A spawn that fails emits "error" on a later tick; the missing pid is what reports it.
  child.once("error", () => {});
  const startTime = child.pid ? processStartTime(child.pid) : null;
  // Without a start time nothing could ever stop this run, so it ends here, before it has read anything.
  if (startTime === null) {
    child.kill("SIGKILL");
    return null;
  }
  child.unref();
  return { pid: child.pid, startTime, target: platform.treeTarget(child) };
}

function launchRun(file, id) {
  const { pid, failure } = runLauncher(SELF, [file, id], () => {
    const run = readRun(file);
    return run?.id === id ? run.pid : undefined;
  });
  if (failure) throw new Error(`the early gate run could not be started (${failure})`);
  return pid;
}

const refused = (reason) => ({ started: false, reason });

// Under the commit gate's lock: gives the first waiting task that can be snapshotted its run, unless the
// run on record can still serve a waiting task's commit.
function startNext(root, run) {
  const file = join(root, EARLY_RUN_FILE);
  const existing = readRun(file);
  if (existing) {
    const lost = isLost(file, existing);
    const entry = waitingIn(root, run).find((e) => e.task === existing.task && e.key === existing.key);
    if (!lost && entry && sameCommand(existing, entry) && existing.parent === gitOut(root, ["rev-parse", "HEAD"]).trim())
      return refused(`task ${existing.task}'s early proof waits for its own commit`);
    endEarlyRun(root);
  }
  let reason = "no task is waiting for an early proof";
  for (const entry of waitingIn(root, run).filter((e) => e.mark !== LOST)) {
    const { task, key, files, gate, proofPaths } = entry;
    let made = null;
    try {
      made = snapshot(root, new Set(files));
    } catch (err) {
      reason = err.message;
    }
    if (!made) {
      dropTask(root, task);
      continue;
    }
    mkdirSync(dirname(file), { recursive: true });
    const id = randomUUID();
    // A cancel takes no commit lock, so the list is read again under the lock it does take: a task cancelled
    // during the snapshot gets no run.
    const recorded = withRunLock(file, () => {
      if (!isWaiting(root, run, entry)) return false;
      atomicWrite(file, JSON.stringify({ id, root, task, key, ...made, gate, proofPaths }));
      return true;
    });
    if (!recorded) continue;
    try {
      const pid = launchRun(file, id);
      markEntry(root, entry, undefined);
      return { started: true, task, sha: made.sha, pid };
    } catch (err) {
      // Marked after the run is ended, which writes a mark of its own.
      endEarlyRun(root);
      markEntry(root, entry, LOST);
      return refused(err.message);
    }
  }
  return refused(reason);
}

// Starts the first waiting task's gate run, unless a commit proof runs or the run on record is still
// wanted. A start that fails is a reason, never a throw: the commit proves itself anyway.
export function startNextEarlyProof({ root, ledger, run = null }) {
  const lockTarget = join(dirname(ledger), "task-commit");
  try {
    return withFileLock(lockTarget, () => startNext(root, run), { timeoutMs: START_LOCK_WAIT_MS });
  } catch (err) {
    if (err instanceof LockTimeoutError && err.lockPath === `${lockTarget}.lock`) return refused("a commit proof is running");
    return refused(err.message);
  }
}

// Puts a report's task on the list and starts what is next; the answer speaks of this task only.
export function startEarlyProof({ root, ledger, run = null, task, round = 0, retry = 0, files, gate, proofPaths }) {
  if (!gate) return refused("no gate command");
  const key = `${round}/${retry}`;
  try {
    if (!changedTaskFiles(root, files, { optionalLocks: false }).changed.length) return refused("the task has no changed files");
    joinList(root, run, { task, key, files: [...files], gate, proofPaths });
  } catch (err) {
    return refused(err.message);
  }
  const next = startNextEarlyProof({ root, ledger, run });
  if (next.started && next.task === task) return { started: true, sha: next.sha, pid: next.pid };
  // A snapshot that failed, or a cancel, may have taken the task off the list again.
  const queued = isWaiting(root, run, { task, key });
  const answer = (reason) => ({ ...refused(reason), ...(queued && { queued }) });
  if (next.started) return answer(`task ${next.task} goes first`);
  const onRecord = readRun(join(root, EARLY_RUN_FILE));
  if (onRecord?.task === task && onRecord.key === key) return answer("an early proof of this report has already started");
  return answer(next.reason);
}

// The run is detached, so a hung one outlives a taker killed while waiting on it and would hold every
// retry. A taker puts its process on the unfinished run before waiting; false once that process is gone.
function claimWait(file, id) {
  return withRunLock(file, () => {
    const run = readRun(file);
    if (run?.id !== id || run.result) return true;
    if (run.taker && !isLiveHolder(run.taker)) return false;
    merge(file, id, { taker: { pid: process.pid, startTime: processStartTime(process.pid) } });
    return true;
  });
}

const noEarlyProof = (freshReason) => ({ early: null, freshReason });

// The early run of exactly what commit `sha` holds, waited for while it runs, as `early`; with none to use,
// `early` is null and `freshReason` says why. The run file is spent either way; the list stays, so a task
// whose run is overtaken keeps its place.
export function takeEarlyProof(root, { run = null, task, sha, gate, proofPaths }) {
  const file = join(root, EARLY_RUN_FILE);
  let record = readRun(file);
  if (record?.task !== task) {
    endEarlyRun(root);
    const entry = waitingIn(root, run).find((e) => e.task === task);
    return noEarlyProof(entry ? (entry.mark ?? "waiting") : "not-queued");
  }
  const { id, key } = record;
  // Called after any end of the run, which writes a mark of its own.
  const missed = (freshReason) => {
    markEntry(root, { task, key }, freshReason);
    return noEarlyProof(freshReason);
  };
  const [tree, parent = "none"] = gitOut(root, ["show", "-s", "--format=%T %P", sha]).trim().split(" ");
  const outdated = outdatedBy(record, { tree, parent, gate, proofPaths });
  if (outdated) {
    const reason = isLost(file, record) ? LOST : outdated;
    endEarlyRun(root);
    return missed(reason);
  }
  if (!record.result && isRunning(record)) {
    if (!claimWait(file, id)) {
      endEarlyRun(root);
      return missed(LOST);
    }
    process.stderr.write(`task ${task}: waiting for the gate run started ahead of this commit (pid ${record.pid})\n`);
  }
  while (record?.id === id && !record.result && isRunning(record)) {
    sleepSync(POLL_MS);
    record = readRun(file);
  }
  // Read once more: the run may have written its result and ended since the last look.
  const last = readRun(file);
  if (last?.id !== id) return missed(LOST);
  const { result, sha: earlySha } = last;
  if (!result) {
    endEarlyRun(root);
    return missed(LOST);
  }
  dropRun(file, id);
  if (result.unrunnable) return missed(LOST);
  // A red one is proven once more, and a commit called again after that still has to know why.
  if (result.run.status !== 0) markEntry(root, { task, key }, "rerun");
  return { early: { earlySha, proof: { sha, tree, parent }, limits: result.limits, unrunnable: false, run: result.run } };
}

export function stopTree(target) {
  try {
    platform.signalTree(target, "SIGKILL");
  } catch {
    // The tree may have ended by itself between the look and the signal; the wait below decides.
  }
  // The leader too: until it is reaped its temp directories still have a living owner.
  const alive = () => platform.treeAlive(target) !== false || platform.pidExists(target.pid);
  for (const end = Date.now() + STOP_WAIT_MS; alive() && Date.now() < end;) sleepSync(20);
}

// The run file is data on disk, so only a directory a run could have made is removed recursively: a proof
// worktree's name, directly under the temp root.
function isProofWorktree(dir) {
  if (typeof dir !== "string" || !existsSync(tmpdir())) return false;
  const name = basename(dir);
  return name.startsWith(WORKTREE_PREFIX) && dir === join(realpathSync.native(tmpdir()), name);
}

// Ends the run on record, its whole process tree, its worktree and temp directories, and drops the run
// file. Its entry, if still on the list, is marked `run-lost` when the run had died or could not run, else
// `overtaken`. Given `task`, only that task's. Returns whether there was one to end.
function endRun(root, { task } = {}) {
  const file = join(root, EARLY_RUN_FILE);
  // The first look takes no lock: with no run file, its directory may not exist either.
  if (!readRun(file)) return false;
  // The kill happens under the lock, so a launch in progress has its pid on record and the run is not hit
  // between creating its own lock file and writing it: an empty lock holds every access up until it
  // counts as stale.
  const ended = withRunLock(file, () => {
    const run = readRun(file);
    if (!run || (task !== undefined && run.task !== task)) return null;
    // Judged before the kill, which would make a running one read as lost.
    const lost = isLost(file, run);
    if (isRunning(run)) stopTree(run.target);
    return { run, lost };
  });
  if (!ended) return false;
  const { run, lost } = ended;
  // Outside the lock, which the list's write takes and which is not reentrant.
  markEntry(root, run, lost ? LOST : OVERTAKEN);
  if (isProofWorktree(run.dir)) removeProofWorktree(root, run.dir);
  sweepTempDirs();
  dropRun(file, run.id);
  return true;
}

// Ends the run in progress; its task stays on the list.
export const endEarlyRun = (root) => endRun(root);

// Takes `task` off the list and ends its run; given no task, empties the list and ends whatever runs.
// Returns whether there was a run to end.
export function cancelEarlyProof(root, { task } = {}) {
  // Off the list first, so no start in between gives a cancelled task another run.
  dropTask(root, task);
  return endRun(root, { task });
}

function launch(file, id) {
  withRunLock(file, () => {
    if (!isOf(file, id)) {
      process.exitCode = 1;
      return;
    }
    const started = spawnDetached([SELF, file, id]);
    if (started) merge(file, id, started);
    else process.exitCode = 1;
  });
}

function prove(file, id) {
  // Under the lock, so the pid is on record before anything here can be seen.
  const own = withRunLock(file, () => readRun(file));
  if (own?.id !== id) return;
  const { root, task, sha, gate, proofPaths } = own;
  const record = (fields) => withRunLock(file, () => merge(file, id, fields));
  const { proof, limits, unrunnable, run } = proveCommit(root, sha, gate, { proofPaths, onWorktree: (dir) => record({ dir }) });
  if (!isOf(file, id)) return;
  writeCapture(root, `.devcycle/evidence/${task}-early-gate.txt`, [run], proofFooter({ proof, limits, proofPaths }));
  record({ result: { run, limits, unrunnable } });
}

if (isMain(import.meta.url, process.argv[1])) {
  const [first, ...rest] = process.argv.slice(2);
  if (first === LAUNCH) launch(...rest);
  else prove(first, ...rest);
}
