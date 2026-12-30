import test from "node:test";
import assert from "node:assert/strict";
import { delegationOf, shortPathRefusal } from "../../scripts/delegation.mjs";

const state = (...rows) => ["# devcycle state", "- stage: scoping", ...rows, ""].join("\n");
const STANDING = '- delegated: triage, brainstorm — "Judge for yourself, including approval of the spec."';
const WITHDRAWN = "- delegated: withdrawn 2026-12-27T20:00:00Z";
const MALFORMED = ["- delegated:", "- delegated: yes", "- delegated: triage", '- delegated: triage, brainstorm — ""', "- delegated: withdrawn", '- delegated: triage, planning — "you decide"'];

test("delegationOf reads the row's two shapes and calls every other one malformed (#722)", () => {
  assert.equal(delegationOf(state()), null);
  assert.equal(delegationOf(state(STANDING)), "standing");
  assert.equal(delegationOf(state(WITHDRAWN)), "withdrawn");
  for (const row of MALFORMED) assert.equal(delegationOf(state(row)), "malformed", row);
});

test("the short path is refused in a delegated cycle, a malformed row included, until the delegation is withdrawn (#722)", () => {
  for (const row of [STANDING, ...MALFORMED]) assert.match(shortPathRefusal(state(row)) ?? "", /takes no short path/, row);
  for (const text of [state(), state(WITHDRAWN)]) assert.equal(shortPathRefusal(text), null);
});
