// scripts/resolve-commits.mjs: several revisions resolved to commit ids in one call.
import test from "node:test";
import assert from "node:assert/strict";
import { resolveCommits } from "../../scripts/resolve-commits.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, makeRepo, sh, writeInto } from "./helpers.mjs";

test("each revision resolves to its commit id, in order, and one that names no commit is null", () => {
  const repo = makeRepo();
  writeInto(repo, "a.txt", "a\n");
  commitAll(repo, "feat: a");
  const idOf = (rev) => sh("git", ["rev-parse", rev], { cwd: repo }).trim();
  const [root, tip] = [idOf("HEAD~1"), idOf("HEAD")];
  assert.deepEqual(
    resolveCommits(["HEAD~1", "nope", "refs/heads/main", "0000000", "HEAD:a.txt", root.slice(0, 12)], { cwd: repo }),
    [root, null, tip, null, null, root],
  );
});

test("a revision holding a line break is null and shifts no other answer", () => {
  const repo = makeRepo();
  const tip = sh("git", ["rev-parse", "HEAD"], { cwd: repo }).trim();
  // "nope" would answer for the next revision if the broken one were written to git; "HEAD" would pass
  // for a commit id if the broken one then read an answer. Each input catches what the other misses.
  for (const broken of ["nope\nHEAD", "HEAD\nHEAD"])
    assert.deepEqual(resolveCommits([broken, "HEAD"], { cwd: repo }), [null, tip], JSON.stringify(broken));
});

test("a revision git stops on is null and costs the other answers nothing", () => {
  const repo = makeRepo();
  const tip = sh("git", ["rev-parse", "HEAD"], { cwd: repo }).trim();
  assert.deepEqual(resolveCommits(["HEAD", "main@{999}"], { cwd: repo }), [tip, null]);
});

test("outside a repository every revision is null", () => {
  assert.deepEqual(resolveCommits(["HEAD", "main"], { cwd: makeTempDir("resolve-commits-no-repo-") }), [null, null]);
});
