import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const text = read("references/handoff.md");

test("handoff block carries a Lessons read line", () => {
  assert.match(text, /- Lessons read:/);
});

test("the action table has only Boundary and Action columns", () => {
  const tableLines = text.split("\n").filter((l) => l.startsWith("|"));
  assert.ok(tableLines.includes("| Boundary | Action |"), "the action table header is not Boundary | Action");
  assert.ok(!tableLines.some((l) => l.includes("n/a — clears")), "a table row still carries a Keep/Drop cell");
});

test("no block or playbook carries a compaction hint", () => {
  for (const path of ["references/handoff.md", "playbooks/finishing-the-cycle.md", "playbooks/verifying-on-device.md"])
    assert.ok(!read(path).includes("Compaction hint"), `${path} still carries a compaction hint`);
});
