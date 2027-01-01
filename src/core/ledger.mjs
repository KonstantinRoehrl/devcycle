// Reads the execution stage's ledger, and tells this cycle's lines from those a previous cycle left in
// its place. src/execute/task-ledger.mjs writes it; references/ledger.md owns the line's shape. A missing
// ledger reads as an empty one, an unreadable one throws.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { LEDGER_REL } from "./pure/devcycle-paths.mjs";
import { RUN_ID_SOURCE } from "./pure/run-id.mjs";

export const LEDGER_LINE_RE = /^- \[([^\]]+)\] task=(\S+) event=(\S+) outcome=(.*?) ref=(\S+)(?: key=(\S+))?$/;
// A ledger's `Plan:` preamble names the plan its lines belong to (references/resume.md § The state
// file); one naming another plan is a previous cycle's slot.
export const LEDGER_PLAN_RE = /^Plan:\s*`([^`]+)`/m;
export const LEDGER_RUN_RE = new RegExp(`^Run:\\s*\`?(${RUN_ID_SOURCE})\`?\\s*$`, "m");

export function parseLedgerLine(line) {
  const m = LEDGER_LINE_RE.exec(line);
  if (!m) return null;
  const [, stamp, task, event, outcome, ref, key = null] = m;
  return { stamp, task, event, outcome, ref, key };
}

const ledgerText = (ledgerPath) => (existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8") : "");
export const parseLedger = (text) => text.split("\n").map(parseLedgerLine).filter(Boolean);
export const ledgerEntries = (ledgerPath) => parseLedger(ledgerText(ledgerPath));
export const ledgerPlan = (ledgerPath) => ledgerText(ledgerPath).match(LEDGER_PLAN_RE)?.[1] ?? null;
export const ledgerRun = (ledgerPath) => ledgerText(ledgerPath).match(LEDGER_RUN_RE)?.[1] ?? null;

// The directories the task scripts and implementer reports write per task, beside the ledger.
export const PER_TASK_DIRS = ["briefs", "dispatch", "evidence", "findings", "reports"];

// Every file below dir, relative to it; a missing directory holds none.
function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true }).map(String).filter((rel) => statSync(join(dir, rel)).isFile()).sort();
}

// The per-task files, relative to .devcycle/ — the path an archive keeps them under.
export const perTaskFiles = (root) => PER_TASK_DIRS.flatMap((d) => filesUnder(join(root, ".devcycle", d)).map((rel) => join(d, rel)));

// A ledger, or per-task files with no ledger, left by another plan or another run make the slot stale.
export function ledgerSlotState({ root, plan, run }) {
  const ledgerPath = join(root, LEDGER_REL);
  if (!existsSync(ledgerPath)) return perTaskFiles(root).length > 0 ? "stale" : "fresh";
  // A ledger written before its preamble carried `Run:` is judged by `Plan:` alone.
  const recordedRun = ledgerRun(ledgerPath);
  return ledgerPlan(ledgerPath) !== plan || (recordedRun !== null && recordedRun !== run) ? "stale" : "fresh";
}

// This cycle's lines: none of a stale slot's, and none of a ledger whose `Plan:` names another plan. The
// driver asks on every stream event, so a missing ledger is answered before the slot is judged, which
// would list every per-task file.
export function cycleEntries({ root, plan, run, ledgerPath = join(root, LEDGER_REL) }) {
  if (!plan || !existsSync(ledgerPath) || ledgerSlotState({ root, plan, run }) === "stale" || ledgerPlan(ledgerPath) !== plan) return [];
  return ledgerEntries(ledgerPath);
}

// The two readings of a committed task: a line after its commit leaves it in the first and moves the second.
export const committedTasks = (entries) => new Set(entries.filter((e) => e.event === "committed").map((e) => e.task));
export const latestEvents = (entries) => Object.fromEntries(entries.map((e) => [e.task, e.event]));
