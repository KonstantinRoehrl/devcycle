// src/execute/dispatch-health.mjs owns the dispatch-ended ledger event: one line per dead dispatch, a cap
// of one redispatch per role per task, and the round a reviewer death leaves open.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs, { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import platform from "../../workflows/lib/platform.js";
import { processStartTime } from "../../scripts/file-lock.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { nextReviewRound, taskEntries } from "../../src/execute/task-ledger.mjs";
import { parseLedgerLine } from "../../src/core/ledger.mjs";
import {
  DEATH_CAP, DISPATCH_ENDED, HOLD_CAP, HOLD_GRACE_MS, QUIET_MS, UNBOUND_MS, deathRoute, deathsOf, dispatchHealth, endedOutcome, endedRole, formatDispatch, lastMilestone,
  currentDispatchStartMs, holdReason, holdStop, holdTurnEnd, markEnded, markStopped, readTranscript, recordDeath, recordRunning, unfinishedAttempts, WAIT_MAX_MS, waitForDispatches,
} from "../../src/execute/dispatch-health.mjs";
import { makeRepo, PLUGIN_DIR, spacedPluginCopy, writeInto } from "./helpers.mjs";

const PREAMBLE = "Plan: `docs/plan.md`\n\n";
const line = (text) => `- [2026-10-28T08:00:00Z] ${text}\n`;
function ledger(lines = []) {
  const root = makeTempDir("dispatch-health-ledger-");
  writeInto(root, ".devcycle/ledger.md", PREAMBLE + lines.map(line).join(""));
  return join(root, ".devcycle/ledger.md");
}
const ended = (path) => readFileSync(path, "utf8").split("\n").filter((l) => l.includes(`event=${DISPATCH_ENDED}`));

test("the outcome names the role, and only a dispatch-ended outcome reads back as one", () => {
  assert.equal(endedOutcome("implementer"), "without output (implementer)");
  assert.equal(endedRole("without output (reviewer)"), "reviewer");
  assert.equal(endedRole("rejected (missing report file)"), null);
});

test("a death is one line keyed to the dead dispatch's round, and recording it again appends nothing", () => {
  const path = ledger(["task=5 event=dispatched outcome=model x ref=.devcycle/briefs/5-implementer.md key=5/dispatched/0/0"]);
  const first = recordDeath({ ledgerPath: path, task: "5", role: "implementer", round: 0, recordPath: ".devcycle/dispatch/5-implementer-0-0.json" });
  assert.equal(first.next, "redispatch-implementer");
  const again = recordDeath({ ledgerPath: path, task: "5", role: "implementer", round: 0, recordPath: ".devcycle/dispatch/5-implementer-0-0.json" });
  assert.equal(again.next, "redispatch-implementer");
  const lines = ended(path);
  assert.equal(lines.length, 1);
  assert.match(lines[0], / task=5 event=dispatch-ended outcome=without output \(implementer\) ref=\.devcycle\/dispatch\/5-implementer-0-0\.json key=5\/dispatch-ended\/0\/0$/);
});

test("a second death of the same role is the user's; a death of the other role is counted apart", () => {
  const path = ledger();
  recordDeath({ ledgerPath: path, task: "5", role: "implementer", round: 0, recordPath: ".devcycle/dispatch/5-implementer-0-0.json" });
  assert.equal(recordDeath({ ledgerPath: path, task: "5", role: "reviewer", round: 1, recordPath: ".devcycle/dispatch/5-reviewer-1-0.json" }).next, "redispatch-reviewer");
  assert.equal(recordDeath({ ledgerPath: path, task: "5", role: "implementer", round: 0, recordPath: ".devcycle/dispatch/5-implementer-0-1.json" }).next, "needs-user");
  const entries = taskEntries(path, "5");
  assert.deepEqual([deathsOf(entries, "implementer"), deathsOf(entries, "reviewer"), DEATH_CAP], [2, 1, 1]);
  assert.equal(deathRoute(entries, "nobody"), "needs-user");
});

test("a reviewer death leaves its round open, so the redispatch reviews the same round", () => {
  const entries = [
    "task=5 event=review-round outcome=round 2 ref=.devcycle/briefs/5-reviewer-round-2.md key=5/review-round/2/1",
    "task=5 event=dispatch-ended outcome=without output (reviewer) ref=.devcycle/dispatch/5-reviewer-2-1.json key=5/dispatch-ended/2/0",
  ].map((l) => parseLedgerLine(line(l).trim()));
  assert.equal(nextReviewRound(entries), 2);
});

const SID = "sess-abcdef123456";
const FIX = (name) => fileURLToPath(new URL(`../fixtures/dispatch-health/${name}.jsonl`, import.meta.url));
const T0 = Date.parse("2026-10-28T08:00:00Z");
const DISPATCHED = "- [2026-10-28T08:00:00Z] task=5 event=dispatched outcome=model x ref=.devcycle/briefs/5-implementer.md key=5/dispatched/0/0\n";

// A repo whose ledger holds task 5's dispatch and its record, and a Claude config dir whose project
// holds this session's main transcript and the named subagent transcripts (agent id → fixture).
function world({ agents = { a1: "pending-tool" }, record = { startedAt: "2026-10-28T08:00:00Z", sessionId: SID }, mtime = T0 + 60_000, meta = {} } = {}) {
  const root = makeRepo();
  writeInto(root, ".devcycle/ledger.md", PREAMBLE + DISPATCHED);
  writeInto(root, ".devcycle/dispatch/5-implementer-0-0.json", JSON.stringify(record) + "\n");
  const config = makeTempDir("dispatch-health-config-");
  const slug = join(config, "projects", "-repo");
  mkdirSync(join(slug, SID, "subagents"), { recursive: true });
  writeFileSync(join(slug, `${SID}.jsonl`), "");
  for (const [id, fixture] of Object.entries(agents)) {
    const file = join(slug, SID, "subagents", `agent-${id}.jsonl`);
    copyFileSync(FIX(fixture), file);
    utimesSync(file, new Date(mtime), new Date(mtime));
    if (meta[id]) writeFileSync(join(slug, SID, "subagents", `agent-${id}.meta.json`), JSON.stringify(meta[id]));
  }
  return { root, env: { ...process.env, CLAUDE_CONFIG_DIR: config }, ledgerPath: join(root, ".devcycle/ledger.md") };
}
const health = (w, opts = {}) => dispatchHealth({ root: w.root, ledgerPath: w.ledgerPath, sessionId: SID, env: w.env, ...opts });
const stateAt = (w, now) => health(w, { now })[0].state;
const agentFile = (w, id) => join(w.env.CLAUDE_CONFIG_DIR, "projects", "-repo", SID, "subagents", `agent-${id}.jsonl`);
// An agent transcript whose prompt names no brief, so no dispatch record binds to it.
const unrelate = (w, id) => {
  const file = agentFile(w, id);
  writeFileSync(file, readFileSync(file, "utf8").replace(/\.devcycle\/briefs\/[^\s"\\]+\.md/g, "a research task"));
};

test("a pending tool call is running until the tool ceiling, then the transcript's silence decides", () => {
  const w = world({ mtime: T0 + 60_000 });
  assert.equal(stateAt(w, T0 + 60_000 + 5 * 60_000), "running");
  assert.equal(stateAt(w, T0 + 60_000 + QUIET_MS + 1), "quiet");
});

test("every recognised end reads ended; with no report it is ended-without-output", () => {
  for (const fixture of ["handback", "interrupted", "final-text", "torn"]) {
    const w = world({ agents: { a1: fixture } });
    assert.equal(stateAt(w, T0 + 3 * 60_000), "ended-without-output", fixture);
  }
  assert.equal(stateAt(world({ agents: { a1: "thinking-only" } }), T0 + 3 * 60_000), "running", "a mid-stream thinking record is not an end");
  assert.equal(stateAt(world({ meta: { a1: { finished: true } } }), T0 + 2 * 60_000), "ended-without-output", "meta.json finished");
});

test("a report written after the dispatch started makes it ended-with-output; one from before does not", () => {
  const w = world({ agents: { a1: "handback" } });
  writeInto(w.root, ".devcycle/reports/5.md", "report\n");
  utimesSync(join(w.root, ".devcycle/reports/5.md"), new Date(T0 + 90_000), new Date(T0 + 90_000));
  assert.equal(stateAt(w, T0 + 3 * 60_000), "ended-with-output");
  utimesSync(join(w.root, ".devcycle/reports/5.md"), new Date(T0 - 60_000), new Date(T0 - 60_000));
  assert.equal(stateAt(w, T0 + 3 * 60_000), "ended-without-output");
});

test("binding: of two transcripts naming one brief, the one started after the record binds, and its agent id is kept", () => {
  const w = world({ agents: { a1: "pending-tool", a2: "handback" }, record: { startedAt: "2026-10-28T08:00:02Z", sessionId: SID } });
  // a1's first record (08:00:01) predates the record: an earlier retry's agent. a2 is rewritten to start after it.
  const a2 = join(w.env.CLAUDE_CONFIG_DIR, "projects", "-repo", SID, "subagents", "agent-a2.jsonl");
  writeFileSync(a2, readFileSync(a2, "utf8").replace("2026-10-28T08:00:01.000Z", "2026-10-28T08:00:03.000Z"));
  const [d] = health(w, { now: T0 + 3 * 60_000 });
  assert.equal(d.agentId, "a2");
  assert.equal(JSON.parse(readFileSync(join(w.root, ".devcycle/dispatch/5-implementer-0-0.json"), "utf8")).agentId, "a2");
});

test("another session's dispatch and a missing transcript: never classified, and unbound until UNBOUND_MS", () => {
  assert.deepEqual(health(world({ record: { startedAt: "2026-10-28T08:00:00Z", sessionId: "other" } }), { now: T0 }), []);
  const w = world({ agents: { a2: "handback" } });
  unrelate(w, "a2");
  const [early] = health(w, { now: T0 + 60_000, record: true });
  assert.deepEqual([early.state, early.action, early.recorded], ["unbound", "wait", false]);
  const [late] = health(w, { now: T0 + UNBOUND_MS + 1, record: true });
  assert.deepEqual([late.state, late.action, late.recorded], ["unbound", "redispatch-implementer", true]);
});

// A world whose session has no transcripts at all, or whose session directory has no subagents/.
function unlocatable({ slug = false, role = "implementer" } = {}) {
  const w = world({ agents: {} });
  const config = makeTempDir("dispatch-health-config-");
  if (slug) mkdirSync(join(config, "projects", "-repo", SID), { recursive: true });
  if (role === "reviewer") {
    writeInto(w.root, ".devcycle/ledger.md", PREAMBLE + REVIEWING);
    writeInto(w.root, ".devcycle/dispatch/5-reviewer-1-0.json", JSON.stringify({ startedAt: "2026-10-28T08:00:00Z", sessionId: SID }) + "\n");
  }
  return { ...w, env: { ...process.env, CLAUDE_CONFIG_DIR: config } };
}
const REVIEWING = "- [2026-10-28T08:00:00Z] task=5 event=review-round outcome=round 1 ref=.devcycle/briefs/5-reviewer-round-1.md key=5/review-round/1/0\n";
const noDeathLine = (w) => assert.equal(ended(w.ledgerPath).length, 0);

test("with no locatable transcripts a dispatch only waits: unbound, never recorded dead", () => {
  const w = unlocatable();
  const [d] = health(w, { now: T0 + 10 * 60_000, record: true });
  assert.deepEqual([d.state, d.transcriptsFound, d.action, d.recorded], ["unbound", false, "wait", false]);
  noDeathLine(w);
});

test("an unbound dispatch whose owed output is already present is routed on, never recorded dead", () => {
  const owed = { implementer: ".devcycle/reports/5.md", reviewer: ".devcycle/findings/5-round-1.md" };
  const route = { implementer: "intake", reviewer: "verdict" };
  for (const role of ["implementer", "reviewer"]) {
    const w = unlocatable({ slug: true, role });
    writeInto(w.root, owed[role], "output\n");
    utimesSync(join(w.root, owed[role]), new Date(T0 + 90_000), new Date(T0 + 90_000));
    const [d] = health(w, { now: T0 + 10 * 60_000, record: true });
    assert.deepEqual([d.state, d.action, d.recorded], ["unbound", route[role], false], role);
    noDeathLine(w);
  }
});

test("a located session whose subagents/ directory is missing cannot tell a dispatch that never started from agents elsewhere: it waits", () => {
  for (const role of ["implementer", "reviewer"]) {
    const w = unlocatable({ slug: true, role });
    const [d] = health(w, { now: T0 + 10 * 60_000, record: true });
    assert.deepEqual([d.state, d.transcriptsFound, d.action, d.recorded], ["unbound", false, "wait", false], role);
    noDeathLine(w);
  }
});

test("a dispatch no agent transcript of the session binds, with the session's agents readable and no output past UNBOUND_MS, is the genuine death", () => {
  for (const role of ["implementer", "reviewer"]) {
    const w = unlocatable({ slug: true, role });
    const subagents = join(w.env.CLAUDE_CONFIG_DIR, "projects", "-repo", SID, "subagents");
    mkdirSync(subagents, { recursive: true });
    copyFileSync(FIX("handback"), join(subagents, "agent-b1.jsonl"));
    unrelate(w, "b1");
    const [d] = health(w, { now: T0 + 10 * 60_000, record: true });
    assert.deepEqual([d.state, d.transcriptsFound, d.liveUnknown, d.action, d.recorded], ["unbound", true, 0, `redispatch-${role}`, true], role);
  }
});

test("the CLI without a session id fails loudly instead of reporting nothing to classify", () => {
  const w = world();
  for (const args of [[], ["--json"]]) {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("../../src/execute/dispatch-health.mjs", import.meta.url)), ...args],
      { cwd: w.root, encoding: "utf8", env: { ...w.env, CLAUDE_CODE_SESSION_ID: "" } });
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /CLAUDE_CODE_SESSION_ID/);
    assert.doesNotMatch(r.stdout, /nothing to classify|"ok":true/);
  }
});

test("an unbound dispatch is never recorded while an unaccounted live agent could be it", () => {
  const w = world({ agents: { a9: "pending-tool" } });
  const a9 = join(w.env.CLAUDE_CONFIG_DIR, "projects", "-repo", SID, "subagents", "agent-a9.jsonl");
  writeFileSync(a9, readFileSync(a9, "utf8").replace(".devcycle/briefs/5-implementer.md", "a research task"));
  const [d] = health(w, { now: T0 + UNBOUND_MS + 1, record: true });
  assert.deepEqual([d.state, d.liveUnknown, d.action, d.recorded], ["unbound", 1, "wait", false]);
});

test("--record records a death once and prints the route; quiet asks for a stop, and --stopped records it", () => {
  const dead = world({ agents: { a1: "interrupted" } });
  const [d] = health(dead, { now: T0 + 3 * 60_000, record: true });
  assert.deepEqual([d.action, d.recorded], ["redispatch-implementer", true]);
  assert.equal(readFileSync(dead.ledgerPath, "utf8").match(/event=dispatch-ended/g).length, 1);
  const quiet = world({ mtime: T0 + 60_000 });
  const now = T0 + 60_000 + QUIET_MS + 1;
  const [q] = health(quiet, { now, record: true });
  assert.deepEqual([q.state, q.action, q.recorded], ["quiet", "stop-agent a1", false]);
  const [s] = health(quiet, { now, record: true, stopped: "5" });
  assert.deepEqual([s.action, s.recorded], ["redispatch-implementer", true]);
});

test("the CLI prints one compact line per dispatch and never transcript content", () => {
  const w = world({ agents: { a1: "interrupted" } });
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("../../src/execute/dispatch-health.mjs", import.meta.url)), "--record"],
    { cwd: w.root, encoding: "utf8", env: { ...w.env, CLAUDE_CODE_SESSION_ID: SID } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^task 5 implementer round 0 · ended-without-output · \d+m · 2 tools · idle \d+m · last Bash → redispatch-implementer \(recorded\)\n$/);
  assert.doesNotMatch(r.stdout, /Your brief|interrupted by user/);
});

test("the sensor's end mark binds by brief and session and records whether the output exists", () => {
  const w = world({ agents: { a1: "handback" } });
  const transcriptPath = join(w.env.CLAUDE_CONFIG_DIR, "projects", "-repo", SID, "subagents", "agent-a1.jsonl");
  assert.equal(markEnded({ root: w.root, sessionId: SID, transcriptPath, agentId: "a1", now: T0 + 2 * 60_000 }), true);
  const record = JSON.parse(readFileSync(join(w.root, ".devcycle/dispatch/5-implementer-0-0.json"), "utf8"));
  assert.deepEqual([record.agentId, record.endedAt, record.outputPresent], ["a1", "2026-10-28T08:02:00.000Z", false]);
  assert.equal(markEnded({ root: w.root, sessionId: "other", transcriptPath, agentId: "a1" }), false);
});

// Task 5 past its implementer: a1's record is closed, the reviewer's is open, and a2, a task reviewer,
// was told about the implementer's brief before its own.
function reviewerNamingBothBriefs({ implementer = { agentId: "a1", endedAt: "2026-10-28T08:00:00Z" } } = {}) {
  const w = world({ agents: { a2: "handback" }, record: { startedAt: "2026-10-28T07:00:00Z", sessionId: SID, ...implementer },
    meta: { a2: { agentType: "devcycle:task-reviewer" } } });
  writeInto(w.root, ".devcycle/dispatch/5-reviewer-1-0.json", JSON.stringify({ startedAt: "2026-10-28T08:00:00Z", sessionId: SID }) + "\n");
  writeFileSync(agentFile(w, "a2"), readFileSync(agentFile(w, "a2"), "utf8")
    .replace(".devcycle/briefs/5-implementer.md", ".devcycle/briefs/5-implementer.md then .devcycle/briefs/5-reviewer-round-1.md"));
  return w;
}

test("a reviewer's stop ends the reviewer's record, though its prompt names the implementer's brief first", () => {
  const w = reviewerNamingBothBriefs();
  const before = recordOf(w);
  assert.equal(markEnded({ root: w.root, sessionId: SID, transcriptPath: agentFile(w, "a2"), agentId: "a2", now: T0 + 2 * 60_000 }), true);
  assert.deepEqual(recordOf(w), before);
  const reviewer = recordAt(w, "5-reviewer-1-0");
  assert.deepEqual([reviewer.agentId, reviewer.endedAt], ["a2", "2026-10-28T08:02:00.000Z"]);
});

test("a reviewer is never held or bound as the implementer whose brief it names", () => {
  const w = reviewerNamingBothBriefs({ implementer: {} });
  assert.deepEqual(holdStop({ root: w.root, sessionId: SID, transcriptPath: agentFile(w, "a2"), agentId: "a2" }), { hold: false });
  const [d] = health(w, { now: T0 + 60_000 });
  assert.deepEqual([d.role, d.state, d.agentId], ["implementer", "unbound", null]);
  assert.equal(recordOf(w).agentId, undefined);
});

test("a long non-task dispatch is in flight with its last milestone until the final one or its end", () => {
  const w = world({ agents: { p1: "pending-tool" } });
  const p1 = join(w.env.CLAUDE_CONFIG_DIR, "projects", "-repo", SID, "subagents", "agent-p1.jsonl");
  writeFileSync(p1, readFileSync(p1, "utf8").replace(".devcycle/briefs/5-implementer.md", ".devcycle/progress/map-scripts.log"));
  writeInto(w.root, ".devcycle/progress/map-scripts.log", "2026-10-28T08:01:00Z 1/3 listed the scripts\n2026-10-28T08:02:00Z 2/3 traced the ledger readers\n");
  const progress = health(w, { now: T0 + 3 * 60_000 }).find((d) => d.kind === "progress");
  assert.deepEqual([progress.id, progress.state, progress.action, progress.milestone], ["map-scripts", "running", "wait", { i: 2, n: 3, text: "traced the ledger readers" }]);
  assert.match(formatDispatch(progress), /^progress map-scripts · running · 2\/3 traced the ledger readers · 2m · /);
  writeInto(w.root, ".devcycle/progress/map-scripts.log", "2026-10-28T08:03:00Z 3/3 wrote the map\n");
  assert.equal(health(w, { now: T0 + 4 * 60_000 }).some((d) => d.kind === "progress"), false);
  assert.equal(lastMilestone("garbage\n"), null);
});

const RECORD_5 = ".devcycle/dispatch/5-implementer-0-0.json";
const recordOf = (w) => JSON.parse(readFileSync(join(w.root, RECORD_5), "utf8"));

test("a stopped dispatch is neither in flight nor dead, so it writes no capped dispatch-ended line", () => {
  const w = world({ agents: { a1: "interrupted" } });
  assert.equal(health(w, { now: T0 + 60_000 })[0].state, "ended-without-output", "dead before the stamp");
  assert.equal(markStopped({ root: w.root, sessionId: SID, agentId: "a1", env: w.env, now: T0 + 61_000 }), true);
  const record = recordOf(w);
  assert.equal(record.stopped, new Date(T0 + 61_000).toISOString());
  assert.equal(record.endedAt, record.stopped);
  assert.equal(record.agentId, "a1", "bound through the session's transcript");
  assert.deepEqual(health(w, { now: T0 + 62_000, record: true }), []);
  assert.deepEqual(ended(w.ledgerPath), []);
});

test("markStopped finds a record already bound to the agent, with no transcript to read", () => {
  const w = world({ agents: {}, record: { startedAt: "2026-10-28T08:00:00Z", sessionId: SID, agentId: "gone" } });
  assert.equal(markStopped({ root: w.root, sessionId: SID, agentId: "gone", env: w.env, now: T0 }), true);
  assert.equal(recordOf(w).stopped, new Date(T0).toISOString());
});

test("markStopped binds through a transcript the caller names", () => {
  const w = world({ agents: { a1: "interrupted" } });
  assert.equal(markStopped({ root: w.root, sessionId: SID, agentId: "a1", transcriptPath: agentFile(w, "a1"), env: {}, now: T0 }), true);
  assert.equal(recordOf(w).agentId, "a1");
});

test("markStopped leaves another session's record and an unknown agent alone", () => {
  const w = world({ agents: { a1: "interrupted" } });
  assert.equal(markStopped({ root: w.root, sessionId: SID, agentId: "unknown", env: w.env }), false);
  assert.equal(markStopped({ root: w.root, sessionId: "another-session", agentId: "a1", env: w.env }), false);
  assert.equal(recordOf(w).stopped, undefined);
});

const recordAt = (w, name = "5-implementer-0-0") => JSON.parse(readFileSync(join(w.root, `.devcycle/dispatch/${name}.json`), "utf8"));
const hold = (w, opts = {}) => holdStop({ root: w.root, sessionId: SID, transcriptPath: agentFile(w, "a1"), agentId: "a1", ...opts });

test("an implementer stopping with no report is held HOLD_CAP times, then released; the record is never marked ended", () => {
  assert.equal(HOLD_CAP, 3);
  const w = world({ agents: { a1: "final-text" } });
  for (let n = 1; n <= HOLD_CAP; n += 1) {
    const r = hold(w, { now: T0 + 120_000 + n });
    assert.deepEqual([r.hold, r.holds], [true, n], `hold ${n}`);
    assert.match(r.reason, new RegExp(`hold ${n} of ${HOLD_CAP}`));
    const rec = recordAt(w);
    assert.deepEqual([rec.holds, rec.agentId, rec.endedAt], [n, "a1", undefined]);
    assert.equal(rec.heldAt, new Date(T0 + 120_000 + n).toISOString());
  }
  assert.deepEqual(hold(w), { hold: false });
  assert.equal(recordAt(w).holds, HOLD_CAP);
});

test("no hold for a fresh report, inside a stop window, or for a reviewer; a report older than the dispatch still holds", () => {
  const fresh = world({ agents: { a1: "final-text" } });
  writeInto(fresh.root, ".devcycle/reports/5.md", "## Task report\n");
  assert.deepEqual(hold(fresh), { hold: false });
  const stale = world({ agents: { a1: "final-text" } });
  writeInto(stale.root, ".devcycle/reports/5.md", "## Task report\n");
  utimesSync(join(stale.root, ".devcycle/reports/5.md"), new Date(T0 - 60_000), new Date(T0 - 60_000));
  assert.equal(hold(stale).hold, true);
  assert.deepEqual(hold(world({ agents: { a1: "final-text" } }), { stopWindow: true }), { hold: false });
  const reviewer = world({ agents: { a1: "final-text" } });
  writeFileSync(agentFile(reviewer, "a1"), readFileSync(agentFile(reviewer, "a1"), "utf8").replace("5-implementer.md", "5-reviewer-round-1.md"));
  writeInto(reviewer.root, ".devcycle/dispatch/5-reviewer-1-0.json", JSON.stringify({ startedAt: "2026-10-28T08:00:00Z", sessionId: SID }) + "\n");
  assert.deepEqual(hold(reviewer), { hold: false });
  assert.equal(recordAt(reviewer, "5-reviewer-1-0").holds, undefined);
});

test("the hold reason names the await command for a running background capture, and the report otherwise", () => {
  const running = [{ id: "b1", type: "shell", status: "running", command: 'node "/x/scripts/capture-evidence.mjs" --task 5 --phase after' }];
  assert.match(holdReason({ task: "5", holds: 1, backgroundTasks: running }),
    /\.devcycle\/reports\/5\.md.*hold 1 of 3.*capture-evidence\.mjs" --await --task 5 --phase after/);
  assert.ok(holdReason({ task: "5", holds: 1, backgroundTasks: running }).includes(`\`node "${platform.toPosixPath(PLUGIN_DIR)}/scripts/capture-evidence.mjs" --await`));
  const plain = holdReason({ task: "5", holds: 2, backgroundTasks: [{ ...running[0], status: "completed" }] });
  assert.doesNotMatch(plain, /--await/);
  assert.match(plain, /write the report, or write a report whose status says why/);
});

test("the hold reason names only a running capture of its own task, matched as a whole task id", () => {
  const capture = (task, phase) => ({ id: `b${task}`, type: "shell", status: "running", command: `node "/x/scripts/capture-evidence.mjs" --task ${task} --phase ${phase}` });
  const other = holdReason({ task: "5", holds: 1, backgroundTasks: [capture("7", "after")] });
  assert.doesNotMatch(other, /--await/);
  assert.match(other, /write the report, or write a report whose status says why/);
  assert.match(holdReason({ task: "5", holds: 1, backgroundTasks: [capture("7", "after"), capture("5", "before")] }), /--await --task 5 --phase before/);
  assert.doesNotMatch(holdReason({ task: "5", holds: 1, backgroundTasks: [capture("50", "after")] }), /--await/);
  assert.match(holdReason({ task: "50", holds: 1, backgroundTasks: [capture("5", "after"), capture("50", "red")] }), /--await --task 50 --phase red/);
});

test("a held record reads in flight for HOLD_GRACE_MS past its hold, then the transcript decides", () => {
  const heldAt = T0 + 120_500; // the final-text fixture's last record is at T0 + 120 s
  const record = (at) => ({ startedAt: "2026-10-28T08:00:00Z", sessionId: SID, holds: 1, heldAt: new Date(at).toISOString() });
  const w = world({ agents: { a1: "final-text" }, record: record(heldAt) });
  assert.equal(stateAt(w, heldAt + 1_000), "running");
  assert.equal(stateAt(w, heldAt + HOLD_GRACE_MS + 1), "ended-without-output");
  const resumed = world({ agents: { a1: "final-text" }, record: record(T0 + 60_000) });
  assert.equal(stateAt(resumed, T0 + 121_000), "ended-without-output", "a hold older than the transcript's last record no longer covers it");
});

test("currentDispatchStartMs is the newest implementer record's start for the task, or null", () => {
  const w = world();
  writeInto(w.root, ".devcycle/dispatch/5-implementer-0-1.json", JSON.stringify({ startedAt: "2026-10-28T09:00:00Z", sessionId: SID }) + "\n");
  writeInto(w.root, ".devcycle/dispatch/5-reviewer-1-0.json", JSON.stringify({ startedAt: "2026-10-28T10:00:00Z", sessionId: SID }) + "\n");
  writeInto(w.root, ".devcycle/dispatch/15-implementer-0-0.json", JSON.stringify({ startedAt: "2026-10-28T11:00:00Z", sessionId: SID }) + "\n");
  assert.equal(currentDispatchStartMs(w.root, "5"), Date.parse("2026-10-28T09:00:00Z"));
  assert.equal(currentDispatchStartMs(w.root, "7"), null);
});

// #404: a driven coordinator waits inside its turn, so --wait returns on the first actionable line, on
// nothing in flight, or at its limit — never later than one Bash call can run.
function fakeClock(start) {
  let t = start;
  return { clock: () => t, sleep: (ms) => { t += ms; }, at: () => t };
}

test("--wait polls a running dispatch until its limit, then returns it still waiting", () => {
  const w = world({ mtime: T0 + 60_000 });
  const c = fakeClock(T0 + 120_000);
  const out = waitForDispatches({ root: w.root, ledgerPath: w.ledgerPath, sessionId: SID, env: w.env, waitMs: 60_000, poll: 5_000, clock: c.clock, sleep: c.sleep });
  assert.deepEqual(out.map((d) => [d.task, d.action]), [["5", "wait"]]);
  assert.equal(c.at(), T0 + 180_000);
});

test("--wait takes a pace that changes between looks", () => {
  const w = world({ mtime: T0 + 60_000 });
  const c = fakeClock(T0 + 120_000);
  const paces = [1_000, 3_000, 60_000];
  const slept = [];
  const sleep = (ms) => {
    assert.ok(Number.isFinite(ms), `slept ${ms}`);
    slept.push(ms);
    c.sleep(ms);
  };
  waitForDispatches({ root: w.root, ledgerPath: w.ledgerPath, sessionId: SID, env: w.env, waitMs: 10_000, poll: () => paces[slept.length], clock: c.clock, sleep });
  assert.deepEqual(slept, [1_000, 3_000, 6_000]);
});

test("a held driven session is told to wait with task-next on the run its state file names", () => {
  const w = world({ mtime: T0 + 60_000 });
  const reason = () => holdTurnEnd({ root: w.root, sessionId: SID, env: w.env, now: T0 + 120_000 }).reason;
  assert.doesNotMatch(reason(), /task-next/, "no state file names a run to pass");
  writeInto(w.root, ".devcycle/state.md", "# devcycle state\n- stage: execution\n- run: 0123456789abcdef\n");
  assert.match(reason(), /task-next\.mjs" --run 0123456789abcdef --wait 590000`.*dispatch-health\.mjs" --record --wait 590000`/);
});

// #811: the verdict line ends the reviewer's dispatch before the step's gate and commit are over.
test("a driven session is held while a verdict step of its run is still proving, and only then", async () => {
  const run = "0123456789abcdef";
  // Stands for the step's process; ended and reaped here, so no teardown has to signal it.
  const step = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
  const gone = once(step, "exit");
  const root = makeRepo();
  writeInto(root, ".devcycle/ledger.md", PREAMBLE + line("task=5 event=review-verdict outcome=accept ref=.devcycle/findings/5-round-1.md key=5/review-verdict/1/0"));
  writeInto(root, ".devcycle/state.md", `# devcycle state\n- stage: execution\n- run: ${run}\n`);
  const record = { task: "5", argv: ["--run", run, "--task", "5"], pid: step.pid, startTime: processStartTime(step.pid) };
  const held = (argv = record.argv) => {
    writeInto(root, ".devcycle/verdict-step.json", JSON.stringify({ ...record, argv }) + "\n");
    return holdTurnEnd({ root, sessionId: SID, env: {} });
  };
  try {
    const proving = held();
    assert.equal(proving.hold, true);
    assert.match(proving.reason, /task 5 verdict.*task-next\.mjs" --run 0123456789abcdef --wait 590000`/);

    assert.equal(held(["--run", "fedcba9876543210", "--task", "5"]).hold, false, "task-next would not wait for another run's step");
    writeInto(root, ".devcycle/state.md", "# devcycle state\n- stage: execution\n");
    assert.equal(held().hold, false, "no run to wait with");
    writeInto(root, ".devcycle/state.md", `# devcycle state\n- stage: execution\n- run: ${run}\n`);

    writeInto(root, ".devcycle/verdict-step.out", '{"ok":true,"action":"committed"}\n');
    assert.equal(held().hold, false, "a written result is there to act on");
    assert.equal(existsSync(join(root, ".devcycle/verdict-step.json")), true, "the hold consumes nothing");
    rmSync(join(root, ".devcycle/verdict-step.out"));
  } finally {
    step.kill("SIGKILL");
    await gone;
  }
  assert.equal(held().hold, false, "a step that died is for task-next to report");
});

test("--wait returns at once on an actionable dispatch or on none in flight", () => {
  const dead = world({ agents: { a1: "interrupted" } });
  const c = fakeClock(T0 + 3 * 60_000);
  const out = waitForDispatches({ root: dead.root, ledgerPath: dead.ledgerPath, sessionId: SID, env: dead.env, waitMs: 60_000, clock: c.clock, sleep: c.sleep, record: true });
  assert.deepEqual(out.map((d) => [d.action, d.recorded]), [["redispatch-implementer", true]]);
  assert.equal(c.at(), T0 + 3 * 60_000);
  const none = makeRepo();
  writeInto(none, ".devcycle/ledger.md", PREAMBLE);
  assert.deepEqual(waitForDispatches({ root: none, sessionId: SID, waitMs: 60_000, clock: c.clock, sleep: c.sleep }), []);
});

test("the CLI's --wait takes 1 to WAIT_MAX_MS milliseconds and prints the same lines as a plain check", () => {
  const cli = fileURLToPath(new URL("../../src/execute/dispatch-health.mjs", import.meta.url));
  const w = world({ agents: { a1: "interrupted" } });
  const env = { ...w.env, CLAUDE_CODE_SESSION_ID: SID };
  for (const bad of ["0", String(WAIT_MAX_MS + 1), "soon"]) {
    const r = spawnSync(process.execPath, [cli, "--wait", bad], { cwd: w.root, encoding: "utf8", env });
    assert.equal(r.status, 2, bad);
    assert.match(r.stderr, /--wait takes milliseconds/);
  }
  const r = spawnSync(process.execPath, [cli, "--record", "--wait", "60000"], { cwd: w.root, encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /→ redispatch-implementer \(recorded\)\n$/);
});

// #454: the recovery inventory reads why a session stopped and which call it was in from this one reader.
test("readTranscript reports the last API error and each tool call, a returned one as completed", () => {
  const t = readTranscript(FIX("api-error"));
  assert.equal(t.apiError, "You've hit your session limit · resets 5:40pm (Europe/Vienna)");
  assert.deepEqual(t.calls, [{ id: "toolu_1", name: "Bash", summary: "node scripts/plan-assemble.mjs w --out p", completed: true }]);
  assert.equal(t.pendingCall, null);
  assert.equal(t.terminal, true, "the API error message is the transcript's end");
  assert.equal(readTranscript(FIX("final-text")).apiError, null);
});

test("readTranscript's pending call is the last one with no result: a Bash command's first line, an Agent's description", () => {
  const t = readTranscript(FIX("pending-bash"));
  assert.deepEqual(t.pendingCall, { name: "Bash", summary: "node scripts/plan-check.mjs plan.md" });
  assert.deepEqual(t.calls.map((c) => [c.id, c.name, c.summary, c.completed]), [
    ["toolu_a", "Agent", "plan-checker: round 1 — batch 1", true],
    ["toolu_b", "Bash", "node scripts/plan-check.mjs plan.md", false],
  ]);
  assert.equal(t.apiError, null);
  assert.deepEqual(readTranscript(FIX("torn")).calls.map((c) => [c.name, c.summary, c.completed]), [["Read", "", true], ["SubagentHandback", "", true]]);
  const empty = join(makeTempDir("dispatch-health-empty-"), "agent-e1.jsonl");
  writeFileSync(empty, "");
  const none = readTranscript(empty);
  assert.deepEqual([none.apiError, none.calls, none.pendingCall], [null, [], null]);
});

test("recordRunning: only an open record bound to an agent transcript that reads running", () => {
  const w = world({ agents: { a1: "pending-tool" }, mtime: T0 + 60_000 });
  const at = { env: w.env, now: T0 + 2 * 60_000 };
  assert.equal(recordRunning({ agentId: "a1", sessionId: SID }, at), true);
  assert.equal(recordRunning({ agentId: "a1", sessionId: SID, endedAt: "2026-10-28T08:01:30Z" }, at), false);
  assert.equal(recordRunning({ sessionId: SID }, at), false, "an unbound record of an earlier session is an orphan");
  assert.equal(recordRunning({ agentId: "zz9", sessionId: SID }, at), false, "no transcript for the agent");
  assert.equal(recordRunning(null, at), false);
});

test("readTranscript keeps the last usage record's model, effort and depth, skipping a synthetic record", () => {
  assert.deepEqual(readTranscript(FIX("usage")).usage, { model: "claude-sonnet-5-5", effort: "medium", tokens: 36_012 });
  assert.equal(readTranscript(FIX("pending-tool")).usage, null, "no record carries usage");
  const bare = join(makeTempDir("dispatch-health-usage-"), "agent-u1.jsonl");
  writeFileSync(bare, JSON.stringify({ type: "assistant", timestamp: "2026-10-28T08:00:05.000Z",
    message: { role: "assistant", model: "claude-haiku-5-5", content: [], usage: { input_tokens: 7 } } }) + "\n");
  assert.deepEqual(readTranscript(bare).usage, { model: "claude-haiku-5-5", effort: null, tokens: 7 }, "a record with no effort field");
  const empty = join(makeTempDir("dispatch-health-usage-"), "agent-u2.jsonl");
  writeFileSync(empty, "");
  assert.equal(readTranscript(empty).usage, null, "a transcript with no message record");
});

test("a bound dispatch carries its transcript's model, effort and depth; an unbound one carries nulls", () => {
  const [d] = health(world({ agents: { a1: "usage" } }), { now: T0 + 3 * 60_000 });
  assert.deepEqual([d.state, d.model, d.effort, d.tokens], ["running", "claude-sonnet-5-5", "medium", 36_012]);
  const [bound] = health(world({ agents: { a1: "pending-tool" } }), { now: T0 + 3 * 60_000 });
  assert.deepEqual([bound.model, bound.effort, bound.tokens], [null, null, null], "a transcript with no usage record");
  const w = world({ agents: { a2: "usage" } });
  unrelate(w, "a2");
  const [unbound] = health(w, { now: T0 + 60_000 });
  assert.deepEqual([unbound.state, unbound.model, unbound.effort, unbound.tokens], ["unbound", null, null, null]);
});

test("a hold names its command by this plugin's own root, quoted so a root containing a space stays one word", async () => {
  const plugin = spacedPluginCopy();
  const spaced = await import(pathToFileURL(join(plugin, "src/execute/dispatch-health.mjs")).href);
  const backgroundTasks = [{ id: "b1", type: "shell", status: "running", command: 'node "/x/scripts/capture-evidence.mjs" --task 5 --phase after' }];
  const command = spaced.holdReason({ task: "5", holds: 1, backgroundTasks }).match(/`(node [^`]+)`/)[1];
  assert.equal(command, `node "${platform.toPosixPath(plugin)}/scripts/capture-evidence.mjs" --await --task 5 --phase after`);
});

// #540, #623: what src/execute/attempt-note.mjs tells the next attempt is read from the one that died.
test("readTranscript keeps the last thing the agent said, and an API error only where it ended the transcript", () => {
  const cutOff = readTranscript(FIX("api-error"));
  assert.deepEqual([cutOff.lastText, cutOff.endError], [null, cutOff.apiError], "the platform's error is not the agent's message");
  const said = readTranscript(FIX("final-text"));
  assert.deepEqual([typeof said.lastText, said.endError], ["string", null]);
  const recovered = join(makeTempDir("dispatch-health-recovered-"), "agent-r1.jsonl");
  writeFileSync(recovered, readFileSync(FIX("api-error"), "utf8").trimEnd() + "\n" + JSON.stringify({
    type: "assistant", timestamp: "2026-11-21T18:00:00.000Z", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Carrying on." }] },
  }) + "\n");
  const after = readTranscript(recovered);
  assert.deepEqual([after.lastText, after.endError, after.apiError === null], ["Carrying on.", null, false]);
});

const dispatchedAt = (retry, round = 0) =>
  `- [2026-10-28T08:0${retry}:00Z] task=5 event=dispatched outcome=model x ref=.devcycle/briefs/5-implementer.md key=5/dispatched/${round}/${retry}\n`;
const attemptsOf = (w) => unfinishedAttempts({ root: w.root, task: "5", env: w.env });
const secondAttempt = (w, record = { startedAt: "2026-10-28T08:01:00Z", sessionId: SID }) => {
  writeInto(w.root, ".devcycle/ledger.md", PREAMBLE + DISPATCHED + dispatchedAt(1));
  writeInto(w.root, ".devcycle/dispatch/5-implementer-0-1.json", JSON.stringify(record) + "\n");
};

test("unfinishedAttempts binds a dead dispatch whose record never got its agent id, and writes nothing back", () => {
  const w = world({ agents: { a1: "pending-tool" } });
  const attempts = attemptsOf(w);
  assert.equal(attempts.length, 1);
  const [only] = attempts;
  assert.deepEqual([only.round, only.retry, only.startedAt, only.launched, only.transcript.toolUses], [0, 0, "2026-10-28T08:00:00Z", true, 2]);
  assert.equal("agentId" in JSON.parse(readFileSync(join(w.root, ".devcycle/dispatch/5-implementer-0-0.json"), "utf8")), false);
});

test("unfinishedAttempts stops at the last dispatch that wrote its report, and an earlier round's report is not a later dispatch's", () => {
  const w = world({ agents: { a1: "handback" } });
  secondAttempt(w);
  const report = join(w.root, ".devcycle/reports/5.md");
  writeInto(w.root, ".devcycle/reports/5.md", "report\n");
  utimesSync(report, new Date(T0 + 30_000), new Date(T0 + 30_000));
  assert.deepEqual(attemptsOf(w).map((a) => a.retry), [1], "written before the second dispatch started");
  utimesSync(report, new Date(T0 + 90_000), new Date(T0 + 90_000));
  assert.deepEqual(attemptsOf(w), []);
});

test("unfinishedAttempts tells a dispatch that never launched from one whose transcript cannot be read", () => {
  const w = world({ agents: { a1: "pending-tool" } });
  secondAttempt(w);
  assert.deepEqual(attemptsOf(w).map((a) => [a.retry, a.launched]), [[1, false], [0, true]], "the second dispatch started after the only agent");
  // An agent that started after both belongs to the newest: the dispatch before it never launched.
  const late = agentFile(w, "a1");
  writeFileSync(late, readFileSync(late, "utf8").replaceAll("T08:00:0", "T08:01:0"));
  assert.deepEqual(attemptsOf(w).map((a) => [a.retry, a.launched]), [[1, true], [0, false]]);
  secondAttempt(w, { startedAt: "2026-10-28T08:01:00Z", sessionId: "gone" });
  assert.deepEqual(attemptsOf(w).map((a) => [a.retry, a.launched, a.transcript === null])[0], [1, null, true]);
});

test("the dispatch and health scripts do not import each other, directly or through another script", () => {
  const imports = (rel) => [...readFileSync(join(PLUGIN_DIR, rel), "utf8").matchAll(/^(?:import|export)\b[^;]*?from "(\.\.?\/[\w/.-]+\.mjs)";/gm)]
    .map((m) => posix.join(posix.dirname(rel), m[1]));
  const seen = new Set();
  const walk = (rel) => { if (!seen.has(rel)) { seen.add(rel); imports(rel).forEach(walk); } };
  walk("src/execute/dispatch-health.mjs");
  assert.ok(seen.has("src/execute/dispatch-paths.mjs"), "the walk follows imports");
  assert.ok(seen.has("src/core/jsonl.mjs"), "the walk follows imports into src/");
  assert.equal(seen.has("src/execute/task-dispatch.mjs"), false);
});

// The driver's watchdog and the session's own check can write at the same moment. The second writer is
// let in at the first write's first look at the ledger, unless the lock already keeps it out.
function writeTogether(t, path, writeFirst, writeSecond) {
  const readFile = fs.readFileSync;
  let second = null;
  t.after(() => {
    fs.readFileSync = readFile;
    syncBuiltinESMExports();
  });
  fs.readFileSync = (file, ...rest) => {
    const text = readFile(file, ...rest);
    if (file === path && !second && !existsSync(`${path}.lock`)) {
      second = {};
      second.answer = writeSecond();
    }
    return text;
  };
  syncBuiltinESMExports();
  const first = writeFirst();
  if (!second) second = { answer: writeSecond() };
  return [first, second.answer];
}
const implementerDeath = (path, n) => () =>
  recordDeath({ ledgerPath: path, task: "5", role: "implementer", round: 0, recordPath: `.devcycle/dispatch/5-implementer-0-${n}.json` });

test("two writers recording one death at the same moment leave one line and the one redispatch", (t) => {
  const path = ledger(["task=5 event=dispatched outcome=model x ref=.devcycle/briefs/5-implementer.md key=5/dispatched/0/0"]);
  const answers = writeTogether(t, path, implementerDeath(path, 0), implementerDeath(path, 0));
  assert.equal(ended(path).length, 1, readFileSync(path, "utf8"));
  assert.deepEqual(answers.map((a) => a.next), ["redispatch-implementer", "redispatch-implementer"]);
});

test("two writers recording two deaths at the same moment leave both lines, each with its own retry", (t) => {
  const path = ledger();
  writeTogether(t, path, implementerDeath(path, 0), implementerDeath(path, 1));
  assert.deepEqual(ended(path).map((l) => l.match(/key=(\S+)/)[1]), ["5/dispatch-ended/0/0", "5/dispatch-ended/0/1"], readFileSync(path, "utf8"));
});

test("two dead dispatches of one task and round are two lines, each with its own retry", () => {
  const path = ledger();
  for (const n of [0, 1]) recordDeath({ ledgerPath: path, task: "5", role: "implementer", round: 0, recordPath: `.devcycle/dispatch/5-implementer-0-${n}.json` });
  assert.deepEqual(ended(path).map((l) => l.match(/key=(\S+)/)[1]), ["5/dispatch-ended/0/0", "5/dispatch-ended/0/1"]);
});
