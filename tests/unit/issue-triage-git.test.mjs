import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { sh, makeRepo, cleanEnv, behindClone } from "./helpers.mjs";
import { createTriageGit } from "../../scripts/issue-triage-git.mjs";
import platform from "../../workflows/lib/platform.js";

const at = (cwd, extra = {}) => createTriageGit({ cwd, env: cleanEnv(), ...extra });

test("roots maps a linked worktree to its main checkout, and outside git both are the cwd", () => {
  const { clone } = behindClone();
  const wt = join(realpathSync(makeTempDir("triage-wt-")), "w");
  sh("git", ["-C", clone, "worktree", "add", "-q", "-b", "topic", wt], { env: cleanEnv() });
  // Git prints forward slashes on Windows, so a root it reports is in that form.
  assert.deepEqual(at(wt).roots(), { main: platform.toPosixPath(clone), checkout: platform.toPosixPath(wt) });
  assert.equal(at(wt).currentBranch(), "topic");
  assert.match(at(wt).head(), /^[0-9a-f]{7,}$/);
  const bare = realpathSync(makeTempDir("triage-nogit-"));
  assert.deepEqual(at(bare).roots(), { main: bare, checkout: bare });
  assert.equal(at(bare).currentBranch(), null);
  assert.equal(at(bare).head(), null);
});

test("comparisonBase takes the first origin branch, then origin/HEAD, then names what is missing", () => {
  const { clone } = behindClone();
  assert.deepEqual(at(clone).comparisonBase(["dev", "main"]), { base: "origin/main" });
  assert.deepEqual(at(clone).comparisonBase([null, "dev"]), { base: "origin/main" }, "origin/HEAD is the fallback");
  const lone = makeRepo();
  assert.deepEqual(at(lone).comparisonBase([]), { base: null, reason: "no origin/HEAD" });
  assert.deepEqual(at(lone).comparisonBase(["dev"]), { base: null, reason: "no origin/dev and no origin/HEAD" });
  assert.deepEqual(at(lone).comparisonBase([null, "dev", "topic", "dev"]), { base: null, reason: "no origin/dev or origin/topic and no origin/HEAD" });
});

test("behind counts HEAD..base, changedFiles lists the diff, and a bad ref is a named reason", () => {
  const { clone } = behindClone();
  assert.deepEqual(at(clone).behind("origin/main"), { behind: 1 });
  assert.deepEqual(at(clone).changedFiles("HEAD", "origin/main"), { files: ["scripts/b.mjs"] });
  const bad = at(clone).behind("origin/nope");
  assert.equal(bad.behind, null);
  assert.match(bad.reason, /^git rev-list: \S/);
  assert.match(at(clone).changedFiles("HEAD", "nope").reason, /^git diff: \S/);
});

test("closedSince makes exactly one read-only gh call and degrades to a named reason", () => {
  const calls = [];
  const stub = (reply) => (cmd, args) => { calls.push([cmd, ...args]); return reply; };
  const ok = at(makeTempDir("triage-"), { run: stub({ status: 0, stdout: JSON.stringify([{ number: 9 }, { number: 3 }]), stderr: "" }) });
  assert.deepEqual(ok.closedSince("o/r", "2026-11-28"), { numbers: [3, 9], capped: false });
  assert.deepEqual(calls, [["gh", "issue", "list", "--repo", "o/r", "--state", "closed", "--search", "closed:>=2026-11-28", "--limit", "1000", "--json", "number"]]);
  const many = JSON.stringify(Array.from({ length: 1000 }, (_, i) => ({ number: i + 1 })));
  assert.equal(at(".", { run: stub({ status: 0, stdout: many, stderr: "" }) }).closedSince("o/r", "2026-11-28").capped, true);
  assert.deepEqual(at(".", { run: stub({ status: 1, stdout: "", stderr: "HTTP 401\nmore" }) }).closedSince("o/r", "d"), { numbers: null, reason: "gh issue list: HTTP 401" });
  assert.deepEqual(at(".", { run: stub({ status: null, error: { code: "ENOENT" } }) }).closedSince("o/r", "d"), { numbers: null, reason: "gh issue list: ENOENT" });
});

test("treeAdd checks out the base detached, survives a leftover, and treeRemove leaves nothing registered", () => {
  const { clone } = behindClone();
  const git = at(clone);
  const path = join(clone, ".devcycle/issue-triage/base");
  assert.deepEqual(git.treeAdd("origin/main"), { path });
  assert.deepEqual(git.treeAdd("origin/main"), { path }, "a leftover from an interrupted run is replaced");
  const tip = sh("git", ["-C", clone, "rev-parse", "origin/main"], { env: cleanEnv() }).trim();
  assert.equal(sh("git", ["-C", path, "rev-parse", "HEAD"], { env: cleanEnv() }).trim(), tip);
  assert.deepEqual(git.treeRemove(), { removed: true });
  assert.equal(existsSync(path), false);
  assert.doesNotMatch(sh("git", ["-C", clone, "worktree", "list", "--porcelain"], { env: cleanEnv() }), /issue-triage\/base/);
  assert.deepEqual(git.treeRemove(), { removed: false });
  assert.match(git.treeAdd("nope").reason, /^git worktree add: \S/);
});

test("a runner that cannot start git degrades every method instead of throwing", () => {
  const dir = makeTempDir("triage-");
  const git = at(dir, { run: () => ({ status: null, error: { code: "ENOENT" }, stdout: "", stderr: "" }) });
  assert.deepEqual(git.roots(), { main: dir, checkout: dir });
  assert.equal(git.currentBranch(), null);
  assert.deepEqual(git.behind("origin/main"), { behind: null, reason: "git rev-list: ENOENT" });
  assert.equal(git.comparisonBase(["dev"]).base, null);
});

test("subjectLog reads the base's subjects in one call, treePaths lists its files, isAncestor answers or is null", () => {
  const { clone } = behindClone();
  const git = at(clone);
  const log = git.subjectLog("origin/main");
  assert.deepEqual(log.commits.map((c) => c.subject), ["fix: add b (#8)", "feat: add a (#7)", "init"]);
  assert.ok(log.commits.every((c) => /^[0-9a-f]{7,}$/.test(c.sha)));
  assert.match(git.subjectLog("origin/nope").reason, /^git log: \S/);
  assert.deepEqual([...git.treePaths("origin/main").paths].sort(), ["scripts/a.mjs", "scripts/b.mjs"]);
  assert.deepEqual([...git.treePaths("HEAD").paths], ["scripts/a.mjs"]);
  assert.match(git.treePaths("nope").reason, /^git ls-tree: \S/);
  assert.equal(git.isAncestor("HEAD", "origin/main"), true);
  assert.equal(git.isAncestor("origin/main", "HEAD"), false);
  assert.equal(git.isAncestor("nope", "HEAD"), null);
});

test("the scan methods degrade instead of throwing when git cannot start", () => {
  const git = at(makeTempDir("triage-"), { run: () => ({ status: null, error: { code: "ENOENT" }, stdout: "", stderr: "" }) });
  assert.deepEqual(git.subjectLog("origin/main"), { commits: null, reason: "git log: ENOENT" });
  assert.deepEqual(git.treePaths("origin/main"), { paths: null, reason: "git ls-tree: ENOENT" });
  assert.equal(git.isAncestor("a", "b"), null);
});

test("a revision that starts with a dash is refused with a named reason and never reaches git", () => {
  const calls = [];
  const git = at(makeTempDir("triage-"), { run: (cmd, args) => (calls.push([cmd, ...args]), { status: 0, stdout: "0\n", stderr: "" }) });
  const refused = (reason, verb) => assert.match(reason, new RegExp(`^git ${verb}: "--output=x" starts with "-", so it is not a revision$`));
  refused(git.behind("--output=x").reason, "rev-list");
  refused(git.behind("origin/main", "--output=x").reason, "rev-list");
  refused(git.changedFiles("--output=x", "HEAD").reason, "diff");
  refused(git.changedFiles("HEAD", "--output=x").reason, "diff");
  refused(git.subjectLog("--output=x").reason, "log");
  refused(git.treePaths("--output=x").reason, "ls-tree");
  refused(git.treeAdd("--output=x").reason, "worktree add");
  refused(git.shortSha("--output=x").reason, "rev-parse");
  assert.equal(git.isAncestor("--output=x", "HEAD"), null);
  assert.equal(git.isAncestor("HEAD", "--output=x"), null);
  assert.deepEqual(calls, [], "git was never started");
});

test("a report-derived revision cannot make git write a file", () => {
  const { clone } = behindClone();
  const git = at(clone);
  const target = join(realpathSync(makeTempDir("triage-pwn-")), "pwn");
  for (const attempt of [() => git.changedFiles(`--output=${target}`, "HEAD"), () => git.subjectLog(`--output=${target}`), () => git.behind(`--output=${target}`)]) {
    attempt();
    assert.equal(existsSync(target), false);
  }
  assert.equal(git.isAncestor("HEAD", "origin/main"), true, "an ordinary revision still goes through");
});

test("shortSha resolves a ref to the abbreviated sha git prints for it, or says it cannot", () => {
  const { clone } = behindClone();
  const git = at(clone);
  const tip = sh("git", ["-C", clone, "rev-parse", "--short", "origin/main"], { env: cleanEnv() }).trim();
  assert.deepEqual(git.shortSha("origin/main"), { sha: tip });
  assert.notEqual(tip, git.head());
  assert.match(git.shortSha("origin/nope").reason, /^git rev-parse: \S/);
});
