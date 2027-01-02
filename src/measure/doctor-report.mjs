// Doctor's two outputs over one set of summaries: the markdown report and the --json object.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { PRICING } from "../core/pure/pricing.mjs";
import { readPromotions } from "../../scripts/promotions.mjs";
import { verify, defaultRunCheck, recurrenceEvents } from "../../scripts/verification.mjs";
import { CEILING, OVER_BUDGET, HARD_STOP, wholePercent } from "../core/pure/depth-bands.mjs";
import {
  usd, signedUsd, capped, byName, formatComplianceCandidate, costText, markdownTable, deltaText,
} from "./doctor-format.mjs";
import { findingsReport, hasFindings, findingsLines } from "./doctor-findings.mjs";
import { planningBreakdowns, corpusGateLegsLine } from "./doctor-planning.mjs";
import { loadTable } from "../../scripts/model-tiers.mjs";
import { buildOverview, renderOverview, renderTrendSummary } from "./doctor-overview.mjs";
import { compareVersions } from "../core/pure/versions.mjs";
import { median } from "../core/pure/median.mjs";
import {
  runAggregates, driveCohorts, cohortTable, corpusDirectionOfTravel, withheldVersionChanges,
  emitCandidates, resetReport, complianceCandidatesOf, aggregate, releaseBand, redispatchTotals,
  cycleGroups, excessCost, versionProfileTable, stageByVersionTable, stageWindowTable, matchedSteps,
  lensCostTable, agentDepthTable, culpritTable, winTable, guardDenialRows, MIN_COHORT, FLAT_BAND_PCT,
  MIN_TREND_N, sessionDollars, inferredUnknownDollars, RELEASE_CHANGELOG_PATH, matchableRuns,
  winCandidates, regressionAttribution, compiledKnowledge, readVocab, doctorDir, revertCandidates,
  usageFieldGapsTotal, secondTotals, secondTotalOf,
} from "./doctor-analysis.mjs";
import { REDISPATCH_CAUSE_SINCE, splitReason, IN_FLIGHT_MS } from "./doctor-corpus.mjs";
import { outerLoop } from "./doctor-issues.mjs";

export const redispatchNote = (c) =>
  `_re-dispatch by cause: fix-pass ${c["fix-pass"]}, redo ${c.redo}, unknown ${c.unknown}. Runs before ${REDISPATCH_CAUSE_SINCE} ` +
  `recorded no killed attempt and no missing-report retry, so re-dispatch counts rise from that release on because more retries are now recorded, shared between both causes (vintage break)._`;

const SPLIT_REASON_TEXT = {
  standalone: "standalone command (no run by design)",
  "predates-run-records": "predates run records",
  "record-missing": "record expected, missing",
};

const DISCLOSURE =
  "note: skill attribution is forward-filled within each transcript from the last " +
  "explicit skill invocation through to that transcript's end (or the next invocation) — " +
  "genuinely unrelated work with no further skill call in the same transcript is still " +
  "counted under the earlier skill. The two entry tags (devcycle:cycle, devcycle:continue) name " +
  "no stage, so their turns are attributed to the stage the session's own playbook reads and " +
  "state-file writes reveal, and to an explicit \"stage unknown\" bucket until the first such signal. A subagent " +
  "without a tag of its own takes the stage the main thread was in when it dispatched it, and one with no dispatch " +
  "found stays unattributed, so stage totals are not comparable with reports from before that change.";

const IN_FLIGHT_NOTE =
  "in-flight sessions have only part of their cost recorded, so they are excluded from the " +
  "medians and still counted in the corpus. In-flight detection is a recency approximation: " +
  "transcripts carry no end marker, so a finished session reads as live for 30 minutes.";

const OB = wholePercent(OVER_BUDGET), HS = wholePercent(HARD_STOP), CE = wholePercent(CEILING);

const DEPTH_DISCLOSURE =
  "Depths are absolute token counts, because cache-read cost grows with absolute tokens. " +
  "The reset rule (src/measure/reset-rule.mjs) ends a session once the cache reads it carried, and at a stage change those expected of the next stage, cost as much as a reset, " +
  `or at the ceiling of ${CE}% of the window; its fallback, when no price or reset cost is known, is the depth bands, ` +
  `a fraction of the model's context window — over budget from ${OB}%, hard stop from ${HS}% — ` +
  "so the same depth falls in a different band on a different model.";

const provisionalTotal = (agg) => Object.values(agg.provisional ?? {}).reduce((n, p) => n + p.dollars, 0);

// The measured total, with any provisional estimate beside it rather than inside it.
const totalCostText = (agg) => {
  const extra = provisionalTotal(agg);
  return extra > 0 ? `${usd(agg.costUSD)} measured + ≈${usd(extra)} provisional` : usd(agg.costUSD);
};

const provisionalLine = (model, p) =>
  `PROVISIONAL PRICE: ${model} (${p.requests} requests, ≈${usd(p.dollars)}) priced as ${p.basedOn} — ` +
  "not in src/core/pure/pricing.mjs; add a row";

// The cache-TTL disclosure, in both its forms: a reader must be able to tell a band that was
// checked and found exact from one that was never checked.
function cacheBandLine(band) {
  return band.collapsed
    ? "Cache-write cost is exact: every cache write in this corpus carries its TTL split."
    : `Cache-write cost $${band.point.toFixed(2)} (inferred: cache-write TTL, range ` +
        `$${band.low.toFixed(2)}–$${band.high.toFixed(2)}; ` +
        `${(band.fallbackShare * 100).toFixed(1)}% of cache-write tokens lack a TTL split).`;
}

// The --json counterpart of renderReport: same corpus, same QC5 labelling (every session
// carries `inferred`, the report carries `cost_band`) — never left implicit the way a
// human reader could infer from prose but a machine consumer of the JSON could not.
// `ctx` is reportContext's output, the same object renderReport is handed, so the two forms of
// the report cannot describe different corpora. It is optional and every key it feeds defaults
// to its own empty form: a caller with only summaries in hand still gets every table that is
// derivable from summaries alone.
export function buildJsonReport(summaries, ctx = {}) {
  const settledRuns = runAggregates(summaries.filter((s) => !s.inFlight));
  const { cacheBand, ...totals } = aggregate(summaries);
  const drive = driveCohorts(summaries);
  return {
    overview: overviewFor(summaries, ctx.scope ?? null),
    pricesAsOf: PRICING.asOf,
    sessions: summaries.map((s) => ({
      ...s,
      inferred: s.attributionSource === "forward-filled" ? "forward-filled" : null,
      attribution: {
        source: s.attributionSource ?? null,
        entry: s.attributionEntry ?? null,
        splitReason: s.attributionSource === "forward-filled" ? (s.attributionSplitReason ?? splitReason(s)) : null,
      },
      quality: s.quality ?? null,
    })),
    candidates: [...emitCandidates(summaries), ...complianceCandidatesOf(summaries)],
    version_cohorts: cohortTable(summaries),
    direction_of_travel: corpusDirectionOfTravel(settledRuns),
    inFlight: {
      excluded: summaries.filter((s) => s.inFlight).length,
      thresholdMs: IN_FLIGHT_MS,
      note: IN_FLIGHT_NOTE,
    },
    cost_band: cacheBand,
    usage_field_gaps: usageFieldGapsTotal(summaries),
    second_totals: secondTotals(summaries),
    // Additive: every key above keeps its name and meaning. The keys below are the markdown
    // report's own sections, so a machine consumer reads exactly the rows the report renders
    // rather than re-deriving them from `sessions`.
    version_profile_cohorts: versionProfileTable(summaries, ctx.promotions ?? []),
    stage_by_version: stageByVersionTable(summaries),
    stage_window: stageWindowTable(summaries, ctx.previousSummaries ?? null),
    findings_by_catch_point: findingsReport(summaries, { compareVersions }),
    culprits: culpritTable(summaries, ctx.vocab ?? []),
    wins: winTable(summaries, ctx.vocab ?? [], emitCandidates(summaries)),
    // Absent, not zero: a probe that did not run renders null here for the same reason the
    // markdown renders "unavailable" — a 0 would read as "nothing filed".
    outer_loop: ctx.outerLoop ?? null,
    verification: ctx.verification ?? null,
    compiled_knowledge: ctx.compiledKnowledge ?? null,
    cycles: cycleGroups(summaries),
    revert_skipped: ctx.revertSkipped ?? [],
    withheld_version_changes: withheldVersionChanges(summaries),
    runs: settledRuns,
    matched_steps: matchedSteps(settledRuns, releaseBand(), summaries),
    excess_cost: excessCost(settledRuns),
    planning_breakdowns: planningBreakdowns(summaries, { tierTable: loadTable() }),
    lens_cost: lensCostTable(summaries),
    agent_depth: agentDepthTable(summaries),
    guard_denials: guardDenialRows(summaries),
    session_endings: resetReport(summaries),
    drive_cohorts: { ...drive, exits: Object.fromEntries(drive.exits), stops: Object.fromEntries(drive.stops) },
    redispatch_causes: redispatchTotals(summaries),
    aggregate: totals,
  };
}

// The formula's owner, named in the rendered report beside the figures it prices.
const IMPACT_SCORING = "references/impact-scoring.md";

// ─── The markdown report ─────────────────────────────────────────────────────────────────────

// The one-line plain-language gloss under each heading, written for a reader who has never read
// devcycle's internals. Shipped text from the design's §4 — kept in one table so a section and
// its gloss cannot drift apart, and so the renderer has no place to improvise one.
const overviewGloss = (population) =>
  `Cost per plugin version and per stage over ${population}, in one place — how cost moved ` +
  "across releases and where it goes.";
const GLOSSES = {
  "read-this-first": "Caveats that qualify every number below. Each one says what it excludes and why.",
  "second-total":
    "Claude Code keeps its own cost total per session. \"Not explained\" is what it counted and doctor did not.",
  ataglance:
    "Workload-adjusted, matched-cohort cost movement across the recency band (derived) — like-for-" +
    "like runs only, so session length or count can't masquerade as a cost change.",
  highlights: "The three things worth knowing before reading any table.",
  overview: overviewGloss("settled sessions"),
  "overview-partial": overviewGloss("the run's sessions so far"),
  "trend-summary": "Where cost is heading and how far to trust it, in three lines — every figure is the Overview's own.",
  "findings-by-catch-point":
    "What each review caught, per severity and outcome, from the findings rows of the run records. A " +
    "count of findings is neither good nor bad by itself: more can mean weaker code or a sharper review. " +
    "Reviewer cost, and the cost per finding confirmed (fixed or deferred), cover only the runs Runs costed " +
    "counts: those whose reviewer dollars are all known and whose reviews at that point all left their findings.",
  "cost-by-stage-window": "Where this window's money actually went.",
  culprits:
    "Recurring problems, priced. The dollar figure is what each one actually cost you, summed " +
    "over every occurrence — not a severity guess. The Δ and Trend are per-session (derived), so " +
    "a version is never flagged a regression for running more sessions alone.",
  compliance: "Rules devcycle states but could not enforce, and how often they were broken.",
  wins:
    "What went right, priced the same way — a system that only counts failures cannot tell you " +
    "whether it is improving.",
  anomalies:
    "Stage costs that rose between versions, and runs far dearer than others of the same shape.",
  promoted: "Whether lessons this repo already adopted actually stopped the problem recurring.",
  findings: "What to do about all of it: the problems worth fixing, ranked, and the changes that stop a whole class of them.",
  appendix: "Supporting figures, one line each; `--json` has the full rows.",
};

// A section's heading, its one-line gloss and the blank lines around them. One owner, so the
// report's own sections and the two blocks --json pre-renders cannot word a heading differently.
function sectionLines(heading, glossKey) {
  const gloss = GLOSSES[glossKey];
  if (gloss === undefined) throw new Error(`missing gloss for ${glossKey}`);
  return [heading, "", `*${gloss}*`, ""];
}

// What the overview is built from: the tables this report already builds, every one over the
// SAME settled sessions. cohortTable, versionProfileTable and stageByVersionTable drop in-flight
// sessions on their own but stageWindowTable does not, and /devcycle:doctor always runs inside a
// session newer than the in-flight threshold — so feeding all four the settled set is what makes
// the stage Total column and the version Total column the same figure. In one run's report a session
// still writing is `inProgress` instead: it is in all four, and `inProgress` counts it.
export function overviewInput(summaries, scope) {
  const settled = summaries.filter((s) => !s.inFlight);
  const inFlight = summaries.filter((s) => s.inFlight);
  return {
    scope,
    cohorts: cohortTable(settled),
    profileRows: versionProfileTable(settled),
    stageByVersion: stageByVersionTable(settled),
    // The Overview is a dollar view: a stage with turns but no priced cost stays in the window table.
    stageWindow: stageWindowTable(settled, null).filter((r) => r.priced),
    direction: corpusDirectionOfTravel(runAggregates(settled)),
    shares: { inferredUnknownDollars: inferredUnknownDollars(settled) },
    inFlight: { sessions: inFlight.length, dollars: inFlight.reduce((n, s) => n + sessionDollars(s), 0) },
    inProgress: summaries.filter((s) => s.inProgress).length,
    bands: { flatBandPct: FLAT_BAND_PCT, minTrendN: MIN_TREND_N, minCohort: MIN_COHORT },
  };
}

// The overview object plus its two sections pre-rendered, heading and gloss included. The markdown
// report prints the blocks as they are and --json carries them, so a reply built from either is
// the same bytes — nothing downstream rebuilds a figure.
export function overviewFor(summaries, scope = null) {
  const overview = buildOverview(overviewInput(summaries, scope));
  return {
    ...overview,
    markdown: {
      overview: [
        ...sectionLines("## Overview", overview.reconciliation.inProgressSessions ? "overview-partial" : "overview"),
        ...renderOverview(overview),
      ].join("\n"),
      trendSummary: [...sectionLines("## Trend summary", "trend-summary"), ...renderTrendSummary(overview)].join("\n"),
    },
  };
}

// Rendered in place of the two sections the playbook owns. playbooks/profiling-sessions.md
// replaces exactly these two lines when it persists the report and changes nothing else, so the
// template stays wholly script-owned and the playbook writes only prose.
const HIGHLIGHTS_ANCHOR = "<!-- devcycle:highlights -->";
const FINDINGS_ANCHOR = "<!-- devcycle:findings -->";

const sessionsText = (n) => `${n} session${n === 1 ? "" : "s"}`;

// What the corpus this report describes actually was, in the reader's terms rather than in flags.
function reportScope(args, result) {
  const window = args.since || args.until ? `${args.since ?? "the earliest record"} to ${args.until ?? "now"}` : null;
  if (result.runScope) return [runScopeLine(result.runScope, result.sessions), window].filter(Boolean).join(", ");
  return window ?? (args.all ? "every transcript, tagged or not" : "every devcycle-tagged session");
}

// What one run's report covers, and what it cannot: missing transcripts, sessions counted under two
// runs and sessions still writing.
function runScopeLine({ id, recorded, read, shared }, sessions) {
  const live = sessions.filter((s) => s.inProgress).length;
  return [
    `run ${id}`,
    `${read} of ${sessionsText(recorded)} read${read < recorded ? " (the others have no transcript left)" : ""}`,
    shared ? `${sessionsText(shared)} also in another run and counted whole` : null,
    live ? `${sessionsText(live)} still in progress` : null,
  ].filter(Boolean).join(", ");
}

// The names a caveat lists, past the cap as a count.
function listed(names) {
  const more = names.length - REPORT_CAPS.names;
  return [...names.slice(0, REPORT_CAPS.names), ...(more > 0 ? [`${more} more`] : [])].join(", ");
}
const writtenBy = (versions) => (versions.length ? ` written by Claude Code ${listed(versions)}` : "");

// The one warning for usage blocks that do not hold the counts doctor prices, so that a renamed
// field never reads as a cheap session.
function tokenFieldsLine({ entries, missing, unknown, entryTypes, versions }) {
  const facts = [["missing", missing], ["unknown", unknown], ["on entry type", entryTypes]]
    .map(([label, counts]) => [label, Object.keys(counts).sort(byName)])
    .filter(([, names]) => names.length)
    .map(([label, names]) => `${label}: ${listed(names)}`);
  const subject = entries === 1 ? `1 entry${writtenBy(versions)} does` : `${entries} entries${writtenBy(versions)} do`;
  return `TOKEN FIELDS: ${subject} not hold the token counts doctor prices — ${facts.join("; ")}. The cost shown may be too low.`;
}

// The two warnings about Claude Code's own total: a record doctor cannot read, and one Claude Code calls incomplete.
function secondTotalCaveats({ unreadable, incomplete, badFields, versions }) {
  return [
    ...(unreadable ? [`- COST RECORD: ${sessionsText(unreadable)}${writtenBy(versions)} ${unreadable === 1 ? "has" : "have"} a cost record ` +
      `without a readable ${listed(Object.keys(badFields).sort(byName))}, so there is no second total to check ${unreadable === 1 ? "it" : "them"} against.`] : []),
    ...(incomplete ? [`- INCOMPLETE SECOND TOTAL: Claude Code had no price for a model in ${sessionsText(incomplete)}, so its own total is too low there.`] : []),
  ];
}

// What stands in for Claude Code's total, by state, in a session's row and, as a count, in the summary line.
const NO_COMPARISON = Object.freeze({
  none: ["no second total", "No second total"],
  unreadable: ["total not readable", "Total not readable"],
  cut: ["not compared: only part of the session is in the window", "Only part of the session in the window"],
  outdated: ["not compared: the session went on after its last total", "Went on after the last total"],
});

// Claude Code's total of each session beside doctor's figure, the largest differences first.
function secondTotalLines(summaries, totals, provisional) {
  // toFixed keeps the minus of a value that rounds to zero; signedUsd beside it does not.
  const percent = ((100 * totals.notExplainedUSD) / totals.claudeUSD).toFixed(1).replace(/^-(?=0\.0$)/, "");
  const share = totals.claudeUSD > 0 ? ` (${percent}%)` : "";
  const counts = Object.entries(NO_COMPARISON).filter(([state]) => totals[state]).map(([state, [, label]]) => ` ${label}: ${totals[state]}.`);
  const compared = totals.compared
    ? `${totals.compared} of ${sessionsText(totals.sessions)} compared: Claude Code ${usd(totals.claudeUSD)}, doctor ${usd(totals.doctorUSD)}, ` +
      `not explained ${signedUsd(totals.notExplainedUSD)}${share}.`
    : "No session could be compared.";
  const gap = ({ total }) => (total.state === "compared" ? Math.abs(total.notExplainedUSD) : -1);
  const ranked = summaries.map((s) => ({ id: s.id, total: secondTotalOf(s) })).sort((a, b) => gap(b) - gap(a));
  const rows = capped(ranked, REPORT_CAPS.secondTotals, "sessions");
  const estimate = provisional > 0 ? " Doctor's figure includes any provisional estimate for a model the price table lacks." : "";
  return [compared + counts.join("") + estimate, "", ...markdownTable(
    ["Session", "Claude Code's total", "Doctor's figure", "Not explained"],
    rows.shown.map(({ id, total: t }) => t.state === "compared"
      ? [id, usd(t.claudeUSD), usd(t.doctorUSD), signedUsd(t.notExplainedUSD)]
      : [id, NO_COMPARISON[t.state][0], usd(t.doctorUSD), null]),
    "no sessions matched",
  ), ...noted(rows.note)];
}

// The caveat block, in this order: unpriced and provisionally priced models, token fields missing
// or unknown, Claude Code's own totals unreadable or incomplete, the cache-write TTL band, forward-filled stage attribution, sessions still in flight
// or, in one run's report, still in progress, and trace gaps. A value that stays inferred is
// labelled as such wherever it renders, never left to read as exact. The band line always renders,
// in cacheBandLine's two forms — the inferred range when the band is open, the "cost is exact"
// affirmation when it is collapsed — because a reader must be able to tell a band that was
// checked and found exact from one that was never checked. The no-caveat fallback stays
// reachable beside it: it is keyed off the caveat classes rather than off the emitted lines, so
// it fires exactly when none of them qualifies anything (the affirmation is not a caveat).
function caveatLines(summaries, agg, totals, gapLines) {
  if (!summaries.length) return ["- no sessions matched."];
  const out = [];
  const unpriced = Object.entries(agg.unpriced).sort((a, b) => b[1] - a[1]);
  const filled = summaries.filter((s) => s.attributionSource === "forward-filled");
  const inFlight = summaries.filter((s) => s.inFlight).length;
  const live = summaries.filter((s) => s.inProgress).length;
  const band = agg.cacheBand;
  const models = capped(unpriced, REPORT_CAPS.models, "aggregate.unpriced");
  for (const [model, count] of models.shown)
    out.push(`- UNPRICED MODEL: ${model} (${count} requests)`);
  out.push(...noted(models.note));
  const provisional = Object.entries(agg.provisional ?? {}).sort((a, b) => b[1].requests - a[1].requests);
  const estimated = capped(provisional, REPORT_CAPS.models, "aggregate.provisional");
  for (const [model, p] of estimated.shown) out.push(`- ${provisionalLine(model, p)}`);
  out.push(...noted(estimated.note));
  const gaps = usageFieldGapsTotal(summaries);
  if (gaps.entries > 0) out.push(`- ${tokenFieldsLine(gaps)}`);
  const totalCaveats = secondTotalCaveats(totals);
  out.push(...totalCaveats);
  out.push(`- ${cacheBandLine(band)}`);
  // Split by why the record is absent rather than counted as one undifferentiated class: a
  // standalone command mints no record by design, and reading that as a gap in the telemetry
  // sends the reader looking for a writer bug that is not there.
  const byReason = new Map();
  for (const s of filled) {
    const reason = s.attributionSplitReason ?? splitReason(s);
    byReason.set(reason, (byReason.get(reason) ?? 0) + 1);
  }
  for (const reason of ["standalone", "predates-run-records", "record-missing"])
    if (byReason.has(reason))
      out.push(
        `- ${byReason.get(reason)} session(s) have inferred stage costs — ${SPLIT_REASON_TEXT[reason]}; the ` +
          "session ids are in `--json` under `sessions`.",
      );
  if (inFlight > 0)
    out.push(`- ${inFlight} session(s) still in flight (newest record < 30 min old) — ${IN_FLIGHT_NOTE}`);
  if (live > 0)
    out.push(`- ${live} session(s) still in progress (newest record < 30 min old) — counted here with only part of their cost recorded, so this run's figures are partial.`);
  out.push(...gapLines);
  if (band.collapsed && !unpriced.length && !provisional.length && !gaps.entries && !totalCaveats.length && filled.length === 0 && inFlight === 0 && live === 0 && !gapLines.length)
    out.push("- No caveats apply to this corpus.");
  return out;
}

// How many rows each list of the text report shows; `--json` holds them all.
const REPORT_CAPS = Object.freeze({
  models: 3, steps: 5, stages: 6, catchPoints: 4, culprits: 8, compliance: 8, wins: 3, versionMoves: 5,
  excess: 3, revertSkipped: 3, lessons: 5, actionability: 3, names: 8, depthStages: 5, guardRules: 5, secondTotals: 8,
});

// The note a capped list ends on, set off so markdown does not fold it into the row above.
const noted = (note) => (note ? ["", note] : []);

// The last `cap` rows of an oldest-first list, still oldest first.
function newest(rows, cap, key) {
  const { shown, note } = capped(rows.toReversed(), cap, key);
  return { shown: shown.reverse(), note };
}

// One trace-gap line per cause, however many runs share it: the causes are what a reader can act on.
function traceGapLines(summaries) {
  const gaps = summaries.flatMap((s) => s.traceGaps ?? []);
  const line = (side, name, why) => {
    const hit = gaps.filter((g) => g[side] > 0);
    if (!hit.length) return [];
    const total = (key) => hit.reduce((n, g) => n + g[key], 0);
    const withoutId = total("depthRowsWithoutId");
    return ["", `> ⚠ COLLECTION GAP — ${hit.length} run(s): agent-depth and agent-trace disagree on which subagents ran; ` +
      `${total(side)} subagent(s) are only in ${name}` +
      `${withoutId ? ` (${withoutId} agent-depth row(s) without an agentId left out)` : ""}. ${why(withoutId)}`];
  };
  return [
    ...line("onlyInDepth", "agent-depth", () =>
      "The dispatch sensor recorded the subagent's stop but the hooks module wrote no trace for it — its unawaited " +
      "trace append was lost (the sink failed, timed out or was killed), a module reload between the subagent's last " +
      "step and its completion discarded the module's record of it, so nothing was flushed, or none of that " +
      "subagent's steps ran while the module read the run as active."),
    ...line("onlyInTrace", "agent-trace", (withoutId) =>
      "The hooks module traced a subagent the dispatch sensor wrote no row for — the sensor could not read model " +
      "usage from the subagent's transcript, or its append failed or timed out" +
      (withoutId > 0 ? ", or wrote its row without an agentId." : ".")),
  ];
}

// A version move as one sentence. Its figures are raw per-stage medians, so it says so.
function moveText(c) {
  const sign = c.delta_dollars >= 0 ? "+" : "-";
  return `${c.skill} ${c.version_from}→${c.version_to} ${sign}${usd(Math.abs(c.delta_dollars))} ` +
    `(${sign}${Math.abs(c.delta_pct).toFixed(1)}%), ${c.sessions_from} and ${c.sessions_sampled} sessions, not adjusted for size`;
}

// One appendix line: the first entries of a ranked list, and where the rest are.
function appendixLine(label, entries, { cap, key, render, none, between = ", " }) {
  const { shown, note } = capped(entries, cap, key);
  return `- ${label}: ${shown.length ? shown.map(render).join(between) : none}${note ? ` ${note}` : ""}`;
}

// Recurred and broken lessons first: they are the ones a reader acts on.
const VERDICT_ORDER = ["recurred", "broken", "errored", "not-adopted", "held"];
const verdictRank = (s) => (VERDICT_ORDER.indexOf(s.verdict) + 1 || VERDICT_ORDER.length + 1);

function promotedLines(verification) {
  const v = verification ?? { scoreboard: [], candidates: { escalation: [], retirement: [], reinforcement: [] } };
  if (v.error) return [`_The promoted lessons could not be scored: ${v.error}_`];
  const notScored = v.notScored?.length ?? 0;
  if (!v.scoreboard.length && !notScored) return ["_No promoted lesson has been measured against a run yet._"];
  const overRuns = (n) => (n ? ` over ${n} run${n === 1 ? "" : "s"}` : "");
  const notRun = (s) => s.verdict === "unmeasurable" && (s.detail ?? "").includes("not run: pass --run-checks");
  const unobserved = v.scoreboard.filter((s) => s.verdict === "unobserved").length;
  const unchecked = v.scoreboard.filter(notRun).length;
  const rows = capped(v.scoreboard.filter((s) => s.verdict !== "unobserved" && !notRun(s))
    .sort((a, b) => verdictRank(a) - verdictRank(b)), REPORT_CAPS.lessons, "verification.scoreboard");
  const measured = (s) => {
    if (!s.recurrences || s.verdict === "held") return `${s.verdict}${overRuns(s.runsObserved)}`;
    return [
      s.verdict === "recurred" ? null : s.verdict,
      `recurred ${s.recurrences}×`,
      s.lastRecurrence ? `last ${s.lastRecurrence}` : null,
      overRuns(s.runsObserved).trim(),
    ].filter(Boolean).join(", ");
  };
  // The engine's detail carries WHY, and a verdict without it reads as a measurement nobody took: an
  // unrunnable path and an errored harness are only told apart by this suffix.
  const L = rows.shown.map((s) => `- ${s.culpritId} (${s.rung}): ${measured(s)}${s.detail ? ` — ${s.detail}` : ""}`);
  if (rows.note) L.push("", rows.note, "");
  const lessons = (n) => `${n} lesson${n === 1 ? "" : "s"}`;
  if (unobserved) L.push(`- unobserved: ${lessons(unobserved)} no run has measured`);
  if (unchecked) L.push(`- unmeasurable: ${lessons(unchecked)} whose check was not run (pass --run-checks)`);
  if (notScored) L.push(`- not scored: ${notScored} older record${notScored === 1 ? "" : "s"}, each replaced, retired or reverted (reasons in \`--json\` under \`verification.notScored\`)`);
  // Each recurred lesson the engine flagged for escalation becomes a `/devcycle:cycle` entry point the
  // reader can run (playbooks/profiling-sessions.md).
  const actions = capped([
    ...v.candidates.escalation.map((e) => `- Actionability — \`/devcycle:cycle\` re-address ${e.culpritId} (${e.reason}; escalate from ${e.rung})`),
    ...(v.candidates.reinforcement ?? []).map((e) => `- Actionability — reinforce ${e.culpritId} (${e.reason}) at ${e.rung}`),
  ], REPORT_CAPS.actionability, "verification.candidates");
  L.push(...actions.shown, ...noted(actions.note));
  return L;
}

function appendixLines(summaries, agg, compiled, promotions) {
  const byValue = (map) => Object.entries(map).sort((a, b) => b[1] - a[1] || byName(a[0], b[0]));
  const money = { render: ([name, dollars]) => `${name} ${usd(dollars)}`, none: "no priced turns in this corpus" };
  const reset = resetReport(summaries);
  const depth = agentDepthTable(summaries).sort((a, b) => b.breaches - a.breaches || b.max - a.max);
  const byRung = new Map();
  for (const r of compiled?.rows ?? []) byRung.set(r.rung, (byRung.get(r.rung) ?? 0) + r.lessons);
  const planning = planningBreakdowns(summaries, { tierTable: loadTable() });
  const denials = guardDenialRows(summaries);
  const tally = (counts) => Object.entries(counts).map(([name, n]) => `${name} ${n}`).join(", ");
  return [
    appendixLine("Cost by model", byValue(agg.costByModel), { cap: REPORT_CAPS.names, key: "aggregate.costByModel", ...money }),
    appendixLine("Cost by agent type", byValue(agg.costByAgentType), { cap: REPORT_CAPS.names, key: "aggregate.costByAgentType", ...money }),
    appendixLine("Startup floor by agent type", Object.entries(agg.startupFloor).sort((a, b) => median(b[1]) - median(a[1])), {
      cap: REPORT_CAPS.names, key: "aggregate.startupFloor", none: "no session recorded a first turn",
      render: ([name, v]) => `${name} median ${median(v)} min ${Math.min(...v)} (n=${v.length})` }),
    appendixLine("Carry-weighted tokens by content class", byValue(agg.carryWeighted), {
      cap: REPORT_CAPS.names, key: "aggregate.carryWeighted", none: "no content classes recorded",
      render: ([name, tokens]) => `${name} ${Math.round(tokens)}` }),
    `- Dispatches: ${agg.dispatches.total} dispatched, ${agg.dispatches.withoutModel} without an explicit model`,
    appendixLine("Maintain cost by lens", lensCostTable(summaries), {
      cap: REPORT_CAPS.names, key: "lens_cost", none: "no per-lens cost recorded (maintain passes emit lens-cost records)", render: (r) => `${r.lens} ${usd(r.total)}` }),
    appendixLine(`Agent depth by stage (warn ${OB}–${HS}% of window, breach from ${HS}%)`, depth, {
      cap: REPORT_CAPS.depthStages, key: "agent_depth", between: "; ", none: "no agent-depth records (the dispatch-sensor hook writes one per finished subagent)",
      render: (r) => `${r.stage} ${r.count} dispatch(es) p50 ${r.p50} max ${r.max}, ${r.warns} warn, ${r.breaches} breach` +
        (r.unknowns ? `, ${r.unknowns} unknown window` : "") }),
    appendixLine("Which rule ended each session", reset.rules, {
      cap: REPORT_CAPS.names, key: "session_endings.rules",
      none: "no session-end records (each handoff writes one, naming the rule that recommended the reset or the continue)",
      render: (r) => `${r.rule} ${r.count}` }) +
      (reset.withoutRow ? `; ${reset.withoutRow} walked session(s) that a later session followed wrote no row` : ""),
    ...(denials.length ? [appendixLine("Git guard denials", denials, {
      cap: REPORT_CAPS.guardRules, key: "guard_denials", none: "",
      render: (r) => `${r.rule} ${r.count} (${tally(r.who)}${tally(r.subcommands) ? `; git ${tally(r.subcommands)}` : ""})` })] : []),
    `- ${corpusGateLegsLine(planning) ?? "Failing plan-check legs, all runs: none."}`,
    `- Lessons by rung: ${byRung.size ? [...byRung].sort((a, b) => byName(a[0], b[0])).map(([rung, n]) => `${rung} ${n}`).join(", ")
      : (compiled?.note ?? "the compiled-knowledge probe did not run").replace(/\.$/, "")}`,
  ];
}

// The whole markdown report. Section order is fixed by the design and is the point of it: the
// reader meets the caveats, then the money, then the culprits, then what to do — never a table
// before the caveat that qualifies it. Every list is capped (REPORT_CAPS), so it can be read in full
// however large the corpus is. Pure over its arguments: every file read and every clock call
// happens in reportContext, so a test renders the whole document from fixtures.
export function renderReport(summaries, ctx) {
  const {
    repo, today, scope,
    previousSummaries = null, vocab = [], promotions = [], revertSkipped = [],
    compiledKnowledge: compiled = null, verification = null,
  } = ctx ?? {};
  const L = [];
  const section = (heading, glossKey) => L.push("", ...sectionLines(heading, glossKey));
  const agg = aggregate(summaries);
  const candidates = emitCandidates(summaries);
  // The run-level, workload-adjusted view (issue #114): run aggregates over the settled corpus,
  // the matched-cohort step deltas, and each run's excess over its cohort. Runs with no
  // runId/workload never reach these (GC5/GC6) — runAggregates already excludes run-less sessions.
  const settledRuns = runAggregates(summaries.filter((s) => !s.inFlight));
  const glanceBand = releaseBand();
  const glanceSteps = matchedSteps(settledRuns, glanceBand, summaries);
  const excess = excessCost(settledRuns);
  // An under-collected corpus must not read as "no work", so the gaps are named before any figure.
  const compliance = complianceCandidatesOf(summaries);
  const missingWorkloadCycles = compliance
    .filter((c) => c.type === "missing-workload")
    .reduce((n, c) => n + c.sessions_sampled, 0);
  const unknownSizes = settledRuns.filter((r) => r.sizeUnknown).length;
  const gapLines = [
    ...(unknownSizes ? [`- ${unknownSizes} cycle(s) have planned tasks but 0 changed files in their last workload record, so ` +
      "their size is unknown and they are left out of every matched-cohort comparison."] : []),
    ...(missingWorkloadCycles ? ["", `> ⚠ COLLECTION GAP — ${missingWorkloadCycles} committing cycle(s) recorded no workload, so ` +
      "they are absent from every matched-cohort comparison below. This is under-collection, not absence of work (see " +
      "### Compliance → missing-workload; the runs are in `--json` under `runs`). Cycles on plugin versions predating " +
      "the commit-sensor hook legitimately carry no band and are not counted here."] : []),
    ...traceGapLines(summaries),
  ];

  L.push(
    `# Doctor Report — ${repo} — ${today}`,
    "",
    `Scope: ${scope} · Sessions: ${summaries.length} · Cycles: ${cycleGroups(summaries).length} · ` +
      `Total cost: ${totalCostText(agg)} · Prices as of ${PRICING.asOf}`,
  );

  section("## Read this first", "read-this-first");
  const totals = secondTotals(summaries);
  L.push(...caveatLines(summaries, agg, totals, gapLines));

  section("## Check against Claude Code's own total", "second-total");
  L.push(...secondTotalLines(summaries, totals, provisionalTotal(agg)));

  section("## At a glance", "ataglance");
  const pctText = (v) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`);
  if (glanceSteps.length) {
    // newest() reads oldest first, and matchedSteps lists one drive after the other.
    const byRelease = glanceSteps.toSorted((a, b) => compareVersions(a.to, b.to) || compareVersions(a.from, b.from));
    const steps = newest(byRelease, REPORT_CAPS.steps, "matched_steps");
    L.push(...markdownTable(
      ["Drive", "Step", "matchKey", "n", "conf", "workload-adj cost Δ% (derived)", "main-turn Δ",
        "sub-turn Δ", "depth Δ", "conformance Δ"],
      steps.shown.map((r) => [
        r.drive === "auto" ? "drive: auto" : "manual", `${r.from}→${r.to}`, r.matchKey, r.n, r.confidence,
        r.unpriced ? deltaText({ state: "not-compared", reason: "unpriced" }) : pctText(r.costDeltaPct),
        pctText(r.mainTurnDeltaPct), pctText(r.subTurnDeltaPct), pctText(r.depthDeltaPct),
        r.conformanceDelta == null ? null : `${r.conformanceDelta >= 0 ? "+" : ""}${(r.conformanceDelta * 100).toFixed(0)}pp`,
      ]),
      "unreachable: the table renders only with rows",
    ), ...noted(steps.note));
  } else {
    // Built from the data, never a fixed placeholder: the reader learns how far the corpus is
    // from its first matched step.
    const matchable = matchableRuns(settledRuns, glanceBand);
    const versions = new Set(matchable.map((r) => r.version)).size;
    L.push(`No matched cohorts: ${matchable.length} workload-bearing runs across ${versions} versions in the band; a row needs ≥2 same-shaped runs on two adjacent releases.`);
  }
  const drive = driveCohorts(summaries);
  if (drive.runs.auto) {
    const tallyText = (m, key) => {
      const { shown, note } = capped([...m].sort((a, b) => b[1] - a[1] || byName(a[0], b[0])), REPORT_CAPS.names, key);
      return `${shown.map(([k, n]) => `${k} ${n}`).join(" · ") || "none"}.${note ? ` ${note}` : ""}`;
    };
    L.push("",
      `Drive cohorts (observed): manual ${drive.runs.manual} run(s) · drive: auto ${drive.runs.auto} run(s), ` +
        `${drive.sessions} driven session(s) — steps above compare within one cohort, never across.`,
      `Driven-session exits (observed): ${tallyText(drive.exits, "drive_cohorts.exits")}`,
      `Stops by reason (observed): ${tallyText(drive.stops, "drive_cohorts.stops")}`,
      `Stalls (observed): ${drive.stalled} driven session(s) ended stalled; longest stall run ${drive.longestStallRun}.`);
  }

  section("## Highlights", "highlights");
  L.push(HIGHLIGHTS_ANCHOR);

  // Both blocks are script-rendered end to end; playbooks/profiling-sessions.md carries them as they are.
  const overview = overviewFor(summaries, scope);
  L.push("", overview.markdown.overview, "", overview.markdown.trendSummary);

  section("## Cost by stage (this window)", "cost-by-stage-window");
  const stageRows = capped(stageWindowTable(summaries, previousSummaries), REPORT_CAPS.stages, "stage_window");
  L.push(...markdownTable(
    ["Stage", "Cost (observed)", "Requests main/sub (observed)", "% of window (derived)", "Median depth (derived)",
      "Trend vs previous window (derived)"],
    stageRows.shown.map((r) => [
      r.stage, usd(r.total), `${r.mainTurns}/${r.subagentTurns}`, `${r.pctOfWindow.toFixed(1)}%`, r.medianDepth, r.trend,
    ]),
    "no stage cost recorded in this window",
  ), ...noted(stageRows.note));

  const findings = findingsReport(summaries, { compareVersions });
  if (hasFindings(findings)) {
    section("### Findings by where they were caught", "findings-by-catch-point");
    const rows = newest(findings.rows, REPORT_CAPS.catchPoints, "findings_by_catch_point.rows");
    L.push(...findingsLines({ ...findings, rows: rows.shown }), ...noted(rows.note));
  }

  section("## Your culprits", "culprits");
  const culprits = capped(culpritTable(summaries, vocab), REPORT_CAPS.culprits, "culprits");
  L.push(...markdownTable(
    ["Culprit", "Cost (observed)", "Occurrences (observed)", "Δ vs previous (derived)",
      "Trend (derived)", "Versions (observed)", "Lifecycle (derived)"],
    culprits.shown.map((r) => [
      r.attributed ? r.culprit : `${r.culprit} (unattributed)`,
      costText(r), r.occurrences, deltaText(r.delta), r.trend,
      r.versions ? `${r.versions[0]}..${r.versions[1]}` : null, r.lifecycle,
    ]),
    "no scored culprit events in this corpus",
  ), ...noted(culprits.note));
  L.push("", `_Priced by ${IMPACT_SCORING}'s formula; "unmeasurable" could not be priced and is not $0, "estimated" is a stage average and "repriced" was priced when read._`);
  const causes = redispatchTotals(summaries);
  if (Object.values(causes).some((n) => n > 0)) L.push("", redispatchNote(causes));

  section("### Compliance", "compliance");
  const signals = capped(compliance, REPORT_CAPS.compliance, "candidates");
  L.push(...(signals.shown.length
    ? signals.shown.map((c) => `- ${formatComplianceCandidate(c)}`)
    : ["_No rows: no compliance signals in this corpus._"]), ...noted(signals.note));

  section("## Your wins", "wins");
  const wins = capped(winTable(summaries, vocab), REPORT_CAPS.wins, "wins");
  L.push(...markdownTable(
    ["Win", "Value", "Occurrences", "Trend"],
    wins.shown.map((r) => [r.win, costText(r), r.occurrences, r.trend]),
    "no win events recorded in this corpus",
  ), ...noted(wins.note));
  // A rise or a drop is named only where both versions have enough sessions to compare.
  const moves = (type) => {
    const all = candidates.filter((c) => c.type === type);
    const { shown } = capped(all.filter((c) => c.sessions_from >= MIN_COHORT && c.sessions_sampled >= MIN_COHORT),
      REPORT_CAPS.versionMoves, "candidates");
    return { shown, note: capped(all, shown.length, "candidates").note };
  };
  // The positive mirror of the escalation entry point below: each drop points at `/devcycle:learn` to
  // mine why it improved, naming the promotion that shipped with that version as the correlational
  // cause — lower confidence than a revertCandidates hit (QC4), unattributed when none matches.
  const drops = moves("version-improvement");
  const dropLines = winCandidates(drops.shown, promotions).map((w) =>
    `- Drop: ${moveText(w)}. Actionability — \`/devcycle:learn\` investigate & generalize ` +
    (w.cause ? `(shipped: ${w.cause.join(", ")})` : "(unattributed — investigate manually)"));
  if (dropLines.length || drops.note) L.push("", ...dropLines, ...noted(drops.note));

  section("## Cost anomalies", "anomalies");
  // A rise no promotion explains gets a correlational citation of the version's own changelog entry
  // (issue D1). An unreadable changelog degrades to no citation rather than aborting the report.
  let changelog = "";
  try { changelog = readFileSync(RELEASE_CHANGELOG_PATH, "utf8"); } catch { changelog = ""; }
  const rises = moves("version-regression");
  const anomalyLines = rises.shown.map((c) => {
    const attr = regressionAttribution(c, promotions, changelog);
    return `- Rise: ${moveText(c)}.` +
      (attr ? ` Correlated change (unverified): ${attr.entry ? attr.entry[0].replace(/^- /, "") : "no changelog entry for " + attr.version}` : "");
  });
  anomalyLines.push(...noted(rises.note));
  // The run-level residual (issue #114): a run dearer than its matched cohort, ranked by the excess.
  // A run in a cohort of one has no peer to set an expectation, so it is counted as unmatched rather
  // than named as an outlier (QC1). Cheaper-than-cohort runs are not anomalies and drop out.
  const dear = capped(excess.filter((r) => (r.excess ?? 0) > 0).sort((a, b) => b.excess - a.excess), REPORT_CAPS.excess, "excess_cost");
  anomalyLines.push(...dear.shown.map((r) => `- EXCESS-COST: ${r.matchKey} version=${r.version} actual=${usd(r.actual)} ` +
    `expected=${usd(r.expected)} excess=${usd(r.excess)} (${r.confidence}, n=${r.cohortN})`), ...noted(dear.note));
  const unmatched = excess.filter((r) => r.confidence === "insufficient").length;
  if (unmatched) anomalyLines.push(`- EXCESS-COST: ${unmatched} run(s) unmatched — no expectation (no peer of the same shape)`);
  // A promotion's before/after pair a missing price made incomparable: said here, beside the other
  // cost comparisons, so its absence from the revert candidates is not read as "held".
  const skipped = capped(revertSkipped, REPORT_CAPS.revertSkipped, "revert_skipped");
  anomalyLines.push(...skipped.shown.map((k) => `- Revert check skipped for ${k.culpritId} ${k.from}→${k.to} (${k.profile} profile): ` +
    `${k.reason} — those versions cannot be compared on dollars.`), ...noted(skipped.note));
  L.push(...(anomalyLines.length ? anomalyLines : ["_No rows: no cost anomalies in this corpus._"]));

  section("## Previously promoted — did it hold", "promoted");
  // The verification engine computes every verdict; this only renders it.
  L.push(...promotedLines(verification));

  section("## Findings", "findings");
  L.push(FINDINGS_ANCHOR);

  section("## Appendix", "appendix");
  L.push(...appendixLines(summaries, agg, compiled, promotions));

  L.push("", `prices as of ${PRICING.asOf}`, "", DISCLOSURE, "", DEPTH_DISCLOSURE, "");
  return L.join("\n");
}

export function safePromotions() {
  try { return readPromotions(process.cwd()); } catch { return []; }
}

// Everything the report needs that the summaries cannot carry: the repo it ran in, today's date,
// and the three artifacts that live outside the transcripts. Built once and handed to both the
// markdown renderer and --json, so the two forms can never describe different corpora. Each
// artifact degrades to its own empty form rather than failing the whole report.
export function reportContext(args, result) {
  const vocab = readVocab();
  const promotions = safePromotions();
  // The cost-driven revert sidecar is a by-product of every report run, written for the playbook
  // to read; its own write is fail-safe, so it never blocks rendering. The pairs it skipped are
  // kept so the report can say so. One run's sessions are no cohort to judge a promotion by.
  const { skipped: revertSkipped } = args.run ? { skipped: [] } : revertCandidates(result.sessions, promotions);
  return {
    // The repo's name, never its path — QC8: no emitted artifact carries machine identity.
    repo: basename(process.cwd()),
    today: new Date().toISOString().slice(0, 10),
    scope: reportScope(args, result),
    previousSummaries: result.previousSessions,
    vocab,
    promotions,
    revertSkipped,
    outerLoop: args.json ? outerLoop(doctorDir()) : null, // the funnel is --json only: nothing in the markdown reads it, so a markdown run makes no gh call
    compiledKnowledge: compiledKnowledge(promotions),
    verification: promotionVerification(promotions, args.runChecks),
  };
}

// The engine computes, doctor only renders. A failure degrades to an empty verification that names it,
// rather than aborting the whole report or reading as "nothing measured" (QC7).
function promotionVerification(promotions, runChecks = false) {
  try {
    // Opt-in only: without --run-checks the engine's non-executing default stands, so a report
    // over a freshly cloned repo cannot be made to run that repo's committed `- verify:` lines.
    return verify(promotions, recurrenceEvents(process.cwd()), runChecks ? { runCheck: defaultRunCheck } : {});
  } catch (e) {
    // The code before the message: a file system message names a path on this machine, which no report may carry.
    return { scoreboard: [], notScored: [], candidates: { escalation: [], retirement: [], reinforcement: [] }, error: e.code ?? e.message };
  }
}
