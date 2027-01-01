import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { hashSession, runsDirForRepo, sessionHashesIn } from "../../src/core/run-store.mjs";
import { recordWorktrees, recordedWorktrees, recordedWorktreesIn } from "../../src/core/worktree-record.mjs";
import { makeRepo, sh } from "./helpers.mjs";

function repoWithWorktree() {
  const main = makeRepo();
  const linked = join(makeTempDir("worktree-record-linked-"), "wt");
  sh("git", ["worktree", "add", "-q", "-b", "topic", linked], { cwd: main });
  return { main, linked };
}

const isolated = () => (process.env.DEVCYCLE_RUNS_DIR = makeTempDir("worktree-record-runs-"));

test("a path recorded from one checkout is read from every other, once, and the main checkout is left out", () => {
  isolated();
  const { main, linked } = repoWithWorktree();
  recordWorktrees(linked, [gitToplevel(main), "/gone/a"]);
  recordWorktrees(main, ["/gone/a", "/gone/b", "/gone/b"]);
  assert.deepEqual(recordedWorktrees(main), ["/gone/a", "/gone/b"]);
  assert.deepEqual(recordedWorktrees(linked), ["/gone/a", "/gone/b"]);
});

test("a repository with no linked worktree gets no record, and reads as an empty one", () => {
  const runs = isolated();
  const main = makeRepo();
  recordWorktrees(main, [gitToplevel(main)]);
  assert.deepEqual(readdirSync(runs), []);
  assert.deepEqual(recordedWorktrees(main), []);
});

test("the record is no run record: a reader of the repository's runs does not see it", () => {
  isolated();
  const main = makeRepo();
  const runs = runsDirForRepo(gitToplevel(main));
  mkdirSync(runs, { recursive: true });
  recordWorktrees(main, ["/gone/a"]);
  assert.deepEqual(readdirSync(runs).map((name) => name.endsWith(".jsonl")), [false]);
});

test("a repository's record can be read by its run records folder, and a missing one is empty", () => {
  isolated();
  const main = makeRepo();
  recordWorktrees(main, ["/gone/a"]);
  const runs = runsDirForRepo(gitToplevel(main));
  assert.deepEqual(recordedWorktreesIn(runs), ["/gone/a"]);
  assert.deepEqual(recordedWorktreesIn(join(runs, "missing")), []);
});

test("sessionHashesIn takes the session rows of every run, and a missing folder has none", () => {
  const dir = makeTempDir("worktree-record-hashes-");
  const row = (kind, id) => `${JSON.stringify({ kind, sessionHash: hashSession(id) })}\n`;
  writeFileSync(join(dir, "a.jsonl"), row("session", "one") + row("session-end", "ended"));
  writeFileSync(join(dir, "b.jsonl"), row("session", "two"));
  mkdirSync(join(dir, "nested"));
  assert.deepEqual([...sessionHashesIn(dir)].sort(), [hashSession("one"), hashSession("two")].sort());
  assert.equal(sessionHashesIn(join(dir, "missing")).size, 0);
});
