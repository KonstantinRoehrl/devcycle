#!/usr/bin/env node
// Runs a task's verification command, writes its evidence capture, and prints the report lines to
// copy (references/evidence.md § File-backed evidence). With no --cmd it runs the task's resolved gate
// command, so the capture's header, the report's cmd: and the task's gate are one string. --await waits
// in the foreground for a capture of that task and phase running elsewhere, then prints its lines
// (references/evidence.md § File-backed evidence). It owns too when a `before` is not run at all but
// points at an existing whole-gate proof of the base.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { atomicWrite } from "./atomic-write.mjs";
import { PROOF_PREFIX, gitOut, provesGreen } from "../src/execute/commit-proof.mjs";
import { currentDispatchStartMs } from "../src/execute/dispatch-health.mjs";
import { isMain } from "./is-main.mjs";
import { captureToFile } from "./evidence-capture.mjs";
import { shellHazards, shellSegments } from "./shell-words.mjs";
import { sleepSync } from "./sleep.mjs";
import { HelpRequest, UsageError, checkTaskId, taskEntries, taskFiles, taskFlags, taskGate, usageLine, workTreeRoot } from "../src/execute/task-ledger.mjs";
import { LEDGER_REL } from "../src/core/pure/devcycle-paths.mjs";
import { gitIn } from "../src/core/git.mjs";
import { readJsonOrNull } from "../src/core/json-file.mjs";

const FLAGS = { "--task": "value", "--phase": "value", "--cmd": "value", "--ledger": "value", "--await": "none" };
const PHASES = ["before", "after", "red"];
// Under the Bash tool's timeout ceiling (`bash-timeout-ceiling`, `references/platform-sources.md` § Facts), so one --await is always one bounded foreground call.
export const AWAIT_TIMEOUT_MS = Number(process.env.DEVCYCLE_AWAIT_TIMEOUT_MS) || 9 * 60_000;
// A capture backgrounded a moment ago may not have written its marker yet.
export const AWAIT_START_GRACE_MS = Number(process.env.DEVCYCLE_AWAIT_START_GRACE_MS) || 5_000;
export const AWAIT_POLL_MS = 200;

export const capturePaths = (root, task, phase) => {
  const rel = `.devcycle/evidence/${task}-${phase}.txt`;
  const beside = (suffix) => join(root, `.devcycle/evidence/${task}-${phase}.${suffix}`);
  // `asked` keeps the command a reused before answered: it writes no capture for --await to read it from.
  return { rel, abs: join(root, rel), marker: beside("running"), asked: beside("reused") };
};
const reportLines = (phase, evidenceClass, cmd, rel, status) => {
  const label = phase[0].toUpperCase() + phase.slice(1);
  return [...(phase === "red" ? [] : [`- Evidence: ${evidenceClass} | cmd: ${cmd}`]), `- ${label}: ${rel} (exit ${status})`];
};
export const readMarker = (path) => readJsonOrNull(path);
export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
};

const EVIDENCE_DIR = ".devcycle/evidence";
// These classes' `before` only shows a command green on the base; a red-green one is its own failing test.
const REUSING_CLASSES = new Set(["green-green", "convention"]);
// src/execute/task-commit.mjs ends a proof that ran less than the plan's gate with this line.
export const NARROWED_PREFIX = "# devcycle-proof-narrowed:";
const CHANGES_SHELL_STATE = new Set(["cd", "pushd", "popd", "export", "unset", "source", ".", "set", "eval", "exec", "exit"]);
const ASSIGNMENT_RE = /^[A-Za-z_]\w*\+?=/;
const QUOTED_OR_ESCAPED_RE = /\\.|'[^']*'|"(?:\\.|[^"\\])*"/g;

// The segments of a plain `&&` list, where exit 0 means every segment ran and passed; null for anything
// else. shellSegments drops the operators it splits on, so the other ones are looked for here.
function andListSegments(command) {
  const operators = command.replace(QUOTED_OR_ESCAPED_RE, "_").replaceAll("&&", " ");
  if (shellHazards(command).length || /[;&|()\r\n]/.test(operators)) return null;
  const segments = shellSegments(command);
  const stateful = segments.some((words) => CHANGES_SHELL_STATE.has(words[0]) || words.every((w) => ASSIGNMENT_RE.test(w)));
  return segments.length && !stateful ? segments : null;
}

export function gateImplies(gateCmd, cmd) {
  const gate = andListSegments(gateCmd);
  const part = andListSegments(cmd);
  if (!gate || !part) return false;
  const proven = new Set(gate.map((words) => JSON.stringify(words)));
  return part.every((words) => proven.has(JSON.stringify(words)));
}

// The capture at `rel` and the commit it proves green, or null.
export function greenProof(root, rel) {
  let text;
  try {
    text = readFileSync(resolve(root, rel), "utf8");
  } catch {
    return null;
  }
  const opening = `${PROOF_PREFIX} sha=`;
  const sha = text.split("\n").findLast((line) => line.startsWith(opening))?.slice(opening.length).split(" ")[0];
  return sha && provesGreen(text, sha) ? { sha, text } : null;
}

// Why the gate capture at `rel` cannot stand in for this task's `before`, or null when it can.
export function reusedBeforeProblem(root, rel, { files, evidenceClass, planGate, cmd }) {
  if (!REUSING_CLASSES.has(evidenceClass))
    return `${rel} cannot be a ${evidenceClass} task's before: only a green-green or convention before is reused, a red-green one is its own failing test`;
  const proof = greenProof(root, rel);
  if (!proof) return `${rel} does not prove any commit green`;
  const { sha, text } = proof;
  if (gitIn(root, ["merge-base", "--is-ancestor", sha, "HEAD"]).status !== 0)
    return `${rel} proves ${sha}, which is not an ancestor of HEAD`;
  const lines = text.split("\n");
  if (lines[0] !== `# devcycle-cmd: ${planGate}` || lines.some((line) => line.startsWith(NARROWED_PREFIX)))
    return `${rel} is not a proof of the plan's whole gate (${planGate})`;
  // With no Files to name, every later change counts as one of the task's.
  const touched = gitOut(root, ["--literal-pathspecs", "log", "-m", "--first-parent", "--name-only", "--format=", "-z", `${sha}..HEAD`, "--", ...(files ?? [])])
    .split(/[\0\n]/).find(Boolean);
  if (touched) return `${rel} proves ${sha}, and a later commit touches ${touched}, which the task may change`;
  if (evidenceClass === "convention" && !gateImplies(planGate, cmd))
    return `${rel} proves the plan's gate, which does not imply the task's command (${cmd})`;
  return null;
}

// The gate capture a `before` may point at instead of running: of those proving a commit green, the
// one nearest HEAD. An older one is never tried, so a nearer proof of less is not walked past.
export function reusableBefore(root, facts) {
  if (!REUSING_CLASSES.has(facts.evidenceClass) || !facts.planGate || !existsSync(join(root, EVIDENCE_DIR))) return null;
  const proofs = readdirSync(join(root, EVIDENCE_DIR))
    .filter((name) => name.endsWith("-gate.txt") && !name.endsWith("-early-gate.txt"))
    .map((name) => ({ rel: `${EVIDENCE_DIR}/${name}`, sha: greenProof(root, `${EVIDENCE_DIR}/${name}`)?.sha }))
    .filter((proof) => proof.sha);
  if (!proofs.length) return null;
  const history = gitOut(root, ["rev-list", "HEAD"]).split("\n");
  const ranked = proofs.map((proof) => ({ ...proof, age: history.indexOf(proof.sha) })).filter((proof) => proof.age >= 0);
  const nearest = Math.min(...ranked.map((proof) => proof.age));
  return ranked.find((proof) => proof.age === nearest && !reusedBeforeProblem(root, proof.rel, facts))?.rel ?? null;
}

// What the reuse conditions are judged on, from the task's resolved gate. A task that is not
// `convention` has the plan's gate as its own command, and carries it only there.
export const beforeFacts = (ledger, task, gate, cmd) => ({
  files: taskFiles(ledger, task),
  evidenceClass: gate?.evidenceClass,
  planGate: gate?.source === "plan-gate" ? gate.cmd : gate?.planGate,
  cmd,
});

// What a capture file says. It is finished only when `status` is a number: a run killed on a signal
// writes an exit line before its error line, and that exit is no result.
export function readCapture(text) {
  const failure = text.match(/^# devcycle-capture-error: (.*)$/m)?.[1];
  const exit = [...text.matchAll(/^# exit (\d+)$/gm)].at(-1)?.[1];
  return {
    cmd: text.match(/^# devcycle-cmd: (.*)$/m)?.[1],
    status: failure === undefined && exit !== undefined ? Number(exit) : null,
    failure,
  };
}

export const writtenSince = (path, since) => existsSync(path) && statSync(path).mtimeMs >= since;

// The task's implementer dispatches the ledger records, oldest first.
export const implementerDispatches = (ledgerPath, task) => taskEntries(ledgerPath, task)
  .filter((e) => e.event === "dispatched" && e.key)
  .map((e) => ({ round: Number(e.key.split("/")[2]), startedAt: Date.parse(e.stamp) }));

// Whether `abs` holds a finished capture this task's dispatches could have written. `fast` is every
// change's id and is never dispatched, so its file may be an abandoned change's.
function finishedByTask(ledger, task, abs) {
  const first = implementerDispatches(ledger, task)[0];
  return first !== undefined && writtenSince(abs, first.startedAt) && readCapture(readFileSync(abs, "utf8")).status !== null;
}

// A capture counts only when it is this one's: written after the marker appeared or, with no marker
// seen, since this task's current dispatch started — never a file an earlier attempt left on the path.
function awaitCapture({ root, ledger, task, phase }) {
  const gate = taskGate(ledger, task);
  const evidenceClass = gate?.evidenceClass ?? "<class>";
  const { rel, abs, marker, asked } = capturePaths(root, task, phase);
  const partial = `${abs}.partial`;
  const started = Date.now();
  let since = null;
  for (;;) {
    const m = readMarker(marker);
    if (m) {
      since = Date.parse(m.startedAt);
      if (!Number.isInteger(m.pid) || !alive(m.pid))
        throw new Error(`the ${phase} capture for task ${task} died (pid ${m.pid} is gone, its marker left behind)${existsSync(partial) ? ` — its output so far is in ${rel}.partial` : ""} — re-run the capture in the foreground`);
    } else {
      const floor = since ?? currentDispatchStartMs(root, task);
      const isCurrent = (file) => existsSync(file) && (floor === null || statSync(file).mtimeMs >= floor);
      // A failed rerun of the before stays in the `.partial`, beside the finished one it did not replace.
      const failedRerun = phase === "before" && isCurrent(partial);
      if (!failedRerun && isCurrent(abs)) break;
      if (Date.now() - started >= AWAIT_START_GRACE_MS) {
        if (failedRerun) {
          const why = readCapture(readFileSync(partial, "utf8")).failure ?? "it did not finish";
          throw new Error(`the ${phase} capture for task ${task} failed: ${why} — its output is in ${rel}.partial`);
        }
        if (since !== null) throw new Error(`the ${phase} capture for task ${task} ended without writing ${rel} — re-run the capture in the foreground`);
        // A reused before writes nothing to wait for. Asked only after the grace, so a capture still
        // starting up is not answered for.
        if (phase === "before" && gate) {
          const cmd = (isCurrent(asked) ? readMarker(asked)?.cmd : null) ?? gate.cmd;
          const reused = reusableBefore(root, beforeFacts(ledger, task, gate, cmd));
          if (reused) return reportLines(phase, evidenceClass, cmd, reused, 0);
        }
        if (existsSync(abs)) throw new Error(`${rel} predates this dispatch — it is an earlier attempt's; run the capture again`);
        throw new UsageError(`no ${phase} capture is running or written for task ${task} — run the capture first`);
      }
    }
    if (Date.now() - started >= AWAIT_TIMEOUT_MS)
      throw new Error(`the ${phase} capture for task ${task} is still running after ${Math.round(AWAIT_TIMEOUT_MS / 1000)}s — run --await again`);
    sleepSync(AWAIT_POLL_MS);
  }
  const { cmd, status, failure } = readCapture(readFileSync(abs, "utf8"));
  if (failure !== undefined) throw new Error(`the ${phase} capture for task ${task} failed: ${failure} — its output is in ${rel}`);
  if (cmd === undefined || status === null) throw new Error(`${rel} is not a finished capture (no devcycle-cmd header or exit line)`);
  return reportLines(phase, evidenceClass, cmd, rel, status);
}

export function captureEvidence(argv, cwd = process.cwd()) {
  const flags = taskFlags(argv, FLAGS, ["--task", "--phase"]);
  const { "--task": task, "--phase": phase } = flags;
  checkTaskId(task);
  if (!PHASES.includes(phase)) throw new UsageError(`--phase must be one of ${PHASES.join(", ")}, got "${phase}"`);
  const root = workTreeRoot(cwd);
  const ledger = flags["--ledger"] ? resolve(cwd, flags["--ledger"]) : join(root, LEDGER_REL);
  if (flags["--await"]) {
    if (flags["--cmd"] !== undefined) throw new UsageError("--await waits on a running capture and takes no --cmd");
    return awaitCapture({ root, ledger, task, phase });
  }
  const explicit = flags["--cmd"]?.trim();
  if (phase === "red" && !explicit)
    throw new UsageError("--phase red needs --cmd: the red capture runs the task's own failing subset, never the whole gate");
  const gate = taskGate(ledger, task);
  const cmd = explicit || gate?.cmd;
  if (!cmd)
    throw new UsageError(`no gate command resolves for task ${task} (no plan in the ledger, or no gate for this task in it) — pass --cmd`);
  if (/[\r\n]/.test(cmd)) throw new UsageError("--cmd must be one line: the capture's header holds it on its first line");
  const reused = phase === "before" ? reusableBefore(root, beforeFacts(ledger, task, gate, cmd)) : null;
  const { rel, abs, marker, asked } = capturePaths(root, task, phase);
  if (reused) {
    atomicWrite(asked, JSON.stringify({ cmd }) + "\n");
    return reportLines(phase, gate.evidenceClass, cmd, reused, 0);
  }
  mkdirSync(dirname(marker), { recursive: true });
  atomicWrite(marker, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), cmd }) + "\n");
  // Once files are edited a before cannot be taken again, so a failed rerun must not replace a finished one.
  const keepOnError = phase === "before" && finishedByTask(ledger, task, abs);
  let run;
  try {
    run = captureToFile(root, rel, root, cmd, { keepOnError });
  } finally {
    rmSync(marker, { force: true });
  }
  if (run.error) {
    const where = keepOnError ? `${rel}.partial; the finished ${rel} is left as it was` : rel;
    throw new Error(`the ${phase} capture failed: ${run.error} — its output is in ${where}`);
  }
  // The class comes from the plan; a task no plan resolves keeps a placeholder the evidence check rejects.
  return reportLines(phase, gate?.evidenceClass ?? "<class>", cmd, rel, run.status);
}

function captureMain(argv) {
  try {
    for (const line of captureEvidence(argv)) console.log(line);
  } catch (err) {
    if (err instanceof HelpRequest) return console.log(usageLine("capture-evidence", err.usage));
    console.error(`capture-evidence: ${err.message}`);
    process.exit(1);
  }
}

if (isMain(import.meta.url, process.argv[1])) captureMain(process.argv.slice(2));
