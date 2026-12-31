// src/core/pure/stages.mjs: the stage names once, and each named group with exactly its members.
import test from "node:test";
import assert from "node:assert/strict";
import * as stages from "../../src/core/pure/stages.mjs";

const EXPECTED = {
  RECORD_STAGES: "scoping audit diagnosis brainstorm planning execution branch-review on-device fast-path sweep receiving-review finish maintain",
  CYCLE_STAGES: "scoping audit diagnosis brainstorm planning execution branch-review on-device fast-path receiving-review finish done",
  SESSION_STAGES: "scoping audit diagnosis brainstorm planning execution branch-review on-device fast-path sweep receiving-review finish maintain done",
  ACTIVE_STAGES: "scoping audit diagnosis brainstorm planning execution branch-review on-device fast-path sweep finish maintain",
  SESSION_END_STAGES: "scoping audit diagnosis brainstorm planning execution branch-review on-device fast-path sweep finish maintain done",
  ENTRY_STAGES: "scoping audit diagnosis brainstorm planning fast-path sweep",
  PLAN_GATE_STAGES: "scoping audit diagnosis brainstorm planning execution branch-review on-device fast-path finish maintain",
  COMMIT_STAGES: "execution branch-review on-device fast-path finish",
  PLANNING_STAGES: "scoping audit diagnosis brainstorm planning",
  OFF_SHORT_PATH_STAGES: "brainstorm planning execution branch-review on-device",
};

test("every stage group has exactly its members, in order, and cannot be changed by an importer", () => {
  assert.deepEqual(Object.fromEntries(Object.entries(stages).map(([name, list]) => [name, list.join(" ")])), EXPECTED);
  for (const [name, list] of Object.entries(stages)) assert.ok(Object.isFrozen(list), name);
});
