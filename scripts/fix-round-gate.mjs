#!/usr/bin/env node
// Proves the last commit of a branch-review fix round with the whole gate, once: the plan's
// `**Verification gate:**`, or --cmd where there is no plan. A commit a gate capture already proves
// green with that command is not run again; how a commit is proven stays scripts/commit-proof.mjs's.
// An uncommitted tracked file stops the call unless --not-in-round names it as not the round's.
// When to call it, and what each answer leads to, is playbooks/reviewing-the-branch.md § Findings loop.
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { NARROWED_PREFIX, greenProof } from "./capture-evidence.mjs";
import { gitOut, proofFooter, proveTwice } from "./commit-proof.mjs";
import { writeCapture } from "./evidence-capture.mjs";
import { LockTimeoutError, withFileLock } from "./file-lock.mjs";
import { isMain } from "./is-main.mjs";
import { proofPaths, verificationGate } from "./task-files.mjs";
import { UsageError, countFlag, runTaskScript, taskFlags, workTreeRoot } from "./task-ledger.mjs";

const FLAGS = { "--round": "value", "--plan": "value", "--cmd": "value", "--not-in-round": "repeat" };
const EVIDENCE_DIR = ".devcycle/evidence";
const LOCK_WAIT_MS = 200;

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

export function fixRoundGate(argv, cwd = process.cwd()) {
  const flags = taskFlags(argv, FLAGS, ["--round"]);
  const round = countFlag(flags, "--round", 1);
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
    return withFileLock(lockTarget, () => proveRound(root, round, gate, paths), { timeoutMs: LOCK_WAIT_MS });
  } catch (err) {
    if (err instanceof LockTimeoutError && err.lockPath === `${lockTarget}.lock`) return { action: "busy" };
    throw err;
  }
}

if (isMain(import.meta.url, process.argv[1])) runTaskScript("fix-round-gate", () => fixRoundGate(process.argv.slice(2)));
