import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ADVISOR_CAP_REASON, CONSULTATION_LINE, advisorBlocks, advisorCapDetail, advisorEndPart, advisorRowFields, advisorUseOfRun, consultationLine, countsTowardCap, createAdvisorTally, runAdvisorTotal } from "../../scripts/advisor-use.mjs";
import { costUSD } from "../../scripts/pricing.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";

// The shapes the 2026-12-04 probe transcripts hold: one consultation as two assistant entries of one message.
const ITER = { type: "advisor_message", model: "claude-opus-5-5", input_tokens: 22708, output_tokens: 296, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const OWN = { type: "message", input_tokens: 2, output_tokens: 79, cache_read_input_tokens: 6964, cache_creation_input_tokens: 0 };
const use = (id) => ({ type: "server_tool_use", id, name: "advisor", input: {} });
const result = (id, content = { type: "advisor_redacted_result", encrypted_content: "x" }) => ({ type: "advisor_tool_result", tool_use_id: id, content });
const assistant = (content, { id = "msg_1", iterations, parent = null, model = "claude-sonnet-5-5" } = {}) =>
  ({ type: "assistant", parent_tool_use_id: parent, message: { id, model, content, usage: { input_tokens: 1, ...(iterations ? { iterations } : {}) } } });

test("advisorBlocks opens on an advisor server_tool_use and closes on its result, naming the outcome", () => {
  assert.deepEqual(advisorBlocks(assistant([use("s1")])), { opens: ["s1"], closes: [] });
  assert.deepEqual(advisorBlocks(assistant([result("s1")])), { opens: [], closes: [{ id: "s1", outcome: "reviewed" }] });
  assert.deepEqual(advisorBlocks(assistant([result("s2", { type: "advisor_result", text: "t" })])).closes, [{ id: "s2", outcome: "reviewed" }]);
  assert.deepEqual(advisorBlocks(assistant([result("s3", { type: "advisor_tool_result_error", error_code: "overloaded" })])).closes,
    [{ id: "s3", outcome: "unavailable (overloaded)" }]);
  assert.deepEqual(advisorBlocks(assistant([result("s4", { type: "advisor_tool_result_error" })])).closes, [{ id: "s4", outcome: "unavailable (unknown)" }]);
  assert.deepEqual(advisorBlocks(assistant([result("s5", { type: "advisor_future_result" })])).closes, [{ id: "s5", outcome: "reviewed" }], "forward-compatible");
  assert.deepEqual(advisorBlocks(assistant([{ type: "server_tool_use", id: "w", name: "web_search" }, { type: "tool_use", id: "t", name: "Bash" }])), { opens: [], closes: [] });
  for (const odd of [null, {}, { type: "result" }, { type: "assistant" }, { type: "assistant", message: { content: "text" } }])
    assert.deepEqual(advisorBlocks(odd), { opens: [], closes: [] });
  assert.equal(countsTowardCap("reviewed"), true);
  assert.equal(countsTowardCap("unknown"), true);
  assert.equal(countsTowardCap("unavailable (overloaded)"), false);
});

test("the consultation and session-end lines", () => {
  const line = consultationLine({ session: 3, alias: "opus", ordinal: 2, outcome: "reviewed", task: "4" });
  assert.equal(line, "session 3 · advisor opus consulted (2) · reviewed · task=4");
  assert.equal(consultationLine({ session: 1, alias: "opus", ordinal: 1, outcome: "unavailable (overloaded)", subagent: true }),
    "session 1 · advisor opus consulted (1) · unavailable (overloaded) · subagent");
  assert.match(line, CONSULTATION_LINE);
  assert.doesNotMatch("session 3 · 12 tool calls · task=4 event=committed outcome=ok", CONSULTATION_LINE);
});

const FX = (name) => fileURLToPath(new URL(`../fixtures/advisor-capture/${name}`, import.meta.url));
const records = (name) => readFileSync(FX(name), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const STREAM = records("stream.jsonl");
const RESULT = STREAM.find((e) => e.type === "result");
const ORACLE = RESULT.modelUsage["claude-opus-5-5"].costUSD;
const MAIN_ITER = records("main.jsonl").flatMap((e) => e.message.usage?.iterations ?? []).find((i) => i.type === "advisor_message");
const transcriptEntry = (id, blocks, iterations) =>
  JSON.stringify({ type: "assistant", message: { id, model: "claude-sonnet-5-5", content: blocks, usage: { input_tokens: 1, iterations } } }) + "\n";

test("the captured stream with its transcripts counts both consultations and prices them at the modelUsage figure", () => {
  const tally = createAdvisorTally({ alias: "opus", transcripts: () => [FX("main.jsonl"), FX("subagent.jsonl")] });
  for (const event of STREAM) tally.see(event);
  const end = tally.end(RESULT);
  assert.equal(end.calls, 2, "the subagent consultation the stream missed is counted from its transcript");
  assert.ok(Math.abs(end.costUsd - ORACLE) < 1e-9, `${end.costUsd} vs ${ORACLE}`);
  assert.ok(end.costUsd > 0);
  assert.deepEqual([end.costUnmeasured, end.countUnknown, end.unclosed], [false, false, []]);
});

test("the captured stream alone prices nothing, so its cost is unmeasured and never $0.00", () => {
  const tally = createAdvisorTally({ alias: "opus" });
  for (const event of STREAM) tally.see(event);
  const end = tally.end(RESULT);
  assert.deepEqual([end.calls, end.costUsd, end.costUnmeasured], [1, null, true]);
  assert.equal(advisorEndPart(end), "; advisor opus: 1 consultation, cost unknown");
});

test("the transcript read is incremental: a half-written line waits, a repeated entry is priced once", () => {
  const dir = makeTempDir("devcycle-advisor-tally-");
  const file = join(dir, "main.jsonl");
  const text = readFileSync(FX("main.jsonl"), "utf8");
  const cut = text.indexOf("\n", text.indexOf("advisor_tool_result")) - 5;
  writeFileSync(file, text.slice(0, cut));
  const tally = createAdvisorTally({ alias: "opus", transcripts: () => [file] });
  assert.equal(tally.read().calls, 0, "the line holding the result is not complete yet");
  appendFileSync(file, text.slice(cut));
  assert.equal(tally.read().calls, 1, "the half-written line is read whole once its end arrives");
  appendFileSync(file, text);
  const live = tally.read();
  assert.equal(live.calls, 1, "the repeated entries count once");
  assert.equal(live.costUsd, costUSD(MAIN_ITER, MAIN_ITER.model));
  assert.equal(live.costUnmeasured, false);
  assert.deepEqual(Object.keys(tally).sort(), ["end", "read", "see"]);
  assert.equal(createAdvisorTally({ alias: "opus", transcripts: () => [join(dir, "missing.jsonl")] }).read().calls, 0, "a missing file is no lines");
});

test("a transcript that fails on read adds nothing and never throws; one that shrank is read again from its start", () => {
  const dir = makeTempDir("devcycle-advisor-tally-");
  const file = join(dir, "main.jsonl");
  const entry = (id) => transcriptEntry(`m_${id}`, [result(id)], [ITER]);
  writeFileSync(file, entry("s1") + entry("s2").slice(0, -10));
  // A directory opens like a file and fails on the read.
  const tally = createAdvisorTally({ alias: "opus", transcripts: () => [dir, file] });
  assert.equal(tally.read().calls, 1, "the transcript after the unreadable one is still read");
  writeFileSync(file, entry("s3"));
  assert.equal(tally.read().calls, 2, "the offset and the kept half line are both dropped");
});

test("an errored consultation the stream shows is closed as unavailable and does not spend the cap", () => {
  const tally = createAdvisorTally({ alias: "opus" });
  tally.see(assistant([use("s1")], { parent: "toolu_1" }));
  assert.deepEqual(tally.see(assistant([result("s1", { type: "advisor_tool_result_error", error_code: "overloaded" })])),
    [{ ordinal: 1, outcome: "unavailable (overloaded)", subagent: true }]);
  assert.equal(tally.end(null).calls, 0);
});

test("fewer priced iterations than consultations is a floor; an unpriceable or stand-in-priced model prices nothing", () => {
  const partial = createAdvisorTally({ alias: "opus", transcripts: () => [FX("main.jsonl")] });
  for (const id of ["s_a", "s_b"]) { partial.see(assistant([use(id)], { id: `m_${id}` })); partial.see(assistant([result(id)], { id: `m_${id}` })); }
  const p = partial.end(null);
  assert.deepEqual([p.calls, p.costUsd, p.costUnmeasured], [2, costUSD(MAIN_ITER, MAIN_ITER.model), true]);
  assert.equal(advisorEndPart(p), `; advisor opus: 2 consultations, at least $${p.costUsd.toFixed(2)}`);
  const dir = makeTempDir("devcycle-advisor-tally-");
  for (const model of ["claude-opus-5-9", "claude-mystery-1"]) {
    const file = join(dir, `${model}.jsonl`);
    writeFileSync(file, transcriptEntry("m1", [result("s1")], [{ ...ITER, model }]));
    const end = createAdvisorTally({ alias: "opus", transcripts: () => [file] }).end(null);
    assert.deepEqual([end.calls, end.costUsd, end.costUnmeasured], [1, null, true], model);
  }
});

test("an errored consultation never counts, but its priced iteration is spend; no consultation is a measured $0", () => {
  const dir = makeTempDir("devcycle-advisor-tally-");
  const file = join(dir, "t.jsonl");
  writeFileSync(file, transcriptEntry("m1", [result("s1", { type: "advisor_tool_result_error", error_code: "overloaded" })], [OWN, ITER]));
  const errored = createAdvisorTally({ alias: "opus", transcripts: () => [file] }).end(null);
  assert.deepEqual([errored.calls, errored.costUsd, errored.costUnmeasured], [0, costUSD(ITER, ITER.model), false]);
  const empty = join(dir, "quiet.jsonl");
  writeFileSync(empty, "");
  const quiet = createAdvisorTally({ alias: "opus", transcripts: () => [empty] }).end(null);
  assert.deepEqual(quiet, { alias: "opus", calls: 0, costUsd: 0, costUnmeasured: false, countUnknown: false, unclosed: [] });
  assert.equal(advisorEndPart(quiet), "; advisor opus: not consulted");
  const unseen = createAdvisorTally({ alias: "opus" });
  unseen.see(assistant([{ type: "text", text: "hi" }]));
  assert.deepEqual(unseen.end({ type: "result", modelUsage: { "claude-sonnet-5-5": {}, "claude-opus-5-5": {} } }),
    { alias: "opus", calls: null, costUsd: null, costUnmeasured: true, countUnknown: true, unclosed: [] });
  const ranOnIt = createAdvisorTally({ alias: "opus" });
  ranOnIt.see(assistant([{ type: "text", text: "hi" }], { model: "claude-opus-5-5" }));
  assert.equal(ranOnIt.end({ type: "result", modelUsage: { "claude-opus-5-5": {} } }).calls, 0, "a model the session ran on is not the advisor");
  const open = createAdvisorTally({ alias: "opus" });
  open.see(assistant([use("s9")], { id: "m9" }));
  assert.deepEqual(open.end(null).unclosed, [{ ordinal: 1, subagent: false }]);
});

const ERRORED = { type: "advisor_tool_result_error", error_code: "overloaded" };
const transcriptOf = (...entries) => {
  const file = join(makeTempDir("devcycle-advisor-tally-"), "t.jsonl");
  writeFileSync(file, entries.join(""));
  return file;
};
const endOfTranscripts = (...paths) => createAdvisorTally({ alias: "opus", transcripts: () => paths }).end(null);
const figures = ({ calls, costUsd, costUnmeasured }) => [calls, costUsd, costUnmeasured];

test("a transcript that was not read leaves the cost unmeasured, never $0, until a later read recovers it", () => {
  const dir = makeTempDir("devcycle-advisor-tally-");
  const file = join(dir, "main.jsonl");
  assert.deepEqual(figures(endOfTranscripts()), [0, null, true], "no transcript was found");
  assert.deepEqual(figures(endOfTranscripts(file)), [0, null, true], "the main transcript is missing");
  assert.equal(advisorEndPart(endOfTranscripts()), "; advisor opus: 0 consultations, cost unknown");
  const tally = createAdvisorTally({ alias: "opus", transcripts: () => [file] });
  assert.deepEqual(figures(tally.read()), [0, null, true]);
  writeFileSync(file, "");
  assert.deepEqual(figures(tally.read()), [0, 0, false], "the file that appeared is no longer flagged");
});

test("a running session adds nothing to the run total until it has consulted or has a transcript on disk", () => {
  const dir = makeTempDir("devcycle-advisor-tally-");
  const file = join(dir, "main.jsonl");
  let paths = [];
  const tally = createAdvisorTally({ alias: "opus", transcripts: () => paths });
  assert.equal(tally.read({ running: true }), null, "before the init event");
  paths = [file];
  assert.equal(tally.read({ running: true }), null, "before the transcript file exists");
  writeFileSync(file, "");
  assert.deepEqual(figures(tally.read({ running: true })), [0, 0, false]);
  for (const unreadable of [dir, null]) {
    const flagged = createAdvisorTally({ alias: "opus", transcripts: () => [unreadable] });
    assert.deepEqual(figures(flagged.read({ running: true })), [0, null, true], `${unreadable}`);
  }
  const streamed = createAdvisorTally({ alias: "opus" });
  streamed.see(assistant([use("s1")]));
  assert.deepEqual(figures(streamed.read({ running: true })), [1, null, true], "the stream saw a consultation");
});

test("an unreadable subagent transcript beside a priced main one makes the cost a floor", () => {
  const unreadable = makeTempDir("devcycle-advisor-tally-");
  const end = endOfTranscripts(FX("main.jsonl"), unreadable);
  assert.deepEqual(figures(end), [1, costUSD(MAIN_ITER, MAIN_ITER.model), true]);
  assert.match(advisorEndPart(end), /^; advisor opus: 1 consultation, at least \$/);
});

test("any unpriceable iteration flags the cost, an errored consultation's own included", () => {
  const stranger = { ...ITER, model: "claude-mystery-1" };
  assert.deepEqual(figures(endOfTranscripts(transcriptOf(transcriptEntry("m1", [result("s1", ERRORED)], [stranger])))), [0, null, true]);
  const beside = transcriptOf(transcriptEntry("m1", [result("s1", ERRORED)], [ITER, stranger]), transcriptEntry("m1", [result("s2")], [ITER, stranger]));
  assert.deepEqual(figures(endOfTranscripts(beside)), [1, costUSD(ITER, ITER.model), true]);
});

test("an errored consultation's priced iteration never covers for a counted one", () => {
  const spent = costUSD(ITER, ITER.model);
  const uncovered = transcriptOf(transcriptEntry("m1", [result("s1", ERRORED)], [ITER]), transcriptEntry("m2", [result("s2")], []));
  assert.deepEqual(figures(endOfTranscripts(uncovered)), [1, spent, true]);
  const apart = transcriptOf(transcriptEntry("m1", [result("s1", ERRORED)], []), transcriptEntry("m2", [result("s2")], [ITER]));
  assert.deepEqual(figures(endOfTranscripts(apart)), [1, spent, false]);
  const together = transcriptOf(transcriptEntry("m1", [result("s1", ERRORED), result("s2")], [ITER]));
  assert.deepEqual(figures(endOfTranscripts(together)), [1, spent, false]);
});

test("billed errored consultations show their spend on the end line and are no uncountable use", () => {
  const usage = { type: "result", modelUsage: { "claude-opus-5-5": {} } };
  const billed = transcriptOf(transcriptEntry("m1", [result("s1", ERRORED)], [ITER]));
  const end = createAdvisorTally({ alias: "opus", transcripts: () => [billed] }).end(usage);
  assert.deepEqual([...figures(end), end.countUnknown], [0, costUSD(ITER, ITER.model), false, false]);
  assert.equal(advisorEndPart(end), `; advisor opus: 0 consultations, $${costUSD(ITER, ITER.model).toFixed(2)}`);
  const streamed = createAdvisorTally({ alias: "opus" });
  streamed.see(assistant([use("s1")]));
  streamed.see(assistant([result("s1", ERRORED)]));
  assert.equal(streamed.end(usage).countUnknown, false, "the stream saw the consultation");
});

test("advisorUseOfRun sums measured cost and counts unmeasured sessions, an old $0 row among them", () => {
  const drive = (fields) => ({ kind: "drive", sessionHash: "h", ...fields });
  assert.deepEqual(advisorUseOfRun([{ kind: "run" }, drive({})]), { passed: false, alias: null, calls: 0, costUsd: 0, unmeasured: 0, countUnknown: false, used: 0 });
  assert.deepEqual(advisorUseOfRun([drive({ advisorCalls: 2, advisorCostUsd: 0.25 }), drive({ advisorCalls: 0, advisorCostUsd: 0 }), { kind: "dispatch", advisorCalls: 9 }]),
    { passed: true, alias: null, calls: 2, costUsd: 0.25, unmeasured: 0, countUnknown: false, used: 2 });
  assert.deepEqual(advisorUseOfRun([drive({ advisorCalls: 9, advisorCostUsd: 0 }), drive({ advisorCalls: 1, advisorCostUnmeasured: true }), drive({ advisorCalls: 2, advisorCostUsd: 0.5 })]),
    { passed: true, alias: null, calls: 12, costUsd: 0.5, unmeasured: 2, countUnknown: false, used: 12 }, "the pre-fix row and the flagged row are unmeasured");
  assert.deepEqual(advisorUseOfRun([drive({ advisorCalls: 1, advisorCostUsd: 0.1 }), drive({ advisorCountUnknown: true, advisorCostUnmeasured: true })]),
    { passed: true, alias: null, calls: 1, costUsd: 0.1, unmeasured: 1, countUnknown: true, used: Infinity });
  const named = [drive({ advisorAlias: "sonnet", advisorCalls: 1 }), drive({ advisorAlias: "opus", advisorCalls: 1 }), drive({ advisorCalls: 1 })];
  assert.equal(advisorUseOfRun(named).alias, "opus", "the newest row that names one");
});

test("runAdvisorTotal adds the running session to the finished ones; advisorRowFields writes only what is known", () => {
  const run = { passed: true, calls: 9, costUsd: 4.27, unmeasured: 0, countUnknown: false, used: 9 };
  const session = { alias: "opus", calls: 3, costUsd: 1.5, costUnmeasured: false, countUnknown: false };
  assert.deepEqual(runAdvisorTotal({ alias: "opus", run, session }), { alias: "opus", calls: 12, costUsd: 5.77, unmeasured: 0, countUnknown: false });
  assert.deepEqual(runAdvisorTotal({ alias: "opus", run, session: { ...session, costUsd: null, costUnmeasured: true } }),
    { alias: "opus", calls: 12, costUsd: 4.27, unmeasured: 1, countUnknown: false });
  assert.deepEqual(runAdvisorTotal({ alias: "opus", run }), { alias: "opus", calls: 9, costUsd: 4.27, unmeasured: 0, countUnknown: false });
  assert.deepEqual(runAdvisorTotal({ alias: null, run }), { calls: 9, costUsd: 4.27, unmeasured: 0, countUnknown: false });
  assert.deepEqual(advisorRowFields({ alias: "opus", calls: 2, costUsd: 0.25, costUnmeasured: false, countUnknown: false, unclosed: [] }), { advisorAlias: "opus", advisorCalls: 2, advisorCostUsd: 0.25 });
  assert.deepEqual(advisorRowFields({ alias: "opus", calls: 2, costUsd: null, costUnmeasured: true, countUnknown: false, unclosed: [] }), { advisorAlias: "opus", advisorCalls: 2, advisorCostUnmeasured: true });
  assert.deepEqual(advisorRowFields({ alias: "opus", calls: null, costUsd: null, costUnmeasured: true, countUnknown: true, unclosed: [] }), { advisorAlias: "opus", advisorCostUnmeasured: true, advisorCountUnknown: true });
  assert.deepEqual(advisorRowFields({ alias: "opus", calls: 0, costUsd: 0, costUnmeasured: false, countUnknown: false, unclosed: [] }), { advisorAlias: "opus", advisorCalls: 0, advisorCostUsd: 0 });
});

test("the session-end part and the advisor-cap detail word measured, partial and unknown costs", () => {
  const use = (fields) => ({ alias: "opus", countUnknown: false, unclosed: [], ...fields });
  assert.equal(advisorEndPart(use({ calls: 3, costUsd: 0.414, costUnmeasured: false })), "; advisor opus: 3 consultations, $0.41");
  assert.equal(advisorEndPart(use({ calls: 1, costUsd: null, costUnmeasured: true })), "; advisor opus: 1 consultation, cost unknown");
  assert.equal(advisorEndPart(use({ calls: null, costUsd: null, costUnmeasured: true, countUnknown: true })), "; advisor opus: used, count unknown");
  assert.equal(advisorEndPart(use({ calls: 0, costUsd: 0, costUnmeasured: false })), "; advisor opus: not consulted");
  assert.equal(ADVISOR_CAP_REASON, "advisor-cap");
  assert.equal(advisorCapDetail({ cap: 5, use: { calls: 6, costUsd: 0.734, unmeasured: 0, countUnknown: false } }),
    "advisor cap of 5 reached after at least 6 consultations ($0.73)");
  assert.equal(advisorCapDetail({ cap: 5, use: { calls: 9, costUsd: 0, unmeasured: 1, countUnknown: false } }),
    "advisor cap of 5 reached after at least 9 consultations (cost unknown)");
  assert.equal(advisorCapDetail({ cap: 14, use: { calls: 22, costUsd: 4.27, unmeasured: 1, countUnknown: false } }),
    "advisor cap of 14 reached after at least 22 consultations (at least $4.27 (1 session unmeasured))");
  assert.equal(advisorCapDetail({ cap: 5, use: { calls: 1, costUsd: 0.1, unmeasured: 1, countUnknown: true } }),
    "advisor cap of 5 reached: a session used the advisor and its consultations could not be counted (at least 1 counted, at least $0.10 (1 session unmeasured))");
});
