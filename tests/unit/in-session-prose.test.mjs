import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const section = (file, heading) => (readFileSync(file, "utf8").split(`\n## ${heading}`)[1] ?? "").split("\n## ")[0].replace(/\s+/g, " ");

test("the in-session walk dispatches nobody and ends on the exit check", () => {
  const walk = section("playbooks/executing-waves.md", "In-session run");
  for (const needed of ["walk=session", "dream.mjs",
    "**Before.**", "capture-evidence.mjs", "--phase before", "**Change**", "**After.**", "--phase after",
    "**Commit**", "task-commit.mjs\" --run", "own-tests-red", "**Depth.**", "depthReset",
    "on-device checklist", "fast-path.mjs\" review --lens-review", "fast-path.mjs\" close", "boundary call its `next:` line prints"])
    assert.ok(walk.includes(needed), needed);
  assert.match(walk, /no subagent/i);
});

test("the exit check's fix-and-rerun loop is capped, counted from the ledger and ends at the user", () => {
  const walk = section("playbooks/executing-waves.md", "In-session run");
  for (const needed of ["at most 3 `review` runs", "task=exit event=gate", "task=exit event=user-decision",
    "exit-check-status.md", "exhausted-unresolved"])
    assert.ok(walk.includes(needed), needed);
});

test("a fix for a red exit check is committed scoped, on the recorded branch and with a ledger line", () => {
  const walk = section("playbooks/executing-waves.md", "In-session run");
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
  const order = ["plan-approval.md", 'chain-plan.mjs" offer', 'chain-plan.mjs" accept', "references/handoff.md`"].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  for (const needed of ["**Implement in one fresh session**", "**Run the waves as set**", "unmeasured", "asks for a clear"]) at(needed);
});
