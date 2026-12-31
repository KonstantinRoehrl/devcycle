// src/core/git.mjs: how the code starts git, and what a caller gets when git fails.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitIn, gitOutput, runGit } from "../../src/core/git.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { gitInit } from "./helpers.mjs";

const QUIET = { stdio: ["ignore", "pipe", "pipe"] };
const repo = () => {
  const dir = makeTempDir("devcycle-git-");
  gitInit(dir);
  return dir;
};

test("gitIn asks the checkout it is given, and its options reach git", () => {
  const dir = repo();
  writeFileSync(join(dir, ".gitignore"), "é.txt\n");
  const asked = gitIn(dir, ["check-ignore", "-z", "--stdin"], { input: "é.txt\0b.txt\0" });
  assert.deepEqual([asked.status, asked.stdout], [0, "é.txt\0"]);
  assert.ok(Buffer.isBuffer(gitIn(dir, ["status"], { encoding: "buffer" }).stdout));
});

test("a failed call is a status to runGit and gitIn, and an error to gitOutput", () => {
  const missing = join(makeTempDir("devcycle-git-"), "missing");
  const failed = gitIn(missing, ["status"]);
  assert.equal(failed.status, 128);
  assert.match(failed.stderr, /missing/);
  assert.equal(runGit(["no-such-command"]).status, 1);
  assert.throws(() => gitOutput(["-C", missing, "status"], QUIET), (error) => error.status === 128 && /missing/.test(error.stderr));
});

test("gitOutput returns what git printed as text", () => {
  assert.match(gitOutput(["-C", repo(), "rev-parse", "--git-dir"], QUIET), /^\.git\r?\n$/);
});
