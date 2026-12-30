// scripts/resolve-commits.mjs: several revisions resolved to commit ids in one call.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveCommits } from "../../scripts/resolve-commits.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, makeRepo, receiptOf, sh, writeInto } from "./helpers.mjs";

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

test("propose-merges with a saved lens set has git resolve the reviewed range once", () => {
  const repo = makeRepo();
  writeInto(repo, "a.txt", "a\n");
  commitAll(repo, "feat: a");
  const scratch = makeTempDir("resolve-commits-propose-");
  const cli = fileURLToPath(new URL("../../scripts/lens-results.mjs", import.meta.url));
  const run = (args, env = {}) => {
    const r = spawnSync(process.execPath, [cli, ...args, "--dir", ".devcycle/review/round-1"], { cwd: repo, encoding: "utf8", env: { ...process.env, ...env } });
    assert.equal(r.status, 0, r.stderr || r.stdout);
  };
  const payload = (name, value) => {
    const path = join(scratch, name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  run(["save-lenses", "--ref", "HEAD~1..HEAD", "--from", payload("lenses.json", { lenses: [{ key: "alpha", charter: "alpha review." }] })]);
  run(["write-diff", "--ref", "HEAD~1..HEAD"]);
  const receipt = receiptOf(join(repo, ".devcycle/review/round-1/_diff.txt"));
  run(["record", "--lens", "alpha", "--from", payload("alpha.json", { findings: [], receipt })]);

  const trace = join(scratch, "git-trace.log");
  run(["propose-merges"], { GIT_TRACE: trace });

  assert.equal(readFileSync(trace, "utf8").match(/built-in: git cat-file /g)?.length, 1);
});
