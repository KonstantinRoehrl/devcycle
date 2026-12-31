import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { hashSession } from "../../src/core/run-store.mjs";
import { buildTimeline, loadTranscript } from "../../scripts/perf-timeline.mjs";
import { DEFINITIONS } from "../../scripts/perf-mine.mjs";
import { aggregate, bySize, compareSpans, gateStats, personStats, rerunCauses, selfTimes, sizeOf } from "../../scripts/perf-layers.mjs";
import { criticalPath } from "../../scripts/perf-path.mjs";
import { AGENT, DRIVEN, MAIN, PLUGIN, ROWS, RUN, only, prompt, req, res, s, said, use } from "./perf-timeline-fixture.mjs";
import "./helpers.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "perf-baseline.mjs");
const span = (name, start, end, attrs) => ({ name, start, end, traceId: "t", spanId: "x", parentSpanId: null, attrs });
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

test("a run's size comes from its last workload row and its plan, unknown when neither is there", () => {
  const rows = [
    { kind: "workload", insertions: 5, deletions: 1, filesChanged: 1 },
    { kind: "workload", insertions: 100, deletions: 20, filesChanged: 7 },
    { kind: "plan-stats", tasks: 4 },
  ];
  assert.deepEqual(sizeOf(rows), { lines: 120, files: 7, tasks: 4 });
  assert.deepEqual(sizeOf([]), { lines: null, files: null, tasks: null });
});

test("questions are counted with their waits and the work that ran meanwhile", () => {
  assert.deepEqual(personStats(buildTimeline(RUN)), { questions: 1, waitsMs: [50_000], overlapMs: 50_000, readyMs: null });
});

// A session that asks one question from 10 s to 60 s.
const asked = use(10, "r1", 0, "ask", "AskUserQuestion", {}, 2000);
const asking = (...calls) => only([prompt(0), req(1, "r1"), asked, ...calls, req(61, "r2"), said(64, "r2")]);
const underDrive = (from, to) => {
  const [startedAt, endedAt] = [from, to].map((sec) => new Date(s(sec)).toISOString());
  return buildTimeline({ ...asking(res(60, "ask")), rows: [...ROWS, { kind: "drive", startedAt, endedAt }] });
};

test("a question a drive window cuts in two is counted once, with both parts of its wait", () => {
  assert.deepEqual(personStats(underDrive(20, 30)), { questions: 1, waitsMs: [40_000], overlapMs: 0, readyMs: null });
});

test("a question inside a drive window, or beside a parallel call that ends later, is not counted, and the definition says so", () => {
  assert.equal(personStats(underDrive(0, 100)).questions, 0);
  const beside = asking(use(11, "r1", 1, "sh", "Bash", { command: "npm test" }, 500), res(30, "ask"), res(60, "sh"));
  assert.equal(personStats(buildTimeline(beside)).questions, 0);
  const definition = DEFINITIONS.split("\n").find((line) => line.startsWith("- **Questions to the person.**")) ?? "";
  assert.match(definition, /inside a `drive` row's window/);
  assert.match(definition, /parallel call that ends later/);
});

// The question's 50 s are on the path. `deps` says whether the task named others it needs.
const waited = (...dispatches) => {
  const at = (sec) => new Date(s(sec)).toISOString();
  const rows = [
    { kind: "stage", stage: "execution", startedAt: at(0), endedAt: at(100) },
    ...dispatches.map(([taskId, deps, sec]) => ({ kind: "dispatch", taskId, role: "implementer", deps, startedAt: at(sec) })),
  ];
  return personStats(buildTimeline(asking(res(60, "ask"))), rows).readyMs;
};

test("time a question held the path while a task without dependencies was ready and not started is counted", () => {
  assert.equal(waited(["1", false, 70]), 50_000);
  assert.equal(waited(["1", false, 30], ["2", false, 40]), 30_000);
  assert.equal(waited(["1", true, 70]), 0, "a task that needs another is not known to be ready");
  assert.equal(waited(["1", false, 2], ["1", false, 70]), 0, "a task already dispatched is not waiting to start");
  assert.equal(waited(["branch-fix-1-1", false, 150]), 0, "a task first dispatched after execution did not exist during it");
  assert.equal(waited(), null, "no dispatch row, nothing known");
  assert.match(DEFINITIONS.split("\n").find((line) => line.startsWith("- **Questions to the person.**")) ?? "", /no dependencies/);
});

test("the size groups split at 300 and 1,000 changed lines, both counting into the middle group", () => {
  const entry = (lines) => ({ size: { lines }, table: { lengthMs: 100, stages: {} }, levers: [] });
  assert.deepEqual(bySize([299, 300, 1000, 1001, null].map(entry)).map((g) => [g.group, g.entries.map((e) => e.size.lines)]),
    [["under 300", [299]], ["300 to 1,000", [300, 1000]], ["above 1,000", [1001]], ["unknown", [null]]]);
});

test("gate runs are counted per task, and a red run followed by a green one is a fix", () => {
  const call = (task, start, failed) => ({ start, end: start + 5, label: "gate", script: "capture-evidence", task, failed });
  const t = { lanes: [{ id: "agent-a", calls: [call("1", 0, true), call("1", 10, false), call("2", 20, false), { start: 30, end: 31, label: "other shell", script: null, task: null, failed: false }] }, { id: "agent-b", calls: [call("2", 40, false), call("2", 50, false)] }] };
  assert.deepEqual(gateStats(t), { perTask: { 1: 2, 2: 3 }, reruns: 3, fixed: 1 });
});

test("gate runs whose outcome no record holds leave the fixes unknown, and no gate run is none", () => {
  const unread = { lanes: [{ id: "task-x", calls: [{ start: 0, end: 5, label: "gate", script: "task-verdict", task: "1", failed: null }] }] };
  assert.deepEqual(gateStats(unread), { perTask: { 1: 1 }, reruns: 0, fixed: null });
  assert.deepEqual(gateStats({ lanes: [] }), { perTask: {}, reruns: 0, fixed: 0 });
});

const gate = (task, start, { script = "capture-evidence", phase = "after", exit = 0, failed = false, background = false } = {}) =>
  ({ start, end: start + 5, label: "gate", script, task, phase, exit, failed, background });
const causes = (...calls) => rerunCauses({ lanes: [{ id: "agent-a", calls }] }).map((r) => r.cause);

test("a rerun of the same task, script and phase gets one cause, the rules decide which", () => {
  const red = "a red result that was fixed";
  const lost = "a capture lost without evidence";
  assert.deepEqual(causes(gate("1", 0, { exit: 1 }), gate("1", 10)), [red]);
  assert.deepEqual(causes(gate("1", 0, { script: "task-verdict", phase: null, exit: null, failed: true }), gate("1", 10, { script: "task-verdict", phase: null, exit: null })), [red]);
  assert.deepEqual(causes(gate("1", 0, { exit: null, failed: true }), gate("1", 10)), [lost], "a capture that printed no report line");
  assert.deepEqual(causes(gate("1", 0, { exit: null, background: true }), gate("1", 10)), ["unattributed"], "a background capture's report is not in its call");
  assert.deepEqual(causes(gate("1", 0, { exit: null }), gate("1", 10)), ["unattributed"], "a capture whose output went elsewhere did not fail");
  assert.deepEqual(causes(gate("1", 0), gate("1", 10)), ["unattributed"]);
  assert.deepEqual(causes(gate("1", 0, { phase: "red", exit: 1 }), gate("1", 10, { phase: "red", exit: 0 })), ["unattributed"], "a red capture is meant to be red");
  assert.deepEqual(causes(gate("1", 0, { exit: 1 }), gate("1", 10, { exit: 1 })), ["unattributed"], "still red is not fixed");
  assert.deepEqual(causes(gate("1", 0), gate("2", 10), gate("1", 20, { phase: "before" })), [], "another task or phase is no rerun");
  assert.ok(DEFINITIONS.includes("- **Rerun cause.**"));
});

// What Claude Code records for a call it denied, or cut off: `toolDenialKind` says which.
const denied = (sec, id, toolDenialKind) => ({ ...res(sec, id), toolDenialKind, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "no", is_error: true }] } });

test("a call that was denied never ran, so it is no gate run, lost capture or fix", () => {
  const command = `node ${PLUGIN}/scripts/capture-evidence.mjs --task 1 --phase after`;
  const attempt = (at, id, result) => [req(at, `r-${id}`), use(at + 1, `r-${id}`, 0, id, "Bash", { command }, 500), result];
  const file = join(makeTempDir("perf-denied-"), "s.jsonl");
  writeFileSync(file, jsonl([prompt(0),
    ...attempt(1, "hook", denied(4, "hook", "permission-rule")),
    ...attempt(5, "classifier", denied(8, "classifier", "automode-blocked")),
    ...attempt(9, "cut", denied(12, "cut", "interrupted")),
    ...attempt(13, "ran", res(16, "ran")),
  ]));
  const t = buildTimeline(only(loadTranscript(file)));
  assert.deepEqual(gateStats(t), { perTask: { 1: 2 }, reruns: 1, fixed: 1 }, "an interrupted call may have run");
  assert.deepEqual(rerunCauses(t).map((r) => r.cause), ["a capture lost without evidence"]);
  assert.deepEqual(t.lanes[0].calls.map((c) => c.label), ["refused call", "refused call", "gate", "gate"]);
});

test("a CPU profile's self time is summed per function, largest first", () => {
  const node = (id, functionName, url) => ({ id, callFrame: { functionName, url } });
  const profile = { nodes: [node(1, "jaccard", "file:///repo/scripts/duplication-check.mjs"), node(2, "", "")], samples: [1, 2, 1], timeDeltas: [10, 60, 30] };
  assert.deepEqual(selfTimes(profile), [{ name: "(anonymous)", ms: 0.06, share: 0.6 }, { name: "jaccard duplication-check.mjs", ms: 0.04, share: 0.4 }]);
});

test("spans are joined to the transcript by response id, request id and tool call id, not by time", () => {
  const t = buildTimeline(RUN);
  const request = (attrs, at = 1) => span("claude_code.llm_request", s(at), s(at + 4), attrs);
  const blocked = (id, ms, tool = "Bash") => span("claude_code.tool.blocked_on_user", s(5), s(5) + ms, { tool_use_id: id, tool_name: tool });
  const out = compareSpans([
    request({ ttft_ms: 1200, "gen_ai.response.id": "m-r1" }, 40),
    request({ ttft_ms: 9999 }),
    request({ ttft_ms: 9999, "gen_ai.response.id": "msg-of-another-run" }),
    blocked("launch", 300), blocked("elsewhere", 7000), blocked("ask", 9000, "AskUserQuestion"),
    span("claude_code.hook", s(5), s(5) + 40, {}),
  ], t);
  assert.deepEqual(out, { firstByte: { n: 1, medianDiffMs: 200 }, permissionMs: 300, hookMs: 40 });
  assert.equal(compareSpans([], t).firstByte.medianDiffMs, null);
  const outside = compareSpans([span("claude_code.hook", s(9000), s(9001), {})], t);
  assert.deepEqual([outside.permissionMs, outside.hookMs], [null, null]);
});

test("a request span with only a request id joins the transcript's request id", () => {
  const run = only([prompt(0), req(1, "r1"), { ...use(5, "r1", 0, "c", "Bash", { command: "ls" }, 3000), requestId: "req_1" }, res(6, "c")]);
  assert.deepEqual(compareSpans([span("claude_code.llm_request", s(1), s(5), { ttft_ms: 1500, request_id: "req_1" })], buildTimeline(run)).firstByte,
    { n: 1, medianDiffMs: 500 });
});

test("a permission wait the trace holds is a harness segment of the tool call it held up, and on the path", () => {
  const run = only([prompt(0), req(1, "r1"), use(5, "r1", 0, "c", "Bash", { command: "npm test" }, 3000), res(20, "c"), req(21, "r2"), said(24, "r2")]);
  const spans = [span("claude_code.tool.blocked_on_user", s(5), s(12), { tool_use_id: "c", tool_name: "Bash" })];
  const t = buildTimeline(run, { spans });
  const shaped = t.lanes[0].segments.map((g) => [g.layer, g.label, (g.end - g.start) / 1000]);
  assert.deepEqual(shaped.slice(3, 5), [["harness", "permission wait", 7], ["tools", "tests and builds", 8]]);
  assert.equal(criticalPath(t).find((p) => p.label === "permission wait")?.layer, "harness");
});

test("a background command held up for permission starts its own work after it", () => {
  const run = only([prompt(0), req(1, "r1"), use(5, "r1", 0, "c", "Bash", { command: "npm test", run_in_background: true }, 3000), res(13, "c", { backgroundTaskId: "bg" }),
    { type: "queue-operation", operation: "enqueue", timestamp: new Date(s(60)).toISOString(), content: "<task-id>bg</task-id>" }]);
  const t = buildTimeline(run, { spans: [span("claude_code.tool.blocked_on_user", s(5), s(12), { tool_use_id: "c", tool_name: "Bash" })] });
  assert.deepEqual(t.lanes.find((l) => l.id === "task-bg")?.segments.map((g) => [g.label, (g.end - g.start) / 1000]),
    [["permission wait", 7], ["tests and builds", 48]]);
});

test("aggregate gives medians per row and lever over the runs that know them", () => {
  const entry = (gate, saved) => ({
    label: "devcycle", size: { lines: 100, files: 3, tasks: 2 },
    table: { lengthMs: 100, outsideMs: 0, stages: { execution: { rows: [{ layer: "tools", label: "gate", ms: gate }], wallMs: 100, personMs: 10, overlapMs: 0, agentActiveMs: 90, unexplainedMs: 5, inferredMs: 0 } } },
    levers: [{ id: "gates", keepsChecks: false, saved: [saved / 4, saved / 2, saved] }],
  });
  const out = aggregate([entry(10, 8), entry(30, 24), entry(20, 16)]);
  assert.equal(out.runs, 3);
  assert.deepEqual(out.rows.find((r) => r.label === "gate"), { layer: "tools", label: "gate", medianMs: 20, p90Ms: 30, share: 0.2, priorityShare: 0 });
  assert.deepEqual(out.levers, [{ id: "gates", keepsChecks: false, medianSavedMs: [4, 8, 16], p90SavedMs: [6, 12, 24] }]);
});

test("the priority-label total is aggregated beside the path, a label off the path included", () => {
  const entry = { table: { lengthMs: 100, stages: { a: { rows: [{ layer: "tools", label: "gate", ms: 40 }], priorityRows: [{ layer: "model", label: "thinking", ms: 25 }, { layer: "tools", label: "gate", ms: 15 }] } } }, levers: [] };
  assert.deepEqual(aggregate([entry]).rows.map((r) => [r.label, r.share, r.priorityShare]), [["gate", 0.4, 0.15], ["thinking", 0, 0.25]]);
});

test("a row a run never had counts as none for it, and no runs give no figures", () => {
  const entry = (label) => ({ table: { lengthMs: 100, stages: { a: { rows: [{ layer: "tools", label, ms: 10 }] }, b: { rows: [{ layer: "tools", label, ms: 20 }] } } }, levers: [] });
  const out = aggregate([entry("gate"), entry("ci"), entry("ci")]);
  assert.deepEqual(out.rows.find((r) => r.label === "gate"), { layer: "tools", label: "gate", medianMs: 0, p90Ms: 30, share: 0.1, priorityShare: 0 });
  assert.deepEqual(aggregate([]), { rows: [], levers: [], runs: 0 });
});

// Three runs: a small one of a private repo, a large one, and one whose transcript is gone.
function corpus() {
  const home = makeTempDir("perf-layers-");
  const project = join(home, "config", "projects", "-repo");
  mkdirSync(join(project, "s-one", "subagents"), { recursive: true });
  writeFileSync(join(project, "s-one.jsonl"), jsonl(MAIN));
  writeFileSync(join(project, "s-one", "subagents", "agent-ag1.jsonl"), jsonl(AGENT));
  writeFileSync(join(project, "s-two.jsonl"), jsonl(DRIVEN));
  const record = (slug, runId, sessionId, extra = [], pluginVersion = "0.41.9") => {
    mkdirSync(join(home, "runs", slug), { recursive: true });
    writeFileSync(join(home, "runs", slug, `${runId}.jsonl`), jsonl([
      ...ROWS.map((r) => ({ ...r, runId, ...(r.kind === "run" && { pluginVersion }) })),
      { kind: "session", runId, sessionHash: hashSession(sessionId), driven: false },
      ...extra,
    ]));
  };
  record("secretclient-0a1b2c3d", "small", "s-one", [{ kind: "workload", insertions: 40, deletions: 2, filesChanged: 3 }, { kind: "plan-stats", tasks: 2 }]);
  record("devcycle-cc59abf5", "large", "s-two", [{ kind: "workload", insertions: 2000, deletions: 0, filesChanged: 30 }]);
  record("devcycle-cc59abf5", "lost", "s-gone");
  const cli = (...args) => spawnSync(process.execPath, [CLI, "timeline", ...args, "--runs-dir", join(home, "runs"), "--config-dir", join(home, "config")], { encoding: "utf8" });
  return { home, project, cli, record };
}

test("the range report prints DEFINITIONS and defines nothing beside it, the gate scripts listed once", () => {
  const { home, cli } = corpus();
  const out = cli("--since", "0.41.0");
  assert.equal(out.status, 0, out.stderr);
  assert.ok(out.stdout.includes(DEFINITIONS), "the report does not print DEFINITIONS");
  for (const name of ["Elapsed time", "Over many runs", "What-if", "Questions to the person", "Gate runs", "Trace comparison"]) assert.ok(DEFINITIONS.includes(`- **${name}.**`), name);
  assert.doesNotMatch(out.stdout.replace(DEFINITIONS, ""), /Elapsed time is|replayed alone|Questions are|A gate run|`capture-evidence`/);
  assert.equal(out.stdout.split("`task-verdict`").length, 2);
  const spans = join(home, "spans.jsonl");
  writeFileSync(spans, jsonl([span("claude_code.hook", s(5), s(6), {})]));
  assert.doesNotMatch(cli("--run", "small", "--spans", spans).stdout, /Permission wait and hook time are/);
});

test("cli timeline leaves out the runs newer than --until", () => {
  const { cli, record } = corpus();
  record("devcycle-cc59abf5", "newer", "s-two", [], "0.42.0");
  const ids = (...args) => JSON.parse(cli("--since", "0.41.0", ...args, "--json").stdout).runs.map((r) => r.runId).sort();
  assert.deepEqual(ids(), ["large", "newer", "small"]);
  assert.deepEqual(ids("--until", "0.41.9"), ["large", "small"]);
  assert.match(cli("--since", "0.41.0", "--until", "0.41.9").stdout, /2 read; 2 left out: 1 outside the version range, 1 with a missing transcript/);
});

test("cli timeline over a version range reports each run, the size groups and the medians, under anonymous names", () => {
  const { cli } = corpus();
  const out = cli("--since", "0.41.0", "--until", "0.41.9");
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^Environment: machine .+; Node v\d+.*; Claude Code .+\./m);
  assert.match(out.stdout, /2 read; 1 left out: 1 with a missing transcript/);
  assert.match(out.stdout, /^\| small \| repo 0a1b2c3d \| 0\.41\.9 \| 42 \| 3 \| 2 \| .+ \| 0\.0% \| 1 \| 0 \| unknown \|$/m);
  assert.match(out.stdout, /^\| large \| devcycle \| 0\.41\.9 \| 2000 \| 30 \| unknown \| /m);
  assert.match(out.stdout, /^\| under 300 \| 1 \| /m);
  assert.match(out.stdout, /^\| 300 to 1,000 \| 0 \| unknown \| /m);
  assert.match(out.stdout, /^\| above 1,000 \| 1 \| /m);
  assert.match(out.stdout, /^## Questions to the person$/m);
  assert.match(out.stdout, /^\| Minutes of a question on the path while a task was ready, per run \| unknown \| unknown \|$/m);
  assert.match(out.stdout, /\| Share of all path time, labelled by priority \|/);
  assert.match(out.stdout, /^## Gate runs$/m);
  assert.match(out.stdout, /^## What a change would save$/m);
  assert.match(out.stdout, /Unexplained share of all critical-path time: \d+\.\d%/);
  assert.match(out.stdout, /Inside a session and outside every stage: \d+\.\d%/);
  assert.match(out.stdout, /\| Agent-active minutes in stages \|/);
  assert.equal(out.stdout.includes("secretclient"), false);
});

test("cli timeline over a range takes labels for repos and a joint replay, and writes no slug in its JSON", () => {
  const { home, cli } = corpus();
  const labels = join(home, "labels.json");
  writeFileSync(labels, JSON.stringify({ "secretclient-0a1b2c3d": "client A" }));
  const out = cli("--since", "0.41.0", "--labels", labels, "--levers", "gates,late-notices", "--json");
  assert.equal(out.status, 0, out.stderr);
  const report = JSON.parse(out.stdout);
  const small = report.runs.find((r) => r.runId === "small");
  assert.equal(small.label, "client A");
  assert.deepEqual(small.size, { lines: 42, files: 3, tasks: 2 });
  assert.equal(small.person.questions, 1);
  assert.equal(report.aggregate.runs, 2);
  assert.ok(report.aggregate.levers.some((l) => l.id === "joint replay of gates, late-notices"));
  assert.deepEqual(report.bySize.map((g) => [g.group, g.aggregate.runs]), [["under 300", 1], ["300 to 1,000", 0], ["above 1,000", 1], ["unknown", 0]]);
  assert.deepEqual(report.excluded, [{ runId: "lost", reason: "missing-transcript" }]);
  assert.equal(out.stdout.includes("secretclient"), false);
});

test("cli timeline compares one run with its trace spans", () => {
  const { home, cli } = corpus();
  const spans = join(home, "spans.jsonl");
  writeFileSync(spans, jsonl([span("claude_code.llm_request", s(1), s(5), { ttft_ms: 1200, "gen_ai.response.id": "m-r1" })]));
  const out = cli("--run", "small", "--spans", spans);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^## Traces against transcripts$/m);
  assert.match(out.stdout, /^\| 1 \| 200 \| unknown \| unknown \|$/m);
  const json = JSON.parse(cli("--run", "small", "--spans", spans, "--json").stdout);
  assert.deepEqual(json.spans, { firstByte: { n: 1, medianDiffMs: 200 }, permissionMs: null, hookMs: null });
});

test("cli timeline refuses flags the chosen source cannot use", () => {
  const { home, cli } = corpus();
  for (const [args, message] of [
    [["--since", "0.41.0", "--run", "small"], /takes one of/],
    [["--since", "0.41.0", "--trace", join(home, "t.json")], /--trace .*one run/],
    [["--since", "0.41.0", "--spans", join(home, "s.jsonl")], /--spans .*one run/],
    [["--run", "small", "--labels", join(home, "l.json")], /--labels .*version range/],
    [["--run", "small", "--spans", join(home, "nope.jsonl")], /no spans file/],
  ]) {
    const out = cli(...args);
    assert.equal(out.status, 2, args.join(" "));
    assert.match(out.stderr, message, args.join(" "));
  }
});
