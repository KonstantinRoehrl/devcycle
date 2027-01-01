// src/execute/drive-execution.mjs at the end of the waves: the run ends there, whatever reach its `drive:`
// row names, and no start is accepted past execution.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyDrive } from "../../src/execute/drive-result.mjs";
import { DONE, drive, driveLogOf, makeCycle, resultOf, statePathOf } from "./drive-execution-harness.mjs";

const ROW = "- drive: auto model=claude-opus-5-5 effort=high opted=2026-12-27T00:00:00Z via=answer";
const ROWS = [ROW, `${ROW} through=finish`];
const cycle = (stage, row) => makeCycle({ stage, drive: row, state: ["- checklist: none — on-device not applicable (docs only)"] });
const modelsOf = (r) => r.calls.map(({ argv }) => argv[argv.indexOf("--model") + 1]);

test("a run ends complete at the branch review and starts no session there, also on a row an older version wrote", async () => {
  const roots = ROWS.map((row) => cycle("execution", row));
  const runs = await Promise.all(roots.map((root) => drive(root, [{ ledger: DONE, stage: "branch-review" }, { stage: "finish" }])));
  for (const [i, r] of runs.entries()) {
    const root = roots[i];
    assert.deepEqual([r.code, modelsOf(r)], [0, ["claude-sonnet-5-6"]], r.out);
    assert.deepEqual([resultOf(root).outcome, classifyDrive({ statePath: statePathOf(root) }).next], ["complete", "branch-review"]);
    assert.match(driveLogOf(root), /execution is complete — the branch is ready for branch review/);
    assert.ok(readFileSync(statePathOf(root), "utf8").includes(`${ROWS[i]}\n`), "the row was rewritten");
  }
});

test("a session that moves the cycle from execution to another stage ends the run as left-execution, exit 1", async () => {
  const root = cycle("execution", ROW);
  const r = await drive(root, [{ stage: "planning" }, { stage: "done" }]);
  assert.deepEqual([r.code, r.calls.length, resultOf(root).outcome], [1, 1, "left-execution"], r.out);
});

test("no start is accepted past execution, whatever the row says", async () => {
  const starts = ROWS.flatMap((row) => ["branch-review", "finish", "on-device"].map((stage) => [stage, cycle(stage, row)]));
  const refused = await Promise.all(starts.map(([, root]) => drive(root, [{ stage: "done" }])));
  for (const [i, r] of refused.entries()) {
    assert.deepEqual([r.code, r.calls.length], [3, 0], r.out);
    assert.ok(r.out.includes(`the state is at stage ${starts[i][0]}, not execution\n`), r.out);
  }
});
