// The shared core of the execution stage's task scripts (references/ledger.md § Task scripts):
// keyed, locked ledger appends, once-only and write-if-changed run-record rows, the session's depth
// reading, and the CLI contract every task script prints through. A ledger line or once-only row that
// already exists is not appended again, so a crash re-run is harmless while the next round or retry
// — a new key — still appends. A write-if-changed row is compared with the newest row of its key only.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { spawnSync } from "node:child_process";
import { withFileLock } from "./file-lock.mjs";
import { eachRecord } from "../src/core/jsonl.mjs";
import { now } from "./stamp.mjs";
import { parseFlags, requireCount } from "./cli-flags.mjs";
import { recordPath, subSchemaFor, validate, validateCulprit, writeLine } from "./run-record.mjs";
import { resolveReset } from "./depth-probe.mjs";
import { gateCommand, planTaskFacts, taskFileMap, taskUntrackedOutput } from "./task-files.mjs";
import { RUN_ID } from "../src/core/pure/run-id.mjs";

const SCHEMA_PATH = new URL("../tests/fixtures/run-record.schema.json", import.meta.url);
export const LEDGER_LINE_RE = /^- \[([^\]]+)\] task=(\S+) event=(\S+) outcome=(.*?) ref=(\S+)(?: key=(\S+))?$/;

export class UsageError extends Error {}

// A `--help` on a task script: answered with its flag names instead of running the call.
export class HelpRequest extends Error {
  constructor(required, optional) {
    super("help requested");
    this.usage = { required, optional };
  }
}

export const usageLine = (name, { required, optional }) =>
  `usage: ${name}.mjs ${[...required, ...optional.map((flag) => `[${flag}]`)].join(" ")}`;

export function ledgerKey({ task, event, round = 0, retry = 0 }) {
  return `${task}/${event}/${round}/${retry}`;
}

export function parseLedgerLine(line) {
  const m = LEDGER_LINE_RE.exec(line);
  if (!m) return null;
  const [, stamp, task, event, outcome, ref, key = null] = m;
  return { stamp, task, event, outcome, ref, key };
}

const ledgerText = (ledgerPath) => (existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8") : "");
const parseLedger = (text) => text.split("\n").map(parseLedgerLine).filter(Boolean);
export const ledgerEntries = (ledgerPath) => parseLedger(ledgerText(ledgerPath));
export const taskEntries = (ledgerPath, task) => ledgerEntries(ledgerPath).filter((e) => e.task === task);

// A ledger's `Plan:` preamble names the plan its lines belong to (references/resume.md § The state
// file); one naming another plan is a previous cycle's slot.
export const LEDGER_PLAN_RE = /^Plan:\s*`([^`]+)`/m;

export function ledgerPlan(ledgerPath) {
  return ledgerText(ledgerPath).match(LEDGER_PLAN_RE)?.[1] ?? null;
}

// The text of the plan the ledger names, or null when it names none or the file is absent.
export function ledgerPlanText(ledgerPath) {
  const plan = ledgerPlan(ledgerPath);
  if (!plan) return null;
  // The preamble's path is relative to the checkout whose .devcycle/ holds the ledger.
  const planPath = isAbsolute(plan) ? plan : join(dirname(dirname(ledgerPath)), plan);
  return existsSync(planPath) ? readFileSync(planPath, "utf8") : null;
}

// That text for a plan task: null too for an id that is no plan task number (`fast`).
const taskPlanText = (ledgerPath, task) => (/^\d+$/.test(task) ? ledgerPlanText(ledgerPath) : null);

// A task's gate command through the ledger's plan, or null when there is none to resolve.
export function taskGate(ledgerPath, task) {
  const text = taskPlanText(ledgerPath, task);
  return text === null ? null : gateCommand(text, Number(task));
}

// A task's **Files:** set through the ledger's plan, or null when there is no plan to read or the
// task declares none.
export function taskFiles(ledgerPath, task) {
  const text = taskPlanText(ledgerPath, task);
  return text === null ? null : (taskFileMap(text).get(Number(task)) ?? null);
}

// A task's routing facts through the ledger's plan, or null when there is no plan to read or it has
// no such task.
export function taskFacts(ledgerPath, task) {
  const text = taskPlanText(ledgerPath, task);
  return text === null ? null : planTaskFacts(text, task);
}

// The untracked output a task declares through the ledger's plan, or null.
export function taskOutput(ledgerPath, task) {
  const text = taskPlanText(ledgerPath, task);
  return text === null ? null : taskUntrackedOutput(text, task);
}

export const MISSING_FINDINGS = "rejected (missing findings file)";
const UNPARSEABLE_FINDINGS = "rejected (unparseable findings file: ";

// A findings file that exists but yields no usable verdict. `reason` is one of task-verdict.mjs's
// fixed parse reasons, none of which holds the ledger grammar's ` ref=` separator.
export const unparseableFindings = (reason) => `${UNPARSEABLE_FINDINGS}${reason})`;

// A review-verdict outcome that carries no verdict — the findings file absent or unparseable: the
// round stays open, its reviewer is dispatched again, and both kinds spend one retry cap.
export const isNoVerdict = (outcome) => outcome.startsWith(MISSING_FINDINGS) || outcome.startsWith(UNPARSEABLE_FINDINGS);

export const noVerdictReason = (outcome) =>
  outcome.startsWith(UNPARSEABLE_FINDINGS) ? outcome.slice(UNPARSEABLE_FINDINGS.length, -1) : "absent file";

const BLOCKING_OUTCOME_RE = /^rejected \(blocking (\d+)\)$/;
// A reviewer's needs-changes verdict, with its count of blocking findings.
export function rejectedOutcome(blocking) {
  return `rejected (blocking ${blocking})`;
}
// That count read back, or null for any other outcome.
export function rejectedBlocking(outcome) {
  const m = BLOCKING_OUTCOME_RE.exec(outcome);
  return m ? Number(m[1]) : null;
}

// How a red gate's line opens: task-commit.mjs writes it, verifiedFailures reads it.
export const GATE_RED_OPENING = "rejected (green gate:";

// The event for a gate run that is not a verdict, and the outcomes it carries: a red on base that
// held the commit, a red that went green on a rerun, and a gate narrowed to a decided command.
export const GATE_EVENT = "gate";
export const GATE_RETRIED_OUTCOME = "retried (red, then green)";
const HELD_OPENING = "held (environmental: red on base, exit ";
export const gateHeldOutcome = (status) => `${HELD_OPENING}${status})`;
// The exit status a gateHeldOutcome text carries, else null.
export function heldStatus(outcome) {
  if (!outcome.startsWith(HELD_OPENING)) return null;
  const m = /^(\d+)\)$/.exec(outcome.slice(HELD_OPENING.length));
  return m ? Number(m[1]) : null;
}
export const gateNarrowedOutcome = (planCmd) => `narrowed (plan gate: ${planCmd})`;

// A task's own test run that came back red, journalled as a `gate` line.
const OWN_TESTS_RED_OPENING = "red (own tests: ";
export const ownTestsRed = (status) => `${OWN_TESTS_RED_OPENING}exit ${status})`;
export const OWN_TESTS_IDLE = `${OWN_TESTS_RED_OPENING}no test ran)`;
// How many of a task's lines, in file order, are such a red since the user last decided on the task.
export function ownTestReds(entries) {
  const since = entries.findLastIndex((e) => e.event === "user-decision") + 1;
  return entries.slice(since).filter((e) => e.event === GATE_EVENT && e.outcome.startsWith(OWN_TESTS_RED_OPENING)).length;
}

// The `committed` outcome of a task whose only output git ignores; its ref is that path.
export const UNTRACKED_OUTCOME = "no commit (untracked output)";

// A review-verdict outcome that rejects: the reviewer's or the green gate's, never a findings file
// with no verdict.
export const isRejection = (outcome) => outcome.startsWith("rejected") && !isNoVerdict(outcome);

// What the rejections of one review round share, so that they count once however often its findings
// file is read and whether or not its gate then runs red. Null for a line naming no round (keyless,
// or a red gate before any review), which counts on its own.
export const rejectedRound = (task, round) => (Number(round) > 0 ? `${task}/${Number(round)}` : null);

// The first line of each distinct rejection among the `review-verdict` lines whose outcome `counts`.
export function distinctRejections(entries, counts = isRejection) {
  const first = new Map();
  for (const e of entries) {
    if (e.event !== "review-verdict" || !counts(e.outcome)) continue;
    const id = rejectedRound(e.task, e.key?.split("/")[2]) ?? e;
    if (!first.has(id)) first.set(id, e);
  }
  return [...first.values()];
}

const climbs = (outcome) => rejectedBlocking(outcome) > 0 || outcome.startsWith(GATE_RED_OPENING);

// The failures the escalation ladder climbs on: rejections with a blocking review finding or a red
// green gate (a red its parent shares is a `gate` line, never a rejection).
export const verifiedFailures = (entries) => distinctRejections(entries, climbs).length;

// The round a task's next reviewer dispatch takes, from its ledger lines in file order. A verdict —
// the reviewer's, or the green gate's after an accept — closes its round, so the review after it is
// the next round, on a findings path no earlier reviewer wrote; a no-verdict line closes
// nothing, nor does a reset line, and the same round is dispatched again. A line written before
// keys existed reads its round from its `round <n>` outcome.
export function nextReviewRound(entries) {
  let round = 0;
  let open = false;
  for (const e of entries) {
    if (e.event === "review-round") {
      round = Number(e.key?.split("/")[2] ?? e.outcome.match(/^round (\d+)/)?.[1] ?? round + 1);
      open = true;
    } else if (e.event === "review-verdict" && !isNoVerdict(e.outcome) && !e.outcome.startsWith(RESET_OUTCOME)) open = false;
  }
  return open ? round : round + 1;
}

// The retry index a key carries, or — for a line written before keys existed — its position among
// the task's lines for that event, so an upgraded run still counts its earlier dispatches.
const retryOf = (entry, ordinal) => (entry.key ? Number(entry.key.split("/")[3]) : ordinal);

function retryAfter(entries, event) {
  const lines = entries.filter((e) => e.event === event);
  return lines.length ? Math.max(...lines.map(retryOf)) + 1 : 0;
}

export const nextRetry = (ledgerPath, task, event) => retryAfter(taskEntries(ledgerPath, task), event);

// `match` is an outcome prefix, or a predicate over the outcome (isNoVerdict for the shared cap).
export function retryCount(ledgerPath, task, match) {
  const hit = typeof match === "function" ? match : (outcome) => outcome.startsWith(match);
  return ledgerEntries(ledgerPath).filter((e) => e.task === task && hit(e.outcome)).length;
}

// The word a context reset's ledger outcome opens with: no script writes one any more, but a ledger
// written before the hand-over protocol was removed still carries it on dispatch and report lines.
export const RESET_OUTCOME = "reset";
const RESET_PREFIX_RE = new RegExp(`^${RESET_OUTCOME} \\d+ of \\d+: `);
// A dispatch line's routing audit, read back past the reset an older re-dispatch opened its outcome with.
export const routingAudit = (outcome) => outcome.replace(RESET_PREFIX_RE, "");

// The newest keyed line of a task for one event, with its round and retry read back out of the key.
export function latestKeyed(ledgerPath, task, event, { round } = {}) {
  const keyed = ledgerEntries(ledgerPath)
    .filter((e) => e.task === task && e.event === event && e.key)
    .map((e) => {
      const [, , r, k] = e.key.split("/");
      return { ...e, round: Number(r), retry: Number(k) };
    })
    .filter((e) => round === undefined || e.round === round);
  return keyed.at(-1) ?? null;
}

// With `recorded`, for a line its key cannot tell apart from one already written: it is asked about the
// task's entries, and the line it lets through takes the next free retry, all under the ledger's lock.
export function appendLedgerLine(ledgerPath, { task, event, outcome, ref = "none", round = 0, retry = 0 }, { recorded } = {}) {
  if (/[\n\r]/.test(outcome) || !/^\S+$/.test(ref))
    throw new Error(`task-ledger: outcome must be one line and ref one token (task ${task}, event ${event})`);
  if (!existsSync(ledgerPath))
    throw new Error(`task-ledger: no ledger at ${ledgerPath} — the execution stage creates it with its preamble first`);
  return withFileLock(ledgerPath, () => {
    const text = readFileSync(ledgerPath, "utf8");
    let free = retry;
    if (recorded) {
      const entries = parseLedger(text).filter((e) => e.task === task);
      if (recorded(entries)) return { appended: false };
      free = retryAfter(entries, event);
    }
    const key = ledgerKey({ task, event, round, retry: free });
    const existing = text.split("\n").find((l) => parseLedgerLine(l)?.key === key);
    if (existing) return { appended: false, line: existing };
    const line = `- [${now()}] task=${task} event=${event} outcome=${outcome} ref=${ref} key=${key}`;
    appendFileSync(ledgerPath, (text === "" || text.endsWith("\n") ? "" : "\n") + line + "\n");
    return { appended: true, line };
  });
}

const recordRows = (path) => {
  const rows = [];
  eachRecord(path, (row) => { rows.push(row); });
  return rows;
};

// Appends the validated row unless `recorded` says the record's rows already hold it, both under the
// record's lock.
function appendRunRecord({ toplevel, run, kind, fields }, recorded) {
  const sub = subSchemaFor(JSON.parse(readFileSync(SCHEMA_PATH, "utf8")), kind);
  if (!sub) throw new Error(`task-ledger: unknown run-record kind "${kind}"`);
  const row = { kind, runId: run, ...fields };
  if (sub.required?.includes("ts") && row.ts === undefined) row.ts = now();
  const errors = [...validate(row, sub), ...validateCulprit(row.culprit)];
  if (errors.length) throw new Error(`task-ledger: ${kind} row rejected — ${errors.join("; ")}`);
  const path = recordPath(toplevel, run);
  mkdirSync(dirname(path), { recursive: true });
  return withFileLock(path, () => {
    if (recorded(recordRows(path), row)) return { appended: false };
    writeLine(toplevel, run, row);
    return { appended: true };
  });
}

const sharesKeys = (row, matchKeys) => (r) => r.kind === row.kind && matchKeys.every((k) => r[k] === row[k]);

export function appendRunRecordOnce({ matchKeys, ...call }) {
  return appendRunRecord(call, (rows, row) => rows.some(sharesKeys(row, matchKeys)));
}

// Appends unless the newest row with the same `matchKeys` already says the same, `ts` aside.
export function appendRunRecordIfChanged({ matchKeys, ...call }) {
  return appendRunRecord(call, (rows, row) => {
    const newest = rows.findLast(sharesKeys(row, matchKeys));
    // Compared as it would be read back: an undefined field is not written.
    return newest !== undefined && isDeepStrictEqual({ ...newest, ts: null }, JSON.parse(JSON.stringify({ ...row, ts: null })));
  });
}

// Priced as execution: task scripts and wave-setup run only inside execution waves, and a reset between
// waves lands back in execution.
export function depthReading(env = process.env, cwd = process.cwd()) {
  try {
    const r = resolveReset(env, cwd, { stage: "execution" });
    return { band: r.band, tokens: r.depth, reset: r.reset };
  } catch (err) {
    return { band: "unknown", tokens: null, reset: { action: "unknown", rule: "unknown" }, reason: err.message };
  }
}

// The checkout the cycle runs in — where `.devcycle/` lives. The run record keys on gitToplevel
// instead, which canonicalises a linked worktree to its main checkout.
export function workTreeRoot(cwd = process.cwd()) {
  const top = spawnSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (top.status !== 0) throw new Error(`not a git repository: ${cwd}`);
  return top.stdout.trim();
}

// Flags per the task-script contract: parseFlags' refusals and missing required flags are usage
// errors (exit 2), never environment errors; every missing flag is named at once.
export function taskFlags(argv, known, required) {
  if (argv.includes("--help")) throw new HelpRequest([...required], Object.keys(known).filter((name) => !required.includes(name)));
  let flags;
  try {
    ({ flags } = parseFlags(argv, known));
  } catch (err) {
    throw new UsageError(err.message);
  }
  const missing = required.filter((name) => flags[name] === undefined || String(flags[name]).trim() === "");
  if (missing.length) throw new UsageError(`${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} required`);
  return flags;
}

// A whole-number flag at or above `min`, undefined when absent; a bad value is a usage error.
export function countFlag(flags, name, min) {
  try {
    return requireCount(flags, name, { min });
  } catch (err) {
    throw new UsageError(err.message);
  }
}

const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function checkTaskId(task) {
  if (!TASK_ID_RE.test(task ?? "")) throw new UsageError(`--task must be a plan task id, got "${task}"`);
}

export function checkIds({ run, task }) {
  if (!RUN_ID.test(run)) throw new UsageError(`--run must be a 16-hex run id, got "${run}"`);
  checkTaskId(task);
}

// The task-script CLI contract: exactly one JSON object on stdout; exit 0 for every normal outcome,
// 2 for a usage error, 3 for an environment error (no repo, no ledger, an unwritable file); `--help`
// prints the usage object, exit 0.
export function runTaskScript(name, body) {
  let result;
  try {
    result = { ok: true, appended: [], ...body() };
  } catch (err) {
    if (err instanceof HelpRequest) result = { ok: true, action: "usage", ...err.usage };
    else {
      const usage = err instanceof UsageError;
      process.exitCode = usage ? 2 : 3;
      result = { ok: false, action: usage ? "usage-error" : "environment-error", error: `${name}: ${err.message}`, appended: [] };
    }
  }
  const depth = depthReading();
  process.stdout.write(JSON.stringify({ ...result, depthBand: depth.band, depthReset: { action: depth.reset.action, rule: depth.reset.rule } }) + "\n");
}
