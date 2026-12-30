// Owns the proof that ends an in-session run (#675): every Dispatch Map task committed, then the plan's gate
// and each touched package's tests on HEAD, each in its own capture and judged by exit status alone. A red is
// tried once on the base, so the caller can tell the branch's own red from one it inherited. A package that
// only depends on a touched one is not covered. How a commit is proven stays scripts/commit-proof.mjs's.
import { commitPaths, missingGatePaths } from "./gate-paths.mjs";
import { gitOut, proofFooter, proveCommit, proveTwice } from "./commit-proof.mjs";
import { writeCapture } from "./evidence-capture.mjs";
import { packageRoots } from "./review-risk.mjs";
import { packageTests, parseDispatchMap, proofPaths, verificationGate } from "./task-files.mjs";
import { ledgerEntries } from "./task-ledger.mjs";

const EVIDENCE = ".devcycle/evidence";
export const EXIT_GATE = `${EVIDENCE}/exit-gate.txt`;
const GATE = "gate";

const refusal = (reason) => ({ ok: false, reason, checks: [] });

function openTasks(tasks, ledgerPath) {
  const committed = new Set(ledgerEntries(ledgerPath).filter((e) => e.event === "committed").map((e) => e.task));
  return tasks.filter((task) => !committed.has(String(task)));
}

// Every path the branch changes, so a touched package is never missed: the risk scan's `rangeChanges` leaves
// lockfiles and build or vendor directories out, and names a moved file only where it landed.
const changedPaths = (root, base) =>
  gitOut(root, ["diff", "--name-only", "--no-renames", "-z", `${base}...HEAD`]).split("\0").filter(Boolean);

// A proof that could not run carries its reason as its output (scripts/commit-proof.mjs).
const reasonNotRun = ({ unrunnable, run }) => (unrunnable ? run.output.trim() : null);

function prove(root, { name, cmd, evidence }, { sha, base, proofs, comparable }) {
  const onHead = proveTwice(root, sha, cmd, { proofPaths: proofs });
  const { proof, limits, run, runs } = onHead;
  writeCapture(root, evidence, runs, proofFooter({ proof, limits, proofPaths: proofs }));
  const unrun = reasonNotRun(onHead);
  const onBase = run.status !== 0 && !unrun && comparable(name, cmd) ? proveCommit(root, base, cmd, { proofPaths: proofs }) : null;
  const redOnBase = Boolean(onBase && !onBase.unrunnable && onBase.run.status !== 0);
  return { check: { name, cmd, status: run.status, evidence, redOnBase }, unrun, baseUnrun: onBase && reasonNotRun(onBase) };
}

function told({ check: { name, status, evidence }, unrun, baseUnrun }) {
  if (unrun) return `${name} could not run (${evidence}): ${unrun}`;
  return `${name} (exit ${status}, ${evidence})${baseUnrun ? `, not tried on the base: ${baseUnrun}` : ""}`;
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
  const touched = packageRoots(files, root);
  const unnamed = touched.filter((dir) => !commands.has(dir));
  if (unnamed.length) return refusal(`the plan's **Package tests:** line names no command for package ${unnamed.join(", ")}`);

  const held = commitPaths(root, base);
  // A base without the package, or without a file the command runs, is red for its own reasons.
  const comparable = (name, cmd) => (name === GATE || name === "." || held.includes(name)) &&
    !missingGatePaths(cmd, { files, base: held, spelledAsPathOnly: true }).length;
  const run = { sha: gitOut(root, ["rev-parse", "HEAD"]).trim(), base, proofs: proofPaths(planText), comparable };
  const planned = [
    { name: GATE, cmd: gate, evidence: EXIT_GATE },
    ...touched.map((dir, i) => ({ name: dir, cmd: commands.get(dir), evidence: `${EVIDENCE}/exit-package-${i + 1}.txt` })),
  ];
  const proved = planned.map((check) => prove(root, check, run));
  const reds = proved.filter(({ check }) => check.status !== 0);
  return { ok: !reds.length, reason: reds.length ? `red: ${reds.map(told).join("; ")}` : null, checks: proved.map(({ check }) => check) };
}
