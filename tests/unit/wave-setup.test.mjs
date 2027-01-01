// src/execute/wave-setup.mjs: /devcycle:continue's execution resume path in one call. Each cycle is a
// throwaway git repo holding a state file, a plan and a ledger; the depth probe gets no session id or
// a fixture transcript root, so nothing here reads the real ~/.claude.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync,existsSync, mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { hostname } from "node:os";
import childProcess, { spawn, spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { gitInit, sh, slowTier, writeInto, sessionlessEnv } from "./helpers.mjs";
import { CURRENT_FORMAT, MIGRATIONS, settleFormat, stampFormat } from "../../scripts/cycle-format.mjs";
import { checkState } from "../../scripts/resume-check.mjs";
import { isLiveHolder } from "../../scripts/file-lock.mjs";
import { taskPosition } from "../../src/execute/wave-setup.mjs";
import { DRIVE_LOCK_REL, driveTokenHash } from "../../src/execute/drive-lock.mjs";
import { holderLiveness } from "../../src/execute/drive-result.mjs";
import { GATE_RETRIED_OUTCOME, gateHeldOutcome, gateNarrowedOutcome, RESET_OUTCOME } from "../../src/execute/task-ledger.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { parseLedgerLine } from "../../src/core/ledger.mjs";
import { hashSession, repoSlug } from "../../src/core/run-store.mjs";
import { reviewLoopId } from "../../scripts/review-loop.mjs";
import { ROOT, SCRIPT, KNOBS, DRIFTED, knobsWith, DRIVE_ROW, MANUAL_ROW, TOKEN, PLAN, entry, committed, keyed, positionOf, sha8, cycle, WALK, setup, driven, withLock, sessionEnv, overBudget, pastCeiling, withEmptyRuns, runEnd, ended, deadLock, stateOf } from "./wave-setup-harness.mjs";
import { RETRY_CAP } from "../../src/core/pure/retry-cap.mjs";

const UNPARSEABLE = "rejected (unparseable findings file: no verdict line)";
// A reset report an older ledger carries, for each role, and one past the cap the removed protocol had: a fresh attempt from the brief.
const RESET_ROWS = [
  [[keyed(2, "dispatched", "model fast", 0, 0), keyed(2, "report-received", `${RESET_OUTCOME} 1 of 2`, 0, 0, ".devcycle/briefs/2-implementer-continuation.md")],
    "reset-implementer", "redispatch-implementer"],
  [[keyed(2, "review-round", "model fast", 1, 0), keyed(2, "review-verdict", `${RESET_OUTCOME} 1 of 2`, 1, 0, ".devcycle/findings/2-continuation.md")],
    "reset-reviewer", "redispatch-reviewer"],
  [[keyed(2, "report-received", `${RESET_OUTCOME} 3 of 2`, 0, 2)], "reset-implementer", "redispatch-implementer"],
];

// Each ledger line a task can end on, its position and its next step.
const POSITION_ROWS = [
  [[], "not-dispatched", "dispatch-implementer"],
  [[entry(2, "dispatched", "implementer retry 0", ".devcycle/briefs/2-implementer.md")], "dispatched", "redispatch-implementer"],
  [[entry(2, "report-received", "complete", ".devcycle/reports/2.md")], "report-received", "dispatch-reviewer"],
  [[entry(2, "review-round", "round 1", ".devcycle/briefs/2-reviewer-round-1.md")], "review-round", "redispatch-reviewer"],
  [[entry(2, "review-verdict", "accepted")], "accepted", "commit"],
  [[entry(2, "review-verdict", "rejected (needs-changes)")], "rejected", "fix"],
  [[entry(2, "report-received", "rejected (intake bounce)", ".devcycle/findings/2-intake-0-0.md")], "intake-bounce", "fix"],
  [[entry(2, "report-received", "blocked", ".devcycle/reports/2.md")], "blocked", "needs-user"],
  [[entry(2, "review-verdict", "rejected (green gate: 3 failing)")], "rejected", "fix"],
  [[entry(2, "review-verdict", "rejected (missing findings file)", ".devcycle/findings/2-round-1.md")], "missing-findings", "redispatch-reviewer", "absent file"],
  [[entry(2, "review-verdict", UNPARSEABLE, ".devcycle/findings/2-round-1.md")], "missing-findings", "redispatch-reviewer", "no verdict line"],
  [[entry(2, "report-received", "rejected (missing report file)", ".devcycle/reports/2.md")], "missing-report", "redispatch-implementer"],
  [[entry(2, "review-verdict", "deferred (concurrent sibling edits)")], "deferred", "commit"],
  [[committed(2)], "committed", "done"],
  [[entry(2, "user-decision", "keep the residue")], "user-decision", "follow-decision"],
  ...RESET_ROWS,
];

test("a task's last ledger event decides its next action, most specific rule first", () => {
  for (const [lines, position, next, reason] of POSITION_ROWS)
    assert.deepEqual(taskPosition(lines.map(parseLedgerLine)), { position, next, ...(reason && { reason }) }, lines.join(" | ") || "no ledger line");
});

test("a third intake bounce, missing report or missing findings is a decision for the user, never another retry", () => {
  for (const [event, outcome] of [["report-received", "rejected (intake bounce)"], ["report-received", "rejected (missing report file)"],
    ["review-verdict", "rejected (missing findings file)"], ["review-verdict", UNPARSEABLE]]) {
    const lines = [parseLedgerLine(entry(2, event, outcome))];
    assert.notEqual(taskPosition(lines, { retries: () => RETRY_CAP }).next, "needs-user", `${outcome}: retry ${RETRY_CAP} is still allowed`);
    assert.deepEqual(taskPosition(lines, { retries: () => RETRY_CAP + 1 }), { position: "retry-cap", next: "needs-user" }, outcome);
  }
  const c = cycle({ ledger: [committed(1), ...[1, 2, 3].map((n) =>
    entry(2, "review-verdict", "rejected (missing findings file)", `.devcycle/findings/2-round-${n}.md`))] });
  assert.deepEqual(positionOf(setup(c).tasks[1]), { task: "2", position: "retry-cap", next: "needs-user" });
});

test("absent and unparseable findings files share one retry cap", () => {
  const seen = [];
  const lines = [entry(2, "review-verdict", "rejected (unparseable findings file: no verdict line)", ".devcycle/findings/2-round-1.md")].map(parseLedgerLine);
  const position = taskPosition(lines, { retries: (match) => { seen.push(match); return RETRY_CAP + 1; } });
  assert.deepEqual(position, { position: "retry-cap", next: "needs-user" });
  assert.equal(typeof seen[0], "function", "the cap counts through the no-verdict predicate");
  assert.equal(seen[0]("rejected (missing findings file)"), true);
});

test("an exhausted-unresolved loop is pending until a decision of that task names its loop id; drive and config decisions never clear it", () => {
  const c = cycle({ ledger: [committed(1), keyed(2, "review-verdict", "rejected", 3, 2, ".devcycle/findings/2-round-3.md")] });
  writeInto(c.repo, `.devcycle/findings/${reviewLoopId(2)}-status.md`, "status: exhausted-unresolved rounds: 3/3 residue: 2 carried-to: none\n");
  let r = setup(c);
  assert.deepEqual(r.pendingDecision, { task: "2", loopId: "task-2-review" });
  assert.deepEqual(positionOf(r.tasks[1]), { task: "2", position: "exhausted-unresolved", next: "needs-user" });
  appendFileSync(c.ledgerPath, entry("config", "user-decision", "knobs changed mid-cycle: task-2-review", ".devcycle/state.md") + "\n");
  appendFileSync(c.ledgerPath, entry("drive", "user-decision", "unattended (model=x) task-2-review", ".devcycle/state.md") + "\n");
  assert.deepEqual(setup(c).pendingDecision, { task: "2", loopId: "task-2-review" });
  appendFileSync(c.ledgerPath, entry(2, "user-decision", "carry the residue of task-2-review to an issue") + "\n");
  r = setup(c);
  assert.equal(r.pendingDecision, null);
  assert.deepEqual(positionOf(r.tasks[1]), { task: "2", position: "user-decision", next: "follow-decision" });
});

// The status file carries no time, but every exhaustion is a rejection line in the ledger: one after
// the latest decision naming the loop is an exhaustion that decision never saw.
test("a review loop exhausted again after the user's decision is pending again; a missing findings file is no exhaustion", () => {
  const c = cycle({ ledger: [committed(1), keyed(2, "review-verdict", "rejected", 3, 2, ".devcycle/findings/2-round-3.md"),
    entry(2, "user-decision", "one more round for task-2-review")] });
  writeInto(c.repo, `.devcycle/findings/${reviewLoopId(2)}-status.md`, "status: exhausted-unresolved rounds: 3/3 residue: 2 carried-to: none\n");
  appendFileSync(c.ledgerPath, [
    keyed(2, "review-round", "round 4", 4, 3),
    keyed(2, "review-verdict", "rejected (missing findings file)", 4, 3, ".devcycle/findings/2-round-4.md"),
    keyed(2, "review-round", "round 4", 4, 4),
    keyed(2, "review-verdict", "accepted", 4, 4, ".devcycle/findings/2-round-4.md"),
  ].join("\n") + "\n");
  assert.equal(setup(c).pendingDecision, null);
  appendFileSync(c.ledgerPath, keyed(2, "review-verdict", "rejected (green gate: exit 1)", 4, 5, ".devcycle/evidence/2-gate.txt") + "\n");
  const r = setup(c);
  assert.deepEqual(r.pendingDecision, { task: "2", loopId: "task-2-review" });
  assert.deepEqual(positionOf(r.tasks[1]), { task: "2", position: "exhausted-unresolved", next: "needs-user" });
});

// Task ids restart every cycle and the status file is keyed by task id alone, so one a same-numbered
// task of an earlier cycle left stands for no rejection in this cycle's ledger: no decision is pending.
test("an exhausted-unresolved status with no rejection past the round cap in this cycle's ledger is an earlier cycle's", () => {
  for (const [line, position, next] of [
    [keyed(2, "review-verdict", "accepted", 1, 0, ".devcycle/findings/2-round-1.md"), "accepted", "commit"],
    [keyed(2, "review-verdict", "rejected", 2, 1, ".devcycle/findings/2-round-2.md"), "rejected", "fix"],
  ]) {
    const c = cycle({ ledger: [committed(1), line] });
    writeInto(c.repo, `.devcycle/findings/${reviewLoopId(2)}-status.md`, "status: exhausted-unresolved rounds: 3/3 residue: 2 carried-to: none\n");
    const r = setup(c);
    assert.equal(r.pendingDecision, null, position);
    assert.deepEqual(positionOf(r.tasks[1]), { task: "2", position, next });
  }
});

test("the current wave is the first with uncommitted work; dispatchable tasks carry their brief inputs once their dependencies are committed", () => {
  const fresh = setup(cycle());
  assert.equal(fresh.wave, 1);
  assert.deepEqual(fresh.dispatchable.map((d) => [d.task, d.testCmd]), [["1", "node --test tests/a.test.mjs"], ["2", "node --test tests/b.test.mjs"]]);
  assert.match(fresh.entryLines[0], /^entry: .*playbooks[\\/]executing-waves\.md$/);

  const first = setup(cycle({ ledger: [committed(1)] }));
  assert.deepEqual([first.ok, first.action, first.wave, first.appended], [true, "resume", 1, []]);
  assert.deepEqual(first.tasks.map(positionOf), [{ task: "1", position: "committed", next: "done" }, { task: "2", position: "not-dispatched", next: "dispatch-implementer" }]);
  assert.deepEqual(first.dispatchable, [{ task: "2", files: ["src/b.mjs", "tests/b.test.mjs"], evidence: "green-green (behavior-preserving)",
    evidenceClass: "green-green", testCmd: "node --test tests/b.test.mjs", gateCmd: null, dependencies: [], mapRow: { wave: 1, tasks: [1, 2] } }]);

  const second = setup(cycle({ ledger: [committed(1), committed(2)] }));
  assert.equal(second.wave, 2);
  assert.deepEqual(second.dispatchable, [{ task: "3", files: ["src/a.mjs"], evidence: "convention (`node scripts/validate.mjs`)",
    evidenceClass: "convention", testCmd: null, gateCmd: "node scripts/validate.mjs", dependencies: ["1", "2"], mapRow: { wave: 2, tasks: [3] } }]);

  const done = setup(cycle({ ledger: [1, 2, 3].map(committed) }));
  assert.deepEqual([done.wave, done.tasks, done.dispatchable, done.pendingDecision], [null, [], [], null]);
});

test("every uncommitted task carries its gate command: the header gate for a test-class task, its parenthetical for a convention one", () => {
  const gated = PLAN.replace("# Fixture plan\n", "# Fixture plan\n\n**Verification gate:** `npm run gate`\n");
  const fresh = setup(cycle({ plan: gated }));
  assert.deepEqual(fresh.dispatchable.map((d) => [d.task, d.gateCmd, d.testCmd]),
    [["1", "npm run gate", "node --test tests/a.test.mjs"], ["2", "npm run gate", "node --test tests/b.test.mjs"]]);
  const second = setup(cycle({ plan: gated, ledger: [committed(1), committed(2)] }));
  assert.equal(second.tasks[0].gateCmd, "node scripts/validate.mjs");
  const ungated = setup(cycle());
  assert.deepEqual(ungated.tasks.map((t) => t.gateCmd), [null, null]);
});

// Steps 5 and 6 need a task's evidence class, test command and review round whatever step it resumes
// at, not only when an implementer is next.
test("every uncommitted task carries its brief inputs and the round its next review takes", () => {
  const inputs = (t) => [t.task, t.next, t.evidenceClass, t.testCmd, t.reviewRound];
  const round1 = entry(1, "review-round", "round 1");
  const reviewing = setup(cycle({ ledger: [entry(1, "report-received", "complete"), round1,
    entry(2, "review-round", "round 1"), entry(2, "review-verdict", "accepted")] }));
  assert.deepEqual(reviewing.tasks.map(inputs), [
    ["1", "redispatch-reviewer", "red-green", "node --test tests/a.test.mjs", 1],
    ["2", "commit", "green-green", "node --test tests/b.test.mjs", 2],
  ]);
  assert.deepEqual(reviewing.tasks[0].files, ["src/a.mjs", "tests/a.test.mjs"]);
  assert.equal(reviewing.tasks[1].evidence, "green-green (behavior-preserving)");
  const missing = entry(1, "review-verdict", "rejected (missing findings file)");
  const gateFail = entry(2, "review-verdict", "rejected (green gate: exit 1)");
  const later = setup(cycle({ ledger: [round1, missing, entry(2, "review-round", "round 1"), entry(2, "review-verdict", "accepted"), gateFail,
    entry(2, "report-received", "complete")] }));
  assert.deepEqual(later.tasks.map(inputs), [
    ["1", "redispatch-reviewer", "red-green", "node --test tests/a.test.mjs", 1],
    ["2", "dispatch-reviewer", "green-green", "node --test tests/b.test.mjs", 2],
  ], "a missing findings file keeps its round open; a green-gate rejection closes it");
  const deferred = setup(cycle({ ledger: [committed(1), entry(2, "review-verdict", "deferred (concurrent sibling edits)")] }));
  assert.deepEqual(deferred.tasks.map(inputs), [["1", "done", undefined, undefined, undefined],
    ["2", "commit", "green-green", "node --test tests/b.test.mjs", 1]]);
});

// playbooks/executing-waves.md § Wave formation: a task is ready once its dependencies are committed,
// whatever Map wave lists it, and never runs beside a task holding one of its files.
test("a later Map wave's task joins the current wave once its dependencies are committed, unless a task holding one of its files is ahead of it", () => {
  const plan = PLAN.split("## Dispatch Map")[0] + [
    "### Task 4: Early", "**Files:**", "- Create: src/c.mjs", "**Interfaces:** none", "**Dependencies:** Task 1 committed",
    "**Evidence:** red-green", "**Quality constraints:** none", "**Lessons:**", "",
    "### Task 5: Overlapping", "**Files:**", "- Modify: src/b.mjs", "**Interfaces:** none", "**Dependencies:** Task 1 committed",
    "**Evidence:** red-green", "**Quality constraints:** none", "**Lessons:**", "",
    "## Dispatch Map", "", "- Wave 1: Task 1, Task 2", "- Wave 2: Task 3, Task 4, Task 5 (Task 3 needs Tasks 1+2; Tasks 4 and 5 need Task 1)", "",
  ].join("\n");
  const waiting = setup(cycle({ plan, ledger: [committed(1)] }));
  assert.equal(waiting.wave, 1);
  assert.deepEqual(waiting.tasks.map((t) => [t.task, t.position]),
    [["1", "committed"], ["2", "not-dispatched"], ["4", "not-dispatched"], ["5", "not-dispatched"]]);
  assert.deepEqual(waiting.dispatchable.map((d) => [d.task, d.mapRow.wave]), [["2", 1], ["4", 2]], "Task 5 waits: Task 2 goes first on src/b.mjs");
  const running = setup(cycle({ plan, ledger: [committed(1), entry(2, "dispatched", "implementer retry 0")] }));
  assert.deepEqual(running.dispatchable.map((d) => d.task), ["2", "4"], "Task 5 waits while Task 2 is in flight on src/b.mjs");
  const after = setup(cycle({ plan, ledger: [committed(1), committed(2)] }));
  assert.deepEqual([after.wave, after.dispatchable.map((d) => d.task)], [2, ["3", "4", "5"]]);
});

test("a ledger whose Plan: header names another plan is a previous cycle's: none of its lines counts", () => {
  const r = setup(cycle({ ledger: [committed(1), committed(2)], planHeader: "docs/old-plan.md" }));
  assert.equal(r.wave, 1);
  assert.deepEqual(r.tasks.map((t) => t.position), ["not-dispatched", "not-dispatched"]);
});

// references/resume.md § The state file: a ledger whose Run: names another run is a previous cycle's
// slot even under the same plan path, so no position, overview count or opt-in is read from it.
test("a ledger whose Run: header names another run is a previous cycle's: stale, and none of its lines counts", () => {
  const optIn = entry("drive", "user-decision", "unattended (model=claude-haiku-4-5)", ".devcycle/state.md");
  const stale = setup(cycle({ ledger: [committed(1), optIn], runHeader: "00000000000000b2" }));
  assert.deepEqual([stale.ledgerSlot, stale.overview.committed, stale.overview.nextWave, stale.drive.optInLogged], ["stale", 0, 1, false]);
  assert.deepEqual(stale.tasks.map(positionOf), [{ task: "1", position: "not-dispatched", next: "dispatch-implementer" },
    { task: "2", position: "not-dispatched", next: "dispatch-implementer" }]);
  const own = setup(cycle({ ledger: [committed(1), optIn], runHeader: "00000000000000a1" }));
  assert.deepEqual([own.ledgerSlot, own.overview.committed, own.drive.optInLogged, own.tasks[0].position], ["fresh", 1, true, "committed"]);
});

// The events come from the ledger's own line format, so one added there needs a position here.
test("every ledger event has a position, and references/resume.md says what each next step asks for", () => {
  const events = readFileSync(join(ROOT, "references/ledger.md"), "utf8").match(/ event=<([a-z|-]+)> /)?.[1].split("|") ?? [];
  assert.ok(events.includes("user-decision"), `references/ledger.md's line format no longer lists its events: ${events}`);
  const outcomes = { "dispatch-ended": "without output (implementer)", "review-verdict": "accepted" };
  for (const event of events) assert.notEqual(taskPosition([{ task: "2", event, outcome: outcomes[event] ?? "x" }]).position, "unknown", event);
  const documented = readFileSync(join(ROOT, "references/resume.md"), "utf8")
    .split("\n## Resuming a wave's per-task position\n")[1]?.split("\n## ")[0].match(/(?<=^\| `)[a-z-]+(?=` \|)/gm)?.filter((step) => step !== "next") ?? [];
  assert.deepEqual(["done", ...documented].sort(), [...new Set([...POSITION_ROWS.map(([, , next]) => next), "implement"])].sort());
});

test("knob drift compares the recorded knobs: line with the fresh one; a matching knobs-declined row is flagged", () => {
  const c = cycle({ state: [`- ${KNOBS}`] });
  const r = setup(c, { knobsLine: DRIFTED });
  assert.deepEqual(r.knobDrift, ["gitPolicy: local-commits-only → open-pr"]);
  assert.equal(r.state.knobsLine, KNOBS.replace(/^knobs: /, ""));
  assert.equal(r.state.knobsDeclined, false);
  assert.deepEqual(setup(c, { knobsLine: KNOBS }).knobDrift, []);
  const declined = cycle({ state: [`- ${KNOBS}`, `- knobs-declined: ${DRIFTED.replace(/^knobs: /, "")}`] });
  assert.equal(setup(declined, { knobsLine: DRIFTED }).state.knobsDeclined, true);
  const unrecorded = setup(cycle(), { knobsLine: DRIFTED });
  assert.deepEqual([unrecorded.knobDrift, unrecorded.state.knobsLine], [[], null]);
});

test("a knobs-declined row holding a retired planningStrategy still matches the fresh line: no question, no knob-drift stop", () => {
  for (const retired of ["grouped", "status-quo"]) {
    const row = DRIFTED.replace(/^knobs: /, "").replace("planningStrategy=auto", `planningStrategy=${retired}`);
    const c = cycle({ state: [DRIVE_ROW, `- ${KNOBS}`, `- knobs-declined: ${row}`] });
    assert.equal(setup(c, { knobsLine: DRIFTED }).state.knobsDeclined, true, retired);
    withLock(c, () => {
      const r = driven(c, { knobsLine: DRIFTED });
      assert.deepEqual([r.action, r.stopReason], ["resume", undefined], retired);
    });
  }
});

test("the branch verdict: on the recorded topic branch, on another branch, or a recorded default branch", () => {
  const c = cycle();
  assert.deepEqual(setup(c).branch, { recorded: "feat/x", current: "feat/x", verdict: "ok" });
  sh("git", ["checkout", "-q", "main"], { cwd: c.repo });
  assert.deepEqual(setup(c).branch, { recorded: "feat/x", current: "main", verdict: "switch-needed" });
  assert.equal(setup(cycle({ branch: "main" })).branch.verdict, "integration");
});

test("the depth band and the rule's answer ride along; neither stops a manual resume", () => withEmptyRuns(() => {
  const c = cycle();
  const unknown = setup(c);
  assert.deepEqual([unknown.depth.band, unknown.depth.tokens, unknown.depth.reset, unknown.depthBand, unknown.action],
    ["unknown", null, { action: "unknown", rule: "unknown" }, "unknown", "resume"]);
  const deep = setup(c, { env: overBudget(c.repo) });
  assert.deepEqual([deep.depth.band, deep.depth.tokens, deep.depthBand, deep.action], ["over-budget", 152340, "over-budget", "resume"]);
  assert.deepEqual([deep.depth.reset.action, deep.depth.reset.rule, deep.depth.reset.resetCostSource], ["continue", "cost", "fallback"]);
  const ceiling = setup(c, { env: pastCeiling(c.repo) });
  assert.deepEqual([ceiling.depth.reset.action, ceiling.depth.reset.rule, ceiling.action], ["reset", "ceiling", "resume"]);
}));

test("manual stops: another checkout's file, a stale file; a live driver on this state file is attached to, not a stop", () => {
  const foreign = setup(cycle({ root: "/nowhere/else" }));
  assert.deepEqual([foreign.action, foreign.stopReason], ["stop", "foreign-state"]);
  const planning = cycle();
  writeFileSync(planning.statePath, readFileSync(planning.statePath, "utf8").replace("- stage: execution", "- stage: planning"));
  assert.deepEqual([setup(planning).stopReason, setup(planning).stopDetail], ["resume-check", "the state file is at stage planning, not execution"]);
  const stale = setup(cycle({ state: ["- spec: docs/gone.md"] }));
  assert.deepEqual([stale.action, stale.stopReason], ["stop", "resume-check"]);
  assert.match(stale.stopDetail, /spec: recorded artifact does not exist on disk: docs\/gone\.md/);
  const c = cycle();
  withLock(c, (lock) => {
    const r = setup(c);
    assert.deepEqual([r.action, r.stopReason, r.drive.action, r.drive.lock], ["drive", undefined, "attach", { pid: process.pid, log: lock.log }]);
  });
  withLock(c, () => {
    const r = setup(c, { knobsLine: KNOBS });
    assert.deepEqual([r.action, r.drive.action, r.drive.result.running], ["drive", "ask", false]);
  }, join(c.repo, ".devcycle", "other-state.md"));
});

test("overview: waves, tasks and committed counts from the Dispatch Map, for parallel waves and for single-task waves", () => {
  const parallel = setup(cycle({ ledger: [committed(1)] }));
  assert.deepEqual(parallel.overview, { waves: 2, tasks: 3, committed: 1, nextWave: 1,
    perWave: [{ wave: 1, tasks: ["1", "2"], committed: 1 }, { wave: 2, tasks: ["3"], committed: 0 }] });
  const plan = PLAN.split("## Dispatch Map")[0] + ["## Dispatch Map", "", "- Wave 1: Task 1", "- Wave 2: Task 2",
    "- Wave 3: Task 3 (needs Tasks 1+2 committed)", ""].join("\n");
  const serial = setup(cycle({ plan, ledger: [committed(1), committed(2)] }));
  assert.deepEqual(serial.overview, { waves: 3, tasks: 3, committed: 2, nextWave: 3,
    perWave: [{ wave: 1, tasks: ["1"], committed: 1 }, { wave: 2, tasks: ["2"], committed: 1 }, { wave: 3, tasks: ["3"], committed: 0 }] });
  const done = setup(cycle({ ledger: [1, 2, 3].map(committed) }));
  assert.deepEqual([done.overview.committed, done.overview.nextWave], [3, null]);
});

const CURRENT_ROW = new RegExp(`^- format: ${CURRENT_FORMAT}$`, "m");

test("format: an older cycle gains the row silently and resumes where it was", () => {
  const c = cycle({ ledger: [committed(1)] });
  const r = setup(c);
  assert.equal(r.action, "resume");
  assert.deepEqual([r.formatReport, r.formatQuestion], [[], null]);
  assert.match(stateOf(c), CURRENT_ROW);
  assert.equal(r.overview.committed, 1);
});

test("format: a headerless ledger asks, then keeps progress on yes", () => {
  const c = cycle();
  writeFileSync(c.ledgerPath, `${committed(1)}\n${committed(2)}\n`);
  const asked = setup(c);
  assert.match(asked.formatQuestion, /2 events/);
  assert.equal(asked.overview.committed, 0, "before the answer the ledger still reads as another cycle's");
  assert.doesNotMatch(stateOf(c), /^- format:/m);
  const yes = setup(c, { formatAnswer: "yes" });
  assert.equal(yes.formatQuestion, null);
  assert.equal(yes.overview.committed, 2);
});

test("format: an unbackticked header is normalized and the migrated position is the one returned", () => {
  const c = cycle();
  writeFileSync(c.ledgerPath, `Plan: docs/plan.md\n\n${committed(1)}\n`);
  const r = setup(c);
  assert.equal(r.overview.committed, 1);
  assert.equal(r.ledgerSlot, "fresh");
  assert.ok(r.formatReport.some((l) => l.includes("ledger.md")));
});

test("format: another session migrating between the first read and the format check cannot leave a stale position", () => {
  const c = cycle();
  writeFileSync(c.ledgerPath, `Plan: docs/plan.md\n\n${committed(1)}\n`);
  // The token is read after the cycle's first read and before the format check: the session
  // that wins the race finishes its whole migration in that gap.
  let migrated = false;
  const env = { get DEVCYCLE_DRIVE_TOKEN() {
    if (!migrated) {
      migrated = true;
      assert.equal(settleFormat(c.statePath, { checked: checkState(c.statePath) }).status, "migrated");
    }
    return undefined;
  } };
  const r = setup(c, { env });
  assert.ok(migrated, "control: the other session's migration ran in the gap");
  assert.equal(r.overview.committed, 1, "the position is the migrated ledger's, not an unreadable one's");
  assert.equal(r.ledgerSlot, "fresh");
  assert.deepEqual(r.formatReport, []);
});

// An unrelated write to state.md between the first read and the format check: the re-read it forces
// refreshes the data and never discards what the format check decided.
function unrelatedStateWriteInTheGap(c) {
  let written = false;
  const env = { get DEVCYCLE_DRIVE_TOKEN() {
    if (!written) {
      written = true;
      appendFileSync(c.statePath, "- note: written by another session\n");
    }
    return undefined;
  } };
  return { env, wasWritten: () => written };
}

test("format: a headerless ledger's question survives an unrelated state.md write in the gap", () => {
  const c = cycle();
  writeFileSync(c.ledgerPath, `${committed(1)}\n${committed(2)}\n`);
  const gap = unrelatedStateWriteInTheGap(c);
  const r = setup(c, { env: gap.env });
  assert.ok(gap.wasWritten(), "control: state.md changed in the gap");
  assert.match(r.formatQuestion, /2 events/);
  assert.equal(r.overview.committed, 0, "before the answer the ledger still reads as another cycle's");
  assert.doesNotMatch(stateOf(c), /^- format:/m);
});

test("format: beside a running driver the attach report survives an unrelated state.md write in the gap", () => {
  const c = cycle({ state: [DRIVE_ROW], ledger: [] });
  withLock(c, () => {
    const gap = unrelatedStateWriteInTheGap(c);
    const r = setup(c, { env: gap.env });
    assert.ok(gap.wasWritten(), "control: state.md changed in the gap");
    assert.equal(r.drive.action, "attach");
    assert.ok(r.formatReport.length > 0, "the interactive resume still says why nothing was migrated");
    assert.doesNotMatch(stateOf(c), /^- format:/m);
  });
});

test("format: files newer than the plugin stop with cycle-format, unchanged", () => {
  const c = cycle({ state: ["- format: 999"] });
  const before = stateOf(c);
  const r = setup(c);
  assert.deepEqual([r.action, r.stopReason], ["stop", "cycle-format"]);
  assert.match(r.stopDetail, /claude plugin update devcycle@devcycle/);
  assert.equal(stateOf(c), before);
});

test("format: a foreign file is reported as foreign and never stamped", () => {
  const c = cycle({ root: "/elsewhere" });
  assert.equal(setup(c).stopReason, "foreign-state");
  assert.doesNotMatch(stateOf(c), /^- format:/m);
});

// MIGRATIONS holds no stage rename in production, so the step a test needs is put there and taken out again.
function withStageRename(from, to, fn) {
  const step = MIGRATIONS.find((m) => m.from === 0);
  const renames = step.renames;
  step.renames = { [from]: to };
  try {
    return fn();
  } finally {
    step.renames = renames;
  }
}
const retired = (c) => writeFileSync(c.statePath, stateOf(c).replace("- stage: execution", "- stage: retired-stage"));

test("format: a stage a pending migration renames to execution is migrated first, then resumes", () => {
  withStageRename("retired-stage", "execution", () => {
    const c = cycle({ ledger: [committed(1)] });
    retired(c);
    const r = setup(c);
    assert.equal(r.action, "resume", r.stopDetail);
    assert.equal(r.state.stage, "execution");
    assert.match(r.formatReport.join("\n"), /retired-stage is now execution/);
    assert.match(stateOf(c), /^- stage: execution$/m);
    assert.match(stateOf(c), CURRENT_ROW);
    assert.equal(r.overview.committed, 1);
  });
});

test("format: a driven session migrates a renamed stage before it reads it, once its own gates pass", () => {
  withStageRename("retired-stage", "execution", () => {
    const c = cycle({ state: [DRIVE_ROW], ledger: [] });
    retired(c);
    withLock(c, () => {
      const r = driven(c);
      assert.equal(r.action, "resume", r.stopDetail);
      assert.equal(r.state.stage, "execution");
    });
    const mismatched = cycle({ state: [DRIVE_ROW], ledger: [] });
    retired(mismatched);
    withLock(mismatched, () => {
      const r = driven(mismatched, { pluginVersion: "9.9.9" });
      assert.equal(r.stopReason, "plugin-updated");
    });
    assert.match(stateOf(mismatched), /^- stage: retired-stage$/m, "a mismatched session migrated nothing");
    assert.doesNotMatch(stateOf(mismatched), /^- format:/m);
  });
});

test("format: a current-format cycle is read exactly as before, and its file is not touched", () => {
  const c = cycle({ state: [`- format: ${CURRENT_FORMAT}`], ledger: [committed(1)] });
  const before = stateOf(c);
  const r = setup(c);
  assert.equal(r.action, "resume");
  assert.deepEqual([r.formatReport, r.formatQuestion], [[], null]);
  assert.equal(r.overview.committed, 1);
  assert.equal(stateOf(c), before);
});

test("format: a driven session migrates under its own driver, and a driven question stops needs-user", () => {
  const plain = cycle({ state: [DRIVE_ROW], ledger: [] });
  withLock(plain, () => assert.notEqual(driven(plain).stopReason, "cycle-format"));
  assert.match(stateOf(plain), CURRENT_ROW);

  const headerless = cycle({ state: [DRIVE_ROW] });
  writeFileSync(headerless.ledgerPath, `${committed(1)}\n`);
  withLock(headerless, () => {
    const q = driven(headerless);
    assert.deepEqual([q.action, q.stopReason], ["stop", "needs-user"]);
    assert.match(q.stopDetail, /1 events/);
  });
});

test("format: a typed --drive with no token is refused before any migration", () => {
  const c = cycle();
  assert.equal(setup(c, { drive: true }).stopReason, "no-driver");
  assert.doesNotMatch(stateOf(c), /^- format:/m);
});

test("cli: one JSON object on stdout; a usage error exits 2, a state file outside git exits 3", () => {
  const home = makeTempDir("wave-setup-home-");
  const env = sessionlessEnv(home);
  const run = (args, opts = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: "utf8", ...opts });
  const c = cycle({ ledger: [committed(1)] });
  const ok = run(["--state", c.statePath, "--knobs", WALK], { cwd: c.repo });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trim().split("\n").length, 1);
  const out = JSON.parse(ok.stdout);
  assert.deepEqual([out.ok, out.action, out.wave, out.appended, out.depthBand], [true, "resume", 1, [], "unknown"]);
  for (const args of [[], ["--state"], ["--state", c.statePath, "--bogus"], ["--state", c.statePath, "--format-answer", "maybe"]]) {
    const r = run(args, { cwd: c.repo });
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stdout}`);
    const usage = JSON.parse(r.stdout);
    assert.deepEqual([usage.ok, usage.action], [false, "usage-error"]);
    assert.match(usage.error, /^wave-setup: /);
  }
  const outside = makeTempDir("wave-setup-nogit-");
  const state = writeInto(outside, ".devcycle/state.md", "# devcycle state\n- stage: execution\n");
  const r = run(["--state", state], { cwd: outside, env: { ...env, GIT_CEILING_DIRECTORIES: dirname(outside) } });
  assert.equal(r.status, 3, r.stdout);
  const failure = JSON.parse(r.stdout);
  assert.deepEqual([failure.ok, failure.action], [false, "environment-error"]);
  assert.match(failure.error, /not a git repository/);
});

test("cli: a state file one level too high in a repository still exits 3 when the directory above the repository is in none", () => {
  const parent = makeTempDir("wave-setup-nogit-");
  const repo = join(parent, "repo");
  mkdirSync(repo);
  gitInit(repo);
  const state = writeInto(repo, "state.md", "# devcycle state\n- stage: execution\n");
  const env = { ...sessionlessEnv(makeTempDir("wave-setup-home-")), GIT_CEILING_DIRECTORIES: dirname(parent) };
  const r = spawnSync(process.execPath, [SCRIPT, "--state", state], { cwd: repo, env, encoding: "utf8" });
  assert.equal(r.status, 3, r.stdout);
  const failure = JSON.parse(r.stdout);
  assert.deepEqual([failure.ok, failure.action, failure.error], [false, "environment-error", `wave-setup: not a git repository: ${parent}`]);
});

test("ledgerSlot: stale for another plan's ledger or orphaned per-task files, fresh otherwise, under --drive too", () => {
  assert.equal(setup(cycle({ ledger: [] })).ledgerSlot, "fresh");
  assert.equal(setup(cycle()).ledgerSlot, "fresh");
  assert.equal(setup(cycle({ ledger: [], planHeader: "docs/old-plan.md" })).ledgerSlot, "stale");
  const orphaned = cycle();
  writeInto(orphaned.repo, ".devcycle/evidence/1-red.txt", "red\n");
  assert.equal(setup(orphaned).ledgerSlot, "stale");
  const c = cycle({ ledger: [], planHeader: "docs/old-plan.md", state: [DRIVE_ROW] });
  const r = withLock(c, () => driven(c));
  assert.equal(r.action, "resume");
  assert.equal(r.ledgerSlot, "stale");
});

// The hooks module joins a session to its run only on a main-loop Bash call carrying the session
// append (hooks/devcycle-mod.mjs `appendsSessionRow`; tests/mod/guard.test.ts pins the join). An
// append folded into wave-setup would never be seen, and agent tracing and the subagent governor
// would silently stay off.
test("continue keeps the session append as its own call beside wave-setup, and wave-setup never appends one", () => {
  const section = readFileSync(join(ROOT, "references/resume.md"), "utf8").split("\n## Execution resume\n")[1]?.split("\n## ")[0] ?? "";
  assert.ok(section.includes("src/execute/wave-setup.mjs"), "references/resume.md § Execution resume no longer runs wave-setup.mjs");
  const spans = [...section.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const appends = spans.filter((s) => /run-record\.mjs append .*--kind session/.test(s));
  assert.equal(appends.length, 1, "§ Execution resume must carry exactly one --kind session append");
  assert.ok(!appends[0].includes("wave-setup"), "the session append is folded into the wave-setup call");
  assert.ok(spans.filter((s) => s.includes("wave-setup.mjs")).every((s) => !s.includes("--kind session")));
  const source = readFileSync(SCRIPT, "utf8");
  assert.ok(!source.includes("--kind session") && !source.includes("run-record"), "src/execute/wave-setup.mjs appends or names the session row");
});

test("handoff: the row is carried, and the not-ready question is asked only where no other question or driver owns the session", () => {
  const PENDING = "- handoff: pending 2026-10-16T10:00:00Z";
  assert.deepEqual(setup(cycle()).handoff, { state: "ready", stamp: null, ask: false, uncontrolled: null }, "no row reads as ready");
  assert.deepEqual(setup(cycle({ state: ["- handoff: ready 2026-10-16T11:00:00Z"] })).handoff, { state: "ready", stamp: "2026-10-16T11:00:00Z", ask: false, uncontrolled: null });
  assert.deepEqual(setup(cycle({ state: [PENDING] })).handoff, { state: "pending", stamp: "2026-10-16T10:00:00Z", ask: true, uncontrolled: { since: "unknown", label: "unknown" } });
  assert.equal(setup(cycle({ state: [PENDING] }), { knobsLine: knobsWith("manual") }).handoff.ask, true);
  assert.equal(setup(cycle({ state: [PENDING, DRIVE_ROW] })).handoff.ask, true, "a start with no driver end yet still asks");
  const restart = setup(ended(cycle({ state: [PENDING, DRIVE_ROW] }), runEnd("interrupted", { code: 130 })));
  assert.deepEqual([restart.drive.action, restart.handoff.ask], ["start", false], "a recorded driver end asks its own question");
  const gate = setup(ended(cycle({ state: [PENDING, DRIVE_ROW] }), runEnd("stalled", { code: 5 })));
  assert.deepEqual([gate.drive.action, gate.handoff.ask], ["gate", false]);
  const c = cycle({ state: [PENDING, DRIVE_ROW] });
  withLock(c, () => {
    const attach = setup(c);
    assert.deepEqual([attach.drive.action, attach.handoff.ask], ["attach", false]);
    assert.equal(driven(c).handoff.ask, false, "a driven session never asks");
  });
});

test("handoff.uncontrolled carries the uncontrolled stop's stamp and label only where the not-ready question is asked", () => {
  const PENDING = "- handoff: pending 2026-10-16T10:00:00Z";
  const UPDATED = "- updated: 2026-10-16T09:00:00Z";
  assert.deepEqual(setup(cycle({ state: [PENDING, UPDATED] })).handoff.uncontrolled, { since: "2026-10-16T09:00:00Z", label: "unknown" }, "no session recorded: dated by updated:");
  // The run record names an earlier session whose transcript ended on a usage limit.
  const c = cycle({ state: [PENDING, UPDATED] });
  const runs = makeTempDir("wave-setup-runs-");
  const before = process.env.DEVCYCLE_RUNS_DIR;
  process.env.DEVCYCLE_RUNS_DIR = runs;
  try {
    const record = join(runs, repoSlug(gitToplevel(c.repo)), "00000000000000a1.jsonl");
    mkdirSync(dirname(record), { recursive: true });
    writeFileSync(record, `${JSON.stringify({ kind: "session", sessionHash: hashSession("sess-last") })}\n`);
    const config = makeTempDir("wave-setup-config-");
    mkdirSync(join(config, "projects", "-repo"), { recursive: true });
    const fixture = fileURLToPath(new URL("../fixtures/dispatch-health/api-error.jsonl", import.meta.url));
    const transcript = join(config, "projects", "-repo", "sess-last.jsonl");
    writeFileSync(transcript, readFileSync(fixture, "utf8"));
    utimesSync(transcript, new Date(Date.now() - 60 * 60_000), new Date(Date.now() - 60 * 60_000));
    const stamp = new Date(JSON.parse(readFileSync(fixture, "utf8").trim().split("\n").at(-1)).timestamp).toISOString().replace(/\.\d{3}Z$/, "Z");
    assert.deepEqual(setup(c, { env: { CLAUDE_CONFIG_DIR: config } }).handoff.uncontrolled, { since: stamp, label: "usage-limit" });
  } finally {
    if (before === undefined) delete process.env.DEVCYCLE_RUNS_DIR;
    else process.env.DEVCYCLE_RUNS_DIR = before;
  }
  const STOPPED = "- stopped: 2026-10-30T10:00:00Z .devcycle/stop.json";
  assert.equal(setup(cycle({ state: [STOPPED, PENDING, UPDATED, MANUAL_ROW] })).handoff.uncontrolled, null, "a recorded stop asks nothing");
  assert.equal(setup(cycle({ state: ["- handoff: ready 2026-10-16T11:00:00Z", UPDATED] })).handoff.uncontrolled, null);
});

test("a dispatch-ended line routes a redispatch of its role once, then the user decides", () => {
  const dead = (role, retry) => keyed(5, "dispatch-ended", `without output (${role})`, 0, retry, `.devcycle/dispatch/5-${role}-0-${retry}.json`);
  const pos = (lines) => taskPosition(lines.map(parseLedgerLine));
  const dispatched = keyed(5, "dispatched", "model x", 0, 0);
  assert.deepEqual(pos([dispatched, dead("implementer", 0)]), { position: "dead-implementer", next: "redispatch-implementer" });
  assert.deepEqual(pos([dispatched, dead("implementer", 0), dead("implementer", 1)]), { position: "death-cap", next: "needs-user" });
  assert.deepEqual(pos([dispatched, dead("implementer", 0), dead("reviewer", 1)]), { position: "dead-reviewer", next: "redispatch-reviewer" });
  assert.deepEqual(pos([dispatched, dead("implementer", 0), keyed(5, "dispatched", "model x", 0, 1)]), { position: "dispatched", next: "redispatch-implementer" });
});

test("a stopped row is reported on state, with the record's position and left list, and never asks the not-ready question", () => {
  const STOPPED = "- stopped: 2026-10-30T10:00:00Z .devcycle/stop.json";
  const c = cycle({ state: [STOPPED, "- handoff: pending 2026-10-30T09:00:00Z", MANUAL_ROW] });
  writeFileSync(join(c.repo, ".devcycle", "stop.json"), JSON.stringify({
    stage: "execution", position: { next: "task 1" }, left: [{ id: "m1", kind: "monitor", reason: "may remain" }], uncommitted: [],
  }));
  const r = setup(c);
  assert.equal(r.state.stopped.stamp, "2026-10-30T10:00:00Z");
  assert.deepEqual(r.state.stopped.position, { next: "task 1" });
  assert.deepEqual(r.state.stopped.left, [{ id: "m1", kind: "monitor", reason: "may remain" }]);
  assert.equal(r.handoff.ask, false, "a recorded stop is deliberate: the not-ready question is not asked");
  assert.equal(setup(cycle()).state.stopped, null);
});

// A `ps` that exits non-zero for everything, as a sandboxed one does. A live pid then has no start
// time to verify, so the watcher's liveness reads it "unverified" while the lock module's reads it dead.
function withUnreadablePs(fn) {
  const bin = makeTempDir("wave-setup-ps-");
  writeFileSync(join(bin, "ps"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  try {
    return fn();
  } finally {
    process.env.PATH = path;
  }
}
// A lock naming this state file whose holder is this very process: alive, and impossible to verify.
function unverifiableLock(c) {
  const holder = { pid: process.pid, startTime: "Tue Oct 13 09:00:00 2026", hostname: hostname(), state: c.statePath,
    log: join(c.repo, ".devcycle", "drive.log"), tokenHash: driveTokenHash(TOKEN) };
  writeInto(c.repo, DRIVE_LOCK_REL, JSON.stringify(holder) + "\n");
  return holder;
}

test("format: a holder no check can prove dead counts as a live driver, so an interactive resume attaches and migrates nothing",
  { skip: process.platform === "win32" && 'POSIX only: Windows reads start times through PowerShell, not ps, covered by "holderLiveness: on Windows a PowerShell that cannot run leaves a live pid unverified, and a finished one gone" in drive-result.test.mjs', ...slowTier() }, () => {
  const c = cycle({ ledger: [committed(1)] });
  const holder = unverifiableLock(c);
  const before = [stateOf(c), readFileSync(c.ledgerPath, "utf8")];
  const r = withUnreadablePs(() => {
    assert.equal(holderLiveness(c.repo, holder), "unverified", "premise: the watcher cannot verify the holder");
    assert.equal(isLiveHolder(holder), false, "premise: the lock module reads the same holder as dead");
    return setup(c);
  });
  assert.equal(r.drive.action, "attach");
  assert.deepEqual([stateOf(c), readFileSync(c.ledgerPath, "utf8")], before, "nothing was rewritten beside the driver");
  assert.match(r.formatReport.join("\n"), /driver is running/, "the user is told why nothing migrated");
});

test("format: the session a live driver started migrates, and a provably dead lock does not hold a migration back", () => {
  const c = cycle({ state: [DRIVE_ROW], ledger: [committed(1)] });
  withLock(c, () => {
    const r = driven(c);
    assert.equal(r.action, "resume", r.stopDetail);
    assert.deepEqual(r.formatReport, []);
  });
  assert.match(stateOf(c), CURRENT_ROW);

  const dead = deadLock(cycle({ ledger: [committed(1)] }));
  const r = setup(dead);
  assert.deepEqual(r.formatReport, []);
  assert.match(stateOf(dead), CURRENT_ROW);
});

test("format: a resume that waited while another session migrated reads the migrated files", async () => {
  const c = cycle();
  writeFileSync(c.ledgerPath, `Plan: docs/plan.md\n\n${committed(1)}\n`);
  const migrated = { state: stampFormat(stateOf(c), 1), ledger: `Plan: \`docs/plan.md\`\n\n${committed(1)}\n` };
  // The other session holds both locks, as settleFormat does, and writes the migrated files before releasing them.
  const script = `
    import { writeFileSync } from "node:fs";
    import { withFileLock } from ${JSON.stringify(new URL("../../scripts/file-lock.mjs", import.meta.url).href)};
    const [state, ledger, files] = process.argv.slice(1);
    const { state: stateText, ledger: ledgerText } = JSON.parse(files);
    withFileLock(state, () => withFileLock(ledger, () => {
      console.log("held");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
      writeFileSync(ledger, ledgerText);
      writeFileSync(state, stateText);
    }));`;
  const other = spawn(process.execPath, ["--input-type=module", "-e", script, c.statePath, c.ledgerPath, JSON.stringify(migrated)], { stdio: ["ignore", "pipe", "inherit"] });
  await once(other.stdout, "data");
  const r = setup(c);
  const [code] = await once(other, "exit");
  assert.equal(code, 0);
  assert.equal(r.action, "resume", r.stopDetail);
  assert.equal(r.overview.committed, 1, "the ledger was read before the other session migrated it, so its tasks read as undone");
  assert.equal(r.ledgerSlot, "fresh");
});

// The cycle's main checkout back on main, with feat/x checked out in a sibling worktree (R2).
function heldElsewhere(opts) {
  const c = cycle(opts);
  sh("git", ["checkout", "-q", "main"], { cwd: c.repo });
  const parent = makeTempDir("wave-setup-wt-");
  const wt = join(parent, "wt");
  sh("git", ["worktree", "add", "-q", wt, "feat/x"], { cwd: c.repo });
  return { ...c, wt: realpathSync.native(wt) };
}

test("a branch checked out in another worktree is verdict elsewhere, never switch-needed (R2)", () => {
  const c = heldElsewhere();
  const r = setup(c);
  assert.notEqual(r.stopReason, "resume-check", r.stopDetail);
  assert.deepEqual([r.branch.verdict, r.branch.worktree, r.branch.recorded], ["elsewhere", c.wt, "feat/x"]);
});

test("a driven run stops branch on a branch checked out elsewhere (R2)", () => {
  const c = heldElsewhere({ state: [DRIVE_ROW] });
  withLock(c, () => {
    const r = driven(c);
    assert.equal(r.stopReason, "branch", r.stopDetail);
    assert.ok(r.stopDetail.includes(c.wt), r.stopDetail);
  });
});

test("a nested worktree's cycle read from the main checkout stops foreign-state (R3)", () => {
  const c = cycle();
  const nested = join(c.repo, ".worktrees", "n");
  sh("git", ["worktree", "add", "-q", "-b", "feat/n", nested], { cwd: c.repo });
  const statePath = writeInto(nested, ".devcycle/state.md", [
    "# devcycle state", "- stage: execution", `- root: ${realpathSync.native(nested)}`, "- branch: feat/n (cut from main at 0000000)",
    "- request: nested cycle", "- plan: docs/plan.md", "- run: 00000000000000a1", "",
  ].join("\n"));
  const r = setup({ ...c, statePath });
  assert.equal(r.stopReason, "foreign-state", r.stopDetail);
  assert.ok(r.stopDetail.includes(realpathSync.native(nested)), r.stopDetail);
  assert.match(r.stopDetail, /your checkout does not hold the recorded branch/);
  assert.match(r.stopDetail, /^[^;&|`\n]+$/, "one line a drive-mode stop can print");
  assert.ok(!r.stopDetail.includes("$("), r.stopDetail);
});

test("a cycle read from the worktree that holds its branch stops foreign-state and says so", () => {
  const c = heldElsewhere();
  const r = setup(c, { cwd: c.wt });
  assert.equal(r.stopReason, "foreign-state", r.stopDetail);
  assert.match(r.stopDetail, /your checkout holds the recorded branch/);
  assert.doesNotMatch(r.stopDetail, /does not hold/);
  assert.match(r.stopDetail, /^[^;&|`\n]+$/, "one line a drive-mode stop can print");
});

test("a gate line holds the task for the user only when it is a hold; a retry or narrowing note resumes at the commit", () => {
  const at = (outcome) => taskPosition([entry(2, "review-verdict", "accepted"), entry(2, "gate", outcome)].map(parseLedgerLine));
  assert.deepEqual(at(gateHeldOutcome(1)), { position: "gate-held", next: "needs-user" });
  assert.deepEqual(at(GATE_RETRIED_OUTCOME), { position: "gate-noted", next: "commit" });
  assert.deepEqual(at(gateNarrowedOutcome("node --test tests/unit/a.test.mjs")), { position: "gate-noted", next: "commit" });
});

test("a task's **Test command:** pin is its testCmd, ahead of the command its steps name", () => {
  const pinned = PLAN.replace("**Evidence:** green-green (behavior-preserving)",
    "**Evidence:** green-green (behavior-preserving)\n**Test command:** `node --test tests/b.test.mjs tests/b2.test.mjs`");
  const fresh = setup(cycle({ plan: pinned }));
  assert.deepEqual(fresh.dispatchable.map((d) => [d.task, d.testCmd]),
    [["1", "node --test tests/a.test.mjs"], ["2", "node --test tests/b.test.mjs tests/b2.test.mjs"]]);
});

// The CLI prints what the next step acts on; the whole result goes to the file it names (#697).
const GATED = PLAN.replace("# Fixture plan\n", "# Fixture plan\n\n**Verification gate:** `npm run gate`\n");
const cliHome = () => makeTempDir("wave-setup-home-");
const printed = (c, session = {}) => {
  const r = spawnSync(process.execPath, [SCRIPT, "--state", c.statePath, "--knobs", WALK],
    { cwd: c.repo, encoding: "utf8", env: { ...sessionlessEnv(cliHome()), ...session } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const detailOf = (c) => join(dirname(c.statePath), "wave-setup.json");
const at = (object, path) => path.split(".").reduce((value, key) => value?.[key], object);
// Every field commands/continue.md, references/drive.md, references/resume.md and playbooks/executing-waves.md name.
const READ_FIELDS = [
  "action", "wave", "tasks", "dispatchable", "pendingDecision", "entryLines", "knobDrift", "ledgerSlot", "formatQuestion", "formatReport",
  "state.stage", "state.branch", "state.request", "state.run", "state.plan", "state.knobsLine", "state.knobsDeclined", "state.stopped",
  "branch.verdict", "depth.reset.action", "handoff.ask", "handoff.uncontrolled",
  "drive.action", "drive.writeRow", "drive.writeVia", "drive.confirm", "drive.gate", "drive.optInLogged", "drive.watch", "drive.plugins", "drive.lock",
];

test("cli: a walked wave prints every field a reader names and leaves the bulk to the file it names", () => {
  const c = cycle({ ledger: [committed(1)], plan: GATED, state: [`- ${WALK}`] });
  const out = printed(c);
  assert.deepEqual([out.action, out.detail], ["resume", detailOf(c)]);
  for (const path of READ_FIELDS) assert.notEqual(at(out, path), undefined, `the print lost ${path}, which a reader names`);
  const full = setup(c);
  const kept = JSON.parse(readFileSync(detailOf(c), "utf8"));
  assert.deepEqual([kept.tasks, kept.dispatchable, kept.state, kept.overview], [full.tasks, full.dispatchable, full.state, full.overview]);
  assert.deepEqual(out.dispatchable, ["2"]);
  assert.equal(out.state.knobsLine, "recorded");
  assert.equal(out.gateCmd, "npm run gate");
  assert.deepEqual(out.tasks[1], { task: "2", position: "not-dispatched", next: "dispatch-implementer", files: ["src/b.mjs", "tests/b.test.mjs"],
    evidenceClass: "green-green", testCmd: "node --test tests/b.test.mjs", reviewRound: 1 });
});

// What the drive step's readers name beyond a walk's: references/drive.md and commands/continue.md § Drive mode.
const DRIVE_FIELDS = [
  "drive.model", "drive.via", "drive.escalate", "drive.escalation", "drive.ceilingMismatch", "drive.result", "drive.gate",
  "overview.waves", "overview.tasks", "overview.committed", "overview.nextWave", "overview.perWave",
];

test("cli: a drive step prints every field its readers name, the run's end and the per-wave overview among them", () => {
  const c = ended(cycle({ ledger: [committed(1)], state: [`${DRIVE_ROW} escalate=none@0000000000000000~haiku`] }),
    runEnd("gate-stop", { reason: "needs-user", task: "2" }));
  // A session on another family than the row's model, so the ceiling question is there to be printed.
  const out = printed(c, sessionEnv(c.repo, "claude-opus-5"));
  assert.deepEqual([out.action, out.drive.action, out.detail], ["drive", "gate", detailOf(c)]);
  for (const path of DRIVE_FIELDS) assert.notEqual(at(out, path), undefined, `the print lost ${path}, which a reader names`);
  const kept = JSON.parse(readFileSync(detailOf(c), "utf8"));
  assert.deepEqual([out.overview, out.drive.result], [kept.overview, kept.drive.result]);
});

test("cli: a depth that calls for a reset prints with its figures, not the action alone", () => {
  const c = cycle({ ledger: [committed(1)] });
  const out = printed(c, pastCeiling(c.repo));
  const kept = JSON.parse(readFileSync(detailOf(c), "utf8"));
  assert.equal(kept.depth.reset.action, "reset");
  assert.deepEqual(out.depth, kept.depth);
});

test("cli: gate commands that differ stay on their tasks, and a missing knobs line still prints as null", () => {
  const mixed = GATED.replace("**Dependencies:** Tasks 1+2 committed", "**Dependencies:** Task 1 (consumes its file)");
  const out = printed(cycle({ ledger: [committed(1)], plan: mixed }));
  assert.equal("gateCmd" in out, false);
  assert.deepEqual(out.tasks.filter((t) => t.next !== "done").map((t) => [t.task, t.gateCmd]), [["2", "npm run gate"], ["3", "node scripts/validate.mjs"]]);
  assert.equal(out.state.knobsLine, null);
});

test("cli: a stop prints in full and writes no file", () => {
  const c = cycle({ root: "/somewhere/else" });
  const out = printed(c);
  assert.deepEqual([out.action, out.stopReason, "detail" in out, existsSync(detailOf(c))], ["stop", "foreign-state", false, false]);
  assert.match(out.stopDetail, /somewhere/);
});

test("cli: attaching to a running driver prints in full and leaves the driven session's file alone", () => {
  const c = cycle({ ledger: [], state: [DRIVE_ROW] });
  writeFileSync(detailOf(c), "the driven session's\n");
  withLock(c, () => {
    const out = printed(c);
    assert.deepEqual([out.action, out.drive.action, "detail" in out], ["drive", "attach", false]);
  });
  assert.equal(readFileSync(detailOf(c), "utf8"), "the driven session's\n");
});

test("cli: a detail file that cannot be written leaves the whole result in the print", () => {
  const c = cycle({ ledger: [committed(1)], plan: GATED });
  mkdirSync(detailOf(c));
  const out = printed(c);
  assert.equal("detail" in out, false);
  assert.deepEqual(out.dispatchable, setup(c).dispatchable);
});

test("a cycle enters execution only on the user's plan approval, walked or driven, and keeps it through a plan edit (#722, #833)", () => {
  const plain = (opts) => cycle({ state: [DRIVE_ROW], ...opts });
  const delegated = (opts) => {
    const c = cycle({ ...opts, state: ['- delegated: triage, brainstorm — "you decide, spec approval included"', `- spec: docs/spec.md (spec approved ${sha8("spec\n")} by agent)`, DRIVE_ROW] });
    writeInto(c.repo, "docs/spec.md", "spec\n");
    return c;
  };
  const verdict = ({ action, stopReason, stopDetail }) => [action, stopReason, stopDetail?.split(" — ")[0]];
  const unapproved = ["stop", "needs-user", "approval needed: the user has not approved the plan"];
  for (const at of [plain, delegated]) {
    assert.deepEqual(verdict(setup(at({ approved: null }))), unapproved);
    const c = at({ approved: null });
    withLock(c, () => assert.deepEqual(verdict(driven(c)), unapproved));
    assert.deepEqual(verdict(setup(at({ approved: "00000000" }))), ["stop", "needs-user", "approval needed: the plan changed since the user approved it"]);
    assert.notEqual(setup(at()).action, "stop");
    assert.notEqual(setup(at({ approved: "00000000", ledger: [committed(1)] })).action, "stop", "a run edits its plan");
    assert.deepEqual(verdict(setup(at({ approved: "00000000", planHeader: "docs/old.md", ledger: [committed(1)] }))).slice(0, 2), ["stop", "needs-user"], "another plan's ledger is no start");
  }
  assert.notEqual(setup(plain({ approved: null, ledger: [committed(1)] })).action, "stop", "a run started before the update has no row");
  assert.deepEqual(verdict(setup(delegated({ approved: null, ledger: [committed(1)] }))), unapproved);
});

test("one run asks git no question twice, and still judges the branch", () => {
  const c = cycle({ ledger: [committed(1)] });
  setup(c); // stamps the format row: the run that writes it rightly reads the changed file again
  const { spawnSync: original } = childProcess;
  const calls = [];
  childProcess.spawnSync = (cmd, args, options) => {
    if (cmd === "git") calls.push(JSON.stringify([options?.cwd ?? null, options?.input ?? null, ...args]));
    return original(cmd, args, options);
  };
  syncBuiltinESMExports();
  try {
    assert.equal(setup(c).branch.verdict, "ok");
  } finally {
    childProcess.spawnSync = original;
    syncBuiltinESMExports();
  }
  assert.ok(calls.length > 0, "the recorder saw no git call");
  assert.deepEqual(calls.filter((call, i) => calls.indexOf(call) !== i), []);
});
