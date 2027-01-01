// src/execute/drive-execution.mjs, how it judges and ends the sessions it starts: stalls, churn, silence,
// usage limits, cost, transcripts and stop reasons.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { classifyDrive } from "../../src/execute/drive-result.mjs";
import { writeInto } from "./helpers.mjs";
import platform from "../../workflows/lib/platform.js";
import { MODEL, line, DONE, makeCycle, harness, records, startDriver, drive, effortRow, statePathOf, resultOf, driveLogOf, HEALTH_FIX, seedDispatch } from "./drive-execution-harness.mjs";

// src/execute/drive-signal.mjs's reasons, pinned verbatim: the driver passes each one through untouched.
const STOP_REASONS = ["needs-user", "knob-drift", "foreign-state", "resume-check", "branch", "depth-at-start",
  "scope-change", "no-driver", "not-opted-in", "cycle-format", "plugin-updated"];

// What each session's drive row records as an estimate, in cents; null where the session reported its cost.
const estimatesOf = (rows) => rows.map((r) => (r.costUsdEstimated === undefined ? null : Math.round(r.costUsdEstimated * 100) / 100));
const FINISH = { ledger: DONE, stage: "branch-review", costUsd: 0 };

// The transcript of the stub's session `n`, under the harness's HOME.
const writeTranscript = (h, root, n, text) =>
  writeInto(join(h.env.HOME, ".claude", "projects", platform.projectSlug(root)), `stub-session-${n}.jsonl`, text);

test("a leftover advisor cap stops no run, and a consultation in the stream reaches neither the log, the drive row nor the progress file", async () => {
  const consultation = [
    { type: "assistant", parent_tool_use_id: null, message: { id: "msg_1", content: [{ type: "server_tool_use", id: "srv_1", name: "advisor", input: {} }], usage: { input_tokens: 1 } } },
    { type: "assistant", parent_tool_use_id: null, message: { id: "msg_1", content: [{ type: "advisor_tool_result", tool_use_id: "srv_1", content: { type: "advisor_redacted_result", encrypted_content: "x" } }], usage: { input_tokens: 1 } } },
  ];
  const root = makeCycle({ drive: `${effortRow("high")} advisor=opus:1~sonnet` });
  const r = await drive(root, [{ ledger: [line(1, "report-received")], events: consultation }, { ledger: DONE, stage: "branch-review" }]);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls.length, 2, "the session after the reached cap still starts");
  assert.doesNotMatch(driveLogOf(root), /advisor/);
  assert.deepEqual(r.records.flatMap((row) => Object.keys(row)).filter((key) => key.startsWith("advisor")), []);
  assert.equal("advisor" in JSON.parse(readFileSync(join(root, ".devcycle", "drive-progress.json"), "utf8")), false);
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

// A session killed or crashed before its result event reports no cost; the driver prices the usage
// it streamed instead. 300k uncached input tokens on claude-sonnet-5-5 ($2 per million) is $0.60 a
// session.
test("a session that ends without a result event is priced from the usage it streamed, once per request", async () => {
  const crashing = { ledger: [line(1, "report-received")], noResult: true, exitCode: 1, usage: { input_tokens: 300_000 } };
  const r = await drive(makeCycle(), [crashing, FINISH]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(estimatesOf(r.records), [0.6, null]);
  // One request streamed once per content block is priced once.
  const repeated = await drive(makeCycle(), [{ ...crashing, messageId: "msg_1", repeat: 3 }, FINISH]);
  assert.equal(repeated.code, 0, repeated.out);
  assert.deepEqual(estimatesOf(repeated.records), [0.6, null]);
  assert.match(repeated.out, /session 1 ended — [^\n]*, ~\$0\.60 estimated\n/);
});

// Claude Code writes a session's transcript, and each subagent's beside it under
// <session id>/subagents/, as it goes, so both outlive a killed session. A request appears once
// per content block, and a transcript request the stream also carried is priced once. A subagent's
// rows carry the output count from before the request generated anything — the same on every row,
// as Claude Code 2.1.296 writes them — so only its content's length says what it produced. The
// stub's sessions are stub-session-<n>.
// A Workflow's agents are written one level further down, a folder per run.
const WORKFLOW_RUN = "subagents/workflows/wf_1";

test("a session that ends without a result event is also charged its subagents' spend, read from the transcripts it left", async () => {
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
  const h = harness([crashing, crashing, FINISH], {});
  transcriptsFor(join(h.env.HOME, ".claude", "projects"), root, 3, files);
  const r = await startDriver(root, h).result();
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(estimatesOf(records(h)), [0.6, 0.6, null]);

  // CLAUDE_CONFIG_DIR moves Claude Code's whole config home, transcripts included.
  const moved = makeCycle();
  const config = makeTempDir("devcycle-drive-config-");
  const hm = harness([crashing, crashing, FINISH], { CLAUDE_CONFIG_DIR: config });
  transcriptsFor(join(config, "projects"), moved, 3, files);
  const fromConfig = await startDriver(moved, hm).result();
  assert.equal(fromConfig.code, 0, fromConfig.out);
  assert.deepEqual(estimatesOf(records(hm)), [0.6, 0.6, null], "the transcripts under CLAUDE_CONFIG_DIR were not read");

  const nested = makeCycle();
  const wf = harness([crashing, crashing, FINISH], {});
  transcriptsFor(join(wf.env.HOME, ".claude", "projects"), nested, 3, { "<sid>.jsonl": [], [`<sid>/${WORKFLOW_RUN}/agent-w1.jsonl`]: subagent });
  const workflow = await startDriver(nested, wf).result();
  assert.equal(workflow.code, 0, workflow.out);
  assert.deepEqual(estimatesOf(records(wf)), [0.6, 0.6, null], "a workflow agent's spend was not charged");

  // Both carry the request's 120 content blocks, the stub's 35-character one: 300k input tokens
  // ($0.60) and 2,100 output tokens ($0.02, or $0.04 with the characters counted twice).
  const shared = makeCycle();
  const crashingShared = { ...crashing, usage: { input_tokens: 300_000 }, messageId: "msg_main", repeat: 120 };
  const sh2 = harness([crashingShared, crashingShared, FINISH], {});
  const sharedRequest = assistant("msg_main", { input_tokens: 300_000, output_tokens: 1 }, [{ type: "tool_use", name: "Bash" }]);
  transcriptsFor(join(sh2.env.HOME, ".claude", "projects"), shared, 3, { "<sid>.jsonl": Array(120).fill(sharedRequest) });
  const once = await startDriver(shared, sh2).result();
  assert.equal(once.code, 0, once.out);
  assert.deepEqual(estimatesOf(records(sh2)), [0.62, 0.62, null], "a request in both the stream and the transcript was priced twice");
});

// DEVCYCLE_DRIVE_IDLE_MS shortens the 30-minute silence after which the driver stops a session.
// Its clock runs from the spawn, and on a loaded machine the stub can take seconds to start (2.6 s
// measured with 16 starting at once), so a session that must reach its result or ledger line first
// gets several times that. A session stopped before any result is judged the same however early it is
// stopped, so those keep a short limit. The runs share nothing, so each test starts its four at once.
test("a session silent past the idle limit after its result is no usage limit; one silent before any result counts as a stall", async () => {
  const short = { DEVCYCLE_DRIVE_IDLE_MS: "300" };
  const long = { DEVCYCLE_DRIVE_IDLE_MS: "15000" };
  const [finished, waited, hung, mixed] = await Promise.all([
    drive(makeCycle(), [{ ledger: DONE, stage: "branch-review", hangAfterResultMs: 60000 }], { flags: ["--max-backoff", "0"], env: long }),
    drive(makeCycle(), [{ hangMs: 60000 }], { flags: ["--max-backoff", "0"], env: short }),
    // A dispatch alone is no progress. This session must reach its ledger line before the stop.
    drive(makeCycle(), [{ ledger: [line(1, "dispatched")], hangMs: 60000 }], { flags: ["--max-backoff", "0", "--max-stalls", "1"], env: long }),
    drive(makeCycle(), [{ ledger: [line(1, "dispatched")] }, { hangMs: 60000 }], { flags: ["--max-backoff", "0", "--max-stalls", "2"], env: long }),
  ]);
  assert.equal(finished.code, 0, finished.out);
  assert.deepEqual(finished.records.map((x) => x.exitReason), ["handoff"]);

  // Silence with no rate-limit signal may still be a limit, so it is waited out — and counted.
  assert.equal(waited.code, 6, waited.out);
  assert.deepEqual(waited.records.map((x) => [x.exitReason, x.stallCount]), [["budget", 1]]);

  assert.equal(hung.code, 5, hung.out);
  assert.match(hung.out, /stalled: 1 sessions in a row added no ledger line beyond a dispatch's start or ending; the last went silent with no usage-limit signal/);
  assert.deepEqual(hung.records.map((x) => [x.exitReason, x.stallCount]), [["stalled", 1]]);

  // A stall count built partly by a session that ended is not a run of silent sessions.
  assert.equal(mixed.code, 5, mixed.out);
  assert.match(mixed.out, /stalled: 2 sessions in a row added no ledger line beyond a dispatch's start or ending; the last went silent/);
  assert.deepEqual(mixed.records.map((x) => [x.exitReason, x.stallCount]), [["stalled", 1], ["stalled", 2]]);
});

// A subagent can work for longer than the idle limit without its session printing a line, so a
// session stopped for silence is judged on its ledger lines exactly as one that ended: a line beyond
// a dispatch is no stall, and a report, verdict or commit is no churn either. It is still waited out
// as a possible limit. Like the sessions above, it must reach its ledger lines before the stop.
test("a session stopped for silence is judged on the same progress as one that ended", async () => {
  const flags = ["--max-backoff", "0", "--max-stalls", "1", "--max-churn", "1"];
  const env = { DEVCYCLE_DRIVE_IDLE_MS: "15000" };
  const silentAfter = (ledger) => drive(makeCycle(), [{ ledger, hangMs: 60000 }], { flags, env });
  const outcomes = [DONE[0], line(1, "report-received"), line(1, "review-verdict")];
  const [decided, ...progressed] = await Promise.all(
    [[line(1, "user-decision")], ...outcomes.map((outcome) => [line(1, "dispatched"), outcome])].map(silentAfter));
  for (const [i, r] of progressed.entries()) {
    assert.equal(r.code, 6, `${outcomes[i]}: ${r.out}`);
    assert.match(r.out, /waiting it out would pass --max-backoff/);
    assert.deepEqual(r.records.map((x) => [x.exitReason, x.stallCount]), [["budget", 0]], outcomes[i]);
  }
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

test("a budget end records why: wait-cap past --max-backoff", async () => {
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
  const r = await drive(makeCycle(), [crashing, crashing, FINISH]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.records.slice(0, 2).map((x) => [x.costUsd, Math.round(x.costUsdEstimated * 100) / 100]), [[undefined, 0.6], [undefined, 0.6]]);
  const measured = await drive(makeCycle(), [{ ledger: DONE, stage: "branch-review", costUsd: 0.25 }]);
  assert.deepEqual([measured.records[0].costUsd, measured.records[0].costUsdEstimated], [0.25, undefined]);
  assert.match(measured.out, /session 1 ended — [^\n]*, \$0\.25\n/);
});

// The transcripts are listed only for a session that reported no cost, with no try around the call, so
// a listing error that got out would end the run. A file where the folder belongs fails with ENOTDIR.
test("a subagents folder, or a workflows folder, that cannot be listed leaves the run and its estimate as they were", async () => {
  const crashing = { ledger: [line(1, "report-received")], noResult: true, exitCode: 1, usage: { input_tokens: 300_000 } };
  for (const unlistable of [null, "subagents", "subagents/workflows"]) {
    const root = makeCycle();
    const r = await drive(root, [crashing, FINISH], {
      beforeStart: (h) => {
        // The main transcript is what gets the session's folder looked for.
        writeTranscript(h, root, 1, "");
        if (unlistable) writeInto(join(h.env.HOME, ".claude", "projects", platform.projectSlug(root)), `stub-session-1/${unlistable}`, "");
      },
    });
    assert.equal(r.code, 0, `${unlistable}: ${r.out}`);
    assert.equal(r.calls.length, 2, unlistable);
    assert.deepEqual(estimatesOf(r.records), [0.6, null], unlistable);
  }
});
