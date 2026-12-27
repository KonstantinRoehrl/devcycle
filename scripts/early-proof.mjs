#!/usr/bin/env node
// One run of a task's gate started before its commit exists (#661), so the commit need not wait for a
// second one. This owns the snapshot (an unreferenced commit of HEAD plus the task's changed Files, made
// through a throwaway index, so the shared index, work tree, refs and HEAD are never touched), the one
// run file a checkout holds, the detached process that proves the snapshot, and when its result may
// stand in for a proof of the real commit: tree, parent, gate command and proof paths all equal. How a
// commit is proven stays scripts/commit-proof.mjs's; scripts/task-commit.mjs takes the result. It also
// owns how a detached run is launched and ended, which scripts/verdict-step.mjs uses for its own.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import platform from "../workflows/lib/platform.js";
import { atomicWrite } from "./atomic-write.mjs";
import { WORKTREE_PREFIX, gitOut, proofFooter, proveCommit, removeProofWorktree } from "./commit-proof.mjs";
import { writeCapture } from "./evidence-capture.mjs";
import { LockTimeoutError, isLiveHolder, processStartTime, withFileLock } from "./file-lock.mjs";
import { changedTaskFiles } from "./gate-paths.mjs";
import { isMain } from "./is-main.mjs";
import { sleepSync } from "./sleep.mjs";
import { makeTempDir, sweepTempDirs } from "./temp-dir.mjs";

export const EARLY_RUN_FILE = ".devcycle/evidence/early-gate.run.json";
const SUBJECT = "chore: early gate proof";
const SELF = fileURLToPath(import.meta.url);
export const LAUNCH = "--launch";
// A start is only worth making while nothing else proves, so it barely waits for the commit lock.
const START_LOCK_WAIT_MS = 200;
// The run file's two writers hold its lock across a process start-time read, which on Windows can take
// a PowerShell start.
const RUN_FILE_LOCK_WAIT_MS = 60_000;
const POLL_MS = 200;
const STOP_WAIT_MS = 10_000;

export function readRun(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// Every write of the run file happens under its lock, so none lands between another's read and write.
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

const sameProof = (run, { tree, parent, gate, proofPaths }) =>
  run.tree === tree &&
  run.parent === parent && run.gate === gate && JSON.stringify(run.proofPaths) === JSON.stringify(proofPaths);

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

function start(root, { task, files, gate, proofPaths }) {
  const refused = (reason) => ({ started: false, reason });
  if (!gate) return refused("no gate command");
  const made = snapshot(root, files);
  if (!made) return refused("the task has no changed files");
  const file = join(root, EARLY_RUN_FILE);
  const existing = readRun(file);
  if (existing) {
    const usable = existing.result !== undefined || isRunning(existing);
    if (usable && existing.task !== task && existing.parent === made.parent)
      return refused(`task ${existing.task}'s early proof waits for its own commit`);
    if (usable && existing.task === task && sameProof(existing, { ...made, gate, proofPaths }))
      return refused("an early proof of this content has already started");
    cancelEarlyProof(root);
  }
  mkdirSync(dirname(file), { recursive: true });
  const id = randomUUID();
  withRunLock(file, () => atomicWrite(file, JSON.stringify({ id, root, task, ...made, gate, proofPaths })));
  try {
    return { started: true, sha: made.sha, pid: launchRun(file, id) };
  } catch (err) {
    cancelEarlyProof(root);
    throw err;
  }
}

// Starts one gate run on a snapshot of the task's files, unless a commit proof runs or another early
// proof is still wanted. A start that fails is a reason, never a throw: the commit proves itself anyway.
export function startEarlyProof({ root, ledger, task, files, gate, proofPaths }) {
  const lockTarget = join(dirname(ledger), "task-commit");
  try {
    return withFileLock(lockTarget, () => start(root, { task, files, gate, proofPaths }), { timeoutMs: START_LOCK_WAIT_MS });
  } catch (err) {
    if (err instanceof LockTimeoutError && err.lockPath === `${lockTarget}.lock`) return { started: false, reason: "a commit proof is running" };
    return { started: false, reason: err.message };
  }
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

// The early run of exactly what commit `sha` holds, waited for while it runs, or null when there is none
// to use. The run file is spent either way.
export function takeEarlyProof(root, { task, sha, gate, proofPaths }) {
  const file = join(root, EARLY_RUN_FILE);
  let run = readRun(file);
  if (!run) return null;
  const [tree, parent = "none"] = gitOut(root, ["show", "-s", "--format=%T %P", sha]).trim().split(" ");
  if (run.task !== task || !sameProof(run, { tree, parent, gate, proofPaths })) {
    cancelEarlyProof(root);
    return null;
  }
  const { id } = run;
  if (!run.result && isRunning(run)) {
    if (!claimWait(file, id)) {
      cancelEarlyProof(root);
      return null;
    }
    process.stderr.write(`task ${task}: waiting for the gate run started ahead of this commit (pid ${run.pid})\n`);
  }
  while (run?.id === id && !run.result && isRunning(run)) {
    sleepSync(POLL_MS);
    run = readRun(file);
  }
  // Read once more: the run may have written its result and ended since the last look.
  const last = readRun(file);
  if (last?.id !== id) return null;
  const { result, sha: earlySha } = last;
  if (!result) {
    cancelEarlyProof(root);
    return null;
  }
  dropRun(file, id);
  if (result.unrunnable) return null;
  return { earlySha, proof: { sha, tree, parent }, limits: result.limits, unrunnable: false, run: result.run };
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

// Ends the early run, its whole process tree, its worktree and temp directories, and drops the run file.
// Given `task`, only that task's. Returns whether there was one to end.
export function cancelEarlyProof(root, { task } = {}) {
  const file = join(root, EARLY_RUN_FILE);
  // The first look takes no lock: with no run file, its directory may not exist either.
  if (!readRun(file)) return false;
  // Under the lock, so a launch in progress has its pid on record.
  const run = withRunLock(file, () => readRun(file));
  if (!run || (task !== undefined && run.task !== task)) return false;
  if (isRunning(run)) stopTree(run.target);
  // Read again: the run may have recorded its worktree while it was being stopped.
  const now = readRun(file);
  const dir = now?.id === run.id ? now.dir : run.dir;
  if (isProofWorktree(dir)) removeProofWorktree(root, dir);
  sweepTempDirs();
  dropRun(file, run.id);
  return true;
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
