// scripts/wave-setup.mjs: /devcycle:continue's execution resume path in one call. Each cycle is a
// throwaway git repo holding a state file, a plan and a ledger; the depth probe gets no session id or
// a fixture transcript root, so nothing here reads the real ~/.claude.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { hostname } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { makeRepo, sh, writeInto } from "./helpers.mjs";
import { CURRENT_FORMAT, MIGRATIONS, settleFormat, stampFormat } from "../../scripts/cycle-format.mjs";
import { checkState } from "../../scripts/resume-check.mjs";
import { isLiveHolder } from "../../scripts/file-lock.mjs";
import { RETRY_CAP, pluginUpdateDetail, taskPosition, waveSetup } from "../../scripts/wave-setup.mjs";
import { UNREADABLE_PLUGIN_VERSION, installedVersion } from "../../scripts/verification.mjs";
import { DRIVE_LOCK_REL, acquireDriveLock, driveTokenHash, releaseDriveLock } from "../../scripts/drive-lock.mjs";
import { RESULT_REL, holderLiveness } from "../../scripts/drive-result.mjs";
import { GATE_RETRIED_OUTCOME, gateHeldOutcome, gateNarrowedOutcome, parseLedgerLine, RESET_CAP, RESET_OUTCOME } from "../../scripts/task-ledger.mjs";
import { reviewLoopId } from "../../scripts/review-loop.mjs";
import { escalationPlanHash, loadPolicy } from "../../scripts/model-policy.mjs";
import { gitToplevel, hashSession, repoSlug } from "../../scripts/run-record.mjs";
import { ROSTER, formatKnobsLine, resolveKnobs } from "../../scripts/resolve-knobs.mjs";

const ROOT = process.cwd();
const SCRIPT = join(ROOT, "scripts/wave-setup.mjs");
const UNSET = Object.fromEntries(ROSTER.map(({ key }) => [key, ""]));
const KNOBS = formatKnobsLine(resolveKnobs(UNSET).knobs);
const LEAN = KNOBS.replace("profile=standard", "profile=lean");
// The fresh knobs: line with only executionMode set.
const knobsWith = (mode) => formatKnobsLine(resolveKnobs({ ...UNSET, executionMode: mode }).knobs);
const DRIVE_ROW = "- drive: auto model=claude-haiku-4-5 opted=2026-10-08T10:00:00Z";
const MANUAL_ROW = "- drive: manual chosen=2026-10-13T09:00:00Z via=answer";
// The token a driver hands the sessions it starts; withLock's lock holds its hash.
const TOKEN = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";

const PLAN = [
  "# Fixture plan", "",
  "### Task 1: First", "**Files:**", "- Create: src/a.mjs", "- Test: tests/a.test.mjs",
  "**Interfaces:** none", "**Dependencies:** none (completely independent)", "**Evidence:** red-green",
  "**Quality constraints:** none", "**Lessons:**", "",
  "- [ ] Run `node --test tests/a.test.mjs` — expect red.", "- [ ] Run `node --test tests/a.test.mjs` — expect green.", "",
  "### Task 2: Second", "**Files:**", "- Modify: src/b.mjs", "- Test: tests/b.test.mjs",
  "**Interfaces:** none", "**Dependencies:** none (completely independent)", "**Evidence:** green-green (behavior-preserving)",
  "**Quality constraints:** none", "**Lessons:**", "",
  "- [ ] Run `node --test tests/b.test.mjs` — expect green.", "",
  "### Task 3: Third", "**Files:**", "- Modify: src/a.mjs",
  "**Interfaces:** none", "**Dependencies:** Tasks 1+2 committed", "**Evidence:** convention (`node scripts/validate.mjs`)",
  "**Quality constraints:** none", "**Lessons:**", "",
  "- [ ] Run `node scripts/validate.mjs` — expect `validate: ok`.", "",
  "## Dispatch Map", "",
  "- Wave 1: Task 1, Task 2 (file-disjoint)", "- Wave 2: Task 3 (needs Tasks 1+2 committed)", "",
].join("\n");

const UNPARSEABLE = "rejected (unparseable findings file: no verdict line)";
const entry = (task, event, outcome, ref = "none") => `- [2026-10-08T10:00:00Z] task=${task} event=${event} outcome=${outcome} ref=${ref}`;
const committed = (task) => entry(task, "committed", "accepted", "abc1234");
// A line as the task scripts write it, with the idempotency key that carries its round.
const keyed = (task, event, outcome, round, retry, ref = "none") => `${entry(task, event, outcome, ref)} key=${task}/${event}/${round}/${retry}`;
const positionOf = ({ task, position, next }) => ({ task, position, next });

function cycle({ ledger = null, state = [], branch = "feat/x", root = null, planHeader = "docs/plan.md", runHeader = null, plan = PLAN } = {}) {
  const repo = realpathSync(makeRepo());
  sh("git", ["checkout", "-qb", "feat/x"], { cwd: repo });
  writeInto(repo, "docs/plan.md", plan);
  const statePath = writeInto(repo, ".devcycle/state.md", [
    "# devcycle state", "- stage: execution", `- root: ${root ?? repo}`, `- branch: ${branch} (cut from main at 0000000)`,
    "- request: fixture cycle", "- plan: docs/plan.md", "- ledger: .devcycle/ledger.md", "- run: 00000000000000a1", ...state,
  ].join("\n") + "\n");
  const ledgerPath = join(repo, ".devcycle", "ledger.md");
  if (ledger)
    writeFileSync(ledgerPath, [`Plan: \`${planHeader}\``, ...(runHeader ? [`Run: \`${runHeader}\``] : []), "Branch: `feat/x` (cut from `main` at `0000000`)",
      "Profile: `standard` (evidence tail 40 lines)", "", ...ledger, ""].join("\n"));
  return { repo, statePath, ledgerPath };
}
// Under the manual knob by default, so a test reads the walk fields only a manual walk carries.
const WALK = knobsWith("manual");
const setup = (c, opts = {}) => waveSetup({ statePath: c.statePath, cwd: c.repo, env: {}, knobsLine: WALK, ...opts });
// A driven session: --drive, with the token the lock's driver handed it.
const driven = (c, opts = {}) => setup(c, { drive: true, ...opts, env: { DEVCYCLE_DRIVE_TOKEN: TOKEN, DEVCYCLE_DRIVER_PLUGIN_VERSION: installedVersion(), ...opts.env } });
function withLock(c, fn, statePath = c.statePath) {
  const { lock } = acquireDriveLock(c.repo, { statePath, logPath: join(c.repo, ".devcycle", "drive.log"), tokenHash: driveTokenHash(TOKEN) });
  try {
    return fn(lock);
  } finally {
    releaseDriveLock(c.repo, lock);
  }
}
// A transcript root whose one session for `repo` ran on `model`, standing at input + cacheRead tokens on a 1M window.
function sessionEnv(repo, model, { input = 1000, cacheRead = 0 } = {}) {
  const projects = makeTempDir("wave-setup-projects-");
  // A Windows path's drive colon and backslashes cannot stand in a directory name; Claude Code's slug
  // there replaces every character that is not a letter or digit.
  const dir = join(projects, process.platform === "win32" ? repo.replace(/[^A-Za-z0-9]/g, "-") : repo.replaceAll("/", "-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sess-1.jsonl"), JSON.stringify({ type: "assistant", timestamp: "2026-10-08T10:00:00Z", message: {
    model, content: [],
    usage: { input_tokens: input, cache_creation_input_tokens: 0, cache_read_input_tokens: cacheRead, output_tokens: 9 } } }) + "\n");
  return { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_DOCTOR_PROJECTS: projects };
}
// 152340 tokens on a 1M window: over budget.
const overBudget = (repo) => sessionEnv(repo, "claude-opus-5", { input: 52340, cacheRead: 100000 });
// No price for the model: the rule cannot cost the depth and falls back to the over-budget band.
const unpricedOverBudget = (repo) => sessionEnv(repo, "claude-mythos-9", { input: 52340, cacheRead: 100000 });
// 360000 tokens on a 1M window: past the ceiling.
const pastCeiling = (repo) => sessionEnv(repo, "claude-opus-5", { input: 10000, cacheRead: 350000 });
// Reset figures come from the repository's run records; an empty store keeps them at the labelled fallback.
function withEmptyRuns(fn) {
  const before = process.env.DEVCYCLE_RUNS_DIR;
  process.env.DEVCYCLE_RUNS_DIR = makeTempDir("wave-setup-runs-");
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.DEVCYCLE_RUNS_DIR;
    else process.env.DEVCYCLE_RUNS_DIR = before;
  }
}
// The result file a driver's end leaves beside the state file.
const runEnd = (outcome, fields = {}) => ({ code: 1, outcome, reason: null, task: null, detail: `the run ended: ${outcome}`,
  startedAt: "2026-10-13T09:00:00Z", endedAt: "2026-10-13T09:30:00Z", progressed: true, noProgressEnds: 0, ...fields });
function ended(c, end) {
  writeInto(c.repo, RESULT_REL, JSON.stringify(end) + "\n");
  return c;
}
// A lock naming this state file whose process is gone: a driver killed outright, or one a reboot ended.
function deadLock(c) {
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  writeInto(c.repo, DRIVE_LOCK_REL, JSON.stringify({ pid, startTime: "Tue Oct 13 09:00:00 2026", hostname: hostname(), state: c.statePath,
    log: join(c.repo, ".devcycle", "drive.log"), tokenHash: null }) + "\n");
  return c;
}

// A reset report, for each role, and one past the cap.
const RESET_ROWS = [
  [[keyed(2, "dispatched", "model fast", 0, 0), keyed(2, "report-received", `${RESET_OUTCOME} 1 of ${RESET_CAP}`, 0, 0, ".devcycle/briefs/2-implementer-continuation.md")],
    "reset-implementer", "redispatch-implementer"],
  [[keyed(2, "review-round", "model fast", 1, 0), keyed(2, "review-verdict", `${RESET_OUTCOME} 1 of ${RESET_CAP}`, 1, 0, ".devcycle/findings/2-continuation.md")],
    "reset-reviewer", "redispatch-reviewer"],
  [[keyed(2, "report-received", `${RESET_OUTCOME} ${RESET_CAP + 1} of ${RESET_CAP}`, 0, 2)], "reset-cap", "needs-user"],
];

test("every resume-table row maps a task's last ledger event to its next action, most specific row first", () => {
  const rows = [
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
    [[entry(2, "dispatched", "sweep 4 targets")], "sweep-dispatched", "rerun-sweep"],
    [[entry(2, "dispatched", "sweep 4 targets"), entry(2, "review-verdict", "applied-none")], "sweep-decision", "needs-user"],
    [[entry(2, "user-decision", "keep the residue")], "user-decision", "follow-decision"],
    [[entry(2, "user-decision", "sweep dirty-targets src/b.mjs")], "sweep-decision", "needs-user"],
    [[entry(2, "user-decision", "sweep again once src/b.mjs is clean")], "user-decision", "follow-decision"],
    ...RESET_ROWS,
  ];
  for (const [lines, position, next, reason] of rows)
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

// Every ledger event references/ledger.md's line format allows is a row of the table resume.md owns,
// and the user-decision row names the action wave-setup.mjs reports for it.
test("references/resume.md's per-task position table has a row for every ledger event, user-decision's naming follow-decision", () => {
  const events = readFileSync(join(ROOT, "references/ledger.md"), "utf8").match(/ event=<([a-z|-]+)> /)?.[1].split("|") ?? [];
  assert.ok(events.includes("user-decision"), `references/ledger.md's line format no longer lists its events: ${events}`);
  const table = readFileSync(join(ROOT, "references/resume.md"), "utf8")
    .split("\n## Resuming a wave's per-task position\n")[1]?.split("\n## ")[0].split("\n").filter((l) => l.startsWith("| `")) ?? [];
  for (const event of events) assert.ok(table.some((row) => row.startsWith(`| \`${event}`)), `references/resume.md has no \`${event}\` row`);
  assert.match(table.find((row) => row.startsWith("| `user-decision")) ?? "", /follow-decision/);
});

test("knob drift compares the recorded knobs: line with the fresh one; a matching knobs-declined row is flagged", () => {
  const c = cycle({ state: [`- ${KNOBS}`] });
  const r = setup(c, { knobsLine: LEAN });
  assert.deepEqual(r.knobDrift, ["profile: standard → lean"]);
  assert.equal(r.state.knobsLine, KNOBS.replace(/^knobs: /, ""));
  assert.equal(r.state.knobsDeclined, false);
  assert.deepEqual(setup(c, { knobsLine: KNOBS }).knobDrift, []);
  const declined = cycle({ state: [`- ${KNOBS}`, `- knobs-declined: ${LEAN.replace(/^knobs: /, "")}`] });
  assert.equal(setup(declined, { knobsLine: LEAN }).state.knobsDeclined, true);
  const unrecorded = setup(cycle(), { knobsLine: LEAN });
  assert.deepEqual([unrecorded.knobDrift, unrecorded.state.knobsLine], [[], null]);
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

test("drive mode: only a session holding the live driver's token drives; not opted in, and every gate a stop", () => {
  const opted = { state: [DRIVE_ROW] };
  assert.equal(driven(cycle(opted)).stopReason, "no-driver");
  const typed = cycle(opted);
  withLock(typed, () => {
    for (const env of [{}, { DEVCYCLE_DRIVE_TOKEN: "" }, { DEVCYCLE_DRIVE_TOKEN: "not-the-token" }]) {
      const r = setup(typed, { drive: true, env });
      assert.deepEqual([r.action, r.stopReason], ["stop", "no-driver"], `--drive typed beside a live driver resumed with ${JSON.stringify(env)}`);
    }
    const manual = setup(typed);
    assert.deepEqual([manual.action, manual.drive.action], ["drive", "attach"], "a manual continue beside a live driver did not attach");
    const own = driven(typed);
    assert.deepEqual([own.action, own.drive.action, own.drive.writeRow, own.drive.gate], ["resume", "none", null, null]);
  });
  const plain = cycle();
  withLock(plain, () => assert.equal(driven(plain).stopReason, "not-opted-in"));
  const elsewhere = cycle(opted);
  withLock(elsewhere, () => assert.equal(driven(elsewhere).stopReason, "no-driver"), join(elsewhere.repo, ".devcycle", "other-state.md"));
  const drift = cycle({ state: [DRIVE_ROW, `- ${KNOBS}`] });
  withLock(drift, () => assert.deepEqual(
    [driven(drift, { knobsLine: LEAN }).stopReason, driven(drift, { knobsLine: KNOBS }).action], ["knob-drift", "resume"]));
  const moved = cycle(opted);
  sh("git", ["checkout", "-q", "main"], { cwd: moved.repo });
  withLock(moved, () => assert.deepEqual([driven(moved).stopReason, driven(moved).stopTask], ["branch", null]));
  withEmptyRuns(() => {
    const deep = cycle(opted);
    withLock(deep, () => assert.notEqual(driven(deep, { env: overBudget(deep.repo) }).stopReason, "depth-at-start", "a cost answer never stops a driven start"));
    const unpriced = cycle(opted);
    withLock(unpriced, () => {
      const r = driven(unpriced, { env: unpricedOverBudget(unpriced.repo) });
      assert.deepEqual([r.stopReason, r.stopDetail],
        ["depth-at-start", "the session starts at 152340 tokens (reset-at-boundary by the fallback rule, band over-budget)"]);
    });
    const ceiling = cycle(opted);
    withLock(ceiling, () => {
      const r = driven(ceiling, { env: pastCeiling(ceiling.repo) });
      assert.deepEqual([r.stopReason, r.stopDetail], ["depth-at-start", "the session starts at 360000 tokens (reset by the ceiling rule, band hard-stop)"]);
    });
  });
  const closed = cycle(opted);
  writeFileSync(closed.statePath, readFileSync(closed.statePath, "utf8").replace("- stage: execution", "- stage: branch-review"));
  withLock(closed, () => assert.equal(driven(closed).stopReason, "resume-check"));
  const capped = cycle({ ...opted, ledger: [committed(1), ...[1, 2, 3].map(() =>
    entry(2, "report-received", "rejected (missing report file)", ".devcycle/reports/2.md"))] });
  withLock(capped, () => {
    const r = driven(capped);
    assert.deepEqual([r.action, r.stopReason, r.stopDetail, r.stopTask], ["stop", "needs-user", "task 2: retry-cap", "2"]);
  });
  const swept = cycle({ ...opted, ledger: [committed(1), entry(2, "dispatched", "sweep 4 targets"), entry(2, "review-verdict", "applied-none")] });
  withLock(swept, () => {
    const r = driven(swept);
    assert.deepEqual([r.action, r.stopReason, r.stopDetail, r.stopTask], ["stop", "sweep-fallback", "task 2: sweep-decision", "2"]);
  });
});

// spec §1: a task's stop names its task, so the stopped run's answer, recorded as that task's
// user-decision, moves the task on instead of stopping the next driven session on it again.
test("drive mode: a stop on a task's pending decision names the task, and that task's user-decision lets the next driven session past it", () => {
  const exhausted = [committed(1), keyed(2, "review-verdict", "rejected", 3, 2, ".devcycle/findings/2-round-3.md")];
  for (const [position, ledger] of [["blocked", [committed(1), entry(2, "report-received", "blocked", ".devcycle/reports/2.md")]],
    ["exhausted-unresolved", exhausted]]) {
    const c = cycle({ state: [DRIVE_ROW], ledger });
    writeInto(c.repo, `.devcycle/findings/${reviewLoopId(2)}-status.md`, "status: exhausted-unresolved rounds: 3/3 residue: 2 carried-to: none\n");
    withLock(c, () => {
      const stopped = driven(c);
      assert.deepEqual([stopped.action, stopped.stopReason, stopped.stopDetail, stopped.stopTask], ["stop", "needs-user", `task 2: ${position}`, "2"]);
      appendFileSync(c.ledgerPath, entry(2, "user-decision", "task-2-review: carry the residue to an issue", ".devcycle/state.md") + "\n");
      const next = driven(c);
      assert.deepEqual([next.action, next.pendingDecision, positionOf(next.tasks[1])],
        ["resume", null, { task: "2", position: "user-decision", next: "follow-decision" }], position);
    });
  }
});

// spec §1: the exhausted-unresolved question is asked once, as the stopped run's question, never
// again as continue's own pendingDecision gate on the same call. The top-level pendingDecision still
// names it; a walk the stopped run's answer starts writes the manual row and takes its positions
// from the re-run.
test("drive.action: a gate on the task whose review loop is pending carries that decision, and only it", () => {
  const c = cycle({ state: [DRIVE_ROW], ledger: [committed(1), keyed(2, "review-verdict", "rejected", 3, 2, ".devcycle/findings/2-round-3.md")] });
  writeInto(c.repo, `.devcycle/findings/${reviewLoopId(2)}-status.md`, "status: exhausted-unresolved rounds: 3/3 residue: 2 carried-to: none\n");
  const own = setup(ended(c, runEnd("gate-stop", { code: 4, reason: "needs-user", task: "2", detail: "task 2: exhausted-unresolved" })));
  assert.deepEqual([own.drive.action, own.drive.gate.pendingDecision], ["gate", { task: "2", loopId: "task-2-review" }]);
  assert.deepEqual([own.action, own.pendingDecision, own.tasks], ["drive", { task: "2", loopId: "task-2-review" }, []]);
  const other = setup(ended(c, runEnd("gate-stop", { code: 4, reason: "needs-user", task: "3", detail: "task 3: blocked" })));
  assert.deepEqual([other.pendingDecision, other.drive.gate.pendingDecision], [{ task: "2", loopId: "task-2-review" }, null]);
  writeFileSync(c.statePath, stateOf(c).replace(DRIVE_ROW, MANUAL_ROW));
  const walked = setup(c);
  assert.deepEqual([walked.action, walked.pendingDecision, positionOf(walked.tasks[1])],
    ["resume", { task: "2", loopId: "task-2-review" }, { task: "2", position: "exhausted-unresolved", next: "needs-user" }], "the manual walk loses the decision");
});

test("drive mode: a resumable cycle reports its opt-in, its model, its driver and whether the opt-in line is logged", () => {
  const c = cycle({ state: [DRIVE_ROW], ledger: [committed(1)] });
  withLock(c, (lock) => {
    const r = driven(c, { knobsLine: KNOBS });
    assert.equal(r.action, "resume");
    assert.deepEqual(r.drive, { opted: true, model: "claude-haiku-4-5", via: "answer", lock: { pid: process.pid, log: lock.log }, optInLogged: false,
      row: "auto", mode: "ask", watch: "end", plugins: "none", action: "none", writeRow: null, confirm: null, gate: null, result: r.drive.result });
    assert.deepEqual([r.drive.result.running, r.drive.result.pid], [true, process.pid]);
    assert.deepEqual([r.overview.committed, r.overview.nextWave, r.ledgerSlot], [1, 1, "fresh"]);
    assert.ok(!JSON.stringify(r).includes(driveTokenHash(TOKEN)), "wave-setup reports the lock's token hash");
    appendFileSync(c.ledgerPath, entry("drive", "user-decision", "unattended (model=claude-haiku-4-5)", ".devcycle/state.md") + "\n");
    assert.equal(driven(c).drive.optInLogged, true);
  });
});

// spec §1 Gate order: beside a running driver nothing is acted on, so nothing is judged either.
test("drive.action: a live driver on this state file is attached to before knob drift, branch, depth, wave position or resume-check", () => {
  const c = cycle({ state: [DRIVE_ROW, `- ${KNOBS}`, "- spec: docs/gone.md"], ledger: [committed(1)] });
  sh("git", ["checkout", "-q", "main"], { cwd: c.repo });
  withLock(c, (lock) => {
    const r = setup(c, { knobsLine: LEAN, env: overBudget(c.repo) });
    assert.deepEqual([r.action, r.drive.action, r.drive.lock], ["drive", "attach", { pid: process.pid, log: lock.log }]);
    assert.deepEqual([r.drive.result.running, r.drive.gate, r.drive.writeRow], [true, null, null]);
    assert.deepEqual([r.knobDrift, r.branch, r.depth, r.depthBand, r.wave, r.tasks, r.dispatchable, r.pendingDecision, r.entryLines],
      [[], null, null, null, null, [], [], null, []]);
    assert.deepEqual([r.overview.committed, r.overview.nextWave, r.ledgerSlot], [1, 1, "fresh"]);
  });
  const foreign = cycle({ root: "/nowhere/else" });
  withLock(foreign, () => assert.equal(setup(foreign).stopReason, "foreign-state", "foreign-state no longer stops first"));
});

test("drive.action: a drive: row outranks the executionMode knob for the mode; with no row the unattended knob starts the driver, manual walks, ask asks", () => {
  assert.match(knobsWith("unattended"), / executionMode=unattended\b/);
  const decide = (c, knobsLine) => {
    const r = setup(c, { knobsLine });
    return [r.action, r.drive.row, r.drive.mode, r.drive.action, r.drive.writeRow, r.drive.confirm];
  };
  assert.deepEqual(decide(cycle(), KNOBS), ["drive", null, "ask", "ask", null, null]);
  assert.deepEqual(decide(cycle(), null), ["drive", null, "ask", "ask", null, null], "no --knobs line reads as ask");
  assert.deepEqual(decide(cycle(), KNOBS.replace("executionMode=ask", "executionMode=bogus")), ["drive", null, "ask", "ask", null, null]);
  assert.deepEqual(decide(cycle(), knobsWith("manual")), ["resume", null, "manual", "manual", "manual", null]);
  assert.deepEqual(decide(cycle(), knobsWith("unattended")), ["drive", null, "unattended", "start", "auto", false],
    "the unattended knob starts the driver: the session writes the auto row with via=knob and asks nothing");
  assert.deepEqual(decide(cycle({ state: [MANUAL_ROW] }), knobsWith("unattended")), ["resume", "manual", "unattended", "manual", null, null]);
  assert.deepEqual(decide(cycle({ state: [DRIVE_ROW] }), knobsWith("manual")), ["drive", "auto", "manual", "start", null, true]);
  assert.deepEqual(decide(cycle({ state: [DRIVE_ROW] }), KNOBS), ["drive", "auto", "ask", "start", null, true]);
  assert.deepEqual(decide(cycle({ state: [DRIVE_ROW] }), knobsWith("unattended")), ["drive", "auto", "unattended", "start", null, false],
    "a recorded auto row under the unattended knob skips the start confirm");
  assert.deepEqual(setup(cycle({ state: [`- ${KNOBS}`] }), { knobsLine: knobsWith("unattended") }).knobDrift, [],
    "executionMode is live: a changed value is never knob drift");
});

test("drive.watch and drive.plugins: the fresh values on every call, the fallback when absent or invalid, never knob drift", () => {
  const fresh = formatKnobsLine(resolveKnobs({ ...UNSET, driveWatch: "wave", drivePlugins: "context7,figma" }).knobs);
  const read = (c, knobsLine) => {
    const r = setup(c, { knobsLine });
    return [r.drive.watch, r.drive.plugins];
  };
  assert.deepEqual(read(cycle(), fresh), ["wave", "context7,figma"]);
  assert.deepEqual(read(cycle({ state: [DRIVE_ROW] }), fresh), ["wave", "context7,figma"], "a drive: row hides the fresh values");
  assert.deepEqual(read(cycle(), KNOBS), ["end", "none"]);
  assert.deepEqual(read(cycle(), null), ["end", "none"], "no --knobs line reads as the fallbacks");
  assert.deepEqual(read(cycle(), "knobs: profile=standard executionMode=ask"), ["end", "none"], "a line from before the two knobs reads as the fallbacks");
  assert.deepEqual(read(cycle(), fresh.replace("driveWatch=wave", "driveWatch=loud").replace("drivePlugins=context7,figma", "drivePlugins=none,figma")),
    ["end", "none"]);
  assert.deepEqual(setup(cycle({ state: [`- ${KNOBS}`] }), { knobsLine: fresh }).knobDrift, [],
    "driveWatch and drivePlugins are live: a changed value is never knob drift");
});

test("drive.writeRow: only the unattended knob writes an auto row, and never over a stop for a person", () => {
  const ends = [null, runEnd("stalled", { code: 5 }), runEnd("interrupted", { code: 130 }), runEnd("gate-stop", { code: 4, reason: "needs-user", detail: "x" })];
  for (const mode of ["ask", "manual", "unattended"])
    for (const end of ends) {
      const c = end ? ended(cycle(), end) : cycle();
      const r = setup(c, { knobsLine: knobsWith(mode) });
      const knobStarts = mode === "unattended" && r.drive.result.next !== "answer-gate";
      assert.equal(r.drive.writeRow === "auto", knobStarts, `${mode} / ${end?.outcome ?? "no end"}`);
    }
});

test("drive.confirm: the unattended knob skips a settled stop's start confirm, never an unsettled stop's question", () => {
  const settled = runEnd("gate-stop", { code: 4, reason: "knob-drift", detail: "x" });
  const unsettled = runEnd("gate-stop", { code: 4, reason: "needs-user", detail: "x" });
  const at = (end, mode, state = [DRIVE_ROW]) => setup(ended(cycle({ state }), end), { knobsLine: knobsWith(mode) }).drive;
  assert.deepEqual([at(settled, "unattended").action, at(settled, "unattended").confirm], ["gate", false]);
  assert.equal(at(settled, "ask").confirm, true, "under ask a settled stop still asks the start confirm");
  assert.equal(at(unsettled, "unattended").confirm, null, "an unsettled stop asks its own question, never a confirm");
  const noRow = at(settled, "unattended", []);
  assert.deepEqual([noRow.action, noRow.writeRow, noRow.confirm], ["gate", "auto", false],
    "a settled stop with no row under the unattended knob writes the auto row and asks nothing");
});

test("drive.via: the row's via= token is exposed; a row without one reads as an answer; no row has none", () => {
  const knobRow = "- drive: auto model=claude-haiku-4-5 effort=high opted=2026-10-29T10:00:00Z via=knob";
  assert.equal(setup(cycle({ state: [knobRow] }), { knobsLine: knobsWith("unattended") }).drive.via, "knob");
  assert.equal(setup(cycle({ state: [MANUAL_ROW] }), { knobsLine: KNOBS }).drive.via, "answer");
  assert.equal(setup(cycle({ state: [DRIVE_ROW] }), { knobsLine: KNOBS }).drive.via, "answer", "a row written before via= existed was an answer");
  assert.equal(setup(cycle(), { knobsLine: KNOBS }).drive.via, undefined, "with no row there is no via");
});

// The fixture plan with Task 2 widened to six files. The shipped policy has no list rule, so only the
// injected one makes it an escalation candidate.
const WIDE = PLAN.replace("- Modify: src/b.mjs\n", ["c", "d", "e", "f", "b"].map((n) => `- Modify: src/${n}.mjs\n`).join(""));
const WIDE_POLICY = { ...loadPolicy(), qualifiedRules: [
  { id: "wide", kind: "list", reason: "touches more than five files", evaluation: "test", when: [{ fact: "files", op: ">", value: 5 }] },
] };
// DRIVE_ROW's Haiku session: one family up is Sonnet.
const SONNET_UP = (plan, tasks) => ({ family: "sonnet", model: "claude-sonnet-5-5", sessionModel: "claude-haiku-4-5", planHash: escalationPlanHash(plan), tasks });
const TASK_2 = { task: "2", reasons: ["touches more than five files"] };
const listing = (c, opts = {}) => setup(c, { knobsLine: KNOBS, policy: WIDE_POLICY, ...opts });

test("drive.escalation: the uncommitted tasks whose implementer would escalate above the session's model, the family they would get and why", () => {
  const r = listing(cycle({ state: [DRIVE_ROW], plan: WIDE }));
  assert.equal(r.drive.action, "start");
  assert.deepEqual(r.drive.escalation, SONNET_UP(WIDE, [TASK_2]));
  const one = listing(cycle({ state: [DRIVE_ROW], plan: WIDE, ledger: [committed(2)] }));
  assert.equal(one.drive.escalation, null, "a committed task is no candidate");
  const none = listing(cycle({ state: [DRIVE_ROW], plan: WIDE, ledger: [committed(1), committed(2), committed(3)] }));
  assert.equal(none.drive.escalation, null, "no uncommitted candidate asks nothing");
  const pinned = cycle({ state: [DRIVE_ROW, `- ${KNOBS.replace("implementerModel=auto", "implementerModel=claude-haiku-4-5")}`], plan: WIDE });
  assert.equal(listing(pinned, { knobsLine: null }).drive.escalation, null, "a pin that keeps the task at the session's model leaves nothing to approve");
});

test("drive.escalation: a token for this plan asks nothing again, one for another plan asks afresh, and drive.escalate carries the raw value", () => {
  const hash = escalationPlanHash(WIDE);
  const answered = listing(cycle({ state: [`${DRIVE_ROW} escalate=none@${hash}~haiku`], plan: WIDE }));
  assert.deepEqual([answered.drive.escalate, answered.drive.escalation], [`none@${hash}~haiku`, null]);
  const stale = listing(cycle({ state: [`${DRIVE_ROW} escalate=sonnet:3@ffffffffffff~haiku`], plan: WIDE }));
  assert.deepEqual([stale.drive.escalate, stale.drive.escalation], ["sonnet:3@ffffffffffff~haiku", SONNET_UP(WIDE, [TASK_2])]);
  assert.equal("escalate" in listing(cycle({ state: [DRIVE_ROW], plan: WIDE })).drive, false, "a row with no token has no escalate");
});

test("drive.escalation: computed on ask, start and gate; null on manual, with no session model or no family above it; absent on attach", () => {
  const ask = cycle({ plan: WIDE });
  const asked = withEmptyRuns(() => listing(ask, { env: sessionEnv(ask.repo, "claude-sonnet-5-5") }));
  assert.equal(asked.drive.action, "ask");
  assert.deepEqual(asked.drive.escalation,
    { family: "opus", model: "claude-opus-5-5", sessionModel: "claude-sonnet-5-5", planHash: escalationPlanHash(WIDE), tasks: [TASK_2] });
  assert.equal(listing(cycle({ plan: WIDE })).drive.escalation, null, "a session model that cannot be read asks nothing");
  const gated = listing(ended(cycle({ state: [DRIVE_ROW], plan: WIDE }), runEnd("stalled", { code: 5 })));
  assert.deepEqual([gated.drive.action, gated.drive.escalation], ["gate", SONNET_UP(WIDE, [TASK_2])]);
  assert.equal(listing(cycle({ state: [MANUAL_ROW], plan: WIDE })).drive.escalation, null);
  const fable = "- drive: auto model=claude-fable-5-2 opted=2026-11-29T10:00:00Z via=answer";
  assert.equal(listing(cycle({ state: [fable], plan: WIDE })).drive.escalation, null, "no priced family ranks above Fable");
  const attached = cycle({ state: [DRIVE_ROW], ledger: [committed(1)], plan: WIDE });
  withLock(attached, () => assert.equal("escalation" in setup(attached).drive, false));
});

const OPUS_ROW = `- drive: auto model=claude-opus-5-5 effort=high opted=2026-12-05T09:00:00Z via=answer escalate=none@${escalationPlanHash(PLAN)}~opus advisor=opus~opus`;
const DRIVE_ROW_SCRIPT = fileURLToPath(new URL("../../scripts/drive-row.mjs", import.meta.url));

test("drive.ceilingMismatch: a /model switch after the row exists is reported, and the run-under-live answer clears every old approval", () => {
  const c = cycle({ state: [OPUS_ROW] });
  const switched = withEmptyRuns(() => setup(c, { knobsLine: KNOBS, env: sessionEnv(c.repo, "claude-sonnet-5-5") }));
  assert.equal(switched.drive.action, "start");
  assert.deepEqual(switched.drive.ceilingMismatch, { row: "claude-opus-5-5", live: "claude-sonnet-5-5" });
  assert.deepEqual([switched.drive.escalate, switched.drive.advisor], [`none@${escalationPlanHash(PLAN)}~opus`, "opus"]);
  const same = cycle({ state: [OPUS_ROW] });
  assert.equal(withEmptyRuns(() => setup(same, { knobsLine: KNOBS, env: sessionEnv(same.repo, "claude-opus-5-5") })).drive.ceilingMismatch, null);
  assert.equal(setup(cycle({ state: [OPUS_ROW] }), { knobsLine: KNOBS }).drive.ceilingMismatch, null, "an unreadable live model reports nothing");
  const answered = spawnSync(process.execPath, [DRIVE_ROW_SCRIPT, "--state", c.statePath, "--ceiling", "claude-sonnet-5-5", "--effort", "high"], { encoding: "utf8" });
  assert.equal(answered.status, 0, answered.stderr);
  const after = withEmptyRuns(() => setup(c, { knobsLine: KNOBS, env: sessionEnv(c.repo, "claude-sonnet-5-5") }));
  assert.equal(after.drive.ceilingMismatch, null);
  assert.equal(after.drive.model, "claude-sonnet-5-5");
  assert.deepEqual(["escalate" in after.drive, "advisor" in after.drive], [false, false]);
  const attached = cycle({ state: [OPUS_ROW], ledger: [committed(1)] });
  withLock(attached, () => assert.equal("ceilingMismatch" in setup(attached, { env: sessionEnv(attached.repo, "claude-sonnet-5-5") }).drive, false));
});

test("drive.advisorOffer: asked once, for the family the ceiling pairs with, wherever the advisor can run", () => {
  const offer = (state, env = {}) => setup(cycle({ state }), { knobsLine: KNOBS, env }).drive.advisorOffer;
  const opus = "- drive: auto model=claude-opus-5-5 effort=high opted=2026-12-05T09:00:00Z via=answer";
  assert.deepEqual(offer([opus]), { family: "opus" });
  assert.deepEqual(offer([DRIVE_ROW]), { family: "sonnet" }, "a Haiku session is offered the family above it");
  assert.equal(offer([`${opus} advisor=none~opus`]), null, "an answered row asks nothing again");
  for (const stale of ["advisor=none~sonnet", "advisor=opus"])
    assert.deepEqual(offer([`${opus} ${stale}`]), { family: "opus" }, `${stale} answers nothing under this ceiling`);
  assert.equal(offer([opus], { CLAUDE_CODE_DISABLE_ADVISOR_TOOL: "1" }), null);
  assert.equal(offer([opus], { CLAUDE_CODE_USE_BEDROCK: "1" }), null);
  assert.equal(offer([MANUAL_ROW]), null);
});

test("drive.escalation: only a qualified list rule makes a candidate, with its own reason; the shipped policy makes none", () => {
  assert.equal(setup(cycle({ state: [DRIVE_ROW], plan: WIDE }), { knobsLine: KNOBS }).drive.escalation, null,
    "files and dependencies no longer list a task");
  const r = listing(cycle({ state: [DRIVE_ROW], plan: WIDE }));
  assert.deepEqual(r.drive.escalation, SONNET_UP(WIDE, [TASK_2]));
  const answered = `${DRIVE_ROW} escalate=none@${escalationPlanHash(WIDE)}~haiku`;
  assert.equal(listing(cycle({ state: [answered], plan: WIDE })).drive.escalation, null);
  const otherCeiling = `${DRIVE_ROW} escalate=none@${escalationPlanHash(WIDE)}~opus`;
  assert.notEqual(listing(cycle({ state: [otherCeiling], plan: WIDE })).drive.escalation, null,
    "an answer given under another ceiling is asked again");
});

test("drive.action: an auto style starts on no result, a resumable end or a crash, and gates on an end that needs an answer", () => {
  const c = cycle({ state: [DRIVE_ROW] });
  const fresh = setup(c);
  assert.deepEqual([fresh.drive.action, fresh.drive.gate], ["start", null]);
  assert.deepEqual([fresh.drive.result.outcome, fresh.drive.result.next], [null, "none"]);
  for (const end of [runEnd("interrupted", { code: 130 }), runEnd("failed"), runEnd("budget", { code: 6, reason: "wait-cap" })]) {
    const r = setup(ended(c, end));
    assert.deepEqual([r.drive.action, r.drive.result.next, r.drive.gate], ["start", "restart", null], `${end.outcome} ${end.reason}`);
  }
  const rewound = setup(ended(c, runEnd("complete", { code: 0 })));
  assert.deepEqual([rewound.drive.action, rewound.drive.result.next], ["start", "none"], "a complete run with the stage back at execution");
  const crashed = setup(deadLock(cycle({ state: [DRIVE_ROW] })));
  assert.deepEqual([crashed.drive.action, crashed.drive.result.outcome, crashed.drive.result.running], ["start", "crashed", false]);
  const blocked = setup(ended(c, runEnd("gate-stop", { code: 4, reason: "needs-user", task: "2", detail: "task 2: blocked" })));
  assert.deepEqual([blocked.action, blocked.drive.action, blocked.drive.gate],
    ["drive", "gate", { reason: "needs-user", detail: "task 2: blocked", task: "2", settled: false, pendingDecision: null }]);
  const knob = setup(ended(cycle(), runEnd("stalled", { code: 5 })), { knobsLine: knobsWith("unattended") });
  assert.deepEqual([knob.drive.action, knob.drive.writeRow, knob.drive.gate.reason, knob.drive.confirm], ["gate", null, "stalled", null],
    "the row is written from the gate question's answer (references/drive.md), never from the knob");
  const manual = setup(ended(cycle({ state: [MANUAL_ROW] }), runEnd("stalled", { code: 5 })));
  assert.deepEqual([manual.drive.action, manual.drive.gate], ["manual", null]);
});

// spec §1, the gate question per reason: continue's own gates were computed and answered on this very
// call, so a driver that stopped on one of them needs no question of its own.
test("drive.action: a gate whose reason continue's own gates just answered is settled; every other reason is a question", () => {
  const c = cycle({ state: [DRIVE_ROW] });
  for (const reason of ["knob-drift", "foreign-state", "resume-check", "branch", "depth-at-start", "no-driver", "not-opted-in"]) {
    const r = setup(ended(c, runEnd("gate-stop", { code: 4, reason })));
    assert.deepEqual([r.drive.action, r.drive.gate?.reason, r.drive.gate?.settled], ["gate", reason, true], reason);
  }
  for (const [end, reason] of [
    [runEnd("gate-stop", { code: 4, reason: "needs-user", task: "2" }), "needs-user"],
    [runEnd("gate-stop", { code: 4, reason: "sweep-fallback" }), "sweep-fallback"],
    [runEnd("gate-stop", { code: 4, reason: "scope-change" }), "scope-change"],
    [runEnd("gate-stop", { code: 4, reason: "advisor-cap" }), "advisor-cap"],
    [runEnd("stalled", { code: 5 }), "stalled"],
    [runEnd("environment", { code: 3 }), "environment"],
    [runEnd("budget", { code: 6, reason: "max-usd" }), "max-usd"],
    [runEnd("stopped", { code: 130 }), "stopped"],
    [runEnd("interrupted", { code: 130, progressed: false, noProgressEnds: 2 }), "no-progress"],
  ]) {
    const r = setup(ended(c, end));
    assert.deepEqual([r.drive.action, r.drive.gate?.reason, r.drive.gate?.settled], ["gate", reason, false], reason);
  }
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

const stateOf = (c) => readFileSync(c.statePath, "utf8");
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

test("format: an unparseable row stops with cycle-format", () => {
  const r = setup(cycle({ state: ["- format: one"] }));
  assert.deepEqual([r.action, r.stopReason], ["stop", "cycle-format"]);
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

test("format: beside a running driver an interactive resume attaches and changes nothing", () => {
  const c = cycle({ state: [DRIVE_ROW], ledger: [] });
  withLock(c, () => {
    const r = setup(c);
    assert.equal(r.drive.action, "attach");
    assert.doesNotMatch(stateOf(c), /^- format:/m);
  });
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
  const env = { PATH: process.env.PATH, HOME: home, CLAUDE_DOCTOR_PROJECTS: home };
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
  const section = readFileSync(join(ROOT, "commands/continue.md"), "utf8").split("\n## Execution resume\n")[1]?.split("\n## ")[0] ?? "";
  assert.ok(section.includes("scripts/wave-setup.mjs"), "commands/continue.md § Execution resume no longer runs wave-setup.mjs");
  const spans = [...section.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const appends = spans.filter((s) => /run-record\.mjs append .*--kind session/.test(s));
  assert.equal(appends.length, 1, "§ Execution resume must carry exactly one --kind session append");
  assert.ok(!appends[0].includes("wave-setup"), "the session append is folded into the wave-setup call");
  assert.ok(spans.filter((s) => s.includes("wave-setup.mjs")).every((s) => !s.includes("--kind session")));
  const source = readFileSync(SCRIPT, "utf8");
  assert.ok(!source.includes("--kind session") && !source.includes("run-record"), "scripts/wave-setup.mjs appends or names the session row");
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

function drivenWithLock(env, opts = {}) {
  const c = cycle({ state: [DRIVE_ROW, `- format: ${CURRENT_FORMAT}`], ledger: [] });
  const before = readFileSync(c.statePath, "utf8");
  let r;
  withLock(c, () => { r = setup(c, { drive: true, env: { DEVCYCLE_DRIVE_TOKEN: TOKEN, ...env }, ...opts }); });
  return { r, changed: readFileSync(c.statePath, "utf8") !== before };
}

test("driver version: equal carries on", () => {
  const { r } = drivenWithLock({ DEVCYCLE_DRIVER_PLUGIN_VERSION: "1.2.3" }, { pluginVersion: "1.2.3" });
  assert.equal(r.action, "resume");
});

test("driver version: a different one stops plugin-updated, naming both and the restart", () => {
  const { r, changed } = drivenWithLock({ DEVCYCLE_DRIVER_PLUGIN_VERSION: "1.2.3" }, { pluginVersion: "1.3.0" });
  assert.deepEqual([r.action, r.stopReason], ["stop", "plugin-updated"]);
  assert.equal(r.stopDetail, pluginUpdateDetail("1.2.3", "1.3.0"));
  assert.match(r.stopDetail, /from 1\.2\.3 to 1\.3\.0/);
  assert.match(r.stopDetail, /Restart Claude Code/);
  assert.equal(changed, false);
});

test("driver version: an older file never migrates in a mismatched session", () => {
  const c = cycle({ state: [DRIVE_ROW], ledger: [] });
  withLock(c, () => {
    const r = setup(c, { drive: true, pluginVersion: "1.3.0", env: { DEVCYCLE_DRIVE_TOKEN: TOKEN, DEVCYCLE_DRIVER_PLUGIN_VERSION: "1.2.3" } });
    assert.equal(r.stopReason, "plugin-updated");
    assert.doesNotMatch(readFileSync(c.statePath, "utf8"), /^- format:/m);
  });
});

test("driver version: absent means a driver from before this change, and only needs-user reaches it", () => {
  const { r } = drivenWithLock({}, { pluginVersion: "1.3.0" });
  assert.deepEqual([r.action, r.stopReason], ["stop", "needs-user"]);
  assert.match(r.stopDetail, /to 1\.3\.0/);
});

test("driver version: an unreadable installed version never blocks", () => {
  const { r } = drivenWithLock({ DEVCYCLE_DRIVER_PLUGIN_VERSION: "1.2.3" }, { pluginVersion: null });
  assert.equal(r.action, "resume");
});

test("driver version: a driver that could not read its own version stops its sessions needs-user, and claims no update", () => {
  const { r, changed } = drivenWithLock({ DEVCYCLE_DRIVER_PLUGIN_VERSION: UNREADABLE_PLUGIN_VERSION }, { pluginVersion: "1.3.0" });
  assert.deepEqual([r.action, r.stopReason], ["stop", "needs-user"]);
  assert.match(r.stopDetail, /could not read its devcycle plugin version when it started/);
  assert.match(r.stopDetail, /cannot confirm/);
  assert.match(r.stopDetail, /Restart Claude Code, then run \/devcycle:continue/);
  assert.doesNotMatch(r.stopDetail, /updated|1\.3\.0/, "nothing is known to have changed, so the detail names no version");
  assert.doesNotMatch(r.stopDetail, /[;&|`\n]|\$\(/, "drive-signal takes one line with none of ; & | $( or a backtick");
  assert.notDeepEqual(r.stopDetail, drivenWithLock({}, { pluginVersion: "1.3.0" }).r.stopDetail, "told apart from a driver that predates the variable");
  assert.equal(changed, false);
});

test("driver version: a driver that could not read its version stops a session that cannot read its own either", () => {
  const { r, changed } = drivenWithLock({ DEVCYCLE_DRIVER_PLUGIN_VERSION: UNREADABLE_PLUGIN_VERSION }, { pluginVersion: null });
  assert.deepEqual([r.action, r.stopReason], ["stop", "needs-user"]);
  assert.match(r.stopDetail, /could not read its devcycle plugin version when it started/);
  assert.equal(changed, false);
});

test("driver version: an interactive resume is never asked about it", () => {
  assert.notEqual(setup(cycle({ ledger: [] }), { pluginVersion: "1.3.0" }).stopReason, "plugin-updated");
});

test("plugin-updated and cycle-format stay out of the reasons that restart on their own", () => {
  const source = readFileSync(SCRIPT, "utf8");
  const settled = source.match(/const SETTLED_REASONS = new Set\(\[([^\]]*)\]\)/)[1];
  assert.doesNotMatch(settled, /plugin-updated|cycle-format/);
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
  { skip: process.platform === "win32" && 'POSIX-only: Windows reads start times through PowerShell, not ps, covered by "holderLiveness: on Windows a PowerShell that cannot run leaves a live pid unverified, and a finished one gone" in drive-result.test.mjs' }, () => {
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

// #412: the output carries one answer. Only a walk, manual or driven, carries the wave to walk;
// every other drive action is the drive step's, with the walk fields empty.
test("action: drive under start, ask, gate and attach, with no walk fields; resume only for a manual walk or a driven session", () => {
  const ledger = [committed(1)];
  const walkFields = (r) => [r.wave, r.tasks, r.dispatchable, r.entryLines];
  const none = [null, [], [], []];
  const started = setup(cycle({ ledger }), { knobsLine: knobsWith("unattended") });
  assert.deepEqual([started.action, started.drive.action, started.drive.writeRow, ...walkFields(started)], ["drive", "start", "auto", ...none]);
  assert.deepEqual([started.overview.nextWave, started.ledgerSlot], [1, "fresh"], "the start path still reads the overview and the ledger slot");
  const asked = setup(cycle({ ledger }), { knobsLine: KNOBS });
  assert.deepEqual([asked.action, asked.drive.action, ...walkFields(asked)], ["drive", "ask", ...none]);
  const gated = setup(ended(cycle({ state: [DRIVE_ROW], ledger }), runEnd("stalled", { code: 5 })));
  assert.deepEqual([gated.action, gated.drive.action, ...walkFields(gated)], ["drive", "gate", ...none]);
  const attached = cycle({ state: [DRIVE_ROW], ledger });
  withLock(attached, () => {
    const r = setup(attached);
    assert.deepEqual([r.action, r.drive.action, ...walkFields(r)], ["drive", "attach", ...none]);
    const own = driven(attached);
    assert.deepEqual([own.action, own.drive.action, own.wave, own.tasks.map((t) => t.task), own.entryLines.length > 0], ["resume", "none", 1, ["1", "2"], true]);
  });
  const walked = setup(cycle({ state: [MANUAL_ROW], ledger }), { knobsLine: knobsWith("unattended") });
  assert.deepEqual([walked.action, walked.drive.action, walked.wave, walked.tasks.map((t) => t.task), walked.dispatchable.map((t) => t.task)],
    ["resume", "manual", 1, ["1", "2"], ["2"]]);
  assert.ok(walked.entryLines.length > 0, "a manual walk carries its entry lines");
});

// #417: a lock this machine cannot take is reported before any row is written, so a start never
// fails after the auto row is down.
test("drive.action unavailable: a start, a recorded auto row, an ask or a gate becomes unavailable when lockUnavailable names a reason", () => {
  const ledger = [committed(1)];
  const noLock = () => "no lock here";
  const cases = {
    start: setup(cycle({ ledger }), { knobsLine: knobsWith("unattended"), lockUnavailable: noLock }),
    auto: setup(cycle({ state: [DRIVE_ROW], ledger }), { lockUnavailable: noLock }),
    ask: setup(cycle({ ledger }), { knobsLine: KNOBS, lockUnavailable: noLock }),
    gate: setup(ended(cycle({ state: [DRIVE_ROW], ledger }), runEnd("stalled", { code: 5 })), { lockUnavailable: noLock }),
  };
  for (const [name, r] of Object.entries(cases)) {
    const { action, writeRow, confirm, gate, reason } = r.drive;
    assert.deepEqual([r.action, action, writeRow, confirm, gate, reason, r.wave, r.tasks, r.dispatchable],
      ["drive", "unavailable", null, null, null, "no lock here", null, [], []], name);
  }
});

test("drive.action unavailable: a manual row and a running driver never consult lockUnavailable", () => {
  let calls = 0;
  const counted = () => (calls++, "no lock here");
  const ledger = [committed(1)];
  const walked = setup(cycle({ state: [MANUAL_ROW], ledger }), { knobsLine: knobsWith("unattended"), lockUnavailable: counted });
  assert.equal(walked.drive.action, "manual");
  const attached = cycle({ state: [DRIVE_ROW], ledger });
  withLock(attached, () => assert.equal(setup(attached, { lockUnavailable: counted }).drive.action, "attach"));
  assert.equal(calls, 0, "lockUnavailable was called for manual or attach");
});

test("drive.action: lockUnavailable returning null leaves start, auto, ask, gate and manual as they were", () => {
  const ledger = [committed(1)];
  const decide = (c, opts) => {
    const r = setup(c, { ...opts, lockUnavailable: () => null });
    return [r.action, r.drive.action, r.drive.writeRow];
  };
  assert.deepEqual(decide(cycle({ ledger }), { knobsLine: knobsWith("unattended") }), ["drive", "start", "auto"]);
  assert.deepEqual(decide(cycle({ state: [DRIVE_ROW], ledger }), {}), ["drive", "start", null]);
  assert.deepEqual(decide(cycle({ ledger }), { knobsLine: KNOBS }), ["drive", "ask", null]);
  assert.deepEqual(decide(ended(cycle({ state: [DRIVE_ROW], ledger }), runEnd("stalled", { code: 5 })), {}), ["drive", "gate", null]);
  assert.deepEqual(decide(cycle({ state: [MANUAL_ROW], ledger }), {}), ["resume", "manual", null]);
});

test("references/drive.md's Drive actions table has an unavailable row", () => {
  assert.match(readFileSync(join(ROOT, "references/drive.md"), "utf8"), /^\| `unavailable` \| /m);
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
