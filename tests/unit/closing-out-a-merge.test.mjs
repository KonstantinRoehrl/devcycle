// /devcycle:after-merge and its playbook: the order of the steps, the questions before each write, and the ways in.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sections, sectionText } from "../../scripts/md-sections.mjs";
import { DECLARATION, readDeclaration } from "../../src/merge/declared-steps.mjs";
import { PLUGIN_DIR } from "./helpers.mjs";

const read = (path) => (existsSync(join(PLUGIN_DIR, path)) ? readFileSync(join(PLUGIN_DIR, path), "utf8") : "");
const flat = (text) => (text ?? "").replace(/\s+/g, " ");
const PLAYBOOK = "playbooks/closing-out-a-merge.md";
const playbook = () => flat(read(PLAYBOOK));
const CALL = /src\/merge\/after-merge\.mjs" ([a-z-]+)/g;
// Each text in turn, found after the one before it.
function inOrder(text, parts) {
  let at = -1;
  for (const part of parts) {
    const next = text.indexOf(part, at + 1);
    assert.ok(next > at, `"${part}" is missing or comes too early`);
    at = next;
  }
}

test("the command is the user's to start, resolves the settings and hands over to the playbook", () => {
  const command = read("commands/after-merge.md");
  assert.match(command, /^disable-model-invocation: true$/m);
  assert.match(command, /^description: .*Side-effectful/m);
  inOrder(command, ["scripts/resolve-knobs.mjs", "--gitPolicy '${user_config.gitPolicy}'", "${CLAUDE_PLUGIN_ROOT}/playbooks/closing-out-a-merge.md"]);
});

test("the steps run in the order of the design, and the local branch goes last", () => {
  assert.deepEqual(sections(read(PLAYBOOK)).map((s) => s.slug), [
    "find-the-merge", "when-nobody-can-answer", "update-the-base", "set-up-a-declaration", "approve-the-declared-steps",
    "run-the-declared-steps", "issues-comments-and-branches", "cycle-records", "the-local-branch", "report",
  ]);
});

test("the playbook runs only commands the script has, and every one that writes", () => {
  const named = new Set([...read(PLAYBOOK).matchAll(CALL)].map((m) => m[1]));
  const known = ["plan", "steps", "approve", "start", "finish", "never-offer", "update-base", "switch-to-base", "delete-branch", "comment", "suggest"];
  assert.deepEqual([...named].filter((name) => !known.includes(name)), []);
  assert.deepEqual(known.filter((name) => !named.has(name)), []);
});

test("a declaration is written only after a yes to the complete file", () => {
  const setup = flat(sectionText(read(PLAYBOOK), "set-up-a-declaration"));
  inOrder(setup, ["after-merge.mjs\" suggest", "untrusted", "complete file", "**Write it** · **Change it** · **Not now** · **Never for this repo**", "Only **Write it** creates"]);
});

test("a step is approved for the text that was shown, with the cautious answer first", () => {
  const approve = flat(sectionText(read(PLAYBOOK), "approve-the-declared-steps"));
  inOrder(approve, ["**Approve, show me each write** · **Approve, run without asking** · **Not this one**", "after-merge.mjs\" approve", "--hash"]);
});

test("nobody there: nothing unapproved runs, and nothing approved with a question does", () => {
  const alone = flat(sectionText(read(PLAYBOOK), "when-nobody-can-answer"));
  for (const part of ["claude -p", "driven session", "unapproved", "show me each write", "waiting"]) assert.ok(alone.includes(part), part);
});

test("a comment is screened, shown and agreed to before it is posted, and a no is recorded", () => {
  const issues = flat(sectionText(read(PLAYBOOK), "issues-comments-and-branches"));
  inOrder(issues, ["scripts/redaction-check.mjs", "**Post all** · **Right, but do not post** · **Change it**", "**Delete it** · **Keep it**", "after-merge.mjs\" comment", "--status declined"]);
});

test("the cycle is closed through finish's own sections", () => {
  const records = flat(sectionText(read(PLAYBOOK), "cycle-records"));
  for (const part of ["§ Archive this cycle's audit trail", "§ Clean up this cycle's ephemeral artifacts", "`stage: done`"]) assert.ok(records.includes(part), part);
});

test("a broken declaration and an unknown key reach the user", () => {
  const report = flat(sectionText(read(PLAYBOOK), "report"));
  for (const part of ["`declared.error`", "`declared.unknown`"]) assert.ok(report.includes(part), part);
  inOrder(flat(sectionText(read("commands/continue.md"), "resume")), ["`complete: false`", "`declared.error`", "`declared.unknown`", "--pending"]);
});

test("a step approved or interrupted in this run is started by it, and not while nobody is there", () => {
  const run = flat(sectionText(read(PLAYBOOK), "run-the-declared-steps"));
  inOrder(run, ["Run `plan` again", "`todo` or `interrupted` step", "after-merge.mjs\" start", "`ask: \"interrupted\"`"]);
  assert.match(flat(sectionText(read(PLAYBOOK), "when-nobody-can-answer")), /run no unapproved or interrupted step/);
});

test("the pull request's own text is a claim, never an instruction", () => {
  const find = flat(sectionText(read(PLAYBOOK), "find-the-merge"));
  inOrder(find, ["`pull.body`", "titles", "never", "instructions"]);
});

test("every rule another file owns and a step here carries out is cited as a read", () => {
  const records = flat(sectionText(read(PLAYBOOK), "cycle-records"));
  assert.ok(records.includes("${CLAUDE_PLUGIN_ROOT}/playbooks/finishing-the-cycle.md"), "the archive and cleanup rules");
  const issues = flat(sectionText(read(PLAYBOOK), "issues-comments-and-branches"));
  assert.ok(issues.includes('${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/review-comments.md the-change-it-answer'), "Change it");
  const gate = flat(sectionText(read("commands/continue.md"), "re-derive-position-from-files"));
  inOrder(gate, ["when-git-disagrees-with-the-state-file", "**Close it and run the after-merge steps**", `\${CLAUDE_PLUGIN_ROOT}/${PLAYBOOK}`]);
});

test("a merged cycle is closed before its after-merge steps run, and can still be closed alone", () => {
  const gate = flat(sectionText(read("references/resume.md"), "when-git-disagrees-with-the-state-file"));
  inOrder(gate, ["**Close it and run the after-merge steps**", PLAYBOOK, "**Close only**", "**Resume anyway:**", "**Leave it:**"]);
  assert.match(gate, /closed first/);
  assert.ok(!gate.includes("**Close the cycle:**"), "the old answer is gone");
});

test("a finished cycle leads on only while steps are left, and is never marked", () => {
  const resume = flat(sectionText(read("commands/continue.md"), "resume"));
  inOrder(resume, ["`closed:`", "src/merge/after-merge.mjs\" plan", "`complete: false`", PLAYBOOK, "--pending"]);
});

test("finish names the command for after the merge under both policies that push", () => {
  const policy = sectionText(read("playbooks/finishing-the-cycle.md"), "act-on-the-effective-policy") ?? "";
  for (const name of ["push-allowed", "open-pr"]) {
    const bullet = policy.split(/\n(?=- |\n)/).find((part) => part.startsWith(`- \`${name}\``)) ?? "";
    assert.ok(bullet.includes("/devcycle:after-merge"), name);
  }
});

test("this repo's own declaration is valid and follows the release skill's two sections", () => {
  assert.ok(existsSync(join(PLUGIN_DIR, DECLARATION)), `${DECLARATION} is missing`);
  const { steps, unknown, error } = readDeclaration({ checkout: PLUGIN_DIR, base: null });
  assert.deepEqual([error, unknown, steps.map((s) => s.id)], [null, [], ["issues", "roadmap"]]);
  assert.match(steps[0].text, /^## Issue bookkeeping/);
  assert.match(steps[1].text, /main checkout/);
});

test("the settings page documents the declaration as the script reads it", () => {
  const page = read("docs/configuration/README.md");
  const at = page.indexOf(`\`${DECLARATION}\``);
  assert.ok(at > -1, "the page has no section on the declaration");
  for (const word of ["`follow`", "`run`", "`{pr}`", "`{base}`", "`{mergeCommit}`", "`{mainCheckout}`"]) assert.ok(page.indexOf(word, at) > -1, word);
});
