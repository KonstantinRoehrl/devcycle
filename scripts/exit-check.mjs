// Owns the proof that ends an in-session run (#675): every Dispatch Map task committed, then the plan's gate
// and each touched package's tests on HEAD, each in its own capture and judged by exit status alone. A red is
// proven on the base the same way, so the caller can tell a command the base fails too: that compares exit
// statuses, never which failures they are, so both captures are kept. A package a red-green or green-green
// task touches is also red where its green run shows that no test ran, inherited where the base's run shows
// the same. A package that only depends on a touched one is not covered. How a commit is proven stays src/execute/commit-proof.mjs's.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import platform from "../workflows/lib/platform.js";
import { commitPaths, missingGatePaths } from "../src/execute/gate-paths.mjs";
import { gitOut, proofFooter, proveTwice } from "../src/execute/commit-proof.mjs";
import { writeCapture } from "./evidence-capture.mjs";
import { recordedValue } from "../src/core/pure/state-field.mjs";
import { STATE_REL } from "../src/core/pure/devcycle-paths.mjs";
import { committedTasks, ledgerEntries } from "../src/core/ledger.mjs";
import { packageRoots } from "./review-risk.mjs";
import { packageTests, parseDispatchMap, planTaskFacts, proofPaths, taskFileMap, verificationGate } from "../src/execute/task-files.mjs";
import { isTestClass, testEvidence } from "./test-evidence.mjs";

const EVIDENCE = ".devcycle/evidence";
export const EXIT_GATE = `${EVIDENCE}/exit-gate.txt`;
const GATE = "gate";

const refusal = (reason) => ({ ok: false, reason, checks: [] });

function openTasks(tasks, ledgerPath) {
  const committed = committedTasks(ledgerEntries(ledgerPath));
  return tasks.filter((task) => !committed.has(String(task)));
}

// Every path the branch changes, so a touched package is never missed: the risk scan's `rangeChanges` leaves
// lockfiles and build or vendor directories out, and names a moved file only where it landed.
const changedPaths = (root, base) =>
  gitOut(root, ["diff", "--name-only", "--no-renames", "-z", `${base}...HEAD`]).split("\0").filter(Boolean);

// The cycle's plan and spec are its own papers, not work on the package they happen to sit in.
function cyclePapers(root) {
  const state = readFileSync(join(root, STATE_REL), "utf8");
  return new Set(["plan", "spec"].map((key) => recordedValue(state, key)).filter(Boolean)
    .map((ref) => platform.repoPath(root, resolve(root, ref))));
}

// A proof that could not run carries its reason as its output (src/execute/commit-proof.mjs).
const reasonNotRun = ({ unrunnable, run }) => (unrunnable ? run.output.trim() : null);

function prove(root, { name, cmd, evidence, mustTest }, { sha, base, proofs, comparable }) {
  const proveAt = (commit, rel) => {
    const proved = proveTwice(root, commit, cmd, { proofPaths: proofs });
    writeCapture(root, rel, proved.runs, proofFooter({ proof: proved.proof, limits: proved.limits, proofPaths: proofs }));
    return proved;
  };
  const onHead = proveAt(sha, evidence);
  const { run } = onHead;
  const unrun = reasonNotRun(onHead);
  const baseEvidence = evidence.replace(/\.txt$/, "-base.txt");
  const ranNone = (proved) => Boolean(mustTest) && proved.run.status === 0 && testEvidence(proved.run.output) === "none";
  const noTests = ranNone(onHead);
  const onBase = (run.status !== 0 || noTests) && !unrun && comparable(name, cmd) ? proveAt(base, baseEvidence) : null;
  // The base has to fail the same way: red for a red, no test there either for a run that ran none.
  const redOnBase = Boolean(onBase && !onBase.unrunnable && (noTests ? ranNone(onBase) : onBase.run.status !== 0));
  const check = { name, cmd, status: run.status, evidence, redOnBase, ...(onBase && { baseEvidence }), ...(noTests && { noTests }) };
  return { check, unrun, baseUnrun: onBase && reasonNotRun(onBase) };
}

function told({ check: { name, status, evidence, noTests }, unrun, baseUnrun }) {
  if (noTests) return `${name} (exit 0, ${evidence}): no test ran`;
  if (unrun) return `${name} could not run (${evidence}): ${unrun}`;
  return `${name} (exit ${status}, ${evidence})${baseUnrun ? `, not proven on the base: ${baseUnrun}` : ""}`;
}

// The packages a test task's planned files sit in.
function testedPackages(planText, tasks, root) {
  const files = taskFileMap(planText);
  const testTasks = tasks.filter((task) => isTestClass(planTaskFacts(planText, task)?.evidenceClass));
  return packageRoots(testTasks.flatMap((task) => [...(files.get(Number(task)) ?? [])]), root);
}

export function exitCheck({ root, planText, ledgerPath, base }) {
  const tasks = [...(parseDispatchMap(planText)?.values() ?? [])].flat();
  if (!tasks.length) return refusal("the plan's Dispatch Map lists no task");
  const open = openTasks(tasks, ledgerPath);
  if (open.length) return refusal(`not committed yet: task ${open.join(", ")}`);
  const gate = verificationGate(planText);
  if (gate === null) return refusal("the plan names no **Verification gate:** command");

  const files = changedPaths(root, base);
  const commands = packageTests(planText);
  const papers = cyclePapers(root);
  const touched = packageRoots(files.filter((file) => !papers.has(file)), root);
  const unnamed = touched.filter((dir) => !commands.has(dir));
  if (unnamed.length) return refusal(`the plan's **Package tests:** line names no command for package ${unnamed.join(", ")}`);

  const held = commitPaths(root, base);
  // A base without the package, or without a file the command runs, is red for its own reasons.
  const comparable = (name, cmd) => (name === GATE || name === "." || held.includes(name)) &&
    !missingGatePaths(cmd, { files, base: held, spelledAsPathOnly: true }).length;
  const run = { sha: gitOut(root, ["rev-parse", "HEAD"]).trim(), base, proofs: proofPaths(planText), comparable };
  const tested = testedPackages(planText, tasks, root);
  const planned = [
    { name: GATE, cmd: gate, evidence: EXIT_GATE },
    ...touched.map((dir, i) => ({ name: dir, cmd: commands.get(dir), mustTest: tested.includes(dir), evidence: `${EVIDENCE}/exit-package-${i + 1}.txt` })),
  ];
  const proved = planned.map((check) => prove(root, check, run));
  const reds = proved.filter(({ check }) => check.status !== 0 || check.noTests);
  return { ok: !reds.length, reason: reds.length ? `red: ${reds.map(told).join("; ")}` : null, checks: proved.map(({ check }) => check) };
}
