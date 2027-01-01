// src/execute/hold-answers.mjs — which AskUserQuestion answers decide a hold, and the lines they write.
import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { decisionOutcome, holdDecisions, narrowingAnswered, readAnswerRecords, recordAnswers } from "../../src/execute/hold-answers.mjs";
import { narrowingDecided } from "../../scripts/review-loop.mjs";
import { taskEntries } from "../../src/execute/task-ledger.mjs";
import { writeInto } from "./helpers.mjs";
import { ANSWERS_REL } from "../../src/core/pure/devcycle-paths.mjs";

const NARROW = "node --test tests/unit/a.test.mjs";
const Q2 = "task-2-review: the gate is red on the base too. How do we go on?";
const Q5 = "task-5-review: the gate is red on the base too. How do we go on?";

function cycle() {
  const root = makeTempDir("hold-answers-");
  writeInto(root, ".devcycle/ledger.md", "Plan: `docs/plan.md`\n\n- [2026-01-01T00:01:00Z] task=2 event=review-verdict outcome=accepted ref=none key=2/review-verdict/1/0\n");
  return root;
}

test("a hold's answer decides only the task its question names, by canonical label", () => {
  assert.deepEqual(holdDecisions({ [Q2]: `Narrow the gate: ${NARROW}` }), [{ task: "2", label: "Narrow the gate", cmd: NARROW }]);
  assert.deepEqual(holdDecisions({ [Q2]: "Fix the environment" }), [{ task: "2", label: "Fix the environment", cmd: null }]);
  assert.deepEqual(holdDecisions({ [Q5]: "The red is the task's own" }), [{ task: "5", label: "The red is the task's own", cmd: null }]);
  assert.deepEqual(holdDecisions({ "Which colour?": "Narrow the gate: true" }), [], "no task named");
  assert.deepEqual(holdDecisions({ [Q2]: "Something else" }), [], "no label");
  assert.deepEqual(holdDecisions({ [Q2]: "Narrow the gate" }), [], "a narrowing with no command");
  assert.deepEqual(holdDecisions({ [Q2]: "Narrow the gate: true ref=x" }), [], "a command that would split the ledger line");
  assert.deepEqual(holdDecisions(undefined), []);
});

test("the decision outcome is read by the review loop's own readers", () => {
  assert.equal(decisionOutcome({ task: "2", label: "Fix the environment", cmd: null }), "task-2-review: Fix the environment");
  assert.equal(decisionOutcome({ task: "2", label: "Narrow the gate", cmd: NARROW }), `task-2-review: Narrow the gate — task-2-review narrow gate: ${NARROW}`);
});

test("recordAnswers appends the answer and the decision line with a fresh key, and a batch for task 5 writes nothing for task 2", () => {
  const root = cycle();
  try {
    assert.deepEqual(recordAnswers(root, { toolUseId: "toolu_1", answers: { [Q2]: `Narrow the gate: ${NARROW}`, [Q5]: "Fix the environment" } }), { decisions: 2 });
    assert.deepEqual(recordAnswers(root, { toolUseId: "toolu_2", answers: { [Q2]: "Fix the environment" } }), { decisions: 1 });
    const records = readAnswerRecords(root);
    assert.deepEqual(records.map((r) => r.toolUseId), ["toolu_1", "toolu_2"]);
    assert.match(records[0].stamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const ledger = join(root, ".devcycle/ledger.md");
    const two = taskEntries(ledger, "2").filter((e) => e.event === "user-decision");
    assert.deepEqual(two.map((e) => [e.outcome, e.ref, e.key]), [
      [`task-2-review: Narrow the gate — task-2-review narrow gate: ${NARROW}`, ANSWERS_REL, "2/user-decision/0/0"],
      ["task-2-review: Fix the environment", ANSWERS_REL, "2/user-decision/0/1"],
    ]);
    assert.equal(taskEntries(ledger, "5").filter((e) => e.event === "user-decision").length, 1);
    assert.equal(narrowingDecided(taskEntries(ledger, "2").slice(0, 2), "2", NARROW), true, "narrowingDecided reads the hook's line");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("with no ledger the answer is still recorded and no decision line is written", () => {
  const root = makeTempDir("hold-answers-");
  const empty = makeTempDir("hold-answers-empty-");
  try {
    assert.deepEqual(recordAnswers(root, { toolUseId: null, answers: { [Q2]: "Fix the environment" } }), { decisions: 0 });
    assert.equal(readAnswerRecords(root).length, 1);
    assert.deepEqual(readAnswerRecords(empty), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(empty, { recursive: true, force: true });
  }
});

test("narrowingAnswered needs a record after the given stamp naming that task and that exact command", () => {
  const records = [
    { stamp: "2026-01-01T00:05:00Z", toolUseId: "a", answers: { [Q2]: `Narrow the gate: ${NARROW}` } },
    { stamp: "2026-01-01T00:06:00Z", toolUseId: "b", answers: { [Q5]: "Narrow the gate: true" } },
  ];
  assert.equal(narrowingAnswered(records, 2, NARROW, "2026-01-01T00:01:00Z"), true);
  assert.equal(narrowingAnswered(records, 2, NARROW, "2026-01-01T00:05:00Z"), false, "not after the verdict");
  assert.equal(narrowingAnswered(records, 2, `${NARROW} --other`, "2026-01-01T00:01:00Z"), false, "another command");
  assert.equal(narrowingAnswered(records, 5, NARROW, "2026-01-01T00:01:00Z"), false, "another task");
});
