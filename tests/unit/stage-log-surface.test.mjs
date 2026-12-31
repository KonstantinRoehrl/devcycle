// references/stage-log.md owns which keys each stage logs; everything else only points at it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sectionText } from "../../scripts/md-sections.mjs";

const ROOT = process.cwd();
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const OWNER = "references/stage-log.md";
const owner = () => (existsSync(join(ROOT, OWNER)) ? read(OWNER) : "");

test("every stage in commands/cycle.md's enum except done has a section, or a line among the stages that log nothing new", () => {
  const stages = read("commands/cycle.md").match(/stage:\s*<([a-z|-]+)>/)[1].split("|").filter((s) => s !== "done");
  const quiet = [...(sectionText(owner(), "stages-that-log-nothing-new") ?? "").matchAll(/^- \*\*([^*]+)\*\*/gm)].flatMap((m) => m[1].split(", "));
  for (const stage of stages) {
    const own = sectionText(owner(), stage);
    assert.ok(Boolean(own) !== quiet.includes(stage), `${stage} needs a section or a quiet line, and not both`);
    if (own) assert.ok(own.includes("**Keys, written as each sub-step finishes:**") && own.includes("**Resume skips:**"), `${stage}'s section lacks its keys or what a resume skips`);
  }
});

test("every pinned key shape is in the owner, and the read-on-entry rule names the CLI", () => {
  const text = owner();
  for (const key of ["interview-batch-<n>", "research-map", "scope-written", "question-batch-<n>", "section-approved-<slug>", "builder-check",
    "feasibility-verdict", "plan-section-<slug>", "plan-assembled", "plan-gate", "self-review-<item>", "refutation-<round>", "fix-<round>-<n>", "fix-<round>-gate-<k>", "batch-answer", "item-<id>", "criteria-confirmed", "reproduction", "hypothesis-<n>", "research-verdict", "own-approaches"])
    assert.ok(text.includes(`\`${key}\``), `the owner no longer names ${key}`);
  assert.ok(text.includes('scripts/stage-log.mjs" read --state .devcycle/state.md --stage <stage>'), "no read-on-entry command");
  assert.ok(text.includes('scripts/stage-log.mjs" log --state .devcycle/state.md --stage <stage> --key <key>'), "no log command");
});

test("the apostrophe rule prescribes the JSON escape, since a literal apostrophe closes --data's single quotes", () => {
  const escape = "\\" + "u0027";
  assert.ok(owner().includes(`with no apostrophe (write \`${escape}\`)`), `the owner does not prescribe ${escape} for an apostrophe`);
  assert.equal(JSON.parse(`"don${escape}t"`), "don't");
});

test("stages without a playbook of their own get the rule from their note, and the playbooks point with one line", () => {
  const stages = JSON.parse(read("references/stages.json"));
  for (const stage of ["audit", "diagnosis", "brainstorm"]) assert.ok(stages[stage].note.includes(OWNER), `${stage}'s note does not name ${OWNER}`);
  assert.ok(stages.audit.note.includes("never assume criteria a previous session did not record"), "the audit note lost its criteria rule");
  for (const [path, stage] of [["commands/cycle.md", "diagnosis"], ["commands/cycle.md", "brainstorm"], ["playbooks/scoping-the-request.md", "scoping"], ["playbooks/planning-waves.md", "planning"]])
    assert.ok(read(path).includes(`references/stage-log.md the-rule && node "\${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" ${OWNER} ${stage}\``), `${path} must read the rule and ${stage}'s own section in one call`);
  assert.ok(read("references/README.md").includes("`stage-log.md`"), "the references index lacks stage-log.md");
});
