// What an execution session loads (#606): a step reads the section it uses, never the whole reference around
// it, and what only one of the two ways to run the stage needs stays off the other.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sectionText } from "../../scripts/md-sections.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (file) => readFileSync(`${ROOT}${file}`, "utf8");

test("a stage that delegates by default counts nothing by hand", () => {
  const budget = sectionText(read("references/delegation.md"), "the-stage-budget");
  assert.match(budget, /keeps no count of its own work/);
  assert.doesNotMatch(budget, /Keep both counts yourself/);
});
