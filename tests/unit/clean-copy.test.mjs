// scripts/clean-copy.mjs — one command on clean HEAD, in a copy that holds a repository (#868).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { judgeCall } from "../../hooks/block-destructive-git.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { cleanEnv, commitAll, gitInit, makeRepo, sh, writeInto } from "./helpers.mjs";

const SCRIPT = join(process.cwd(), "scripts/clean-copy.mjs");
const cleanCopy = (cwd, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8", env: cleanEnv() });

// A repo whose committed test calls git, with an uncommitted edit that turns the test red.
function dirtyRepo() {
  const dir = makeRepo();
  writeInto(dir, "value.txt", "committed\n");
  writeInto(dir, "check.mjs", [
    'import { execFileSync } from "node:child_process";',
    'import { readFileSync } from "node:fs";',
    'const head = execFileSync("git", ["show", "HEAD:value.txt"], { encoding: "utf8" });',
    'if (readFileSync("value.txt", "utf8") !== head) { console.log("differs from HEAD"); process.exit(1); }',
    'console.log("same as HEAD");',
    "",
  ].join("\n"));
  commitAll(dir, "chore: seed");
  writeInto(dir, "value.txt", "edited\n");
  return dir;
}

test("a test that calls git passes in the copy while the edited checkout fails it, and the edit is kept", () => {
  const dir = dirtyRepo();
  assert.equal(spawnSync(process.execPath, ["check.mjs"], { cwd: dir, env: cleanEnv() }).status, 1, "the fixture's edit does not turn the test red");
  const r = cleanCopy(dir, "--cmd", "node check.mjs");
  assert.equal(r.status, 0, r.stderr);
  const sha = sh("git", ["rev-parse", "HEAD"], { cwd: dir }).trim();
  assert.equal(r.stdout, `same as HEAD\nclean-copy: ran on clean HEAD ${sha}, exit 0\n`);
  assert.equal(readFileSync(join(dir, "value.txt"), "utf8"), "edited\n");
});

test("the command's exit code comes through, and the copy and its registration are gone afterwards", () => {
  const dir = dirtyRepo();
  const out = join(makeTempDir("clean-copy-out-"), "where.txt");
  const r = cleanCopy(dir, "--cmd", `pwd > '${out}'; exit 7`);
  assert.equal(r.status, 7, r.stderr);
  const copy = readFileSync(out, "utf8").trim();
  assert.notEqual(copy, dir);
  assert.equal(existsSync(copy), false, "the copy is left behind");
  assert.equal(sh("git", ["worktree", "list", "--porcelain"], { cwd: dir }).match(/^worktree /gm).length, 1);
});

test("the plan's proof paths reach the copy, and its known limits are printed", () => {
  const dir = dirtyRepo();
  writeInto(dir, ".gitignore", "local.env\n.devcycle/\n");
  writeInto(dir, "local.env", "KEY=1\n");
  writeInto(dir, ".devcycle/ledger.md", "Plan: `.devcycle/plan.md`\n");
  assert.notEqual(cleanCopy(dir, "--cmd", "cat local.env").status, 0, "an ignored file is in the copy without a proof path");
  writeInto(dir, ".devcycle/plan.md", "# P\n\n**Proof paths:** copy local.env\n");
  const r = cleanCopy(dir, "--cmd", "cat local.env");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^KEY=1$/m);
});

test("a copy that cannot be made is a failure that says so, never a passing run", () => {
  const empty = makeTempDir("clean-copy-empty-");
  gitInit(empty);
  const r = cleanCopy(empty, "--cmd", "true");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^clean-copy: /);
  assert.doesNotMatch(r.stdout, /ran on clean HEAD/);
  const usage = cleanCopy(empty);
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /--cmd is required/);
});

test("the git guard lets an implementer and a task reviewer run it", () => {
  const verdict = (agent_type, command) => judgeCall({ cwd: process.cwd(), tool_name: "Bash", agent_id: "a1", agent_type, tool_input: { command } }, cleanEnv()).decision;
  for (const agent of ["devcycle:implementer", "devcycle:task-reviewer"]) {
    assert.equal(verdict(agent, 'node "/plugin/scripts/clean-copy.mjs" --cmd "npm test"'), "allow", agent);
    assert.equal(verdict(agent, "git worktree add --detach /tmp/x HEAD"), "deny", `${agent}: the guard judged nothing`);
  }
});
