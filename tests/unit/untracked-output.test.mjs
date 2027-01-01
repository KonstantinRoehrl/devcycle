// A plan task whose only output is untracked (#711): plan-check's `untrackedOutput` leg and the
// declaration it reads. Every case builds a throwaway repo whose `.gitignore` ignores `notes/`.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { taskUntrackedOutput, untrackedOutput } from "../../src/execute/task-files.mjs";
import { ignoredByGit, untrackedOutputLeg } from "../../src/execute/untracked-output.mjs";
import { commitAll, makeRepo, sh, writeInto } from "./helpers.mjs";

function repo() {
  const root = makeRepo();
  writeInto(root, ".gitignore", "notes/\n");
  writeInto(root, "src/a.txt", "a\n");
  commitAll(root, "chore: seed");
  return root;
}

// Two paths git check-ignore refuses to answer for: one inside a submodule (staged as a bare index
// entry, nothing cloned) and one behind a directory link. Git may instead read through a Windows junction.
function repoWithUncheckable() {
  const root = repo();
  mkdirSync(join(root, "sub"));
  sh("git", ["update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`], { cwd: root });
  symlinkSync(join(root, "src"), join(root, "link"), "junction");
  return root;
}

const task = (files, { output = null, evidence = "convention (`npm test`)", num = 1 } = {}) => [
  `### Task ${num}: Thing`, "", "**Files:**", ...files.map((f) => `- Create: \`${f}\``), "",
  `**Evidence:** ${evidence}`, ...(output === null ? [] : [`**Untracked output:** ${output}`]), "",
].join("\n");
const findings = (root, text) => untrackedOutputLeg(text, { repoRoot: root }).findings;

test("a declared task whose one file git ignores passes, written or not", () => {
  const root = repo();
  const text = task(["notes/verdict.md"], { output: "`notes/verdict.md`" });
  assert.deepEqual(findings(root, text), []);
  writeInto(root, "notes/verdict.md", "ok\n");
  assert.deepEqual(findings(root, text), []);
});

test("each way a declaration can be wrong is a finding that names the task", () => {
  const root = repo();
  for (const [text, expected] of [
    [task(["notes/v.md"], { output: "notes/v.md" }), /^Task 1: malformed \*\*Untracked output:\*\* value "notes\/v\.md"/],
    [task(["notes/v.md"], { output: "`notes/v.md` and `notes/w.md`" }), /^Task 1: malformed/],
    [task(["notes/v.md"], { output: "" }), /^Task 1: malformed/],
    [task(["notes/v.md"], { output: "`notes/other.md`" }), /^Task 1: .*names notes\/other\.md, which its \*\*Files:\*\* block does not list/],
    [task(["notes/v.md"], { output: "`notes/v.md`", evidence: "red-green" }), /^Task 1: .*evidence class convention, not red-green/],
    [task(["notes/v.md", "src/a.txt"], { output: "`notes/v.md`" }), /^Task 1: src\/a\.txt is not ignored by git/],
    [task(["draft.md"], { output: "`draft.md`" }), /^Task 1: draft\.md is not ignored by git/],
    [task(["../v.md"], { output: "`../v.md`" }), /^Task 1: \.\.\/v\.md is outside the repository/],
  ]) {
    const found = findings(root, text);
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.match(found[0], expected);
  }
});

test("a tracked file is not untracked output, even one an ignore rule matches", () => {
  const root = repo();
  writeInto(root, ".gitignore", "notes/\nsrc/\n");
  assert.match(findings(root, task(["src/a.txt"], { output: "`src/a.txt`" }))[0], /src\/a\.txt is not ignored by git/);
});

test("an undeclared task fails only when git ignores every file it lists, and is told the line to add", () => {
  const root = repo();
  assert.deepEqual(findings(root, task(["notes/v.md", "src/a.txt"])), []);
  assert.deepEqual(findings(root, task(["notes/v.md"])), [
    "Task 1: git ignores every file it lists, so it would have nothing to commit — add **Untracked output:** `notes/v.md`",
  ]);
});

test("an undeclared task listing a path git cannot check passes, and the other tasks are still judged", () => {
  const root = repoWithUncheckable();
  const text = [task(["sub/a.txt"]), task(["link/a.txt"], { num: 2 }), task(["notes/v.md"], { num: 3 })].join("\n");
  assert.deepEqual(findings(root, text).map((f) => f.split(":")[0]), ["Task 3"]);
});

test("a declared task listing a path git cannot check gets a finding that names it", () => {
  const root = repoWithUncheckable();
  for (const [path, expected] of [
    ["sub/a.txt", /^Task 1: git cannot check whether sub\/a\.txt is ignored/],
    ["link/a.txt", /^Task 1: (git cannot check whether link\/a\.txt is ignored|link\/a\.txt is not ignored)/],
  ]) {
    const found = findings(root, task(["notes/v.md", path], { output: "`notes/v.md`" }));
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.match(found[0], expected);
  }
});

test("git failing for its own reasons is an error, not a pass", () => {
  const root = repo();
  writeFileSync(join(root, ".git/index"), "not an index");
  assert.throws(() => findings(root, task(["src/a.txt"])), /git check-ignore failed/);
});

test("outside a git work tree the rules that ask git are skipped and the others still hold", () => {
  const root = makeTempDir("untracked-output-plain-");
  assert.equal(ignoredByGit(root, ["notes/v.md"]), null);
  assert.deepEqual(findings(root, task(["notes/v.md"])), []);
  assert.deepEqual(findings(root, task(["notes/v.md"], { output: "`notes/v.md`" })), []);
  assert.match(findings(root, task(["notes/v.md"], { output: "`x.md`" }))[0], /does not list/);
});

test("the declaration is read from the task's own block, never from a fence or a later plan section", () => {
  const fenced = "### Task 1: a\n\n**Files:**\n- Create: `notes/v.md`\n\n```md\n**Untracked output:** `notes/v.md`\n```\n";
  assert.equal(untrackedOutput(fenced), null);
  const text = `${task(["src/a.txt"])}\n${task(["notes/v.md"], { output: "`notes/v.md`", num: 2 })}\n## Self-review\n\n**Untracked output:** \`notes/w.md\`\n`;
  assert.deepEqual([1, 2, 3].map((n) => taskUntrackedOutput(text, n)), [null, "notes/v.md", null]);
});
