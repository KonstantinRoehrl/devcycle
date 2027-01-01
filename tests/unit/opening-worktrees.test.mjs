import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const playbook = () => read("playbooks/opening-worktrees.md");
const section = (heading) => (playbook().split(`\n## ${heading}\n`)[1] ?? "").split("\n## ")[0];
const HEADINGS = ["Boundaries", "Item", "First run", "Create", "Install", "Hand back"];

test("the skill is a thin pointer at the opening-worktrees playbook", () => {
  const skill = read("skills/open-worktree/SKILL.md");
  assert.match(skill, /^---\nname: open-worktree\ndescription: "[^"]+"\n---\n/);
  assert.ok(skill.includes("Follow `${CLAUDE_PLUGIN_ROOT}/playbooks/opening-worktrees.md`."));
});

test("the playbook walks its sections in order", () => {
  const at = HEADINGS.map((h) => playbook().indexOf(`\n## ${h}\n`));
  assert.ok(at.every((i) => i > 0), `missing: ${HEADINGS.filter((_, i) => at[i] <= 0)}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at);
});

test("the setup is shown by a dry run before it is written, and a resume follows an approval", () => {
  const first = section("First run");
  assert.ok(first.indexOf("survey") < first.indexOf("--dry-run"));
  for (const field of ["needsApproval", "defeated", "reinclude", "toolState"]) assert.ok(first.includes(`\`${field}\``), field);
  assert.ok(section("Create").includes("create --resume"));
});

test("it never commits, removes or changes git state by hand", () => {
  assert.doesNotMatch(playbook(), /git (commit|push|worktree (add|remove)|branch -[dD]|checkout|switch)\b/);
  assert.match(section("Boundaries"), /no `\.devcycle\/state\.md`/);
});

test("the opening prompt starts a cycle and is saved only where git ignores the folder", () => {
  const back = section("Hand back");
  assert.ok(back.includes("`/devcycle:cycle`"));
  assert.match(back, /git ignores `\.devcycle\/kickoffs\/`/);
});
