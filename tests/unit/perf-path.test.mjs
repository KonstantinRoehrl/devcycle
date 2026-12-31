import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { hashSession } from "../../src/core/run-store.mjs";
import { DEFINITIONS, mineRun } from "../../scripts/perf-mine.mjs";
import { buildTimeline } from "../../scripts/perf-timeline.mjs";
import { LEVERS, criticalPath, namedLevers, pathErrors, pathTable, renderPath, replay, savedBy, whatIf } from "../../scripts/perf-path.mjs";
import { AGENT, MAIN, ROWS, RUN, prompt, req, s, said } from "./perf-timeline-fixture.mjs";
import "./helpers.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "perf-baseline.mjs");
const seg = (start, end, layer, label, awaits) => ({ start, end, layer, label, meta: {}, ...(awaits ? { awaits: { found: "recorded", delayMs: 0, ...awaits } } : {}) });
const link = (from, a, to, b, kind) => ({ from: { lane: from, at: a }, to: { lane: to, at: b }, kind, found: "recorded" });
// main works 0-10, launches A (a gate, 10-40) and B (tests, 10-30), waits for both, is told about A 2 late, ends at 50.
const TWO = {
  runId: "x", start: 0, end: 50, unknown: [],
  lanes: [
    { id: "main", kind: "main", calls: [], segments: [seg(0, 10, "tools", "other shell"), seg(10, 30, "wait", "wait", { lane: "B" }), seg(30, 42, "wait", "wait", { lane: "A", delayMs: 2 }), seg(42, 50, "model", "text")] },
    { id: "A", kind: "task", calls: [], segments: [seg(10, 40, "tools", "gate")] },
    { id: "B", kind: "task", calls: [], segments: [seg(10, 30, "tools", "tests and builds")] },
  ],
  links: [link("main", 10, "A", 10, "launch"), link("main", 10, "B", 10, "launch"), link("A", 40, "main", 42, "handback"), link("B", 30, "main", 30, "handback")],
};
const lever = (label) => ({ id: label, title: label, keepsChecks: true, match: (g) => g.label === label });
const contiguous = (path, start, end) => {
  assert.ok(path.length, "an empty path");
  assert.equal(path[0].start, start);
  assert.equal(path.at(-1).end, end);
  for (let i = 1; i < path.length; i += 1) assert.equal(path[i].start, path[i - 1].end, `piece ${i}`);
};

test("the path follows the work a wait was for, and is in one place at any moment", () => {
  assert.deepEqual(criticalPath(TWO).map((p) => [p.lane, p.start, p.end, p.layer]), [
    ["main", 0, 10, "tools"], ["A", 10, 40, "tools"], ["main", 40, 42, "harness"], ["main", 42, 50, "model"],
  ]);
});

test("on a whole run the path goes through the agent, the gate and the person's lane, with no hole", () => {
  const run = buildTimeline(RUN);
  const path = criticalPath(run);
  contiguous(path, run.start, run.end);
  assert.deepEqual([...new Set(path.map((p) => p.lane))], ["session-1", "agent-ag1", "task-t1", "person", "session-2"]);
  assert.deepEqual(path.filter((p) => p.layer === "harness" && ["start-up", "late notice"].includes(p.label)).map((p) => [p.label, (p.end - p.start) / 1000]),
    [["start-up", 2], ["late notice", 2], ["late notice", 1]]);
  assert.deepEqual([...new Set(path.map((p) => p.found))].sort(), ["inferred", "recorded"]);
  assert.equal(path.find((p) => p.lane === "person").found, "inferred");
});

test("work already done before a wait began leaves the wait a late notice on the waiting lane", () => {
  const done = { ...TWO, end: 45, lanes: [{ ...TWO.lanes[0], segments: [seg(0, 20, "tools", "other shell"), seg(20, 45, "wait", "wait", { lane: "A", delayMs: 33 })] }, { ...TWO.lanes[1], segments: [seg(10, 12, "tools", "gate")] }], links: [TWO.links[0]] };
  assert.deepEqual(criticalPath(done).map((p) => [p.lane, p.start, p.end, p.label]), [
    ["main", 0, 20, "other shell"], ["main", 20, 45, "late notice"],
  ]);
  assert.equal(replay(done, () => 1), 45);
});

test("a wait whose work was done before it began still cannot end, when replayed, before that work does", () => {
  const done = { ...TWO, end: 45, lanes: [{ ...TWO.lanes[0], segments: [seg(0, 20, "tools", "other shell"), seg(20, 45, "wait", "wait", { lane: "A", delayMs: 33 })] }, { ...TWO.lanes[1], segments: [seg(10, 12, "tools", "gate")] }], links: [] };
  assert.equal(savedBy(done, [lever("other shell"), lever("late notice")], 1), 33);
  assert.equal(savedBy(done, [lever("late notice")], 1), 25);
});

test("a wait on a lane that is not there, or a lane nothing launched, is unexplained", () => {
  const lost = { ...TWO, links: [] , lanes: [{ ...TWO.lanes[0], segments: [seg(0, 10, "tools", "other shell"), seg(10, 50, "wait", "wait", { lane: "gone" })] }] };
  assert.deepEqual(criticalPath(lost).map((p) => [p.start, p.end, p.layer]), [[0, 10, "tools"], [10, 50, "unexplained"]]);
  const loose = { ...TWO, links: [TWO.links[2]] };
  contiguous(criticalPath(loose), 0, 50);
  assert.deepEqual(criticalPath(loose).map((p) => [p.lane, p.start, p.end, p.layer])[0], ["main", 0, 10, "tools"]);
  assert.equal(replay(loose, () => 1), 50);
});

test("a watcher seen before the session it watches had started goes on with what ended before, never in a circle", () => {
  const watched = {
    runId: "d", start: 0, end: 100, unknown: [],
    lanes: [
      { id: "main", kind: "main", calls: [], segments: [seg(0, 10, "tools", "other shell"), seg(10, 100, "wait", "background task", { lane: "watch" })] },
      { id: "watch", kind: "task", calls: [], segments: [seg(10, 100, "wait", "poll", { lane: "second", delayMs: 10, found: "inferred" })] },
      { id: "first", kind: "driven", calls: [], segments: [seg(20, 45, "model", "thinking")] },
      { id: "second", kind: "driven", calls: [], segments: [seg(50, 90, "model", "thinking")] },
    ],
    links: [link("main", 10, "watch", 10, "launch"), link("main", 20, "first", 20, "session"), link("main", 50, "second", 50, "session")],
  };
  assert.deepEqual(criticalPath(watched).map((p) => [p.start, p.end, p.layer]), [
    [0, 10, "tools"], [10, 20, "unexplained"], [20, 45, "model"], [45, 50, "unexplained"], [50, 90, "model"], [90, 100, "harness"],
  ]);
  assert.equal(replay(watched, () => 1), 100);
});

test("replaying with nothing changed returns the recorded length", () => {
  assert.equal(replay(TWO, () => 1), 50);
  const run = buildTimeline(RUN);
  assert.equal(replay(run, () => 1), run.end - run.start);
});

test("off-path work saves nothing, on-path work saves only down to the next longest branch", () => {
  assert.equal(savedBy(TWO, [lever("tests and builds")], 1), 0);
  assert.equal(savedBy(TWO, [lever("gate")], 1), 12);
  assert.equal(savedBy(TWO, [lever("gate")], 0.25), 7.5);
});

test("levers applied together are replayed together, never added up", () => {
  assert.equal(savedBy(TWO, [lever("gate"), lever("tests and builds")], 1), 30);
});

test("a poll shrinks with the work it polls and keeps its delay", () => {
  const poll = { ...TWO, lanes: [{ ...TWO.lanes[0], segments: [seg(0, 10, "tools", "other shell"), seg(10, 45, "wait", "wait", { lane: "A", delayMs: 5, found: "inferred" })] }, TWO.lanes[1]], links: [TWO.links[0], link("A", 40, "main", 45, "poll")], end: 45 };
  assert.equal(savedBy(poll, [lever("gate")], 1), 30);
});

test("start-up and late notices are saved as their own classes", () => {
  const late = { ...TWO, lanes: [TWO.lanes[0], { ...TWO.lanes[1], segments: [seg(14, 40, "tools", "gate")] }, TWO.lanes[2]], links: [link("main", 10, "A", 14, "launch"), ...TWO.links.slice(1)] };
  assert.equal(savedBy(late, [lever("start-up")], 1), 4);
  assert.equal(savedBy(TWO, [lever("late notice")], 1), 2);
});

test("whatIf reports each lever at each share, checks kept or dropped", () => {
  assert.deepEqual(whatIf(TWO, [lever("gate")], [0.25, 0.5, 1]), [{ id: "gate", keepsChecks: true, saved: [7.5, 12, 12] }]);
  assert.ok(LEVERS.length >= 10);
  assert.ok(LEVERS.some((l) => !l.keepsChecks));
  assert.equal(new Set(LEVERS.map((l) => l.id)).size, LEVERS.length);
});

const gates = (...tasks) => ({
  runId: "g", start: 0, end: 10 * tasks.length, unknown: [], links: [],
  lanes: [{
    id: "main", kind: "main",
    segments: tasks.map((_, i) => seg(10 * i, 10 * i + 10, "tools", "gate")),
    calls: tasks.map((task, i) => ({ start: 10 * i, end: 10 * i + 10, label: "gate", script: "capture-evidence", task, failed: false })),
  }],
});

test("a repeated gate run is every run of a task after its first", () => {
  assert.equal(savedBy(gates("1", "2", "1", "1"), namedLevers(["repeated-gates"]), 1), 20);
});

test("a gate run that spans several calls is one run, repeated or not as a whole", () => {
  const run = gates("1", "1", "1", "1");
  const [first, , third] = run.lanes[0].calls;
  for (const call of [first, third]) Object.assign(call, { task: null, unfinishedTask: "1" });
  assert.equal(savedBy(run, namedLevers(["repeated-gates"]), 1), 20);
});

test("the devcycle set keeps repo code, tests and the run's last gate", () => {
  const run = gates("1", "2");
  run.lanes[0].segments.push(seg(20, 30, "tools", "edit"), seg(30, 40, "tools", "tests and builds"), seg(40, 50, "model", "thinking"));
  run.lanes[0].segments[2].meta = { target: "code" };
  assert.equal(savedBy({ ...run, end: 50 }, namedLevers(["devcycle"]), 1), 20);
  assert.throws(() => namedLevers(["nope"]), /unknown lever nope/);
});

test("per stage the rows add up to wall-clock, and to agent-active through the user-wait row", () => {
  const mined = mineRun({ ...RUN, label: "devcycle" });
  const { stages, outsideMs } = pathTable(buildTimeline(RUN), mined);
  const { execution } = stages;
  assert.ok(execution, "no execution stage");
  const total = execution.rows.reduce((n, r) => n + r.ms, 0);
  assert.equal(total, mined.stages.execution.wallMs);
  assert.equal(execution.overlapMs, 50_000);
  assert.equal(execution.personMs, 25_000);
  assert.equal(total - execution.personMs - execution.overlapMs, mined.stages.execution.agentActiveMs);
  assert.equal(execution.agentActiveMs, 165_000);
  assert.equal(execution.unexplainedMs, 0);
  assert.equal(outsideMs, 0);
  assert.deepEqual(pathErrors(pathTable(buildTimeline(RUN), mined), mined), []);
});

test("a gap nothing explains is its own row, not a neighbour's", () => {
  const gap = { ...TWO, lanes: [{ ...TWO.lanes[0], segments: [seg(0, 10, "tools", "other shell"), seg(10, 50, "unexplained", "unexplained")] }], links: [] };
  const mined = { stages: { execution: { windows: [[0, 50]], waitSpans: [], wallMs: 50, agentActiveMs: 50 } } };
  assert.equal(pathTable(gap, mined).stages.execution?.unexplainedMs, 40);
});

test("window time the run has no record of is a row, session time outside every window is counted, and an unread wait stays unknown", () => {
  const mined = { stages: { execution: { windows: [[20, 80]], waitSpans: null, wallMs: 60, agentActiveMs: null } } };
  const table = pathTable(TWO, mined);
  const { execution } = table.stages;
  assert.ok(execution, "no execution stage");
  assert.deepEqual(execution.rows.filter((r) => r.label === "no transcript record"), [{ layer: "unexplained", label: "no transcript record", ms: 30 }]);
  assert.deepEqual([execution.personMs, execution.overlapMs, execution.agentActiveMs, execution.unexplainedMs], [null, null, null, 30]);
  assert.deepEqual([table.outsideMs, table.lengthMs], [20, 50]);
});

test("beside the path, each minute is labelled once by priority and without links", () => {
  // Off the path, lane B thinks while the path waits for the gate: by priority that time is the model's.
  const busy = { ...TWO, lanes: [TWO.lanes[0], TWO.lanes[1], { ...TWO.lanes[2], segments: [seg(10, 30, "model", "thinking")] }] };
  const mined = { stages: { execution: { windows: [[0, 60]], waitSpans: [], wallMs: 60, agentActiveMs: 60 } } };
  const table = pathTable(busy, mined);
  const labelled = Object.fromEntries((table.stages.execution.priorityRows ?? []).map((r) => [`${r.layer} | ${r.label}`, r.ms]));
  assert.deepEqual(labelled, {
    "model | thinking": 20, "tools | gate": 10, "tools | other shell": 10, "model | text": 8, "wait | wait": 2, "unexplained | no transcript record": 10,
  });
  const path = Object.fromEntries(table.stages.execution.rows.map((r) => [`${r.layer} | ${r.label}`, r.ms]));
  assert.equal(path["tools | gate"], 30);
  const out = renderPath({ path: criticalPath(busy), pathTable: table, mined, shares: [1], whatIf: [], joint: null });
  assert.match(out, /^\| Stage \| Layer \| Label \| Critical-path minutes \| Minutes labelled by priority \|$/m);
  assert.ok(DEFINITIONS.includes("- **Priority label.**"));
});

test("by priority a wait that only points at another lane is outranked by what that lane was doing", () => {
  const stuck = { ...TWO, end: 30, links: [], lanes: [
    { id: "main", kind: "main", calls: [], segments: [seg(0, 30, "wait", "driven session", { lane: "driven" })] },
    { id: "driven", kind: "driven", calls: [], segments: [seg(0, 10, "wait", "API retries"), seg(10, 20, "tools", "poll")] },
  ] };
  const mined = { stages: { execution: { windows: [[0, 30]], waitSpans: [], wallMs: 30, agentActiveMs: 30 } } };
  assert.deepEqual(Object.fromEntries(pathTable(stuck, mined).stages.execution.priorityRows.map((r) => [`${r.layer} | ${r.label}`, r.ms])),
    { "wait | API retries": 10, "tools | poll": 10, "wait | driven session": 10 });
});

test("a stage whose rows do not add up to mine's figures is an error", () => {
  const mined = { stages: { execution: { windows: [[0, 50]], waitSpans: [], wallMs: 50, agentActiveMs: 44 } } };
  assert.match(pathErrors(pathTable(TWO, mined), mined).join(), /execution/);
});

test("the report's definitions name the critical path, links, the unexplained share and the what-if replay", () => {
  for (const term of ["Critical path", "`link`", "`unexplained`", "What-if", "cap on parallel agents", "machine load"]) assert.ok(DEFINITIONS.includes(term), term);
});

test("cli timeline prints the per-stage critical path, the what-if table and a joint replay", () => {
  const home = makeTempDir("perf-path-");
  const project = join(home, "config", "projects", "-repo");
  const runs = join(home, "runs", "devcycle-cc59abf5");
  mkdirSync(project, { recursive: true });
  mkdirSync(runs, { recursive: true });
  const lines = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
  writeFileSync(join(project, "s-one.jsonl"), lines(MAIN));
  mkdirSync(join(project, "s-one", "subagents"), { recursive: true });
  writeFileSync(join(project, "s-one", "subagents", "agent-ag1.jsonl"), lines(AGENT));
  writeFileSync(join(runs, "r1.jsonl"), lines([...ROWS, { kind: "session", runId: "r1", sessionHash: hashSession("s-one"), driven: false }]));
  const cli = (...args) => spawnSync(process.execPath, [CLI, "timeline", ...args], { encoding: "utf8" });
  const source = ["--run", "r1", "--runs-dir", join(home, "runs"), "--config-dir", join(home, "config")];
  const bare = cli("--sessions", join(project, "s-one.jsonl"));
  assert.equal(bare.status, 0, bare.stderr);
  assert.match(bare.stdout, /^\| session \| /m);
  const out = cli(...source, "--levers", "gates,late-notices");
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^## Critical path per stage/m);
  assert.match(out.stdout, /^\| Stage \| Layer \| Label \| Critical-path minutes \| Minutes labelled by priority \|$/m);
  assert.match(out.stdout, /^## What a change would save/m);
  assert.match(out.stdout, /^\| gates \| no \|/m);
  assert.match(out.stdout, /^## Joint replay of gates, late-notices/m);
  assert.match(out.stdout, /Unexplained share of the critical path: 0\.0%/);
  const json = JSON.parse(cli(...source, "--json", "--levers", "devcycle").stdout);
  assert.equal(json.pathTable.lengthMs, json.end - json.start);
  assert.equal(json.criticalPath[0].start, s(0));
  assert.equal(json.whatIf.length, LEVERS.length);
  assert.deepEqual(json.joint.levers, ["devcycle"]);
  assert.equal(cli(...source, "--levers", "nope").status, 2);
});

test("cli timeline reads plain session files with mine's loader for the figures it heads as mine's", () => {
  const home = makeTempDir("perf-path-");
  const write = (name, records) => {
    writeFileSync(join(home, name), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
    return join(home, name);
  };
  // A session lasts to its last record for mine, this `system` one included, so the wait after it is 10 s.
  const first = write("s-first.jsonl", [prompt(0), req(0, "r"), said(10, "r"), { type: "system", subtype: "turn_duration", timestamp: new Date(s(90)).toISOString() }]);
  const second = write("s-second.jsonl", [prompt(100), req(100, "r2"), said(110, "r2")]);
  const out = spawnSync(process.execPath, [CLI, "timeline", "--sessions", `${first},${second}`, "--json"], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(JSON.parse(out.stdout).pathTable.stages.session.agentActiveMs, 100_000);
});
