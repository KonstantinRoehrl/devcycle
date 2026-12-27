// scripts/wave-setup.mjs, its drive side: who drives, what the drive fields report, when the drive
// row is written and which sessions a driver's plugin version stops.

import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sh, slowTier, writeInto } from "./helpers.mjs";
import { CURRENT_FORMAT } from "../../scripts/cycle-format.mjs";
import { pluginUpdateDetail } from "../../scripts/wave-setup.mjs";
import { UNREADABLE_PLUGIN_VERSION } from "../../scripts/verification.mjs";
import { driveTokenHash } from "../../scripts/drive-lock.mjs";
import { reviewLoopId } from "../../scripts/review-loop.mjs";
import { escalationPlanHash, loadPolicy } from "../../scripts/model-policy.mjs";
import { formatKnobsLine, resolveKnobs } from "../../scripts/resolve-knobs.mjs";
import { ROOT, SCRIPT, UNSET, KNOBS, DRIFTED, knobsWith, DRIVE_ROW, MANUAL_ROW, TOKEN, PLAN, entry, committed, keyed, positionOf, cycle, setup, driven, withLock, sessionEnv, overBudget, pastCeiling, withEmptyRuns, runEnd, ended, deadLock, stateOf } from "./wave-setup-harness.mjs";

// No price for the model: the rule cannot cost the depth and falls back to the over-budget band.
const unpricedOverBudget = (repo) => sessionEnv(repo, "claude-zephyr-9", { input: 52340, cacheRead: 100000 });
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
    [driven(drift, { knobsLine: DRIFTED }).stopReason, driven(drift, { knobsLine: KNOBS }).action], ["knob-drift", "resume"]));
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
      row: "auto", mode: "ask", watch: "end", plugins: "none", action: "none", writeRow: null, writeVia: null, confirm: null, gate: null, result: r.drive.result });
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
    const r = setup(c, { knobsLine: DRIFTED, env: overBudget(c.repo) });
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

const ONE_WAVE = PLAN.slice(0, PLAN.indexOf("### Task 3:")) + "## Dispatch Map\n\n- Wave 1: Task 1, Task 2 (file-disjoint)\n";

test("drive.action: a one-wave plan with no drive: row is walked under ask and unattended, recorded via=one-wave", () => {
  for (const mode of ["ask", "unattended"]) {
    const r = setup(cycle({ plan: ONE_WAVE }), { knobsLine: knobsWith(mode) });
    assert.deepEqual([r.action, r.drive.action, r.drive.writeRow, r.drive.writeVia, r.drive.confirm, r.drive.gate], ["resume", "manual", "manual", "one-wave", null, null], mode);
    assert.deepEqual([r.wave, r.tasks.length, r.dispatchable.length], [1, 2, 2], `${mode}: the walk fields are blanked`);
  }
});

test("drive.action: the one-wave rule reads the plan's waves, never the session's model, and leaves every other start as it was", () => {
  const decide = (c, mode, opts = {}) => {
    const { drive } = setup(c, { knobsLine: knobsWith(mode), ...opts });
    return [drive.action, drive.writeRow, drive.writeVia];
  };
  assert.deepEqual(decide(cycle(), "unattended"), ["start", "auto", "knob"], "two waves");
  assert.deepEqual(decide(cycle(), "ask"), ["ask", null, null], "two waves");
  assert.deepEqual(decide(cycle({ ledger: [committed(1), committed(2)] }), "unattended"), ["start", "auto", "knob"], "one wave left of two");
  assert.deepEqual(decide(cycle({ plan: PLAN.slice(0, PLAN.indexOf("## Dispatch Map")) }), "unattended"), ["start", "auto", "knob"], "no Dispatch Map");
  assert.deepEqual(decide(cycle({ plan: ONE_WAVE }), "manual"), ["manual", "manual", "knob"], "the user's own setting chose the walk");
  assert.deepEqual(decide(cycle({ plan: ONE_WAVE, state: [DRIVE_ROW] }), "unattended"), ["start", null, null], "a recorded auto row");
  assert.deepEqual(decide(cycle({ plan: ONE_WAVE, state: [MANUAL_ROW] }), "unattended"), ["manual", null, null], "a recorded manual row");
  const stopped = () => ended(cycle({ plan: ONE_WAVE }), runEnd("stalled", { code: 5 }));
  assert.deepEqual(decide(stopped(), "unattended"), ["gate", null, null], "a driver end that waits for an answer");
  assert.deepEqual(decide(stopped(), "ask"), ["ask", null, null], "a driver end that waits for an answer");
  for (const model of ["claude-opus-5-6", "claude-sonnet-5-6"]) {
    const c = cycle({ plan: ONE_WAVE });
    assert.deepEqual(decide(c, "unattended", { env: sessionEnv(c.repo, model) }), ["manual", "manual", "one-wave"], model);
  }
});

test("drive.action: a via=one-wave row stops deciding once the plan has several waves, so the run starts as with no row", () => {
  const row = "- drive: manual chosen=2026-12-23T09:00:00Z via=one-wave";
  const start = (opts, mode) => {
    const r = setup(cycle(opts), { knobsLine: knobsWith(mode) });
    const { result, ...drive } = r.drive;
    return [r.action, r.wave, r.tasks.length, drive];
  };
  for (const mode of ["unattended", "ask", "manual"])
    assert.deepEqual(start({ state: [row] }, mode), start({}, mode), mode);
  const kept = setup(cycle({ plan: ONE_WAVE, state: [row] }), { knobsLine: knobsWith("unattended") });
  assert.deepEqual([kept.drive.action, kept.drive.writeRow, kept.drive.row, kept.drive.via], ["manual", null, "manual", "one-wave"], "one wave still");
  for (const via of ["answer", "knob"]) {
    const { drive } = setup(cycle({ state: [`- drive: manual chosen=2026-12-23T09:00:00Z via=${via}`] }), { knobsLine: knobsWith("unattended") });
    assert.deepEqual([drive.action, drive.writeRow, drive.row, drive.via], ["manual", null, "manual", via], via);
  }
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
const SONNET_UP = (plan, tasks) => ({ family: "sonnet", model: "claude-sonnet-5-6", sessionModel: "claude-haiku-4-5", planHash: escalationPlanHash(plan), tasks });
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
  const pinned = cycle({ state: [DRIVE_ROW, `- ${KNOBS.replace("subagentModel=auto", "subagentModel=claude-haiku-4-5")}`], plan: WIDE });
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
  const asked = withEmptyRuns(() => listing(ask, { env: sessionEnv(ask.repo, "claude-sonnet-5-6") }));
  assert.equal(asked.drive.action, "ask");
  assert.deepEqual(asked.drive.escalation,
    { family: "opus", model: "claude-opus-5-6", sessionModel: "claude-sonnet-5-6", planHash: escalationPlanHash(WIDE), tasks: [TASK_2] });
  assert.equal(listing(cycle({ plan: WIDE })).drive.escalation, null, "a session model that cannot be read asks nothing");
  const gated = listing(ended(cycle({ state: [DRIVE_ROW], plan: WIDE }), runEnd("stalled", { code: 5 })));
  assert.deepEqual([gated.drive.action, gated.drive.escalation], ["gate", SONNET_UP(WIDE, [TASK_2])]);
  assert.equal(listing(cycle({ state: [MANUAL_ROW], plan: WIDE })).drive.escalation, null);
  const fable = "- drive: auto model=claude-fable-5-2 opted=2026-11-29T10:00:00Z via=answer";
  assert.equal(listing(cycle({ state: [fable], plan: WIDE })).drive.escalation, null, "no priced family ranks above Fable");
  const attached = cycle({ state: [DRIVE_ROW], ledger: [committed(1)], plan: WIDE });
  withLock(attached, () => assert.equal("escalation" in setup(attached).drive, false));
});

const OPUS_ROW = `- drive: auto model=claude-opus-5-6 effort=high opted=2026-12-05T09:00:00Z via=answer escalate=none@${escalationPlanHash(PLAN)}~opus advisor=opus~opus`;
const DRIVE_ROW_SCRIPT = fileURLToPath(new URL("../../scripts/drive-row.mjs", import.meta.url));

test("drive.ceilingMismatch: a /model switch after the row exists is reported, and the run-under-live answer clears every old approval", () => {
  const c = cycle({ state: [OPUS_ROW] });
  const switched = withEmptyRuns(() => setup(c, { knobsLine: KNOBS, env: sessionEnv(c.repo, "claude-sonnet-5-6") }));
  assert.equal(switched.drive.action, "start");
  assert.deepEqual(switched.drive.ceilingMismatch, { row: "claude-opus-5-6", live: "claude-sonnet-5-6" });
  assert.equal(switched.drive.escalate, `none@${escalationPlanHash(PLAN)}~opus`);
  const same = cycle({ state: [OPUS_ROW] });
  assert.equal(withEmptyRuns(() => setup(same, { knobsLine: KNOBS, env: sessionEnv(same.repo, "claude-opus-5-6") })).drive.ceilingMismatch, null);
  assert.equal(setup(cycle({ state: [OPUS_ROW] }), { knobsLine: KNOBS }).drive.ceilingMismatch, null, "an unreadable live model reports nothing");
  const answered = spawnSync(process.execPath, [DRIVE_ROW_SCRIPT, "--state", c.statePath, "--ceiling", "claude-sonnet-5-6", "--effort", "high"], { encoding: "utf8" });
  assert.equal(answered.status, 0, answered.stderr);
  const after = withEmptyRuns(() => setup(c, { knobsLine: KNOBS, env: sessionEnv(c.repo, "claude-sonnet-5-6") }));
  assert.equal(after.drive.ceilingMismatch, null);
  assert.equal(after.drive.model, "claude-sonnet-5-6");
  assert.equal("escalate" in after.drive, false);
  const attached = cycle({ state: [OPUS_ROW], ledger: [committed(1)] });
  withLock(attached, () => assert.equal("ceilingMismatch" in setup(attached, { env: sessionEnv(attached.repo, "claude-sonnet-5-6") }).drive, false));
});

test("a leftover advisor= answer is neither reported nor asked about, and the rest of the row still reads", () => {
  const opus = "- drive: auto model=claude-opus-5-6 effort=high opted=2026-12-05T09:00:00Z via=answer";
  for (const leftover of ["", " advisor=opus~opus", " advisor=opus:5~opus", " advisor=opus", " advisor=none~sonnet"]) {
    const { drive } = setup(cycle({ state: [`${opus}${leftover}`] }), { knobsLine: KNOBS });
    assert.deepEqual([drive.action, drive.model, drive.via], ["start", "claude-opus-5-6", "answer"], leftover);
    assert.deepEqual(["advisor" in drive, "advisorOffer" in drive], [false, false], leftover);
  }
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

test("plugin-updated and cycle-format stay out of the reasons that restart on their own", slowTier(), () => {
  const source = readFileSync(SCRIPT, "utf8");
  const settled = source.match(/const SETTLED_REASONS = new Set\(\[([^\]]*)\]\)/)[1];
  assert.doesNotMatch(settled, /plugin-updated|cycle-format/);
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

test("references/drive.md's Drive actions table has an unavailable row", slowTier(), () => {
  assert.match(readFileSync(join(ROOT, "references/drive.md"), "utf8"), /^\| `unavailable` \| /m);
});

// #813: past the waves the same gates decide, and nothing is walked from a wave.
const THROUGH_ROW = `${DRIVE_ROW} via=answer through=finish`;
const NOT_RENDERED = "- checklist: none — on-device not applicable (docs only)";
const atStage = (stage, state = [THROUGH_ROW], ledger = [committed(1), committed(2), committed(3)]) => {
  const c = cycle({ state, ledger });
  writeFileSync(c.statePath, stateOf(c).replace("- stage: execution", `- stage: ${stage}`));
  return c;
};
const NO_WAVE = { wave: null, tasks: [], dispatchable: [], pendingDecision: null };
const waveOf = ({ wave, tasks, dispatchable, pendingDecision }) => ({ wave, tasks, dispatchable, pendingDecision });

test("past the waves: a through=finish row takes the drive actions at the branch review and at finish, with no wave", () => {
  for (const [stage, state] of [["branch-review", [THROUGH_ROW]], ["finish", [THROUGH_ROW, NOT_RENDERED]]]) {
    const c = atStage(stage, state);
    const start = setup(c, { knobsLine: knobsWith("unattended") });
    assert.deepEqual([start.action, start.drive.action, start.drive.confirm, start.drive.escalation, start.state.stage], ["drive", "start", false, null, stage]);
    assert.deepEqual(waveOf(start), NO_WAVE);
    assert.ok(start.entryLines[0]?.startsWith("entry: "), `the stage's entry lines: ${start.entryLines}`);
    withLock(c, () => assert.deepEqual([setup(c).action, setup(c).drive.action], ["drive", "attach"]));
    const gate = setup(ended(c, runEnd("gate-stop", { code: 4, reason: "needs-user", detail: "review cap reached: the export drops the last row" })));
    assert.deepEqual([gate.drive.action, gate.drive.gate], ["gate",
      { reason: "needs-user", detail: "review cap reached: the export drops the last row", task: null, settled: false, pendingDecision: null }]);
    assert.equal(setup(ended(c, runEnd("interrupted"))).drive.action, "start");
  }
});

test("past the waves: any other row leaves the stage to the person's own session, with its entry lines", () => {
  const cases = [["branch-review", [`${DRIVE_ROW} via=answer`]], ["branch-review", []], ["branch-review", [`${MANUAL_ROW} through=finish`]],
    ["finish", [THROUGH_ROW, "- checklist: docs/checklists/x.md"]], ["finish", [`${DRIVE_ROW} via=answer`, NOT_RENDERED]]];
  for (const [stage, state] of cases) {
    const c = atStage(stage, state);
    if (state[1]?.includes("docs/checklists")) writeInto(c.repo, "docs/checklists/x.md", "- [ ] item\n");
    const r = setup(c, { knobsLine: knobsWith("unattended") });
    assert.deepEqual([r.action, r.drive.action, waveOf(r)], ["walk-stage", undefined, NO_WAVE], `${stage} ${state.join(" ")}`);
    assert.ok(r.entryLines.some((l) => l.includes(stage === "finish" ? "finishing-the-cycle.md" : "reviewing-the-branch.md")), r.entryLines.join("\n"));
  }
  assert.equal(setup(atStage("on-device")).stopReason, "resume-check", "no other stage is wave-setup's");
});

test("past the waves: a driven session passes execution's own checks, then gets the stage's entry lines", () => {
  const at = (stage = "branch-review", state = [THROUGH_ROW], opts = {}, before = () => {}) => {
    const c = atStage(stage, state);
    before(c);
    return withLock(c, () => driven(c, typeof opts === "function" ? opts(c) : opts));
  };
  for (const [stage, state] of [["branch-review", [THROUGH_ROW]], ["finish", [THROUGH_ROW, NOT_RENDERED]]]) {
    const r = at(stage, state);
    assert.deepEqual([r.action, r.drive.action, waveOf(r)], ["resume", "none", NO_WAVE], stage);
    assert.ok(r.entryLines[0].startsWith("entry: "), r.entryLines[0]);
  }
  assert.equal(driven(atStage("branch-review")).stopReason, "no-driver");
  assert.equal(at("branch-review", []).stopReason, "not-opted-in");
  assert.equal(at("branch-review", [`${DRIVE_ROW} via=answer`]).stopReason, "resume-check", "a row without through= never reviews");
  assert.equal(at("finish", [THROUGH_ROW]).stopReason, "resume-check", "finish after an on-device check stays the person's");
  assert.equal(at("branch-review", [THROUGH_ROW, `- ${KNOBS}`], { knobsLine: DRIFTED }).stopReason, "knob-drift");
  assert.equal(at("branch-review", [THROUGH_ROW], {}, (c) => sh("git", ["checkout", "-q", "main"], { cwd: c.repo })).stopReason, "branch");
  assert.equal(at("branch-review", [THROUGH_ROW], { env: { DEVCYCLE_DRIVER_PLUGIN_VERSION: "0.0.1" } }).stopReason, "plugin-updated");
  withEmptyRuns(() => assert.equal(at("branch-review", [THROUGH_ROW], (c) => ({ env: pastCeiling(c.repo) })).stopReason, "depth-at-start"));
});
