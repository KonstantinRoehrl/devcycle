// The cycle's on-disk format: one version per cycle, an ordered migration list and the settle that
// runs it. references/resume.md owns what the `format:` row means; CONTRIBUTING.md owns when to bump
// it. scripts/resume-check.mjs's checkState stays pure and reports the verdict, and the two callers
// that may write -- its CLI and scripts/wave-setup.mjs -- settle here.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import platform from "../workflows/lib/platform.js";
import { atomicWrite } from "./atomic-write.mjs";
import { LockTimeoutError, withFileLock } from "./file-lock.mjs";
import { driverMayRun } from "./drive-result.mjs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { recordedValue } from "../src/core/pure/state-field.mjs";
import { LEDGER_FILE, STATE_FILE } from "../src/core/pure/devcycle-paths.mjs";
import { CLOSED_STAGE } from "./stage-entry.mjs";
import { LEDGER_LINE_RE, LEDGER_PLAN_RE, parseLedgerLine, rejectedOutcome } from "./task-ledger.mjs";
import { LEDGER_RUN_RE } from "./ledger-slot.mjs";
import { KNOB_RENAMES } from "./resolve-knobs.mjs";

export const CURRENT_FORMAT = 3;

const ANY_PLAN_HEADER = /^Plan:/m;
const BARE_PLAN_HEADER = /^Plan:[ \t]*([^`\s]+)[ \t]*$/m;
const EVENT_SHAPED = /^- \[/;

const eventLines = (text) => text.split("\n").filter((line) => parseLedgerLine(line));
const planOf = (state) => recordedValue(state, "plan");

// Format 0 covers every cycle written before the row existed, including ledgers whose `Plan:` header
// has no backticks or is missing. A script cannot prove a headerless ledger is this cycle's, and
// adopting a previous cycle's lines would skip real work, so that one case is the user's answer.
function migrateZeroToOne(files, { answer }) {
  const ledger = files[LEDGER_FILE];
  const plan = planOf(files[STATE_FILE]);
  if (ledger === null || plan === null) return { files, notes: [] };
  const bare = ledger.match(BARE_PLAN_HEADER);
  if (bare) {
    if (bare[1] !== plan) return { files, notes: [] };
    return { files: { ...files, [LEDGER_FILE]: ledger.replace(BARE_PLAN_HEADER, `Plan: \`${plan}\``) }, notes: [`${LEDGER_FILE}: its Plan: header now has the backticks the reader needs`] };
  }
  if (ANY_PLAN_HEADER.test(ledger)) return { files, notes: [] };
  const events = eventLines(ledger).length;
  if (events === 0) return { files, notes: [] };
  if (!answer) return { files, notes: [], question: `This cycle's ledger has ${events} events and doesn't say which plan it belongs to. Is it this cycle's?` };
  if (answer !== "yes") return { files, notes: [] };
  return { files: { ...files, [LEDGER_FILE]: `Plan: \`${plan}\`\n${ledger}` }, notes: [`${LEDGER_FILE}: gained a Plan: header naming ${plan}, as you confirmed`] };
}

// Format 1 wrote a reviewer's rejection without its blocking count, which now reads as no failure.
// The count was never recorded, and the release that wrote the line escalated on every rejection, so
// each gets a count of one. Only this cycle's own ledger is rewritten.
function migrateOneToTwo(files) {
  const ledger = files[LEDGER_FILE];
  if (ledger === null || ledger.match(LEDGER_PLAN_RE)?.[1] !== planOf(files[STATE_FILE])) return { files, notes: [] };
  let uncounted = 0;
  const lines = ledger.split("\n").map((line) => {
    const entry = parseLedgerLine(line);
    if (entry?.event !== "review-verdict" || entry.outcome !== "rejected") return line;
    uncounted++;
    return line.replace(" outcome=rejected ref=", ` outcome=${rejectedOutcome(1)} ref=`);
  });
  if (uncounted === 0) return { files, notes: [] };
  const what = `${uncounted} reviewer rejection${uncounted === 1 ? "" : "s"} recorded without a finding count`;
  return { files: { ...files, [LEDGER_FILE]: lines.join("\n") }, notes: [`${LEDGER_FILE}: ${what} now ${uncounted === 1 ? "counts" : "count"} as blocking, so a retried task can still move to a stronger model`] };
}

// Format 2 could leave a task mid-way through the mechanical sweep, which no longer exists: its last
// line, or the last before the user's answer, is one the sweep wrote. Such a task starts over as an
// ordinary one, so its lines stop being events and stay readable behind a prefix. A task the sweep
// already handed to a review or a commit keeps its lines, whose rows are the ordinary ones.
const SWEEP_OUTCOME = /\bsweep\b|\bapplied-none\b|\bdirty-targets\b/;
const RETIRED_LINE = "sweep removed, task starts over: ";

function migrateTwoToThree(files) {
  const ledger = files[LEDGER_FILE];
  if (ledger === null || ledger.match(LEDGER_PLAN_RE)?.[1] !== planOf(files[STATE_FILE])) return { files, notes: [] };
  const lastStep = new Map();
  for (const entry of eventLines(ledger).map(parseLedgerLine))
    if (entry.event !== "user-decision" || entry.outcome.startsWith("sweep dirty-targets")) lastStep.set(entry.task, entry);
  const restarted = new Set([...lastStep].filter(([task, { outcome }]) => /^\d+$/.test(task) && SWEEP_OUTCOME.test(outcome)).map(([task]) => task));
  if (restarted.size === 0) return { files, notes: [] };
  const lines = ledger.split("\n").map((line) => (restarted.has(parseLedgerLine(line)?.task) ? `${RETIRED_LINE}${line}` : line));
  const notes = [...restarted].map((task) => `${LEDGER_FILE}: task ${task} was part-way through the removed mechanical sweep and now runs as an ordinary task; its files may already hold some of the sweep's edits`);
  return { files: { ...files, [LEDGER_FILE]: lines.join("\n") }, notes };
}

// No gaps from 0, and never retired, so every older format always has a path. `renames` maps a
// retired stage name to its replacement: the settle rewrites the row, and validate check 29 reads it.
export const MIGRATIONS = [
  { from: 0, to: 1, renames: {}, migrate: migrateZeroToOne },
  { from: 1, to: 2, renames: {}, migrate: migrateOneToTwo },
  { from: 2, to: 3, renames: { sweep: "fast-path" }, migrate: migrateTwoToThree },
];

export function formatVerdict(text, current = CURRENT_FORMAT) {
  const raw = field(text, "format");
  if (raw === null) return { verdict: "older", from: 0 };
  if (!/^\d+$/.test(raw)) return { verdict: "unparseable", row: raw };
  const from = Number(raw);
  return { verdict: from === current ? "equal" : from < current ? "older" : "newer", from };
}

export function formatStopMessage(verdict, current = CURRENT_FORMAT) {
  if (verdict.verdict === "newer")
    return `This cycle's files are format ${verdict.from}, and the installed devcycle plugin only reads up to format ${current}. Run claude plugin update devcycle@devcycle, restart Claude Code, then run /devcycle:continue again.`;
  return `The state file's format row reads "${verdict.row}", which is not a number. Correct it by hand to the number the file was written under, or remove the row to re-run every migration step.`;
}

// A stage an older file may still name, because a step it has yet to run renames it.
export const isPendingRename = (stage, from, migrations = MIGRATIONS) =>
  migrations.some((step) => step.from >= from && Object.hasOwn(step.renames, stage));

export function stampFormat(text, n) {
  const row = `- format: ${n}`;
  if (/^- format:.*$/m.test(text)) return text.replace(/^- format:.*$/m, row);
  const [first, ...rest] = text.split("\n");
  return first.startsWith("# ") ? [first, row, ...rest].join("\n") : `${row}\n${text}`;
}

const readIfPresent = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);

// Whether the 2 to 3 step restarted this task. Its report is relayed once; the retired lines stay, so a
// later session reads the fact from them.
export const restartedFromSweep = (ledgerPath, task) => (readIfPresent(ledgerPath) ?? "").split("\n")
  .some((line) => line.startsWith(RETIRED_LINE) && parseLedgerLine(line.slice(RETIRED_LINE.length))?.task === task);

function applySteps(files, from, { migrations, current, answer }) {
  let next = files;
  const notes = [];
  for (let at = from; at < current; at++) {
    const step = migrations.find((m) => m.from === at);
    if (!step) throw new Error(`no migration step from format ${at}`);
    const result = step.migrate(next, { answer });
    if (result.question) return { question: result.question };
    next = result.files;
    notes.push(...result.notes);
    const stage = field(next[STATE_FILE], "stage");
    if (stage && Object.hasOwn(step.renames, stage)) {
      next = { ...next, [STATE_FILE]: next[STATE_FILE].replace(/^- stage:.*$/m, `- stage: ${step.renames[stage]}`) };
      notes.push(`${STATE_FILE}: stage ${stage} is now ${step.renames[stage]}`);
    }
  }
  return { files: next, notes };
}

// Where this run's originals go when the backup directory cannot hold them: it may hold an earlier
// run's files. Only this run wrote the directory (`kind` says why), and its name keeps the
// `format-backup-` prefix, which is what playbooks/finishing-the-cycle.md sweeps into the archive.
function setAsideOriginals(dir, from, names, originals, kind) {
  const aside = join(dir, `format-backup-${from}-${kind}-${Date.now().toString(36)}-${process.pid}`);
  mkdirSync(aside, { recursive: true });
  for (const name of names) writeFileSync(join(aside, name), originals[name]);
  return aside;
}

function migrateLocked(statePath, ledgerPath, { answer, migrations, current, write }) {
  const dir = dirname(statePath);
  const stateText = readFileSync(statePath, "utf8");
  const verdict = formatVerdict(stateText, current);
  // Another session migrated while this one waited for the lock. The caller read the cycle before that
  // wait, so it reads it again, as it does after a migration of its own.
  if (verdict.verdict === "equal") return { status: "migrated", report: [] };
  if (verdict.verdict !== "older") return { status: "none", report: [] };
  const originals = { [STATE_FILE]: stateText, [LEDGER_FILE]: readIfPresent(ledgerPath) };
  const applied = applySteps(originals, verdict.from, { migrations, current, answer });
  if (applied.question) return { status: "question", question: applied.question, report: [] };

  const changed = Object.keys(originals).filter((name) => applied.files[name] !== originals[name]);
  const rejected = originals[LEDGER_FILE] === null ? 0 : originals[LEDGER_FILE].split("\n").filter((line) => EVENT_SHAPED.test(line) && !parseLedgerLine(line)).length;
  const backupDir = join(dir, `format-backup-${verdict.from}`);
  const pathOf = (name) => (name === STATE_FILE ? statePath : ledgerPath);
  const rootOf = dirname(dir);
  const saved = [];
  const kept = [];
  for (const name of changed) {
    mkdirSync(backupDir, { recursive: true });
    const held = join(backupDir, name);
    // An existing copy is never overwritten: a re-run after a crash must not back up half-migrated
    // files. One that holds what this run read is that crash's backup, and serves as this run's.
    if (!existsSync(held)) {
      copyFileSync(pathOf(name), held);
      saved.push(name);
    } else if (readFileSync(held, "utf8") === originals[name]) saved.push(name);
    else kept.push(name);
  }
  // A copy that is not this run's cannot restore it, so this run's originals also go where only it wrote.
  const aside = kept.length ? setAsideOriginals(dir, verdict.from, kept, originals, "run") : null;
  const written = [];
  const put = (name, text) => { write(pathOf(name), text); written.push(name); };
  try {
    if (changed.includes(LEDGER_FILE)) put(LEDGER_FILE, applied.files[LEDGER_FILE]);
    // The row goes last: a crash before this write leaves an older row, and the next resume re-runs.
    put(STATE_FILE, stampFormat(applied.files[STATE_FILE], current));
  } catch (err) {
    // Put back from the originals this run read, never from the backup, which may be an earlier run's.
    // Only a completed write needs undoing; a file this run never wrote is not touched again.
    const unrestored = written.filter((name) => {
      try { write(pathOf(name), originals[name]); return false; } catch { return true; }
    });
    if (unrestored.length) {
      const where = unrestored.map((name) => platform.repoPath(rootOf, pathOf(name))).join(", ");
      const failure = `Migrating the cycle's files failed (${err.message}), and ${where} could not be put back.`;
      try {
        const restore = setAsideOriginals(dir, verdict.from, unrestored, originals, "restore");
        return { status: "failed", report: [], detail: `${failure} The copies from before the migration are in ${platform.repoPath(rootOf, restore)}/: copy ${unrestored.join(" and ")} from there back into .devcycle/, then run /devcycle:continue again.` };
      } catch (saveErr) {
        return { status: "failed", report: [], detail: `${failure} A copy from before the migration could not be saved either (${saveErr.message}). Check ${where} by hand before running /devcycle:continue again.` };
      }
    }
    return { status: "failed", report: [], detail: `The cycle's files were not migrated and are as they were: ${err.message}` };
  }
  const report = [
    ...applied.notes,
    ...(rejected ? [`${LEDGER_FILE}: ${rejected} event-shaped line${rejected === 1 ? "" : "s"} can't be read and stay ignored, as before`] : []),
    ...(saved.length ? [`originals of ${saved.join(" and ")} are in ${platform.repoPath(rootOf, backupDir)}/`] : []),
    ...(kept.length ? [`${platform.repoPath(rootOf, backupDir)}/ already held ${kept.join(" and ")} from an earlier run, and they were kept as they were`,
      `originals of ${kept.join(" and ")} are in ${platform.repoPath(rootOf, aside)}/`] : []),
  ];
  return { status: "migrated", report };
}

const DRIVER_LIVE_REPORT = "A driver is running on this cycle, so its files in the older format were left as they are. The driver's next session or the next /devcycle:continue after it ends migrates them.";

// The one writer of a cycle's format. `checked` is scripts/resume-check.mjs's checkState result: the
// ownership and stale checks run there first, so a foreign or leftover file is never migrated or
// backed up here. Beside a driver of this cycle that may be running nothing migrates (scripts/drive-result.mjs's
// driverMayRun, which agrees with what an attach requires): state writers take no lock, so the lock below
// could not keep them out. `driven` names a session that driver started, which passed the token and
// version checks before getting here. A "migrated" result with an empty report is another session's
// migration, found under the lock: either way the caller reads the cycle again.
export function settleFormat(statePath, {
  checked, answer = null, driven = false, migrations = MIGRATIONS, current = CURRENT_FORMAT, write = atomicWrite, lockTimeoutMs = 5000,
} = {}) {
  if (!checked?.ok || checked.stage === CLOSED_STAGE || checked.format?.verdict !== "older") return { status: "none", report: [] };
  const dir = dirname(statePath);
  if (!driven && driverMayRun(dirname(dir), statePath)) return { status: "driver-live", report: [DRIVER_LIVE_REPORT] };
  const ledgerPath = join(dir, LEDGER_FILE);
  try {
    return withFileLock(statePath, () => withFileLock(ledgerPath, () => migrateLocked(statePath, ledgerPath, { answer, migrations, current, write }),
      { timeoutMs: lockTimeoutMs }), { timeoutMs: lockTimeoutMs });
  } catch (err) {
    if (err instanceof LockTimeoutError) return { status: "locked", report: [], detail: "Another session is migrating this cycle's files. Wait for it to finish, then run /devcycle:continue again." };
    return { status: "failed", report: [], detail: `The cycle's files were not migrated and are as they were: ${err.message}` };
  }
}

export const liveLedgerPatterns = () => ({ eventLine: LEDGER_LINE_RE.source, planHeader: LEDGER_PLAN_RE.source, runHeader: LEDGER_RUN_RE.source });

const CONTRACT_PATH = "tests/fixtures/cycle-format-contract.json";
const BUMP = "this needs a format bump: raise CURRENT_FORMAT in scripts/cycle-format.mjs, add a migration step, then refresh";

// Validate check 29. What it leaves out, deliberately, is in CONTRIBUTING.md: the plan's Dispatch Map,
// per-task files and the stop record have tolerant readers or live for one task.
export function contractErrors(live, contract, { current = CURRENT_FORMAT, migrations = MIGRATIONS, knobRenames = KNOB_RENAMES } = {}) {
  if (contract.format !== current)
    return [`${CONTRACT_PATH} records format ${contract.format}, and scripts/cycle-format.mjs is at format ${current}: refresh the fixture in the same change`];
  const errors = [];
  const gone = (from, to) => from.filter((name) => !to.includes(name));
  const renamedStages = new Set(migrations.flatMap((step) => Object.keys(step.renames ?? {})));
  const retired = new Set(contract.retiredKnobs ?? []);
  for (const [what, name] of [...gone(live.stages, contract.stages).map((n) => ["stage", n]), ...gone(live.knobs, contract.knobs).map((n) => ["knob", n]), ...gone(live.stateRows, contract.stateRows).map((n) => ["state row", n])])
    errors.push(`${what} "${name}" is new: record it in ${CONTRACT_PATH} in the same change`);
  for (const stage of gone(contract.stages, live.stages))
    if (!renamedStages.has(stage)) errors.push(`stage "${stage}" was removed or renamed with no migration step declaring it under renames: a live cycle at that stage would read as abandoned`);
  for (const knob of gone(contract.knobs, live.knobs))
    if (!Object.hasOwn(knobRenames, knob) && !retired.has(knob)) errors.push(`knob "${knob}" was removed or renamed: add it to KNOB_RENAMES in scripts/resolve-knobs.mjs, or declare it under retiredKnobs in ${CONTRACT_PATH}`);
  for (const row of gone(contract.stateRows, live.stateRows))
    errors.push(`state row "${row}" was removed or renamed; ${BUMP} ${CONTRACT_PATH}`);
  for (const key of Object.keys(contract.ledger))
    if (live.ledger[key] !== contract.ledger[key]) errors.push(`the ledger pattern ${key} changed; ${BUMP} ${CONTRACT_PATH}`);
  return errors;
}
