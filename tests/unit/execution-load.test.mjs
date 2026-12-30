// What an execution session loads (#606): a step reads the section it uses, never the whole reference around
// it, and what only one of the two ways to run the stage needs stays off the other.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { closure, diskReader } from "../../scripts/context-closure.mjs";
import { SECTION_READ } from "../../scripts/citation-grammar.mjs";
import { sectionText } from "../../scripts/md-sections.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (file) => readFileSync(`${ROOT}${file}`, "utf8");
const loaded = (entry) => closure(entry, { follow: "refs", read: diskReader(ROOT) });
const sectionReads = (text) => [...text.matchAll(SECTION_READ)].map(([, file, slug]) => `${file} ${slug}`);

test("a stage that delegates by default counts nothing by hand", () => {
  const budget = sectionText(read("references/delegation.md"), "the-stage-budget");
  assert.match(budget, /keeps no count of its own work/);
  assert.doesNotMatch(budget, /Keep both counts yourself/);
});

test("a gate's Other answer costs a command one section, not the run record", () => {
  for (const file of ["commands/continue.md", "commands/cycle.md"]) {
    const reads = sectionReads(read(file));
    assert.ok(reads.includes("references/ledger.md a-correction-at-a-gate"), file);
    assert.ok(!reads.includes("references/ledger.md the-run-record"), file);
  }
});

test("the implementer does not load what only the commit's proof writes", () => {
  const section = loaded("agents/implementer.md").sections["references/evidence.md"];
  assert.ok(section.includes("file-backed-evidence") && !section.includes("commit-proofs"));
  assert.ok(!sectionText(read("references/evidence.md"), "file-backed-evidence").includes("**Proof paths:**"));
});
