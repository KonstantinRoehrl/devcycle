import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EFFORT_CAP, classStepOf, ladderRung, loadPolicy, qualifiedRules, resolveRole, stepEffort } from "../../scripts/model-policy.mjs";
import * as pool from "../../scripts/model-pool.mjs";
import { fileURLToPath } from "node:url";

const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-5";
const HAIKU = "claude-haiku-5-5";
const FABLE = "claude-fable-5-2";
const UNRANKED = "claude-nova-1";
const policy = loadPolicy();
const table = pool.loadTable();
const POOL_CLI = fileURLToPath(new URL("../../scripts/model-pool.mjs", import.meta.url));
const impl = (failures, opts = {}) => resolveRole("implementer", {
  ceiling: OPUS, policy, ...opts,
  facts: { failures, baseEffort: "high", effortReachable: true, ...(opts.facts ?? {}) },
});
const pick = (r) => [r.model, r.dispatch, r.effort, r.tier, r.outcome, r.rung];
const withRules = (rules) => ({ ...policy, qualifiedRules: rules });
const START = { id: "test-start", kind: "start", reason: "creates a file", evaluation: "test", when: [{ fact: "newFiles", op: ">", value: 0 }] };
const LIST = { id: "test-list", kind: "list", reason: "touches a file", evaluation: "test", when: [{ fact: "files", op: ">=", value: 1 }] };

test("the shipped policy has no qualified rule and no reviewer limits", () => {
  assert.deepEqual(policy.qualifiedRules, []);
  assert.equal(policy.roles["task-reviewer"].limits, undefined);
  assert.equal(EFFORT_CAP, "xhigh");
});

test("ladderRung: one plus the verified failures, never above 3", () => {
  for (const [failures, rung] of [[0, 1], [1, 2], [2, 3], [5, 3], [-1, 1], [undefined, 1], [1.9, 2]])
    assert.equal(ladderRung(failures), rung, String(failures));
});

test("stepEffort climbs the level order, capped at xhigh; a non-level does not climb", () => {
  assert.deepEqual(stepEffort("low", 1), { effort: "medium", stepped: 1 });
  assert.deepEqual(stepEffort("high", 1), { effort: "xhigh", stepped: 1 });
  assert.deepEqual(stepEffort("medium", 2), { effort: "xhigh", stepped: 2 });
  assert.deepEqual(stepEffort("high", 2), { effort: "xhigh", stepped: 1 });
  assert.deepEqual(stepEffort("xhigh", 1), { effort: "xhigh", stepped: 0 });
  assert.deepEqual(stepEffort("max", 1), { effort: "max", stepped: 0 });
  assert.deepEqual(stepEffort(null, 1), { effort: null, stepped: 0 });
  assert.deepEqual(stepEffort("default", 1), { effort: null, stepped: 0 });
});

test("an implementer climbs fast, fast with more effort, then the session tier", () => {
  for (const driven of [false, true]) {
    assert.deepEqual(impl(0, { driven }),
      { role: "implementer", model: SONNET, dispatch: "sonnet", effort: "inherit", tier: "fast", outcome: `model fast:${SONNET} (rung 1)`, rung: 1 });
    assert.deepEqual(pick(impl(1, { driven })), [SONNET, "sonnet", "xhigh", "fast", `model fast:${SONNET} (rung 2, effort xhigh)`, 2]);
  }
  assert.deepEqual(pick(impl(2)), [null, null, "inherit", "session", "model session (rung 3)", 3]);
  assert.deepEqual(pick(impl(2, { driven: true })), [OPUS, "opus", "inherit", "session", `model session:${OPUS} (rung 3)`, 3]);
  assert.deepEqual(pick(impl(7)), [null, null, "inherit", "session", "model session (rung 3)", 3]);
});

test("rung 2 is skipped, naming why, when effort cannot climb", () => {
  assert.equal(impl(1, { facts: { effortReachable: false } }).outcome, "model session (rung 3, rung 2 skipped: effort not reachable)");
  assert.equal(impl(1, { facts: { baseEffort: null } }).outcome, "model session (rung 3, rung 2 skipped: effort unknown)");
  assert.equal(impl(1, { facts: { baseEffort: "xhigh" } }).outcome, "model session (rung 3, rung 2 skipped: effort at cap)");
  assert.equal(impl(1, { facts: { baseEffort: "max" } }).outcome, "model session (rung 3, rung 2 skipped: effort at cap)");
  assert.equal(impl(1, { facts: { effortReachable: false, baseEffort: null } }).outcome, "model session (rung 3, rung 2 skipped: effort not reachable)");
  assert.equal(impl(1, { driven: true, facts: { effortReachable: false } }).outcome, `model session:${OPUS} (rung 3, rung 2 skipped: effort not reachable)`);
  assert.equal(impl(1, { facts: { effortReachable: false } }).rung, 3);
});

test("where the session tier is the fast tier, the ladder raises effort and never the class", () => {
  const onSonnet = (failures, facts) => impl(failures, { ceiling: SONNET, facts });
  assert.deepEqual(pick(onSonnet(0)), [SONNET, "sonnet", "inherit", "fast", `model fast:${SONNET} (rung 1)`, 1]);
  assert.deepEqual(pick(onSonnet(1, { baseEffort: "medium" })), [SONNET, "sonnet", "high", "fast", `model fast:${SONNET} (rung 2, effort high)`, 2]);
  assert.deepEqual(pick(onSonnet(2, { baseEffort: "medium" })), [SONNET, "sonnet", "xhigh", "fast", `model fast:${SONNET} (rung 3, effort xhigh)`, 3]);
  assert.equal(onSonnet(2, { baseEffort: "high" }).outcome, `model fast:${SONNET} (rung 3, effort xhigh)`);
  assert.deepEqual(pick(onSonnet(2, { baseEffort: "xhigh" })), [SONNET, "sonnet", "inherit", "fast", `model fast:${SONNET} (rung 3, no stronger tier or effort)`, 3]);
  assert.equal(onSonnet(1, { effortReachable: false }).outcome, `model fast:${SONNET} (rung 3, no stronger tier or effort)`);
  assert.equal(impl(1, { ceiling: SONNET, driven: true }).model, SONNET);
});

test("a pin keeps its model on every rung and climbs effort only", () => {
  assert.deepEqual(pick(impl(0, { knob: SONNET })), [SONNET, "sonnet", "inherit", "knob", `model ${SONNET} (pinned, rung 1)`, 1]);
  assert.equal(impl(1, { knob: SONNET }).outcome, `model ${SONNET} (pinned, rung 2, effort xhigh)`);
  assert.equal(impl(2, { knob: SONNET, facts: { baseEffort: "medium" } }).outcome, `model ${SONNET} (pinned, rung 3, effort xhigh)`);
  assert.equal(impl(2, { knob: SONNET, facts: { baseEffort: "xhigh" } }).outcome, `model ${SONNET} (pinned, rung 3, no stronger tier or effort)`);
  assert.equal(impl(0, { ceiling: SONNET, knob: OPUS }).outcome, `model ${SONNET} (pinned, clamped from ${OPUS}, rung 1)`);
});

test("a pool's class step picks its entry; effort climbs inside an entry", () => {
  const two = `${SONNET},${OPUS}`;
  assert.deepEqual(pick(impl(0, { knob: two })), [SONNET, "sonnet", "inherit", "knob", `model ${SONNET} (pooled: entry 1/2, rung 1)`, 1]);
  assert.equal(impl(1, { knob: two }).outcome, `model ${SONNET} (pooled: entry 1/2, rung 2, effort xhigh)`);
  assert.deepEqual(pick(impl(2, { knob: two })), [OPUS, "opus", "inherit", "knob", `model ${OPUS} (pooled: entry 2/2, rung 3)`, 3]);
  assert.equal(impl(2, { ceiling: SONNET, knob: two }).outcome, `model ${SONNET} (pooled: entry 2/2, clamped from ${OPUS}, rung 3, effort xhigh)`);
  assert.equal(impl(2, { knob: `${HAIKU},${SONNET}` }).outcome, `model ${SONNET} (pooled: entry 2/2, rung 3)`);
});

test("a start rule begins its task on rung 3; a list rule lets an approval lift it", () => {
  const start = (newFiles) => impl(0, { policy: withRules([START]), facts: { task: { newFiles } } });
  assert.deepEqual(pick(start(1)), [null, null, "inherit", "session", "model session (rung 3, start rule test-start)", 3]);
  assert.equal(start(0).outcome, `model fast:${SONNET} (rung 1)`);
  const escalation = { family: "fable", id: FABLE };
  const listed = (files) => impl(0, { policy: withRules([LIST]), escalation, facts: { task: { files } } });
  assert.deepEqual(pick(listed(2)), [FABLE, "fable", "inherit", "escalated", `model escalated:${FABLE} (approved escalation)`, 1]);
  assert.equal(listed(0).outcome, `model fast:${SONNET} (rung 1)`);
  assert.equal(impl(0, { escalation, facts: { task: { files: 9 } } }).outcome, `model fast:${SONNET} (rung 1)`);
});

test("qualifiedRules: every condition must hold; a missing fact fails it", () => {
  const p = withRules([
    { id: "a", kind: "list", reason: "r-a", evaluation: "e", when: [{ fact: "files", op: ">", value: 5 }, { fact: "deps", op: "==", value: true }] },
    { id: "b", kind: "start", reason: "r-b", evaluation: "e", when: [{ fact: "steps", op: "<=", value: 2 }] },
    { id: "c", kind: "start", reason: "r-c", evaluation: "e", when: [{ fact: "evidenceClass", op: "!=", value: "red-green" }] },
  ]);
  assert.deepEqual(qualifiedRules({ files: 6, deps: true, steps: 3, evidenceClass: "red-green" }, p), [{ id: "a", kind: "list", reason: "r-a" }]);
  assert.deepEqual(qualifiedRules({ files: 6, deps: false, steps: 2 }, p).map((r) => r.id), ["b"]);
  assert.deepEqual(qualifiedRules({ evidenceClass: "convention" }, p).map((r) => r.id), ["c"]);
  assert.deepEqual(qualifiedRules({}, p), []);
  assert.deepEqual(qualifiedRules({ files: 99, deps: true }), []);
});

test("a task reviewer follows its implementer's class step, with no line or file limit", () => {
  const review = (classStep, opts = {}) => resolveRole("task-reviewer", { ceiling: OPUS, policy, ...opts, facts: { classStep } });
  assert.deepEqual(review(0), { role: "task-reviewer", model: SONNET, dispatch: "sonnet", effort: "inherit", tier: "fast", outcome: `model fast:${SONNET} (review, class step 0)`, rung: null });
  assert.deepEqual(pick(review(1)), [null, null, "inherit", "session", "model session (review, class step 1)", null]);
  assert.equal(review(1, { driven: true }).outcome, `model session:${OPUS} (review, class step 1)`);
  assert.equal(review(1, { ceiling: SONNET }).outcome, `model fast:${SONNET} (review, class step 1)`);
  assert.equal(review(1, { knob: `${HAIKU},${SONNET}` }).outcome, `model ${SONNET} (pooled: entry 2/2, review)`);
  assert.equal(review(0, { knob: SONNET }).outcome, `model ${SONNET} (pinned, review)`);
  assert.equal(resolveRole("task-reviewer", { ceiling: OPUS, policy, facts: {} }).outcome, `model fast:${SONNET} (review, class step 0)`);
});

test("classStepOf reads from a dispatched outcome whether the round ran above the fast tier", () => {
  for (const [outcome, step] of [
    [`model fast:${SONNET} (rung 1)`, 0], [`model fast:${SONNET} (rung 2, effort xhigh)`, 0],
    ["model session (rung 3)", 1], [`model session:${OPUS} (rung 3)`, 1], [`model escalated:${FABLE} (approved escalation)`, 1],
    [`model ${OPUS} (pooled: entry 2/2, rung 3)`, 1], [`model ${OPUS} (pooled: entry 3/3, rung 3)`, 1], [`model ${SONNET} (pooled: entry 2/2, rung 3)`, 0],
    [`model ${OPUS} (pinned, rung 1)`, 1], ["", 0],
    [`model ${SONNET} (pinned, rung 2, effort xhigh)`, 0], [`model session (ceiling: ${UNRANKED} unranked)`, 1],
  ]) assert.equal(classStepOf(outcome), step, outcome);
});

test("an unrankable ceiling still falls to the session tier with its own wording", () => {
  assert.deepEqual(pick(impl(0, { ceiling: UNRANKED })), [null, null, "inherit", "session", `model session (ceiling: ${UNRANKED} unranked)`, 1]);
  assert.equal(resolveRole("branch-review", { ceiling: OPUS, policy }).rung, null);
});

test("model-pool resolves a class step to a pool entry, clamped to the ceiling, and drops the rung arithmetic", () => {
  const three = `${HAIKU},${SONNET},${OPUS}`;
  assert.deepEqual(pool.resolveModel({ value: three, classStep: 1, orchestratorId: OPUS, table }), { model: SONNET, outcome: `model ${SONNET} (pooled: entry 2/3)` });
  assert.deepEqual(pool.resolveModel({ value: three, classStep: 5, orchestratorId: OPUS, table }), { model: OPUS, outcome: `model ${OPUS} (pooled: entry 3/3)` });
  assert.deepEqual(pool.resolveModel({ value: three, classStep: 2, orchestratorId: SONNET, table }), { model: SONNET, outcome: `model ${SONNET} (pooled: entry 3/3, clamped from ${OPUS})` });
  assert.deepEqual(pool.resolveModel({ value: three, orchestratorId: OPUS, table }), { model: HAIKU, outcome: `model ${HAIKU} (pooled: entry 1/3)` });
  assert.equal(pool.rungFor, undefined);
  const cli = spawnSync(process.execPath, [POOL_CLI, "--value", three, "--orchestrator", OPUS, "--class-step", "1"], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).outcome, `model ${SONNET} (pooled: entry 2/3)`);
  assert.equal(spawnSync(process.execPath, [POOL_CLI, "--value", three, "--orchestrator", OPUS, "--signals", "1"], { encoding: "utf8" }).status, 1);
});
