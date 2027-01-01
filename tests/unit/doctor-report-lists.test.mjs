// Which rows the text report's capped lists keep, and in what order (#695). The line limit and the
// left-out notes are covered in doctor-report-length.test.mjs.
import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { recencyBand } from "../../src/measure/doctor-analysis.mjs";
import { buildJsonReport, renderReport } from "../../src/measure/doctor-report.mjs";
import { installedVersion, releaseDates } from "../../scripts/verification.mjs";

const times = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const hex = (n) => n.toString(16).padStart(16, "0");
const sum = (over = {}) => ({ id: "aaaaaaaa", runId: null, costUSD: 1, costByStage: { execution: 1 }, pluginVersion: "0.12.0",
  profile: "standard", medianDepth: 40000, quality: null, inFlight: false, impact: null, culpritsByKey: {}, ...over });
const ctx = (over = {}) => ({ repo: "devcycle", today: "2026-12-30", scope: "every devcycle-tagged session", vocab: [], promotions: [], ...over });
const section = (report, from, to) => report.slice(report.indexOf(from), report.indexOf(to));
const lines = (report, pattern) => report.split("\n").filter((l) => pattern.test(l));

const [vOldest, vOld, vNew] = recencyBand(installedVersion(),
  releaseDates(readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8")));
let runs = 0;
const run = (version, kind, costUSD, over = {}) => {
  const n = ++runs;
  return sum({ id: `run${n}`, runId: hex(n), pluginVersion: version, costUSD, mainTurns: 10, subagentTurns: 4,
    workload: { requestKind: kind, filesChanged: 4, insertions: 100, deletions: 100, plannedTaskCount: 3 }, ...over });
};
// One matched step: two same-shaped runs on each of two adjacent releases.
const step = (from, to, kind, over = {}) => [
  run(from, kind, 10, over), run(from, kind, 10, over), run(to, kind, 3, over), run(to, kind, 3, over),
];
const glanceRows = (summaries) => lines(section(renderReport(summaries, ctx()), "## At a glance", "## Highlights"), /^\| (manual|drive: auto) \|/);
const cells = (row) => row.split("|").map((c) => c.trim()).slice(1, -1);
// Counted from the right: the matchKey cell holds `|` of its own.
const costCell = (row) => cells(row).at(-5);
const driveStepKey = (row) => [...cells(row).slice(0, 2), cells(row).slice(2, -7).join("|")];

const UNPRICED = { unpriced: { "claude-zephyr-9": 3 } };
const PROVISIONAL = { provisional: { "claude-opus-9": { requests: 2, dollars: 1, basedOn: "claude-opus-5-6" } } };

for (const [what, gap] of [["unpriced", UNPRICED], ["provisionally priced", PROVISIONAL]]) {
  test(`At a glance shows no cost change for a matched step with ${what} requests on either side`, () => {
    for (const side of [0, 2]) {
      const summaries = step(vOld, vNew, "feature");
      Object.assign(summaries[side], gap);
      const [row] = glanceRows(summaries);
      assert.equal(costCell(row), "not compared (⚠ unpriced)", row);
    }
  });
}

test("a version with unpriced requests outside the matched runs shows no cost change either", () => {
  const summaries = [...step(vOld, vNew, "feature"), sum({ id: "walked", pluginVersion: vNew, ...UNPRICED })];
  const [row] = glanceRows(summaries);
  assert.equal(costCell(row), "not compared (⚠ unpriced)", row);
});

test("a matched run with an unpriced session of no detectable version shows no cost change", () => {
  const summaries = step(vOld, vNew, "feature");
  summaries.push({ ...summaries.at(-1), id: "second", pluginVersion: "unknown", costUSD: 0, ...UNPRICED });
  const [row] = glanceRows(summaries);
  assert.equal(costCell(row), "not compared (⚠ unpriced)", row);
});

test("a fully priced matched step shows its cost change beside a withheld one", () => {
  const summaries = [...step(vOldest, vOld, "bugfix"), ...step(vOld, vNew, "feature")];
  Object.assign(summaries.at(-1), UNPRICED);
  assert.deepEqual(glanceRows(summaries).map(costCell), ["-70.0%", "not compared (⚠ unpriced)"]);
});

test("--json matched_steps keeps a withheld step's figures and flags it", () => {
  const summaries = [...step(vOldest, vOld, "bugfix"), ...step(vOld, vNew, "feature")];
  Object.assign(summaries.at(-1), UNPRICED);
  const rows = buildJsonReport(summaries, ctx()).matched_steps;
  assert.deepEqual(rows.map((r) => [r.matchKey, Math.round(r.costDeltaPct), r.unpriced]), [
    ["standard|bugfix|M", -70, false], ["standard|feature|M", -70, true],
  ]);
});

test("the capped At a glance table keeps the newest release steps, whichever drive they ran under", () => {
  const summaries = [
    ...times(5, (k) => step(vOldest, vOld, `auto-${k}`, { drive: "auto" })).flat(),
    ...step(vOld, vNew, "by-hand"),
  ];
  const rows = glanceRows(summaries).map(driveStepKey);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.at(-1), ["manual", `${vOld}→${vNew}`, "standard|by-hand|M"]);
  assert.deepEqual(rows.slice(0, 4).map((r) => r[1]), times(4, () => `${vOldest}→${vOld}`));
});

test("the capped catch-point table keeps the newest versions, oldest first", () => {
  const summaries = [4, 1, 6, 3, 5, 2].map((minor) => sum({
    id: `r${minor}`, runId: hex(8000 + minor), pluginVersion: `0.30.${minor}`,
    reviewRows: { gates: [], reviewed: [],
      findings: [{ runId: hex(8000 + minor), caughtAt: "branch-review", task: "1", round: 1, counts: { "high-fixed": 1 }, ts: "2026-12-01T10:00:00Z" }] },
  }));
  const table = section(renderReport(summaries, ctx()), "### Findings by where they were caught", "## Your culprits");
  assert.deepEqual(lines(table, /^\| 0\.30\./).map((l) => cells(l)[0]), ["0.30.3", "0.30.4", "0.30.5", "0.30.6"]);
});

// Three same-shaped runs per shape, so the median is 10 and the dear run's excess is `over`.
const cohort = (kind, over) => [run(vNew, kind, 10), run(vNew, kind, 10), run(vNew, kind, 10 + over)];

test("the excess-cost lines name the three dearest runs, dearest first", () => {
  const summaries = [...cohort("a", 1), ...cohort("b", 4), ...cohort("c", 2), ...cohort("d", 5), ...cohort("e", 3)];
  const report = renderReport(summaries, ctx());
  const line = (kind, over) => `- EXCESS-COST: standard|${kind}|M version=${vNew} actual=$${10 + over}.00 ` +
    `expected=$10.00 excess=$${over}.00 (low, n=3)`;
  assert.deepEqual(lines(report, /^- EXCESS-COST: /), [line("d", 5), line("b", 4), line("e", 3)]);
  assert.match(report, /_\d+ more in `--json` under `excess_cost`\._/);
});

test("runs with no peer of the same shape are counted on one excess-cost line", () => {
  const report = renderReport([run(vNew, "one", 7), run(vNew, "two", 8), run(vNew, "three", 9)], ctx());
  assert.deepEqual(lines(report, /EXCESS-COST/),
    ["- EXCESS-COST: 3 run(s) unmatched — no expectation (no peer of the same shape)"]);
});

test("the capped promoted-lesson list puts recurred, then broken, ahead of the lessons that held", () => {
  const lesson = (culpritId, verdict) => ({ culpritId, rung: "r2", verdict, runsObserved: 9, recurrences: 1, detail: null });
  const verification = {
    scoreboard: [...times(6, (i) => lesson(`held-${i}`, "held")), lesson("broke", "broken"), lesson("back-1", "recurred"), lesson("back-2", "recurred")],
    candidates: { retirement: [], escalation: [], reinforcement: [] },
  };
  const listed = section(renderReport([sum()], ctx({ verification })), "## Previously promoted", "## Findings");
  assert.deepEqual(lines(listed, /\(r2\): /).map((l) => l.slice(2, l.indexOf(" ("))), ["back-1", "back-2", "broke", "held-0", "held-1"]);
});

test("the capped agent-depth line lists breached stages first, then the deepest", () => {
  const row = (stage, tokens, depth = "ok") => ({ kind: "agent-depth", stage, agentId: stage, tokens, depth });
  const agentDepths = [row("s1", 1000), row("s2", 2000), row("s3", 3000), row("s4", 4000), row("s5", 5000), row("s6", 6000),
    row("breached", 500, "breach")];
  const [line] = lines(renderReport([sum({ agentDepths })], ctx()), /^- Agent depth by stage/);
  assert.deepEqual([...line.matchAll(/(?:: |; )(\S+) \d+ dispatch/g)].map((m) => m[1]), ["breached", "s6", "s5", "s4", "s3"]);
});

test("the capped wins table lists the three biggest wins, biggest first", () => {
  const impact = [2, 5, 1, 4, 3].map((dollars) => ({ key: `win-${dollars}`, event: "gate-pass-clean", stage: "execution",
    frequency: 1, impact: dollars, pricedImpact: dollars, priced: 1, estimated: 0, repriced: 0 }));
  const table = section(renderReport([sum({ impact })], ctx()), "## Your wins", "## Cost anomalies");
  assert.deepEqual(lines(table, /^\| win-/).map((l) => cells(l)[0]), ["win-5", "win-4", "win-3"]);
});
