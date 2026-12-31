import { test } from "node:test";
import assert from "node:assert/strict";
import { activeRun } from "../../src/core/pure/run-scope.mjs";

test("activeRun: a 16-hex run and a whitelisted stage name an active run", () => {
  assert.deepEqual(activeRun("# devcycle state\n- stage: planning\n- run: 00000000000000a1\n"), { run: "00000000000000a1", stage: "planning" });
});

test("activeRun: a run id that is not 16 lowercase hex, a stage outside the whitelist, or a missing field is no active run", () => {
  for (const text of ["- stage: planning\n- run: none\n", "- stage: planning\n- run: 00000000000000A1\n",
    "- stage: done\n- run: 00000000000000a1\n", "- run: 00000000000000a1\n", ""])
    assert.equal(activeRun(text), null, JSON.stringify(text));
});
