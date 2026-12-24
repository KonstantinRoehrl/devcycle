#!/usr/bin/env node
// Proves the plan's `**Verification gate:**` on the untouched base: the commit the cycle stands on,
// as the last pre-flight step, before any implementer is dispatched. A gate that is red already is a
// question about the plan or the machine, not the first task's failed commit, and unproven it shows
// up only after that task was built and reviewed. The outcome is a ledger line keyed to the gate and
// its proof paths, so a resumed run does not prove it again and a changed gate is proven anew.
// scripts/task-dispatch.mjs reads that state to refuse the first implementer while it is unproven.
// How a commit is proven stays scripts/commit-proof.mjs's. Contract: references/ledger.md § Task scripts.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gitOut, proofFooter, proveTwice } from "./commit-proof.mjs";
import { writeCapture } from "./evidence-capture.mjs";
import { commitPaths, missingGatePaths } from "./gate-paths.mjs";
import { isMain } from "./is-main.mjs";
import { ledgerRun } from "./ledger-slot.mjs";
import { parseDispatchMap, proofPaths, taskFileMap, verificationGate } from "./task-files.mjs";
import {
  GATE_EVENT, UsageError, appendLedgerLine, checkIds, ledgerEntries, ledgerKey, ledgerPlan, nextRetry, runTaskScript,
  taskFlags, workTreeRoot,
} from "./task-ledger.mjs";

// The ledger's task id for lines about the base: no plan task carries it.
const BASE = "base";
const DECISION_EVENT = "user-decision";
const EVIDENCE = ".devcycle/evidence/base-gate.txt";
const FLAGS = { "--run": "value", "--plan": "value", "--accept-red": "none", "--ledger": "value" };

export const greenOutcome = (key) => `base green (${key})`;
const skippedOutcome = (paths, key) => `base skipped (${paths}, ${key})`;
const redOutcome = (status, key) => `base red (exit ${status}, ${key})`;
const unrunnableOutcome = (key) => `base unrunnable (${key})`;
const acceptedOutcome = (key) => `base red accepted (${key})`;

// A recorded outcome is read by its opening words; an accepted red opens like a red, so it comes first.
const STATUS_OPENINGS = [
  ["accepted", "base red accepted "], ["green", "base green "], ["skipped", "base skipped "], ["red", "base red "],
  ["unrunnable", "base unrunnable "],
];
const SETTLED = new Set(["green", "skipped", "accepted"]);

function planProofPaths(planText) {
  try {
    return proofPaths(planText);
  } catch (err) {
    throw new UsageError(err.message);
  }
}

// What the ledger's `entries` say about this plan's gate on the base. `needed` is whether the gate
// still has to be proven before an implementer may start: a sweep's `dispatched` line starts none.
export function baseProofState(planText, entries) {
  const gate = verificationGate(planText);
  if (gate === null) return { gate, key: null, status: null, needed: false };
  const key = createHash("sha256").update(JSON.stringify([gate, planProofPaths(planText)])).digest("hex").slice(0, 8);
  const latest = entries.findLast((e) => e.task === BASE && e.outcome.endsWith(`${key})`));
  const status = STATUS_OPENINGS.find(([, opening]) => latest?.outcome.startsWith(opening))?.[0] ?? null;
  const implementing = entries.some((e) => e.event === "dispatched" && !e.outcome.startsWith("sweep"));
  return { gate, key, status, needed: !implementing && !SETTLED.has(status) };
}

const SHELL_WORDS = { "&&": "and", "&": "and", "||": "or", "|": "pipe", ";": "then" };

// One line a driven session can hand to drive-signal.mjs inside single quotes.
const plainLine = (text) =>
  text.replace(/\s*(&&|\|\||[&|;])\s*/g, (_, operator) => ` ${SHELL_WORDS[operator]} `)
    .replace(/["'`$]/g, "").replace(/\s+/g, " ").trim();

// The paths the gate names that `sha` lacks and some task's Files hold. A red over them says nothing
// yet when wave 1's one task supplies them all; `late` is the first it does not, with its task.
function lackingPaths(root, sha, planText, gate) {
  const files = taskFileMap(planText);
  const base = commitPaths(root, sha);
  const lackingFor = (tasks) => missingGatePaths(gate, { files: tasks.flatMap((n) => [...(files.get(n) ?? [])]), base });
  const lacking = lackingFor([...files.keys()]);
  const wave = parseDispatchMap(planText)?.get(1) ?? [];
  const supplied = new Set(wave.length === 1 ? lackingFor(wave) : []);
  const path = lacking.find((p) => !supplied.has(p));
  const late = path === undefined ? null : { path, task: [...files.keys()].find((n) => lackingFor([n]).includes(path)) };
  return { lacking, late };
}

function record(ledger, event, outcome, ref) {
  const retry = nextRetry(ledger, BASE, event);
  const { appended } = appendLedgerLine(ledger, { task: BASE, event, outcome, ref, retry });
  return appended ? [ledgerKey({ task: BASE, event, retry })] : [];
}

function prove(root, ledger, planText, { gate, key }) {
  const paths = planProofPaths(planText);
  const sha = gitOut(root, ["rev-parse", "HEAD"]).trim();
  const { proof, limits, unrunnable, run, runs } = proveTwice(root, sha, gate, { proofPaths: paths });
  writeCapture(root, EVIDENCE, runs, proofFooter({ proof, limits, proofPaths: paths }));
  const result = (action, base, outcome, more = {}) =>
    ({ action, base, cmd: gate, evidence: EVIDENCE, ...more, appended: record(ledger, GATE_EVENT, outcome, EVIDENCE) });
  if (unrunnable)
    return result("proof-unrunnable", "unrunnable", unrunnableOutcome(key),
      { reason: run.output.trim(), detail: plainLine(`base gate unrunnable: ${gate}`) });
  if (run.status === 0) return result("proceed", "green", greenOutcome(key));
  const { lacking, late } = lackingPaths(root, sha, planText, gate);
  if (lacking.length && !late) return result("proceed", "skipped", skippedOutcome(lacking.join(", "), key));
  const waits = late ? `, ${late.path} comes only with task ${late.task}` : "";
  return result("base-red", "red", redOutcome(run.status, key),
    { status: run.status, detail: plainLine(`base gate red (exit ${run.status}${waits}): ${gate}`) });
}

function acceptRed(ledger, { key, status }) {
  if (process.env.DEVCYCLE_DRIVE_TOKEN)
    throw new UsageError("--accept-red records the user's own answer, which a driven session cannot give");
  if (status !== "red" && status !== "unrunnable")
    throw new UsageError("--accept-red accepts a recorded red or unrunnable proof of the plan's current gate, and there is none");
  return { action: "proceed", base: "accepted", appended: record(ledger, DECISION_EVENT, acceptedOutcome(key)) };
}

export function baseProof(argv, cwd = process.cwd()) {
  const flags = taskFlags(argv, FLAGS, ["--run", "--plan"]);
  const { "--run": run, "--plan": plan } = flags;
  checkIds({ run, task: BASE });
  const root = workTreeRoot(cwd);
  const ledger = flags["--ledger"] ? resolve(cwd, flags["--ledger"]) : join(root, ".devcycle/ledger.md");
  if (!existsSync(ledger)) throw new Error(`no ledger at ${ledger} — the execution stage creates it with its preamble first`);
  const recordedPlan = ledgerPlan(ledger);
  const recordedRun = ledgerRun(ledger);
  // The same text first: git and the shell can spell one directory differently (a Windows short path).
  const samePlan = recordedPlan === plan || (recordedPlan && resolve(root, recordedPlan) === resolve(cwd, plan));
  if (!samePlan || (recordedRun && recordedRun !== run))
    throw new UsageError(
      `${ledger} is not this run's ledger (Plan: ${recordedPlan ?? "none"}, Run: ${recordedRun ?? "none"}): ` +
        "reset the ledger slot first, with ledger-slot.mjs --state .devcycle/state.md --reset",
    );
  const planText = readFileSync(resolve(cwd, plan), "utf8");
  const state = baseProofState(planText, ledgerEntries(ledger));
  if (flags["--accept-red"]) return acceptRed(ledger, state);
  return state.needed ? prove(root, ledger, planText, state) : { action: "proceed", base: state.status };
}

if (isMain(import.meta.url, process.argv[1])) runTaskScript("base-proof", () => baseProof(process.argv.slice(2)));
