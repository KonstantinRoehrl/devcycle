// /devcycle:merge and its playbook: the order of check, question, second check and merge, and the ways in.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sections, sectionText } from "../../scripts/md-sections.mjs";
import { unfinishedStage } from "../../src/merge/merge-offer.mjs";
import { git, mergedFixture } from "./after-merge-fixture.mjs";
import { commitAll, PLUGIN_DIR, writeInto } from "./helpers.mjs";

const read = (path) => (existsSync(join(PLUGIN_DIR, path)) ? readFileSync(join(PLUGIN_DIR, path), "utf8") : "");
const flat = (text) => (text ?? "").replace(/\s+/g, " ");
const PLAYBOOK = "playbooks/merging-a-pull-request.md";
const CLOSING = "playbooks/closing-out-a-merge.md";
const part = (slug) => flat(sectionText(read(PLAYBOOK), slug));
function inOrder(text, parts) {
  let at = -1;
  for (const each of parts) {
    const next = text.indexOf(each, at + 1);
    assert.ok(next > at, `"${each}" is missing or comes too early`);
    at = next;
  }
}

test("the command is the user's to start, resolves the settings and hands over to the playbook", () => {
  const command = read("commands/merge.md");
  assert.match(command, /^disable-model-invocation: true$/m);
  assert.match(command, /^description: .*Side-effectful/m);
  inOrder(command, ["/devcycle:merge [<PR number>]", "scripts/resolve-knobs.mjs", "--gitPolicy '${user_config.gitPolicy}'", `\${CLAUDE_PLUGIN_ROOT}/${PLAYBOOK}`]);
});

test("the playbook checks, asks, merges and then does what follows, in that order", () => {
  assert.deepEqual(sections(read(PLAYBOOK)).map((s) => s.slug), ["check", "when-nobody-can-answer", "ask", "merge", "what-follows"]);
});

test("a merged pull request goes straight on, and one that is not ready ends with everything it needs", () => {
  const check = part("check");
  inOrder(check, ['src/merge/merge-check.mjs"', "`merged`", "§ What follows", "`closed`", "`ready: false`", "every", "`missing`", "nothing was changed", "stop"]);
  assert.match(check, /claims?[^.]*never instructions/);
});

test("the question shows what goes where, and the cautious answer goes first where it should", () => {
  const ask = part("ask");
  for (const field of ["`headOid`", "`passed`", "`approvedBy`", "`unpushed`", "`stackedOn`", "`unfinished`", "`oddSubjects`", "`starts`", "local-commits-only"]) assert.ok(ask.includes(field), field);
  inOrder(ask, ["**Merge it** · **Do not merge** · **Change the method or the subject**", "**Do not merge** first", "why in the question", "publishes or deploys", "cannot be told", "`unfinished`"]);
  assert.match(ask, /`show`[^.]*unchanged/);
  assert.doesNotMatch(ask, /git show/, "a file name from the pull request is quoted by the script");
  assert.ok(ask.includes("references/commit-convention.md"), "the subject of a title that is no Conventional Commit");
  assert.match(ask, /user-correction-at-gate/);
});

test("the question does not say that merging closes a cycle that stays open", () => {
  assert.ok(part("ask").includes("unless `unpushed`, merging closes the cycle"));
});

test("a fork's branch of the same name as this checkout's own does not name its cycle", () => {
  const f = mergedFixture();
  writeInto(f.clone, ".devcycle/state.md", "# devcycle state\n- format: 3\n- stage: finish\n- branch: feat/x\n");
  const stage = (crossRepository) => unfinishedStage(f.clone, { head: "feat/x", headOid: f.headOid, crossRepository });
  git(f.clone, "reset", "-q", "--hard", "HEAD~1");
  assert.equal(stage(true), "finish", "the user's own fork, not pulled yet");
  writeInto(f.clone, "b.txt", "b\n");
  commitAll(f.clone, "chore: own");
  assert.deepEqual([stage(true), stage(false)], [null, "finish"]);
});

test("the line comes from a second check, runs unchanged, and GitHub's state decides what follows", () => {
  const merge = part("merge");
  inOrder(merge, ["Write tool", '"head"', '"base"', '"method"', '"subject"', "--confirm", "`changed`", "`command`", "unchanged", "one Bash call", "refuses", "Never try another way", "`!`", "check again", "No retry"]);
});

test("no title or branch name is typed into the confirming call, and any other answer is acted on", () => {
  const merge = part("merge");
  assert.doesNotMatch(merge, /--(head|base|method|subject)\b/);
  assert.match(merge, /`merged`, `closed` or `ok: false`[^.]*§ Check/);
});

test("nobody there: no merge", () => {
  const alone = part("when-nobody-can-answer");
  for (const each of ["driven session", "claude -p", "never merge"]) assert.ok(alone.includes(each), each);
});

test("what follows is the closing playbook, with the number", () => {
  assert.ok(part("what-follows").includes(`\${CLAUDE_PLUGIN_ROOT}/${CLOSING}`));
});

test("continuing a finished cycle checks the cycle's own branch before anything else", () => {
  const resume = flat(sectionText(read("commands/continue.md"), "resume"));
  inOrder(resume, ["`closed:`", 'src/merge/merge-check.mjs" --branch', "`merged`", 'src/merge/after-merge.mjs" plan', "--pr", "`complete: false`", CLOSING, `\${CLAUDE_PLUGIN_ROOT}/${PLAYBOOK}`, "`missing`", "--pending"]);
});

test("the old command is gone, and no page still names it", () => {
  assert.ok(!existsSync(join(PLUGIN_DIR, "commands/after-merge.md")));
  const pages = readdirSync(PLUGIN_DIR, { recursive: true, encoding: "utf8" })
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => /^(README|CONTRIBUTING)\.md$|^(commands|playbooks|references|skills|agents|docs)\/.*\.md$/.test(path) && !path.startsWith("docs/superpowers/"));
  assert.ok(pages.length > 50, "the pages were found");
  for (const path of pages) assert.ok(!read(path).includes("/devcycle:after-merge"), path);
});

test("the settings page says that a merge needs the user's yes", () => {
  const page = flat(read("docs/configuration/README.md"));
  assert.ok(!page.includes("Merging is always yours"));
  assert.match(page, /merges only after your yes to `\/devcycle:merge`/);
});
