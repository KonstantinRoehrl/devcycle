#!/usr/bin/env node
// Proves the last commit of a branch-review fix round with the whole gate, once: the plan's
// `**Verification gate:**`, or --cmd where there is no plan. A commit a gate capture already proves
// green with that command is not run again; how a commit is proven stays src/execute/commit-proof.mjs's.
// An uncommitted tracked file stops the call unless --not-in-round names it as not the round's.
// Each red gate is written to the ledger under its task, --ref and round, so the limit on repairing
// a round holds in a session that resumes it. Each gate that ran for a branch review is also one
// run-record event.
// When to call it, and what each answer leads to, is playbooks/reviewing-the-branch.md § Findings loop.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { NARROWED_PREFIX, greenProof } from "./capture-evidence.mjs";
import { gitOut, proofFooter, proveTwice } from "../src/execute/commit-proof.mjs";
import { writeCapture } from "./evidence-capture.mjs";
import { LockTimeoutError, withFileLock } from "./file-lock.mjs";
import { gitToplevel } from "../src/core/git-identity.mjs";
import { isMain } from "./is-main.mjs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { LEDGER_REL, STATE_REL } from "../src/core/pure/devcycle-paths.mjs";
import { proofPaths, verificationGate } from "../src/execute/task-files.mjs";
import {
  GATE_EVENT, UsageError, appendLedgerLine, appendRunRecordOnce, countFlag, runTaskScript, taskEntries, taskFlags, workTreeRoot,
} from "../src/execute/task-ledger.mjs";

const FLAGS = { "--round": "value", "--ref": "value", "--task": "value", "--plan": "value", "--cmd": "value", "--not-in-round": "repeat" };
const TASKS = ["branch", "reconcile"];
// The red gates of one round after which it is repaired no further without the user's grant.
const RED_LIMIT = 3;
const EVIDENCE_DIR = ".devcycle/evidence";
const LOCK_WAIT_MS = 200;
// A gate that answered neither, one that could not run, is not recorded.
const GATE_RESULTS = { green: "pass", red: "fail" };

function gateFrom(cwd, plan, cmd) {
  if ((plan === undefined) === (cmd === undefined))
    throw new UsageError("give one of --plan <path> and --cmd <the repo's whole gate>");
  if (cmd !== undefined) {
    if (!cmd.trim() || /[\r\n]/.test(cmd)) throw new UsageError("--cmd must be one non-empty line");
    return { gate: cmd.trim(), paths: [] };
  }
  const file = resolve(cwd, plan);
  if (!existsSync(file)) throw new UsageError(`no plan at ${plan}`);
  const planText = readFileSync(file, "utf8");
  const gate = verificationGate(planText);
  if (gate === null) throw new UsageError(`${plan} has no **Verification gate:** line: give the repo's whole gate with --cmd`);
  try {
    return { gate, paths: proofPaths(planText) };
  } catch (err) {
    throw new UsageError(err.message);
  }
}

// The gate capture that already proves `sha` green with the whole of `gate`, or undefined.
function provenBy(root, sha, gate) {
  if (!existsSync(join(root, EVIDENCE_DIR))) return undefined;
  return readdirSync(join(root, EVIDENCE_DIR))
    .filter((name) => name.endsWith("-gate.txt") && !name.endsWith("-early-gate.txt"))
    .map((name) => `${EVIDENCE_DIR}/${name}`)
    .find((rel) => {
      const proof = greenProof(root, rel);
      if (proof?.sha !== sha) return false;
      const lines = proof.text.split("\n");
      return lines[0] === `# devcycle-cmd: ${gate}` && !lines.some((line) => line.startsWith(NARROWED_PREFIX));
    });
}

function proveRound(root, round, gate, paths) {
  const sha = gitOut(root, ["rev-parse", "HEAD"]).trim();
  const proven = provenBy(root, sha, gate);
  if (proven) return { action: "green", sha, cmd: gate, evidence: proven, reused: true };
  const { proof, limits, unrunnable, run, runs } = proveTwice(root, sha, gate, { proofPaths: paths });
  const evidence = `${EVIDENCE_DIR}/branch-fix-round-${round}-gate.txt`;
  writeCapture(root, evidence, runs, proofFooter({ proof, limits, proofPaths: paths }));
  const proved = { sha, cmd: gate, evidence };
  if (unrunnable) return { action: "unrunnable", ...proved, reason: run.output.trim() };
  if (run.status === 0) return { action: "green", ...proved, reused: false };
  return { action: "red", ...proved, status: run.status };
}

// Records a red gate of the round and counts its reds against the limit. Never once per commit: a
// repair that changes nothing leaves HEAD where it was and must still move toward the stop.
function countRed(root, { task, ref, round, sha }) {
  const ledger = join(root, LEDGER_REL);
  // A standalone reconcile has no execution stage that made the ledger.
  appendFileSync(ledger, "");
  const opening = `round ${round} red at `;
  const redLines = () => taskEntries(ledger, task).filter((e) => e.event === GATE_EVENT && e.outcome.startsWith(opening));
  // The ledger keeps one line per task, event, round and retry, so the retry counts every ref's lines.
  appendLedgerLine(ledger, { task, event: GATE_EVENT, outcome: `${opening}${sha}`, ref, round, retry: redLines().length + 1 });
  const granted = taskEntries(ledger, task).filter(
    (e) => e.event === "user-decision" && e.ref === ref && e.outcome === `gate repair of round ${round} granted`,
  ).length;
  const count = redLines().filter((e) => e.ref === ref).length;
  return { reds: count, stop: count >= RED_LIMIT + granted };
}

// Only a branch review's gate is recorded, and a record that cannot be written never changes the
// gate's answer.
function recordGateRun(root, round, result) {
  try {
    const statePath = join(root, STATE_REL);
    if (!existsSync(statePath)) return;
    const state = readFileSync(statePath, "utf8");
    const run = field(state, "run");
    if (!run || field(state, "stage") !== "branch-review") return;
    appendRunRecordOnce({
      toplevel: gitToplevel(root), run, kind: "event", matchKeys: ["event", "task", "result", "ts"],
      fields: { event: "fix-round-gate", stage: "branch-review", task: `branch-fix-round-${round}`, result },
    });
  } catch (err) {
    process.stderr.write(`fix-round-gate: the gate of round ${round} is not in the run record: ${err.message}\n`);
  }
}

export function fixRoundGate(argv, cwd = process.cwd()) {
  const flags = taskFlags(argv, FLAGS, ["--round", "--ref"]);
  const round = countFlag(flags, "--round", 1);
  const { "--ref": ref, "--task": task = TASKS[0] } = flags;
  if (!TASKS.includes(task)) throw new UsageError(`--task must be one of ${TASKS.join(", ")}, got "${task}"`);
  const { gate, paths } = gateFrom(cwd, flags["--plan"], flags["--cmd"]);
  const others = new Set(flags["--not-in-round"]);
  if (others.has(undefined)) throw new UsageError("--not-in-round requires a path");
  const root = workTreeRoot(cwd);
  const uncommitted = gitOut(root, ["diff", "--name-only", "-z", "HEAD"]).split("\0").filter((path) => path && !others.has(path));
  if (uncommitted.length)
    throw new UsageError(
      `the gate proves HEAD, and these changes are not in it: ${uncommitted.join(", ")} — commit the round's fixes first; ` +
        "name an edit that is not the round's with --not-in-round <path> and never commit it to get past this; when it is unclear whose it is, ask the user",
    );
  mkdirSync(join(root, ".devcycle"), { recursive: true });
  const lockTarget = join(root, ".devcycle/fix-round-gate");
  try {
    return withFileLock(
      lockTarget,
      () => {
        const proved = proveRound(root, round, gate, paths);
        const result = GATE_RESULTS[proved.action];
        if (result && !proved.reused && task === "branch") recordGateRun(root, round, result);
        return proved.action === "red" ? { ...proved, ...countRed(root, { task, ref, round, sha: proved.sha }) } : proved;
      },
      { timeoutMs: LOCK_WAIT_MS },
    );
  } catch (err) {
    if (err instanceof LockTimeoutError && err.lockPath === `${lockTarget}.lock`) return { action: "busy" };
    throw err;
  }
}

if (isMain(import.meta.url, process.argv[1])) runTaskScript("fix-round-gate", () => fixRoundGate(process.argv.slice(2)));
