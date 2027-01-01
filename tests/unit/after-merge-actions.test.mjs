// src/merge/: the writes after-merge makes itself, each refused when the repo is not in the state it was asked about.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, writeInto } from "./helpers.mjs";
import { call, git, github, mergedFixture, onDev, pullOf, storeText } from "./after-merge-fixture.mjs";

const act = (f, command, ...args) => call(f.clone, command, "--pr", "7", ...args);
const remove = (f, where, policy = "open-pr") => act(f, "delete-branch", "--where", where, "--git-policy", policy);
const has = (dir, branch) => git(dir, "branch", "--list", branch) !== "";
const behind = (f) => git(f.clone, "branch", "--no-track", "dev", "origin/main");
const level = (f) => git(f.clone, "rev-parse", "dev") === git(f.clone, "rev-parse", "origin/dev");
const body = (text) => writeInto(makeTempDir("after-merge-body-"), "body.md", text);
const post = (f, issue, text) => act(f, "comment", "--issue", String(issue), "--body-file", body(text));
const open = (...numbers) => Object.fromEntries(numbers.map((n) => [n, { title: "T", state: "OPEN" }]));

test("update-base fast-forwards the base, checked out or not, and then has nothing left to do", () => {
  for (const here of [false, true]) {
    const f = mergedFixture();
    github(f);
    behind(f);
    if (here) git(f.clone, "checkout", "-q", "dev");
    assert.deepEqual([act(f, "update-base").changed, level(f)], [true, true]);
    if (here) assert.equal(existsSync(join(f.clone, "a.txt")), true, "the files moved with the branch");
    assert.deepEqual(act(f, "update-base"), { ok: true, changed: false });
  }
});

test("update-base leaves a base with an uncommitted change or with its own commits alone", () => {
  for (const [file, commit] of [["README.md", false], ["b.txt", true]]) {
    const f = mergedFixture();
    github(f);
    behind(f);
    git(f.clone, "checkout", "-q", "dev");
    writeInto(f.clone, file, "mine\n");
    if (commit) commitAll(f.clone, "chore: own");
    const tip = git(f.clone, "rev-parse", "dev");
    const refused = act(f, "update-base");
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /commit/);
    assert.equal(git(f.clone, "rev-parse", "dev"), tip);
  }
});

test("switch-to-base moves the main checkout off the merged branch, which can then be deleted", () => {
  const f = mergedFixture();
  github(f);
  assert.equal(remove(f, "local").ok, false, "the branch this checkout stands on stays");
  assert.equal(act(f, "switch-to-base").changed, true);
  assert.equal(git(f.clone, "branch", "--show-current"), "dev");
  const deleted = remove(f, "local");
  assert.deepEqual([deleted.changed, deleted.commit, has(f.clone, "feat/x")], [true, f.headOid, false]);
  assert.deepEqual(remove(f, "local"), { ok: true, changed: false });
});

test("switch-to-base refuses with an uncommitted change", () => {
  const f = mergedFixture();
  github(f);
  writeInto(f.clone, "a.txt", "mine\n");
  const refused = act(f, "switch-to-base");
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /uncommitted/);
  assert.equal(git(f.clone, "branch", "--show-current"), "feat/x");
});

test("a branch with a commit the pull request lacks is deleted nowhere", () => {
  const f = mergedFixture();
  github(f);
  writeInto(f.clone, "b.txt", "b\n");
  commitAll(f.clone, "chore: own");
  git(f.clone, "push", "-q", "origin", "feat/x");
  git(f.clone, "checkout", "-q", "--detach");
  for (const where of ["local", "remote"]) {
    const refused = remove(f, where);
    assert.equal(refused.ok, false, where);
    assert.match(refused.reason, /commit/);
  }
  assert.deepEqual([has(f.clone, "feat/x"), has(f.origin, "feat/x")], [true, true]);
});

const halt = (dir, ...args) => assert.throws(() => git(dir, ...args));
const STOPPED = [
  ["a rebase", (dir) => halt(dir, "rebase", "--no-ff", "--exec", "false", "HEAD~1")],
  ["a rebase by patches", (dir) => {
    git(dir, "checkout", "-q", "-b", "other", "HEAD~1");
    writeInto(dir, "a.txt", "other\n");
    commitAll(dir, "chore: other");
    git(dir, "checkout", "-q", "feat/x");
    halt(dir, "rebase", "--apply", "other");
  }],
  ["a rebase that moves the branch along", (dir) => {
    git(dir, "checkout", "-q", "-b", "feat/y");
    writeInto(dir, "y.txt", "y\n");
    commitAll(dir, "chore: y");
    halt(dir, "rebase", "--no-ff", "--update-refs", "--exec", "false", "HEAD~2");
  }],
  ["a bisect", (dir) => { git(dir, "bisect", "start"); git(dir, "checkout", "-q", "--detach"); }],
];

test("a branch a stopped rebase or bisect will write back is neither switched away from nor deleted", () => {
  for (const [name, stopIn] of STOPPED) for (const linked of [false, true]) {
    const f = mergedFixture();
    github(f);
    let dir = f.clone;
    if (linked) {
      git(f.clone, "checkout", "-q", "--detach", "origin/dev");
      dir = `${f.clone}-wt`;
      git(f.clone, "worktree", "add", "-q", dir, "feat/x");
    }
    stopIn(dir);
    const head = git(f.clone, "rev-parse", "HEAD");
    for (const refused of [remove(f, "local"), act(f, "switch-to-base")]) {
      assert.equal(refused.ok, false, `${name}, linked: ${linked}`);
      assert.match(refused.reason, /rebase or a bisect/);
    }
    assert.deepEqual([git(f.clone, "rev-parse", "feat/x"), git(f.clone, "rev-parse", "HEAD")], [f.headOid, head]);
  }
});

test("update-base and switch-to-base overwrite no ignored file", () => {
  const ignored = (f, rel) => {
    writeInto(f.clone, ".git/info/exclude", `${rel}\n`);
    writeInto(f.clone, rel, "mine\n");
  };
  const kept = (f, rel, refused) => {
    assert.equal(refused.ok, false);
    assert.ok(refused.reason.includes(rel), refused.reason);
    assert.equal(readFileSync(join(f.clone, rel), "utf8"), "mine\n");
  };
  const updated = mergedFixture();
  github(updated);
  behind(updated);
  git(updated.clone, "checkout", "-q", "dev");
  ignored(updated, "a.txt");
  kept(updated, "a.txt", act(updated, "update-base"));
  git(updated.clone, "checkout", "-qf", "feat/x");
  git(updated.clone, "worktree", "add", "-q", `${updated.clone}-wt`, "dev");
  assert.match(act(updated, "plan").generic.base.command, /merge --ff-only --no-overwrite-ignore/);
  for (const localBase of [false, true]) {
    const f = mergedFixture();
    github(f);
    onDev(f, (dir) => writeInto(dir, "local.cfg", "theirs\n"));
    if (localBase) git(f.clone, "branch", "dev", "origin/dev");
    ignored(f, "local.cfg");
    kept(f, "local.cfg", act(f, "switch-to-base"));
    assert.equal(git(f.clone, "branch", "--show-current"), "feat/x");
  }
});

test("the remote branch is deleted only under a git policy that allows a push", () => {
  const f = mergedFixture();
  github(f);
  assert.match(remove(f, "remote", "local-commits-only").reason, /policy/);
  assert.match(act(f, "delete-branch", "--where", "remote").reason, /policy/);
  assert.equal(has(f.origin, "feat/x"), true);
  const deleted = remove(f, "remote", "push-allowed");
  assert.deepEqual([deleted.changed, deleted.commit, has(f.origin, "feat/x"), has(f.clone, "feat/x")], [true, f.headOid, false, true]);
  assert.deepEqual(remove(f, "remote"), { ok: true, changed: false });
});

test("a comment is posted once, with the footer, and a second one is skipped with the first one's address", () => {
  const f = mergedFixture();
  const gh = github(f, { pulls: [pullOf(f, { body: "Refs #1" })], issues: open(1) });
  const posted = post(f, 1, "#7 did the first half.\n");
  assert.deepEqual([posted.ok, posted.changed, posted.url], [true, true, "https://github.com/o/r/issues/1#new"]);
  const sent = () => gh.calls().filter((args) => args[1] === "comment");
  assert.equal(sent().length, 1);
  const stored = JSON.parse(gh.text()).comments[1][0].body;
  assert.match(stored, /^#7 did the first half\.\n\n---\n.*Claude Code.*@me$/s);
  assert.deepEqual(post(f, 1, "#7 again."), { ok: true, changed: false, url: posted.url });
  assert.equal(sent().length, 1);
});

test("a comment that does not name the pull request, or an issue it does not name, is refused", () => {
  const f = mergedFixture();
  const gh = github(f, { pulls: [pullOf(f, { body: "Refs #1" })], issues: open(1, 2) });
  assert.match(post(f, 1, "Half of it is done, see #70.").reason, /#7\b/);
  assert.match(post(f, 2, "#7 did it.").reason, /#2\b/);
  assert.ok(!gh.calls().some((args) => args[1] === "comment"));
});

test("an issue GitHub refuses gives its reason, and the next one still gets its comment", () => {
  const f = mergedFixture();
  github(f, { pulls: [pullOf(f, { body: "Refs #1, #2" })], issues: open(1, 2), locked: [1] });
  const refused = post(f, 1, "#7 did it.");
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /locked/);
  assert.equal(post(f, 2, "#7 did it.").changed, true);
});

test("no action touches anything for a pull request that is not merged", () => {
  const f = mergedFixture();
  github(f, { pulls: [pullOf(f, { state: "OPEN", mergedAt: null, mergeCommit: null, body: "Refs #1" })], issues: open(1) });
  behind(f);
  const before = [git(f.clone, "for-each-ref"), git(f.origin, "for-each-ref")];
  for (const run of [() => act(f, "update-base"), () => act(f, "switch-to-base"), () => remove(f, "local"), () => remove(f, "remote"), () => post(f, 1, "#7 did it.")]) {
    const refused = run();
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /open/i);
  }
  assert.deepEqual([git(f.clone, "for-each-ref"), git(f.origin, "for-each-ref")], before);
});

test("a second whole run changes nothing: no ref here or on the remote, no record, no comment", () => {
  const f = mergedFixture();
  const gh = github(f, { pulls: [pullOf(f, { body: "Refs #1" })], issues: open(1) });
  behind(f);
  call(f.clone, "never-offer");
  const run = () => [act(f, "update-base"), post(f, 1, "#7 did it."), remove(f, "remote"), act(f, "switch-to-base"), remove(f, "local")];
  assert.deepEqual(run().map((r) => r.changed), [true, true, true, true, true]);
  const state = () => [git(f.clone, "for-each-ref"), git(f.origin, "for-each-ref"), git(f.clone, "status", "--porcelain"), storeText(f.clone), gh.text()];
  const before = state();
  assert.equal(act(f, "plan").complete, true);
  assert.deepEqual(run().map((r) => [r.ok, r.changed]), Array(5).fill([true, false]));
  assert.deepEqual(state(), before);
});

const SKILL = `---
name: release
description: "Release it. Also use after any PR merges into dev."
---

# release

## Entry points

- **A PR merged into \`dev\`**: do the issue work.

## Issue work

Comment on them.
`;

test("suggest names the skills and the lines about what follows a merge, offline, and writes nothing", () => {
  const f = mergedFixture({ files: {
    ".claude/skills/release/SKILL.md": SKILL,
    "CONTRIBUTING.md": "# Contributing\n\nMerge conflicts are fixed by hand.\n\n## Changelog\n\nAfter a merge to `dev`, add a line to CHANGELOG.md.\n",
    "CLAUDE.md": "Never merge your own PR.\n",
  } });
  const gh = github(f);
  const outside = makeTempDir("after-merge-outside-");
  writeInto(outside, "SKILL.md", "After a merge, read this.\n");
  const link = join(f.clone, ".claude/skills/linked");
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(outside, link, "junction");
  gh.set({ down: true });
  const before = git(f.clone, "status", "--porcelain");
  const { ok, skills, hits } = call(f.clone, "suggest");
  assert.equal(ok, true);
  assert.deepEqual(skills.map(({ file, name, sections }) => [file, name, sections]), [[".claude/skills/release/SKILL.md", "release", ["entry-points", "issue-work"]]]);
  assert.deepEqual(hits.map(({ file, section, line }) => [file, section, line]), [
    [".claude/skills/release/SKILL.md", null, 3],
    [".claude/skills/release/SKILL.md", "entry-points", 10],
    ["CONTRIBUTING.md", "changelog", 7],
  ]);
  assert.match(hits[2].text, /add a line to CHANGELOG\.md/);
  assert.equal(git(f.clone, "status", "--porcelain"), before);
});
