#!/usr/bin/env node
// Proves the plan's `**Verification gate:**` on the untouched base: the commit the cycle stands on,
// as the last pre-flight step, before any implementer is dispatched. A gate that is red already is a
// question about the plan or the machine, not the first task's failed commit, and unproven it shows
// up only after that task was built and reviewed. The outcome is a ledger line keyed to the gate and
// its proof paths, so a resumed run does not prove it again and a changed gate is proven anew.
// src/execute/task-dispatch.mjs reads that state to refuse the first implementer while it is unproven.
// A red gate runs twice, so a slow one outlasts a foreground call: --await waits for a proof running
// elsewhere and answers with its result. How a commit is proven stays src/execute/commit-proof.mjs's.
// Contract: references/ledger.md § Task scripts.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { atomicWrite } from "../../scripts/atomic-write.mjs";
import { AWAIT_POLL_MS, AWAIT_START_GRACE_MS, AWAIT_TIMEOUT_MS, alive, readMarker } from "../../scripts/capture-evidence.mjs";
import { gitOut, proofFooter, proveTwice } from "./commit-proof.mjs";
import { writeCapture } from "../../scripts/evidence-capture.mjs";
import { commitPaths, missingGatePaths } from "./gate-paths.mjs";
import { isMain } from "../../scripts/is-main.mjs";
import { sleepSync } from "../../scripts/sleep.mjs";
import { parseDispatchMap, proofPaths, taskFileMap, verificationGate } from "./task-files.mjs";
import {
  GATE_EVENT, UsageError, appendLedgerLine, checkIds, ledgerKey, nextRetry, runTaskScript,
  taskFlags, workTreeRoot,
} from "./task-ledger.mjs";
import { LEDGER_REL } from "../core/pure/devcycle-paths.mjs";
import { ledgerEntries, ledgerPlan, ledgerRun } from "../core/ledger.mjs";

// The ledger's task id for lines about the base: no plan task carries it.
const BASE = "base";
const DECISION_EVENT = "user-decision";
const EVIDENCE = ".devcycle/evidence/base-gate.txt";
// The proving process's pid while it runs, its result once it ends, for --await.
const PROOF_RUN = ".devcycle/evidence/base-gate.run.json";
const FLAGS = { "--run": "value", "--plan": "value", "--accept-red": "none", "--await": "none", "--ledger": "value" };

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
// still has to be proven before an implementer may start.
export function baseProofState(planText, entries) {
  const gate = verificationGate(planText);
  if (gate === null) return { gate, key: null, status: null, needed: false };
  const key = createHash("sha256").update(JSON.stringify([gate, planProofPaths(planText)])).digest("hex").slice(0, 8);
  const latest = entries.findLast((e) => e.task === BASE && e.outcome.endsWith(`${key})`));
  const status = STATUS_OPENINGS.find(([, opening]) => latest?.outcome.startsWith(opening))?.[0] ?? null;
  const implementing = entries.some((e) => e.event === "dispatched");
  return { gate, key, status, needed: !implementing && !SETTLED.has(status) };
}

const SHELL_WORDS = { "&&": "and", "&": "and", "||": "or", "|": "pipe", ";": "then" };
// A redirection first: the `&` or `|` in `2>&1`, `&>` or `>|` is no operator, so it is kept whole.
const SHELL_TOKEN = /\s*(\d*[<>]&[\d-]*|&>>?|>\||&&|\|\||[&|;])\s*/g;

// One line a driven session can hand to drive-signal.mjs inside single quotes.
export const plainLine = (text) =>
  text.replace(SHELL_TOKEN, (match, token) => (Object.hasOwn(SHELL_WORDS, token) ? ` ${SHELL_WORDS[token]} ` : match))
    .replace(/["'`$]/g, "").replace(/\s+/g, " ").trim();

// The paths the gate names that `sha` lacks and some task's Files hold. A red over them says nothing
// yet when wave 1's one task supplies them all; `late` is the first it does not, with its task. Only
// words written as paths excuse a red; any word can name a later task's path, which forbids the skip.
function lackingPaths(root, sha, planText, gate) {
  const files = taskFileMap(planText);
  const base = commitPaths(root, sha);
  const lackingFor = (tasks, spelledAsPathOnly = true) =>
    missingGatePaths(gate, { files: tasks.flatMap((n) => [...(files.get(n) ?? [])]), base, spelledAsPathOnly });
  const all = [...files.keys()];
  const lacking = lackingFor(all);
  const wave = parseDispatchMap(planText)?.get(1) ?? [];
  const supplied = new Set(wave.length === 1 ? lackingFor(wave) : []);
  const inWave = new Set(lackingFor(wave, false));
  const path = lacking.find((p) => !supplied.has(p)) ?? lackingFor(all, false).find((p) => !inWave.has(p));
  const late = path === undefined ? null : { path, task: all.find((n) => lackingFor([n], false).includes(path)) };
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
      { reason: run.output.trim(), detail: plainLine(`base gate unrunnable, reason in ${EVIDENCE}: ${gate}`) });
  if (run.status === 0) return result("proceed", "green", greenOutcome(key));
  const { lacking, late } = lackingPaths(root, sha, planText, gate);
  if (lacking.length && !late) return result("proceed", "skipped", skippedOutcome(lacking.join(", "), key));
  const waits = late ? `, ${late.path} comes only with task ${late.task}` : "";
  return result("base-red", "red", redOutcome(run.status, key),
    { status: run.status, detail: plainLine(`base gate red (exit ${run.status}${waits}): ${gate}`) });
}

function proveForWaiters(root, ledger, planText, state) {
  const file = join(root, PROOF_RUN);
  mkdirSync(dirname(file), { recursive: true });
  atomicWrite(file, JSON.stringify({ pid: process.pid }));
  let result;
  try {
    result = prove(root, ledger, planText, state);
  } catch (err) {
    rmSync(file, { force: true });
    throw err;
  }
  atomicWrite(file, JSON.stringify({ key: state.key, result }));
  return result;
}

// A proof started a moment ago may not have written its pid yet, so until the grace has passed neither
// an earlier proof's result nor the pid a killed one left counts.
function awaitProof(root, ledger, planText) {
  const started = Date.now();
  let sawRunning = false;
  for (;;) {
    const run = readMarker(join(root, PROOF_RUN));
    if (run?.pid !== undefined && alive(run.pid)) sawRunning = true;
    else if (sawRunning || Date.now() - started >= AWAIT_START_GRACE_MS) {
      const state = baseProofState(planText, ledgerEntries(ledger));
      if (!state.needed) return { action: "proceed", base: state.status };
      if (run?.pid !== undefined)
        throw new Error(`the base proof died (pid ${run.pid} is gone) — run base-proof.mjs again in the background`);
      if (run?.key === state.key) return run.result;
      throw new Error("no base proof is running or finished — run base-proof.mjs without --await first");
    }
    if (Date.now() - started >= AWAIT_TIMEOUT_MS) return { action: "wait", base: "running" };
    sleepSync(AWAIT_POLL_MS);
  }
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
  if (flags["--await"] && flags["--accept-red"]) throw new UsageError("--await waits on a proof and takes no --accept-red");
  const root = workTreeRoot(cwd);
  const ledger = flags["--ledger"] ? resolve(cwd, flags["--ledger"]) : join(root, LEDGER_REL);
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
  if (flags["--await"]) return awaitProof(root, ledger, planText);
  const state = baseProofState(planText, ledgerEntries(ledger));
  if (flags["--accept-red"]) return acceptRed(ledger, state);
  return state.needed ? proveForWaiters(root, ledger, planText, state) : { action: "proceed", base: state.status };
}

if (isMain(import.meta.url, process.argv[1])) runTaskScript("base-proof", () => baseProof(process.argv.slice(2)));
