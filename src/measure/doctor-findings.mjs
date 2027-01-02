// Doctor's findings section (#691): what each review caught, what that cost per confirmed finding, what
// reached the pull request and how often a gate came back red. Pure: it reads the rows doctor-corpus.mjs
// already loaded, never a file or a clock.
import { usd, markdownTable } from "./doctor-format.mjs";
import { CAUGHT_AT, FINDING_OUTCOMES } from "../../scripts/run-record.mjs";
import { SEVERITIES } from "../core/pure/severities.mjs";

// Who reviews at each catch point, as agent-cost rows name them. A pull request's reviewers are not
// devcycle's, so it has no recorded cost.
const REVIEWERS = {
  "task-review": { agentType: "devcycle:task-reviewer", stages: ["execution", "fast-path"] },
  "branch-review": { agentType: "devcycle:red-team-reviewer", stages: ["branch-review"] },
  "on-device": { agentType: "devcycle:on-device-driver", stages: ["on-device"] },
};
// The outcomes that say a finding was a real defect.
const CONFIRMED = ["fixed", "deferred"];

// What one session's window contributes, joined per run by findingsReport; null without a record.
export function reviewRowsOf(record) {
  if (!record) return null;
  const events = record.events ?? [];
  const completed = (stage) => (record.stages ?? []).filter((s) => s.stage === stage && s.outcome === "complete");
  const ran = (caughtAt, rows) => rows.map(({ runId }) => ({ runId, caughtAt }));
  return {
    findings: record.findings ?? [],
    gates: events.filter((e) => e.event === "fix-round-gate" ||
      (e.stage === "execution" && (e.event === "gate-fail" || e.event === "gate-pass-clean"))),
    reviewed: [
      // A verdict names the pass it reviewed; every other sign says only that a catch point ran.
      ...(record.verdicts ?? []).map((v) => ({ runId: v.runId, caughtAt: "task-review", task: v.taskId, round: v.round })),
      ...ran("task-review", completed("fast-path")),
      // review-depth also marks a branch review that has not finished its stage.
      ...ran("branch-review", events.filter((e) => e.event === "review-depth")),
      ...ran("branch-review", completed("branch-review")),
      ...ran("on-device", completed("on-device")),
    ],
  };
}

const countOf = (passes, severities, outcomes) => passes
  .flatMap((pass) => severities.flatMap((s) => outcomes.map((o) => pass.counts[`${s}-${o}`] ?? 0)))
  .reduce((a, b) => a + b, 0);

// A changed pass is appended, never rewritten, and summaries come in no particular order.
function newestPasses(rows) {
  const newest = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.runId, row.caughtAt, row.task, row.round, row.pass]);
    if (!newest.has(key) || Date.parse(row.ts) >= Date.parse(newest.get(key).ts)) newest.set(key, row);
  }
  return [...newest.values()];
}

// One run's reviewer cost at a catch point, null unless every one of its dollars is known.
function reviewerCost(agentCosts, runId, caughtAt) {
  const who = REVIEWERS[caughtAt];
  const rows = who ? agentCosts.filter((c) => c.runId === runId && c.agentType === who.agentType && who.stages.includes(c.stage)) : [];
  if (!rows.length || !rows.every((c) => typeof c.usd === "number")) return null;
  return { usd: rows.reduce((n, c) => n + c.usd, 0), repricedRows: rows.filter((c) => c.repriced).length };
}

// Without a task and round, the key stands for the run's catch point as a whole.
const passKey = (runId, caughtAt, task, round) => JSON.stringify([runId, caughtAt, task, round]);

function catchPointRow(version, caughtAt, passes, agentCosts, unrecordedRuns) {
  const runIds = [...new Set(passes.map((p) => p.runId))];
  const priced = new Map(runIds.filter((id) => !unrecordedRuns.has(id))
    .map((id) => [id, reviewerCost(agentCosts, id, caughtAt)]).filter(([, cost]) => cost !== null));
  const costUsd = priced.size ? [...priced.values()].reduce((n, c) => n + c.usd, 0) : null;
  // A run without a known cost, or with a pass that left no row, is out of the ratio on both sides.
  const confirmed = countOf(passes.filter((p) => priced.has(p.runId)), SEVERITIES, CONFIRMED);
  return {
    version,
    caughtAt,
    severities: Object.fromEntries(SEVERITIES.map((s) => [s, countOf(passes, [s], FINDING_OUTCOMES)])),
    outcomes: Object.fromEntries(FINDING_OUTCOMES.map((o) => [o, countOf(passes, SEVERITIES, [o])])),
    passes: passes.length,
    foundNothing: passes.filter((p) => !Object.keys(p.counts).length && !p.unobserved).length,
    runs: runIds.length,
    pricedRuns: priced.size,
    costUsd,
    repricedRows: [...priced.values()].reduce((n, c) => n + c.repricedRows, 0),
    usdPerConfirmed: confirmed ? costUsd / confirmed : null,
  };
}

export function findingsReport(summaries, { compareVersions }) {
  const sessions = summaries.filter((s) => s.reviewRows);
  const newest = newestPasses(sessions.flatMap((s) => s.reviewRows.findings));
  // A row with null counts says its pass could not be derived.
  const passes = newest.filter((p) => p.counts);
  const reviewed = sessions.flatMap((s) => s.reviewRows.reviewed);
  const gates = sessions.flatMap((s) => s.reviewRows.gates);
  const agentCosts = sessions.flatMap((s) => s.planningRows?.agentCosts ?? []);
  // A session that worked on two runs carries the later run's id, so its earlier run's rows borrow the
  // session's version unless a session of that run names it.
  const versionOf = new Map([
    ...sessions.flatMap((s) => s.reviewRows.findings.map((row) => [row.runId, s.pluginVersion])),
    ...sessions.map((s) => [s.runId, s.pluginVersion]),
  ]);

  const recorded = new Set(passes.flatMap((p) => [passKey(p.runId, p.caughtAt), passKey(p.runId, p.caughtAt, p.task, p.round)]));
  const unrecorded = [
    ...newest.filter((p) => !p.counts),
    ...reviewed.filter((r) => !recorded.has(passKey(r.runId, r.caughtAt, r.task, r.round))),
  ];
  const unrecordedRuns = Object.fromEntries(CAUGHT_AT.map((caughtAt) =>
    [caughtAt, new Set(unrecorded.filter((r) => r.caughtAt === caughtAt).map((r) => r.runId))]));
  const notRecorded = Object.fromEntries(CAUGHT_AT.filter((c) => unrecordedRuns[c].size).map((c) => [c, unrecordedRuns[c].size]));

  const groups = new Map();
  for (const pass of passes) {
    const version = versionOf.get(pass.runId) ?? "unknown";
    const key = JSON.stringify([version, pass.caughtAt]);
    if (!groups.has(key)) groups.set(key, { version, caughtAt: pass.caughtAt, passes: [] });
    groups.get(key).passes.push(pass);
  }
  const rows = [...groups.values()]
    .sort((a, b) => compareVersions(a.version, b.version) || CAUGHT_AT.indexOf(a.caughtAt) - CAUGHT_AT.indexOf(b.caughtAt))
    .map((g) => catchPointRow(g.version, g.caughtAt, g.passes, agentCosts, unrecordedRuns[g.caughtAt]));

  const raised = passes.filter((p) => p.caughtAt === "pull-request");
  const reconciled = new Set(raised.map((p) => p.runId)).size;
  const held = new Set([...reviewed, ...newest].map((r) => r.runId)).size;
  const redOf = (events, isRed) => ({ red: events.filter(isRed).length, total: events.length });

  return {
    rows,
    notRecorded,
    missed: {
      defects: reconciled ? countOf(raised, SEVERITIES, CONFIRMED) : null,
      runs: reconciled,
      unknownRuns: held - reconciled,
    },
    gates: {
      taskCommits: redOf(gates.filter((e) => e.event !== "fix-round-gate"), (e) => e.event === "gate-fail"),
      reviewFixes: redOf(gates.filter((e) => e.event === "fix-round-gate"), (e) => e.result === "fail"),
    },
  };
}

export const hasFindings = (report) => report.rows.length > 0 ||
  Object.keys(report.notRecorded).length > 0 || Object.values(report.gates).some((g) => g.total > 0);

const catchPointText = (caughtAt) => caughtAt.replaceAll("-", " ");

export function findingsLines({ rows, notRecorded, missed, gates }) {
  const lines = markdownTable(
    ["Version", "Caught at", `${SEVERITIES.join(" · ")} (observed)`, ...FINDING_OUTCOMES, "Passes",
      "Found nothing", "Runs costed", "Reviewer cost (observed)", "Cost per confirmed finding (derived)"],
    rows.map((r) => [
      r.version, catchPointText(r.caughtAt), SEVERITIES.map((s) => r.severities[s]).join(" · "),
      ...FINDING_OUTCOMES.map((o) => r.outcomes[o]), r.passes, r.foundNothing, `${r.pricedRuns || "none"} of ${r.runs}`,
      r.costUsd === null ? null : `${usd(r.costUsd)}${r.repricedRows ? ` (${r.repricedRows} repriced)` : ""}`,
      r.usdPerConfirmed === null ? null : usd(r.usdPerConfirmed),
    ]),
    "no review recorded what it found",
  );
  lines.push("");
  if (missed.runs || missed.unknownRuns)
    lines.push(`- Missed (valid defects raised in the pull request): ${[
      missed.runs && `${missed.defects} in ${missed.runs} run(s)`,
      missed.unknownRuns && `not known for ${missed.unknownRuns} run(s) with no recorded reconcile`,
    ].filter(Boolean).join("; ")}.`);
  const unrecorded = Object.entries(notRecorded).map(([caughtAt, runs]) => `${catchPointText(caughtAt)} ${runs} run(s)`);
  if (unrecorded.length)
    lines.push(`- Not recorded (a review ran and its findings are not in the record, so what it found is not known): ${unrecorded.join(" · ")}.`);
  if (gates.taskCommits.total || gates.reviewFixes.total) {
    const red = (g) => (g.total ? `${g.red} red of ${g.total}` : "none recorded");
    lines.push(`- Gate runs that came back red (observed): task commits ${red(gates.taskCommits)} · branch-review fixes ${red(gates.reviewFixes)}.`);
  }
  lines.push("- Not seen here: defects that got past every check, the pull request included.");
  return lines;
}
