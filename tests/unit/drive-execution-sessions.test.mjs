// scripts/drive-execution.mjs, how it judges and ends the sessions it starts: stalls, churn, silence,
// usage limits, cost and --max-usd, advisor consultations, transcripts and stop reasons.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { rowField } from "../../scripts/drive-row-core.mjs";
import { costUSD } from "../../scripts/pricing.mjs";
import { advisorToken } from "../../scripts/model-policy.mjs";
import { classifyDrive, readDriveResult } from "../../scripts/drive-result.mjs";
import { writeInto } from "./helpers.mjs";
import platform from "../../workflows/lib/platform.js";
import { DRIVER, MODEL, line, DONE, makeCycle, harness, calls, rowsOf, records, startDriver, drive, effortRow, statePathOf, resultOf, driveLogOf, HEALTH_FIX, seedDispatch } from "./drive-execution-harness.mjs";

// scripts/drive-signal.mjs's reasons, pinned verbatim: the driver passes each one through untouched.
const STOP_REASONS = ["needs-user", "knob-drift", "foreign-state", "resume-check", "branch", "depth-at-start",
  "sweep-fallback", "scope-change", "no-driver", "not-opted-in", "cycle-format", "plugin-updated"];

const ADVISOR_ITER = { type: "advisor_message", model: "claude-opus-5-5", input_tokens: 22708, output_tokens: 296, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const advisorRow = () => `${effortRow("high")} ${advisorToken({ alias: "opus", ceiling: rowField(effortRow("high"), "model") })}`;
const advisorCall = (id, { parent = null } = {}) => [
  { type: "assistant", parent_tool_use_id: parent, message: { id: `msg_${id}`, content: [{ type: "server_tool_use", id, name: "advisor", input: {} }], usage: { input_tokens: 1 } } },
  { type: "assistant", parent_tool_use_id: parent, message: { id: `msg_${id}`, content: [{ type: "advisor_tool_result", tool_use_id: id, content: { type: "advisor_redacted_result", encrypted_content: "x" } }], usage: { input_tokens: 1 } } },
];
// The transcript entries of one consultation, as Claude Code writes them: every entry of the message repeats the final iterations.
const advisorTranscript = (id) => [
  { type: "assistant", message: { id: `msg_${id}`, model: MODEL, content: [{ type: "server_tool_use", id, name: "advisor", input: {} }], usage: { input_tokens: 1, iterations: [ADVISOR_ITER] } } },
  { type: "assistant", message: { id: `msg_${id}`, model: MODEL, content: [{ type: "advisor_tool_result", tool_use_id: id, content: { type: "advisor_redacted_result", encrypted_content: "x" } }], usage: { input_tokens: 1, iterations: [ADVISOR_ITER] } } },
].map((e) => JSON.stringify(e) + "\n").join("");
// The transcript of the stub's session `n`, under the harness's HOME.
const writeTranscript = (h, root, n, text) =>
  writeInto(join(h.env.HOME, ".claude", "projects", platform.projectSlug(root)), `stub-session-${n}.jsonl`, text);

test("each advisor consultation is a log line, and the session's end line and drive row carry its count and the transcripts' cost", async () => {
  const root = makeCycle({ drive: advisorRow() });
  const r = await drive(root, [{ ledger: DONE, stage: "branch-review", events: [...advisorCall("srv_1"), ...advisorCall("srv_2", { parent: "toolu_1" })] }],
    { beforeStart: (h) => writeTranscript(h, root, 1, advisorTranscript("srv_1") + advisorTranscript("srv_2")) });
  assert.equal(r.code, 0, r.out);
  const log = readFileSync(join(root, ".devcycle", "drive.log"), "utf8");
  assert.match(log, /\] session 1 · advisor opus consulted \(1\) · reviewed · task=2\n/);
  assert.match(log, /\] session 1 · advisor opus consulted \(2\) · reviewed · task=2 · subagent\n/);
  const cost = 2 * costUSD(ADVISOR_ITER, ADVISOR_ITER.model);
  assert.match(log, new RegExp(`session 1 ended — [^\\n]*; advisor opus: 2 consultations, \\$${cost.toFixed(2).replace(".", "\\.")}\\n`));
  assert.equal(r.records[0].advisorCalls, 2);
  assert.equal(r.records[0].advisorCostUsd, cost);
  assert.equal(r.records[0].advisorCostUnmeasured, undefined);
  assert.equal(r.records[0].advisorCountUnknown, undefined);
});

test("consultations the stream shows but no transcript prices are a cost unknown, never $0.00, in the log and the drive row", async () => {
  const root = makeCycle({ drive: advisorRow() });
  const r = await drive(root, [{ ledger: DONE, stage: "branch-review", events: advisorCall("srv_1") }]);
  assert.equal(r.code, 0, r.out);
  const log = readFileSync(join(root, ".devcycle", "drive.log"), "utf8");
  assert.match(log, /session 1 ended — [^\n]*; advisor opus: 1 consultation, cost unknown\n/);
  assert.doesNotMatch(log, /advisor opus: 1 consultation, \$0\.00/);
  assert.equal(r.records[0].advisorCalls, 1);
  assert.equal(r.records[0].advisorCostUsd, undefined);
  assert.equal(r.records[0].advisorCostUnmeasured, true);
});

test("while a session runs, the progress file carries the run's advisor total, the running session's consultation included", async () => {
  const root = makeCycle({ drive: advisorRow() });
  const h = harness([{ ledger: DONE, stage: "branch-review", events: advisorCall("srv_1"), hangMs: 1500 }], { DEVCYCLE_DRIVE_HEARTBEAT_MS: "50" });
  writeTranscript(h, root, 1, advisorTranscript("srv_1"));
  const progressPath = join(root, ".devcycle", "drive-progress.json");
  const live = [];
  const poll = setInterval(() => {
    try {
      const p = JSON.parse(readFileSync(progressPath, "utf8"));
      // The session tier is present only while a session runs, so the end line's write does not count.
      if (p.session && p.advisor) live.push(p.advisor);
    } catch {
      // Not written yet.
    }
  }, 20);
  const r = await startDriver(root, h).result();
  clearInterval(poll);
  assert.equal(r.code, 0, r.out);
  const cost = costUSD(ADVISOR_ITER, ADVISOR_ITER.model);
  const counted = live.find((a) => a.calls === 1 && a.costUsd === cost);
  assert.deepEqual(counted, { alias: "opus", calls: 1, costUsd: cost, unmeasured: 0, countUnknown: false }, JSON.stringify(live));
  const ended = JSON.parse(readFileSync(progressPath, "utf8"));
  assert.equal(ended.advisor.calls, 1, "the ended session is still in the total after its row is written");
});

test("a running session with no consultation and no transcript yet is a measured $0 in the progress file", async () => {
  const root = makeCycle({ drive: advisorRow() });
  const h = harness([{ ledger: DONE, stage: "branch-review", hangMs: 1500 }], { DEVCYCLE_DRIVE_HEARTBEAT_MS: "50" });
  const progressPath = join(root, ".devcycle", "drive-progress.json");
  const live = [];
  const poll = setInterval(() => {
    try {
      const p = JSON.parse(readFileSync(progressPath, "utf8"));
      if (p.session && p.advisor) live.push(p.advisor);
    } catch {
      // Not written yet.
    }
  }, 20);
  const r = await startDriver(root, h).result();
  clearInterval(poll);
  assert.equal(r.code, 0, r.out);
  assert.ok(live.length > 0, "the progress file was read while the session ran");
  const nothing = { alias: "opus", calls: 0, costUsd: 0, unmeasured: 0, countUnknown: false };
  assert.deepEqual(live.filter((a) => a.unmeasured !== 0), [], "no heartbeat flags the running session");
  assert.deepEqual(live.at(0), nothing);
  assert.equal(progressTotal(root).unmeasured, 1, "a transcript still missing at the end leaves the cost unmeasured");
});

test("a second session's total starts from the first session's drive row, not from zero", async () => {
  const root = makeCycle({ drive: advisorRow() });
  const r = await drive(root, [
    { ledger: [line(1, "report-received")], events: advisorCall("srv_1") },
    { ledger: DONE, stage: "branch-review", events: advisorCall("srv_2") },
  ], { beforeStart: (h) => { writeTranscript(h, root, 1, advisorTranscript("srv_1")); writeTranscript(h, root, 2, advisorTranscript("srv_2")); } });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls.length, 2);
  const p = JSON.parse(readFileSync(join(root, ".devcycle", "drive-progress.json"), "utf8"));
  assert.deepEqual(p.advisor, { alias: "opus", calls: 2, costUsd: 2 * costUSD(ADVISOR_ITER, ADVISOR_ITER.model), unmeasured: 0, countUnknown: false });
});

const cappedToken = (alias, cap = null) => advisorToken({ alias, ceiling: rowField(effortRow("high"), "model"), cap });
const progressTotal = (root) => JSON.parse(readFileSync(join(root, ".devcycle", "drive-progress.json"), "utf8")).advisor;
// --mark-handled removes the progress file, as /devcycle:continue does before it restarts a stopped run.
const driverFlag = (root, h, flag) => spawnSync(process.execPath, [DRIVER, "--state", statePathOf(root), flag], { cwd: root, env: h.env, encoding: "utf8" }).stdout;
const ONE_CONSULTATION = { alias: "opus", calls: 1, costUsd: costUSD(ADVISOR_ITER, ADVISOR_ITER.model), unmeasured: 0, countUnknown: false };

test("a later driver of the run that passes no advisor still carries the run's advisor total, the same one --status reports", async () => {
  const root = makeCycle({ drive: `${effortRow("high")} ${cappedToken("opus", 1)}` });
  const h = harness([{ ledger: [line(1, "report-received")], events: advisorCall("srv_1") }, { ledger: DONE, stage: "branch-review" }]);
  writeTranscript(h, root, 1, advisorTranscript("srv_1"));
  const restart = () => {
    driverFlag(root, h, "--mark-handled");
    // The total comes from the run's rows alone.
    rmSync(join(root, ".devcycle", "drive.log"));
    return startDriver(root, h).result();
  };
  assert.equal((await startDriver(root, h).result()).code, 4);
  assert.equal(records(h)[0].advisorAlias, "opus");

  assert.equal((await restart()).code, 4, "the reached cap stops the next driver before any session");
  assert.deepEqual(progressTotal(root), ONE_CONSULTATION);

  // A row written before drive rows named the alias: the figures stay, without the alias.
  const { alias: _alias, ...figures } = ONE_CONSULTATION;
  const [slug] = readdirSync(h.runsDir);
  const record = join(h.runsDir, slug, readdirSync(join(h.runsDir, slug)).find((n) => n.endsWith(".jsonl")));
  writeFileSync(record, readFileSync(record, "utf8").replace('"advisorAlias":"opus",', ""));
  assert.equal(records(h)[0].advisorAlias, undefined);
  assert.equal((await restart()).code, 4);
  assert.deepEqual(progressTotal(root), figures);

  writeFileSync(statePathOf(root), readFileSync(statePathOf(root), "utf8").replace(cappedToken("opus", 1), cappedToken("none")));
  const r = await restart();
  assert.equal(r.code, 0, r.out);
  assert.equal(calls(h).at(-1).argv.includes("--advisor"), false);
  assert.deepEqual(progressTotal(root), figures);
  assert.deepEqual(JSON.parse(driverFlag(root, h, "--status")).advisor, figures);
});

test("a driver that ends before its first session still carries the run's advisor total", async () => {
  const root = makeCycle({ drive: `${effortRow("high")} ${cappedToken("opus", 1)}` });
  const flag = join(root, ".devcycle", "leave-execution");
  const state = JSON.stringify(statePathOf(root));
  // The plugin list is read after pre-flight and before the first session: the state leaves execution there.
  const prelude = `if (process.argv[2] === "plugin") { const fs = require("node:fs"); if (fs.existsSync(${JSON.stringify(flag)})) ` +
    `fs.writeFileSync(${state}, fs.readFileSync(${state}, "utf8").replace("- stage: execution", "- stage: branch-review")); }\n`;
  const h = harness([{ ledger: [line(1, "report-received")], events: advisorCall("srv_1") }], {}, { prelude });
  writeTranscript(h, root, 1, advisorTranscript("srv_1"));
  assert.equal((await startDriver(root, h).result()).code, 4);

  driverFlag(root, h, "--mark-handled");
  writeFileSync(flag, "");
  const r = await startDriver(root, h).result();
  assert.equal(r.code, 0, r.out);
  assert.equal(calls(h).length, 1, "no session started");
  assert.deepEqual(progressTotal(root), ONE_CONSULTATION);
});

test("a session started with --advisor that never consulted says so; one without --advisor prints and records nothing of it", async () => {
  const quiet = makeCycle({ drive: advisorRow() });
  const q = await drive(quiet, [{ ledger: DONE, stage: "branch-review" }], { beforeStart: (h) => writeTranscript(h, quiet, 1, "") });
  assert.equal(q.code, 0, q.out);
  assert.match(readFileSync(join(quiet, ".devcycle", "drive.log"), "utf8"), /session 1 ended — [^\n]*; advisor opus: not consulted\n/);
  assert.deepEqual([q.records[0].advisorCalls, q.records[0].advisorCostUsd], [0, 0]);
  const none = makeCycle({ drive: effortRow("high") });
  // An earlier run's log in the same checkout names an advisor; this run never passed one.
  const earlier = "[drive 2026-10-01T00:00:00Z] session 1 starts — wave 1, model m (ceiling m), effort high, advisor opus, plugins all, mcp all\n";
  writeInto(none, ".devcycle/drive.log", earlier);
  const n = await drive(none, [{ ledger: DONE, stage: "branch-review", events: advisorCall("srv_1") }]);
  assert.equal(n.code, 0, n.out);
  assert.doesNotMatch(readFileSync(join(none, ".devcycle", "drive.log"), "utf8").slice(earlier.length), /advisor/);
  assert.deepEqual(Object.keys(n.records[0]).filter((k) => k.startsWith("advisor")), []);
  assert.equal(JSON.parse(readFileSync(join(none, ".devcycle", "drive-progress.json"), "utf8")).advisor, undefined);
});

test("an advisor seen only in the result's modelUsage is logged as used with its count unknown", async () => {
  const root = makeCycle({ drive: advisorRow() });
  const r = await drive(root, [{ ledger: DONE, stage: "branch-review", modelUsage: { "claude-opus-5-5": { costUSD: 0.2 } } }]);
  assert.equal(r.code, 0, r.out);
  assert.match(readFileSync(join(root, ".devcycle", "drive.log"), "utf8"), /session 1 ended — [^\n]*; advisor opus: used, count unknown\n/);
  assert.equal(r.records[0].advisorCountUnknown, true);
  assert.deepEqual([r.records[0].advisorCalls, r.records[0].advisorCostUsd], [undefined, undefined]);
});

test("a session whose transcripts were not found records no $0: its cost is unknown, and the run goes on", async () => {
  const root = makeCycle({ drive: advisorRow() });
  const r = await drive(root, [{ ledger: DONE, stage: "branch-review" }]);
  assert.equal(r.code, 0, r.out);
  assert.match(readFileSync(join(root, ".devcycle", "drive.log"), "utf8"), /session 1 ended — [^\n]*; advisor opus: 0 consultations, cost unknown\n/);
  assert.deepEqual([r.records[0].advisorCalls, r.records[0].advisorCostUsd, r.records[0].advisorCostUnmeasured], [0, undefined, true]);
});

// The session's folder under the harness's HOME, holding its subagents/ transcripts.
const sessionDir = (h, root, n) => join(h.env.HOME, ".claude", "projects", platform.projectSlug(root), `stub-session-${n}`);
// A Workflow's agents (an `Execution: sweep` task) are written one level further down, a folder per run.
const WORKFLOW_RUN = "subagents/workflows/wf_1";

test("a consultation only a workflow agent's transcript records is counted and priced", async () => {
  const root = makeCycle({ drive: advisorRow() });
  const r = await drive(root, [{ ledger: DONE, stage: "branch-review", events: advisorCall("srv_1") }], {
    beforeStart: (h) => {
      writeTranscript(h, root, 1, advisorTranscript("srv_1"));
      writeInto(sessionDir(h, root, 1), `${WORKFLOW_RUN}/agent-w1.jsonl`, advisorTranscript("srv_2"));
      // Finder leaves a file beside the run folders, which is no run and no listing failure.
      writeInto(sessionDir(h, root, 1), "subagents/workflows/.DS_Store", "");
    },
  });
  assert.equal(r.code, 0, r.out);
  const row = r.records[0];
  assert.deepEqual([row.advisorCalls, row.advisorCostUsd, row.advisorCostUnmeasured], [2, 2 * costUSD(ADVISOR_ITER, ADVISOR_ITER.model), undefined]);
});

test("a subagents folder, or a workflows folder, that cannot be listed makes the session's cost a floor", async () => {
  for (const unlistable of ["subagents", "subagents/workflows"]) {
    const root = makeCycle({ drive: advisorRow() });
    const r = await drive(root, [{ ledger: DONE, stage: "branch-review", events: advisorCall("srv_1") }], {
      beforeStart: (h) => {
        writeTranscript(h, root, 1, advisorTranscript("srv_1"));
        // A file where the folder belongs fails to list with ENOTDIR.
        writeInto(sessionDir(h, root, 1), unlistable, "");
      },
    });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual([r.records[0].advisorCostUsd, r.records[0].advisorCostUnmeasured], [costUSD(ADVISOR_ITER, ADVISOR_ITER.model), true], unlistable);
  }
});

test("a billed errored consultation shows its spend on the end line and never reaches the cap", async () => {
  const root = makeCycle({ drive: `${effortRow("high")} ${advisorToken({ alias: "opus", ceiling: rowField(effortRow("high"), "model"), cap: 1 })}` });
  const errored = JSON.stringify({ type: "assistant", message: { id: "msg_e", model: MODEL, usage: { input_tokens: 1, iterations: [ADVISOR_ITER] },
    content: [{ type: "advisor_tool_result", tool_use_id: "srv_e", content: { type: "advisor_tool_result_error", error_code: "overloaded" } }] } }) + "\n";
  const r = await drive(root, [
    { ledger: [line(1, "report-received")], modelUsage: { "claude-opus-5-5": {} } },
    { ledger: DONE, stage: "branch-review" },
  ], { beforeStart: (h) => { writeTranscript(h, root, 1, errored); writeTranscript(h, root, 2, ""); } });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls.length, 2);
  const cost = costUSD(ADVISOR_ITER, ADVISOR_ITER.model).toFixed(2);
  assert.ok(driveLogOf(root).includes(`; advisor opus: 0 consultations, $${cost}\n`), driveLogOf(root));
});

test("a run that reached its advisor cap stops between sessions to ask; below it the next session still gets --advisor", async () => {
  const capped = (cap) => `${effortRow("high")} ${advisorToken({ alias: "opus", ceiling: rowField(effortRow("high"), "model"), cap })}`;
  const twice = { ledger: [line(1, "report-received")], events: [...advisorCall("srv_1"), ...advisorCall("srv_2")] };
  const reached = makeCycle({ drive: capped(2) });
  const h = harness([twice, { ledger: DONE, stage: "branch-review" }]);
  writeTranscript(h, reached, 1, advisorTranscript("srv_1") + advisorTranscript("srv_2"));
  const r = await startDriver(reached, h).result();
  assert.equal(r.code, 4, r.out);
  assert.equal(calls(h).length, 1, "no session starts once the cap is reached");
  assert.deepEqual(calls(h)[0].argv.slice(4, 8), ["--effort", "high", "--advisor", "opus"]);
  const cost = (2 * costUSD(ADVISOR_ITER, ADVISOR_ITER.model)).toFixed(2);
  assert.ok(driveLogOf(reached).includes(`stopped for you — advisor-cap: advisor cap of 2 reached after at least 2 consultations ($${cost})\n`), driveLogOf(reached));
  assert.deepEqual([readDriveResult(reached).outcome, readDriveResult(reached).reason], ["gate-stop", "advisor-cap"]);
  assert.equal(classifyDrive({ statePath: join(reached, ".devcycle", "state.md") }).next, "answer-gate");
  assert.deepEqual(rowsOf(h, "event").map((e) => e.event), ["advisor-cap"]);
  assert.equal(records(h).length, 1, "the stop wrote no drive row of its own");

  const below = makeCycle({ drive: capped(3) });
  const b = await drive(below, [twice, { ledger: DONE, stage: "branch-review" }]);
  assert.equal(b.code, 0, b.out);
  assert.deepEqual(b.calls.map((c) => c.argv.includes("--advisor")), [true, true]);
});

test("an uncountable advisor reaches any cap, and the stop says the count is unknown", async () => {
  const root = makeCycle({ drive: `${effortRow("high")} ${advisorToken({ alias: "opus", ceiling: rowField(effortRow("high"), "model"), cap: 10 })}` });
  const r = await drive(root, [{ ledger: [line(1, "report-received")], modelUsage: { "claude-opus-5-5": {} } }, { ledger: DONE, stage: "branch-review" }]);
  assert.equal(r.code, 4, r.out);
  assert.equal(r.calls.length, 1);
  assert.match(driveLogOf(root), /stopped for you — advisor-cap: advisor cap of 10 reached: a session used the advisor and its consultations could not be counted/);
});

test("a session that ends mid-wave is respawned, and the safety valve's label is recorded as valve", async () => {
  const root = makeCycle();
  const r = await drive(root, [
    { ledger: [line(1, "dispatched"), line(1, "report-received")], result: "## Handoff\n- Session ended mid-wave: 0 of 1 tasks done (stage: execution)" },
    { ledger: [DONE[0]] },
    { ledger: [DONE[1]], stage: "branch-review" },
  ]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.records.map((x) => x.exitReason), ["valve", "handoff", "handoff"]);
});

// One request standing at `depth` tokens on `model`, as Claude Code writes it.
const transcriptAt = (model, depth) => JSON.stringify({ type: "assistant", timestamp: "2026-12-03T10:00:00Z",
  message: { id: "msg_1", model, content: [],
    usage: { input_tokens: 10_000, cache_creation_input_tokens: 0, cache_read_input_tokens: depth - 10_000, output_tokens: 5 } } }) + "\n";

test("a valve's endRule is the rule the ended session's transcript reads, ceiling or fallback; without a transcript it stays valve", async () => {
  const VALVE = "## Handoff\n- Session ended mid-wave: 0 of 1 tasks done (stage: execution)";
  const root = makeCycle();
  const r = await drive(root, [
    { ledger: [line(1, "dispatched"), line(1, "report-received")], result: VALVE },
    { ledger: [line(1, "review-verdict")], result: VALVE },
    { ledger: [line(1, "report-received")], result: VALVE },
    { ledger: [DONE[0]] },
    { ledger: [DONE[1]], stage: "branch-review" },
  ], {
    beforeStart: (h) => {
      // 360,000 tokens on a priced 1M-window model: past the ceiling.
      writeTranscript(h, root, 1, transcriptAt("claude-opus-5", 360_000));
      // No price for the model: the rule falls back to the band, over-budget at 160,000 of 1M.
      writeTranscript(h, root, 2, transcriptAt("claude-zephyr-9", 160_000));
    },
  });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.records.map((x) => [x.exitReason, x.endRule]),
    [["valve", "ceiling"], ["valve", "fallback"], ["valve", "valve"], ["handoff", "table"], ["handoff", "table"]]);
});

test("a driven session stopped for its depth at start records the depth rule, ceiling or fallback; another stop stays stopped", async () => {
  const endRuleAfter = async (reason, transcript) => {
    const root = makeCycle();
    const r = await drive(root, [{ stop: { reason, detail: "too deep" } }], { beforeStart: (h) => writeTranscript(h, root, 1, transcript) });
    assert.equal(r.code, 4, r.out);
    return r.records.map((x) => [x.exitReason, x.stopReason, x.endRule]);
  };
  const ceiling = transcriptAt("claude-opus-5", 360_000);
  assert.deepEqual(await endRuleAfter("depth-at-start", ceiling), [["stopped", "depth-at-start", "ceiling"]]);
  assert.deepEqual(await endRuleAfter("depth-at-start", transcriptAt("claude-zephyr-9", 160_000)), [["stopped", "depth-at-start", "fallback"]]);
  assert.deepEqual(await endRuleAfter("needs-user", ceiling), [["stopped", "needs-user", "stopped"]]);
});

test("sessions without a ledger line beyond a dispatch's start or ending are stalls: --max-stalls in a row exits 5 with the last result text, and progress resets the count", async () => {
  const root = makeCycle();
  const question = "Which state file should I resume: .devcycle/state.md or sub/.devcycle/state.md?";
  const r = await drive(root, [{ result: "nothing to do" }, { ledger: [line(1, "report-received")] }, { result: "still nothing" }, { result: question }]);
  assert.equal(r.code, 5, r.out);
  assert.ok(r.out.includes(question), "the last session's result text was not printed");
  assert.deepEqual(r.records.map((x) => [x.exitReason, x.stallCount]), [["stalled", 1], ["handoff", 0], ["stalled", 1], ["stalled", 2]]);
  assert.deepEqual(r.records.map((x) => x.endRule), ["stalled", "table", "stalled", "stalled"], "a non-valve exit's endRule is its exit reason, a handoff's the table");
  const three = await drive(makeCycle(), [{ result: "nothing" }], { flags: ["--max-stalls", "3"] });
  assert.equal(three.code, 5);
  assert.equal(three.calls.length, 3);
  const dispatchOnly = await drive(makeCycle(), [{ ledger: [line(1, "dispatched")] }]);
  assert.equal(dispatchOnly.code, 5, dispatchOnly.out);
  assert.match(dispatchOnly.out, /stalled: 2 sessions in a row added no ledger line beyond a dispatch's start or ending/);
  assert.deepEqual(dispatchOnly.records.map((x) => [x.exitReason, x.stallCount]), [["stalled", 1], ["stalled", 2]]);
  // A review round is the reviewer's dispatch.
  const reviewOnly = await drive(makeCycle(), [{ ledger: [line(1, "review-round")] }]);
  assert.equal(reviewOnly.code, 5, reviewOnly.out);
  assert.match(reviewOnly.out, /stalled: 2 sessions in a row added no ledger line beyond a dispatch's start or ending/);
  assert.deepEqual(reviewOnly.records.map((x) => [x.exitReason, x.stallCount]), [["stalled", 1], ["stalled", 2]]);
});

test("sessions that add ledger lines but no report, verdict or commit are churn: --max-churn in a row exits 5", async () => {
  const dying = { ledger: [line(1, "user-decision")], noResult: true, exitCode: 1 };
  const r = await drive(makeCycle(), [dying]);
  assert.equal(r.code, 5, r.out);
  assert.equal(r.calls.length, 3, "the default --max-churn is 3");
  assert.match(r.out, /3 sessions in a row added ledger lines but no report, verdict or commit/);
  assert.deepEqual(r.records.map((x) => x.exitReason), ["error", "error", "stalled"]);
  const reported = await drive(makeCycle(), [dying, dying, { ledger: [line(1, "report-received")] }, dying, dying, dying], { flags: ["--max-churn", "3"] });
  assert.equal(reported.code, 5, reported.out);
  assert.equal(reported.calls.length, 6, "a report resets the churn count");
  const held = await drive(makeCycle(), [dying, dying, { ledger: [line(1, "gate")] }, dying, dying, dying], { flags: ["--max-churn", "3"] });
  assert.equal(held.calls.length, 6, "a gate line resets the churn count");
  const two = await drive(makeCycle(), [dying], { flags: ["--max-churn", "2"] });
  assert.equal(two.calls.length, 2);
});

test("every stop reason a driven session signals ends the driver with exit 4, its reason and its detail", async () => {
  for (const reason of STOP_REASONS) {
    const r = await drive(makeCycle(), [{ stop: { reason, detail: `detail for ${reason}` } }]);
    assert.equal(r.code, 4, `${reason}: ${r.out}`);
    assert.ok(r.out.includes(reason) && r.out.includes(`detail for ${reason}`), r.out);
    assert.deepEqual(r.records.map((x) => [x.exitReason, x.stopReason, x.endRule]), [["stopped", reason, "stopped"]]);
  }
});

test("a drive-stop.json left from an earlier run is cleared before the next session", async () => {
  const root = makeCycle();
  writeInto(root, ".devcycle/drive-stop.json", JSON.stringify({ reason: "needs-user", detail: "old" }));
  const r = await drive(root, [{ ledger: DONE, stage: "branch-review" }]);
  assert.equal(r.code, 0, r.out);
});

test("--max-usd caps the total and passes each session the remainder as --max-budget-usd", async () => {
  const r = await drive(makeCycle(), [{ ledger: [line(1, "report-received")], costUsd: 0.6 }], { flags: ["--max-usd", "1"] });
  assert.equal(r.code, 6, r.out);
  assert.equal(r.calls.length, 2);
  const budgetOf = (c) => c.argv[c.argv.indexOf("--max-budget-usd") + 1];
  assert.deepEqual(r.calls.map(budgetOf), ["1.00", "0.40"]);
  assert.equal(r.records.at(-1).exitReason, "budget");
});

// A session killed or crashed before its result event reports no cost; the driver prices the usage
// it streamed instead, so the cap still holds. 300k uncached input tokens on claude-sonnet-5-5
// ($2 per million) is $0.60 a session.
test("a session that ends without a result event still counts toward --max-usd, priced from the usage it streamed", async () => {
  const crashing = { ledger: [line(1, "report-received")], noResult: true, exitCode: 1, usage: { input_tokens: 300_000 } };
  const budgetOf = (c) => c.argv[c.argv.indexOf("--max-budget-usd") + 1];
  const r = await drive(makeCycle(), [crashing], { flags: ["--max-usd", "1"] });
  assert.equal(r.code, 6, r.out);
  assert.deepEqual(r.calls.map(budgetOf), ["1.00", "0.40"]);
  assert.match(r.out, /spent \$1\.20 of --max-usd 1/);
  // One request streamed once per content block is priced once.
  const repeated = await drive(makeCycle(), [{ ...crashing, messageId: "msg_1", repeat: 3 }], { flags: ["--max-usd", "1"] });
  assert.equal(repeated.code, 6, repeated.out);
  assert.deepEqual(repeated.calls.map(budgetOf), ["1.00", "0.40"]);
  assert.match(repeated.out, /session 1 ended — [^\n]*, ~\$0\.60 estimated\n/);
});

// Claude Code writes a session's transcript, and each subagent's beside it under
// <session id>/subagents/, as it goes, so both outlive a killed session. A request appears once
// per content block, and a transcript request the stream also carried is priced once. A subagent's
// rows carry the output count from before the request generated anything — the same on every row,
// as Claude Code 2.1.296 writes them — so only its content's length says what it produced. The
// stub's sessions are stub-session-<n>.
test("a session that ends without a result event is also charged its subagents' spend, read from the transcripts it left", async () => {
  const budgetOf = (c) => c.argv[c.argv.indexOf("--max-budget-usd") + 1];
  const assistant = (id, usage, content = []) => JSON.stringify({ type: "assistant", message: { id, model: MODEL, usage, content } });
  // One content block whose JSON is exactly `chars` characters long.
  const blockOf = (chars) => [{ type: "text", text: "x".repeat(chars - JSON.stringify([{ type: "text", text: "" }]).length) }];
  const transcriptsFor = (projects, root, sessions, files) => {
    const slug = join(projects, platform.projectSlug(root));
    for (let n = 1; n <= sessions; n++)
      for (const [rel, lines] of Object.entries(files))
        writeInto(slug, rel.replace("<sid>", `stub-session-${n}`), lines.map((l) => l.replace("<sid>", `stub-session-${n}`)).join("\n") + "\n");
  };
  const crashing = { ledger: [line(1, "report-received")], noResult: true, exitCode: 1, usage: { input_tokens: 1 } };
  // 200k input tokens on claude-sonnet-5-5 is $0.40; two 20k-character blocks are at least 20k
  // output tokens, $0.20.
  const pending = { input_tokens: 200_000, output_tokens: 1 };
  const subagent = [assistant("<sid>-sub", pending, blockOf(20_000)), assistant("<sid>-sub", pending, blockOf(20_000))];
  const files = { "<sid>.jsonl": [], "<sid>/subagents/agent-a1.jsonl": subagent, "<sid>/subagents/agent-a1.meta.json": ["{}"] };
  const root = makeCycle();
  const h = harness([crashing], {});
  transcriptsFor(join(h.env.HOME, ".claude", "projects"), root, 3, files);
  const r = await startDriver(root, h, ["--max-usd", "1"]).result();
  assert.equal(r.code, 6, r.out);
  assert.deepEqual(calls(h).map(budgetOf), ["1.00", "0.40"]);
  assert.match(r.out, /spent \$1\.20 of --max-usd 1/);

  // CLAUDE_CONFIG_DIR moves Claude Code's whole config home, transcripts included.
  const moved = makeCycle();
  const config = makeTempDir("devcycle-drive-config-");
  const hm = harness([crashing], { CLAUDE_CONFIG_DIR: config });
  transcriptsFor(join(config, "projects"), moved, 3, files);
  const fromConfig = await startDriver(moved, hm, ["--max-usd", "1"]).result();
  assert.equal(fromConfig.code, 6, fromConfig.out);
  assert.deepEqual(calls(hm).map(budgetOf), ["1.00", "0.40"], "the transcripts under CLAUDE_CONFIG_DIR were not read");

  const nested = makeCycle();
  // The last session finishes the cycle, so an uncharged run ends instead of crashing forever.
  const wf = harness([crashing, crashing, { ledger: DONE, stage: "branch-review" }], {});
  transcriptsFor(join(wf.env.HOME, ".claude", "projects"), nested, 3, { "<sid>.jsonl": [], [`<sid>/${WORKFLOW_RUN}/agent-w1.jsonl`]: subagent });
  const workflow = await startDriver(nested, wf, ["--max-usd", "1"]).result();
  assert.equal(workflow.code, 6, workflow.out);
  assert.deepEqual(calls(wf).map(budgetOf), ["1.00", "0.40"], "a workflow agent's spend was not charged");

  // Both carry the request's 120 content blocks, the stub's 35-character one: 300k input tokens
  // ($0.60) and 2,100 output tokens ($0.02, or $0.04 with the characters counted twice).
  const shared = makeCycle();
  const sh2 = harness([{ ...crashing, usage: { input_tokens: 300_000 }, messageId: "msg_main", repeat: 120 }], {});
  const sharedRequest = assistant("msg_main", { input_tokens: 300_000, output_tokens: 1 }, [{ type: "tool_use", name: "Bash" }]);
  transcriptsFor(join(sh2.env.HOME, ".claude", "projects"), shared, 3, { "<sid>.jsonl": Array(120).fill(sharedRequest) });
  const once = await startDriver(shared, sh2, ["--max-usd", "1"]).result();
  assert.equal(once.code, 6, once.out);
  assert.deepEqual(calls(sh2).map(budgetOf), ["1.00", "0.38"], "a request in both the stream and the transcript was priced twice");
});

test("a usage limit or a silent session still ends the driver once --max-usd is spent, instead of waiting", async () => {
  const limited = await drive(makeCycle(), [{ rateLimitInSec: 1, costUsd: 2 }, { ledger: DONE, stage: "branch-review" }], { flags: ["--max-usd", "1"] });
  assert.equal(limited.code, 6, limited.out);
  assert.equal(limited.calls.length, 1, "the driver waited out the limit with the cap already spent");
  assert.match(limited.out, /spent \$2\.00 of --max-usd 1/);
  assert.match(limited.out, /session 1 ended — budget; [^\n]*, \$2\.00; limit signal rate_limit_event: status=rejected resetsAt=\d+\n/);

  // The session must stream its usage before it is stopped, so it gets the slow-start allowance.
  const silent = await drive(makeCycle(), [{ hangMs: 60000, usage: { input_tokens: 600_000 } }],
    { flags: ["--max-usd", "1", "--max-backoff", "1"], env: { DEVCYCLE_DRIVE_IDLE_MS: "5000" } });
  assert.equal(silent.code, 6, silent.out);
  assert.match(silent.out, /spent \$1\.20 of --max-usd 1/);
});

// DEVCYCLE_DRIVE_IDLE_MS shortens the 30-minute silence after which the driver stops a session.
// Its clock runs from the spawn, and on a loaded machine the stub can take seconds to start (2.6 s
// measured with 16 copies of this test at once), so the session that must reach its result first
// gets about twice that. A session stopped before any result is judged the same however early it is
// stopped, so those keep a short limit.
test("a session silent past the idle limit after its result is no usage limit; one silent before any result counts as a stall", async () => {
  const finished = await drive(makeCycle(), [{ ledger: DONE, stage: "branch-review", hangAfterResultMs: 60000 }],
    { flags: ["--max-backoff", "0"], env: { DEVCYCLE_DRIVE_IDLE_MS: "5000" } });
  assert.equal(finished.code, 0, finished.out);
  assert.deepEqual(finished.records.map((x) => x.exitReason), ["handoff"]);

  // Silence with no rate-limit signal may still be a limit, so it is waited out — and counted.
  const env = { DEVCYCLE_DRIVE_IDLE_MS: "300" };
  const waited = await drive(makeCycle(), [{ hangMs: 60000 }], { flags: ["--max-backoff", "0"], env });
  assert.equal(waited.code, 6, waited.out);
  assert.deepEqual(waited.records.map((x) => [x.exitReason, x.stallCount]), [["budget", 1]]);

  // A dispatch alone is no progress. This session must reach its ledger line before the stop.
  const hung = await drive(makeCycle(), [{ ledger: [line(1, "dispatched")], hangMs: 60000 }],
    { flags: ["--max-backoff", "0", "--max-stalls", "1"], env: { DEVCYCLE_DRIVE_IDLE_MS: "5000" } });
  assert.equal(hung.code, 5, hung.out);
  assert.match(hung.out, /stalled: 1 sessions in a row added no ledger line beyond a dispatch's start or ending; the last went silent with no usage-limit signal/);
  assert.deepEqual(hung.records.map((x) => [x.exitReason, x.stallCount]), [["stalled", 1]]);

  // A stall count built partly by a session that ended is not a run of silent sessions.
  const mixed = await drive(makeCycle(), [{ ledger: [line(1, "dispatched")] }, { hangMs: 60000 }],
    { flags: ["--max-backoff", "0", "--max-stalls", "2"], env: { DEVCYCLE_DRIVE_IDLE_MS: "5000" } });
  assert.equal(mixed.code, 5, mixed.out);
  assert.match(mixed.out, /stalled: 2 sessions in a row added no ledger line beyond a dispatch's start or ending; the last went silent/);
  assert.deepEqual(mixed.records.map((x) => [x.exitReason, x.stallCount]), [["stalled", 1], ["stalled", 2]]);
});

// A subagent can work for longer than the idle limit without its session printing a line, so a
// session stopped for silence is judged on its ledger lines exactly as one that ended: a line beyond
// a dispatch is no stall, and a report, verdict or commit is no churn either. It is still waited out
// as a possible limit. Like the session above, it must reach its ledger lines before the stop.
test("a session stopped for silence is judged on the same progress as one that ended", async () => {
  const flags = ["--max-backoff", "0", "--max-stalls", "1", "--max-churn", "1"];
  const env = { DEVCYCLE_DRIVE_IDLE_MS: "5000" };
  for (const outcome of [DONE[0], line(1, "report-received"), line(1, "review-verdict")]) {
    const r = await drive(makeCycle(), [{ ledger: [line(1, "dispatched"), outcome], hangMs: 60000 }], { flags, env });
    assert.equal(r.code, 6, `${outcome}: ${r.out}`);
    assert.match(r.out, /waiting it out would pass --max-backoff/);
    assert.deepEqual(r.records.map((x) => [x.exitReason, x.stallCount]), [["budget", 0]], outcome);
  }
  const decided = await drive(makeCycle(), [{ ledger: [line(1, "user-decision")], hangMs: 60000 }], { flags, env });
  assert.equal(decided.code, 5, decided.out);
  assert.match(decided.out, /stalled: 1 sessions in a row added ledger lines but no report, verdict or commit/);
  assert.deepEqual(decided.records.map((x) => [x.exitReason, x.stallCount]), [["stalled", 0]]);
});

test("a gate stop copies the stop's reason, task and detail into the result; a stop with no --task records task null", async () => {
  const root = makeCycle();
  const r = await drive(root, [{ ledger: [line(1, "report-received")], stop: { reason: "needs-user", detail: "task 2 is blocked", task: "2" } }]);
  assert.equal(r.code, 4, r.out);
  const res = resultOf(root);
  assert.deepEqual([res.code, res.outcome, res.reason, res.task, res.detail, res.progressed, res.noProgressEnds],
    [4, "gate-stop", "needs-user", "2", "task 2 is blocked", true, 0]);
  const bare = makeCycle();
  assert.equal((await drive(bare, [{ stop: { reason: "branch", detail: "off the topic branch" } }])).code, 4);
  assert.deepEqual([resultOf(bare).reason, resultOf(bare).task], ["branch", null]);
});

test("a budget end records why: max-usd over the dollar cap, wait-cap past --max-backoff", async () => {
  const spent = makeCycle();
  assert.equal((await drive(spent, [{ ledger: [line(1, "report-received")], costUsd: 0.6 }], { flags: ["--max-usd", "1"] })).code, 6);
  assert.deepEqual([resultOf(spent).outcome, resultOf(spent).reason], ["budget", "max-usd"]);
  // Silence is waited out like a limit with no reset, under Task 6's rules too, so a zero
  // --max-backoff reaches wait-cap at once, with no real-time wait.
  const capped = makeCycle();
  assert.equal((await drive(capped, [{ hangMs: 60000 }], { flags: ["--max-backoff", "0"], env: { DEVCYCLE_DRIVE_IDLE_MS: "300" } })).code, 6);
  const res = resultOf(capped);
  assert.deepEqual([res.outcome, res.reason, res.progressed, res.noProgressEnds], ["budget", "wait-cap", false, 1]);
  assert.equal(classifyDrive({ statePath: statePathOf(capped) }).next, "restart");
});

const DISPATCHED_1 = "task=1 event=dispatched outcome=model x ref=.devcycle/briefs/1-implementer.md key=1/dispatched/0/0";

test("the watchdog stops a session whose dispatch ended without its report once nothing else is live, and records the death", async () => {
  const root = makeCycle();
  mkdirSync(join(root, ".devcycle/dispatch"), { recursive: true });
  const env = { DEVCYCLE_DRIVE_HEARTBEAT_MS: "50", DEVCYCLE_DRIVE_WATCHDOG_GRACE_MS: "1" };
  const r = await drive(root, [
    { ledger: [DISPATCHED_1], toolUseId: "toolu_1", toolResult: true, hangMs: 60_000 },
    { ledger: [DONE[0], DONE[1]], stage: "branch-review" },
  ], { env, beforeStart: (h) => seedDispatch(root, h.env.HOME, "interrupted") });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.records.map((x) => x.exitReason), ["dead-dispatch", "handoff"]);
  const ledger = readFileSync(join(root, ".devcycle/ledger.md"), "utf8");
  assert.equal(ledger.match(/task=1 event=dispatch-ended outcome=without output \(implementer\)/g).length, 1);
  assert.match(readFileSync(join(root, ".devcycle/drive.log"), "utf8"), /watchdog: session 1 — task 1 ended without its output or went quiet/);
});

test("the watchdog records no death for a session ended under a live stop request", async () => {
  const root = makeCycle();
  mkdirSync(join(root, ".devcycle/dispatch"), { recursive: true });
  writeFileSync(join(root, ".devcycle/stop-request"), JSON.stringify({ requestedAt: new Date().toISOString(), sessions: [] }));
  const env = { DEVCYCLE_DRIVE_HEARTBEAT_MS: "50", DEVCYCLE_DRIVE_WATCHDOG_GRACE_MS: "1" };
  const r = await drive(root, [
    { ledger: [DISPATCHED_1], toolUseId: "toolu_1", toolResult: true, hangMs: 60_000 },
    { ledger: [DONE[0], DONE[1]], stage: "branch-review" },
  ], { env, beforeStart: (h) => seedDispatch(root, h.env.HOME, "interrupted") });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.records[0].exitReason, "dead-dispatch");
  assert.doesNotMatch(readFileSync(join(root, ".devcycle/ledger.md"), "utf8"), /event=dispatch-ended/);
});

test("the watchdog never acts while a main-thread tool call is pending", async () => {
  const root = makeCycle();
  mkdirSync(join(root, ".devcycle/dispatch"), { recursive: true });
  const env = { DEVCYCLE_DRIVE_HEARTBEAT_MS: "50", DEVCYCLE_DRIVE_WATCHDOG_GRACE_MS: "1" };
  const r = await drive(root, [
    { ledger: [DISPATCHED_1], toolUseId: "toolu_1", pauseAfterWritesMs: 300, hangMs: 1_500 },
    { ledger: [DONE[0], DONE[1]], stage: "branch-review" },
  ], { env, beforeStart: (h) => seedDispatch(root, h.env.HOME, "interrupted") });
  assert.notEqual(r.records[0].exitReason, "dead-dispatch");
  assert.doesNotMatch(readFileSync(join(root, ".devcycle/ledger.md"), "utf8"), /event=dispatch-ended/);
});

test("the watchdog never acts while a sibling dispatch is running", async () => {
  const root = makeCycle();
  mkdirSync(join(root, ".devcycle/dispatch"), { recursive: true });
  const env = { DEVCYCLE_DRIVE_HEARTBEAT_MS: "50", DEVCYCLE_DRIVE_WATCHDOG_GRACE_MS: "1" };
  const sibling = "task=2 event=dispatched outcome=model x ref=.devcycle/briefs/2-implementer.md key=2/dispatched/0/0";
  const r = await drive(root, [
    { ledger: [DISPATCHED_1, sibling], toolUseId: "toolu_1", toolResult: true, hangMs: 1_500 },
    { ledger: [DONE[0], DONE[1]], stage: "branch-review" },
  ], { env, beforeStart: (h) => {
    seedDispatch(root, h.env.HOME, "interrupted");
    writeFileSync(join(root, ".devcycle/dispatch/2-implementer-0-0.json"), JSON.stringify({ startedAt: "2026-10-28T08:00:00Z", sessionId: "stub-session-1" }) + "\n");
    const slug = join(h.env.HOME, ".claude", "projects", platform.projectSlug(root));
    writeFileSync(join(slug, "stub-session-1", "subagents", "agent-a2.jsonl"),
      readFileSync(HEALTH_FIX("pending-tool"), "utf8").replaceAll("5-implementer.md", "2-implementer.md"));
  } });
  assert.notEqual(r.records[0].exitReason, "dead-dispatch");
});

test("a session with no result event records its priced estimate as costUsdEstimated, never as costUsd", async () => {
  const crashing = { ledger: [line(1, "report-received")], noResult: true, exitCode: 1, usage: { input_tokens: 300_000 } };
  const r = await drive(makeCycle(), [crashing], { flags: ["--max-usd", "1"] });
  assert.equal(r.code, 6, r.out);
  assert.deepEqual(r.records.map((x) => [x.costUsd, Math.round(x.costUsdEstimated * 100) / 100]), [[undefined, 0.6], [undefined, 0.6]]);
  const measured = await drive(makeCycle(), [{ ledger: DONE, stage: "branch-review", costUsd: 0.25 }]);
  assert.deepEqual([measured.records[0].costUsd, measured.records[0].costUsdEstimated], [0.25, undefined]);
});
