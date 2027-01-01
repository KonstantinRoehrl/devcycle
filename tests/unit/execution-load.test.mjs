// What an execution session loads (#606): a step reads the section it uses, never the whole reference around
// it, and what only one of the two ways to run the stage needs stays off the other.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { closure, diskReader } from "../../scripts/context-closure.mjs";
import { SECTION_READ } from "../../scripts/citation-grammar.mjs";
import { sectionText } from "../../scripts/md-sections.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (file) => readFileSync(`${ROOT}${file}`, "utf8");
const loaded = (entry) => closure(entry, { follow: "refs", read: diskReader(ROOT) });
const sectionReads = (text) => [...text.matchAll(SECTION_READ)].map(([, file, slug]) => `${file} ${slug}`);
const wholeRead = (file) => "${CLAUDE_PLUGIN_ROOT}/" + file;

const PLAYBOOK = "playbooks/executing-waves.md";
const CYCLE = "references/per-task-cycle.md";
const IN_SESSION = "references/in-session-run.md";

test("execution reads its shared references by section, and the routing reference not at all", () => {
  const { files, sections } = loaded(PLAYBOOK);
  assert.ok(!files.includes("references/model-routing.md"), "the dispatch scripts route; no step reads the routing reference");
  for (const file of ["references/ledger.md", "references/delegation.md", "references/branch.md", "references/evidence.md"])
    assert.ok(sections[file], `${file} is read whole again`);
  assert.deepEqual([...sections["references/ledger.md"]].sort(), ["the-event-line", "the-preamble"]);
});

test("a dispatch that is no task's still reaches the research rules and the session tier for judging", () => {
  const cycle = read(CYCLE);
  assert.ok(sectionReads(cycle).includes("references/delegation.md research-dispatches"));
  assert.match(cycle, /One that judges\s+rather than searches runs at the session tier/);
});

test("the dispatching steps have one reader, and a one-session run reads only the commit answers", () => {
  for (const dir of ["commands", "playbooks", "references", "agents"])
    for (const name of readdirSync(`${ROOT}${dir}`).filter((f) => f.endsWith(".md"))) {
      const file = `${dir}/${name}`;
      assert.equal(read(file).includes(wholeRead(CYCLE)), file === PLAYBOOK, file);
    }
  assert.deepEqual(sectionReads(read(IN_SESSION)).filter((r) => r.startsWith(CYCLE)), [`${CYCLE} commit-answers`]);
});

test("a one-session run is told to skip the dispatching text", () => {
  const playbook = read(PLAYBOOK);
  const [always, dispatching] = sectionText(playbook, "engine").split('Unless wave setup prints `drive.walk: "session"`');
  assert.ok(dispatching, "the delegation reads are no longer conditional on the walk");
  assert.deepEqual(sectionReads(always), ["references/delegation.md read-discipline", "references/delegation.md one-bash-call-per-response"]);
  assert.match(sectionText(playbook, "per-task-cycle"), /^A run that dispatches agents reads[\s\S]*A one-session run does not\./m);
});

test("every answer task-commit.mjs gives has a next step", () => {
  const source = read("src/execute/task-commit.mjs");
  const given = new Set([...source.matchAll(/result\((?:unrunnable \? )?"([a-z-]+)"(?: : "([a-z-]+)")?/g)].flatMap((m) => m.slice(1)).filter(Boolean));
  assert.ok(given.size >= 12, `found only ${[...given]}`);
  const rows = sectionText(read(CYCLE), "commit-answers").split("\n").filter((l) => l.startsWith("| `")).map((l) => l.split("|")[1]).join(" ");
  const inSession = sectionText(read(IN_SESSION), "each-task");
  // task-commit.mjs gives these under `inSession` alone; a dispatching run has only the table.
  const oneSessionOnly = ["own-tests-red", "evidence-missing"];
  for (const action of [...given, "committed"]) {
    const [text, owner] = oneSessionOnly.includes(action) ? [inSession, IN_SESSION] : [rows, CYCLE];
    assert.ok(text.includes(`\`${action}\``), `no next step for ${action} in ${owner}`);
  }
});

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
