import { test } from "node:test";
import assert from "node:assert/strict";
import { TABLES, loadSample, renderReport, stageSaved } from "../../scripts/perf-report.mjs";
import { LEVERS, namedLevers } from "../../scripts/perf-path.mjs";
import { DEFINITIONS } from "../../scripts/perf-mine.mjs";
import { iso, runStore, s } from "./perf-timeline-fixture.mjs";

// `r1` is finished; `r2` never finished and `r3` started after the date bound.
const sample = () => {
  const { runsDir, env } = runStore();
  return loadSample({ runsDir, env, since: "0.41.5", asOf: Date.parse(iso(1000)) });
};
const loaded = sample();
const report = (name) => renderReport(loaded, [name]);
const row = (text, start) => text.split("\n").find((line) => line.startsWith(`| ${start} |`));
const cells = (text, start) => row(text, start)?.split("|").slice(1, -1).map((cell) => cell.trim());

test("the sample is pinned to finished runs recorded no later than the date bound", () => {
  assert.deepEqual(loaded.runs.map((run) => run.runId), ["r1"]);
  assert.deepEqual(loaded.excluded.map((e) => `${e.runId} ${e.reason}`).sort(), ["r2 unfinished", "r3 later"]);
  const text = report("sample");
  assert.deepEqual(cells(text, "devcycle"), ["devcycle", "1"]);
  assert.match(text, /never reached a finish stage \| 1 \|/);
  assert.match(text, /started after --as-of \| 1 \|/);
});

test("the target is the median per-run sum of stage wall-clock, half of it, with agent-active and path length beside it", () => {
  const text = report("target");
  assert.deepEqual(cells(text, "Stage wall-clock summed per run (the target)"), ["Stage wall-clock summed per run (the target)", "4.0", "2.0"]);
  assert.deepEqual(cells(text, "Agent-active, the same runs"), ["Agent-active, the same runs", "2.8", "1.4"]);
  assert.deepEqual(cells(text, "Critical-path length, first record to last (second view)"), ["Critical-path length, first record to last (second view)", "4.0", "2.0"]);
  assert.match(text, /^1 finished runs; 2 runs reached execution\.$/m);
  assert.deepEqual(cells(text, "Stage wall-clock, every run that reached execution, finished or not")?.slice(1), ["3.7", "1.8"]);
  assert.ok(DEFINITIONS.includes("- **Target measure.**"));
});

test("a replay against the target shortens only what lies inside a stage window", () => {
  const seg = (start, end) => ({ start, end, layer: "tools", label: "ci", meta: {} });
  const timeline = { start: 0, end: 100, unknown: [], links: [], lanes: [{ id: "main", kind: "main", calls: [], segments: [seg(0, 100)] }] };
  assert.equal(stageSaved({ timeline, windows: [[0, 40], [90, 100]] }, namedLevers(["ci"]), 1), 50);
  assert.equal(stageSaved({ timeline, windows: [[0, 40], [90, 100]] }, namedLevers(["ci"]), 0.5), 25);
});

test("the halving table replays the sets together and counts the runs at least halved, agent-active beside", () => {
  const text = report("halving");
  assert.match(text, /^\| Replayed together \| Share \| Stage minutes saved \(median \/ p90\) \| Stage minutes left \(median \/ p90\) \| Runs at least halved \| Agent-active minutes left \(median \/ p90\) \|$/m);
  const keeping = LEVERS.filter((l) => l.keepsChecks).length;
  assert.match(text, new RegExp(`^\\| all ${keeping} that keep every check \\| 100 % \\|`, "m"));
  assert.match(text, new RegExp(`^\\| all ${keeping} without \`between-sessions\` \\| 100 % \\|`, "m"));
  assert.match(text, new RegExp(`^\\| all ${keeping} and \`gates\` \\| 100 % \\|`, "m"));
});

test("each lever lists what it saves, how much of it is agent-active time and how much rests on inferred links", () => {
  const text = report("levers");
  const between = cells(text, "`between-sessions`");
  assert.deepEqual(between?.slice(0, 5), ["`between-sessions`", "0.1 / 0.1", "0.2 / 0.2", "0.4 / 0.4", "0.0"]);
  assert.match(text, /^\| `gates` \|/m);
});

test("gate calls are timed by script and phase, and the reruns name the ones picked for reading", () => {
  const text = report("gates");
  assert.match(text, /^\| devcycle \| capture-evidence \| - \| 1 \| 94 \| 94 \|$/m);
  assert.match(text, /^\| Gate calls that name a task \| 1 \|$/m);
});

test("the ceremony and records tables add up what the model wrote into calls", () => {
  assert.match(report("ceremony"), /^\| questions to the person \| 1 \|/m);
  assert.match(report("records"), /^\| run \| 1 \|/m);
  assert.match(report("records"), /^\| stage \| 2 \|/m);
});

test("the waiting, harness, model and path tables are written from the run's own lanes", () => {
  assert.match(report("waits"), /^\| session \| answer \| 1 \|/m);
  assert.match(report("harness"), /^\| result to next request \| /m);
  assert.match(report("model"), /^\| coordinator \| /m);
  assert.match(report("requests"), /^\| subagents \| claude-sonnet-5-6 \| /m);
  assert.match(report("path"), /^\| person \| between sessions \| /m);
  assert.match(report("between"), /^\| finish \| /m);
});

test("every table renders, and one name picks one", () => {
  const all = renderReport(loaded);
  for (const name of Object.keys(TABLES)) assert.ok(all.includes(`## ${name}`), name);
  assert.equal((report("target").match(/^## /gm) ?? []).length, 1);
  assert.throws(() => renderReport(loaded, ["nope"]), /unknown table nope/);
  assert.equal(loaded.runs[0].timeline.end, s(240));
});
