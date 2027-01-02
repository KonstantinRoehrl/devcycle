// The text report stays readable in full however large the corpus is (#695): every list has a cap,
// and what a cap leaves out is named with the `--json` key that has it.
import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { recencyBand } from "../../src/measure/doctor-analysis.mjs";
import { buildJsonReport, renderReport } from "../../src/measure/doctor-report.mjs";
import { installedVersion, releaseDates } from "../../scripts/verification.mjs";

const LINE_LIMIT = 320;
const times = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const hex = (n) => n.toString(16).padStart(16, "0");
const sum = (over = {}) => ({ id: "aaaaaaaa", runId: null, costUSD: 1, costByStage: { execution: 1 }, pluginVersion: "0.12.0",
  profile: "standard", medianDepth: 40000, quality: null, inFlight: false, impact: null, culpritsByKey: {}, ...over });
const ctx = (over = {}) => ({ repo: "devcycle", today: "2026-12-30", scope: "every devcycle-tagged session", vocab: [], promotions: [], ...over });
const stagesAt = (dollars) => Object.fromEntries(times(20, (i) => [`stage-${i}`, dollars + i]));
const scored = (event, i, over = {}) => ({ key: `${event}-${i}`, event, stage: "execution", frequency: 2, impact: null, pricedImpact: i + 1,
  priced: 1, estimated: 1, repriced: 0, ...over });

// Twenty of everything the report can list, so each section runs past its cap.
function fullCorpus() {
  const band = recencyBand(installedVersion(), releaseDates(readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8")));
  const old = times(12, (i) => `0.30.${i}`);
  // Stage costs swing between versions, so every neighbouring pair has twenty rises or drops.
  const swinging = [...old, ...band].flatMap((version, v) => times(3, (n) => sum({ id: `s${v}-${n}`, pluginVersion: version,
    costUSD: 100, costByStage: stagesAt(v % 2 ? 5 : 50), mainTurns: 9, subagentTurns: 9 })));
  // Two same-shaped runs per version and shape: matched steps, and one dear run per shape as excess cost.
  const matched = band.flatMap((version, v) => times(20, (k) => times(2, (n) => sum({ id: `m${v}-${k}-${n}`, runId: hex(1000 * v + 10 * k + n + 1),
    pluginVersion: version, costUSD: 10 + n * 50, costByStage: stagesAt(1), mainTurns: 10, subagentTurns: 4,
    workload: { requestKind: `kind-${k}`, filesChanged: 4, insertions: 80, deletions: 20, plannedTaskCount: 3, waveCount: 2 },
    quality: { tasks: 3, reviewRounds: 2, retries: 1, blockingFindings: 0, conformanceFailures: 0, roundsPerTask: 0.67 } })))).flat();
  const alone = times(20, (k) => sum({ id: `u${k}`, runId: hex(9000 + k), pluginVersion: band.at(-1),
    workload: { requestKind: `lonely-${k}`, filesChanged: 1, insertions: 1, deletions: 0, plannedTaskCount: 1, waveCount: 1 } }));
  const unknownSize = sum({ id: "z", runId: hex(9900), workload: { requestKind: "feature", filesChanged: 0, insertions: 0, deletions: 0, plannedTaskCount: 3 } });
  const busy = times(20, (i) => sum({
    id: `b${i}`, runId: hex(9500 + i), pluginVersion: "unknown", attributionSource: "forward-filled",
    attributionSplitReason: ["standalone", "predates-run-records", "record-missing"][i % 3], inFlight: i === 0,
    secondTotal: i === 0 ? { state: "unreadable", doctorUSD: 1, badFields: ["totalCostUSD"], versions: ["2.1.400"] }
      : { state: "compared", claudeUSD: 2 + i, doctorUSD: 1, notExplainedUSD: 1 + i, incomplete: true },
    unpriced: { [`claude-zephyr-${i}`]: 3 }, provisional: { [`claude-opus-9-${i}`]: { requests: 2, dollars: 1, basedOn: "claude-opus-5-6" } },
    cacheBand: { point: 4, low: 3, high: 6, fallbackShare: 0.5, collapsed: false },
    costByModel: { [`model-${i}`]: 1 }, costByAgentType: { [`agent-${i}`]: 1 }, costByLens: { [`lens-${i}`]: 1 },
    startupFloor: { [`agent-${i}`]: [4000] }, carryWeighted: { [`tool-${i}`]: 900 }, dispatches: { total: 5, withoutModel: 2 },
    traceGaps: [{ runId: hex(9500 + i), onlyInDepth: 1, onlyInTrace: 2, depthRowsWithoutId: 1 }],
    guardDenials: [{ rule: `rule-${i}`, agentType: "devcycle:implementer", subcommand: "commit" }],
    agentDepths: [{ kind: "agent-depth", stage: `stage-${i}`, agentId: `a${i}`, tokens: 90000 + i, depth: "breach" }],
    impact: [...times(20, (n) => scored("problem", n)), ...times(20, (n) => scored("gate-pass-clean", n))],
    redispatchCauses: { "fix-pass": 1, redo: 1, unknown: 1 },
    complianceCandidates: [...times(20, (n) => ({ type: "missing-workload", runId: hex(9500 + i), commits: 1, requestKind: `kind-${n}` })),
      { type: "sensor-inactive", plannedTasks: 3 }],
    resetRuns: [{ runId: hex(9500 + i), walked: [`h${i}`, `g${i}`], latest: null, endings: [{ sessionHash: `h${i}`, rule: `rule-${i}`, ts: "2026-12-01T10:00:00Z" }] }],
    drive: "auto", driveRuns: [{ runId: hex(9500 + i), rows: [{ exitReason: `exit-${i}`, stallCount: 0 }, { exitReason: "stopped", stopReason: `stop-${i}`, stallCount: 0 }] }],
    planningRows: { hasPlanning: true, planningMs: 60000, agentCosts: [], planStats: [], blocked: 0, retried: 0, implementerDispatches: [], commits: [],
      events: [{ event: "gate-ran", stage: "planning", result: "fail", legs: `leg-${i}` }] },
  }));
  const reviewed = times(12, (v) => sum({ id: `r${v}`, runId: hex(8000 + v), pluginVersion: old[v], costByStage: stagesAt(v % 2 ? 5 : 50),
    planningRows: { hasPlanning: false, planningMs: 0, agentCosts: [], planStats: [], events: [], blocked: 0, retried: 0, implementerDispatches: [], commits: [] },
    reviewRows: { gates: [{ event: "gate-fail" }, { event: "fix-round-gate", result: "fail" }], reviewed: [{ runId: hex(8100 + v), caughtAt: "on-device" }],
      findings: ["task-review", "branch-review", "pull-request"].map((caughtAt) => ({ runId: hex(8000 + v), caughtAt, task: "1", round: 1, counts: { "high-fixed": 1 }, ts: "2026-12-01T10:00:00Z" })) } }));
  return [...swinging, ...matched, ...alone, unknownSize, ...busy, ...reviewed];
}

const VERDICTS = ["held", "recurred", "not-adopted", "broken", "errored", "unobserved", "unmeasurable"];
const fullContext = () => ctx({
  previousSummaries: [sum()],
  promotions: times(20, (i) => ({ pluginVersion: `0.30.${i}`, culpritId: `lesson-${i}` })),
  revertSkipped: times(20, (i) => ({ culpritId: `lesson-${i}`, from: "0.30.1", to: "0.30.2", profile: "standard", reason: "unpriced requests" })),
  compiledKnowledge: { rows: times(40, (i) => ({ version: `0.30.${i}`, rung: `r${i % 4}`, lessons: 1 })), retired: 0, note: "" },
  verification: {
    scoreboard: VERDICTS.flatMap((verdict) => times(20, (i) => ({ culpritId: `lesson-${verdict}-${i}`, rung: "r2", verdict, runsObserved: 9, recurrences: 1,
      detail: verdict === "unmeasurable" ? "scripts/x.mjs (not run: pass --run-checks)" : null }))),
    candidates: { retirement: [], escalation: times(20, (i) => ({ culpritId: `lesson-${i}`, rung: "r2", reason: "recurred 9×" })),
      reinforcement: times(20, (i) => ({ culpritId: `lesson-${i}`, rung: "r2", reason: "held 3×" })) },
  },
});
const report = renderReport(fullCorpus(), fullContext());
const json = buildJsonReport(fullCorpus(), fullContext());

test("a corpus that overfills every section still gives a report of at most 320 lines", () => {
  const lines = report.split("\n").length;
  assert.ok(lines <= LINE_LIMIT, `the report has ${lines} lines`);
});

// The report from one heading to the next, and the one line a single-line list prints on.
const part = (from, to) => report.slice(report.indexOf(`\n${from}`), report.indexOf(`\n${to}`));
const row = (start) => report.split("\n").find((l) => l.startsWith(start)) ?? "";
const at = (key) => key.split(".").reduce((value, name) => value?.[name], json);
const size = (value) => (Array.isArray(value) ? value : Object.keys(value ?? {})).length;
const ofType = (type) => json.candidates.filter((c) => c.type === type).length;

test("every capped list shows its cap of rows and says how many it left out, under which --json key", () => {
  const verdicts = json.verification.scoreboard.filter((s) => s.verdict !== "unobserved" && !(s.detail ?? "").includes("not run:"));
  const { escalation, reinforcement } = json.verification.candidates;
  // [list, where it prints, one shown row, rows it may show, --json key, rows there are]
  const lists = [
    ["unpriced models", part("## Read this first", "## At a glance"), /^- UNPRICED MODEL: /gm, 3, "aggregate.unpriced"],
    ["provisional prices", part("## Read this first", "## At a glance"), /^- PROVISIONAL PRICE: /gm, 3, "aggregate.provisional"],
    ["second totals", part("## Check against Claude Code's own total", "## At a glance"), /^\| b\d+ \| \$/gm, 8, "sessions"],
    ["matched steps", part("## At a glance", "## Highlights"), /^\| (manual|drive: auto) \|/gm, 5, "matched_steps"],
    ["driven exits", row("Driven-session exits"), /(: | · )[\w-]+ \d+/g, 8, "drive_cohorts.exits"],
    ["stop reasons", row("Stops by reason"), /(: | · )[\w-]+ \d+/g, 8, "drive_cohorts.stops"],
    ["stages", part("## Cost by stage (this window)", "### Findings by"), /^\| stage-/gm, 6, "stage_window"],
    ["catch points", part("### Findings by", "## Your culprits"), /^\| 0\.30\./gm, 4, "findings_by_catch_point.rows"],
    ["culprits", part("## Your culprits", "### Compliance"), /^\| problem-/gm, 8, "culprits"],
    ["compliance signals", part("### Compliance", "## Your wins"), /^- CANDIDATE: /gm, 8, "candidates",
      ofType("missing-workload") + ofType("sensor-inactive")],
    ["wins", part("## Your wins", "## Cost anomalies"), /^\| gate-pass-clean-/gm, 3, "wins",
      // --json also files each version improvement under "wins"; the text prints those as drops.
      json.wins.filter((r) => r.win.startsWith("gate-pass-clean-")).length],
    ["drops", part("## Your wins", "## Cost anomalies"), /^- Drop: /gm, 5, "candidates", ofType("version-improvement")],
    ["rises", part("## Cost anomalies", "## Previously promoted"), /^- Rise: /gm, 5, "candidates", ofType("version-regression")],
    ["excess costs", part("## Cost anomalies", "## Previously promoted"), /^- EXCESS-COST: standard/gm, 3, "excess_cost",
      json.excess_cost.filter((r) => r.excess > 0).length],
    ["skipped revert checks", part("## Cost anomalies", "## Previously promoted"), /^- Revert check skipped /gm, 3, "revert_skipped"],
    ["lessons", part("## Previously promoted", "## Findings"), /^- lesson-/gm, 5, "verification.scoreboard", verdicts.length],
    ["actionability", part("## Previously promoted", "## Findings"), /^- Actionability /gm, 3, "verification.candidates",
      escalation.length + reinforcement.length],
    ["cost by model", row("- Cost by model:"), /model-\d+ /g, 8, "aggregate.costByModel"],
    ["cost by agent type", row("- Cost by agent type:"), /agent-\d+ /g, 8, "aggregate.costByAgentType"],
    ["startup floor", row("- Startup floor"), /agent-\d+ /g, 8, "aggregate.startupFloor"],
    ["carry-weighted tokens", row("- Carry-weighted"), /tool-\d+ /g, 8, "aggregate.carryWeighted"],
    ["lens cost", row("- Maintain cost by lens:"), /lens-\d+ /g, 8, "lens_cost"],
    ["agent depth", row("- Agent depth by stage"), /stage-\d+ \d+ dispatch/g, 5, "agent_depth"],
    ["session endings", row("- Which rule ended"), /rule-\d+ /g, 8, "session_endings.rules"],
    ["guard denials", row("- Git guard denials:"), /rule-\d+ /g, 5, "guard_denials"],
  ];
  for (const [list, text, item, cap, key, total = size(at(key))] of lists) {
    const notes = [...text.matchAll(/_(\d+) more in `--json` under `([\w.]+)`\._/g)];
    assert.deepEqual({ list, shown: text.match(item)?.length, notes: notes.filter((n) => n[2] === key).map((n) => Number(n[1])) },
      { list, shown: cap, notes: [total - cap] });
  }
  // A note from a list missing above would otherwise go unchecked.
  assert.equal(report.match(/ more in `--json` under /g).length, lists.length);
});

test("the lines nobody can act on are gone, and their figures are in --json", () => {
  for (const gone of ["depth-outlier", "CANDIDATE: unpriced-model", "## Workload (observed)", "## Outcome (observed)", "## Cost by version",
    "### Planning breakdown", "### Per-session detail", "### Total cost by version", "Turns by depth bin", "| P1 |"])
    assert.ok(!report.includes(gone), `the text still has "${gone}"`);
  assert.ok(json.candidates.some((c) => c.type === "unpriced-model"));
  for (const key of ["runs", "version_profile_cohorts", "stage_by_version", "version_cohorts", "planning_breakdowns", "excess_cost"])
    assert.ok((json[key].rows ?? json[key]).length > 0, `--json "${key}" is empty`);
});

test("the text shows the five largest rises and drops, only where both versions have three sessions", () => {
  const rises = report.split("\n").filter((l) => /^- Rise: /.test(l));
  const drops = report.split("\n").filter((l) => /^- Drop: /.test(l));
  assert.deepEqual([rises.length, drops.length], [5, 5]);
  for (const line of [...rises, ...drops]) assert.match(line, /not adjusted for size/);
  for (const line of drops) assert.match(line, /\/devcycle:learn/);
  const thin = [sum({ id: "a", pluginVersion: "0.11.0", costByStage: { execution: 10 } }), sum({ id: "b", pluginVersion: "0.11.0", costByStage: { execution: 10 } }),
    ...times(3, (i) => sum({ id: `c${i}`, pluginVersion: "0.12.0", costByStage: { execution: 4 } }))];
  assert.doesNotMatch(renderReport(thin, ctx()), /^- (Rise|Drop): /m);
  assert.match(renderReport([...thin, sum({ id: "d", pluginVersion: "0.11.0", costByStage: { execution: 10 } })], ctx()),
    /^- Drop: execution 0\.11\.0→0\.12\.0 -\$6\.00 \(-60\.0%\), 3 and 3 sessions, not adjusted for size/m);
});

test("lessons nobody observed or checked are counted, not listed", () => {
  assert.match(report, /^- unobserved: 20 lessons/m);
  assert.match(report, /^- unmeasurable: 20 lessons whose check was not run \(pass --run-checks\)/m);
  assert.doesNotMatch(report, /lesson-unobserved-0|lesson-unmeasurable-0/);
});

test("runs whose subagent records disagree share one line per cause", () => {
  const gaps = report.split("\n").filter((l) => l.includes("agent-depth and agent-trace disagree"));
  assert.equal(gaps.length, 2);
  assert.match(gaps[0], /20 run\(s\).*20 subagent\(s\).*only in agent-depth/);
  assert.match(gaps[1], /20 run\(s\).*40 subagent\(s\).*only in agent-trace/);
});

test("a small corpus prints no note about left-out rows", () => {
  assert.doesNotMatch(renderReport([sum()], ctx()), /more in `--json`/);
});
