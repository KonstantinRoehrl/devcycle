import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const playbook = () => read("playbooks/closing-worktrees.md");
const section = (heading) => (playbook().split(`\n## ${heading}\n`)[1] ?? "").split("\n## ")[0];
const HEADINGS = ["Boundaries", "Board", "Pick", "Done check", "Close", "Gone records and saved archives", "Report"];

test("the skill is a thin pointer at the closing-worktrees playbook", () => {
  const skill = read("skills/close-worktrees/SKILL.md");
  assert.match(skill, /^---\nname: close-worktrees\ndescription: "[^"]+"\n---\n/);
  assert.ok(skill.includes("Follow `${CLAUDE_PLUGIN_ROOT}/playbooks/closing-worktrees.md`."));
});

test("the playbook walks its sections in order", () => {
  const at = HEADINGS.map((h) => playbook().indexOf(`\n## ${h}\n`));
  assert.ok(at.every((i) => i > 0), `missing: ${HEADINGS.filter((_, i) => at[i] <= 0)}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at);
});

test("it runs no git or tar by hand", () => {
  assert.doesNotMatch(playbook(), /\b(git (worktree (remove|prune)|branch -[dD]|push|commit)|tar -|rm -)/);
  assert.match(section("Boundaries"), /no `\.devcycle\/state\.md`/);
});

test("the board shows sizes before the question, and every verdict has its row", () => {
  assert.ok(playbook().indexOf("close-worktrees.mjs\" scan") < playbook().indexOf("\n## Pick\n"));
  for (const verdict of ["blocked", "not-ready", "ready", "not-started"]) assert.ok(section("Board").includes(`\`${verdict}\``), verdict);
  for (const field of ["learned", "only", "temporary", "gone", "archives", "recordsIgnored"]) assert.ok(section("Board").includes(`\`${field}\``), field);
});

test("only ready ones are offered, and the second yes names the losses of one worktree", () => {
  const pick = section("Pick");
  for (const field of ["losses", "item", "credentials", "changedCopies", "leftOut"]) assert.ok(pick.includes(`\`${field}\``), field);
  assert.match(pick, /None/);
});

test("the answers file carries every key the script takes", () => {
  for (const key of ["path", "fingerprint", "confirmed", "doneCheck", "leaveOut", "copyBack", "credentials", "credentialsShown"]) assert.ok(section("Close").includes(`"${key}"`), key);
  assert.ok(section("Close").includes("`now`"));
});

test("the commits a removal deletes are shown before the pick and again in the report", () => {
  for (const name of ["Board", "Report"]) assert.ok(section(name).includes("`stranded`"), name);
});
