// What each review stage leaves on disk, read back as `findings` run-record rows: counts per severity
// and outcome, never a finding's text (references/ledger.md § The findings row). A pass that cannot be
// read is a gap, written with no counts: empty counts read as a pass that found nothing.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { roundFindingsPath } from "./dispatch-paths.mjs";
import { gitToplevel } from "../src/core/git-identity.mjs";
import { eachRecord } from "../src/core/jsonl.mjs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { failedItems, itemDecisions, malformedLines, reportItems, resultsPathFor } from "./on-device-routing.mjs";
import { runRows } from "../src/core/run-store.mjs";
import { LEDGER_REL } from "../src/core/pure/devcycle-paths.mjs";
import { SEVERITIES } from "../src/core/pure/severities.mjs";
import { ledgerEntries } from "../src/core/ledger.mjs";
import { readStage, stageLogPath } from "./stage-log.mjs";
import { GATE_EVENT, appendRunRecordIfChanged, rejectedBlocking } from "./task-ledger.mjs";
import { findingSeverities, parseVerdict } from "./task-verdict.mjs";
import { FINDINGS_FILE, REFUTATION_FILE } from "../src/core/result-store.mjs";
import { readJsonObject } from "../src/core/json-file.mjs";

// references/findings.md § Severity: what ranks above medium blocks.
const blocks = (severity) => SEVERITIES.indexOf(severity) < SEVERITIES.indexOf("medium");
const readIfThere = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
// What makes two rows the same pass.
const PASS_KEYS = ["caughtAt", "task", "round", "pass"];
const notDerived = (row) => ({
  ...Object.fromEntries(PASS_KEYS.filter((key) => row[key] !== undefined).map((key) => [key, row[key]])),
  counts: null,
});

export function countFindings(findings) {
  const counts = {};
  for (const { severity, outcome } of findings) counts[`${severity}-${outcome}`] = (counts[`${severity}-${outcome}`] ?? 0) + 1;
  return counts;
}

// One task's review rounds. A blocking finding is fixed once a later round accepts, and deferred in
// the round a close carried over; every other finding is one nobody confirmed or fixed.
function reviewPasses(root, task, rounds, carriedRound) {
  const rows = [];
  const gaps = [];
  for (const { round, file } of rounds) {
    const text = readIfThere(resolve(root, file));
    if (text === null) {
      gaps.push(`task ${task} round ${round}: no ${file}`);
      rows.push(notDerived({ caughtAt: "task-review", task, round }));
      continue;
    }
    const later = rounds.some((other) => other.round > round && other.accepted);
    const outcomeOf = (severity) => {
      if (!blocks(severity)) return "unverified";
      if (round === carriedRound) return "deferred";
      return later ? "fixed" : "unverified";
    };
    const findings = findingSeverities(text).map((severity) => ({ severity, outcome: outcomeOf(severity) }));
    rows.push({ caughtAt: "task-review", task, round, counts: countFindings(findings) });
  }
  return { rows, gaps };
}

export function taskReviewRows(root, ledgerPath) {
  const tasks = new Map();
  for (const { task, event, outcome, ref, key } of ledgerEntries(ledgerPath)) {
    // The green gate writes `review-verdict` lines too, as does a round with no usable verdict.
    const reviewed = outcome === "accepted" || outcome === "rejected" || rejectedBlocking(outcome) !== null;
    if (event !== "review-verdict" || !key || !reviewed) continue;
    const round = Number(key.split("/")[2]);
    if (!tasks.has(task)) tasks.set(task, new Map());
    tasks.get(task).set(round, { round, file: ref, accepted: outcome === "accepted" });
  }
  const passes = [...tasks].map(([task, rounds]) => reviewPasses(root, task, [...rounds.values()]));
  return { rows: passes.flatMap((p) => p.rows), gaps: passes.flatMap((p) => p.gaps) };
}

export function fastPathRows(root, { rounds, status, lensReview }) {
  // The lens review writes no fast-round findings file.
  if (lensReview) return { rows: [notDerived({ caughtAt: "task-review", task: "fast", round: rounds })], gaps: ["the full lens review of a fast path"] };
  const reviewed = Array.from({ length: rounds }, (_, i) => {
    const file = roundFindingsPath("fast", i + 1);
    const text = readIfThere(join(root, file));
    return { round: i + 1, file, accepted: text !== null && parseVerdict(text).verdict === "accept" };
  });
  return reviewPasses(root, "fast", reviewed, status === "exhausted-with-residue" ? rounds : null);
}

// A round's judged findings, or null. A round that found nothing may have no refutation file.
function roundResult(dir) {
  const judged = readJsonObject(join(dir, REFUTATION_FILE));
  if (Array.isArray(judged?.findings)) return judged.findings.every((f) => Array.isArray(f?.refs)) ? judged : null;
  const merged = readJsonObject(join(dir, FINDINGS_FILE));
  return merged?.findings?.length === 0 ? merged : null;
}

// The entries whose claims a finding holds; of two with the same claim, only the newest.
function heldBy(entries, claims) {
  const covered = new Set();
  return [...entries].reverse().filter((entry) => {
    const held = entry.claims.every((claim) => claims.includes(claim)) && entry.claims.some((claim) => !covered.has(claim));
    if (held) for (const claim of entry.claims) covered.add(claim);
    return held;
  });
}

// One round's findings against those of earlier rounds. A `previous#<n>` one (scripts/lens-results.mjs
// carries it so) settles every entry it holds, as does one repeating an entry a red gate reopened, which
// can come back under another key; any other is raised here. Returns the entries of each finding, in the
// round's order.
function trackRound(tracked, findings, { round, unloggedFix }) {
  const earlier = [...tracked];
  return findings.map((f) => {
    const claims = f.claims ?? [f.claim];
    const verified = f.outcome === "verified";
    const refuted = f.outcome === "refuted";
    const carried = f.refs.some((ref) => ref.startsWith("previous#"));
    const entries = heldBy(carried ? earlier : earlier.filter((e) => e.reopened), claims);
    if (!carried && !entries.length) {
      const entry = { round, severity: f.severity, claims, confirmed: verified, state: refuted ? "refuted" : null };
      tracked.push(entry);
      return [entry];
    }
    for (const entry of entries) {
      if (refuted) entry.state = entry.state === "fixed" || unloggedFix ? "fixed" : "refuted";
      else {
        entry.state = null;
        entry.confirmed ||= verified;
      }
    }
    return entries;
  });
}

// The committed fixes the stage log holds, each with the places it covers in its round's findings. A
// `fix-<round>-gate-<k>` line repairs a gate and covers none.
const loggedFixes = (steps) =>
  steps.flatMap(({ key, data }) => {
    const m = /^fix-(\d+)-(\d+)$/.exec(key);
    return m ? [{ round: Number(m[1]), places: data?.findings ?? [Number(m[2])] }] : [];
  });

// The findings a red gate reopened, by the ledger line playbooks/reviewing-the-branch.md § Findings loop writes.
const reopenedLines = (ledgerPath) =>
  ledgerEntries(ledgerPath).flatMap(({ task, event, outcome }) => {
    const m = task === "branch" && event === GATE_EVENT ? /^round (\d+) reopened (.+)$/.exec(outcome) : null;
    return m ? [{ round: Number(m[1]), refs: m[2].split(",").map((ref) => ref.trim()) }] : [];
  });

export function branchReviewRows(root, { run, ledgerPath }) {
  const steps = readStage(join(root, ".devcycle"), { run, stage: "branch-review" });
  const rounds = steps
    .flatMap(({ key, ref }) => {
      const m = /^refutation-(\d+)$/.exec(key);
      return m ? [{ round: Number(m[1]), ref }] : [];
    })
    .sort((a, b) => a.round - b.round);
  const fixes = loggedFixes(steps);
  const reopened = reopenedLines(ledgerPath);
  const tracked = [];
  const read = new Set();
  const gaps = [];
  let previous = null;
  // A reopened line of one round names its findings as the next round's re-review does.
  const reopen = (round, byRef) => {
    for (const ref of reopened.filter((line) => line.round === round).flatMap((line) => line.refs))
      for (const entry of byRef.get(ref) ?? []) Object.assign(entry, { state: null, reopened: true });
  };
  for (const { round, ref } of rounds) {
    const result = roundResult(resolve(root, ref));
    if (result) read.add(round);
    else gaps.push(`branch review round ${round}: no readable result in ${ref}`);
    const findings = result?.findings ?? [];
    const holdsCommit = Boolean(result?.reviewed) && result.reviewed.base !== result.reviewed.branch;
    const unloggedFix = previous !== null && holdsCommit && !fixes.some((fix) => fix.round === previous.round);
    const entriesOf = trackRound(tracked, findings, { round, unloggedFix });
    const byRef = new Map(findings.flatMap((f, i) => f.refs.map((name) => [name, entriesOf[i]])));
    if (previous) reopen(previous.round, byRef);
    for (const place of fixes.filter((fix) => fix.round === round).flatMap((fix) => fix.places))
      for (const entry of entriesOf[place - 1] ?? []) entry.state = "fixed";
    previous = { round, byRef };
  }
  if (previous) reopen(previous.round, previous.byRef);
  const countsOf = (round) => countFindings(tracked.filter((e) => e.round === round)
    .map(({ severity, state, confirmed }) => ({ severity, outcome: state ?? (confirmed ? "deferred" : "unverified") })));
  const rows = rounds.map(({ round }) =>
    (read.has(round) ? { caughtAt: "branch-review", round, counts: countsOf(round) } : notDerived({ caughtAt: "branch-review", round })));
  return { rows, gaps };
}

// The report line each item got on its first walk: a re-walk rewrites the report, and the log's newest
// line per key, but not these.
function firstWalkLines(root, run) {
  const lines = new Map();
  eachRecord(stageLogPath(join(root, ".devcycle"), run), (record) => {
    if (record?.stage !== "on-device" || record.data?.round !== 0) return;
    if (record.key === "batch-answer") {
      for (const [n, line] of Object.entries(record.data.lines ?? {})) lines.set(Number(n), line);
      return;
    }
    const n = /^item-(\d+)$/.exec(record.key)?.[1];
    if (n) lines.set(Number(n), record.data.line);
  });
  return lines;
}

// A cycle has one on-device pass.
const ON_DEVICE_PASS = { caughtAt: "on-device", round: 1 };

export function onDeviceRows(root, { run, ledgerPath, checklist, stageOutcome }) {
  if (!checklist || /^none\b/.test(checklist) || stageOutcome === "skipped") return { rows: [], gaps: [] };
  const results = resultsPathFor(checklist);
  const text = readIfThere(join(root, results));
  const unread = (gaps) => ({ rows: [notDerived(ON_DEVICE_PASS)], gaps });
  if (text === null) return unread([`on-device: no ${results}`]);

  const firstWalk = [...firstWalkLines(root, run).values()];
  const unreadable = [[results, text], ["the first walk of the stage log", firstWalk.join("\n")]]
    .filter(([, lines]) => malformedLines(lines).length)
    .map(([where]) => `on-device: a FAILED line in ${where} cannot be read as an item`);
  const failures = new Map(failedItems(text).map((item) => [item.n, item]));
  for (const line of firstWalk)
    for (const item of failedItems(line)) failures.set(item.n, item);
  const unranked = [...failures.values()]
    .filter((item) => !SEVERITIES.includes(item.severity))
    .map((item) => `on-device: item #${item.n} failed with no known severity`);
  const gaps = [...unreadable, ...unranked];
  if (gaps.length) return unread(gaps);

  const reported = new Map(reportItems(text).map((item) => [item.n, item.verdict]));
  const decisions = itemDecisions(ledgerEntries(ledgerPath).filter((e) => e.ref === results));
  const findings = [...failures.values()].map(({ n, severity }) => {
    const decision = decisions.get(n)?.decision;
    const leftOpen = reported.get(n) === "waived" || decision === "waive" || decision === "accept";
    const outcome = reported.get(n) === "passed" ? "fixed" : leftOpen ? "deferred" : "unverified";
    return { severity, outcome };
  });
  const unobserved = [...reported.values()].filter((verdict) => verdict === "unverified").length;
  return { rows: [{ ...ON_DEVICE_PASS, unobserved, counts: countFindings(findings) }], gaps: [] };
}

const notice = (what) => `findings not recorded: ${what.replace(/\s*[\r\n]+\s*/g, " ")}`;

// Appends each pass that changed, and returns a notice for each gap and each row that failed.
function appendPasses(root, run, { rows, gaps }) {
  let toplevel;
  const append = (fields) => {
    toplevel ??= gitToplevel(root);
    appendRunRecordIfChanged({ toplevel, run, kind: "findings", fields, matchKeys: PASS_KEYS });
  };
  const failed = rows.flatMap((fields) => {
    try {
      append(fields);
      return [];
    } catch (err) {
      // A row the record refuses must not leave an older one standing as this pass's result.
      try {
        append(notDerived(fields));
      } catch {
        // The notice below names the pass.
      }
      const task = fields.task ? ` task ${fields.task}` : "";
      return [notice(`${fields.caughtAt}${task} round ${fields.round}: ${err.message}`)];
    }
  });
  return [...gaps.map(notice), ...failed];
}

// After a catch point could not be read at all, every pass recorded for it earlier is stale.
const staleRows = (root, run, caughtAt) =>
  runRows(root, run).filter((row) => row.kind === "findings" && row.caughtAt === caughtAt).map(notDerived);

const STAGE_PASSES = {
  execution: { caughtAt: "task-review", derive: (root, { ledgerPath }) => taskReviewRows(root, ledgerPath) },
  "branch-review": { caughtAt: "branch-review", derive: branchReviewRows },
  "on-device": { caughtAt: "on-device", derive: onDeviceRows, only: ON_DEVICE_PASS },
};

// Both recorders catch everything: a finding count that cannot be derived never stops a stage.
export function recordStageFindings({ statePath, stage, outcome }) {
  if (!Object.hasOwn(STAGE_PASSES, stage)) return [];
  const { caughtAt, derive, only } = STAGE_PASSES[stage];
  const root = dirname(dirname(statePath));
  let run;
  try {
    const state = readFileSync(statePath, "utf8");
    run = field(state, "run");
    const ledgerPath = join(root, field(state, "ledger") ?? LEDGER_REL);
    const facts = { run, ledgerPath, checklist: field(state, "checklist"), stageOutcome: outcome };
    return appendPasses(root, run, derive(root, facts));
  } catch (err) {
    const stale = staleRows(root, run, caughtAt);
    // A catch point with one known pass says so even where no earlier boundary recorded it.
    const rows = !stale.length && only && run ? [notDerived(only)] : stale;
    return appendPasses(root, run, { rows, gaps: [`the ${stage} stage: ${err.message}`] });
  }
}

export function recordFastPathFindings({ root, run, rounds, status, lensReview }) {
  try {
    return appendPasses(root, run, fastPathRows(root, { rounds, status, lensReview }));
  } catch (err) {
    return appendPasses(root, run, { rows: staleRows(root, run, "task-review"), gaps: [`the fast path: ${err.message}`] });
  }
}
