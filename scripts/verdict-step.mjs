#!/usr/bin/env node
// scripts/task-verdict.mjs run as its own process for scripts/task-next.mjs: the commit it makes on an
// accept waits for the task's gate, which can outlast the Bash call that asked for it. This owns that
// detached process, the one record a checkout holds of it, and the files its output goes to.
import { existsSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import platform from "../workflows/lib/platform.js";
import { atomicWrite } from "./atomic-write.mjs";
import { WORKTREE_PREFIX, gitOut, removeProofWorktree } from "./commit-proof.mjs";
import { isRunning, readRun, stopTree } from "./early-proof.mjs";
import { processStartTime, withFileLock } from "./file-lock.mjs";
import { isMain } from "./is-main.mjs";
import { sweepTempDirs } from "./temp-dir.mjs";

export const VERDICT_RUN_FILE = ".devcycle/verdict-step.json";
const OUTPUT_FILE = ".devcycle/verdict-step.out";
const ERROR_FILE = ".devcycle/verdict-step.err";
const SELF = fileURLToPath(import.meta.url);
const TASK_VERDICT = fileURLToPath(new URL("./task-verdict.mjs", import.meta.url));
const LAUNCH = "--launch";
const LOCK_WAIT_MS = 60_000;
const STDERR_TAIL_CHARS = 2000;

const readText = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
// The one JSON object a task script ends with; null until the whole line is written.
function readResult(root) {
  const text = readText(join(root, OUTPUT_FILE));
  if (!text.endsWith("\n")) return null;
  try {
    return JSON.parse(text.trim().split("\n").at(-1));
  } catch {
    return null;
  }
}
const clear = (root) => {
  for (const rel of [VERDICT_RUN_FILE, OUTPUT_FILE, ERROR_FILE]) rmSync(join(root, rel), { force: true });
};
// Runs `fn` on the record under its lock, or answers `none` with no record: the first look takes no
// lock, since with no record its directory may not exist either.
function onRun(root, none, fn) {
  const file = join(root, VERDICT_RUN_FILE);
  if (!readRun(file)) return none;
  return withFileLock(file, () => {
    const run = readRun(file);
    return run ? fn(run) : none;
  }, { timeoutMs: LOCK_WAIT_MS });
}

// Starts `task-verdict.mjs <argv>` detached, unless a step is running or its result is still unread.
export function startVerdict(root, { task, argv }) {
  const file = join(root, VERDICT_RUN_FILE);
  mkdirSync(dirname(file), { recursive: true });
  return withFileLock(file, () => {
    const held = readRun(file);
    if (held) return { started: false, reason: `task ${held.task}'s verdict step has not been read yet` };
    clear(root);
    atomicWrite(file, JSON.stringify({ task, argv }));
    // Through a process that exits at once: a killed child stays a zombie that still reads as alive until
    // its parent reaps it, which a caller waiting synchronously never does.
    const launched = spawnSync(process.execPath, [SELF, LAUNCH, root], { stdio: "ignore", windowsHide: true });
    const pid = readRun(file)?.pid;
    if (launched.status === 0 && pid) return { started: true, pid };
    clear(root);
    return { started: false, reason: `the verdict step could not be started (${launched.error?.message ?? `exit ${launched.status}`})` };
  }, { timeoutMs: LOCK_WAIT_MS });
}

// `running`, `finished` with task-verdict's result, `died` with the end of its stderr, or null with no
// step. A finished or died step is answered once: its record goes with the answer.
export function readVerdictStep(root) {
  return onRun(root, null, (run) => {
    // Looked at before the output, so a run that writes its result and ends in between is not read as dead.
    const alive = isRunning(run);
    const result = readResult(root);
    if (!result && alive) return { state: "running", task: run.task, argv: run.argv };
    const stderr = readText(join(root, ERROR_FILE)).trim().slice(-STDERR_TAIL_CHARS);
    clear(root);
    const step = { task: run.task, argv: run.argv };
    return result ? { ...step, state: "finished", result } : { ...step, state: "died", stderr };
  });
}

// A killed commit proof cannot remove its own worktree: the sweep takes a dead owner's directory, which
// leaves the registration of a proof worktree with nothing under it.
function removeDeadProofWorktrees(root) {
  sweepTempDirs();
  for (const line of gitOut(root, ["worktree", "list", "--porcelain"]).split("\n")) {
    const dir = line.startsWith("worktree ") ? line.slice("worktree ".length) : null;
    if (dir && basename(dir).startsWith(WORKTREE_PREFIX) && !existsSync(dir)) removeProofWorktree(root, dir);
  }
}

// Ends a running step, its whole process tree and its proof worktree. Returns whether one was running; a
// result not yet read stays for the next read.
export function cancelVerdictStep(root) {
  return onRun(root, false, (run) => {
    if (!isRunning(run) || readResult(root)) return false;
    stopTree(run.target);
    removeDeadProofWorktrees(root);
    clear(root);
    return true;
  });
}

// The launcher: starts the run and puts its process on the record its caller wrote.
function launch(root) {
  const file = join(root, VERDICT_RUN_FILE);
  const run = readRun(file);
  const child = spawn(process.execPath, [TASK_VERDICT, ...run.argv], {
    cwd: root, detached: true, windowsHide: true,
    stdio: ["ignore", openSync(join(root, OUTPUT_FILE), "w"), openSync(join(root, ERROR_FILE), "w")],
  });
  // A spawn that fails emits "error" on a later tick; the missing pid is what reports it.
  child.once("error", () => {});
  const startTime = child.pid ? processStartTime(child.pid) : null;
  // Without a start time nothing could ever stop this run, so it ends here, before it has read anything.
  if (startTime === null) {
    child.kill("SIGKILL");
    process.exitCode = 1;
    return;
  }
  child.unref();
  atomicWrite(file, JSON.stringify({ ...run, pid: child.pid, startTime, target: platform.treeTarget(child) }));
}

if (isMain(import.meta.url, process.argv[1])) {
  const [command, root] = process.argv.slice(2);
  if (command === LAUNCH) launch(root);
}
