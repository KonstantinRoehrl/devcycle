import { test } from "node:test";
import assert from "node:assert/strict";
import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { TABLES, loadSample, renderCaptures, renderReport, stageSaved } from "../../scripts/perf-report.mjs";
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
  assert.deepEqual(cells(text, "Stage wall-clock summed per run, finished runs")?.slice(1), ["4.0", "2.0"]);
  assert.deepEqual(cells(text, "Agent-active, the same runs"), ["Agent-active, the same runs", "2.8", "1.4"]);
  assert.deepEqual(cells(text, "Critical-path length, first record to last (second view)"), ["Critical-path length, first record to last (second view)", "4.0", "2.0"]);
  assert.match(text, /^1 finished runs; 2 runs reached execution\.$/m);
  assert.deepEqual(cells(text, "Stage wall-clock, every run that reached execution, finished or not (the target)")?.slice(1), ["3.7", "1.8"]);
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
  for (const dropped of ["gates", "repeated-gates", "review-agents"]) {
    assert.match(text, new RegExp(`^\\| all ${keeping} without \`between-sessions\`, and \`${dropped}\` \\| 100 % \\|`, "m"));
  }
  assert.match(text, new RegExp(`^\\| Left out of the ${keeping} that keep every check \\| Stage minutes left at 100 % \\(median / p90\\) \\|$`, "m"));
  for (const { id } of LEVERS.filter((l) => l.keepsChecks)) assert.ok(row(text, `\`${id}\``), id);
});

test("the between table says how much of the time lies between two sessions the driver started", () => {
  const hour = 3_600_000;
  const piece = (lane, layer, label, from, to) => ({ lane, layer, label, start: from * hour, end: to * hour });
  const run = (first) => ({
    runId: "x", mined: { stages: {} }, timeline: { lanes: [{ id: "a", kind: first }, { id: "b", kind: "driven" }] },
    path: [piece("a", "model", "text", 0, 1), piece("person", "person", "between sessions", 1, 3), piece("b", "model", "text", 3, 4)],
  });
  assert.match(TABLES.between({ runs: [run("driven")] }), /^Between two sessions the execution driver started: 2\.0 of 2\.0 hours\.$/m);
  assert.match(TABLES.between({ runs: [run("main")] }), /^Between two sessions the execution driver started: 0\.0 of 2\.0 hours\.$/m);
});

test("captured commands are timed by repo and kind from the capture files that are left, up to the date bound", () => {
  const dir = makeTempDir("perf-captures-");
  const capture = (name, ms) => writeFileSync(join(dir, name), `# devcycle-cmd: npm test\nok\n# devcycle-duration-ms: ${ms}\n# exit 0\n`);
  capture("1-before.txt", 2000);
  capture("2-before-round-1.txt", 4000);
  capture("1-after.txt", 3000);
  capture("1-red.txt", 500);
  capture("1-gate.txt", 100_000);
  capture("1-early-gate.txt", 120_000);
  capture("base-gate.txt", 90_000);
  capture("3-after.txt", 999_000);
  utimesSync(join(dir, "3-after.txt"), new Date(), new Date(Date.parse("2030-01-01T00:00:00Z")));
  writeFileSync(join(dir, "4-after.txt"), "# devcycle-cmd: npm test\nstill running\n");
  writeFileSync(join(dir, "note.txt"), "no header");
  const text = renderCaptures({ "app X": [dir, join(dir, "gone")] }, Date.parse("2029-01-01T00:00:00Z"));
  assert.deepEqual(cells(text, "app X"), ["app X", "before", "2", "3.0", "4.0"]);
  const kinds = text.split("\n").filter((line) => line.startsWith("| app X |")).map((line) => line.split("|").slice(2, 5).map((c) => c.trim()).join(" "));
  assert.deepEqual(kinds, ["before 2 3.0", "after 1 3.0", "red 1 0.5", "whole gate at commit 1 100.0", "early whole gate 1 120.0", "base whole gate 1 90.0"]);
});

const block = (ms, exit = 0) => `# devcycle-cmd: npm test\nok\n# devcycle-duration-ms: ${ms}\n# exit ${exit}\n`;
const EARLY_LINE = "# devcycle-proof-early: sha=0123abc\n";
const captureRows = (files) => {
  const dir = makeTempDir("perf-captures-");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return renderCaptures({ "app X": [dir] }).split("\n").filter((line) => line.startsWith("| app X |"))
    .map((line) => line.split("|").slice(2, 6).map((c) => c.trim()).join(" "));
};

test("a capture file that holds a red run and its rerun gives both runs, not the first alone", () => {
  assert.deepEqual(captureRows({ "base-gate.txt": `${block(138_000, 1)}\n${block(65_000)}` }), ["base whole gate 2 101.5 138.0"]);
});

test("the early run a commit's gate file holds counts once, as the early one", () => {
  assert.deepEqual(captureRows({
    // Task 1's commit used the green early run; task 2's found it red and ran the gate again.
    "1-early-gate.txt": block(100_000),
    "1-gate.txt": `${block(100_000)}${EARLY_LINE}`,
    "2-early-gate.txt": block(300_000, 1),
    "2-gate.txt": `${block(300_000, 1)}\n${block(105_000)}`,
    // Marked as an early run whose own file was since written again.
    "3-gate.txt": `${block(70_000)}${EARLY_LINE}`,
  }), ["whole gate at commit 1 105.0 105.0", "early whole gate 2 200.0 300.0"]);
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

test("the tests table names who ran each test command and how wide, and adds up to the label's path time", () => {
  const text = report("tests");
  assert.deepEqual(cells(text, "implementers"), ["implementers", "whole suite or gate", "1", "1", "0.0", "100.0 %", "1.2 / 1.2"]);
  assert.equal(text.split("\n").filter((line) => /^\| (coordinator|reviewers|other agents) \|/.test(line)).length, 0);
});

test("a background test run counts for the thread that started it, once, also when a timeout moved it there", () => {
  const seg = (start, end, extra = {}) => ({ start, end, layer: "tools", label: "tests and builds", meta: {}, ...extra });
  const call = (start, end, width, background = false) => ({ start, end, label: "tests and builds", width, background });
  const lanes = [
    { id: "main", kind: "main", role: null, segments: [], calls: [call(0, 600_000, "whole")] },
    { id: "task-1", kind: "task", role: null, segments: [seg(0, 900_000)], calls: [call(0, 900_000, "whole", true)] },
    { id: "agent-1", kind: "agent", role: "devcycle:task-reviewer", segments: [], calls: [] },
    { id: "task-2", kind: "task", role: null, segments: [seg(0, 60_000)], calls: [call(0, 60_000, "named", true)] },
  ];
  const links = [["main", "task-1"], ["agent-1", "task-2"]].map(([from, to]) => ({ kind: "launch", from: { lane: from, at: 0 }, to: { lane: to, at: 0 } }));
  const text = TABLES.tests({ runs: [{ timeline: { lanes, links }, path: [{ ...seg(0, 900_000), lane: "task-1" }] }] });
  assert.deepEqual(cells(text, "coordinator"), ["coordinator", "whole suite or gate", "1", "1", "0.3", "100.0 %", "15.0 / 15.0"]);
  assert.deepEqual(cells(text, "reviewers"), ["reviewers", "named files or tests", "1", "1", "0.0", "0.0 %", "1.0 / 1.0"]);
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
