// Metric computation and safety rules in scripts/doctor.mjs, exercised
// against synthetic transcripts. No real session transcript is ever read.
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, copyFileSync, chmodSync, readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import {
  parseArgs, isDevcycleSession, contextDepth, depthBand, median,
  summarizeSession, formatReport, budgetBand, resolveDepth,
  extractPluginVersion, emitCandidates, configDrift, findTranscriptFiles,
  compareVersions, versionCohorts, isInFlight, IN_FLIGHT_MS, formatCandidate,
  cohortTable, readRunRecords, attributeFromRecord, costBand, buildJsonReport,
  emitComplianceCandidates, complianceCandidatesOf, qualitySignals, corpusDirectionOfTravel, toolCallsForDispatch,
  reviewDepthCohortTable, PER_LENS_SINGLE_SINCE, SINGLE_ONE_REVIEWER, reviewDepthMismatches, deriveEvents, attributedCost, impactScores,
  bandFor, recencyBand, inBand, runAggregates, versionProfileTable, culpritTable, lifecycle,
  renderReport, complianceIssueBody, COMPLIANCE_TYPES, NoComplianceCandidateError,
  formatComplianceCandidate, parseDraftedMarkers, complianceType, COMPLIANCE_TITLES,
  ENTRY_TAGS, PLAYBOOK_STAGE, stageSignal, splitReason, excludedRequestsOf, excludedNote, stageByVersionTable,
  owningSession, readRecords, inWindow, summarizeCorpus, groupFilesBySession, issueDraftLines, unpricedModelIssueBody, repoShape, UNPRICED_MODEL_SLUG,
  observedInheritance, KNOB_GOVERNED_AGENTS,
} from "../../scripts/doctor.mjs";
import { PRICING, costUSD, provisionalCostUSD } from "../../scripts/pricing.mjs";
import { usd } from "../../scripts/doctor-format.mjs";
import { fileURLToPath } from "node:url";
import platform from "../../workflows/lib/platform.js";

const SCRIPT = fileURLToPath(new URL("../../scripts/doctor.mjs", import.meta.url));

const usage = (i, cw, cr, o) => ({
  input_tokens: i, cache_creation_input_tokens: cw,
  cache_read_input_tokens: cr, output_tokens: o,
});

// costBand fixtures. Both default to claude-opus-5 ($5/M input, matching turn()'s default
// below), overridable via `model` so the per-model price cancels out of every ratio the
// costBand tests compare, while still being a known, fixed value for the one test that pins
// a dollar amount directly.
const usageWithSplit = ({ h1, m5, model = "claude-opus-5" } = {}) => ({
  message: {
    model,
    usage: {
      input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0,
      cache_creation: { ephemeral_1h_input_tokens: h1, ephemeral_5m_input_tokens: m5 },
    },
  },
});
const usageFlatOnly = ({ cacheCreation, model = "claude-opus-5" } = {}) => ({
  message: {
    model,
    usage: {
      input_tokens: 0, cache_creation_input_tokens: cacheCreation,
      cache_read_input_tokens: 0, output_tokens: 0,
    },
  },
});

const turn = (over = {}) => ({
  sessionId: "sess-abcdef123456", isSidechain: false, type: "assistant",
  timestamp: "2026-07-20T10:00:00.000Z", cwd: "/secret/project/path",
  gitBranch: "secret-branch",
  message: { model: "claude-opus-5", usage: usage(10, 100, 1000, 20) },
  ...over,
});

// A turn carrying exactly one tool call, priced identically to turn() so a stage-attribution
// assertion compares dollars that differ only in how many turns landed under each stage.
const toolTurn = (name, input, over = {}) => turn({
  message: { model: "claude-opus-5", usage: usage(10, 100, 1000, 20), content: [{ type: "tool_use", name, input }] },
  ...over,
});

// --- pure helpers ---

// Runs fn with CLAUDE_CONFIG_DIR set to dir, or unset when dir is undefined, then restores it.
function withConfigDir(dir, fn) {
  const saved = process.env.CLAUDE_CONFIG_DIR;
  if (dir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  }
}

test("parseArgs: defaults resolve the transcript dir under the home directory", () => {
  const a = withConfigDir(undefined, () => parseArgs([]));
  assert.equal(a.json, false);
  assert.equal(a.since, null);
  assert.equal(a.until, null);
  assert.match(a.dir, /\.claude[/\\]projects$/);
});

// Only the default is resolved here; nothing under it is read.
test("parseArgs: the default transcript dir is CLAUDE_CONFIG_DIR's projects when it is set", () => {
  const dir = join(tmpdir(), "claude-config-elsewhere");
  assert.equal(withConfigDir(dir, () => parseArgs([]).dir), join(dir, "projects"));
});

test("parseArgs: every flag is read", () => {
  const a = parseArgs(["--dir", "/tmp/x", "--since", "2026-07-01", "--until", "2026-07-31", "--json"]);
  assert.deepEqual(a, { dir: "/tmp/x", since: "2026-07-01", until: "2026-07-31", json: true, all: false, depth: false, runChecks: false, drift: null, issueBody: null });
});

test("isDevcycleSession: a devcycle attributionSkill includes the session", () => {
  assert.equal(isDevcycleSession([turn({ attributionSkill: "devcycle:cycle" })]), true);
});

test("isDevcycleSession: another plugin's bare skill name does not include it", () => {
  assert.equal(isDevcycleSession([turn({ attributionSkill: "graphify" })]), false);
  assert.equal(isDevcycleSession([turn({ attributionSkill: "superpowers:brainstorming" })]), false);
});

test("isDevcycleSession: a Skill tool call naming a devcycle skill includes the session", () => {
  const rec = turn({ message: { model: "claude-opus-5", usage: usage(1, 1, 1, 1),
    content: [{ type: "tool_use", name: "Skill", input: { skill: "devcycle:cycle" } }] } });
  assert.equal(isDevcycleSession([rec]), true);
});

test("contextDepth: sums the three input-side counters and ignores output", () => {
  assert.equal(contextDepth(usage(10, 100, 1000, 999)), 1110);
});

test("median: odd and even lengths", () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), 0);
});

test("summarizeSession: splits main thread from subagents and counts the tool mix", () => {
  const recs = [
    turn({ attributionSkill: "devcycle:cycle" }),
    turn({ isSidechain: true }),
    turn({ isSidechain: true }),
    turn({ message: { model: "claude-opus-5", usage: usage(0, 0, 0, 0),
      content: [{ type: "tool_use", name: "Bash", input: {} }, { type: "tool_use", name: "Read", input: {} }] } }),
    turn({ message: { model: "claude-opus-5", usage: usage(0, 0, 0, 0),
      content: [{ type: "tool_use", name: "Bash", input: {} }] } }),
  ];
  const s = summarizeSession("sess-abcdef123456", recs);
  assert.equal(s.turns, 5);
  assert.equal(s.mainTurns, 3);
  assert.equal(s.subagentTurns, 2);
  assert.equal(s.tools.Bash, 2);
  assert.equal(s.tools.Read, 1);
  assert.equal(s.maxDepth, 1110);
});

test("summarizeSession: identifies the session by id prefix only", () => {
  const s = summarizeSession("sess-abcdef123456", [turn({ attributionSkill: "devcycle:cycle" })]);
  assert.equal(s.id.length <= 8, true);
  assert.equal("sess-abcdef123456".startsWith(s.id), true);
});

test("summarizeSession: an entry tag with no stage signal lands in entry (stage unknown), never under the tag", () => {
  const s = summarizeSession("sess-abcdef123456", [turn({ attributionSkill: "devcycle:cycle" }), turn({}), turn({})]);
  assert.equal(s.costByStage.unattributed, undefined);
  assert.equal(s.costByStage["devcycle:cycle"], undefined);
  assert.ok(s.costByStage["entry (stage unknown)"] > 0);
});

test("summarizeSession: forward-fill does not cross transcripts", () => {
  const s = summarizeSession("sess-abcdef123456", [
    turn({ attributionSkill: "devcycle:cycle" }), turn({}), turn({ isSidechain: true, agentId: "agent-1" }),
  ]);
  assert.ok(s.costByStage.unattributed > 0);
  assert.ok(s.costByStage["entry (stage unknown)"] > s.costByStage.unattributed);
});

test("a resumed session re-attributes from the first stage signal onward — a Read of the playbook", () => {
  const s = summarizeSession("sess-abcdef123456", [
    turn({ attributionSkill: "devcycle:continue" }),
    toolTurn("Read", { file_path: "/x/.claude/plugins/cache/devcycle/devcycle/0.19.0/playbooks/executing-waves.md" }),
    turn({}),
  ]);
  assert.equal(s.costByStage["devcycle:continue"], undefined);
  assert.ok(s.costByStage["resumed (stage unknown)"] > 0, "the turn before the signal is labelled unknown");
  assert.ok(s.costByStage.execution > s.costByStage["resumed (stage unknown)"], "the signal turn and its successors are execution");
});

test("summarizeSession counts every turn per stage, main and subagent apart, priced or not", () => {
  const s = summarizeSession("sess-abcdef123456", [
    turn({ attributionSkill: "devcycle:continue" }),
    toolTurn("Read", { file_path: "/x/.claude/plugins/cache/devcycle/devcycle/0.27.0/playbooks/executing-waves.md" }),
    turn({ message: { model: "claude-mythos-9", usage: usage(10, 100, 1000, 20) } }),
    turn({ isSidechain: true, agentId: "agent-1", attributionSkill: "devcycle:continue" }),
    turn({ isSidechain: true, agentId: "agent-1" }),
  ]);
  assert.deepEqual(s.turnsByStage, {
    "resumed (stage unknown)": { main: 1, subagent: 2 },
    execution: { main: 2, subagent: 0 },
  });
  assert.deepEqual(s.unpriced, { "claude-mythos-9": 1 }, "the unpriced turn is counted, though it carries no cost");
});

test("turnsByStage counts a model request once, though Claude Code writes one record per content block", () => {
  // One request of thinking + text + tool_use is three assistant records sharing a requestId (and
  // an identical usage block); records without any request id each stand for their own request.
  const block = (requestId, over = {}) => turn({ requestId, ...over });
  const s = summarizeSession("sess-abcdef123456", [
    block("req-1"),
    block("req-1"),
    block("req-1"),
    block("req-2", { isSidechain: true, agentId: "agent-1" }),
    block("req-2", { isSidechain: true, agentId: "agent-1" }),
    turn({ message: { id: "msg-1", model: "claude-opus-5", usage: usage(10, 100, 1000, 20) } }),
    turn({ message: { id: "msg-1", model: "claude-opus-5", usage: usage(10, 100, 1000, 20) } }),
    turn({}),
    turn({}),
  ]);
  const count = (by, side) => Object.values(by).reduce((n, t) => n + t[side], 0);
  assert.equal(count(s.turnsByStage, "main"), 4, "req-1, msg-1, and the two id-less records");
  assert.equal(count(s.turnsByStage, "subagent"), 1, "req-2");
  // Counted by request now, like turnsByStage: this fixture's multi-record requests collapsed (7 -> 4, 2 -> 1).
  assert.equal(s.mainTurns, 4);
  assert.equal(s.subagentTurns, 1);
});

test("every per-turn and dollar figure counts a request once, though it spans three records", () => {
  const onePriced = costUSD(usage(10, 100, 1000, 20), "claude-opus-5");
  const callRecord = (name) => turn({
    requestId: "req-1",
    message: { model: "claude-opus-5", usage: usage(10, 100, 1000, 20), content: [{ type: "tool_use", name, input: {} }] },
  });
  const s = summarizeSession("sess-abcdef123456", [
    turn({ requestId: "req-1" }), callRecord("Bash"), callRecord("Read"),
  ]);
  assert.equal(s.turns, 1);
  assert.equal(s.mainTurns, 1);
  assert.equal(s.subagentTurns, 0);
  assert.equal(s.costUSD, onePriced);
  assert.equal(Object.values(s.costByStage).reduce((n, d) => n + d, 0), onePriced);
  assert.equal(Object.values(s.bandCounts).reduce((n, c) => n + c, 0), 1);
  assert.equal(Object.values(s.turnsByStage).reduce((n, t) => n + t.main, 0), 1);
  assert.deepEqual(s.tools, { Bash: 1, Read: 1 }, "the tool calls of every record of the request still count");
});

test("records with neither a requestId nor a message id each count as their own request", () => {
  const s = summarizeSession("sess-abcdef123456", [turn({}), turn({}), turn({ isSidechain: true }), turn({ isSidechain: true })]);
  assert.equal(s.mainTurns, 2);
  assert.equal(s.subagentTurns, 2);
  assert.equal(s.costUSD, 4 * costUSD(usage(10, 100, 1000, 20), "claude-opus-5"));
});

test("a request whose records straddle a stage change counts once, in its first record's stage", () => {
  const s = summarizeSession("sess-abcdef123456", [
    turn({ attributionSkill: "devcycle:continue", requestId: "req-1" }),
    toolTurn("Read", { file_path: "/x/.claude/plugins/cache/devcycle/devcycle/0.27.0/playbooks/executing-waves.md" },
      { attributionSkill: "devcycle:continue", requestId: "req-1" }),
  ]);
  assert.deepEqual(s.turnsByStage, { "resumed (stage unknown)": { main: 1, subagent: 0 } });
  assert.deepEqual(Object.keys(s.costByStage), ["resumed (stage unknown)"]);
});

test("a skill tag stamped on every turn of its invocation keeps the stage its signal set; a different tag resets it", () => {
  const tagged = (skill = "devcycle:continue") => ({ attributionSkill: skill });
  const s = summarizeSession("sess-abcdef123456", [
    turn(tagged()),
    toolTurn("Read", { file_path: "/x/.claude/plugins/cache/devcycle/devcycle/0.27.0/playbooks/executing-waves.md" }, tagged()),
    turn(tagged()),
    turn(tagged()),
    turn(tagged("devcycle:cycle")),
  ]);
  assert.deepEqual(s.turnsByStage, {
    "resumed (stage unknown)": { main: 1, subagent: 0 },
    execution: { main: 3, subagent: 0 },
    "entry (stage unknown)": { main: 1, subagent: 0 },
  });
});

test("a Bash read of a playbook and a Bash heredoc that writes the state file are stage signals too", () => {
  const bashRead = summarizeSession("sess-abcdef123456", [
    turn({ attributionSkill: "devcycle:continue" }),
    toolTurn("Bash", { command: "cat /x/plugins/devcycle/playbooks/planning-waves.md" }),
  ]);
  assert.ok(bashRead.costByStage.planning > 0);
  const bashWrite = summarizeSession("sess-abcdef123456", [
    turn({ attributionSkill: "devcycle:continue" }),
    toolTurn("Bash", { command: "cat > .devcycle/state.md <<'EOF'\n# devcycle state\n- stage: branch-review\n- root: /x\nEOF" }),
    turn({}),
  ]);
  assert.ok(bashWrite.costByStage["branch-review"] > 0);
});

test("a Write or Edit of the state file labels the stage it wrote, and a later signal supersedes it", () => {
  const s = summarizeSession("sess-abcdef123456", [
    turn({ attributionSkill: "devcycle:cycle" }),
    toolTurn("Write", { file_path: "/repo/.devcycle/state.md", content: "# devcycle state\n- stage: planning\n" }),
    toolTurn("Edit", { file_path: "/repo/.devcycle/state.md", old_string: "- stage: planning", new_string: "- stage: execution" }),
    turn({}),
  ]);
  assert.ok(s.costByStage.planning > 0);
  assert.ok(s.costByStage.execution > s.costByStage.planning);
});

test("stageSignal ignores unknown playbooks, other tools, and prose that merely mentions a stage", () => {
  assert.equal(stageSignal(toolTurn("Read", { file_path: "/x/playbooks/not-a-playbook.md" })), null);
  assert.equal(stageSignal(toolTurn("Grep", { pattern: "stage: execution", path: ".devcycle/state.md" })), null);
  assert.equal(stageSignal(toolTurn("Bash", { command: "echo 'the stage: execution is next'" })), null);
  assert.equal(stageSignal(turn({})), null);
  for (const name of Object.keys(PLAYBOOK_STAGE))
    assert.equal(stageSignal(toolTurn("Read", { file_path: `/x/playbooks/${name}.md` })), PLAYBOOK_STAGE[name]);
});

test("the record path still wins over an entry-tag signal", () => {
  const sessionId = "sess-abcdef123456";
  const record = {
    runId: "0123456789abcdef", pluginVersion: "0.19.0", profile: "thorough", knobs: {},
    stages: [{ stage: "planning", startedAt: "2026-07-20T09:00:00.000Z", endedAt: "2026-07-20T11:00:00.000Z", outcome: "complete" }],
    dispatches: [], verdicts: [], events: [], workloads: [], lensCosts: [], commits: [], workload: null,
  };
  const s = summarizeSession(sessionId, [
    turn({ attributionSkill: "devcycle:continue" }),
    toolTurn("Read", { file_path: "/x/playbooks/executing-waves.md" }),
  ], new Map([[createHash("sha256").update(sessionId).digest("hex"), record]]));
  assert.equal(s.attributionSource, "record");
  assert.ok(s.costByStage.planning > 0);
  assert.equal(s.costByStage.execution, undefined);
});

test("splitReason buckets a forward-filled session by why it has no record", () => {
  assert.equal(splitReason({ firstTag: "devcycle:doctor", pluginVersion: "0.19.0" }), "standalone");
  assert.equal(splitReason({ firstTag: "devcycle:cycle", pluginVersion: "0.12.0" }), "predates-run-records");
  assert.equal(splitReason({ firstTag: "devcycle:cycle", pluginVersion: "unknown" }), "predates-run-records");
  assert.equal(splitReason({ firstTag: "devcycle:cycle", pluginVersion: "0.13.0" }), "record-missing");
  const s = summarizeSession("sess-abcdef123456", [turn({ attributionSkill: "devcycle:learn" })]);
  assert.equal(s.attributionSplitReason, "standalone");
  assert.equal(s.attributionEntry, null);
  const json = buildJsonReport([s]);
  assert.deepEqual(json.sessions[0].attribution, { source: "forward-filled", entry: null, splitReason: "standalone" });
});

test("summarizeSession: no explicit attribution anywhere in the transcript stays unattributed", () => {
  const s = summarizeSession("sess-abcdef123456", [turn({}), turn({})]);
  assert.equal(Object.keys(s.costByStage).length, 1);
  assert.equal(s.costByStage.unattributed > 0, true);
});

test("formatReport: discloses the forward-fill attribution caveat", () => {
  const out = formatReport([summarizeSession("sess-abcdef123456", [turn({ attributionSkill: "devcycle:cycle" })])]);
  assert.match(out, /forward-filled/i);
});

// --- readRunRecords / attributeFromRecord: the preferred read-path over the run-record log ---

test("readRunRecords returns an empty map when the runs directory does not exist", () => {
  assert.strictEqual(readRunRecords(join(tmpdir(), "definitely-absent-runs")).size, 0);
});

test("readRunRecords indexes a record by its hashed session id", () => {
  const dir = makeTempDir("runs-read-");
  const slug = mkdtempSync(join(dir, "repo-"));
  const hash = createHash("sha256").update("sess-1").digest("hex");
  writeFileSync(join(slug, "abc.jsonl"),
    [
      { kind: "run", runId: "abc", schemaVersion: 1, pluginVersion: "0.13.0" },
      { kind: "session", runId: "abc", sessionHash: hash,
        firstSeen: "2026-08-07T10:00:00Z", lastSeen: "2026-08-07T11:00:00Z" },
      { kind: "stage", runId: "abc", stage: "planning", startedAt: "2026-08-07T10:00:00Z",
        endedAt: "2026-08-07T10:30:00Z", outcome: "complete" },
    ].map((o) => JSON.stringify(o)).join("\n") + "\n");
  const records = readRunRecords(dir);
  assert.ok(records.has(hash));
  assert.strictEqual(records.get(hash).pluginVersion, "0.13.0");
  assert.strictEqual(records.get(hash).stages.length, 1);
});

test("a turn inside a stage window is attributed to that stage, not to the last skill tag", () => {
  const record = {
    runId: "abc",
    stages: [
      { stage: "planning", startedAt: "2026-08-07T10:00:00Z", endedAt: "2026-08-07T10:30:00Z" },
      { stage: "execution", startedAt: "2026-08-07T10:30:00Z", endedAt: "2026-08-07T11:00:00Z" },
    ],
    dispatches: [],
  };
  const turns = [
    { timestamp: "2026-08-07T10:10:00Z", attributionSkill: "devcycle:cycle" },
    { timestamp: "2026-08-07T10:45:00Z", attributionSkill: undefined },
  ];
  const attributed = attributeFromRecord(turns, record);
  assert.strictEqual(attributed[0].stage, "planning");
  assert.strictEqual(attributed[1].stage, "execution");
  assert.strictEqual(attributed[1].attributionSource, "record");
});

test("stage windows leave nothing unattributed for a recorded session", () => {
  const record = {
    runId: "abc",
    stages: [{ stage: "planning", startedAt: "2026-08-07T10:00:00Z", endedAt: "2026-08-07T11:00:00Z" }],
    dispatches: [],
  };
  const turns = [{ timestamp: "2026-08-07T10:30:00Z", attributionSkill: undefined }];
  const attributed = attributeFromRecord(turns, record);
  assert.notStrictEqual(attributed[0].stage, "unattributed");
});

test("readRunRecords tags a record from an unrecognized schemaVersion as mismatched, rather than silently misreading it", () => {
  const dir = makeTempDir("runs-schema-");
  const slug = mkdtempSync(join(dir, "repo-"));
  const hash = createHash("sha256").update("sess-1").digest("hex");
  writeFileSync(join(slug, "abc.jsonl"),
    [
      { kind: "run", runId: "abc", schemaVersion: 2, pluginVersion: "0.99.0" },
      { kind: "session", runId: "abc", sessionHash: hash,
        firstSeen: "2026-08-07T10:00:00Z", lastSeen: "2026-08-07T11:00:00Z" },
      { kind: "stage", runId: "abc", stage: "planning", startedAt: "2026-08-07T10:00:00Z",
        endedAt: "2026-08-07T10:30:00Z", outcome: "complete" },
    ].map((o) => JSON.stringify(o)).join("\n") + "\n");
  const records = readRunRecords(dir);
  const record = records.get(hash);
  assert.ok(record, "a record from an unrecognized schemaVersion must still be readable, not dropped");
  assert.strictEqual(record.schemaMismatch, true);
});

test("readRunRecords does not tag a record at the current schemaVersion as mismatched", () => {
  const dir = makeTempDir("runs-schema-ok-");
  const slug = mkdtempSync(join(dir, "repo-"));
  const hash = createHash("sha256").update("sess-1").digest("hex");
  writeFileSync(join(slug, "abc.jsonl"),
    [{ kind: "run", runId: "abc", schemaVersion: 1, pluginVersion: "0.13.0" }]
      .map((o) => JSON.stringify(o)).join("\n") + "\n");
  const records = readRunRecords(dir);
  assert.strictEqual(records.get(hash), undefined,
    "no session line means no session to index — sanity check on the fixture");
});

// branch-fix-2-2 Part 1: a run spanning multiple /devcycle:continue sessions writes several
// `session` lines into one file — windowing must be by file position (which session line came
// last), not by merging the whole file's stages/dispatches/verdicts into every session hash.
test("readRunRecords windows a multi-session file by file position, not by merging the whole file into every session", () => {
  const dir = makeTempDir("runs-multisession-");
  const slug = mkdtempSync(join(dir, "repo-"));
  const hashA = createHash("sha256").update("sess-a").digest("hex");
  const hashB = createHash("sha256").update("sess-b").digest("hex");
  writeFileSync(join(slug, "abc.jsonl"),
    [
      { kind: "run", runId: "abc", schemaVersion: 1, pluginVersion: "0.13.0" },
      { kind: "session", runId: "abc", sessionHash: hashA },
      { kind: "stage", runId: "abc", stage: "planning", startedAt: "2026-08-07T10:00:00Z",
        endedAt: "2026-08-07T10:30:00Z", outcome: "complete" },
      { kind: "dispatch", runId: "abc", taskId: "1", agentType: "devcycle:implementer" },
      { kind: "session", runId: "abc", sessionHash: hashB },
      { kind: "stage", runId: "abc", stage: "execution", startedAt: "2026-08-07T11:00:00Z",
        endedAt: "2026-08-07T11:30:00Z", outcome: "complete" },
      { kind: "verdict", runId: "abc", taskId: "1", round: 1 },
    ].map((o) => JSON.stringify(o)).join("\n") + "\n");
  const records = readRunRecords(dir);
  const recA = records.get(hashA);
  const recB = records.get(hashB);
  assert.strictEqual(recA.stages.length, 1);
  assert.strictEqual(recA.stages[0].stage, "planning");
  assert.strictEqual(recA.dispatches.length, 1);
  assert.strictEqual(recA.verdicts.length, 0, "session A must not inherit session B's verdict");
  assert.strictEqual(recB.stages.length, 1);
  assert.strictEqual(recB.stages[0].stage, "execution");
  assert.strictEqual(recB.dispatches.length, 0, "session B must not inherit session A's dispatch");
  assert.strictEqual(recB.verdicts.length, 1);
  // The run line's runId/pluginVersion apply to every window in the file — they don't reset
  // on a `session` line.
  assert.strictEqual(recA.pluginVersion, "0.13.0");
  assert.strictEqual(recB.pluginVersion, "0.13.0");
});

// branch-fix-2-2 Part 2: the `run` line's `knobs` field, never read before, now lands on the
// per-session record alongside runId/pluginVersion/profile.
test("readRunRecords captures the run line's knobs onto the per-session record", () => {
  const dir = makeTempDir("runs-knobs-");
  const slug = mkdtempSync(join(dir, "repo-"));
  const hash = createHash("sha256").update("sess-knobs").digest("hex");
  writeFileSync(join(slug, "abc.jsonl"),
    [
      { kind: "run", runId: "abc", schemaVersion: 1, pluginVersion: "0.13.0",
        knobs: { reviewDepth: "panel" } },
      { kind: "session", runId: "abc", sessionHash: hash },
      { kind: "stage", runId: "abc", stage: "planning", startedAt: "2026-08-07T10:00:00Z",
        endedAt: "2026-08-07T10:30:00Z", outcome: "complete" },
    ].map((o) => JSON.stringify(o)).join("\n") + "\n");
  const records = readRunRecords(dir);
  assert.deepStrictEqual(records.get(hash).knobs, { reviewDepth: "panel" });
});

test("summarizeSession degrades to forward-fill attribution when the run record's schemaVersion is mismatched", () => {
  const sessionId = "session-schema-mismatch";
  const hash = createHash("sha256").update(sessionId).digest("hex");
  const record = {
    runId: "abc", pluginVersion: "0.99.0", schemaMismatch: true,
    stages: [{ stage: "execution", startedAt: "2026-08-07T10:00:00Z", endedAt: "2026-08-07T11:00:00Z" }],
    dispatches: [], verdicts: [],
  };
  const runRecords = new Map([[hash, record]]);
  const summary = summarizeSession(sessionId, [turn({ timestamp: "2026-08-07T10:15:00Z" })], runRecords);
  assert.strictEqual(summary.attributionSource, "forward-filled");
});

test("a session with no run record still attributes, labelled forward-filled", () => {
  const turns = [{ timestamp: "2026-08-07T10:30:00Z", attributionSkill: "devcycle:cycle" }];
  assert.strictEqual(attributeFromRecord(turns, null), null);
});

// M3: attributeFromRecord matches by time window alone, so a per-agentId turn can never
// resolve to a specific dispatch by that field — updated from this test's pre-M3 assertion
// that overlapping concurrent dispatches were separated by agentId matching (they no longer
// are; that branch was dead code, per Step 7 of task 46).
test("a dispatch window cannot resolve an agentId-carrying turn to either of two overlapping dispatches, and labels it inferred", () => {
  const record = {
    runId: "abc",
    stages: [{ stage: "execution", startedAt: "2026-08-07T10:00:00Z", endedAt: "2026-08-07T11:00:00Z" }],
    dispatches: [
      { taskId: "3", agentId: "a7291986a2b97fcd8",
        startedAt: "2026-08-07T10:10:00Z", endedAt: "2026-08-07T10:20:00Z" },
      { taskId: "4", agentId: "a6d5650949c386201",
        startedAt: "2026-08-07T10:12:00Z", endedAt: "2026-08-07T10:25:00Z" },
    ],
  };
  // The two dispatches overlap in time; agentId no longer separates them (dead code removed).
  const turns = [
    { timestamp: "2026-08-07T10:15:00Z", agentId: "a7291986a2b97fcd8" },
    { timestamp: "2026-08-07T10:15:00Z", agentId: "a6d5650949c386201" },
  ];
  const attributed = attributeFromRecord(turns, record);
  assert.strictEqual(attributed[0].taskId, null);
  assert.strictEqual(attributed[1].taskId, null);
  assert.strictEqual(attributed[0].attributionSource, "inferred");
  assert.strictEqual(attributed[1].attributionSource, "inferred");
});

// --- end to end over a synthetic transcript directory ---

function fixtureDir() {
  const dir = makeTempDir("doctor-");
  const proj = join(dir, "-some-project");
  mkdirSync(proj, { recursive: true });
  const lines = [
    turn({ attributionSkill: "devcycle:cycle",
      message: { model: "claude-opus-5", usage: usage(10, 100, 1000, 20),
        content: [{ type: "text", text: "SECRETMESSAGEBODY" }] } }),
    turn({ isSidechain: true, timestamp: "2026-07-20T11:00:00.000Z" }),
  ];
  writeFileSync(join(proj, "sess-abcdef123456.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  // A session with no devcycle marker at all — must be filtered out.
  writeFileSync(join(proj, "sess-999999999999.jsonl"),
    JSON.stringify(turn({ sessionId: "sess-999999999999", attributionSkill: "graphify" })) + "\n");
  return dir;
}

// PATH is emptied so the report's outer-loop probe cannot find `gh`: the report now shells out
// to it, and a test that reached the real GitHub API would be neither offline-safe nor
// deterministic. The probe's documented degrade — "unavailable", never 0 — is what these tests
// therefore exercise. Node itself is unaffected: it is spawned by its absolute path.
const run = (args, env = {}, cwd = process.cwd()) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    cwd,
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: "", PATH: "", ...env },
  });

test("cli: reports the devcycle session and filters out the non-devcycle one", () => {
  const res = run(["--dir", fixtureDir()]);
  assert.equal(res.status, 0, res.stderr);
  // What the command prints is the markdown report, so the corpus is read off its headings
  // rather than off the pre-overhaul flat text.
  assert.match(res.stdout, /^# Doctor Report — /m);
  assert.match(res.stdout, /^### Per-session detail$/m);
  assert.match(res.stdout, /sess-abc/);
  assert.doesNotMatch(res.stdout, /999999999999/);
});

// A devcycle session's whole attribution can now be its slash command — nothing else marks it,
// since a playbook is not addressable and fires no Skill tool call. The no-arg corpus is built
// on this filter, so a filter that stopped keeping command-only sessions would report zero
// turns while still exiting 0.
test("cli: a session attributed only to a devcycle command is kept in the corpus", () => {
  const dir = makeTempDir("doctor-command-");
  const proj = join(dir, "-some-project");
  mkdirSync(proj, { recursive: true });
  writeFileSync(
    join(proj, "sess-eeeeeeeeeeee.jsonl"),
    JSON.stringify(turn({ sessionId: "sess-eeeeeeeeeeee", attributionSkill: "devcycle:learn" })) + "\n",
  );
  writeFileSync(
    join(proj, "sess-999999999999.jsonl"),
    JSON.stringify(turn({ sessionId: "sess-999999999999", attributionSkill: "graphify" })) + "\n",
  );
  const res = run(["--dir", dir]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /sess-eee/);
  assert.doesNotMatch(res.stdout, /999999999999/);
});

test("cli: output leaks no message text, no project path, and no branch name", () => {
  const res = run(["--dir", fixtureDir()]);
  assert.doesNotMatch(res.stdout, /SECRETMESSAGEBODY/);
  assert.doesNotMatch(res.stdout, /secret-branch/);
  assert.doesNotMatch(res.stdout, /\/secret\/project/);
  assert.doesNotMatch(res.stdout, /\/Users\//);
});

test("cli: --since excludes records before the window", () => {
  const res = run(["--dir", fixtureDir(), "--since", "2026-08-01"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /no sessions/i);
});

// Session membership is a property of the whole transcript, so the marker sits on a
// record that a mid-session --since excludes.
function markerBeforeWindowDir() {
  const dir = makeTempDir("doctor-window-");
  const proj = join(dir, "-some-project");
  mkdirSync(proj, { recursive: true });
  const lines = [
    turn({ timestamp: "2026-07-01T09:00:00.000Z", attributionSkill: "devcycle:cycle" }),
    turn({ timestamp: "2026-07-20T10:00:00.000Z" }),
    turn({ timestamp: "2026-07-31T10:00:00.000Z" }),
  ];
  writeFileSync(join(proj, "sess-abcdef123456.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

test("cli: a devcycle marker before the window still keeps the session, measuring only in-window records", () => {
  const res = run(["--dir", markerBeforeWindowDir(), "--since", "2026-07-15", "--json"]);
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.sessions.length, 1);
  assert.equal(parsed.sessions[0].turns, 2);
  assert.equal(parsed.totals.turns, 2);
});

test("cli: a devcycle session with no in-window records drops out entirely", () => {
  const res = run(["--dir", markerBeforeWindowDir(), "--since", "2026-08-01"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /no sessions/i);
});

test("cli: an unreadable --dir fails loudly rather than reporting zero", () => {
  const res = run(["--dir", join(tmpdir(), "does-not-exist-9d1f")]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /SESSION METRICS FAILED/);
});

// --- the corrected cost model, the depth bands, and the recursive walk ---

test("costUSD: the TTL split is billed at 2.00x (1h) and 1.25x (5m)", () => {
  // opus-5: $5/M in, $25/M out.
  // 1000*5 + 2000*5*2.00 + 4000*5*1.25 + 100000*5*0.10 + 500*25 = 112500 -> $0.1125
  const u = {
    input_tokens: 1000,
    cache_read_input_tokens: 100_000,
    output_tokens: 500,
    cache_creation_input_tokens: 6000,
    cache_creation: { ephemeral_1h_input_tokens: 2000, ephemeral_5m_input_tokens: 4000 },
  };
  assert.equal(costUSD(u, "claude-opus-5"), 0.1125);
});

test("costUSD: a flat cache_creation with no TTL breakdown bills at the 5m rate", () => {
  // sonnet-5: $2/M in, $10/M out. 10000*2*1.25 + 100*10 = 26000 -> $0.026
  const u = { input_tokens: 0, cache_creation_input_tokens: 10_000, output_tokens: 100 };
  assert.equal(costUSD(u, "claude-sonnet-5"), 0.026);
});

test("costUSD: fable costs double opus for identical usage, not a fifth", () => {
  const u = { input_tokens: 1_000_000 };
  assert.equal(costUSD(u, "claude-opus-5"), 5);
  assert.equal(costUSD(u, "claude-fable-5"), 10);
});

test("costUSD: an unpriced model returns null rather than a defaulted price", () => {
  assert.equal(costUSD({ input_tokens: 1_000_000 }, "claude-opus-9"), null);
});

// --- costBand: the error-bar cost band over cache-write TTL-split coverage ---

test("costBand collapses to zero over 3500 split-priced cache-write tokens, not over 2 records", () => {
  const band = costBand([
    usageWithSplit({ h1: 1000, m5: 500 }),
    usageWithSplit({ h1: 2000, m5: 0 }),
  ]);
  // 3000 tokens at 1h (2.00x) + 500 at 5m (1.25x) = 6625 price-weighted tokens — the same figure
  // as 5300 tokens priced entirely at 5m. Equality pins both multipliers without pinning a price.
  const equivalent = costBand([usageWithSplit({ h1: 0, m5: 5300 })]);
  assert.ok(Math.abs(band.point - equivalent.point) < 1e-9,
    "1h at 2.00x and 5m at 1.25x: 1000/500 + 2000 must price identically to 5300 at 5m");
  // Same 6625 price-weighted tokens against opus-5's $5/M input price is 33125, $0.033125 once
  // divided by 1e6 like costUSD (:98-103). A missing divide renders $33,125 — six orders of
  // magnitude too large but still a plausible-looking figure, the exact defect this pins.
  assert.ok(Math.abs(band.point - 0.033125) < 1e-9,
    "costBand must divide by 1e6 like costUSD, not report price-weighted token units as dollars");
  // 0 unsplit tokens out of 3500 cache-write tokens. The denominator must be the token total;
  // a record-count denominator (0 / 2) is also 0 here, so `low === high` and the equality above
  // are what keep this case honest.
  assert.equal(band.fallbackShare, 0);
  assert.equal(band.collapsed, true);
  assert.equal(band.low, band.high);
});

test("an unpriced-model record is excluded from the band and its denominator, not thrown on or zero-priced", () => {
  const priced = usageWithSplit({ h1: 1000, m5: 500 });
  const unpriced = usageWithSplit({ h1: 2000, m5: 0, model: "claude-opus-9" }); // not in PRICING
  const band = costBand([priced, unpriced]);
  const pricedOnly = costBand([priced]);
  // The unpriced record's 2000 tokens must not reach totalTokens either — if they did, fallbackShare
  // and the band would both be wrong even though nothing threw. Exact equality with the priced-only
  // band is the only assertion that can't be satisfied by a record that silently prices at zero.
  assert.deepStrictEqual(band, pricedOnly,
    "an unpriced record must match the priced-only band exactly, not merely avoid throwing");
});

test("costBand reports 3000 of 4000 cache-write tokens unsplit, not 3000 of 2 records", () => {
  const band = costBand([
    usageWithSplit({ h1: 0, m5: 1000 }),
    usageFlatOnly({ cacheCreation: 3000 }),
  ]);
  // 3000 unsplit of 4000 total cache-write tokens = 0.75 exactly. A record-count denominator
  // yields 3000 / 3002 = 0.9993 — which a bare `> 0` assertion would happily accept.
  assert.ok(Math.abs(band.fallbackShare - 0.75) < 1e-9,
    "fallbackShare is unsplit cache-write tokens over all cache-write tokens");
  assert.equal(band.collapsed, false);
  // low prices the 3000 fallback tokens at 5m, high at 1h: (1250 + 3750) against (1250 + 6000)
  // price-weighted tokens — a 1.45x spread, again independent of the model's price.
  assert.ok(Math.abs(band.high / band.low - 1.45) < 1e-9,
    "an unpriced-TTL write must widen the band by exactly the 2.00x/1.25x ratio");
  assert.ok(band.point >= band.low && band.point <= band.high);
});

test("the report says the band collapsed rather than printing a meaningless zero", () => {
  const text = formatReport([
    { pluginVersion: "0.10.1", costByStage: { a: 1.0 }, medianDepth: 10,
      cacheBand: { point: 1.0, low: 1.0, high: 1.0, fallbackShare: 0, collapsed: true } },
  ]);
  assert.match(text, /every cache write carries its TTL|band collapses|exact/i);
  assert.doesNotMatch(text, /±\$0\.00/);
});

// The test above feeds formatReport a hand-built cacheBand literal, so it stays green even if
// summarizeSession never produces one — it pins the render, not the wiring. This one goes through
// summarizeSession on real turns instead, so it fails if the producer is orphaned.
test("summarizeSession: cacheBand covers only the priced turns, and an unpriced model still lands in the unpriced tally", () => {
  const splitUsage = {
    input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0,
    cache_creation: { ephemeral_1h_input_tokens: 1000, ephemeral_5m_input_tokens: 500 },
  };
  const recs = [
    turn({ message: { model: "claude-opus-5", usage: splitUsage } }),
    turn({ message: { model: "claude-mythos-9", usage: splitUsage } }), // not in PRICING
  ];
  const s = summarizeSession("sess-abcdef123456", recs);
  // costBand computed directly over the one priced turn is the only value the wiring may produce;
  // a summary that fed both turns in, or none, would diverge from this exactly.
  assert.deepStrictEqual(s.cacheBand, costBand([recs[0]]));
  assert.equal(s.unpriced["claude-mythos-9"], 1);
});

test("a forward-filled session is labelled inferred in text AND in --json", () => {
  const summaries = [
    { pluginVersion: "0.10.1", costByStage: { a: 1.0 }, medianDepth: 10,
      attributionSource: "forward-filled" },
  ];
  assert.match(formatReport(summaries), /inferred/i);
  const json = buildJsonReport(summaries);
  assert.strictEqual(json.sessions[0].inferred, "forward-filled");
});

// The test above hand-builds its summary literal, so it stays green even if summarizeSession
// never rolls attributionSource up to the session level and even if the render line names a
// field that does not exist — it pins the render, not the wiring or the field name. This one
// runs a real record-less session through summarizeSession and both render sites, so it fails
// on either bug: an unset s.attributionSource (json.inferred stays null, the text line never
// fires) or a render line naming a nonexistent field (the text line prints "undefined" instead
// of the session's real id).
test("a record-less session's forward-filled attribution reaches the real rendered text and --json output, not a hand-built literal", () => {
  const s = summarizeSession("sess-abcdef123456", [turn({ attributionSkill: "devcycle:cycle" })]);
  assert.strictEqual(s.attributionSource, "forward-filled");
  const text = formatReport([s]);
  assert.match(text, new RegExp(`${s.id}: stage costs are inferred \\(forward-filled`));
  assert.doesNotMatch(text, /undefined: stage costs are inferred/);
  const json = buildJsonReport([s]);
  assert.strictEqual(json.sessions[0].inferred, "forward-filled");
});

test("depthBand: the six measured bands, at their boundaries", () => {
  assert.equal(depthBand(0), "0-50k");
  assert.equal(depthBand(49_999), "0-50k");
  assert.equal(depthBand(50_000), "50-100k");
  assert.equal(depthBand(100_000), "100-150k");
  assert.equal(depthBand(150_000), "150-200k");
  assert.equal(depthBand(200_000), "200-300k");
  assert.equal(depthBand(300_000), "300k+");
});

test("cli: a transcript under subagents/ is walked and attributed to its owning session", () => {
  const dir = makeTempDir("doctor-subagents-");
  const slug = join(dir, "-Users-x-proj");
  mkdirSync(join(slug, "sess-aaaa", "subagents"), { recursive: true });
  writeFileSync(
    join(slug, "sess-aaaa.jsonl"),
    JSON.stringify(turn({ attributionSkill: "devcycle:cycle" })) + "\n",
  );
  writeFileSync(
    join(slug, "sess-aaaa", "subagents", "agent-bbbb.jsonl"),
    JSON.stringify(turn({ isSidechain: true })) + "\n",
  );
  const out = run(["--dir", dir]);
  assert.equal(out.status, 0, out.stderr);
  // A flat projects/*/*.jsonl glob sees one turn; the recursive walk must see two.
  assert.match(out.stdout, /turns 2/);
  assert.match(out.stdout, /subagent 1/);
});

test("cli: a <synthetic> record is skipped, not reported as an unpriced model", () => {
  const dir = makeTempDir("doctor-synthetic-");
  const slug = join(dir, "-Users-x-proj");
  mkdirSync(slug, { recursive: true });
  writeFileSync(
    join(slug, "sess-cccc.jsonl"),
    JSON.stringify(turn({ attributionSkill: "devcycle:cycle" })) +
      "\n" +
      JSON.stringify({
        type: "assistant",
        message: {
          model: "<synthetic>",
          usage: usage(0, 0, 0, 0),
          content: [{ type: "text", text: "You've hit your session limit" }],
        },
      }) +
      "\n",
  );
  const out = run(["--dir", dir]);
  assert.equal(out.status, 0, out.stderr);
  assert.doesNotMatch(out.stdout, /UNPRICED/);
});

test("cli: an unpriced model gets its own line and is excluded from the dollar total", () => {
  const dir = makeTempDir("doctor-unpriced-");
  const slug = join(dir, "-Users-x-proj");
  mkdirSync(slug, { recursive: true });
  writeFileSync(
    join(slug, "sess-dddd.jsonl"),
    JSON.stringify(turn({ attributionSkill: "devcycle:cycle" })) +
      "\n" +
      JSON.stringify({
        type: "assistant",
        message: { model: "claude-mythos-9", usage: usage(1_000_000, 0, 0, 0), content: [] },
      }) +
      "\n",
  );
  const out = run(["--dir", dir]);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /UNPRICED MODEL: claude-mythos-9 \(1 requests?\)/);
});

test("formatReport: discloses the price vintage", () => {
  const text = formatReport([]);
  assert.match(text, new RegExp(`prices as of ${PRICING.asOf}`));
});

// emitCandidates() is computed but must actually reach the documented CLI surface — the
// playbook layer (playbooks/profiling-sessions.md) has nothing to rank/report on otherwise.
test("cli: --json emits a candidates array carrying emitCandidates' signals", () => {
  const dir = makeTempDir("doctor-candidates-");
  const slug = join(dir, "-Users-x-proj");
  mkdirSync(slug, { recursive: true });
  writeFileSync(
    join(slug, "sess-ffff.jsonl"),
    JSON.stringify(turn({ attributionSkill: "devcycle:cycle" })) +
      "\n" +
      JSON.stringify({
        type: "assistant",
        message: { model: "claude-mythos-9", usage: usage(1_000_000, 0, 0, 0), content: [] },
      }) +
      "\n",
  );
  const out = run(["--dir", dir, "--json"]);
  assert.equal(out.status, 0, out.stderr);
  const parsed = JSON.parse(out.stdout);
  assert.ok(Array.isArray(parsed.candidates), "expected a candidates array in --json output");
  const unpriced = parsed.candidates.find((c) => c.type === "unpriced-model");
  assert.ok(unpriced, "expected the unpriced-model signal to reach the CLI's json output");
});

test("cli: the markdown report surfaces candidate signals, not just the raw aggregate", () => {
  const dir = makeTempDir("doctor-candidates-text-");
  const slug = join(dir, "-Users-x-proj");
  mkdirSync(slug, { recursive: true });
  writeFileSync(
    join(slug, "sess-gggg.jsonl"),
    JSON.stringify(turn({ attributionSkill: "devcycle:cycle" })) +
      "\n" +
      JSON.stringify({
        type: "assistant",
        message: { model: "claude-mythos-9", usage: usage(1_000_000, 0, 0, 0), content: [] },
      }) +
      "\n",
  );
  const out = run(["--dir", dir]);
  assert.equal(out.status, 0, out.stderr);
  // Under its own heading, not merely somewhere in the document: a signal rendered outside the
  // section that ranks it is a signal no reader of the report will act on.
  const anomalies = out.stdout.slice(
    out.stdout.indexOf("## Cost anomalies"),
    out.stdout.indexOf("## Previously promoted"),
  );
  assert.match(anomalies, /unpriced-model/);
});

test("cli: a malformed trailing line is skipped rather than fatal", () => {
  const dir = makeTempDir("doctor-partial-");
  const slug = join(dir, "-Users-x-proj");
  mkdirSync(slug, { recursive: true });
  writeFileSync(
    join(slug, "sess-eeee.jsonl"),
    JSON.stringify(turn({ attributionSkill: "devcycle:cycle" })) +
      "\n" +
      '{"type":"assistant","message":{"mod',
  );
  const out = run(["--dir", dir]);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /turns 1/);
});

test("parseArgs: --all and --depth are read", () => {
  assert.equal(parseArgs(["--all"]).all, true);
  assert.equal(parseArgs(["--depth"]).depth, true);
  assert.equal(parseArgs([]).all, false);
  assert.equal(parseArgs([]).depth, false);
});

// `doctor.mjs --json /fixture` is the natural slip for `--json --dir /fixture`. While the parser
// treated every flag as value-taking, --json swallowed the path, the token never became a
// positional, and doctor profiled the operator's real ~/.claude/projects while printing a
// confident report about the wrong sessions -- with --json's machine output making it look
// authoritative. Each of doctor's valueless flags must leave the path alone so the bare token is
// refused instead.
test("parseArgs: a valueless flag before a bare path never resolves the home corpus", () => {
  for (const flag of ["--json", "--all", "--depth", "--run-checks"]) {
    assert.throws(
      () => parseArgs([flag, "/tmp/doctor-fixture"]),
      /unexpected argument "\/tmp\/doctor-fixture"/,
      `${flag} must not consume the path`,
    );
  }
});

test("parseArgs: a valueless flag still reads beside the --dir it was meant to accompany", () => {
  const a = parseArgs(["--json", "--dir", "/tmp/doctor-fixture"]);
  assert.equal(a.json, true);
  assert.equal(a.dir, "/tmp/doctor-fixture");
  const b = parseArgs(["--dir", "/tmp/doctor-fixture", "--run-checks"]);
  assert.equal(b.runChecks, true);
  assert.equal(b.dir, "/tmp/doctor-fixture");
});

test("parseArgs: a valueless flag handed a value is a usage error, not a silent truthy", () => {
  assert.throws(() => parseArgs(["--json=true"]), /--json takes no value/);
});

// --- the depth probe: budgetBand and resolveDepth ---

function turnWithUsage(model, u) {
  return { type: "assistant", message: { model, usage: u, content: [] } };
}

// Builds <root>/<slug-of-cwd>/<sessionId>.jsonl and returns both paths. cwd is a real
// directory (not a literal placeholder) so the CLI tests can spawnSync with it: the
// child process's working directory must actually exist on disk.
function depthFixture(sessionId, records) {
  const root = makeTempDir("doctor-depth-");
  const cwd = makeTempDir("doctor-cwd-");
  const slug = join(root, platform.projectSlug(cwd));
  mkdirSync(slug, { recursive: true });
  writeFileSync(join(slug, `${sessionId}.jsonl`), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return { root, cwd, slug };
}

test("budgetBand: 15% is over budget, 20% is a hard stop", () => {
  assert.equal(budgetBand(100_000, 1_000_000), "ok");
  assert.equal(budgetBand(149_999, 1_000_000), "ok");
  assert.equal(budgetBand(150_000, 1_000_000), "over-budget");
  assert.equal(budgetBand(199_999, 1_000_000), "over-budget");
  assert.equal(budgetBand(200_000, 1_000_000), "hard-stop");
});

test("budgetBand: the fractions adapt to a smaller context window", () => {
  // haiku's 200k window: 15% is 30k, not 150k.
  assert.equal(budgetBand(29_999, 200_000), "ok");
  assert.equal(budgetBand(30_000, 200_000), "over-budget");
  assert.equal(budgetBand(40_000, 200_000), "hard-stop");
});

test("resolveDepth: reads the last usage record of the session named by the env var", () => {
  const { root, cwd } = depthFixture("sess-1111", [
    turnWithUsage("claude-opus-5", usage(10, 20, 30, 5)),
    turnWithUsage("claude-opus-5", usage(100, 200, 300, 5)),
  ]);
  const r = resolveDepth(
    { CLAUDE_CODE_SESSION_ID: "sess-1111", CLAUDE_DOCTOR_PROJECTS: root },
    cwd,
  );
  assert.equal(r.depth, 600); // the LAST record: 100 + 200 + 300
  assert.equal(r.model, "claude-opus-5");
  assert.equal(r.window, 1_000_000);
  assert.equal(r.band, "ok");
});

test("resolveDepth: falls back to a filename search when the cwd slug does not match", () => {
  const { root } = depthFixture("sess-2222", [turnWithUsage("claude-sonnet-5", usage(0, 0, 160_000, 1))]);
  const r = resolveDepth(
    { CLAUDE_CODE_SESSION_ID: "sess-2222", CLAUDE_DOCTOR_PROJECTS: root },
    "/somewhere/else/entirely",
  );
  assert.equal(r.depth, 160_000);
  assert.equal(r.band, "over-budget");
});

test("resolveDepth: no session id is an explicit failure, not an unknown pass", () => {
  assert.throws(() => resolveDepth({}, "/tmp"), /CLAUDE_CODE_SESSION_ID/);
});

test("resolveDepth: no matching transcript is an explicit failure", () => {
  const { root, cwd } = depthFixture("sess-3333", [turnWithUsage("claude-opus-5", usage(1, 1, 1, 1))]);
  assert.throws(
    () => resolveDepth({ CLAUDE_CODE_SESSION_ID: "sess-none", CLAUDE_DOCTOR_PROJECTS: root }, cwd),
    /no transcript/i,
  );
});

test("resolveDepth: a transcript with no usage record is an explicit failure", () => {
  const { root, cwd } = depthFixture("sess-4444", [{ type: "user", message: { content: "hi" } }]);
  assert.throws(
    () => resolveDepth({ CLAUDE_CODE_SESSION_ID: "sess-4444", CLAUDE_DOCTOR_PROJECTS: root }, cwd),
    /no usage record/i,
  );
});

test("cli: --depth prints one line and exits 0", () => {
  const { root, cwd } = depthFixture("sess-5555", [
    turnWithUsage("claude-opus-5", usage(0, 0, 152_340, 10)),
  ]);
  const out = run(["--depth"], { CLAUDE_CODE_SESSION_ID: "sess-5555", CLAUDE_DOCTOR_PROJECTS: root, DEVCYCLE_RUNS_DIR: makeTempDir("doctor-depth-runs-") }, cwd);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout.trim(),
    /^depth: 152340 tokens \(15\.2% of 1000000, model claude-opus-5\) — band: over-budget — reset: continue \(rule cost, carried \$\d+\.\d\d of \$\d+\.\d\d fallback\)$/);
});

test("cli: --depth --json emits the machine shape", () => {
  const { root, cwd } = depthFixture("sess-6666", [
    turnWithUsage("claude-opus-5", usage(0, 0, 152_340, 10)),
  ]);
  const out = run(["--depth", "--json"], { CLAUDE_CODE_SESSION_ID: "sess-6666", CLAUDE_DOCTOR_PROJECTS: root, DEVCYCLE_RUNS_DIR: makeTempDir("doctor-depth-runs-") }, cwd);
  assert.equal(out.status, 0, out.stderr);
  const r = JSON.parse(out.stdout);
  assert.deepEqual([r.depth, r.model, r.window, r.fraction, r.band, r.compacted], [152340, "claude-opus-5", 1000000, 0.15234, "over-budget", false]);
  assert.deepEqual([r.reset.action, r.reset.rule, r.reset.resetCostSource], ["continue", "cost", "fallback"]);
  assert.equal(r.depths, undefined);
});

test("cli: --depth failure exits non-zero with a one-line reason on stderr", () => {
  const out = run(["--depth"], { CLAUDE_DOCTOR_PROJECTS: "/nonexistent" }, makeTempDir("doctor-depth-"));
  assert.notEqual(out.status, 0);
  assert.equal(out.stderr.trim().split("\n").length, 1);
  assert.match(out.stderr, /CLAUDE_CODE_SESSION_ID/);
});

test("extractPluginVersion finds a devcycle plugin path version in tool_use content", () => {
  const record = {
    message: {
      content: [
        {
          type: "tool_use",
          input: {
            command:
              'node "~/.claude/plugins/cache/devcycle/devcycle/0.9.2/scripts/doctor.mjs" --depth',
          },
        },
      ],
    },
  };
  assert.strictEqual(extractPluginVersion(record), "0.9.2");
});

test("extractPluginVersion returns null with no plugin path present", () => {
  assert.strictEqual(extractPluginVersion({ message: { content: [] } }), null);
});

test("emitCandidates flags a version-over-version cost regression for the same skill", () => {
  const summaries = [
    {
      id: "s1",
      costByStage: { "devcycle:planning-waves": 0.4 },
      pluginVersion: "0.9.1",
      medianDepth: 40000,
      unpriced: {},
    },
    {
      id: "s2",
      costByStage: { "devcycle:planning-waves": 0.9 },
      pluginVersion: "0.9.2",
      medianDepth: 40000,
      unpriced: {},
    },
  ];
  const candidates = emitCandidates(summaries);
  const regression = candidates.find(
    (c) => c.type === "version-regression" && c.skill === "devcycle:planning-waves"
  );
  assert.ok(regression, "expected a version-regression candidate");
  assert.strictEqual(regression.version_from, "0.9.1");
  assert.strictEqual(regression.version_to, "0.9.2");
  assert.ok(regression.delta_pct > 100);
  assert.strictEqual(regression.dollars, 0.9);
});

test("emitCandidates flags unpriced-model usage as a candidate", () => {
  const summaries = [
    { id: "s1", costByStage: {}, pluginVersion: "0.9.2", medianDepth: 10000, unpriced: { "claude-haiku-4-1": 3 } },
  ];
  const candidates = emitCandidates(summaries);
  const unpriced = candidates.find((c) => c.type === "unpriced-model");
  assert.ok(unpriced, "expected an unpriced-model candidate");
  assert.strictEqual(unpriced.sessions_sampled, 1);
});

// startupFloor is agent-type-keyed ({main: [...], subagent: [...]}), not a scalar — the
// comparison must reduce it to a scalar (the median across every agent type's samples)
// before comparing against medianDepth, or it silently NaNs and never fires.
test("emitCandidates flags a depth-vs-startup-floor outlier when medianDepth exceeds 3x the reduced startup floor", () => {
  const summaries = [
    {
      id: "s1",
      costByStage: {},
      pluginVersion: "0.9.2",
      medianDepth: 40000,
      startupFloor: { main: [1000, 2000], subagent: [1500] },
      unpriced: {},
    },
  ];
  const candidates = emitCandidates(summaries);
  const outlier = candidates.find((c) => c.type === "depth-outlier");
  assert.ok(outlier, "expected a depth-outlier candidate");
});

test("emitCandidates does not flag a depth-outlier when medianDepth is within 3x the startup floor", () => {
  const summaries = [
    {
      id: "s1",
      costByStage: {},
      pluginVersion: "0.9.2",
      medianDepth: 3000,
      startupFloor: { main: [1000, 2000], subagent: [1500] },
      unpriced: {},
    },
  ];
  const candidates = emitCandidates(summaries);
  const outlier = candidates.find((c) => c.type === "depth-outlier");
  assert.equal(outlier, undefined);
});

// The global-median cost-outlier is retired (issue #114): a run dear against a skill's global
// median conflated user-driven session size with per-unit cost. Its role is now the matched-cohort
// residual — excessCost / the `EXCESS-COST:` lines — covered in doctor-report.test.mjs. The
// depth-outlier below is a distinct per-session signal excessCost does not replace and is retained.

test("a main-thread browser call is flagged unconditionally", () => {
  const c = emitComplianceCandidates([
    { isSidechain: false, toolName: "computer" },
    { isSidechain: false, toolName: "javascript_tool" },
    { isSidechain: true, toolName: "computer" },
  ], { stages: [], dispatches: [] });
  const flag = c.find((x) => x.type === "main-thread-browser");
  assert.ok(flag, "no main-thread browser candidate produced");
  assert.strictEqual(flag.calls, 2, "sidechain browser calls must not be counted");
  assert.strictEqual(flag.sessions_sampled, 1, "each candidate is one session's evidence (#128)");
});

test("no main-thread browser calls produces no candidate", () => {
  const c = emitComplianceCandidates([{ isSidechain: true, toolName: "computer" }],
    { stages: [], dispatches: [] });
  assert.strictEqual(c.find((x) => x.type === "main-thread-browser"), undefined);
});

test("dispatches that inherited their model are counted and reported", () => {
  const c = emitComplianceCandidates([], {
    stages: [],
    dispatches: [
      { taskId: "1", modelSource: "inherited", agentType: "devcycle:implementer" },
      { taskId: "2", modelSource: "explicit", agentType: "devcycle:implementer" },
      { taskId: "3", modelSource: "inherited", agentType: "devcycle:implementer" },
    ],
  });
  const flag = c.find((x) => x.type === "inherited-model");
  assert.strictEqual(flag.inherited, 2);
  assert.strictEqual(flag.total, 3);
  assert.strictEqual(flag.sessions_sampled, 1, "each candidate is one session's evidence (#128)");
});

test("read-only search routed to general-purpose is flagged", () => {
  const c = emitComplianceCandidates([], {
    stages: [],
    dispatches: [
      { taskId: "1", agentType: "general-purpose", modelSource: "explicit" },
      { taskId: "2", agentType: "Explore", modelSource: "explicit" },
    ],
  });
  const flag = c.find((x) => x.type === "general-purpose-search");
  assert.strictEqual(flag.count, 1);
  assert.strictEqual(flag.sessions_sampled, 1, "each candidate is one session's evidence (#128)");
});

test("compliance candidates are absent, not zero, for a record-less session", () => {
  assert.deepStrictEqual(emitComplianceCandidates([], null), []);
});

test("configDrift flags a stale superseded key with its exact line and replacement", () => {
  const dir = makeTempDir("doctor-drift-");
  const changelogPath = join(dir, "config-changelog.md");
  const targetPath = join(dir, "CLAUDE.md");
  writeFileSync(
    changelogPath,
    [
      "# Config changelog",
      "",
      "```yaml",
      '- version: "0.7.0"',
      "  change: deprecated",
      "  key: legacyReviewMode",
      '  note: "superseded by reviewDepth"',
      "```",
    ].join("\n"),
    "utf8"
  );
  writeFileSync(
    targetPath,
    ["# CLAUDE.md", "", "Set legacyReviewMode to strict for this repo."].join("\n"),
    "utf8"
  );
  try {
    const { findings } = configDrift(targetPath, changelogPath);
    assert.strictEqual(findings.length, 1);
    assert.strictEqual(findings[0].line, 3);
    assert.strictEqual(findings[0].key, "legacyReviewMode");
    assert.match(findings[0].supersededBy, /reviewDepth/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the shipped changelog marks crossModelReview removed, so drift flags a leftover mention", () => {
  const dir = makeTempDir("doctor-drift-retired-");
  const targetPath = join(dir, "settings.json");
  writeFileSync(targetPath, '{\n  "crossModelReview": true\n}\n', "utf8");
  try {
    const { findings } = configDrift(targetPath);
    assert.deepEqual(findings.map((f) => [f.line, f.key]), [[2, "crossModelReview"]]);
    assert.match(findings[0].supersededBy, /#594/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("configDrift returns no findings for a target file with no stale references", () => {
  const dir = makeTempDir("doctor-drift-clean-");
  const changelogPath = join(dir, "config-changelog.md");
  const targetPath = join(dir, "CLAUDE.md");
  writeFileSync(
    changelogPath,
    ["# Config changelog", "", "```yaml", '- version: "0.7.0"', "  change: deprecated", "  key: legacyReviewMode", '  note: "superseded by reviewDepth"', "```"].join("\n"),
    "utf8"
  );
  writeFileSync(targetPath, ["# CLAUDE.md", "", "This repo uses reviewDepth: panel."].join("\n"), "utf8");
  try {
    assert.deepStrictEqual(configDrift(targetPath, changelogPath).findings, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("doctor.mjs exports its transcript-walk helpers", async () => {
  const m = await import("../../scripts/doctor.mjs");
  for (const name of ["findTranscriptFiles", "owningSession", "readRecords", "inWindow"])
    assert.equal(typeof m[name], "function", `${name} must be exported`);
});

// The static import closure of `entry` under `scriptsDir`: every module reachable through a
// double-quoted relative `from "./x.mjs"` (imports, re-exports and multi-line import lists all end
// in that form). It is a text walk, which is sound only while the closure has no dynamic
// `import(` and no comment spelling out an import; the test below the helper pins the first, and a
// stray comment merely copies one module too many.
function importClosure(scriptsDir, entry) {
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const text = readFileSync(join(scriptsDir, name), "utf8");
    for (const m of text.matchAll(/from "\.\/([^"]+\.mjs)"/g)) visit(m[1]);
  };
  visit(entry);
  return [...seen].sort();
}

const SCRIPTS_DIR = fileURLToPath(new URL("../../scripts/", import.meta.url));

test("importClosure follows imports, re-exports and cycles, and each module once", () => {
  const dir = makeTempDir("doctor-closure-");
  try {
    writeFileSync(join(dir, "a.mjs"), 'import { x } from "./b.mjs";\nimport os from "node:os";\n');
    writeFileSync(join(dir, "b.mjs"), 'import {\n  y,\n} from "./c.mjs";\nimport { a } from "./a.mjs";\n');
    writeFileSync(join(dir, "c.mjs"), 'export { z } from "./d.mjs";\n');
    writeFileSync(join(dir, "d.mjs"), "export const z = 1;\n");
    writeFileSync(join(dir, "unrelated.mjs"), "export const u = 1;\n");
    assert.deepEqual(importClosure(dir, "a.mjs"), ["a.mjs", "b.mjs", "c.mjs", "d.mjs"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("doctor.mjs's import closure has no dynamic import and no side-effect-only or single-quoted import", () => {
  // importClosure reads only `from "./x.mjs"`; a module loaded any other way would be missing from
  // the copy installDoctor builds, and --drift would fail with a module-not-found stack.
  for (const name of importClosure(SCRIPTS_DIR, "doctor.mjs")) {
    const text = readFileSync(join(SCRIPTS_DIR, name), "utf8");
    assert.doesNotMatch(text, /\bimport\(/, `${name} imports dynamically`);
    assert.doesNotMatch(text, /^import ["']/m, `${name} has a side-effect-only import`);
    assert.doesNotMatch(text, /from '\.\//, `${name} imports with single quotes`);
  }
});

// Installs a runnable copy of doctor.mjs at <dir>/scripts/, so the copy's own location —
// not the working directory — is what its changelog resolution has to work from. `changelog`
// null means the tree ships no docs/configuration/config-changelog.md at all. The copy is
// doctor.mjs's whole static import closure, computed rather than listed: a hand list went stale
// each time doctor.mjs gained a module, and a copy missing one cannot be loaded at all (#236).
function installDoctor(changelog, scriptsDir = SCRIPTS_DIR) {
  // realpath: on macOS the temp dir is a symlink, and Node resolves an ESM entry point to its
  // real path — so an unresolved path would make the script's own `is this the entry point`
  // check fail and main() would never run.
  const dir = realpathSync(makeTempDir("doctor-install-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  for (const name of importClosure(scriptsDir, "doctor.mjs"))
    copyFileSync(join(scriptsDir, name), join(dir, "scripts", name));
  // The scripts import the platform layer from workflows/lib, which no script lists as a neighbour.
  mkdirSync(join(dir, "workflows", "lib"), { recursive: true });
  copyFileSync(join(SCRIPTS_DIR, "..", "workflows", "lib", "platform.js"), join(dir, "workflows", "lib", "platform.js"));
  if (changelog !== null) {
    mkdirSync(join(dir, "docs", "configuration"), { recursive: true });
    writeFileSync(join(dir, "docs", "configuration", "config-changelog.md"), changelog, "utf8");
  }
  return dir;
}

test("installDoctor copies a module that doctor.mjs imports and no list names", () => {
  const source = makeTempDir("doctor-fresh-source-");
  let dir;
  try {
    writeFileSync(join(source, "doctor.mjs"), 'import { fresh } from "./fresh-module.mjs";\n');
    writeFileSync(join(source, "fresh-module.mjs"), "export const fresh = 1;\n");
    dir = installDoctor(null, source);
    assert.ok(existsSync(join(dir, "scripts", "fresh-module.mjs")), "the freshly imported module was not copied");
  } finally {
    rmSync(source, { recursive: true, force: true });
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const yamlChangelog = (...records) => ["# Config changelog", "", "```yaml", ...records, "```", ""].join("\n");

const ADDED_ONLY = yamlChangelog('- version: "0.8.0"', "  change: added", "  key: profile", "  default: standard");
const ONE_STALE = yamlChangelog(
  '- version: "0.7.0"',
  "  change: deprecated",
  "  key: legacyReviewMode",
  '  note: "superseded by reviewDepth"'
);

test("--drift resolves its changelog from the script's own location, not the working directory", () => {
  // The documented invocation runs doctor from the target repo, where ./references does not
  // exist; CLAUDE_PLUGIN_ROOT is not in a script's environment (docs/platform-notes.md (c)).
  const cwd = makeTempDir("doctor-drift-foreign-cwd-");
  writeFileSync(join(cwd, "CLAUDE.md"), "profile: standard\n", "utf8");
  try {
    const res = run(["--drift", join(cwd, "CLAUDE.md")], { CLAUDE_PLUGIN_ROOT: "" }, cwd);
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /^config-drift:/m);
    assert.doesNotMatch(res.stderr, /ENOENT/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("--drift reports an unreadable changelog as a doctor: diagnostic, not a stack trace", () => {
  const dir = installDoctor(null);
  writeFileSync(join(dir, "CLAUDE.md"), "profile: standard\n", "utf8");
  try {
    const res = spawnSync(process.execPath, [join(dir, "scripts", "doctor.mjs"), "--drift", join(dir, "CLAUDE.md")], {
      encoding: "utf8",
      cwd: dir,
    });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /^doctor: /m);
    assert.doesNotMatch(res.stderr, /at configDrift|node:internal/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--drift says so when the changelog records no stale keys, instead of reporting clean", () => {
  const dir = installDoctor(ADDED_ONLY);
  writeFileSync(join(dir, "CLAUDE.md"), "profile: standard\n", "utf8");
  try {
    const res = spawnSync(process.execPath, [join(dir, "scripts", "doctor.mjs"), "--drift", join(dir, "CLAUDE.md")], {
      encoding: "utf8",
      cwd: dir,
    });
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /no deprecated\/renamed\/removed keys/);
    assert.match(res.stdout, /1 record/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--drift reports a clean target against a changelog that does carry stale keys, with what it checked", () => {
  const dir = installDoctor(ONE_STALE);
  writeFileSync(join(dir, "CLAUDE.md"), "reviewDepth: panel\n", "utf8");
  try {
    const res = spawnSync(process.execPath, [join(dir, "scripts", "doctor.mjs"), "--drift", join(dir, "CLAUDE.md")], {
      encoding: "utf8",
      cwd: dir,
    });
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /config-drift: ok/);
    assert.match(res.stdout, /1 stale key/);
    assert.doesNotMatch(res.stdout, /no deprecated\/renamed\/removed keys/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("configDrift reports what it parsed, so a changelog with no stale keys is not a clean bill of health", () => {
  const dir = makeTempDir("doctor-drift-counts-");
  const changelogPath = join(dir, "config-changelog.md");
  const targetPath = join(dir, "CLAUDE.md");
  writeFileSync(changelogPath, ADDED_ONLY, "utf8");
  writeFileSync(targetPath, "profile: standard\n", "utf8");
  try {
    const result = configDrift(targetPath, changelogPath);
    assert.deepStrictEqual(result.findings, []);
    assert.strictEqual(result.recordsParsed, 1);
    assert.strictEqual(result.staleKeys, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("configDrift refuses a changelog it parsed nothing from instead of returning no findings", () => {
  const dir = makeTempDir("doctor-drift-unparsable-");
  const changelogPath = join(dir, "config-changelog.md");
  const targetPath = join(dir, "CLAUDE.md");
  writeFileSync(changelogPath, "# Config changelog\n\nProse only — no yaml block at all.\n", "utf8");
  writeFileSync(targetPath, "legacyReviewMode: strict\n", "utf8");
  try {
    assert.throws(() => configDrift(targetPath, changelogPath), /no records/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("findTranscriptFiles raises an unreadable directory instead of reporting it as no transcripts", { skip: process.platform === "win32" && "POSIX only: a directory mode of 0 does not deny reading on Windows" }, () => {
  const dir = makeTempDir("doctor-unreadable-");
  const locked = join(dir, "locked");
  mkdirSync(locked);
  chmodSync(locked, 0o000);
  try {
    assert.throws(() => findTranscriptFiles(dir), (err) => err.code === "EACCES");
    // A path that simply is not there stays a null (no transcripts), not a throw.
    assert.strictEqual(findTranscriptFiles(join(dir, "absent")), null);
  } finally {
    chmodSync(locked, 0o755);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("doctor.mjs is importable when process.argv[1] is undefined", () => {
  const r = spawnSync(process.execPath, [
    "-e",
    'import("./scripts/doctor.mjs").then(() => process.exit(0), () => process.exit(1))',
  ], { cwd: fileURLToPath(new URL("../../", import.meta.url)), encoding: "utf8" });
  assert.equal(r.status, 0, "importing must not throw when argv[1] is undefined");
});

test("compareVersions orders numerically, not lexicographically", () => {
  assert.ok(compareVersions("0.9.2", "0.10.1") < 0);
  assert.ok(compareVersions("0.10.1", "0.4.0") > 0);
  assert.strictEqual(compareVersions("1.2.3", "1.2.3"), 0);
  assert.deepStrictEqual(
    ["0.10.1", "0.4.0", "0.9.2", "0.11.1"].sort(compareVersions),
    ["0.4.0", "0.9.2", "0.10.1", "0.11.1"]
  );
});

test("emitCandidates compares the adjacent pair lexicographic sort skipped", () => {
  // 0.9.2 -> 0.10.1 is precisely the comparison the real corpus lost: lexicographically
  // "0.10.1" < "0.9.2", so this pair was never adjacent and four real regressions vanished.
  const summaries = [
    { pluginVersion: "0.9.2", costByStage: { "devcycle:cycle": 1.0 }, medianDepth: 10 },
    { pluginVersion: "0.9.2", costByStage: { "devcycle:cycle": 1.0 }, medianDepth: 10 },
    { pluginVersion: "0.10.1", costByStage: { "devcycle:cycle": 4.0 }, medianDepth: 10 },
    { pluginVersion: "0.10.1", costByStage: { "devcycle:cycle": 4.0 }, medianDepth: 10 },
  ];
  const c = emitCandidates(summaries).find(
    (x) => x.type === "version-regression" && x.version_from === "0.9.2"
  );
  assert.ok(c, "no regression candidate produced for 0.9.2 -> 0.10.1");
  assert.strictEqual(c.version_to, "0.10.1");
});

test("emitCandidates reports improvements, not only regressions", () => {
  const summaries = [
    { pluginVersion: "0.9.2", costByStage: { "devcycle:cycle": 4.0 }, medianDepth: 10 },
    { pluginVersion: "0.9.2", costByStage: { "devcycle:cycle": 4.0 }, medianDepth: 10 },
    { pluginVersion: "0.10.1", costByStage: { "devcycle:cycle": 1.0 }, medianDepth: 10 },
    { pluginVersion: "0.10.1", costByStage: { "devcycle:cycle": 1.0 }, medianDepth: 10 },
  ];
  const c = emitCandidates(summaries).find((x) => x.type === "version-improvement");
  assert.ok(c, "no version-improvement candidate exists");
  assert.strictEqual(c.version_from, "0.9.2");
  assert.strictEqual(c.version_to, "0.10.1");
  assert.ok(c.delta_dollars < 0, "an improvement must carry a negative dollar delta");
});

test("a candidate carries the absolute dollar move, not only the percentage", () => {
  const summaries = [
    { pluginVersion: "0.9.2", costByStage: { "devcycle:cycle": 0.18 }, medianDepth: 10 },
    { pluginVersion: "0.9.2", costByStage: { "devcycle:cycle": 0.18 }, medianDepth: 10 },
    { pluginVersion: "0.10.1", costByStage: { "devcycle:cycle": 33.2 }, medianDepth: 10 },
    { pluginVersion: "0.10.1", costByStage: { "devcycle:cycle": 33.2 }, medianDepth: 10 },
  ];
  const c = emitCandidates(summaries).find((x) => x.type === "version-regression");
  assert.strictEqual(c.from_dollars, 0.18);
  assert.ok(Math.abs(c.delta_dollars - 33.02) < 0.001);
});

test("version candidates rank by absolute dollar impact, not by percentage", () => {
  // A +18013% move off a $0.18 median is a $33 move. A +50% move off a $200 median is $100.
  // Percentage ranking puts the $33 move first; dollar ranking must not.
  const summaries = [
    { pluginVersion: "0.9.2", costByStage: { tiny: 0.18, big: 200 }, medianDepth: 10 },
    { pluginVersion: "0.9.2", costByStage: { tiny: 0.18, big: 200 }, medianDepth: 10 },
    { pluginVersion: "0.10.1", costByStage: { tiny: 33.2, big: 300 }, medianDepth: 10 },
    { pluginVersion: "0.10.1", costByStage: { tiny: 33.2, big: 300 }, medianDepth: 10 },
  ];
  const versionCandidates = emitCandidates(summaries).filter((c) =>
    c.type === "version-regression" || c.type === "version-improvement"
  );
  assert.strictEqual(versionCandidates[0].skill, "big");
  assert.ok(
    Math.abs(versionCandidates[0].delta_dollars) >= Math.abs(versionCandidates[1].delta_dollars)
  );
});

test("a session with no detectable plugin version is bucketed as unknown, never dropped", () => {
  const summaries = [
    { pluginVersion: null, costByStage: { "devcycle:cycle": 5.0 }, medianDepth: 10 },
    { pluginVersion: "0.10.1", costByStage: { "devcycle:cycle": 1.0 }, medianDepth: 10 },
  ];
  const cohorts = versionCohorts(summaries);
  assert.ok(cohorts.has("unknown"), "a null-version session was silently dropped");
  assert.strictEqual(cohorts.get("unknown").sessions, 1);
});

// --- in-flight sessions ---

test("a session whose newest record is recent is marked in-flight", () => {
  const now = Date.parse("2026-08-07T12:00:00Z");
  assert.strictEqual(isInFlight(Date.parse("2026-08-07T11:50:00Z"), now), true);
  assert.strictEqual(isInFlight(Date.parse("2026-08-07T11:00:00Z"), now), false);
  // The boundary itself, from both sides.
  assert.strictEqual(isInFlight(now - IN_FLIGHT_MS, now), false);
  assert.strictEqual(isInFlight(now - IN_FLIGHT_MS + 1, now), true);
});

test("summarizeSession marks a session by the age of its newest record", () => {
  const stale = summarizeSession("sess-abcdef123456", [turn({})]);
  assert.strictEqual(stale.inFlight, false);
  const live = summarizeSession("sess-abcdef123456", [
    turn({ timestamp: new Date(Date.now() - 60_000).toISOString() }),
  ]);
  assert.strictEqual(live.inFlight, true);
});

test("a session with no readable timestamp is not called in-flight and is still summarised", () => {
  const s = summarizeSession("sess-abcdef123456", [turn({ timestamp: undefined })]);
  assert.strictEqual(s.inFlight, false);
  assert.strictEqual(s.turns, 1);
});

test("in-flight sessions are excluded from cohort medians", () => {
  const summaries = [
    { pluginVersion: "0.9.2", costByStage: { s: 1.0 }, medianDepth: 10, inFlight: false },
    { pluginVersion: "0.10.1", costByStage: { s: 1.0 }, medianDepth: 10, inFlight: false },
    { pluginVersion: "0.10.1", costByStage: { s: 999.0 }, medianDepth: 10, inFlight: true },
  ];
  const cohorts = versionCohorts(summaries.filter((s) => !s.inFlight));
  assert.strictEqual(cohorts.get("0.10.1").sessions, 1);
  assert.ok(!cohorts.get("0.10.1").dollars.includes(999.0));
  // The exclusion has to be doctor's, not the caller's: the half-written 999.0 must not
  // reach the version-over-version median comparison.
  const c = emitCandidates(summaries).find((x) => x.type === "version-regression");
  assert.strictEqual(c, undefined, "an in-flight session's partial cost moved a cohort median");
});

test("the report states how many sessions were excluded as in-flight", () => {
  const rendered = { costUSD: 1.0, models: {}, tools: {} };
  const text = formatReport([
    { ...rendered, pluginVersion: "0.10.1", costByStage: { s: 1.0 }, medianDepth: 10, inFlight: false },
    { ...rendered, pluginVersion: "0.10.1", costByStage: { s: 999.0 }, medianDepth: 10, inFlight: true },
  ]);
  assert.match(text, /in-flight/i);
  assert.match(text, /1 session\(s\) still in flight/);
  // Excluded from the medians, still counted in the corpus.
  assert.match(text, /over 2 session\(s\)/);
});

test("a single-session cohort is marked low confidence", () => {
  const c = { type: "version-regression", skill: "s", delta_pct: 50, delta_dollars: 1,
              from_dollars: 2, dollars: 3, sessions_sampled: 1 };
  assert.match(formatCandidate(c), /low confidence/i);
  const many = { ...c, sessions_sampled: 8 };
  assert.doesNotMatch(formatCandidate(many), /low confidence/i);
});

test("the low-confidence marker reaches the machine shape, not the text report alone", () => {
  const lone = emitCandidates([
    { pluginVersion: "0.10.1", costByStage: {}, medianDepth: 900, startupFloor: { main: [100] } },
  ]).find((x) => x.type === "depth-outlier");
  assert.strictEqual(lone.sessions_sampled, 1);
  assert.strictEqual(lone.low_confidence, true);
  // The retired cost-outlier used to carry the multi-session (low_confidence === false) half. The
  // depth-outlier that replaces its per-session role is structurally single-session (its
  // sessions_sampled is always 1), so a still-emitted multi-session candidate — version-regression,
  // whose sessions_sampled is the size of the newer cohort — carries the false-branch assertion.
  const sampled = emitCandidates([
    { costByStage: { s: 1 }, pluginVersion: "0.11.0", unpriced: {} },
    { costByStage: { s: 1 }, pluginVersion: "0.11.0", unpriced: {} },
    { costByStage: { s: 1 }, pluginVersion: "0.11.0", unpriced: {} },
    { costByStage: { s: 10 }, pluginVersion: "0.12.0", unpriced: {} },
    { costByStage: { s: 10 }, pluginVersion: "0.12.0", unpriced: {} },
    { costByStage: { s: 10 }, pluginVersion: "0.12.0", unpriced: {} },
  ]).find((x) => x.type === "version-regression");
  assert.strictEqual(sampled.sessions_sampled, 3);
  assert.strictEqual(sampled.low_confidence, false);
});

test("cli: --json labels the in-flight exclusion too, not the text report alone", () => {
  const dir = makeTempDir("doctor-inflight-");
  const proj = join(dir, "-some-project");
  mkdirSync(proj, { recursive: true });
  writeFileSync(
    join(proj, "sess-aaaaaaaaaaaa.jsonl"),
    JSON.stringify(turn({
      sessionId: "sess-aaaaaaaaaaaa", attributionSkill: "devcycle:cycle",
      timestamp: new Date(Date.now() - 60_000).toISOString(),
    })) + "\n",
  );
  const res = run(["--dir", dir, "--json"]);
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.strictEqual(parsed.sessions.length, 1, "an in-flight session was dropped from the corpus");
  assert.strictEqual(parsed.sessions[0].inFlight, true);
  assert.strictEqual(parsed.inFlight.excluded, 1);
  assert.match(parsed.inFlight.note, /approximation/i);
});

test("the per-version cohort table excludes in-flight sessions from its median, matching the regression detector", () => {
  const settled = { pluginVersion: "0.13.0", costUSD: 1, costByStage: { a: 1.0 }, medianDepth: 10, inFlight: false };
  const inFlight = { pluginVersion: "0.13.0", costUSD: 1000, costByStage: { a: 1000.0 }, medianDepth: 10, inFlight: true };
  // cohortTable must compute its median over [settled] only, not [settled, inFlight].
  const table = cohortTable([settled, inFlight]);
  assert.strictEqual(table[0].sessions, 1);
  assert.strictEqual(table[0].medianPerSession, 1);
});

test("readRunRecords does not silently drop a run record on a session-hash collision", () => {
  const dir = makeTempDir("runs-collision-");
  const slug = mkdtempSync(join(dir, "repo-"));
  const hash = createHash("sha256").update("sess-1").digest("hex");
  // Two separate run-record files under two different run-id subdirectories that both
  // carry a `session` line hashing to the SAME sessionHash.
  writeFileSync(join(slug, "abc.jsonl"),
    [
      { kind: "run", runId: "abc", schemaVersion: 1, pluginVersion: "0.13.0" },
      { kind: "session", runId: "abc", sessionHash: hash,
        firstSeen: "2026-08-07T10:00:00Z", lastSeen: "2026-08-07T10:30:00Z" },
      { kind: "stage", runId: "abc", stage: "planning", startedAt: "2026-08-07T10:00:00Z",
        endedAt: "2026-08-07T10:30:00Z", outcome: "complete" },
    ].map((o) => JSON.stringify(o)).join("\n") + "\n");
  writeFileSync(join(slug, "def.jsonl"),
    [
      { kind: "run", runId: "def", schemaVersion: 1, pluginVersion: "0.13.0" },
      { kind: "session", runId: "def", sessionHash: hash,
        firstSeen: "2026-08-07T10:30:00Z", lastSeen: "2026-08-07T11:00:00Z" },
      { kind: "dispatch", runId: "def", taskId: "1", agentType: "devcycle:implementer" },
    ].map((o) => JSON.stringify(o)).join("\n") + "\n");
  const records = readRunRecords(dir);
  // A collision is merged (both runs' stages/dispatches combined), never silently overwritten with no trace.
  const record = records.get(hash);
  assert.strictEqual(record.stages.length, 1);
  assert.strictEqual(record.dispatches.length, 1);
  assert.strictEqual(record.stages[0].stage, "planning");
  assert.strictEqual(record.dispatches[0].taskId, "1");
});

test("summarizeSession prefers the run record's stamped pluginVersion over transcript extraction", () => {
  const sessionId = "session-x";
  const hash = createHash("sha256").update(sessionId).digest("hex");
  const record = { runId: "abc", pluginVersion: "0.13.0", profile: "thorough", stages: [], dispatches: [], verdicts: [] };
  const runRecords = new Map([[hash, record]]);
  // turns carry NO extractable plugin version in their transcript content — extractPluginVersion
  // would return null for every one of them.
  const turnsWithNoExtractableVersion = [
    turn({ message: { model: "claude-opus-5", usage: usage(10, 100, 1000, 20), content: [] } }),
  ];
  const summary = summarizeSession(sessionId, turnsWithNoExtractableVersion, runRecords);
  assert.strictEqual(summary.pluginVersion, "0.13.0");
});

// branch-fix-2-2 Part 2: knobs propagate to the per-session summary the same way pluginVersion
// already does — read-path plumbing for the reviewDepth-cohort correlation below.
test("summarizeSession propagates the run record's knobs onto the session summary, the same way pluginVersion is", () => {
  const sessionId = "session-knobs";
  const hash = createHash("sha256").update(sessionId).digest("hex");
  const record = {
    runId: "abc", pluginVersion: "0.13.0", knobs: { reviewDepth: "panel" },
    stages: [], dispatches: [], verdicts: [],
  };
  const runRecords = new Map([[hash, record]]);
  const summary = summarizeSession(sessionId, [turn({ timestamp: "2026-08-07T10:15:00Z" })], runRecords);
  assert.deepStrictEqual(summary.knobs, { reviewDepth: "panel" });
});

// Sibling task branch-fix-2-3 wires real --knob flags independently and may land in either
// order — a session with no knob data (pre-2-3, or a run that never resolved the knob) must
// read as "no knob data", never throw or silently coerce to some other shape.
test("summarizeSession reads knobs as absent, not an error, when the run record carries none", () => {
  const summary = summarizeSession("session-no-knobs", [turn({ timestamp: "2026-08-07T10:15:00Z" })]);
  assert.strictEqual(summary.knobs, null);
});

test("cohortTable carries n, total, median $/session and median depth per version", () => {
  const rows = cohortTable([
    { pluginVersion: "0.9.2", costByStage: { a: 1.0, b: 1.0 }, medianDepth: 10 },
    { pluginVersion: "0.9.2", costByStage: { a: 3.0, b: 1.0 }, medianDepth: 20 },
    { pluginVersion: "0.10.1", costByStage: { a: 5.0 }, medianDepth: 30 },
  ]);
  const v092 = rows.find((r) => r.version === "0.9.2");
  assert.strictEqual(v092.sessions, 2);
  assert.strictEqual(v092.total, 6.0);
  assert.strictEqual(v092.medianPerSession, 3.0);
  assert.strictEqual(v092.medianDepth, 15);
});

test("cohortTable aggregates quality per cohort, absent when no session carries one", () => {
  const rows = cohortTable([
    { pluginVersion: "0.9.2", costByStage: { a: 1.0 }, medianDepth: 10,
      quality: { tasks: 2, reviewRounds: 3, retries: 1, blockingFindings: 1,
                 conformanceFailures: 0, roundsPerTask: 1.5 } },
    { pluginVersion: "0.9.2", costByStage: { a: 1.0 }, medianDepth: 10,
      quality: { tasks: 1, reviewRounds: 1, retries: 0, blockingFindings: 0,
                 conformanceFailures: 1, roundsPerTask: 1 } },
    { pluginVersion: "0.10.1", costByStage: { a: 1.0 }, medianDepth: 10, quality: null },
  ]);
  const v092 = rows.find((r) => r.version === "0.9.2");
  // Summed across every session in the cohort that carries a quality record, not overwritten
  // or averaged away by the session that doesn't.
  assert.strictEqual(v092.quality.tasks, 3);
  assert.strictEqual(v092.quality.reviewRounds, 4);
  assert.strictEqual(v092.quality.retries, 1);
  assert.strictEqual(v092.quality.blockingFindings, 1);
  assert.strictEqual(v092.quality.conformanceFailures, 1);
  // A cohort with no quality-bearing session at all reports absent, never a zeroed-out object
  // that would read as flawless work.
  const v0101 = rows.find((r) => r.version === "0.10.1");
  assert.strictEqual(v0101.quality, null);
});

test("cohortTable orders versions numerically with unknown last", () => {
  const rows = cohortTable([
    { pluginVersion: "0.10.1", costByStage: { a: 1 }, medianDepth: 1 },
    { pluginVersion: null, costByStage: { a: 1 }, medianDepth: 1 },
    { pluginVersion: "0.4.0", costByStage: { a: 1 }, medianDepth: 1 },
    { pluginVersion: "0.9.2", costByStage: { a: 1 }, medianDepth: 1 },
  ]);
  assert.deepStrictEqual(rows.map((r) => r.version), ["0.4.0", "0.9.2", "0.10.1", "unknown"]);
});

test("the default text report renders the cohort table", () => {
  const rendered = { costUSD: 1.0, models: {}, tools: {} };
  const text = formatReport([
    { ...rendered, pluginVersion: "0.9.2", costByStage: { a: 1.0 }, medianDepth: 10 },
    { ...rendered, pluginVersion: "0.10.1", costByStage: { a: 2.0 }, medianDepth: 20 },
  ]);
  assert.match(text, /0\.9\.2/);
  assert.match(text, /0\.10\.1/);
  // The version strings alone are already printed by the version-regression candidate line, so
  // pin the table itself: a row per cohort carrying its n.
  assert.match(text, /Per-version cohorts:/);
  assert.match(text, /0\.9\.2\s+n=\s*1/);
  assert.match(text, /0\.10\.1\s+n=\s*1/);
});

test("the text report's cohort table pairs each cohort's cost with its quality", () => {
  const text = formatReport([
    { pluginVersion: "0.9.2", costByStage: { a: 1.0 }, medianDepth: 10,
      quality: { tasks: 2, reviewRounds: 3, retries: 1, blockingFindings: 1,
                 conformanceFailures: 0, roundsPerTask: 1.5 } },
    { pluginVersion: "0.10.1", costByStage: { a: 2.0 }, medianDepth: 20, quality: null },
  ]);
  const cohortLines = text.split("\n").filter((l) => /^\s*0\.\d/.test(l));
  const v092Line = cohortLines.find((l) => l.includes("0.9.2"));
  const v0101Line = cohortLines.find((l) => l.includes("0.10.1"));
  assert.match(v092Line, /quality: 1\.5 rounds\/task/);
  // Absent quality on a cohort row must render its own label, not read as zero rounds.
  assert.match(v0101Line, /quality: (unavailable|no run record)/i);
  assert.doesNotMatch(v0101Line, /0 review rounds/);
});

test("the report prints the depth-band fraction-of-window caveat", () => {
  const rendered = { costUSD: 1.0, models: {}, tools: {} };
  const text = formatReport([
    { ...rendered, pluginVersion: "0.10.1", costByStage: { a: 1.0 }, medianDepth: 10 },
  ]);
  assert.match(text, /fraction of the .*window/i);
});

test("deriveEvents derives review-reject only for a record with no explicit review-reject event", () => {
  const verdicts = [{ taskId: "1", round: 1, blockingCount: 2, evidenceClass: "red-green", conformance: "fail" }];
  const legacy = deriveEvents({ verdicts, dispatches: [], stages: [], events: [] });
  assert.deepEqual(legacy.map((e) => e.event), ["review-reject"]);
  const explicit = deriveEvents({
    verdicts, dispatches: [], stages: [],
    events: [{ event: "review-reject", stage: "execution", task: "1", culprit: "partial-evidence-capture", ts: "2026-09-05T10:00:00Z" }],
  });
  assert.deepEqual(explicit.map((e) => e.event), []);
});

// --- qualitySignals: every cost figure is paired with a quality signal (A6) ---

test("qualitySignals aggregates rounds, retries and blocking findings per run", () => {
  const q = qualitySignals({
    dispatches: [
      { taskId: "1", reviewRound: 0, retryIndex: 0 },
      { taskId: "1", reviewRound: 1, retryIndex: 1 },
      { taskId: "2", reviewRound: 0, retryIndex: 0 },
    ],
    verdicts: [
      { taskId: "1", round: 1, blockingCount: 2, conformance: "fail" },
      { taskId: "1", round: 2, blockingCount: 0, conformance: "pass" },
      { taskId: "2", round: 1, blockingCount: 0, conformance: "pass" },
    ],
  });
  assert.strictEqual(q.tasks, 2);
  assert.strictEqual(q.reviewRounds, 3);
  assert.strictEqual(q.retries, 1);
  assert.strictEqual(q.blockingFindings, 2);
  assert.strictEqual(q.conformanceFailures, 1);
  assert.strictEqual(q.roundsPerTask, 1.5);
});

test("a corrective verdict line (same taskId+round, later conformance=fail) collapses to one round, not two", () => {
  // Mirrors executing-waves.md step 6: the green gate rejects a round the reviewer already
  // accepted, so a second `verdict` line for the same taskId+round is appended with
  // conformance=fail — the run record is append-only, so both lines genuinely exist on disk.
  const q = qualitySignals({
    dispatches: [{ taskId: "1", reviewRound: 0, retryIndex: 0 }],
    verdicts: [
      { taskId: "1", round: 1, blockingCount: 0, conformance: "pass" },
      { taskId: "1", round: 1, blockingCount: 0, conformance: "fail" },
    ],
  });
  assert.strictEqual(q.tasks, 1);
  assert.strictEqual(q.reviewRounds, 1);
  assert.strictEqual(q.conformanceFailures, 1);
  assert.strictEqual(q.roundsPerTask, 1);
});

test("a record-less run reports quality as absent, never as zero", () => {
  assert.strictEqual(qualitySignals(null), null);
  const text = formatReport([
    { pluginVersion: "0.10.1", costByStage: { a: 1.0 }, medianDepth: 10,
      attributionSource: "forward-filled", quality: null },
  ]);
  // "0 review rounds" would read as flawless work rather than as no data.
  assert.doesNotMatch(text, /0 review rounds/);
  assert.match(text, /quality: (unavailable|no run record)/i);
});

test("the report pairs cost with rounds per task so a cheaper-but-worse run is visible", () => {
  const text = formatReport([
    { pluginVersion: "0.13.0", costByStage: { a: 5.0 }, medianDepth: 10,
      quality: { tasks: 4, reviewRounds: 12, retries: 5, blockingFindings: 9,
                 conformanceFailures: 2, roundsPerTask: 3 } },
  ]);
  assert.match(text, /rounds\/task/i);
  assert.match(text, /3/);
});

test("--json carries the quality signals beside the cost", () => {
  const json = buildJsonReport([
    { pluginVersion: "0.13.0", costByStage: { a: 5.0 }, medianDepth: 10,
      quality: { tasks: 4, reviewRounds: 12, retries: 5, blockingFindings: 9,
                 conformanceFailures: 2, roundsPerTask: 3 } },
  ]);
  assert.strictEqual(json.sessions[0].quality.roundsPerTask, 3);
  const bare = buildJsonReport([
    { pluginVersion: "0.13.0", costByStage: { a: 5.0 }, medianDepth: 10, quality: null },
  ]);
  assert.strictEqual(bare.sessions[0].quality, null);
});

test("--json's version_cohorts carry each cohort's quality beside its cost", () => {
  const json = buildJsonReport([
    { pluginVersion: "0.13.0", costByStage: { a: 5.0 }, medianDepth: 10,
      quality: { tasks: 4, reviewRounds: 12, retries: 5, blockingFindings: 9,
                 conformanceFailures: 2, roundsPerTask: 3 } },
    { pluginVersion: "0.14.0", costByStage: { a: 1.0 }, medianDepth: 10, quality: null },
  ]);
  const withQuality = json.version_cohorts.find((r) => r.version === "0.13.0");
  const withoutQuality = json.version_cohorts.find((r) => r.version === "0.14.0");
  assert.strictEqual(withQuality.quality.roundsPerTask, 3);
  assert.strictEqual(withQuality.quality.blockingFindings, 9);
  // No quality-bearing session in the cohort means absent, never a zeroed-out object.
  assert.strictEqual(withoutQuality.quality, null);
});

// --- branch-fix-2-2 Part 2: the other quality/cost correlation — by the reviewDepth knob ---
// Same shape as versionCohorts/cohortTable above, grouped by the resolved reviewDepth knob
// instead of pluginVersion, reusing aggregateQuality rather than re-deriving its arithmetic.

test("reviewDepthCohortTable groups settled sessions by the resolved reviewDepth knob", () => {
  const rows = reviewDepthCohortTable([
    { knobs: { reviewDepth: "panel" }, costByStage: { a: 1.0 }, medianDepth: 10 },
    { knobs: { reviewDepth: "panel" }, costByStage: { a: 3.0 }, medianDepth: 20 },
    { knobs: { reviewDepth: "single" }, costByStage: { a: 5.0 }, medianDepth: 30 },
  ]);
  const panel = rows.find((r) => r.reviewDepth === "panel");
  assert.strictEqual(panel.sessions, 2);
  assert.strictEqual(panel.total, 4.0);
  assert.strictEqual(panel.medianPerSession, 2.0);
});

test("reviewDepthCohortTable buckets sessions with no knob data as unknown, never dropped", () => {
  const rows = reviewDepthCohortTable([
    { knobs: { reviewDepth: "panel" }, costByStage: { a: 1.0 }, medianDepth: 10 },
    { costByStage: { a: 2.0 }, medianDepth: 10 }, // no knobs at all — pre-2-3, or unresolved
  ]);
  const unknown = rows.find((r) => r.reviewDepth === "unknown");
  assert.ok(unknown, "a session with no knob data must still be represented, not dropped");
  assert.strictEqual(unknown.sessions, 1);
  assert.strictEqual(unknown.inferred, "no reviewDepth knob recorded");
});

test("reviewDepthCohortTable excludes in-flight sessions from its medians, same as cohortTable", () => {
  const settled = { knobs: { reviewDepth: "single" }, costByStage: { a: 1.0 }, medianDepth: 10, inFlight: false };
  const inFlight = { knobs: { reviewDepth: "single" }, costByStage: { a: 1000.0 }, medianDepth: 10, inFlight: true };
  const rows = reviewDepthCohortTable([settled, inFlight]);
  assert.strictEqual(rows[0].sessions, 1);
  assert.strictEqual(rows[0].medianPerSession, 1);
});

test("reviewDepthCohortTable aggregates quality per cohort via aggregateQuality, absent when no session carries one", () => {
  const rows = reviewDepthCohortTable([
    { knobs: { reviewDepth: "panel" }, costByStage: { a: 1.0 }, medianDepth: 10,
      quality: { tasks: 2, reviewRounds: 3, retries: 1, blockingFindings: 1,
                 conformanceFailures: 0, roundsPerTask: 1.5 } },
    { knobs: { reviewDepth: "single" }, costByStage: { a: 1.0 }, medianDepth: 10, quality: null },
  ]);
  const panel = rows.find((r) => r.reviewDepth === "panel");
  assert.strictEqual(panel.quality.roundsPerTask, 1.5);
  const single = rows.find((r) => r.reviewDepth === "single");
  assert.strictEqual(single.quality, null);
});

test("reviewDepthCohortTable splits single runs from before the per-lens engine into their own cohort", () => {
  const rows = reviewDepthCohortTable([
    { resolvedReviewDepth: "single", pluginVersion: "0.32.1", costByStage: { a: 1.0 } },
    { resolvedReviewDepth: "single", pluginVersion: "0.9.0", costByStage: { a: 1.0 } },
    { resolvedReviewDepth: "single", pluginVersion: PER_LENS_SINGLE_SINCE, costByStage: { a: 3.0 } },
    { resolvedReviewDepth: "single", pluginVersion: "0.40.0", costByStage: { a: 3.0 } },
    { resolvedReviewDepth: "single", costByStage: { a: 5.0 } }, // no version: nothing dates it
    { resolvedReviewDepth: "panel", pluginVersion: "0.32.1", costByStage: { a: 7.0 } },
  ]);
  const by = Object.fromEntries(rows.map((r) => [r.reviewDepth, r.sessions]));
  assert.deepEqual(by, { panel: 1, single: 3, [SINGLE_ONE_REVIEWER]: 2 });
  assert.equal(SINGLE_ONE_REVIEWER, "single (one reviewer)");
});

test("the default text report renders the reviewDepth cohort table", () => {
  const text = formatReport([
    { knobs: { reviewDepth: "panel" }, costByStage: { a: 1.0 }, medianDepth: 10, models: {}, tools: {} },
    { costByStage: { a: 2.0 }, medianDepth: 10, models: {}, tools: {} }, // no knobs => unknown
  ]);
  assert.match(text, /Per-reviewDepth cohorts:/);
  assert.match(text, /panel\s+n=\s*1/);
  assert.match(text, /unknown\s+n=\s*1/);
});

// D7: the cohort keys on the engine branch review ran, recorded as a `review-depth` event, so an
// `auto` knob does not collapse every run into one bucket.
const reviewDepthLines = (objects) => objects.map((o) => JSON.stringify(o)).join("\n") + "\n";
const reviewDepthEvent = (runId, reviewDepth, ts) =>
  ({ kind: "event", runId, event: "review-depth", stage: "branch-review", reviewDepth, ts });

test("readRunRecords carries a run's last review-depth event onto every session window as resolvedReviewDepth", () => {
  const dir = makeTempDir("runs-review-depth-");
  const slug = join(dir, "repo");
  mkdirSync(slug);
  const [hashA, hashB, hashC] = ["sess-depth-a", "sess-depth-b", "sess-depth-c"]
    .map((s) => createHash("sha256").update(s).digest("hex"));
  writeFileSync(join(slug, "abc.jsonl"), reviewDepthLines([
    { kind: "run", runId: "abc", schemaVersion: 1, pluginVersion: "0.27.0", knobs: { reviewDepth: "auto" } },
    { kind: "session", runId: "abc", sessionHash: hashA },
    reviewDepthEvent("abc", "single", "2026-10-24T10:00:00Z"),
    { kind: "session", runId: "abc", sessionHash: hashB },
    reviewDepthEvent("abc", "panel", "2026-10-24T11:00:00Z"),
  ]));
  writeFileSync(join(slug, "def.jsonl"), reviewDepthLines([
    { kind: "run", runId: "def", schemaVersion: 1, pluginVersion: "0.26.0", knobs: { reviewDepth: "panel" } },
    { kind: "session", runId: "def", sessionHash: hashC },
  ]));
  const records = readRunRecords(dir);
  assert.strictEqual(records.get(hashA).resolvedReviewDepth, "panel", "the run's last review-depth event wins for every window, not just its own");
  assert.strictEqual(records.get(hashB).resolvedReviewDepth, "panel");
  assert.strictEqual(records.get(hashA).events.length, 1, "the event still lands in its own window's events");
  assert.strictEqual(records.get(hashC).resolvedReviewDepth, null, "a run with no review-depth event resolves none");
});

test("readRunRecords carries the last review-depth event's depthKnob and consent, null for an old event", () => {
  const dir = makeTempDir("runs-review-consent-");
  const slug = join(dir, "repo");
  mkdirSync(slug);
  const [hashA, hashB] = ["sess-consent-a", "sess-consent-b"].map((s) => createHash("sha256").update(s).digest("hex"));
  writeFileSync(join(slug, "abc.jsonl"), reviewDepthLines([
    { kind: "run", runId: "abc", schemaVersion: 1, pluginVersion: "0.31.0", knobs: { reviewDepth: "auto" } },
    { kind: "session", runId: "abc", sessionHash: hashA },
    { ...reviewDepthEvent("abc", "panel", "2026-11-08T10:00:00Z"), depthKnob: "auto", consent: "panel" },
  ]));
  writeFileSync(join(slug, "def.jsonl"), reviewDepthLines([
    { kind: "run", runId: "def", schemaVersion: 1, pluginVersion: "0.27.0", knobs: { reviewDepth: "single" } },
    { kind: "session", runId: "def", sessionHash: hashB },
    reviewDepthEvent("def", "panel", "2026-10-24T10:00:00Z"),
  ]));
  const records = readRunRecords(dir);
  assert.deepStrictEqual([records.get(hashA).resolvedDepthKnob, records.get(hashA).resolvedConsent], ["auto", "panel"]);
  assert.deepStrictEqual([records.get(hashB).resolvedDepthKnob, records.get(hashB).resolvedConsent], [null, null]);
});

test("reviewDepthMismatches flags a panel under single and an auto panel without consent, old and new events alike", () => {
  const s = (runId, fields) => ({ runId, inFlight: false, resolvedReviewDepth: "panel", resolvedDepthKnob: null, resolvedConsent: null, knobs: {}, ...fields });
  const rows = reviewDepthMismatches([
    s("r1", { knobs: { reviewDepth: "single" } }),
    s("r1", { knobs: { reviewDepth: "single" } }),
    s("r2", { knobs: { reviewDepth: "auto" } }),
    s("r3", { resolvedDepthKnob: "auto", resolvedConsent: "panel", knobs: { reviewDepth: "auto" } }),
    s("r4", { resolvedDepthKnob: "single", resolvedConsent: "none", knobs: { reviewDepth: "auto" } }),
    s("r5", { knobs: { reviewDepth: "panel" } }),
    s("r6", { resolvedReviewDepth: "single", knobs: { reviewDepth: "single" } }),
    { runId: null, resolvedReviewDepth: "panel", knobs: { reviewDepth: "single" } },
  ]);
  assert.deepStrictEqual(rows, [
    { runId: "r1", knob: "single", consent: "none", ran: "panel" },
    { runId: "r2", knob: "auto", consent: "none", ran: "panel" },
    { runId: "r4", knob: "single", consent: "none", ran: "panel" },
  ]);
});

test("formatReport lists the review-depth mismatches, or none", () => {
  const flagged = formatReport([summarizeSession("sess-abcdef123456", [turn({})])]).split("\n");
  assert.ok(flagged.includes("Review-depth mismatches (a panel ran that the knob did not allow):"));
  assert.ok(flagged.includes("  none"));
});

test("readRunRecords keeps resolvedReviewDepth through a session-hash collision, whichever file is read first", () => {
  const dir = makeTempDir("runs-review-depth-collision-");
  const slug = join(dir, "repo");
  mkdirSync(slug);
  const hash = createHash("sha256").update("sess-depth-shared").digest("hex");
  writeFileSync(join(slug, "abc.jsonl"), reviewDepthLines([
    { kind: "run", runId: "abc", schemaVersion: 1, pluginVersion: "0.27.0", knobs: { reviewDepth: "auto" } },
    { kind: "session", runId: "abc", sessionHash: hash },
    reviewDepthEvent("abc", "single", "2026-10-24T10:00:00Z"),
  ]));
  writeFileSync(join(slug, "def.jsonl"), reviewDepthLines([
    { kind: "run", runId: "def", schemaVersion: 1, pluginVersion: "0.27.0", knobs: { reviewDepth: "auto" } },
    { kind: "session", runId: "def", sessionHash: hash },
  ]));
  assert.strictEqual(readRunRecords(dir).get(hash).resolvedReviewDepth, "single");
});

test("summarizeSession carries the run record's resolvedReviewDepth onto the summary, null without a record", () => {
  const sessionId = "session-resolved-depth";
  const hash = createHash("sha256").update(sessionId).digest("hex");
  const record = {
    runId: "abc", pluginVersion: "0.27.0", knobs: { reviewDepth: "auto" }, resolvedReviewDepth: "single",
    stages: [], dispatches: [], verdicts: [],
  };
  const turns = [turn({ timestamp: "2026-10-24T10:15:00Z" })];
  assert.strictEqual(summarizeSession(sessionId, turns, new Map([[hash, record]])).resolvedReviewDepth, "single");
  assert.strictEqual(summarizeSession(sessionId, turns).resolvedReviewDepth, null);
});

test("reviewDepthCohortTable keys on the resolved review depth, falling back to the minted knob for older runs", () => {
  const rows = reviewDepthCohortTable([
    { knobs: { reviewDepth: "auto" }, resolvedReviewDepth: "panel", costByStage: { a: 1.0 }, medianDepth: 10 },
    { knobs: { reviewDepth: "auto" }, resolvedReviewDepth: "single", costByStage: { a: 2.0 }, medianDepth: 10 },
    { knobs: { reviewDepth: "panel" }, resolvedReviewDepth: null, costByStage: { a: 3.0 }, medianDepth: 10 },
  ]);
  assert.deepStrictEqual(rows.map((r) => [r.reviewDepth, r.sessions]), [["panel", 2], ["single", 1]]);
});

test("impactScores: a review-depth event is a neutral marker, never an impact row", () => {
  const record = { events: [reviewDepthEvent("abc", "panel", "2026-10-24T10:00:00Z")], stages: [] };
  assert.deepEqual(impactScores(record, {}).map((s) => s.event), []);
});

test("--json carries review_depth_cohorts alongside version_cohorts", () => {
  const json = buildJsonReport([
    { knobs: { reviewDepth: "panel" }, costByStage: { a: 1.0 }, medianDepth: 10,
      quality: { tasks: 1, reviewRounds: 1, retries: 0, blockingFindings: 0,
                 conformanceFailures: 0, roundsPerTask: 1 } },
  ]);
  const panel = json.review_depth_cohorts.find((r) => r.reviewDepth === "panel");
  assert.strictEqual(panel.sessions, 1);
  assert.strictEqual(panel.quality.roundsPerTask, 1);
});

// --- C1: agents/on-device-driver.md dispatches its browser tools MCP-prefixed ---

test("emitComplianceCandidates catches MCP-prefixed on-device-driver tool calls, not just bare names", () => {
  const turns = [{ isSidechain: false, toolName: "mcp__claude-in-chrome__computer" }];
  const record = { stages: [{ stage: "on-device", startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:05:00Z", outcome: "complete", path: null }], dispatches: [], verdicts: [] };
  const candidates = emitComplianceCandidates(turns, record);
  assert.strictEqual(candidates.some((c) => c.type === "main-thread-browser"), true);
});

// --- corpus-level direction of travel: one aggregate statement across all versions ---

test("a corpus-level direction-of-travel statistic is computed across all versions, not just per-version deltas", () => {
  // Normalized (#127): corpusDirectionOfTravel now scores the run projection, not raw session
  // summaries — matched cohort (profile|requestKind|workloadBand) held constant, each endpoint
  // reliable (n>=3) — confirmed live at scripts/doctor.mjs's corpusDirectionOfTravel before
  // updating this test.
  const run = (version, cost) =>
    ({ version, profile: "thorough", requestKind: "feature", workloadBand: "M", costUSD: cost });
  const runs = [
    run("0.1.0", 10), run("0.1.0", 10), run("0.1.0", 10),
    run("0.2.0", 6), run("0.2.0", 6), run("0.2.0", 6),
  ];
  const direction = corpusDirectionOfTravel(runs);
  assert.strictEqual(direction.direction, "down"); // median cost fell version-over-version
  assert.strictEqual(direction.deltaPct, -40); // (6-10)/10 median → -40%, pinned per the evidence-discipline recompute

});

test("corpusDirectionOfTravel reports insufficient-data for a corpus with only one known version", () => {
  // #127: feed the run-projection shape corpusDirectionOfTravel actually scores. Even a reliable
  // (n>=3) single-version cohort cannot show a trend — a trend needs two versions, so this
  // exercises the reliable.length<2 branch. (Old-shape summaries would be filtered out before that
  // branch, passing for the wrong reason.)
  const run = (cost) => ({ version: "0.1.0", profile: "thorough", requestKind: "feature", workloadBand: "M", costUSD: cost });
  const direction = corpusDirectionOfTravel([run(10), run(10), run(10)]);
  assert.strictEqual(direction.direction, "insufficient-data");
  assert.strictEqual(direction.deltaPct, null);
});

test("the text report renders the corpus direction of travel beside the cohort table", () => {
  // Normalized (#127): the render sites now feed corpusDirectionOfTravel the run projection
  // (runAggregates' output), which only exists for sessions carrying a runId + workload — and
  // only scores a version with a reliable (n>=3) cohort.
  const wl = { requestKind: "feature", insertions: 50, deletions: 50, plannedTaskCount: 1 };
  const run = (id, version, cost) => ({
    id, runId: id.padEnd(16, "0"), pluginVersion: version, profile: "thorough", costUSD: cost,
    costByStage: { "devcycle:cycle": cost }, medianDepth: 10, inFlight: false, models: {}, tools: {},
    workload: wl,
  });
  const text = formatReport([
    run("a", "0.1.0", 10), run("b", "0.1.0", 10), run("c", "0.1.0", 10),
    run("d", "0.2.0", 6), run("e", "0.2.0", 6), run("f", "0.2.0", 6),
  ]);
  assert.match(text, /direction of travel: down/i);
});

test("--json carries direction_of_travel as a top-level field", () => {
  // Normalized (#127): same run-projection contract as the text-report test above.
  const wl = { requestKind: "feature", insertions: 50, deletions: 50, plannedTaskCount: 1 };
  const run = (id, version, cost) => ({
    id, runId: id.padEnd(16, "0"), pluginVersion: version, profile: "thorough", costUSD: cost,
    costByStage: { "devcycle:cycle": cost }, medianDepth: 10, inFlight: false, models: {}, tools: {},
    workload: wl,
  });
  const json = buildJsonReport([
    run("a", "0.1.0", 10), run("b", "0.1.0", 10), run("c", "0.1.0", 10),
    run("d", "0.2.0", 6), run("e", "0.2.0", 6), run("f", "0.2.0", 6),
  ]);
  assert.strictEqual(json.direction_of_travel.direction, "down");
  assert.ok(typeof json.direction_of_travel.deltaPct === "number");
});

// --- toolCallsForDispatch: per-dispatch tool-call counts derived from the transcript window ---

test("toolCallsForDispatch counts tool_use calls within a dispatch's time window, derived from the transcript", () => {
  const turns = [
    { timestamp: "2026-01-01T00:00:30Z", message: { content: [{ type: "tool_use", name: "Read" }] } },
    { timestamp: "2026-01-01T00:05:00Z", message: { content: [{ type: "tool_use", name: "Edit" }] } }, // outside window
  ];
  const dispatch = { startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:01:00Z" };
  const counts = toolCallsForDispatch(turns, dispatch);
  assert.deepStrictEqual(counts, { Read: 1 });
});

// --- M3: a concurrent-wave turn whose agentId matches no dispatch is inferred, not "record" ---

test("an unresolved concurrent-wave turn (agentId set, no matching dispatch) is labelled inferred, not silently null", () => {
  const turns = [{ timestamp: "2026-01-01T00:00:30Z", agentId: "agent-nobody-recorded" }];
  const record = { stages: [{ stage: "planning", startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:01:00Z" }], dispatches: [], verdicts: [] };
  const [attributed] = attributeFromRecord(turns, record);
  assert.strictEqual(attributed.taskId, null);
  assert.strictEqual(attributed.attributionSource, "inferred"); // was "record" — the live M3 bug
});

// --- the friction journal's `event` lines, read back per session ---

test("readRunRecords collects event lines and merges them across session windows", () => {
  const dir = makeTempDir("rr-events-");
  mkdirSync(join(dir, "repo-1a2b3c4d"), { recursive: true });
  writeFileSync(join(dir, "repo-1a2b3c4d", "aaaa.jsonl"), [
    JSON.stringify({ kind: "run", runId: "a".repeat(16), schemaVersion: 1, pluginVersion: "0.13.0",
      pluginSha: "abc1234", repoSlug: "repo-1a2b3c4d", profile: "lean", knobs: {},
      startedAt: "2026-08-12T10:00:00Z" }),
    JSON.stringify({ kind: "session", runId: "a".repeat(16), sessionHash: "b".repeat(64) }),
    JSON.stringify({ kind: "event", runId: "a".repeat(16), event: "gate-fail",
      stage: "execution", task: "1", culprit: null, ts: "2026-08-12T10:05:00Z" }),
    JSON.stringify({ kind: "session", runId: "a".repeat(16), sessionHash: "b".repeat(64) }),
    JSON.stringify({ kind: "event", runId: "a".repeat(16), event: "gate-pass-clean",
      stage: "execution", task: "1", culprit: null, ts: "2026-08-12T10:15:00Z" }),
  ].join("\n") + "\n");

  const rec = readRunRecords(dir).get("b".repeat(64));
  assert.equal(rec.events.length, 2, "events from both session windows must survive the merge");
  assert.deepEqual(rec.events.map((e) => e.event), ["gate-fail", "gate-pass-clean"]);
  assert.equal(rec.profile, "lean");
});

test("a session with no run record reports profile unknown rather than erroring", () => {
  // An empty runRecords map is exactly the historical case: transcripts written before the run
  // record existed. summarizeSession must degrade, not throw.
  const turns = [turn({
    timestamp: "2026-08-12T10:00:00Z",
    message: { model: "claude-sonnet-5", usage: { input_tokens: 10, output_tokens: 5 }, content: [] },
  })];
  const summary = summarizeSession("no-record-session", turns, new Map());
  assert.equal(summary.profile, "unknown");
  assert.equal(summary.pluginVersion, "unknown");
});

// --- impact scoring: references/impact-scoring.md owns the formula ---

const impactFixture = () => ({
  stages: [
    { stage: "execution", startedAt: "2026-08-12T10:00:00Z", endedAt: "2026-08-12T11:00:00Z" },
    { stage: "planning", startedAt: "2026-08-12T09:00:00Z", endedAt: "2026-08-12T09:30:00Z" },
  ],
  dispatches: [
    { taskId: "1", startedAt: "2026-08-12T10:05:00Z", retryIndex: 0, model: "m" },
    { taskId: "1", startedAt: "2026-08-12T10:20:00Z", retryIndex: 1, model: "m" },
    { taskId: "2", startedAt: "2026-08-12T10:40:00Z", retryIndex: 0, model: "m" },
  ],
  verdicts: [],
  events: [
    { event: "gate-fail", stage: "execution", task: "1", ts: "2026-08-12T10:10:00Z" },
    { event: "gate-fail", stage: "execution", task: "2", ts: "2026-08-12T10:45:00Z" },
    { event: "user-correction-at-gate", stage: "planning", ts: "2026-08-12T09:10:00Z" },
  ],
});

test("impact is the summed per-occurrence attributed cost, in dollars", () => {
  const scores = impactScores(impactFixture(), { execution: 6.0, planning: 1.0 });
  const gateFail = scores.find((s) => s.key === "gate-fail:execution");
  assert.equal(gateFail.frequency, 2);
  // $6.00 over 3 dispatches = $2.00 per occurrence; 2 occurrences = $4.00.
  assert.equal(gateFail.impact, 4.0);
});

test("a stage with no dispatches in the window yields no score, not zero and not a divide error", () => {
  const scores = impactScores(impactFixture(), { execution: 6.0, planning: 1.0 });
  const correction = scores.find((s) => s.key === "user-correction-at-gate:planning");
  assert.equal(correction.frequency, 1);
  assert.equal(correction.impact, null, "planning has cost but zero dispatches — unmeasurable");
});

test("the four derivable events are derived from verdict and dispatch lines", () => {
  const record = {
    stages: [{ stage: "execution", startedAt: "2026-08-12T10:00:00Z", endedAt: "2026-08-12T11:00:00Z" }],
    dispatches: [
      { taskId: "1", startedAt: "2026-08-12T10:05:00Z", retryIndex: 0, model: "fast" },
      { taskId: "1", startedAt: "2026-08-12T10:20:00Z", retryIndex: 1, model: "session" },
    ],
    verdicts: [
      { taskId: "1", round: 1, blockingCount: 2, conformance: "fail" },
      { taskId: "2", round: 1, blockingCount: 0, conformance: "pass" },
    ],
    events: [],
  };
  const derived = deriveEvents(record).map((e) => e.event).sort();
  assert.deepEqual(derived, ["escalation", "first-round-accept", "re-dispatch", "review-reject"]);
});

test("deriveEvents reads re-dispatch and escalation from implementer rows; a rung climb is not an escalation", () => {
  const at = "2026-12-05T10:00:00Z";
  const d = (fields) => ({ taskId: "1", agentType: "devcycle:implementer", model: "claude-sonnet-5-5", startedAt: at, retryIndex: 0, ...fields });
  const events = (dispatches) => deriveEvents({ verdicts: [], dispatches, stages: [], events: [] }).map((e) => e.event);
  assert.deepEqual(events([
    d({ role: "implementer", tier: "fast", rung: 1 }),
    d({ role: "implementer", tier: "session", rung: 3, model: "claude-opus-5-5", retryIndex: 1 }),
  ]), ["re-dispatch"]);
  assert.deepEqual(events([
    d({ role: "implementer", tier: "fast", rung: 1 }),
    d({ role: "reviewer", agentType: "devcycle:task-reviewer", tier: "session", model: "claude-opus-5-5", retryIndex: 1 }),
  ]), []);
  assert.deepEqual(events([
    d({ role: "implementer", tier: "escalated", rung: 1, model: "claude-fable-5-2" }),
    d({ role: "implementer", tier: "escalated", rung: 2, model: "claude-fable-5-2", retryIndex: 1 }),
  ]), ["re-dispatch", "escalation"]);
  assert.deepEqual(events([d({}), d({ model: "claude-opus-5-5", retryIndex: 1 })]), ["re-dispatch", "escalation"]);
});

// One run's record without and with the rows scripts/task-verdict.mjs writes for its reviewers: a
// findings file that was missing once, so the reviewer was dispatched again, on an inherited model.
function recordsWithAndWithoutReviewerRows() {
  const row = (fields) => ({
    taskId: "1", agentType: "devcycle:implementer", model: "claude-sonnet-5-5", modelSource: "explicit", role: "implementer",
    startedAt: "2026-12-05T10:05:00Z", endedAt: "2026-12-05T10:10:00Z", outcome: "complete", reviewRound: 0, retryIndex: 0, ...fields,
  });
  const reviewer = (fields) => row({
    agentType: "devcycle:task-reviewer", role: "reviewer", model: "claude-opus-5-5", modelSource: "inherited",
    startedAt: "2026-12-05T10:15:00Z", endedAt: "2026-12-05T10:20:00Z", reviewRound: 1, ...fields,
  });
  const without = {
    stages: [{ stage: "execution", startedAt: "2026-12-05T10:00:00Z", endedAt: "2026-12-05T11:00:00Z" }],
    dispatches: [row({}), row({ taskId: "2", modelSource: "inherited", outcome: "blocked", retryIndex: 1 })],
    verdicts: [{ taskId: "1", round: 1, blockingCount: 0, conformance: "pass" }],
    events: [{ event: "gate-fail", stage: "execution", task: "1", ts: "2026-12-05T10:30:00Z" }],
  };
  const reviewers = [reviewer({ outcome: "rejected" }), reviewer({ retryIndex: 1 })];
  return { without, withRows: { ...without, dispatches: [...without.dispatches, ...reviewers] } };
}

test("a reviewer dispatch row leaves a stage's attributed cost and impact scores unchanged", () => {
  const { without, withRows } = recordsWithAndWithoutReviewerRows();
  assert.equal(attributedCost("execution", withRows, { execution: 6.0 }), 3.0);
  assert.deepEqual(impactScores(withRows, { execution: 6.0 }), impactScores(without, { execution: 6.0 }));
});

test("a reviewer dispatch row adds no retry and no task to a run's quality signals", () => {
  const { without, withRows } = recordsWithAndWithoutReviewerRows();
  assert.equal(qualitySignals(withRows).retries, 1);
  const orphan = { ...withRows, dispatches: [...withRows.dispatches, { taskId: "9", role: "reviewer", retryIndex: 0 }] };
  assert.deepEqual(qualitySignals(orphan), qualitySignals(without));
});

test("a reviewer dispatch row adds nothing to a run's blocked and retried execution counts", () => {
  const { without, withRows } = recordsWithAndWithoutReviewerRows();
  const rows = (record) => {
    const hash = createHash("sha256").update("sess-reviewer-rows").digest("hex");
    return summarizeSession("sess-reviewer-rows", [turn({ timestamp: "2026-12-05T10:15:00Z" })], new Map([[hash, record]])).planningRows;
  };
  const blockedReviewer = { ...withRows, dispatches: [...withRows.dispatches, { taskId: "1", role: "reviewer", outcome: "blocked", retryIndex: 0 }] };
  assert.deepEqual([rows(blockedReviewer).blocked, rows(blockedReviewer).retried], [1, 1]);
  assert.deepEqual(rows(blockedReviewer), rows(without));
});

test("a reviewer dispatch row is outside the self-reported compliance counts", () => {
  const { without, withRows } = recordsWithAndWithoutReviewerRows();
  const flag = emitComplianceCandidates([], withRows).find((c) => c.type === "inherited-model");
  assert.deepEqual([flag.inherited, flag.total], [1, 2]);
  const search = (record) => emitComplianceCandidates([], { ...record, dispatches: [...record.dispatches, { taskId: "3", agentType: "general-purpose" }] })
    .find((c) => c.type === "general-purpose-search");
  assert.deepEqual(search(withRows), search(without));
});

test("a round the green gate rejects after the reviewer passed it scores as a reject, not a win", () => {
  const record = {
    stages: [{ stage: "execution", startedAt: "2026-08-12T10:00:00Z", endedAt: "2026-08-12T11:00:00Z" }],
    dispatches: [],
    verdicts: [
      { taskId: "1", round: 1, blockingCount: 0, conformance: "pass" },
      { taskId: "1", round: 1, blockingCount: 0, conformance: "fail" },
    ],
    events: [],
  };
  const derived = deriveEvents(record).map((e) => e.event);
  assert.deepEqual(derived, ["review-reject"]);
});

// F1 end-to-end: a promotion record is committed markdown that arrives through a PR. Running the
// report over a repo that holds a hostile one must have no effect on the filesystem.
test("cli: a hostile promotion verify: line does not execute without --run-checks, and does with it", () => {
  const transcripts = makeTempDir("doctor-runchecks-dir-");
  const slug = join(transcripts, "-Users-x-proj");
  mkdirSync(slug, { recursive: true });
  writeFileSync(
    join(slug, "sess-rc01.jsonl"),
    JSON.stringify(turn({ attributionSkill: "devcycle:cycle" })) + "\n",
  );
  const repo = makeTempDir("doctor-runchecks-repo-");
  mkdirSync(join(repo, "docs", "devcycle", "promotions"), { recursive: true });
  writeFileSync(
    join(repo, "docs", "devcycle", "promotions", "2026-08-19-hostile.md"),
    [
      "# Hostile",
      "",
      "- promotion-type: enforcement-gap",
      "- cluster-signature: hostile",
      "- files-touched: scripts/x.mjs",
      "- landed: 2026-08-01",
      "- commit: abc",
      "- culprit-id: friction:hostile",
      "- rung: r3",
      `- verify: touch ${platform.toPosixPath(join(repo, "pwned"))}`,
      "",
    ].join("\n"),
  );

  const off = run(["--dir", transcripts], { PATH: process.env.PATH }, repo);
  assert.equal(off.status, 0, off.stderr);
  assert.equal(existsSync(join(repo, "pwned")), false, "the report must not execute a committed verify: line");
  assert.match(off.stdout, /not run: pass --run-checks/);

  const on = run(["--dir", transcripts, "--run-checks"], { PATH: process.env.PATH }, repo);
  assert.equal(on.status, 0, on.stderr);
  assert.equal(existsSync(join(repo, "pwned")), true, "--run-checks must run the check");
});

test("parseArgs: --run-checks is read and defaults to false", () => {
  assert.equal(parseArgs(["--run-checks"]).runChecks, true);
  assert.equal(parseArgs([]).runChecks, false);
});

// The header is the promise a reader relies on before running the script; leaving it claiming an
// unconditional read-only run while the code can execute a check is the docs-vs-reality defect
// this cycle exists to remove (QC5).
test("the doctor header states that verify: checks run only under --run-checks", () => {
  const header = readFileSync(SCRIPT, "utf8").split("\n").slice(0, 6).join("\n");
  assert.match(header, /Read-only by default/);
  assert.match(header, /--run-checks/);
});

// An unknown flag used to be silently ignored, so `--dirr /fixture` profiled the default corpus
// under the home directory and reported a confident green about the wrong sessions.
test("parseArgs rejects an unrecognised flag instead of profiling the default corpus", () => {
  assert.throws(() => parseArgs(["--dirr", "/tmp/fixture"]), /unrecognised flag --dirr/);
});

test("parseArgs rejects a --dir with no value", () => {
  assert.throws(() => parseArgs(["--dir"]), /--dir requires a path argument/);
});

// Dropping the flag *name* is the same failure with no misspelling to notice: `doctor.mjs
// /fixture` is the natural slip for `--dir /fixture`, and the bare token used to be collected
// and discarded, so doctor profiled the operator's real ~/.claude/projects and printed a clean
// report about a corpus they never asked about.
test("parseArgs rejects a bare path instead of profiling the real home corpus", () => {
  assert.throws(() => parseArgs(["/tmp/fixture"]), /unexpected argument "\/tmp\/fixture"/);
  assert.throws(
    () => parseArgs(["--since", "2026-07-01", "/tmp/fixture"]),
    /unexpected argument "\/tmp\/fixture"/,
  );
});

// The message an operator reads has to name what the flag actually wants. `--since` and `--until`
// are dates and `--issue-body` is a draft slug, so telling any of them to supply "a path"
// sends the operator looking for a file that was never involved.
test("a valueless --since asks for a date, not a path", () => {
  assert.throws(() => parseArgs(["--since"]), /--since requires a date$/);
  assert.throws(() => parseArgs(["--until"]), /--until requires a date$/);
  assert.throws(() => parseArgs(["--issue-body"]), /--issue-body requires a culprit, compliance or unpriced-model slug$/);
  // --drift does take a path, so its wording is right as it stands.
  assert.throws(() => parseArgs(["--drift"]), /--drift requires a path argument$/);
});

test("parseArgs still returns every documented flag with its default", () => {
  const a = parseArgs(["--dir", "/x", "--since", "2026-01-01", "--json", "--all", "--depth", "--run-checks"]);
  assert.equal(a.dir, "/x");
  assert.equal(a.since, "2026-01-01");
  assert.equal(a.json, true);
  assert.equal(a.all, true);
  assert.equal(a.depth, true);
  assert.equal(a.runChecks, true);
  assert.equal(a.until, null);
  assert.equal(a.drift, null);
  assert.equal(a.issueBody, null);
});

// --- run-level model: recency band, workload band, run aggregation ---

// A session-summary-shaped fixture for the run-level tests: only the fields runAggregates
// reads, defaulted so a test names just what it cares about.
const sum = ({ id = "sess", runId = null, costUSD = 0, mainTurns = 0, subagentTurns = 0,
  medianDepth = 0, pluginVersion = "unknown", profile = "unknown", quality = null,
  workload = null } = {}) => ({
  id, runId, costUSD, mainTurns, subagentTurns, medianDepth, pluginVersion, profile, quality,
  workload,
});

test("recencyBand returns installed + N prior released versions, newest last", () => {
  const dates = new Map([["0.13.0","2026-08-10"],["0.14.0","2026-08-15"],
    ["0.14.1","2026-08-18"],["0.14.2","2026-08-20"],["0.14.3","2026-08-21"]]);
  assert.deepEqual(recencyBand("0.14.3", dates, 2), ["0.14.1","0.14.2","0.14.3"]);
  assert.deepEqual(recencyBand(null, dates, 2), []);
  assert.equal(inBand("0.14.0", recencyBand("0.14.3", dates, 2)), false);
  assert.equal(inBand("0.14.2", recencyBand("0.14.3", dates, 2)), true);
});

test("bandFor buckets changed lines by the published thresholds", () => {
  assert.equal(bandFor(0), "XS");
  assert.equal(bandFor(19), "XS");
  assert.equal(bandFor(20), "S");
  assert.equal(bandFor(499), "M");
  assert.equal(bandFor(2000), "XL");
  assert.equal(bandFor(null), null);
});

test("runAggregates joins sessions by runId and excludes run-less sessions", () => {
  const wl = { kind:"workload", runId:"a".repeat(16), requestKind:"feature",
    filesChanged:3, filesCreated:1, filesDeleted:0, insertions:120, deletions:30,
    plannedTaskCount:2, waveCount:1 };
  const s1 = sum({ id:"aaaa", runId:"a".repeat(16), costUSD:10, mainTurns:40, subagentTurns:60, workload:wl });
  const s2 = sum({ id:"bbbb", runId:"a".repeat(16), costUSD:5,  mainTurns:20, subagentTurns:10, workload:null });
  const orphan = sum({ id:"cccc", runId:null, costUSD:99 });
  const runs = runAggregates([s1, s2, orphan]);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].costUSD, 15);
  assert.equal(runs[0].workloadBand, "M");   // 150 changed lines
  assert.equal(runs[0].changedLines, 150);
});

// --- round-2 fixes: Turns/task population, lifecycle vocabulary, dead-code sweep ---

// A session-summary shaped for versionProfileTable: only the fields it reads, defaulted.
const vpSum = (over = {}) => ({
  id: "vpaaaaaa", runId: null, pluginVersion: "0.12.0", profile: "thorough",
  inFlight: false, costUSD: 1, costByStage: { execution: 1 }, costByAgentType: { main: 1 },
  mainTurns: 0, subagentTurns: 0, medianDepth: 40000, quality: null, workload: null, ...over,
});

test("versionProfileTable keeps Turns/task null, never 0, when no session carries task data", () => {
  const [row] = versionProfileTable([vpSum({ id: "a", mainTurns: 5, subagentTurns: 5 })]);
  assert.equal(row.turnsPerTask, null);
});

test("versionProfileTable divides execution main turns by the planned tasks Turns/task divides by", () => {
  const withWorkload = vpSum({
    id: "w", mainTurns: 20, subagentTurns: 10,
    turnsByStage: { planning: { main: 8, subagent: 2 }, execution: { main: 12, subagent: 8 } },
    workload: { requestKind: "feature", plannedTaskCount: 3, insertions: 1, deletions: 1 },
  });
  const withoutWorkload = vpSum({ id: "n", mainTurns: 100, turnsByStage: { execution: { main: 100, subagent: 0 } } });
  const [row] = versionProfileTable([withWorkload, withoutWorkload]);
  assert.equal(row.turnsPerTask, 10);
  assert.equal(row.execMainTurnsPerTask, 4);
});

test("versionProfileTable keeps Exec main turns/task null, never 0, when no session carries task data", () => {
  const [row] = versionProfileTable([vpSum({ id: "a", mainTurns: 5, turnsByStage: { execution: { main: 5, subagent: 0 } } })]);
  assert.equal(row.execMainTurnsPerTask, null);
});

test("lifecycle only emits the three states the corpus can currently evidence", () => {
  const dates = new Map([
    ["0.13.0", "2026-08-10"], ["0.14.0", "2026-08-15"], ["0.14.1", "2026-08-18"],
    ["0.14.2", "2026-08-20"], ["0.14.3", "2026-08-21"],
  ]);
  const band = recencyBand("0.14.3", dates, 2); // [0.14.1, 0.14.2, 0.14.3]
  const allowed = new Set(["active", "legacy", "unresolved"]);
  const cases = [["0.14.2"], ["0.14.0"], ["0.13.0"], ["0.14.3", "0.13.0"], ["0.14.0", "0.14.2"], []];
  for (const seen of cases) {
    const got = lifecycle(seen, band, dates);
    assert.ok(allowed.has(got), `${JSON.stringify(seen)} produced ${got}, outside the emitted three`);
    assert.notEqual(got, "fixed");     // deferred: no shipped-fix data threaded in this cycle
    assert.notEqual(got, "regressed"); // deferred: gated on promotion culpritId capture
  }
});

test("runAggregates takes only the summaries argument (dead runRecords param removed)", () => {
  assert.equal(runAggregates.length, 1);
});

test("culpritTable rows do not leak the dead row-level impactPerSession field", () => {
  const s = {
    id: "a", pluginVersion: "0.12.0", profile: "thorough", costByStage: { execution: 5 },
    impact: [{ key: "gate-fail:execution", event: "gate-fail", stage: "execution", frequency: 1, impact: 5 }],
    culpritsByKey: { "gate-fail:execution": ["some-culprit"] },
  };
  const [row] = culpritTable([s], []);
  assert.ok(row, "expected a culprit row");
  assert.ok(!("impactPerSession" in row), "the row still leaks the dead impactPerSession field into --json");
});

test("formatCandidate prints a version-regression span once, not as a duplicated versions=[..]", () => {
  const out = formatCandidate({
    type: "version-regression", version_from: "0.11.0", version_to: "0.12.0",
    versions: ["0.11.0", "0.12.0"], delta_pct: 10, sessions_sampled: 3,
  });
  assert.match(out, /0\.11\.0->0\.12\.0/, "the canonical from->to span is missing");
  assert.ok(!/versions=\[/.test(out), "the redundant versions=[..] span is still rendered");
});

test("formatCandidate keeps versions=[..] for a candidate with no from->to span", () => {
  const out = formatCandidate({
    type: "depth-outlier", version_from: null, version_to: null,
    versions: ["0.12.0", "0.12.0"], dollars: 15, sessions_sampled: 1,
  });
  assert.match(out, /versions=\[0\.12\.0\.\.0\.12\.0\]/);
});

test("readRunRecords carries file-scoped triage and window-scoped commits onto the record", () => {
  const dir = makeTempDir("runs-triage-commit-");
  const slug = mkdtempSync(join(dir, "repo-"));
  const h = createHash("sha256").update("s1").digest("hex");
  writeFileSync(join(slug, "r.jsonl"),
    JSON.stringify({ kind: "run", runId: "00000000000000a1", schemaVersion: 1, pluginVersion: "0.1.0", pluginSha: "abcdef1", repoSlug: "x-00000000", profile: "standard", knobs: {}, startedAt: "2026-08-28T00:00:00Z" }) + "\n" +
    JSON.stringify({ kind: "triage", runId: "00000000000000a1", requestKind: "bug", entryStage: "brainstorm" }) + "\n" +
    JSON.stringify({ kind: "session", runId: "00000000000000a1", sessionHash: h }) + "\n" +
    JSON.stringify({ kind: "commit", runId: "00000000000000a1", taskId: "1", sha: "a".repeat(40) }) + "\n");
  const rec = readRunRecords(dir).get(h);
  assert.deepStrictEqual(rec.triage, { requestKind: "bug", entryStage: "brainstorm" });
  assert.strictEqual(rec.commits.length, 1);
  assert.strictEqual(rec.commits[0].sha, "a".repeat(40));
});

test("emitComplianceCandidates: missing-workload fires and stays GC3-silent", () => {
  const base = { runId: "00000000000000a1", dispatches: [], stages: [] };
  const commit = { taskId: "1", sha: "a".repeat(40) };
  const triage = (k) => ({ requestKind: k, entryStage: "brainstorm" });
  const fire = (rec) => emitComplianceCandidates([], rec).some((c) => c.type === "missing-workload");
  assert.ok(fire({ ...base, commits: [commit], workload: null, triage: triage("bug") }));
  assert.ok(!fire({ ...base, commits: [], workload: null, triage: triage("bug") }));
  assert.ok(!fire({ ...base, commits: [commit], workload: null, triage: triage("audit") }));
  assert.ok(!fire({ ...base, commits: [commit], workload: { kind: "workload" }, triage: triage("bug") }));
  assert.ok(!fire({ ...base, commits: [commit], workload: null, triage: null }));
});

test("renderReport: a missing-workload compliance candidate surfaces a pointer under Workload (observed)", () => {
  const text = renderReport([
    { pluginVersion: "0.10.1", costByStage: {}, medianDepth: 10,
      complianceCandidates: [{ type: "missing-workload", commits: 1, requestKind: "bug", sessions_sampled: 1 }] },
  ], { repo: "x", today: "2026-08-28", scope: "all" });
  assert.match(text, /committed work but recorded no workload/);
});

test("compliance candidates of one type across sessions aggregate to one cohort (#128)", () => {
  const summaries = [
    { id: "a1", pluginVersion: "0.11.0",
      complianceCandidates: [{ type: "inherited-model", inherited: 2, total: 5, sessions_sampled: 1 }] },
    { id: "a2", pluginVersion: "0.12.0",
      complianceCandidates: [{ type: "inherited-model", inherited: 1, total: 3, sessions_sampled: 1 }] },
  ];
  const out = complianceCandidatesOf(summaries);
  assert.equal(out.length, 1, "two sessions of one type must fold into one cohort, not two n=1 lines");
  const [c] = out;
  assert.equal(c.sessions_sampled, 2, "sessions_sampled is the real cohort count");
  assert.equal(c.inherited, 3);
  assert.equal(c.total, 8);
  assert.deepEqual(c.versions, ["0.11.0", "0.12.0"]);
  assert.equal(c.low_confidence, false);
});

test("missing-workload cohorts are keyed by requestKind (#128)", () => {
  const summaries = [
    { id: "b1", pluginVersion: "0.12.0",
      complianceCandidates: [{ type: "missing-workload", commits: 2, requestKind: "feature", sessions_sampled: 1 }] },
    { id: "b2", pluginVersion: "0.12.0",
      complianceCandidates: [{ type: "missing-workload", commits: 3, requestKind: "feature", sessions_sampled: 1 }] },
    { id: "b3", pluginVersion: "0.12.0",
      complianceCandidates: [{ type: "missing-workload", commits: 1, requestKind: "refactor", sessions_sampled: 1 }] },
  ];
  const mw = complianceCandidatesOf(summaries).filter((c) => c.type === "missing-workload");
  assert.equal(mw.length, 2, "two requestKinds stay two cohorts");
  const feat = mw.find((c) => c.requestKind === "feature");
  assert.equal(feat.sessions_sampled, 2);
  assert.equal(feat.commits, 5);
  const refac = mw.find((c) => c.requestKind === "refactor");
  assert.equal(refac.sessions_sampled, 1);
  assert.equal(refac.commits, 1);
});

test("an all-unknown-version cohort carries no version range (#128)", () => {
  const summaries = [
    { id: "c1", pluginVersion: "unknown",
      complianceCandidates: [{ type: "general-purpose-search", count: 1, total: 2, sessions_sampled: 1 }] },
    { id: "c2", pluginVersion: "unknown",
      complianceCandidates: [{ type: "general-purpose-search", count: 2, total: 3, sessions_sampled: 1 }] },
  ];
  const [c] = complianceCandidatesOf(summaries);
  assert.equal(c.sessions_sampled, 2);
  assert.equal(c.count, 3);
  assert.equal(c.total, 5);
  assert.ok(!("versions" in c), "an all-unknown cohort must not fabricate a version range");
});

test("main-thread-browser candidates across sessions aggregate calls and merge onDevicePath (#128)", () => {
  const summaries = [
    { id: "d1", pluginVersion: "0.11.0",
      complianceCandidates: [{ type: "main-thread-browser", calls: 3, onDevicePath: "b/x", note: "some note", sessions_sampled: 1 }] },
    { id: "d2", pluginVersion: "0.12.0",
      complianceCandidates: [{ type: "main-thread-browser", calls: 5, onDevicePath: "a/y", note: "some note", sessions_sampled: 1 }] },
  ];
  const out = complianceCandidatesOf(summaries);
  assert.equal(out.length, 1, "two sessions of one type must fold into one cohort, not two n=1 lines");
  const [c] = out;
  assert.equal(c.sessions_sampled, 2, "sessions_sampled is the real cohort count");
  assert.equal(c.calls, 8, "calls is the sum across sessions, not one member's count");
  assert.equal(c.onDevicePath, "a/y,b/x", "onDevicePath is the sorted-distinct join of the recorded paths");
  assert.equal(c.low_confidence, false);
});

test("main-thread-browser onDevicePath collapses to 'unrecorded' when every session recorded none (#128)", () => {
  const summaries = [
    { id: "e1", pluginVersion: "0.11.0",
      complianceCandidates: [{ type: "main-thread-browser", calls: 1, onDevicePath: null, note: "some note", sessions_sampled: 1 }] },
    { id: "e2", pluginVersion: "0.12.0",
      complianceCandidates: [{ type: "main-thread-browser", calls: 2, onDevicePath: null, note: "some note", sessions_sampled: 1 }] },
  ];
  const [c] = complianceCandidatesOf(summaries);
  assert.equal(c.onDevicePath, "unrecorded", "an all-null onDevicePath cohort must render the literal 'unrecorded'");
});

test("complianceIssueBody: drafts an inherited-model candidate as a [compliance:…] envelope", () => {
  const summaries = [{
    id: "s1", pluginVersion: "0.17.3", costByModel: { "claude-opus-5": 12 },
    complianceCandidates: [{ type: "inherited-model", inherited: 3, total: 5,
      inheritedByModel: { "claude-opus-5": 3 }, sessions_sampled: 1 }],
  }];
  const d = complianceIssueBody("inherited-model", summaries, { language: "js" });
  assert.equal(d.repo, "KonstantinRoehrl/devcycle");
  assert.ok(d.title.startsWith("[compliance:inherited-model] "));
  assert.deepEqual(d.labels, ["compliance:inherited-model", "from-doctor"]);
  assert.match(d.body, /CANDIDATE: inherited-model inherited=3\/5/);
});

test("complianceIssueBody: throws NoComplianceCandidateError for a type absent from the corpus", () => {
  assert.throws(() => complianceIssueBody("main-thread-browser", [{ id: "s1", complianceCandidates: [] }]),
    NoComplianceCandidateError);
});

// FIX C (spec Testing→Redaction): regression guard over already-correct behavior — the inherited-model
// compliance draft (which carries the model-exposure line) passes the L3 redaction screener cleanly.
test("complianceIssueBody: an inherited-model draft body screens clean through redaction-check", () => {
  const summaries = [{
    id: "s1", pluginVersion: "0.17.3", costByModel: { "claude-opus-5": 12 },
    complianceCandidates: [{ type: "inherited-model", inherited: 3, total: 5,
      inheritedByModel: { "claude-opus-5": 3 }, sessions_sampled: 1 }],
  }];
  const d = complianceIssueBody("inherited-model", summaries, { monorepo: false, language: "js", testRunner: "node" });
  const tmp = makeTempDir("compliance-draft-redact-");
  try {
    const bodyFile = join(tmp, "draft-body.md");
    writeFileSync(bodyFile, d.body);
    const res = spawnSync(process.execPath,
      [fileURLToPath(new URL("../../scripts/redaction-check.mjs", import.meta.url)), "--file", bodyFile],
      { encoding: "utf8" });
    assert.equal(res.status, 0, `redaction screen flagged the compliance draft body:\n${res.stdout}${res.stderr}`);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("COMPLIANCE_TYPES names exactly the six emitComplianceCandidates types", () => {
  assert.deepEqual([...COMPLIANCE_TYPES].sort(),
    ["general-purpose-search", "inherited-model", "main-thread-browser", "missing-workload", "mod-inactive", "sensor-inactive"]);
});

// FIX A: the compliance-type constant is now load-bearing, not just documentation. Three
// invariants make drift a loud failure instead of four silent parallel edits.
test("complianceType guards against an unregistered compliance slug", () => {
  for (const t of COMPLIANCE_TYPES) assert.equal(complianceType(t), t, `${t} is registered and passes through`);
  assert.throws(() => complianceType("not-a-real-type"),
    /unregistered compliance type/, "an unregistered type must throw, not silently pass");
});

test("COMPLIANCE_TITLES keys are exactly COMPLIANCE_TYPES (no drift between title map and constant)", () => {
  assert.deepEqual(Object.keys(COMPLIANCE_TITLES).sort(), [...COMPLIANCE_TYPES].sort());
});

test("every type emitComplianceCandidates can emit is a registered COMPLIANCE_TYPE", () => {
  // A corpus that triggers all four C-rules at once: browser calls, an inherited dispatch, a
  // general-purpose dispatch, and a committing cycle with no workload.
  const record = { runId: "00000000000000a2", stages: [],
    dispatches: [
      { modelSource: "inherited", model: "claude-opus-5" },
      { agentType: "general-purpose", model: "claude-opus-5", modelSource: "explicit" },
    ],
    commits: [{ sha: "abc" }], triage: { requestKind: "bug" } };
  const turns = [{ isSidechain: false, toolName: "computer" }];
  const types = emitComplianceCandidates(turns, record).map((c) => c.type);
  assert.ok(types.length > 0, "expected the fixture to trigger at least one compliance candidate");
  for (const t of types) assert.ok(COMPLIANCE_TYPES.includes(t), `emitted type "${t}" is outside COMPLIANCE_TYPES`);
});

test("parseDraftedMarkers recognizes a [compliance:…] title as well as [culprit:…]", () => {
  const rows = parseDraftedMarkers("Drafted: [compliance:inherited-model] some title\nDrafted: [culprit:x] y");
  assert.deepEqual(rows.map((r) => r.slug), ["inherited-model", "x"]);
});

test("emitComplianceCandidates: inherited-model carries an inheritedByModel breakdown", () => {
  const record = { runId: "00000000000000a1", stages: [], dispatches: [
    { modelSource: "inherited", model: "claude-opus-5" },
    { modelSource: "inherited", model: "claude-opus-5" },
    { modelSource: "explicit", model: "claude-sonnet-5" },
  ] };
  const c = emitComplianceCandidates([], record).find((c) => c.type === "inherited-model");
  assert.deepEqual(c.inheritedByModel, { "claude-opus-5": 2 });
  assert.equal(c.inherited, 2);
  assert.equal(c.total, 3);
});

test("complianceCandidatesOf: inherited-model aggregates model counts and corpus spend", () => {
  const summaries = [
    { id: "s1", pluginVersion: "0.17.3", costByModel: { "claude-opus-5": 10, "claude-sonnet-5": 4 },
      complianceCandidates: [{ type: "inherited-model", inherited: 2, total: 3, inheritedByModel: { "claude-opus-5": 2 }, sessions_sampled: 1 }] },
    { id: "s2", pluginVersion: "0.17.3", costByModel: { "claude-opus-5": 6 },
      complianceCandidates: [{ type: "inherited-model", inherited: 1, total: 1, inheritedByModel: { "claude-opus-5": 1 }, sessions_sampled: 1 }] },
  ];
  const c = complianceCandidatesOf(summaries).find((c) => c.type === "inherited-model");
  assert.deepEqual(c.inheritedByModel, { "claude-opus-5": 3 });
  assert.equal(c.inheritedModelSpend["claude-opus-5"], 16); // 10 + 6; sonnet excluded (never inherited)
  assert.ok(!("claude-sonnet-5" in c.inheritedModelSpend));
});

test("formatComplianceCandidate: inherited-model shows the model exposure as labelled context", () => {
  const line = formatComplianceCandidate({ type: "inherited-model", inherited: 3, total: 5,
    sessions_sampled: 2, inheritedByModel: { "claude-opus-5": 3 }, inheritedModelSpend: { "claude-opus-5": 16 } });
  assert.match(line, /inherited=3\/5 sessions=2/);
  assert.match(line, /ran on: claude-opus-5 ×3 \(\$16\.00\)/);
  assert.match(line, /not attributed to inheritance/);
});

test("renderReport: a committing-cycle-with-no-workload surfaces an up-front COLLECTION GAP", () => {
  const text = renderReport([
    { pluginVersion: "0.17.3", costByStage: {}, medianDepth: 10,
      complianceCandidates: [{ type: "missing-workload", commits: 1, requestKind: "bug", sessions_sampled: 1 }] },
  ], { repo: "x", today: "2026-09-02", scope: "all" });
  // The warning appears before the "## At a glance" section (i.e. up front, not only under Compliance).
  const gapAt = text.indexOf("COLLECTION GAP");
  const glanceAt = text.indexOf("## At a glance");
  assert.ok(gapAt !== -1, "expected an up-front COLLECTION GAP warning");
  assert.ok(gapAt < glanceAt, "the gap warning must render before the cost tables");
  assert.match(text, /predating the commit-sensor hook/); // honesty note: historical nulls are expected
});

// FIX D (spec §219 read-side): regression guard over already-correct behavior — the up-front warning
// is ABSENT when no committing-no-workload gap exists (here: only a pre-hook null-band-style cycle
// with no missing-workload candidate). It must appear only for a real gap, never on a clean corpus.
test("renderReport: no COLLECTION GAP warning when the corpus carries no missing-workload candidate", () => {
  const text = renderReport([
    { pluginVersion: "0.11.0", costByStage: {}, medianDepth: 10, complianceCandidates: [] },
  ], { repo: "x", today: "2026-09-02", scope: "all" });
  assert.doesNotMatch(text, /COLLECTION GAP/, "a corpus with no committing-no-workload gap must not raise the warning");
});

const near = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${expected}, got ${actual}`);

test("costUSD: cache reads are priced per model, not at a flat 0.1x input", () => {
  const read = { cache_read_input_tokens: 1_000_000 };
  near(costUSD(read, "claude-opus-5-5"), 0.2);   // listed $0.20/M — a flat 0.1x would say $0.40
  near(costUSD(read, "claude-sonnet-5-5"), 0.1); // listed — a flat 0.1x of $2 would say $0.20
  near(costUSD(read, "claude-fable-5-2"), 0.2);  // listed — a flat 0.1x would say $0.80
  near(costUSD(read, "claude-fable-5-1"), 0.25); // listed — a flat 0.1x would say $1.00
  near(costUSD(read, "claude-fable-5"), 1.0);    // unlisted, assumed 0.1x input
  near(costUSD(read, "claude-opus-5"), 0.5);     // unlisted, unchanged
});

test("costUSD: Opus 5.5 and Sonnet 5.5 price input and output at their listed rates", () => {
  near(costUSD({ input_tokens: 1_000_000, output_tokens: 1_000_000 }, "claude-opus-5-5"), 24);
  near(costUSD({ input_tokens: 1_000_000, output_tokens: 1_000_000 }, "claude-sonnet-5-5"), 12);
});

test("provisionalCostUSD: a newer unpriced model prices at its family's newest row and names the basis", () => {
  const got = provisionalCostUSD({ input_tokens: 1_000_000 }, "claude-opus-5-6");
  assert.equal(got.basedOn, "claude-opus-5-5");
  near(got.dollars, 4);
});

test("provisionalCostUSD: exact ids, older models and families with no price return null", () => {
  assert.equal(provisionalCostUSD({ input_tokens: 1 }, "claude-opus-5-5"), null);
  assert.equal(provisionalCostUSD({ input_tokens: 1 }, "claude-sonnet-4-6"), null);
  assert.equal(provisionalCostUSD({ input_tokens: 1 }, "claude-mythos-9"), null);
});

test("summarizeSession: provisional dollars are tallied on their own and enter no measured figure", () => {
  const u = { input_tokens: 1_000_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 };
  const recs = [
    turn({ message: { model: "claude-opus-5", usage: u } }),    // measured: $5
    turn({ message: { model: "claude-opus-5-6", usage: u } }),  // provisional: priced as Opus 5.5, $4
    turn({ message: { model: "claude-mythos-9", usage: u } }),  // no family: excluded
  ];
  const s = summarizeSession("sess-abcdef123456", recs);
  near(s.costUSD, 5);
  assert.deepEqual(Object.keys(s.costByModel), ["claude-opus-5"]);
  near(Object.values(s.costByStage).reduce((n, d) => n + d, 0), 5);  // the measured turn alone, not $9
  assert.equal(s.provisional["claude-opus-5-6"].requests, 1);
  assert.equal(s.provisional["claude-opus-5-6"].basedOn, "claude-opus-5-5");
  near(s.provisional["claude-opus-5-6"].dollars, 4);
  assert.equal(s.unpriced["claude-mythos-9"], 1);
  assert.equal(s.unpriced["claude-opus-5-6"], undefined, "a provisionally priced model is not also unpriced");
  assert.deepStrictEqual(s.cacheBand, costBand([recs[0]]), "the TTL band covers measured turns only");
  assert.equal(excludedRequestsOf(s), 2);
});

test("summarizeSession: a session with only measured models has an empty provisional map", () => {
  const u = { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10 };
  const s = summarizeSession("sess-abcdef123457", [turn({ message: { model: "claude-opus-5", usage: u } })]);
  assert.deepEqual(s.provisional, {});
  assert.equal(excludedRequestsOf(s), 0);
});

test("excludedRequestsOf: sums unpriced and provisional requests, and tolerates a summary with neither", () => {
  assert.equal(excludedRequestsOf({ unpriced: { a: 3, b: 2 }, provisional: { c: { requests: 4, dollars: 1, basedOn: "x" } } }), 9);
  assert.equal(excludedRequestsOf({}), 0);
});

test("resolveDepth: a newer unpriced model measures against its family's window and says so", () => {
  const { root, cwd } = depthFixture("sess-5566", [turnWithUsage("claude-opus-5-6", usage(100, 200, 300, 5))]);
  const r = resolveDepth({ CLAUDE_CODE_SESSION_ID: "sess-5566", CLAUDE_DOCTOR_PROJECTS: root }, cwd);
  assert.equal(r.window, 1_000_000);
  assert.equal(r.windowProvisionalAs, "claude-opus-5-5");
});

test("resolveDepth: an exact model carries no provisional marker", () => {
  const { root, cwd } = depthFixture("sess-5567", [turnWithUsage("claude-opus-5", usage(1, 2, 3, 4))]);
  const r = resolveDepth({ CLAUDE_CODE_SESSION_ID: "sess-5567", CLAUDE_DOCTOR_PROJECTS: root }, cwd);
  assert.equal("windowProvisionalAs" in r, false);
});

test("resolveDepth: a model with no priced family is measured against an assumed window, labelled", () => {
  const { root, cwd } = depthFixture("sess-5568", [turnWithUsage("claude-mythos-9", usage(1, 2, 3, 4))]);
  const r = resolveDepth({ CLAUDE_CODE_SESSION_ID: "sess-5568", CLAUDE_DOCTOR_PROJECTS: root }, cwd);
  assert.equal(r.window, 1_000_000);
  assert.equal(r.windowAssumed, true);
});

test("resolveDepth: the last usage record wins and a torn trailing line is skipped", () => {
  const { root, cwd, slug } = depthFixture("sess-5570", [
    turnWithUsage("claude-opus-5", usage(10, 20, 30, 5)),
    turnWithUsage("claude-opus-5", usage(100, 200, 300, 5)),
    { type: "user", message: { content: "a later line that carries no usage" } },
  ]);
  // A transcript is appended live, so its last line may be cut mid-record. This one contains "usage",
  // so it passes the cheap substring filter and reaches the parser, which must skip it.
  appendFileSync(
    join(slug, "sess-5570.jsonl"),
    '{"type":"assistant","message":{"model":"claude-opus-5","usage":{"input_tokens":9999',
  );
  try {
    const r = resolveDepth({ CLAUDE_CODE_SESSION_ID: "sess-5570", CLAUDE_DOCTOR_PROJECTS: root }, cwd);
    assert.equal(r.depth, 600, "the last complete usage record (100+200+300) must win");
    assert.equal(r.model, "claude-opus-5");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("cli: --depth names the family a provisional window was assumed from", () => {
  const { root, cwd } = depthFixture("sess-5569", [turnWithUsage("claude-opus-5-6", usage(100, 200, 300, 5))]);
  const out = spawnSync(process.execPath, [SCRIPT, "--depth"], {
    cwd, encoding: "utf8", env: { ...process.env, CLAUDE_CODE_SESSION_ID: "sess-5569", CLAUDE_DOCTOR_PROJECTS: root, DEVCYCLE_RUNS_DIR: makeTempDir("doctor-depth-runs-") },
  });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /window assumed from claude-opus-5-5/);
});

const withExcluded = (over, unpriced) => ({
  costByStage: { execution: 10 }, medianDepth: 10, profile: "standard", ...over, unpriced,
});

test("excludedNote: a count becomes the reason, zero becomes null, one is singular", () => {
  assert.equal(excludedNote(0), null);
  assert.equal(excludedNote(1), "1 request on a model with no exact price excluded");
  assert.equal(excludedNote(36902), "36902 requests on a model with no exact price excluded");
});

test("versionCohorts: counts excluded requests per cohort", () => {
  const cohorts = versionCohorts([
    withExcluded({ pluginVersion: "0.22.0" }, { "claude-mythos-9": 3 }),
    withExcluded({ pluginVersion: "0.22.0" }, { "claude-mythos-9": 2 }),
    withExcluded({ pluginVersion: "0.21.0" }, {}),
  ]);
  assert.equal(cohorts.get("0.22.0").excluded, 5);
  assert.equal(cohorts.get("0.21.0").excluded, 0);
});

test("cohortTable: a cohort with excluded requests says so, and joins the no-version reason", () => {
  const rows = cohortTable([
    withExcluded({ pluginVersion: "0.22.0" }, { "claude-mythos-9": 4 }),
    withExcluded({ pluginVersion: "0.21.0" }, {}),
    withExcluded({ pluginVersion: "unknown" }, { "claude-mythos-9": 1 }),
  ]);
  const by = Object.fromEntries(rows.map((r) => [r.version, r.inferred]));
  assert.equal(by["0.22.0"], "4 requests on a model with no exact price excluded");
  assert.equal(by["0.21.0"], null);
  assert.equal(by.unknown, "no version detectable; 1 request on a model with no exact price excluded");
});

test("formatReport: the per-version line prints the cohort's inferred reason", () => {
  const text = formatReport([withExcluded({ pluginVersion: "0.22.0", id: "a1" }, { "claude-mythos-9": 4 })]);
  assert.match(text, /0\.22\.0 .*\(inferred: 4 requests on a model with no exact price excluded\)/);
});

test("emitCandidates: a version delta that spans a cohort with excluded requests is marked inferred", () => {
  const mk = (id, version, dollars, unpriced) => withExcluded(
    { id, pluginVersion: version, costByStage: { execution: dollars } }, unpriced);
  const marked = emitCandidates([
    mk("a", "0.21.0", 10, {}), mk("b", "0.22.0", 1, { "claude-mythos-9": 5 }),
  ]).find((c) => c.type === "version-improvement");
  assert.equal(marked.inferred, "5 requests on a model with no exact price excluded");
  assert.match(formatCandidate(marked), /\(inferred: 5 requests on a model with no exact price excluded\)/);
  const clean = emitCandidates([mk("a", "0.21.0", 10, {}), mk("b", "0.22.0", 1, {})])
    .find((c) => c.type === "version-improvement");
  assert.equal("inferred" in clean, false);
});

test("corpusDirectionOfTravel: a direction measured across excluded requests says so", () => {
  const run = (version, costUSD, excludedRequests) => ({
    profile: "standard", requestKind: "feature", workloadBand: "S", version, costUSD, excludedRequests,
  });
  const runs = [
    run("0.21.0", 10, 0), run("0.21.0", 10, 0), run("0.21.0", 10, 0),
    run("0.22.0", 1, 7), run("0.22.0", 1, 0), run("0.22.0", 1, 0),
  ];
  const got = corpusDirectionOfTravel(runs);
  assert.equal(got.direction, "down");
  assert.equal(got.inferred, "7 requests on a model with no exact price excluded");
  const clean = corpusDirectionOfTravel(runs.map((r) => ({ ...r, excludedRequests: 0 })));
  assert.equal("inferred" in clean, false);
});

test("runAggregates: a run carries the excluded requests of its sessions", () => {
  const [run] = runAggregates([
    { id: "a1", runId: "r1", pluginVersion: "0.22.0", profile: "standard", costUSD: 1, unpriced: { x: 2 }, provisional: { y: { requests: 3, dollars: 1, basedOn: "z" } } },
  ]);
  assert.equal(run.excludedRequests, 5);
});

test("versionProfileTable: a group with excluded requests is marked inferred", () => {
  const rows = versionProfileTable([
    withExcluded({ id: "a1", pluginVersion: "0.22.0", costUSD: 1 }, { "claude-mythos-9": 2 }),
    withExcluded({ id: "a2", pluginVersion: "0.21.0", costUSD: 1 }, {}),
  ]);
  const by = Object.fromEntries(rows.map((r) => [r.version, r.inferred]));
  assert.equal(by["0.22.0"], "2 requests on a model with no exact price excluded");
  assert.equal(by["0.21.0"], null);
});

test("stageByVersionTable: names the versions whose medians leave out excluded requests", () => {
  const t = stageByVersionTable([
    withExcluded({ id: "a1", pluginVersion: "0.21.0" }, {}),
    withExcluded({ id: "a2", pluginVersion: "0.22.0" }, { "claude-mythos-9": 3 }),
  ]);
  assert.deepEqual(t.excludedVersions, ["0.22.0"]);
});

// --- corpus streaming: output must equal the pre-change whole-corpus pass ---

const STREAM_SINCE = "2026-07-10T00:00:00.000Z";
const STREAM_UNTIL = "2026-07-20T00:00:00.000Z";

// sess-aaaa: devcycle, a main transcript plus a subagent transcript, plus one unpriced-model turn.
// sess-bbbb: devcycle, previous window only. sess-cccc: not devcycle. sess-dddd: devcycle, straddles
// the --since boundary. sess-eeee: devcycle, before both windows. Timestamps are fixed and --until is
// pinned, because an unpinned previous window is relative to Date.now().
function streamCorpusDir() {
  const dir = makeTempDir("doctor-stream-");
  const proj = join(dir, "-stream-project");
  mkdirSync(join(proj, "sess-aaaa", "subagents"), { recursive: true });
  const write = (rel, records) =>
    writeFileSync(join(proj, rel), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const t = (sessionId, timestamp, over = {}) => turn({ sessionId, timestamp, ...over });
  write("sess-aaaa.jsonl", [
    t("sess-aaaa", "2026-07-12T10:00:00.000Z", { attributionSkill: "devcycle:cycle" }),
    t("sess-aaaa", "2026-07-13T10:00:00.000Z"),
    t("sess-aaaa", "2026-07-13T11:00:00.000Z", {
      message: { model: "claude-mythos-9", usage: usage(10, 100, 1000, 20) },
    }),
  ]);
  write(join("sess-aaaa", "subagents", "agent-1.jsonl"), [
    t("sess-aaaa", "2026-07-12T10:30:00.000Z", { isSidechain: true }),
  ]);
  write("sess-bbbb.jsonl", [
    t("sess-bbbb", "2026-07-05T10:00:00.000Z", { attributionSkill: "devcycle:cycle" }),
    t("sess-bbbb", "2026-07-06T10:00:00.000Z"),
  ]);
  write("sess-cccc.jsonl", [t("sess-cccc", "2026-07-12T10:00:00.000Z", { attributionSkill: "graphify" })]);
  write("sess-dddd.jsonl", [
    t("sess-dddd", "2026-07-08T10:00:00.000Z", { attributionSkill: "devcycle:cycle" }),
    t("sess-dddd", "2026-07-15T10:00:00.000Z"),
  ]);
  write("sess-eeee.jsonl", [t("sess-eeee", "2026-06-01T10:00:00.000Z", { attributionSkill: "devcycle:cycle" })]);
  return dir;
}

// The pre-change algorithm, kept here as the oracle: buffer every record of the corpus per owning
// session, then summarize each window over that map.
function wholeCorpusReference(files, args) {
  const groups = new Map();
  for (const file of files) {
    const key = owningSession(file);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(...readRecords(file));
  }
  const window = (since, until) => {
    const out = [];
    for (const [key, records] of groups) {
      if (!args.all && !isDevcycleSession(records)) continue;
      const windowed = records.filter((r) => inWindow(r.timestamp, since, until));
      if (windowed.length === 0) continue;
      const sessionId = records.find((r) => r.sessionId)?.sessionId ?? key;
      out.push(summarizeSession(sessionId, windowed, new Map()));
    }
    return out;
  };
  let previousSessions = null;
  if (args.since) {
    const sinceMs = new Date(args.since).getTime();
    const span = new Date(args.until).getTime() - sinceMs;
    previousSessions = window(new Date(sinceMs - span).toISOString(), args.since);
  }
  return { sessions: window(args.since, args.until), previousSessions };
}

const streamIsolation = () => {
  const runsDir = makeTempDir("doctor-runs-");
  const outDir = makeTempDir("doctor-out-");
  const cwd = makeTempDir("doctor-cwd-");
  return {
    env: { DEVCYCLE_RUNS_DIR: runsDir, DEVCYCLE_DOCTOR_DIR: outDir },
    cwd,
    cleanup: () => {
      for (const dir of [runsDir, outDir, cwd]) rmSync(dir, { recursive: true, force: true });
    },
  };
};

test("groupFilesBySession keys a subagent transcript to its owning session and holds paths only", () => {
  const files = [
    join("/p", "-proj", "sess-a.jsonl"),
    join("/p", "-proj", "sess-a", "subagents", "agent-1.jsonl"),
    join("/p", "-proj", "sess-b.jsonl"),
  ];
  const groups = groupFilesBySession(files);
  assert.deepEqual([...groups.keys()], ["sess-a", "sess-b"]);
  assert.deepEqual(groups.get("sess-a"), [files[0], files[1]]);
  assert.deepEqual(groups.get("sess-b"), [files[2]]);
});

for (const [name, flags, expectedCurrent, expectPrevious] of [
  ["default", [], 4, false],
  ["--all", ["--all"], 5, false],
  ["--since", ["--since", STREAM_SINCE, "--until", STREAM_UNTIL], 2, true],
  ["--all --since", ["--all", "--since", STREAM_SINCE, "--until", STREAM_UNTIL], 3, true],
]) {
  test(`summarizeCorpus equals the whole-corpus pass: ${name}`, () => {
    const dir = streamCorpusDir();
    try {
      const args = parseArgs(["--dir", dir, ...flags]);
      const files = findTranscriptFiles(dir);
      const expected = wholeCorpusReference(files, args);
      // Vacuity guards: the fixture must actually exercise membership, the subagent merge and the
      // straddling session, or equality of two empty-ish results would prove nothing.
      assert.equal(expected.sessions.length, expectedCurrent);
      assert.equal(expected.previousSessions !== null, expectPrevious);
      if (expectPrevious) assert.equal(expected.previousSessions.length, 2);
      assert.deepEqual(summarizeCorpus(files, args, new Map()), expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const [name, flags, expectedSessions] of [
  ["default", [], 4],
  ["--all", ["--all"], 5],
  ["--since", ["--since", STREAM_SINCE, "--until", STREAM_UNTIL], 2],
]) {
  test(`cli --json: per-session output equals the whole-corpus reference's report sessions: ${name}`, () => {
    const dir = streamCorpusDir();
    const { env, cwd, cleanup } = streamIsolation();
    try {
      const res = run(["--dir", dir, "--json", ...flags], env, cwd);
      assert.equal(res.status, 0, res.stderr);
      const byId = (list) => [...list].sort((a, b) => a.id.localeCompare(b.id));
      const args = parseArgs(["--dir", dir, ...flags]);
      const expected = buildJsonReport(wholeCorpusReference(findTranscriptFiles(dir), args).sessions).sessions;
      assert.equal(expected.length, expectedSessions);
      assert.deepEqual(byId(JSON.parse(res.stdout).sessions), byId(JSON.parse(JSON.stringify(expected))));
    } finally {
      rmSync(dir, { recursive: true, force: true });
      cleanup();
    }
  });
}

test("cli --issue-body unpriced-model: the draft equals the one built from the whole-corpus reference", () => {
  const dir = streamCorpusDir();
  const { env, cwd, cleanup } = streamIsolation();
  try {
    const res = run(["--dir", dir, "--issue-body", UNPRICED_MODEL_SLUG], env, cwd);
    assert.equal(res.status, 0, res.stderr);
    const args = parseArgs(["--dir", dir]);
    const reference = wholeCorpusReference(findTranscriptFiles(dir), args);
    const draft = unpricedModelIssueBody(reference.sessions, repoShape(cwd));
    assert.equal(res.stdout, issueDraftLines(draft).join("\n") + "\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});

// --- the regression itself: a corpus larger than the heap, each session small ---

// 250 sessions x 130 turns x ~1 KB of content is about 40 MB on disk. Calibrated while planning:
// the whole-corpus pass aborted on it at every cap from 16 to 40 MB with --since.
function writeHeapCorpus(dir, { sessions = 250, turnsPerSession = 130, padBytes = 1000 } = {}) {
  const proj = join(dir, "-heap-project");
  mkdirSync(proj, { recursive: true });
  const pad = "x".repeat(padBytes);
  for (let s = 0; s < sessions; s += 1) {
    const sessionId = `sess-${String(s).padStart(12, "0")}`;
    const lines = [];
    for (let i = 0; i < turnsPerSession; i += 1) {
      lines.push(JSON.stringify(turn({
        sessionId,
        timestamp: `2026-07-20T10:${String(i % 60).padStart(2, "0")}:00.000Z`,
        attributionSkill: i === 0 ? "devcycle:cycle" : undefined,
        message: { model: "claude-opus-5", usage: usage(10, 100, 1000, 20), content: [{ type: "text", text: pad }] },
      })));
    }
    writeFileSync(join(proj, `${sessionId}.jsonl`), lines.join("\n") + "\n");
  }
}

const HEAP_CAP_MB = 24;

test("doctor completes at a small heap over a corpus larger than the heap", () => {
  const dir = makeTempDir("doctor-heap-");
  const { env, cwd, cleanup } = streamIsolation();
  try {
    writeHeapCorpus(dir);
    const res = spawnSync(
      process.execPath,
      [`--max-old-space-size=${HEAP_CAP_MB}`, SCRIPT, "--dir", dir, "--since", "2026-07-01", "--json"],
      // Stdout is ignored: a --json run over this corpus is far past spawnSync's default 1 MB buffer.
      { cwd, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8",
        env: { ...process.env, CLAUDE_CODE_SESSION_ID: "", PATH: "", ...env } },
    );
    // An out-of-memory abort is { status: null, signal: "SIGABRT" } under spawnSync, not 134.
    assert.equal(res.signal, null, `aborted by ${res.signal} at a ${HEAP_CAP_MB} MB heap`);
    assert.equal(res.status, 0, res.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});

// --- the overview, end to end through the CLI (#302) ---

// Two plugin versions of three settled sessions each, one session whose version and stage cannot be
// read, and one session written a minute ago, which is still in flight. A turn that reads a
// playbook under .../devcycle/devcycle/<version>/ carries both signals at once: the stage
// (the playbook's) and the plugin version (the path's).
function overviewCorpusDir({ unpricedInNewest = false } = {}) {
  const dir = makeTempDir("doctor-overview-");
  const proj = join(dir, "-overview-project");
  mkdirSync(proj, { recursive: true });
  const read = (version) => ({
    type: "tool_use", name: "Read",
    input: { file_path: `/h/.claude/plugins/cache/devcycle/devcycle/${version}/playbooks/executing-waves.md` },
  });
  const session = (id, version, day, model = "claude-opus-5") => {
    const lines = [
      turn({ sessionId: id, timestamp: day, attributionSkill: "devcycle:cycle",
        message: { model, usage: usage(10, 100, 1000, 20), content: version ? [read(version)] : [] } }),
      turn({ sessionId: id, timestamp: day.replace("T10", "T11"), message: { model, usage: usage(10, 100, 1000, 20) } }),
    ];
    writeFileSync(join(proj, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  };
  ["a", "b", "c"].forEach((x, i) => session(`sess-old-${x}`, "0.1.0", `2026-07-0${i + 1}T10:00:00.000Z`));
  ["a", "b", "c"].forEach((x, i) => session(`sess-new-${x}`, "0.2.0", `2026-07-1${i + 1}T10:00:00.000Z`));
  session("sess-nover", null, "2026-07-20T10:00:00.000Z");
  session("sess-live", "0.2.0", new Date(Date.now() - 60_000).toISOString().replace(/\.\d+Z$/, ".000Z"));
  if (unpricedInNewest) session("sess-unpriced", "0.2.0", "2026-07-14T10:00:00.000Z", "claude-mythos-9");
  return dir;
}

const overviewRun = (flags, options) => {
  const dir = overviewCorpusDir(options);
  const { env, cwd, cleanup } = streamIsolation();
  const res = run(["--dir", dir, ...flags], env, cwd);
  rmSync(dir, { recursive: true, force: true });
  cleanup();
  return res;
};

const headingsInOrder = (stdout) =>
  ["## Highlights", "## Overview", "## Trend summary", "## Workload (observed)"].map((h) => stdout.indexOf(h));

// The Overview's own text, from its heading to the next section's. The full report's appendix
// repeats the same figures in its own tables, so an assertion read off the whole output can be
// satisfied by an appendix row while the Overview prints something else.
const overviewOf = (stdout) => {
  const start = stdout.indexOf("## Overview\n");
  assert.ok(start !== -1, "no ## Overview heading in the output");
  const next = stdout.indexOf("\n## ", start);
  const section = stdout.slice(start, next === -1 ? undefined : next);
  assert.ok(section.includes("| Version |"), `the Overview section is empty: ${section}`);
  return section;
};

for (const [name, flags] of [
  ["a default run", []],
  ["a windowed run", ["--since", "2026-07-01"]],
  ["a run over every transcript", ["--all"]],
]) {
  test(`cli: ${name} prints the Overview and the Trend summary between Highlights and Workload`, () => {
    const res = overviewRun(flags);
    assert.equal(res.status, 0, res.stderr);
    const at = headingsInOrder(res.stdout);
    assert.ok(at.every((p) => p !== -1), `a heading is missing: ${at}`);
    assert.deepEqual(at, [...at].sort((a, b) => a - b), "the headings are out of order");
    // Three sessions meet the cohort minimum, so the Sessions cell is the bare count.
    assert.match(overviewOf(res.stdout), /^\| 0\.1\.0 \| 3 \| /m);
    assert.match(res.stdout, /^- Trust: /m);
  });
}

test("cli: the Overview marks a Sessions cell below the cohort minimum and leaves one at it bare", () => {
  // From 2026-07-02 the window drops one 0.1.0 session: 0.1.0 has two sessions, 0.2.0 three.
  const flags = ["--since", "2026-07-02"];
  const { overview } = JSON.parse(overviewRun([...flags, "--json"]).stdout);
  const sessionsOf = (version) => overview.versions.rows.find((r) => r.version === version)?.sessions;
  const { minCohort } = overview.bands;
  // Vacuity guard: the two rows have to straddle the minimum, or neither side of it is tested.
  assert.equal(sessionsOf("0.1.0"), minCohort - 1);
  assert.equal(sessionsOf("0.2.0"), minCohort);
  const res = overviewRun(flags);
  assert.equal(res.status, 0, res.stderr);
  const section = overviewOf(res.stdout);
  assert.match(section, new RegExp(`^\\| 0\\.1\\.0 \\| ${minCohort - 1} \\(low n\\) \\| `, "m"));
  assert.match(section, new RegExp(`^\\| 0\\.2\\.0 \\| ${minCohort} \\| `, "m"));
});

test("cli: a run with no findings still prints the Overview and the Trend summary", () => {
  const flags = ["--since", "2026-07-01"];
  const json = JSON.parse(overviewRun([...flags, "--json"]).stdout);
  // Vacuity guard: the fixture has to be a zero-findings corpus, or this test is the default run again.
  assert.equal(json.candidates.length, 0, `the fixture raised candidates: ${JSON.stringify(json.candidates)}`);
  const res = overviewRun(flags);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(headingsInOrder(res.stdout).every((p) => p !== -1));
});

test("cli: --depth and --drift print neither the Overview nor the Trend summary", () => {
  const cwd = makeTempDir("doctor-cwd-");
  writeFileSync(join(cwd, "CLAUDE.md"), "profile: standard\n", "utf8");
  try {
    const drift = run(["--drift", join(cwd, "CLAUDE.md")], { CLAUDE_PLUGIN_ROOT: "" }, cwd);
    assert.equal(drift.status, 0, drift.stderr);
    assert.doesNotMatch(drift.stdout, /## Overview|## Trend summary/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  const { root, cwd: depthCwd } = depthFixture("sess-7777", [turnWithUsage("claude-opus-5", usage(0, 0, 152_340, 10))]);
  try {
    const res = run(["--depth"], { CLAUDE_CODE_SESSION_ID: "sess-7777", CLAUDE_DOCTOR_PROJECTS: root, DEVCYCLE_RUNS_DIR: makeTempDir("doctor-depth-runs-") }, depthCwd);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^depth: 152340 tokens/);
    assert.doesNotMatch(res.stdout, /## Overview|## Trend summary/);
  } finally {
    for (const d of [root, depthCwd]) rmSync(d, { recursive: true, force: true });
  }
});

// The top-level keys of --json before the overview was added (commit 66dbb21's main() and
// buildJsonReport).
const PRE_OVERVIEW_JSON_KEYS = [
  "window", "totals", "pricesAsOf", "sessions", "candidates", "version_cohorts", "review_depth_cohorts",
  "review_depth_mismatches", "direction_of_travel", "inFlight", "cost_band", "version_profile_cohorts", "stage_by_version", "stage_window",
  "culprits", "wins", "outer_loop", "verification", "compiled_knowledge", "cycles", "revert_skipped",
];

test("cli --json: the overview comes first, every earlier key survives, it reconciles with the totals, and carries the blocks the markdown run prints", () => {
  const dir = overviewCorpusDir({ unpricedInNewest: true });
  const { env, cwd, cleanup } = streamIsolation();
  try {
    const json = run(["--dir", dir, "--json"], env, cwd);
    const markdown = run(["--dir", dir], env, cwd);
    assert.equal(json.status, 0, json.stderr);
    const out = JSON.parse(json.stdout);
    assert.equal(Object.keys(out)[0], "overview");
    // Every top-level key --json carried before the overview existed is still there, and the
    // overview is the only key added: window and totals come from main(), the rest from
    // buildJsonReport, so a test of buildJsonReport alone cannot see the first two go missing.
    assert.deepEqual(Object.keys(out).sort(), ["overview", ...PRE_OVERVIEW_JSON_KEYS].sort());
    // The two rows that changed shape: every version_cohorts row counts the requests it left
    // out, and a Δ withheld for unpriced requests says so in version_profile_cohorts too.
    assert.ok(out.version_cohorts.length > 0, "no version_cohorts rows to check");
    for (const row of out.version_cohorts) assert.equal(typeof row.excluded, "number", `${row.version} has no excluded count`);
    assert.ok(out.version_cohorts.find((r) => r.version === "0.2.0").excluded > 0);
    const newestProfileRow = out.version_profile_cohorts.find((r) => r.version === "0.2.0");
    assert.ok(newestProfileRow, "no version_profile_cohorts row for 0.2.0");
    assert.equal(newestProfileRow.delta.reason, "unpriced");
    const { reconciliation } = out.overview;
    assert.equal(reconciliation.inFlightSessions, 1);
    assert.ok(Math.abs(reconciliation.settledTotal + reconciliation.inFlightDollars - out.totals.costUSD) < 1e-3,
      `${reconciliation.settledTotal} + ${reconciliation.inFlightDollars} != ${out.totals.costUSD}`);
    // The unpriced session sits in the newest version: flagged, and its delta withheld.
    const newest = out.overview.versions.rows.find((r) => r.version === "0.2.0");
    assert.equal(newest.unpriced, true);
    assert.equal(newest.delta.reason, "unpriced");
    assert.ok(markdown.stdout.includes(out.overview.markdown.overview));
    assert.ok(markdown.stdout.includes(out.overview.markdown.trendSummary));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});

test("cli: an in-flight forward-filled session is in neither the Overview's inferred-stage share nor its direction line", () => {
  const dir = overviewCorpusDir();
  const { env, cwd, cleanup } = streamIsolation();
  try {
    // One run per session, all in one matched cohort and none with a stage window, so every
    // session stays forward-filled. Settled, 0.1.0 has three runs and 0.2.0 two: no direction.
    // The in-flight session is 0.2.0's third run, the one that would make a direction readable.
    const repo = join(env.DEVCYCLE_RUNS_DIR, "overview-repo");
    mkdirSync(repo);
    [
      ["sess-old-a", "0.1.0"], ["sess-old-b", "0.1.0"], ["sess-old-c", "0.1.0"],
      ["sess-new-a", "0.2.0"], ["sess-new-b", "0.2.0"], ["sess-live", "0.2.0"],
    ].forEach(([sessionId, pluginVersion], i) => {
      const runId = String(i + 1).padStart(16, "0");
      writeFileSync(join(repo, `${runId}.jsonl`), [
        { kind: "run", runId, schemaVersion: 1, pluginVersion, profile: "standard", knobs: {} },
        { kind: "session", runId, sessionHash: createHash("sha256").update(sessionId).digest("hex") },
        { kind: "workload", runId, requestKind: "feature", insertions: 120, deletions: 30 },
      ].map((o) => JSON.stringify(o)).join("\n") + "\n");
    });
    const json = run(["--dir", dir, "--json"], env, cwd);
    const markdown = run(["--dir", dir], env, cwd);
    assert.equal(json.status, 0, json.stderr);
    assert.equal(markdown.status, 0, markdown.stderr);
    const out = JSON.parse(json.stdout);

    // Vacuity guards: the in-flight session is forward-filled, has spend, and is a run that
    // would turn the direction from undetermined into a reading if it were counted.
    const live = out.sessions.filter((s) => s.inFlight);
    assert.equal(live.length, 1);
    assert.equal(live[0].attribution.source, "forward-filled");
    assert.ok(live[0].runId && live[0].workload, "the in-flight session is not a run");
    const { settledTotal, inFlightDollars } = out.overview.reconciliation;
    assert.ok(inFlightDollars > 0, "the in-flight session has no spend to leak");
    assert.notEqual(corpusDirectionOfTravel(runAggregates(out.sessions)).direction, "insufficient-data");
    assert.ok(out.sessions.filter((s) => !s.inFlight).every((s) => s.attribution.source === "forward-filled"),
      "a settled session has a recorded stage, so the inferred share is not the whole settled spend");

    const section = overviewOf(markdown.stdout);
    assert.match(section, /^Direction of travel: undetermined \(/m);
    assert.ok(section.includes(`- Inferred or unknown stage: ${usd(settledTotal)} (100.0% of settled spend)`),
      `the inferred share counts more than the settled spend: ${section}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});

// Four versions, each placed so one of the report's bands decides what the Overview prints: 0.1.0
// and 0.2.0 at 14 turns a session and 0.3.0 at 15 climb 7.1% (past the 5% flat band, inside a 10%
// one), and 0.4.0 has two sessions (under a cohort minimum and trend gate of 3, at a gate of 2).
// Every turn is the same priced playbook read, so a session's cost is its turn count times one turn.
function bandsCorpusDir() {
  const dir = makeTempDir("doctor-overview-bands-");
  const proj = join(dir, "-overview-project");
  mkdirSync(proj, { recursive: true });
  const playbook = (version) => ({ file_path: `/h/.claude/plugins/cache/devcycle/devcycle/${version}/playbooks/executing-waves.md` });
  [["0.1.0", 3, 14], ["0.2.0", 3, 14], ["0.3.0", 3, 15], ["0.4.0", 2, 15]].forEach(([version, sessions, turns], v) => {
    for (let s = 0; s < sessions; s++) {
      const sessionId = `sess-${version}-${s}`;
      const lines = Array.from({ length: turns }, (_, t) => toolTurn("Read", playbook(version), {
        sessionId, attributionSkill: "devcycle:cycle",
        timestamp: `2026-07-${String(v * 5 + s + 1).padStart(2, "0")}T10:${String(t).padStart(2, "0")}:00.000Z`,
      }));
      writeFileSync(join(proj, `${sessionId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    }
  });
  return dir;
}

test("cli: the Overview's low-n marks and rising note follow the report's own bands", () => {
  const dir = bandsCorpusDir();
  const { env, cwd, cleanup } = streamIsolation();
  try {
    const json = run(["--dir", dir, "--json"], env, cwd);
    const markdown = run(["--dir", dir], env, cwd);
    assert.equal(json.status, 0, json.stderr);
    assert.equal(markdown.status, 0, markdown.stderr);
    const out = JSON.parse(json.stdout);

    // Vacuity guards: the report's own trend calls the stage up, its climb over the reliable cells sits
    // between a 5% and a 10% band, and 0.4.0 is two sessions with a two-session stage cell.
    const execution = out.stage_by_version.rows.find((r) => r.stage === "execution");
    assert.ok(execution, `no execution stage: ${JSON.stringify(out.stage_by_version.rows)}`);
    assert.equal(execution.trend, "up");
    const climb = ((execution.byVersion["0.3.0"].median - execution.byVersion["0.1.0"].median) /
      execution.byVersion["0.1.0"].median) * 100;
    assert.ok(climb > 5 && climb <= 10, `the climb is ${climb}%`);
    assert.equal(execution.byVersion["0.4.0"].n, 2);
    assert.equal(out.version_cohorts.find((c) => c.version === "0.4.0").sessions, 2);

    const section = overviewOf(markdown.stdout);
    assert.match(section, /^\| 0\.4\.0 \| 2 \(low n\) \| /m);
    assert.match(section, /^\| execution \| \$[\d.]+ \| [\d.]+% \| up \|$/m);
    assert.match(section, /^- execution: .*0\.3\.0 \$[\d.]+ \(n=3\) · 0\.4\.0 \$[\d.]+ \(n=2, low n\)$/m);
    assert.match(section, /^- Steadily rising: execution$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});

// A driven session as the driver leaves it: started by `claude -p` (entrypoint sdk-cli), every
// record stamped with the skill it runs, a subagent transcript beside it, and a run record whose
// window holds the workload sensor's line but no stage line yet, so attribution forward-fills.
const DRIVEN_SESSION = "sess-driven00001";
function drivenCorpusDir(runsDir) {
  const dir = makeTempDir("doctor-driven-");
  const proj = join(dir, "-driven-project");
  mkdirSync(join(proj, DRIVEN_SESSION, "subagents"), { recursive: true });
  const at = (minute) => `2026-10-20T10:${String(minute).padStart(2, "0")}:00.000Z`;
  const driven = (minute, over = {}) => turn({
    sessionId: DRIVEN_SESSION, entrypoint: "sdk-cli", attributionSkill: "devcycle:continue",
    attributionPlugin: "devcycle", timestamp: at(minute), ...over,
  });
  const readPlaybook = {
    model: "claude-opus-5", usage: usage(10, 100, 1000, 20),
    content: [{ type: "tool_use", name: "Read", input: { file_path: "/h/.claude/plugins/cache/devcycle/devcycle/0.27.0/playbooks/executing-waves.md" } }],
  };
  const main = [
    { type: "user", sessionId: DRIVEN_SESSION, entrypoint: "sdk-cli", timestamp: at(0),
      message: { role: "user", content: "<command-message>devcycle:continue</command-message>\n<command-name>/devcycle:continue</command-name>\n<command-args>--drive .devcycle/state.md</command-args>" } },
    driven(1),
    driven(2, { message: readPlaybook }),
    ...[3, 4, 5, 6].map((m) => driven(m)),
  ];
  const sub = [7, 8].map((m) => driven(m, { isSidechain: true, agentId: "agent-impl1" }));
  const jsonl = (objects) => objects.map((o) => JSON.stringify(o)).join("\n") + "\n";
  writeFileSync(join(proj, `${DRIVEN_SESSION}.jsonl`), jsonl(main));
  writeFileSync(join(proj, DRIVEN_SESSION, "subagents", "agent-impl1.jsonl"), jsonl(sub));
  const runId = "0123456789abcdef";
  mkdirSync(join(runsDir, "repo"), { recursive: true });
  writeFileSync(join(runsDir, "repo", `${runId}.jsonl`), jsonl([
    { kind: "run", runId, schemaVersion: 1, pluginVersion: "0.27.0", profile: "standard", knobs: {} },
    { kind: "session", runId, sessionHash: createHash("sha256").update(DRIVEN_SESSION).digest("hex") },
    { kind: "workload", runId, requestKind: "feature", insertions: 40, deletions: 4, plannedTaskCount: 2, waveCount: 1 },
  ]));
  return dir;
}

test("cli: a driven session is counted, its execution main turns per task included", () => {
  const { env, cwd, cleanup } = streamIsolation();
  const dir = drivenCorpusDir(env.DEVCYCLE_RUNS_DIR);
  try {
    const json = run(["--dir", dir, "--json"], env, cwd);
    const markdown = run(["--dir", dir], env, cwd);
    assert.equal(json.status, 0, json.stderr);
    assert.equal(markdown.status, 0, markdown.stderr);
    const out = JSON.parse(json.stdout);
    assert.equal(out.sessions.length, 1, "the driven session was filtered out of the corpus");
    assert.deepEqual(out.sessions[0].turnsByStage, {
      "resumed (stage unknown)": { main: 1, subagent: 2 },
      execution: { main: 5, subagent: 0 },
    });
    const row = out.version_profile_cohorts.find((r) => r.version === "0.27.0" && r.profile === "standard");
    assert.ok(row, `no 0.27.0 standard row: ${JSON.stringify(out.version_profile_cohorts)}`);
    assert.equal(row.turnsPerTask, 4);
    assert.equal(row.execMainTurnsPerTask, 2.5);
    assert.match(markdown.stdout, /^\| 0\.27\.0 \| standard \| [^\n]*\| 4\.0 \| 2\.5 \| /m);
    assert.match(markdown.stdout, /^\| execution \| \$[\d.]+ \| 5\/0 \| /m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});

const governedTrace = (agentId, over = {}) => ({ kind: "agent-trace", stage: "execution", agentId,
  agentType: "devcycle:implementer", requestedModel: null, resolvedModel: "claude-opus-5-5", fork: false, ...over });

test("observedInheritance: counts governed subagents spawned with no model override, once per agentId", () => {
  const r = observedInheritance([
    governedTrace("a1"), governedTrace("a1"), // a continued subagent writes a second row under its id
    governedTrace("a2", { requestedModel: "claude-sonnet-5-5", resolvedModel: "claude-sonnet-5-5" }),
    governedTrace("a3", { agentType: "devcycle:task-reviewer" }),
  ]);
  assert.deepEqual(r, { inherited: 2, total: 3, byModel: { "claude-opus-5-5": 2 }, selfReportDisagrees: 0 });
});

test("observedInheritance: forks, null and 'fork' agent types, spec-reviewer and built-in types are not governed", () => {
  assert.equal(observedInheritance([
    governedTrace("f1", { fork: true }),
    governedTrace("n1", { agentType: null }),
    governedTrace("n2", { agentType: "fork" }),
    governedTrace("s1", { agentType: "devcycle:spec-reviewer" }),
    governedTrace("b1", { agentType: "Explore" }),
    governedTrace("b2", { agentType: "general-purpose" }),
  ]), null);
  assert.deepEqual([...KNOB_GOVERNED_AGENTS].sort(),
    ["devcycle:implementer", "devcycle:on-device-driver", "devcycle:red-team-reviewer", "devcycle:task-reviewer"]);
});

test("observedInheritance: devcycle:red-team-reviewer is a governed agent (branchReviewModel)", () => {
  const r = observedInheritance([governedTrace("r1", { agentType: "devcycle:red-team-reviewer" })]);
  assert.deepEqual(r, { inherited: 1, total: 1, byModel: { "claude-opus-5-5": 1 }, selfReportDisagrees: 0 });
});

test("observedInheritance: a dispatch row whose modelSource disagrees with the trace it joins by agentId is counted", () => {
  const traces = [governedTrace("a1"), governedTrace("a2", { requestedModel: "claude-sonnet-5-5" })];
  const r = observedInheritance(traces, [
    { agentId: "a1", modelSource: "explicit" },  // the trace says no override: disagrees
    { agentId: "a2", modelSource: "explicit" },  // agrees
    { agentId: "zz", modelSource: "inherited" }, // joins no trace
    { modelSource: "inherited" },                // no agentId to join on
  ]);
  assert.equal(r.selfReportDisagrees, 1);
});

test("emitComplianceCandidates: a window with governed traces reports the observed pair and leaves modelSource aside", () => {
  const c = emitComplianceCandidates([], { stages: [],
    agentTraces: [governedTrace("a1"), governedTrace("a2", { requestedModel: "claude-sonnet-5-5" })],
    dispatches: [{ taskId: "1", modelSource: "explicit", model: "claude-sonnet-5-5" }] })
    .find((x) => x.type === "inherited-model");
  assert.deepEqual(c, { type: "inherited-model", observedInherited: 1, observedTotal: 2,
    observedByModel: { "claude-opus-5-5": 1 }, selfReportDisagrees: 0, sessions_sampled: 1 });
});

test("emitComplianceCandidates: a window whose traces are all filtered out falls back to the self-reported count", () => {
  const c = emitComplianceCandidates([], { stages: [],
    agentTraces: [governedTrace("f1", { fork: true })],
    dispatches: [{ taskId: "1", modelSource: "inherited", model: "claude-opus-5" }, { taskId: "2", modelSource: "explicit" }] })
    .find((x) => x.type === "inherited-model");
  assert.equal(c.inherited, 1);
  assert.equal(c.total, 2);
  assert.equal(c.observedTotal, undefined);
});

test("emitComplianceCandidates: observed traces with an override everywhere still emit, so the cohort denominator counts the window", () => {
  const c = emitComplianceCandidates([], { stages: [],
    agentTraces: [governedTrace("a1", { requestedModel: "claude-sonnet-5-5" })],
    dispatches: [{ agentId: "a1", modelSource: "explicit" }] })
    .find((x) => x.type === "inherited-model");
  assert.deepEqual(c, { type: "inherited-model", observedInherited: 0, observedTotal: 1,
    observedByModel: {}, selfReportDisagrees: 0, sessions_sampled: 1 });
});

test("emitComplianceCandidates: a disagreement-only window carries the self-report disagreement into the candidate", () => {
  const c = emitComplianceCandidates([], { stages: [],
    agentTraces: [governedTrace("a", { requestedModel: "claude-sonnet-5-5" })],
    dispatches: [{ agentId: "a", modelSource: "inherited" }] })
    .find((x) => x.type === "inherited-model");
  assert.equal(c.observedInherited, 0);
  assert.equal(c.selfReportDisagrees, 1);
});

// One window per entry: `overridden` governed subagents spawned with a model, `bare` without one.
const observedWindow = (id, overridden, bare) => {
  const traces = [];
  for (let i = 0; i < overridden; i++)
    traces.push(governedTrace(`${id}-o${i}`, { requestedModel: "claude-sonnet-5-5", resolvedModel: "claude-sonnet-5-5" }));
  for (let i = 0; i < bare; i++) traces.push(governedTrace(`${id}-b${i}`));
  return { id, pluginVersion: "0.28.0", complianceCandidates:
    emitComplianceCandidates([], { stages: [], agentTraces: traces, dispatches: [] }) };
};

test("complianceCandidatesOf: nine all-overridden windows and one with a bare subagent read observed=1/20, not 1/2", () => {
  const sessions = [];
  for (let i = 0; i < 9; i++) sessions.push(observedWindow(`s${i}`, 2, 0));
  sessions.push(observedWindow("s9", 1, 1));
  const c = complianceCandidatesOf(sessions).find((x) => x.type === "inherited-model");
  assert.equal(c.observedInherited, 1);
  assert.equal(c.observedTotal, 20);
  assert.equal(c.sessions_sampled, 10);
});

test("complianceCandidatesOf: an observed-only cohort with no inheritance and no disagreement emits no candidate", () => {
  const sessions = [observedWindow("s0", 2, 0), observedWindow("s1", 3, 0)];
  assert.equal(complianceCandidatesOf(sessions).find((x) => x.type === "inherited-model"), undefined);
});

test("complianceCandidatesOf: an observed-only cohort whose only signal is a disagreement still emits", () => {
  const c = complianceCandidatesOf([{ id: "s0", complianceCandidates: [{ type: "inherited-model", observedInherited: 0,
    observedTotal: 2, observedByModel: {}, selfReportDisagrees: 1, sessions_sampled: 1 }] }])
    .find((x) => x.type === "inherited-model");
  assert.equal(c.observedInherited, 0);
  assert.equal(c.selfReportDisagrees, 1);
});

test("complianceCandidatesOf: a mixed cohort with zero observed inheritance keeps its self-reported pair", () => {
  const c = complianceCandidatesOf([
    { id: "s0", complianceCandidates: [{ type: "inherited-model", observedInherited: 0, observedTotal: 2,
      observedByModel: {}, selfReportDisagrees: 0, sessions_sampled: 1 }] },
    { id: "s1", complianceCandidates: [{ type: "inherited-model", inherited: 1, total: 2,
      inheritedByModel: { "claude-opus-5": 1 }, sessions_sampled: 1 }] },
  ]).find((x) => x.type === "inherited-model");
  assert.equal(c.observedInherited, 0);
  assert.equal(c.observedTotal, 2);
  assert.equal(c.inherited, 1);
  assert.equal(c.total, 2);
});

test("complianceCandidatesOf: inherited-model keeps the observed and self-reported pairs apart", () => {
  const sessions = [
    { id: "s1", pluginVersion: "0.27.0", complianceCandidates: [{ type: "inherited-model", observedInherited: 2,
      observedTotal: 4, observedByModel: { "claude-opus-5-5": 2 }, selfReportDisagrees: 0, sessions_sampled: 1 }] },
    { id: "s2", pluginVersion: "0.23.0", complianceCandidates: [{ type: "inherited-model", inherited: 3, total: 5,
      inheritedByModel: { "claude-opus-5": 3 }, sessions_sampled: 1 }] },
    { id: "s3", pluginVersion: "0.27.0", complianceCandidates: [{ type: "inherited-model", observedInherited: 1,
      observedTotal: 3, observedByModel: { "claude-opus-5-5": 1 }, selfReportDisagrees: 2, sessions_sampled: 1 }] },
  ];
  const c = complianceCandidatesOf(sessions).find((x) => x.type === "inherited-model");
  assert.equal(c.observedInherited, 3);
  assert.equal(c.observedTotal, 7);
  assert.equal(c.inherited, 3);
  assert.equal(c.total, 5);
  assert.equal(c.selfReportDisagrees, 2);
  assert.deepEqual(c.inheritedByModel, { "claude-opus-5-5": 3 }, "the breakdown follows the observed basis, never a sum across bases");
  assert.equal(c.sessions_sampled, 3);
});

test("complianceCandidatesOf: an observed-only cohort carries no self-reported pair", () => {
  const c = complianceCandidatesOf([{ id: "s1", complianceCandidates: [{ type: "inherited-model",
    observedInherited: 1, observedTotal: 2, observedByModel: {}, selfReportDisagrees: 0, sessions_sampled: 1 }] }])
    .find((x) => x.type === "inherited-model");
  assert.equal(c.inherited, undefined);
  assert.equal(c.total, undefined);
});

test("formatComplianceCandidate: an observed pair prints observed=, labels the self-reported pair, and says what it counts", () => {
  const observedOnly = formatComplianceCandidate({ type: "inherited-model", observedInherited: 2, observedTotal: 4, sessions_sampled: 1 });
  assert.match(observedOnly, /^CANDIDATE: inherited-model observed=2\/4 sessions=1 — observed counts/);
  assert.doesNotMatch(observedOnly, /inherited=|self-reported=/);
  const both = formatComplianceCandidate({ type: "inherited-model", observedInherited: 2, observedTotal: 4,
    inherited: 3, total: 5, selfReportDisagrees: 2, sessions_sampled: 2 });
  assert.match(both, /observed=2\/4 self-reported=3\/5 selfReportDisagrees=2 sessions=2/);
  assert.match(both, /not comparable with the self-reported figures/);
});

test("formatComplianceCandidate: a mixed cohort says its ran-on list covers the observed subagents only", () => {
  const mixed = { type: "inherited-model", observedInherited: 2, observedTotal: 4, inherited: 3, total: 5,
    sessions_sampled: 2, inheritedByModel: { "claude-opus-5-5": 2 } };
  assert.match(formatComplianceCandidate(mixed), / — ran on \(observed subagents only\): claude-opus-5-5 ×2 /);
  const observedOnly = formatComplianceCandidate({ ...mixed, inherited: undefined, total: undefined });
  assert.match(observedOnly, / — ran on: claude-opus-5-5 ×2 /);
  const selfReportedOnly = formatComplianceCandidate({ type: "inherited-model", inherited: 3, total: 5,
    sessions_sampled: 1, inheritedByModel: { "claude-opus-5": 3 } });
  assert.match(selfReportedOnly, / — ran on: claude-opus-5 ×3 /);
});

test("readRunRecords carries the stage a session row names as resumedStage", () => {
  const dir = makeTempDir("runs-resumed-");
  const slug = mkdtempSync(join(dir, "repo-"));
  const hash = createHash("sha256").update("sess-resumed").digest("hex");
  writeFileSync(join(slug, "abc.jsonl"), [
    { kind: "run", runId: "abc", schemaVersion: 1, pluginVersion: "0.42.0" },
    { kind: "session", runId: "abc", sessionHash: hash, stage: "execution" },
  ].map((o) => JSON.stringify(o)).join("\n") + "\n");
  assert.strictEqual(readRunRecords(dir).get(hash).resumedStage, "execution");
});

test("a turn outside every stage window is charged to the session row's stage, not unattributed", () => {
  const record = { runId: "abc", resumedStage: "execution", dispatches: [],
    stages: [{ stage: "branch-review", startedAt: "2026-08-07T10:30:00Z", endedAt: "2026-08-07T11:00:00Z" }] };
  const out = attributeFromRecord([{ timestamp: "2026-08-07T10:05:00Z" }, { timestamp: "2026-08-07T10:40:00Z" }], record);
  assert.deepEqual(out.map((t) => t.stage), ["execution", "branch-review"]);
  const old = attributeFromRecord([{ timestamp: "2026-08-07T10:05:00Z" }], { ...record, resumedStage: null });
  assert.strictEqual(old[0].stage, "unattributed");
});

test("a resumed cycle whose record has no stage rows lands on the session row's stage: no stage-unknown bucket above 5%", () => {
  const hash = createHash("sha256").update("sess-abcdef123456").digest("hex");
  const record = { runId: "abc", resumedStage: "planning", stages: [], dispatches: [], verdicts: [], events: [] };
  const s = summarizeSession("sess-abcdef123456", [
    turn({ attributionSkill: "devcycle:continue" }), turn({}), turn({}),
  ], new Map([[hash, record]]));
  const total = Object.values(s.costByStage).reduce((a, b) => a + b, 0);
  assert.ok(total > 0);
  assert.ok((s.costByStage["resumed (stage unknown)"] ?? 0) <= total * 0.05, JSON.stringify(s.costByStage));
  assert.ok(s.costByStage.planning > total * 0.95);
});
