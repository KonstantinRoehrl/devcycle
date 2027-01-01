import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { hashSession } from "../../src/core/run-store.mjs";
import { buildTimeline, classifyCommand, loadRun, loadSessions } from "../../scripts/perf-timeline.mjs";
import { testWidth } from "../../scripts/test-width.mjs";
import { DEFINITIONS } from "../../scripts/perf-mine.mjs";
import { LEVERS, criticalPath, namedLevers, savedBy } from "../../scripts/perf-path.mjs";
import { traceEvents } from "../../scripts/perf-trace.mjs";
import { MAIN, PLUGIN, ROWS, RUN, T0, enqueued, notified, only, prompt, req, res, runStore, s, said, think, use } from "./perf-timeline-fixture.mjs";
import "./helpers.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "perf-baseline.mjs");
const lane = (t, id) => t.lanes.find((l) => l.id === id);
const shape = (l) => l.segments.map((g) => [g.layer, g.label, (g.end - g.start) / 1000]);

test("one request splits into first byte, thinking and tool input, then the tool and the harness gap", () => {
  const t = buildTimeline(only([
    prompt(0), req(0, "r"), think(10, "r", 0, 7000), use(14, "r", 1, "c", "Bash", { command: "ls" }, 4000), res(20, "c"),
    req(21, "r2"), said(24, "r2"),
  ]));
  assert.deepEqual(shape(lane(t, "session-1")), [
    ["model", "first byte", 3], ["model", "thinking", 7], ["model", "tool input", 4], ["tools", "other shell", 6],
    ["harness", "result to next request", 1], ["model", "undivided", 3],
  ]);
});

test("a missing timing field leaves the request undivided and is reported, never read as 0", () => {
  const t = buildTimeline(only([prompt(0), req(0, "r"), think(10, "r", 0), said(12, "r", 1)]));
  assert.deepEqual(shape(lane(t, "session-1")), [["model", "undivided", 12]]);
  assert.deepEqual(t.unknown, ["thinkingDurationMs"]);
});

test("segments of a lane are back to back and never overlap", () => {
  for (const l of buildTimeline(RUN).lanes.filter((x) => x.id !== "person"))
    for (let i = 1; i < l.segments.length; i += 1) assert.equal(l.segments[i].start, l.segments[i - 1].end, `${l.id} segment ${i}`);
});

test("a background gate is its own lane, and the session waits for it with the notice's delay", () => {
  const t = buildTimeline(RUN);
  assert.deepEqual(shape(lane(t, "task-t1")), [["tools", "gate", 94]]);
  const wait = lane(t, "session-1").segments.find((g) => g.awaits?.lane === "task-t1");
  assert.deepEqual([wait.layer, wait.start, wait.end, wait.awaits.delayMs, wait.awaits.found], ["wait", s(110), s(201), 1000, "recorded"]);
});

test("an agent is linked at both ends, and a question to the person", () => {
  const t = buildTimeline(RUN);
  const kinds = t.links.map((l) => `${l.kind} ${l.from.lane}>${l.to.lane} ${l.found}`);
  for (const link of [
    "launch session-1>agent-ag1 recorded", "handback agent-ag1>session-1 recorded",
    "question session-1>person recorded", "answer person>session-1 recorded", "session person>session-2 inferred",
  ]) assert.ok(kinds.includes(link), `${link} in ${kinds.join(", ")}`);
  assert.deepEqual(shape(lane(t, "person")), [["person", "answer", 50], ["person", "between sessions", 25]]);
});

test("a polling command waits for the background task that ends inside it, by inference", () => {
  const poll = { command: "until [ -f done ]; do sleep 5; done" };
  const t = buildTimeline(only([
    ...MAIN.slice(0, MAIN.findIndex((r) => r.id === "r5")),
    req(108, "r5"), use(110, "r5", 0, "p", "Bash", poll, 1000), { type: "queue-operation", operation: "enqueue", timestamp: new Date(s(200)).toISOString(), content: "<task-id>t1</task-id>" },
    res(204, "p"), req(205, "r6"), said(206, "r6"),
  ]));
  const wait = lane(t, "session-1").segments.find((g) => g.awaits?.lane === "task-t1");
  assert.deepEqual([wait.end, wait.awaits.delayMs, wait.awaits.found], [s(204), 4000, "inferred"]);
});

const handedBack = (sec, agentId) => ({ type: "user", isMeta: true, timestamp: new Date(s(sec)).toISOString(), origin: { kind: "peer", handback: true, senderTaskId: agentId }, message: { role: "user", content: "secret report" } });

test("an agent's report that arrives as a message ends the wait for that agent", () => {
  const run = only([...MAIN.slice(0, MAIN.findIndex((r) => r.type === "queue-operation")), handedBack(95, "ag1"), req(96, "r4"), said(97, "r4")]);
  run.sessions[0].subagents = [{ agentId: "ag1", records: [prompt(7), req(8, "a1"), said(90, "a1")] }];
  const t = buildTimeline(run);
  const wait = lane(t, "session-1").segments.find((g) => g.awaits?.lane === "agent-ag1");
  assert.deepEqual([wait.layer, wait.end, wait.awaits.delayMs], ["wait", s(95), 5000]);
  assert.ok(t.links.some((l) => l.kind === "handback" && l.to.at === s(95)));
});

test("a resumed agent's later report is waited for from its latest work, not its first notice", () => {
  const run = only([
    ...MAIN.slice(0, MAIN.findIndex((r) => r.id === "r4")), said(104, "r3b"),
    handedBack(300, "ag1"), req(301, "r7"), said(302, "r7"),
  ]);
  run.sessions[0].subagents = [{ agentId: "ag1", records: [prompt(7), req(8, "a1"), said(90, "a1"), prompt(110), req(111, "a2"), said(298, "a2")] }];
  const waits = lane(buildTimeline(run), "session-1").segments.filter((g) => g.awaits?.lane === "agent-ag1");
  assert.deepEqual([waits.at(-1).end, waits.at(-1).awaits.delayMs], [s(300), 2000]);
});

test("a wait cut by hooks is carried by its longest piece, and the call's other piece stays the call", () => {
  const hook = { type: "attachment", timestamp: new Date(s(204)).toISOString(), attachment: { durationMs: 1000, hookEvent: "PostToolUse" } };
  const t = buildTimeline(only([
    ...MAIN.slice(0, MAIN.findIndex((r) => r.id === "r5")),
    req(108, "r5"), use(110, "r5", 0, "p", "Bash", { command: "sleep 100" }, 1000), { type: "queue-operation", operation: "enqueue", timestamp: new Date(s(200)).toISOString(), content: "<task-id>t1</task-id>" },
    hook, res(205, "p"),
  ]));
  assert.deepEqual(shape(lane(t, "session-1")).slice(-3), [["wait", "poll", 93], ["hooks", "PostToolUse", 1], ["tools", "poll", 1]]);
});

test("a background command that only polls waits for what ends inside it", () => {
  const t = buildTimeline(only([
    prompt(0), req(0, "r"), use(5, "r", 0, "g", "Bash", { command: "npm test", run_in_background: true }, 1000), res(6, "g", { backgroundTaskId: "work" }),
    use(7, "r", 1, "w", "Bash", { command: "until [ -f done ]; do sleep 5; done", run_in_background: true }, 1000), res(8, "w", { backgroundTaskId: "watch" }),
    { type: "queue-operation", operation: "enqueue", timestamp: new Date(s(60)).toISOString(), content: "<task-id>work</task-id>" },
    { type: "queue-operation", operation: "enqueue", timestamp: new Date(s(64)).toISOString(), content: "<task-id>watch</task-id>" },
  ]));
  const [wait] = lane(t, "task-watch").segments;
  assert.deepEqual([wait.layer, wait.awaits.lane, wait.awaits.delayMs, wait.awaits.found], ["wait", "task-work", 4000, "inferred"]);
});

test("a monitor is a background task too, and its notice ends the wait for it", () => {
  const notice = "<task-notification>\n<task-id>mon</task-id>\n<event>secret line</event>\n</task-notification>";
  const t = buildTimeline(only([
    prompt(0), req(0, "r"), use(5, "r", 0, "m", "Monitor", { command: "gh run watch 12" }, 1000), res(6, "m", { taskId: "mon" }),
    req(7, "r2"), said(10, "r2"),
    { type: "queue-operation", operation: "enqueue", timestamp: new Date(s(60)).toISOString(), content: notice },
    { type: "user", timestamp: new Date(s(61)).toISOString(), origin: { kind: "task-notification" }, message: { role: "user", content: notice } },
    req(62, "r3"), said(63, "r3"),
  ]));
  assert.deepEqual(shape(lane(t, "task-mon")), [["tools", "ci", 55]]);
  const wait = lane(t, "session-1").segments.find((g) => g.awaits?.lane === "task-mon");
  assert.deepEqual([wait.layer, wait.end - wait.start, wait.awaits.delayMs], ["wait", 51_000, 1000]);
});

test("a subagent's background command is a lane although its result carries only the harness's text", () => {
  const moved = "secret output\nCommand did not complete within its 600s timeout and was moved to the background (ID: slow). It is still running.";
  const started = "Command running in background with ID: quick. Output is being written to: /tmp/x.";
  const text = (sec, id, content) => ({ type: "user", timestamp: new Date(s(sec)).toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });
  const ended = (sec, id) => ({ type: "queue-operation", operation: "enqueue", timestamp: new Date(s(sec)).toISOString(), content: `<task-id>${id}</task-id>` });
  const home = makeTempDir("perf-timeline-");
  const file = join(home, "s-two.jsonl");
  writeFileSync(file, [
    prompt(0), req(0, "r"), use(5, "r", 0, "a", "Bash", { command: "npm test" }, 1000), text(605, "a", moved),
    req(606, "r2"), use(607, "r2", 0, "b", "Bash", { command: "gh run watch 12", run_in_background: true }, 500), text(608, "b", started),
    ended(700, "slow"), ended(710, "quick"),
  ].map((r) => JSON.stringify(r)).join("\n"));
  const t = buildTimeline(only(JSON.parse(`[${readFileSync(file, "utf8").split("\n").join(",")}]`)));
  assert.deepEqual([shape(lane(t, "task-slow")), shape(lane(t, "task-quick"))], [[["tools", "tests and builds", 695]], [["tools", "ci", 103]]]);
  assert.deepEqual(buildTimeline(loadSessions([file])).lanes.map((l) => l.id), ["session-1", "task-slow", "task-quick"]);
});

test("a blocking command that was moved to the background is a wait on it, not a launch", () => {
  const records = [
    prompt(0), req(0, "r"), use(5, "r", 0, "a", "Bash", { command: "npm test" }, 1000), res(605, "a", { backgroundTaskId: "slow" }),
    req(606, "r2"), use(607, "r2", 0, "b", "Bash", { command: "npm test", run_in_background: true }, 500), res(608, "b", { backgroundTaskId: "asked" }),
    enqueued(700, "slow"), enqueued(710, "asked"), notified(701, "slow"), req(702, "r3"), said(703, "r3"),
  ];
  const home = makeTempDir("perf-timeline-");
  const file = join(home, "s-moved.jsonl");
  writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n"));
  for (const t of [buildTimeline(only(records)), buildTimeline(loadSessions([file]))]) {
    const main = lane(t, "session-1");
    const blocking = main.segments.find((g) => g.start === s(5));
    assert.deepEqual([blocking.layer, blocking.label, blocking.end, blocking.awaits],
      ["wait", "tests and builds", s(605), { lane: "task-slow", delayMs: 0, found: "recorded" }]);
    assert.deepEqual(main.calls.map((c) => [c.label, c.failed]), [["tests and builds", null], ["background launch", false]]);
    assert.deepEqual(shape(lane(t, "task-slow")), [["tools", "tests and builds", 695]]);
  }
});

test("an agent resumed in a later session keeps the work of both in one lane", () => {
  const session = (sessionHash, records, work) => ({ sessionHash, driven: false, records, subagents: [{ agentId: "ag1", records: work }] });
  const t = buildTimeline({ rows: ROWS, sessions: [
    session("h1", [prompt(0), req(1, "r1"), use(5, "r1", 0, "c", "Agent", {}, 1000), res(92, "c", { status: "completed", agentId: "ag1" })],
      [prompt(7), req(8, "a1"), said(90, "a1")]),
    session("h2", [prompt(299), req(300, "r2"), said(305, "r2"), handedBack(330, "ag1"), req(331, "r3"), said(332, "r3")],
      [prompt(300), req(301, "a2"), said(320, "a2")]),
  ] });
  const agent = lane(t, "agent-ag1");
  assert.deepEqual([agent.segments[0].start, agent.segments.at(-1).end], [s(7), s(320)]);
  const delays = ["session-1", "session-2"].map((id) => lane(t, id).segments.find((g) => g.awaits?.lane === "agent-ag1")?.awaits.delayMs);
  assert.deepEqual(delays, [2000, 10_000]);
});

test("a hand-back nothing records as delivered is inferred, and none reaches a session that had already ended", () => {
  const launch = (sec, id) => [use(sec, "r", 0, id, "Bash", { command: "npm test", run_in_background: true }, 1000), res(sec + 1, id, { backgroundTaskId: id })];
  const t = buildTimeline(only([prompt(0), req(0, "r"), ...launch(5, "early"), ...launch(7, "late"), enqueued(9, "early"), req(10, "r2"), said(20, "r2"), enqueued(60, "late")]));
  const back = t.links.filter((l) => l.kind === "handback").map((l) => [l.from.lane, l.to.at, l.found]);
  assert.deepEqual(back, [["task-early", s(9), "inferred"]]);
  const { traceEvents: events } = traceEvents(t);
  for (const end of events.filter((e) => e.ph === "f")) assert.ok(end.ts >= events.find((e) => e.ph === "s" && e.id === end.id).ts, `arrow ${end.id} runs backwards`);
});

test("a notice a subagent got only as a queued command is a recorded delivery", () => {
  const queued = { type: "attachment", timestamp: new Date(s(25)).toISOString(), attachment: { type: "queued_command", prompt: "<task-notification>\n<task-id>sub</task-id>\n</task-notification>" } };
  const work = [
    prompt(7), req(8, "a1"), use(10, "a1", 0, "g", "Bash", { command: "npm test", run_in_background: true }, 500), res(11, "g", { backgroundTaskId: "sub" }),
    req(12, "a2"), said(18, "a2"), enqueued(20, "sub"), queued, req(26, "a3"), said(50, "a3"),
  ];
  const home = makeTempDir("perf-timeline-");
  const file = join(home, "s-queued.jsonl");
  mkdirSync(join(home, "s-queued", "subagents"), { recursive: true });
  writeFileSync(file, JSON.stringify(prompt(0)) + "\n" + JSON.stringify(said(60, "r")));
  writeFileSync(join(home, "s-queued", "subagents", "agent-ag1.jsonl"), work.map((r) => JSON.stringify(r)).join("\n"));
  const run = only([prompt(0), said(60, "r")]);
  run.sessions[0].subagents = [{ agentId: "ag1", records: work }];
  for (const t of [buildTimeline(run), buildTimeline(loadSessions([file]))]) {
    const back = t.links.filter((l) => l.kind === "handback").map((l) => [l.from.lane, l.to.lane, l.to.at, l.found]);
    assert.deepEqual(back, [["task-sub", "agent-ag1", s(25), "recorded"]]);
  }
});

test("the report's definitions name the timeline's own layers and labels", () => {
  for (const term of ["harness", "first byte", "thinking", "tool input", "wait delay", "driven session"]) assert.ok(DEFINITIONS.includes(`\`${term}\``), term);
});

// An attended session's records over two driven sessions that only think, 20-100 and 130-300, each inside
// its own drive row.
const thinking = (sessionHash, from, to) => ({ sessionHash, driven: true, subagents: [], records: [prompt(from), req(from, "d"), think(to, "d", 0, (to - from) * 1000)] });
const overDrive = (records, windows = [[15, 120], [121, 320]]) => ({
  rows: [...ROWS, ...windows.map(([a, b]) => ({ kind: "drive", runId: "r1", startedAt: new Date(s(a)).toISOString(), endedAt: new Date(s(b)).toISOString() }))],
  sessions: [{ sessionHash: "h0", driven: false, records, subagents: [] }, thinking("h1", 20, 100), thinking("h2", 130, 300)],
});
const DRIVER = `node "${PLUGIN}/src/execute/drive-execution.mjs" --state /repo/.devcycle/state.md`;
const inBackground = (command) => [
  prompt(0), req(0, "r"), use(5, "r", 0, "drv", "Bash", { command, run_in_background: true }, 1000), res(6, "drv", { backgroundTaskId: "drv" }),
  req(7, "r2"), said(10, "r2"), enqueued(330, "drv"), notified(331, "drv"), req(332, "r3"), said(340, "r3"),
];
const pieces = (path) => path.map((p) => [p.lane, (p.start - T0) / 1000, (p.end - T0) / 1000, p.label]);
const saved = (timeline, id) => savedBy(timeline, namedLevers([id]), 1) / 1000;
const driverLane = (own) => [
  ["tools", own, 10], ["harness", "driver hand-over", 5], ["wait", "driven session", 80], ["harness", "driver hand-over", 30],
  ["wait", "driven session", 170], ["harness", "driver hand-over", 20], ["tools", own, 10],
];

test("a session idle through a drive waits for each driven session while it runs, so the path goes into them", () => {
  const t = buildTimeline(overDrive([prompt(0), req(0, "r"), said(10, "r"), prompt(400), req(400, "r2"), said(410, "r2")]));
  assert.deepEqual(shape(lane(t, "session-1")), [
    ["model", "undivided", 10], ["wait", "prompt", 5], ["harness", "driver hand-over", 5], ["wait", "driven session", 80],
    ["harness", "driver hand-over", 30], ["wait", "driven session", 170], ["harness", "driver hand-over", 20], ["wait", "prompt", 80], ["model", "undivided", 10],
  ]);
  assert.deepEqual(pieces(criticalPath(t)), [
    ["session-1", 0, 10, "undivided"], ["person", 10, 15, "prompt"], ["session-1", 15, 20, "driver hand-over"], ["session-2", 20, 100, "thinking"],
    ["session-3", 100, 130, "driver hand-over"], ["session-3", 130, 300, "thinking"], ["session-1", 300, 320, "driver hand-over"],
    ["person", 320, 400, "prompt"], ["session-1", 400, 410, "undivided"],
  ]);
  assert.deepEqual([saved(t, "driver-hand-over"), saved(t, "thinking")], [55, 250]);
  assert.ok(t.links.some((l) => l.kind === "session" && l.from.lane === "session-2" && l.to.lane === "session-3"), "the driver went straight on");
});

test("the driver run or watched as a background command waits for each driven session, and hands over between them", () => {
  for (const [command, own] of [[DRIVER, "devcycle script"], [`${DRIVER} --wait`, "poll"]]) {
    const t = buildTimeline(overDrive(inBackground(command)));
    assert.deepEqual(shape(lane(t, "task-drv")), driverLane(own));
    assert.deepEqual(pieces(criticalPath(t)).filter(([id]) => id !== "session-1"), [
      ["task-drv", 5, 15, own], ["task-drv", 15, 20, "driver hand-over"], ["session-2", 20, 100, "thinking"],
      ["session-3", 100, 130, "driver hand-over"], ["session-3", 130, 300, "thinking"],
      ["task-drv", 300, 320, "driver hand-over"], ["task-drv", 320, 330, own],
    ]);
    assert.deepEqual([saved(t, "driver-hand-over"), saved(t, "thinking")], [55, 250]);
  }
});

test("a session blocked on the driver's watcher waits for the driven sessions, not for whatever else ended inside it", () => {
  const t = buildTimeline(overDrive([prompt(0), req(0, "r"), use(5, "r", 0, "w", "Bash", { command: `${DRIVER} --wait` }, 1000), res(330, "w"), req(331, "r2"), said(340, "r2")]));
  assert.deepEqual(shape(lane(t, "session-1")).slice(2, 9), driverLane("poll"));
});

test("a poll inside a driven session never waits for the driver's watcher, which is waiting for that session", () => {
  const run = overDrive([prompt(0), req(0, "r"), use(5, "r", 0, "drv", "Bash", { command: `${DRIVER} --wait`, run_in_background: true }, 1000), res(6, "drv", { backgroundTaskId: "drv" }), enqueued(200, "drv")]);
  run.sessions = [run.sessions[0], { sessionHash: "h1", driven: true, subagents: [], records: [prompt(20), req(20, "d"), use(25, "d", 0, "p", "Bash", { command: "sleep 200" }, 1000), res(250, "p")] }];
  assert.deepEqual(shape(lane(buildTimeline(run), "session-2")).at(-1), ["tools", "poll", 225]);
});

test("a session the driver started after waiting outside its drive rows still moves with the one before it", () => {
  const t = buildTimeline(overDrive(inBackground(DRIVER), [[15, 110], [125, 320]]));
  assert.ok(t.links.some((l) => l.kind === "session" && l.from.lane === "task-drv" && l.to.lane === "session-3"));
  assert.equal(saved(t, "thinking"), 250);
});

test("a gap nothing explains stays unexplained", () => {
  const t = buildTimeline(only([prompt(0), req(0, "r"), said(10, "r"), req(100, "r2"), said(104, "r2")]));
  assert.deepEqual(shape(lane(t, "session-1"))[1], ["unexplained", "unexplained", 90]);
});

test("commands are classed by what they run", () => {
  for (const [command, label] of [
    [`node "${PLUGIN}/scripts/capture-evidence.mjs" --task 1`, "gate"],
    [`node "${PLUGIN}/src/execute/task-verdict.mjs" --run x`, "gate"],
    [`node "${PLUGIN}/src/execute/task-next.mjs" --run x`, "devcycle script"],
    [`node "${PLUGIN}/src/execute/task-next.mjs" --run x --wait 5000`, "poll"],
    [`node "${PLUGIN}/scripts/stamp.mjs" now`, "devcycle script"],
    [`node "${PLUGIN}/src/execute/dispatch-health.mjs" --wait 5000`, "poll"],
    ["sleep 60; cat out.txt", "poll"],
    ["gh run watch 12", "ci"],
    ["gh pr checks --watch", "ci"],
    ["node --test tests/unit/a.test.mjs", "tests and builds"],
    ["cd web && npm run build", "tests and builds"],
    ["node scripts/temp-dir-check.mjs", "tests and builds"],
    ["node src/plan/blast-radius-check.mjs plan.md", "tests and builds"],
    [`node "${PLUGIN}/src/plan/plan-check.mjs" plan.md`, "devcycle script"],
    ["git status", "other shell"],
    [`P=${PLUGIN}; R=1; node $P/src/execute/task-verdict.mjs --run $R`, "gate"],
    [`S="${PLUGIN}/scripts" && node "${"${S}"}/capture-evidence.mjs" --task 1`, "gate"],
    ["P=/repo; node $P/src/execute/task-verdict.mjs", "other shell"],
    [`node ${PLUGIN}/src/execute/task-dispatch.mjs --capture-cmd "node --test tests/unit/a.test.mjs"`, "devcycle script"],
    [`node ${PLUGIN}/scripts/fix-round-gate.mjs --round 1 --plan p.md`, "gate"],
  ]) assert.equal(classifyCommand(command), label, command);
});

test("the label and the width agree on what a test run is", () => {
  for (const command of [
    "env -u DRIVE node --test a.test.mjs",
    "( node --test a.test.mjs )",
    "(cd web && rtk proxy node --test a.test.mjs)",
    "/usr/bin/time -p node --test a.test.mjs",
    "/usr/bin/timeout 280 npx playwright test",
    "caffeinate -is npm test",
    "git diff --name-only | xargs env -u DRIVE node --test",
    "npm --prefix web test",
    "pnpm --filter web test",
    "npm run test-e2e",
    "npx mocha",
    "npx ng test",
    "bunx vitest run",
    "claude plugin test .",
    "make test",
    "xcodebuild test",
  ]) {
    assert.equal(classifyCommand(command), "tests and builds", command);
    assert.notEqual(testWidth(command), "none", command);
  }
  // A command that runs no test keeps the label it had.
  for (const [command, label] of [
    ["npx playwright install", "tests and builds"],
    ["make", "tests and builds"],
    ["env -u DRIVE npm run build", "other shell"],
    ["npm --prefix web run build", "other shell"],
    ["command -v pytest", "other shell"],
    ["(sleep 60)", "other shell"],
  ]) assert.equal(classifyCommand(command), label, command);
});

test("a test run carries how wide it was, and no other call does", () => {
  const widthOf = (command) => {
    const t = buildTimeline(only([prompt(0), req(0, "r"), use(5, "r", 0, "c", "Bash", { command }, 2000), res(60, "c")]));
    return lane(t, "session-1").calls[0].width;
  };
  assert.deepEqual(["npm test", "node --test tests/unit/a.test.mjs", "npm run build", "ls"].map(widthOf), ["whole", "named", "none", null]);
});

test("a fix round's gate call is recorded as gate proof", () => {
  const t = buildTimeline(only([prompt(0), req(0, "r"), use(5, "r", 0, "c", "Bash", { command: `node ${PLUGIN}/scripts/fix-round-gate.mjs --round 1 --plan p.md` }, 2000), res(60, "c")]));
  assert.deepEqual(lane(t, "session-1").inputs.map((i) => [i.record, i.script]), [["verdict and gate proof", "fix-round-gate"]]);
});

test("tool input is split by what the call writes", () => {
  const target = (name, input) => {
    const t = buildTimeline(only([prompt(0), req(0, "r"), use(5, "r", 0, "c", name, input, 2000), res(6, "c")]));
    return lane(t, "session-1").segments.find((g) => g.label === "tool input").meta.target;
  };
  assert.equal(target("Write", { file_path: "/repo/.devcycle/reports/1.md" }), "bookkeeping");
  assert.equal(target("Write", { file_path: "/repo/docs/superpowers/plans/p.md" }), "bookkeeping");
  assert.equal(target("Bash", { command: `node ${PLUGIN}/scripts/stamp.mjs now` }), "bookkeeping");
  assert.equal(target("Agent", { prompt: "x" }), "bookkeeping");
  assert.equal(target("Edit", { file_path: "/repo/src/a.mjs" }), "code");
  assert.equal(target("Bash", { command: "ls" }), "other");
});

test("the trace file nests slices per lane, keeps every arrow end inside a slice, and holds no content", () => {
  const { traceEvents: events } = traceEvents(buildTimeline(RUN));
  const slices = events.filter((e) => e.ph === "X");
  assert.ok(slices.length > 10);
  for (const tid of new Set(slices.map((e) => e.tid))) {
    const own = slices.filter((e) => e.tid === tid).sort((a, b) => a.ts - b.ts);
    for (let i = 1; i < own.length; i += 1) assert.ok(own[i].ts >= own[i - 1].ts + own[i - 1].dur, `overlap on ${tid}`);
  }
  const ends = events.filter((e) => e.ph === "s" || e.ph === "f");
  assert.ok(ends.length >= 8);
  for (const e of ends) assert.ok(slices.some((x) => x.tid === e.tid && e.ts >= x.ts && e.ts < x.ts + x.dur), `loose ${e.ph} ${e.id}`);
  assert.ok(events.some((e) => e.ph === "M" && e.name === "thread_name"));
  const text = JSON.stringify(events);
  for (const secret of ["secret words", "npm test", "capture-evidence", "/opt/"]) assert.equal(text.includes(secret), false, secret);
});

test("cli timeline reads a run by id or plain session files, and writes the trace", () => {
  const home = makeTempDir("perf-timeline-");
  const project = join(home, "config", "projects", "-repo");
  const runs = join(home, "runs", "devcycle-cc59abf5");
  mkdirSync(project, { recursive: true });
  mkdirSync(runs, { recursive: true });
  const lines = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
  writeFileSync(join(project, "s-one.jsonl"), lines(MAIN));
  writeFileSync(join(runs, "r1.jsonl"), lines([...ROWS, { kind: "session", runId: "r1", sessionHash: hashSession("s-one"), driven: false }]));
  const cli = (...args) => spawnSync(process.execPath, [CLI, "timeline", ...args], { encoding: "utf8" });
  const out = join(home, "trace.json");
  const byRun = cli("--run", "r1", "--runs-dir", join(home, "runs"), "--config-dir", join(home, "config"), "--trace", out, "--json");
  assert.equal(byRun.status, 0, byRun.stderr);
  assert.ok(JSON.parse(byRun.stdout).lanes.some((l) => l.id === "task-t1"));
  assert.match(readFileSync(out, "utf8"), /^\{"/);
  const byFile = cli("--sessions", join(project, "s-one.jsonl"), "--json");
  assert.ok(JSON.parse(byFile.stdout).lanes.some((l) => l.id === "session-1"));
  const missing = cli("--run", "nope", "--runs-dir", join(home, "runs"));
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /no run nope/);
});

// What Claude Code writes in place of a reply that failed: no requestRef, and the failure's kind.
const failed = (sec, apiError) => ({ type: "assistant", timestamp: new Date(s(sec)).toISOString(), isApiErrorMessage: true, apiError, message: { id: `syn-${sec}`, role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "secret words" }] } });
const toolTurn = [prompt(0), req(0, "r"), use(5, "r", 0, "c", "Bash", { command: "ls" }, 1000), res(10, "c")];

test("requests that got no reply are a wait on API retries, not harness time", () => {
  const t = buildTimeline(only([...toolTurn, req(11, "x1"), req(20, "x2"), req(100, "x3"), req(600, "r2"), said(610, "r2")]));
  assert.deepEqual(shape(lane(t, "session-1")).slice(3), [
    ["harness", "result to next request", 1], ["wait", "API retries", 589], ["model", "undivided", 10],
  ]);
  assert.deepEqual(criticalPath(t).filter((p) => p.label === "API retries").map((p) => [p.layer, (p.end - p.start) / 1000]), [["wait", 589]]);
});

test("a usage limit and a sleeping computer are waits named for what happened, also read from a file", () => {
  const records = [
    ...toolTurn, req(11, "x1"), req(20, "x2"), failed(21, "usage_limit_reached"),
    req(1801, "r2"), said(1810, "r2"),
  ];
  const asleep = [...toolTurn, req(11, "x1"), failed(12, "computer_slept"), req(900, "r2"), said(905, "r2")];
  const home = makeTempDir("perf-timeline-");
  const file = join(home, "s-limit.jsonl");
  writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n"));
  for (const t of [buildTimeline(only(records)), buildTimeline(loadSessions([file]))]) {
    assert.deepEqual(shape(lane(t, "session-1")).slice(3, 6), [["harness", "result to next request", 1], ["wait", "API retries", 9], ["wait", "usage limit", 1781]]);
  }
  assert.deepEqual(shape(lane(buildTimeline(only(asleep)), "session-1")).slice(4, 5), [["wait", "computer asleep", 889]]);
});

test("a notice that arrives while the limit still holds does not end the wait for it", () => {
  const t = buildTimeline(only([...toolTurn, req(11, "x1"), failed(12, "usage_limit_reached"), notified(20, "other"), req(1800, "r2"), said(1810, "r2")]));
  const waits = lane(t, "session-1").segments.filter((g) => g.start >= s(11) && g.end <= s(1800)).map((g) => [g.layer, g.label]);
  assert.deepEqual([...new Set(waits.map(String))], ["wait,usage limit"]);
});

test("a failed request before a notice for finished work, or at a session's end, is a wait too", () => {
  const before = [...toolTurn.slice(0, 2), use(5, "r", 0, "g", "Bash", { command: "npm test", run_in_background: true }, 1000), res(6, "g", { backgroundTaskId: "done" }), req(7, "r2"), said(20, "r2"), enqueued(8, "done")];
  const t = buildTimeline(only([...before, req(21, "x1"), notified(300, "done"), req(301, "r3"), said(302, "r3")]));
  assert.deepEqual(shape(lane(t, "session-1")).filter(([, label]) => ["API retries", "notice delivery"].includes(label)),
    [["harness", "notice delivery", 1], ["wait", "API retries", 279], ["wait", "API retries", 1]]);
  const last = buildTimeline(only([...toolTurn, req(11, "x1"), req(40, "x2")]));
  assert.deepEqual(shape(lane(last, "session-1")).at(-1), ["wait", "API retries", 29]);
});

test("a failed request before the person's next prompt leaves the gap the person's", () => {
  const t = buildTimeline(only([...toolTurn, req(11, "x1"), prompt(400), req(401, "r2"), said(402, "r2")]));
  assert.deepEqual(shape(lane(t, "session-1")).slice(3, 4), [["wait", "prompt", 390]]);
});

test("the report's definitions name the waits on the API", () => {
  for (const term of ["API retries", "usage limit", "computer asleep"]) assert.ok(DEFINITIONS.includes(`\`${term}\``), term);
});

test("repo files read or edited through the shell are code, and the devcycle set keeps them", () => {
  for (const [command, target] of [
    ["sed -n '1,40p' src/a.mjs", "code"], ["cat package.json", "code"], ["grep -rn foo src", "code"], ["cd web && rg useThing", "code"],
    ["cat > src/new.mjs <<'EOF'\nx\nEOF", "code"], ["sed -i '' s/a/b/ src/a.mjs", "code"], ["git diff HEAD~1", "code"], ["find . -name '*.ts'", "code"],
    ["git status | head -5", "other"], ["ls", "other"], ["echo hi > /tmp/x.log", "other"], ["cat /tmp/out.txt", "other"], ["git commit -m x", "other"],
    ["python3 - <<'E'\np='scripts/a.mjs'\nopen(p,'w').write(open(p).read())\nE", "code"], ["sed -n 1p /private/var/folders/x/repo/src/a.mjs", "code"],
    ["python3 - <<'E'\nprint(1)\nE", "other"], ["cat .devcycle/state.md", "bookkeeping"],
  ]) {
    const t = buildTimeline(only([prompt(0), req(0, "r"), use(5, "r", 0, "c", "Bash", { command }, 2000), res(65, "c")]));
    const [input, call] = ["model", "tools"].map((layer) => lane(t, "session-1").segments.find((g) => g.layer === layer && g.label !== "first byte"));
    assert.deepEqual([input.meta.target, call.meta.target], [target, target], command);
    assert.equal(saved(t, "devcycle"), target === "code" ? 3 : 65, command);
  }
});

// One small run per named change, built from records so that the labelling and the matcher are pinned together.
const turn = (...records) => only([prompt(0), req(0, "r"), ...records]);
const bash = (command, to = 20, id = "c", from = 5) => [use(from, "r", 0, id, "Bash", { command }, 1000), res(to, id)];
const delegated = (role) => {
  const run = turn(use(5, "r", 0, "c", "Agent", { subagent_type: role }, 1000), res(91, "c", { status: "completed", agentId: "ag1" }));
  run.sessions[0].subagents = [{ agentId: "ag1", records: [prompt(7), req(8, "a1"), said(90, "a1")] }];
  return run;
};
const thought = turn(think(10, "r", 0, 7000));
const LEVER_CASES = {
  thinking: [thought, 7],
  "first-byte": [thought, 3],
  "bookkeeping-input": [turn(use(5, "r", 0, "c", "Write", { file_path: "/repo/.devcycle/reports/1.md" }, 2000), res(6, "c")), 2],
  "code-input": [turn(use(5, "r", 0, "c", "Edit", { file_path: "/repo/src/a.mjs" }, 2000), res(6, "c")), 2],
  gates: [turn(...bash(`node ${PLUGIN}/scripts/capture-evidence.mjs --task 1`)), 15],
  "repeated-gates": [turn(...bash(`node ${PLUGIN}/scripts/capture-evidence.mjs --task 1`), ...bash(`node ${PLUGIN}/src/execute/task-verdict.mjs --task 1`, 30, "d", 21)), 9],
  "tests-and-builds": [turn(...bash("npm test")), 15],
  "devcycle-scripts": [turn(...bash(`node ${PLUGIN}/scripts/stamp.mjs now`)), 15],
  "review-agents": [delegated("devcycle:red-team-reviewer"), 85],
  "start-up": [delegated("devcycle:implementer"), 2],
  "late-notices": [turn(use(5, "r", 0, "g", "Bash", { command: "npm test", run_in_background: true }, 1000), res(6, "g", { backgroundTaskId: "t1" }),
    req(7, "r2"), said(9, "r2"), enqueued(100, "t1"), notified(102, "t1"), req(103, "r3"), said(104, "r3")), 2],
  hooks: [turn(said(10, "r"), { type: "attachment", timestamp: new Date(s(13)).toISOString(), attachment: { durationMs: 2000, hookEvent: "Stop" } }, req(20, "r2"), said(22, "r2")), 2],
  "user-questions": [turn(use(5, "r", 0, "q", "AskUserQuestion", {}, 1000), res(60, "q")), 55],
  "driver-hand-over": [overDrive([prompt(0), req(0, "r"), said(10, "r"), prompt(400), req(400, "r2"), said(410, "r2")]), 55],
  ci: [turn(...bash("gh run watch 12")), 15],
  "between-sessions": [{ rows: ROWS, sessions: [
    { sessionHash: "h1", driven: false, subagents: [], records: [prompt(0), req(0, "r"), said(10, "r")] },
    { sessionHash: "h2", driven: false, subagents: [], records: [prompt(100), req(100, "r2"), said(110, "r2")] },
  ] }, 90],
};

test("every named change saves the time of its own class and no other", () => {
  assert.deepEqual(Object.keys(LEVER_CASES).sort(), LEVERS.map((l) => l.id).sort());
  for (const [id, [run, seconds]] of Object.entries(LEVER_CASES)) assert.equal(saved(buildTimeline(run), id), seconds, id);
});

test("a run read as of a date holds no record or row written after it", () => {
  const { runsDir, env } = runStore();
  const read = (asOf) => buildTimeline(loadRun({ runId: "r1", runsDir, env, asOf }));
  assert.equal(read().end, s(240));
  const early = read(s(100));
  assert.ok(early.end <= s(100), `the run ends at ${(early.end - s(0)) / 1000} s`);
  assert.equal(loadRun({ runId: "r1", runsDir, env, asOf: s(100) }).rows.some((r) => r.stage === "finish"), false);
});

test("a gate call says which phase it captured and the exit its report line gave, from a file too", () => {
  const capture = `node ${PLUGIN}/scripts/capture-evidence.mjs --task 1 --phase after`;
  const line = "- Evidence: red-green | cmd: npm test\n- After: .devcycle/evidence/1-after.txt (exit 1)";
  const answered = { ...res(20, "c"), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "c", content: line }] } };
  const records = [prompt(0), req(0, "r"), use(5, "r", 0, "c", "Bash", { command: capture }, 1000), answered,
    use(21, "r", 1, "v", "Bash", { command: `node ${PLUGIN}/src/execute/task-verdict.mjs --task 1` }, 1000), res(30, "v")];
  const home = makeTempDir("perf-timeline-");
  const file = join(home, "s-exit.jsonl");
  writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n"));
  for (const t of [buildTimeline(only(records)), buildTimeline(loadSessions([file]))]) {
    assert.deepEqual(lane(t, "session-1").calls.map((c) => [c.script, c.phase, c.exit]),
      [["capture-evidence", "after", 1], ["task-verdict", null, null]]);
  }
});

// A task script's call answered with the line it prints.
const answered = (sec, id, answer) => ({ ...res(sec, id), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: JSON.stringify({ ok: true, ...answer }) }] } });
const NEXT = `node ${PLUGIN}/src/execute/task-next.mjs --run x`;

test("a task-next call is a gate run only when the line it prints says it took or waited on a verdict", () => {
  const answers = [
    { task: "3", step: "intake", action: "review" },
    { action: "idle" },
    { task: "3", step: "verdict", action: "need-subject" },
    { action: "wait", running: "another run's verdict step (task 3)" },
    { action: "wait", task: "3", running: "verdict of task 3" },
    { task: "3", step: "verdict", action: "committed" },
  ];
  const records = [prompt(0), req(0, "r"),
    use(1, "r", 0, "p", "Bash", { command: `node ${PLUGIN}/scripts/capture-evidence.mjs --task 3` }, 500), res(2, "p"),
    ...answers.flatMap((answer, i) => [req(10 * i + 4, `r${i}`), use(10 * i + 5, `r${i}`, 0, `n${i}`, "Bash", { command: NEXT }, 500), answered(10 * i + 9, `n${i}`, answer)])];
  const home = makeTempDir("perf-timeline-");
  const file = join(home, "s-next.jsonl");
  writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n"));
  for (const t of [buildTimeline(only(records)), buildTimeline(loadSessions([file]))]) {
    const main = lane(t, "session-1");
    assert.deepEqual(main.calls.slice(1).map((c) => [c.label, c.task, c.unfinishedTask ?? null]), [
      ["devcycle script", null, null], ["devcycle script", null, null], ["devcycle script", null, null], ["devcycle script", null, null],
      ["gate", null, "3"], ["gate", "3", null],
    ]);
    assert.deepEqual(main.inputs.slice(1).map((i) => i.record),
      ["report intake", null, null, null, "verdict and gate proof", "verdict and gate proof"]);
    // The verdict's two calls are one gate run, the task's second after its capture.
    assert.equal(saved(t, "repeated-gates"), 8);
    assert.equal(saved(t, "gates"), 9);
  }
});

test("a step named as still running on another step's answer is no gate run", () => {
  const running = "verdict of task 5";
  const answers = [
    { task: "6", step: "intake", action: "review", running },
    { task: "6", step: "intake", action: "need-status", running },
    { task: "6", step: "verdict", action: "need-subject", running },
    { ok: false, action: "environment-error", running },
    { task: "6", action: "redispatch-reviewer", running },
    { task: "6", step: "intake", action: "review", running },
  ];
  const commandOf = (i) => (i === answers.length - 1 ? `${NEXT} --wait 590000` : NEXT);
  const records = [prompt(0), req(0, "r"),
    ...answers.flatMap((answer, i) => [req(10 * i + 4, `r${i}`), use(10 * i + 5, `r${i}`, 0, `n${i}`, "Bash", { command: commandOf(i) }, 500), answered(10 * i + 9, `n${i}`, answer)])];
  const t = buildTimeline(only(records));
  const main = lane(t, "session-1");
  assert.deepEqual(main.calls.map((c) => [c.label, c.task, c.unfinishedTask ?? null]),
    [...Array(5).fill(["devcycle script", null, null]), ["poll", null, null]]);
  assert.deepEqual(main.inputs.map((i) => i.record), ["report intake", "report intake", null, null, null, "report intake"]);
  assert.equal(saved(t, "gates"), 0);
});

test("a waiting task-next call is the wait for its review and then the gate, not one or the other", () => {
  const records = [
    prompt(0), req(0, "r"), use(5, "r", 0, "launch", "Agent", { subagent_type: "devcycle:task-reviewer" }, 1000), res(6, "launch", { status: "async_launched", agentId: "rv" }),
    req(7, "r2"), use(10, "r2", 0, "n", "Bash", { command: `${NEXT} --wait 590000` }, 1000), answered(100, "n", { task: "3", step: "verdict", action: "committed" }),
  ];
  const run = only(records);
  run.sessions[0].subagents = [{ agentId: "rv", records: [prompt(7), req(8, "a1"), said(40, "a1")] }];
  const t = buildTimeline(run);
  assert.deepEqual(shape(lane(t, "session-1")).slice(-2), [["wait", "poll", 30], ["tools", "gate", 60]]);
  assert.deepEqual(lane(t, "session-1").calls.map((c) => [c.label, c.task]).at(-1), ["gate", "3"]);
  assert.ok(criticalPath(t).some((p) => p.lane === "agent-rv"), "the path goes through the review");
  assert.equal(saved(t, "gates"), 60);
});

test("each tool call's input is listed with what it is about, its length and time, and no content", () => {
  const usage = { input_tokens: 10, output_tokens: 70 };
  const report = { ...use(5, "r", 0, "w", "Write", { file_path: "/repo/.devcycle/reports/1.md", content: "a secret line" }, 2000) };
  report.message.usage = usage;
  const append = use(10, "r", 1, "a", "Bash", { command: `node ${PLUGIN}/scripts/run-record.mjs append --kind stage` }, 500);
  const records = [prompt(0), req(0, "r"), report, res(6, "w"), append, res(13, "a")];
  const home = makeTempDir("perf-timeline-");
  const file = join(home, "s-inputs.jsonl");
  writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n"));
  const chars = JSON.stringify({ file_path: "/repo/.devcycle/reports/1.md", content: "a secret line" }).length;
  for (const t of [buildTimeline(only(records)), buildTimeline(loadSessions([file]))]) {
    const main = lane(t, "session-1");
    assert.deepEqual(main.inputs, [
      { about: "report files", record: "report files", script: null, chars, ms: 2000, runMs: 1000 },
      { about: "devcycle script calls (their arguments)", record: "run record", script: "run-record append",
        chars: JSON.stringify({ command: `node ${PLUGIN}/scripts/run-record.mjs append --kind stage` }).length, ms: 500, runMs: 3000 },
    ]);
    assert.deepEqual(main.replies.map((r) => [r.model, r.outputTokens]), [["claude-sonnet-5-6", 70]]);
    assert.doesNotMatch(JSON.stringify(t), /a secret line/);
  }
});

const watched = ({ background, until }) => buildTimeline(only([
  prompt(0), req(0, "r"), use(5, "r", 0, "g", "Bash", { command: "npm test", run_in_background: true }, 1000), res(6, "g", { backgroundTaskId: "work" }),
  use(7, "r", 1, "w", "Bash", { command: "until [ -f done ]; do sleep 5; done", ...(background && { run_in_background: true }) }, 1000),
  ...(background ? [res(8, "w", { backgroundTaskId: "watch" })] : []), enqueued(60, "work"),
  ...(background ? [enqueued(until, "watch"), notified(until, "watch")] : [res(until, "w")]),
  req(until + 1, "r2"), said(until + 3, "r2"),
]));

test("a background wait that ends long after the work it is matched to waited for something no record names", () => {
  const t = watched({ background: true, until: 660 });
  assert.deepEqual(shape(lane(t, "task-watch")), [["wait", "poll", 53], ["wait", "unknown wait", 600]]);
  const [watch, rest] = lane(t, "task-watch").segments;
  assert.deepEqual([watch.awaits.lane, watch.awaits.delayMs, rest.awaits], ["task-work", 0, undefined]);
  const minutesOf = (label) => criticalPath(t).filter((p) => p.label === label).reduce((n, p) => n + (p.end - p.start) / 1000, 0);
  assert.deepEqual([minutesOf("unknown wait"), minutesOf("late notice")], [600, 0]);
});

test("an unknown wait is inferred on the critical path, also when a recorded notice led the path there", () => {
  const path = criticalPath(watched({ background: true, until: 660 }));
  assert.deepEqual(path.filter((p) => p.label === "unknown wait").map((p) => p.found), ["inferred"]);
  assert.equal(path.at(-1).found, "recorded");
});

test("a background wait within two minutes, and any foreground wait, keep the work they are matched to", () => {
  const near = lane(watched({ background: true, until: 180 }), "task-watch").segments;
  assert.deepEqual(near.map((g) => [g.label, g.awaits?.lane, g.awaits?.delayMs]), [["poll", "task-work", 120_000]]);
  const wait = lane(watched({ background: false, until: 660 }), "session-1").segments.find((g) => g.awaits?.lane === "task-work");
  assert.deepEqual([wait.label, wait.awaits.delayMs], ["poll", 600_000]);
});
