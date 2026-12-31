import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const section = (file, heading) => (readFileSync(file, "utf8").split(`\n## ${heading}`)[1] ?? "").split("\n## ")[0].replace(/\s+/g, " ");
const WALK = "references/in-session-run.md";
const inSessionWalk = () => (existsSync(WALK) ? readFileSync(WALK, "utf8") : "").replace(/\s+/g, " ");

test("the per-task playbook reads the in-session steps only under walk=session", () => {
  const pointer = section("playbooks/executing-waves.md", "In-session run");
  for (const needed of ["walk=session", "`${CLAUDE_PLUGIN_ROOT}/references/in-session-run.md`", "§ Per-task cycle"])
    assert.ok(pointer.includes(needed), needed);
  assert.ok(!pointer.includes("capture-evidence.mjs"), "the steps live in the reference alone");
});

test("a red after capture goes to task-commit, which counts it and stops at the cap", () => {
  const walk = inSessionWalk();
  assert.ok(!walk.includes("until it is green"), "an uncapped retry");
  for (const needed of ["Red or green, go on to step 4", "whatever the capture shows", "commits nothing for the task"])
    assert.ok(walk.includes(needed), needed);
});

test("any reset after a task hands over to a fresh session", () => {
  const depth = /\*\*Depth\.\*\*.*?(?=## )/.exec(inSessionWalk())?.[0] ?? "";
  for (const needed of ["`reset` or `reset-at-boundary`, whatever its rule", "`unknown`", "start no further task", "--next execution --mid-wave <k>/<n>"])
    assert.ok(depth.includes(needed), needed);
  assert.ok(!depth.includes("waits for"), "no reset waits for the stage's end");
});

test("only a red the base has too is closed over, as residue", () => {
  const walk = inSessionWalk();
  for (const needed of ["close --status exhausted-with-residue --residue <reds> --carried-to branch-review --rounds 1 --lens-review",
    "A red of the branch's own is never closed over", "only exit statuses are compared"])
    assert.ok(walk.includes(needed), needed);
});

test("the in-session walk dispatches nobody and ends on the exit check", () => {
  const walk = inSessionWalk();
  for (const needed of ["walk=session", "dream.mjs",
    "**Before.**", "capture-evidence.mjs", "--phase before", "**Change**", "**After.**", "--phase after",
    "**Commit**", "task-commit.mjs\" --run", "own-tests-red", "**Depth.**", "depthReset",
    "on-device checklist", "fast-path.mjs\" review --lens-review", "fast-path.mjs\" close", "boundary call its `next:` line prints"])
    assert.ok(walk.includes(needed), needed);
  assert.match(walk, /no subagent/i);
});

test("the exit check's fix-and-rerun loop is capped, counted from the ledger and ends at the user", () => {
  const walk = inSessionWalk();
  for (const needed of ["at most 3 `review` runs", "task=exit event=gate", "task=exit event=user-decision",
    "exit-check-status.md", "exhausted-unresolved"])
    assert.ok(walk.includes(needed), needed);
});

test("a fix for a red exit check is committed scoped, on the recorded branch and with a ledger line", () => {
  const walk = inSessionWalk();
  for (const needed of ["`references/commit-convention.md` § Scoping the commit", "git rev-parse --abbrev-ref HEAD",
    "Devcycle-Task: <run-id>/<n>", "task=<n> event=committed", "ref=<sha>"])
    assert.ok(walk.includes(needed), needed);
});

test("round 1 of the branch review forces every lens after an in-session run", () => {
  const engine = section("playbooks/reviewing-the-branch.md", "Engine selection");
  assert.match(engine, /walk=session[^.]*--lensPlan full/);
});

test("planning offers the in-session run only after the approval, and records a yes before the boundary", () => {
  const handoff = section("playbooks/planning-waves.md", "Handoff — required final output");
  const at = (needle) => {
    const index = handoff.indexOf(needle);
    assert.ok(index > -1, needle);
    return index;
  };
  const order = ["plan-approval.md", 'chain-plan.mjs" offer', 'chain-plan.mjs" accept', "references/handoff.md at-a-boundary"].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  for (const needed of ["**Implement in one fresh session**", "**Run the waves as set**", "unmeasured", "asks for a clear"]) at(needed);
});
