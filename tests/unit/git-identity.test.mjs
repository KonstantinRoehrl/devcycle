import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { hostedRepoOf, gitToplevel, mainCheckout, repoFromRemoteUrl, worktreeRoots, worktrees } from "../../src/core/git-identity.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { gitInit, makeRepo, sh } from "./helpers.mjs";

const fake = (responses) => (cmd, args) => {
  const key = args.join(" ");
  for (const [match, res] of responses) if (key.includes(match)) return res;
  return { status: 1, stdout: "" };
};

test("worktreeRoots parses --porcelain output into absolute paths", () => {
  const run = fake([["worktree list --porcelain",
    { status: 0, stdout: "worktree /a/repo\nHEAD abc\nbranch refs/heads/dev\n\nworktree /a/repo-wt\nHEAD def\n" }]]);
  assert.deepEqual(worktreeRoots("/a/repo", run, () => true), ["/a/repo", "/a/repo-wt"]);
});

test("worktreeRoots degrades to [repoRoot] on git failure", () => {
  const run = fake([]); // every call returns status 1
  assert.deepEqual(worktreeRoots("/a/repo", run), ["/a/repo"]);
});

test("gitToplevel canonicalizes a worktree via --git-common-dir", () => {
  const run = fake([["--git-common-dir", { status: 0, stdout: "/a/repo/.git\n" }]]);
  assert.equal(gitToplevel("/a/repo-wt", run), "/a/repo");
});

test("gitToplevel falls back to cwd when git is unavailable", () => {
  assert.equal(gitToplevel("/gone", fake([])), "/gone");
});

const PORCELAIN = [
  "worktree /a/repo", "HEAD abc", "branch refs/heads/dev", "",
  "worktree /a/wt-1", "HEAD def", "detached", "locked on a stick", "",
  "worktree /a/wt-2", "HEAD 123", "branch refs/heads/feat/b", "locked", "prunable gitdir file points to non-existent location", "",
].join("\n");

test("worktrees parses branch, detached and prunable blocks", () => {
  const run = fake([["worktree list --porcelain", { status: 0, stdout: PORCELAIN }]]);
  assert.deepEqual(worktrees("/a/repo", run, () => true), [
    { path: "/a/repo", branch: "dev", head: "abc", locked: null, prunable: false },
    { path: "/a/wt-1", branch: null, head: "def", locked: "on a stick", prunable: false },
    { path: "/a/wt-2", branch: "feat/b", head: "123", locked: "", prunable: true },
  ]);
});

test("worktrees leaves out a worktree whose directory does not exist", () => {
  const run = fake([["worktree list --porcelain", { status: 0, stdout: PORCELAIN }]]);
  assert.deepEqual(worktrees("/a/repo", run, (p) => p !== "/a/wt-1").map((w) => w.path), ["/a/repo", "/a/wt-2"]);
  assert.deepEqual(worktreeRoots("/a/repo", run, (p) => p === "/a/repo"), ["/a/repo"]);
});

test("worktrees is empty on git failure", () => {
  assert.deepEqual(worktrees("/a/repo", fake([]), () => true), []);
});

test("worktrees skips a real worktree whose directory was removed", () => {
  const repo = realpathSync(makeRepo());
  const parent = makeTempDir("git-identity-wt-");
  try {
    const live = join(parent, "live");
    const gone = join(parent, "gone");
    sh("git", ["worktree", "add", "-q", "-b", "feat/live", live], { cwd: repo });
    sh("git", ["worktree", "add", "-q", "-b", "feat/gone", gone], { cwd: repo });
    rmSync(gone, { recursive: true, force: true });
    const listed = worktrees(repo);
    assert.deepEqual(listed.map((w) => w.branch), ["main", "feat/live"]);
    assert.equal(realpathSync(listed[1].path), realpathSync(live));
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(parent, { recursive: true, force: true });
  }
});

test("mainCheckout is a submodule's own checkout, where gitToplevel names one folder for every submodule", () => {
  const superproject = realpathSync(makeRepo());
  const lib = makeRepo();
  const [one, two] = ["one", "two"].map((name) => {
    sh("git", ["-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, name], { cwd: superproject });
    return join(superproject, name);
  });
  const linked = join(realpathSync(makeTempDir("git-identity-sub-")), "wt");
  sh("git", ["worktree", "add", "-q", "-b", "topic", linked], { cwd: one });
  for (const cwd of [one, linked]) assert.equal(realpathSync(mainCheckout(cwd)), realpathSync(one));
  assert.equal(realpathSync(mainCheckout(two)), realpathSync(two));
  assert.equal(gitToplevel(two), gitToplevel(one), "run records stay filed where they were");
});

test("mainCheckout is the main checkout of an ordinary repository, and of one whose git directory is elsewhere", () => {
  const repo = realpathSync(makeRepo());
  const parent = realpathSync(makeTempDir("git-identity-main-"));
  const [linked, plain, apart] = ["wt", "plain", "apart"].map((name) => join(parent, name));
  sh("git", ["worktree", "add", "-q", "-b", "topic", linked], { cwd: repo });
  mkdirSync(join(repo, "sub"));
  for (const cwd of [repo, linked, join(repo, "sub")]) assert.equal(realpathSync(mainCheckout(cwd)), repo);
  mkdirSync(plain);
  assert.equal(mainCheckout(plain), plain);
  mkdirSync(apart);
  gitInit(apart, [`--separate-git-dir=${join(parent, "store")}`]);
  assert.equal(realpathSync(mainCheckout(apart)), apart);
});

test("repoFromRemoteUrl reads owner/name from the usual remote forms, in lower case, and nothing from others", () => {
  for (const url of ["git@github.com:O/R.git", "https://github.com/O/R.git", "https://github.com/O/R/", "ssh://git@github.com/O/R"])
    assert.equal(repoFromRemoteUrl(url), "o/r", url);
  for (const url of ["", "/srv/git/r.git", "https://example.com/a/b/c.git"]) assert.equal(repoFromRemoteUrl(url), null, url);
});

const sshConfig = (hosts) => (command, args) => ({ status: 0, stdout: `user git\nhostname ${hosts[args.at(-1)] ?? args.at(-1)}\nport 22\n` });

const noSignIn = () => false;
const signedIn = (...hosts) => (host) => hosts.includes(host);
const onGitHub = (host, name) => ({ host, name, github: true });

test("hostedRepoOf reads a repository on github.com in every form, and through an SSH alias of it", () => {
  const run = sshConfig({ "github.com-work": "github.com", gh: "ssh.github.com" });
  for (const url of ["git@github.com:O/R.git", "https://token@github.com/O/R", "ssh://git@ssh.github.com:443/O/R.git",
    "https://www.github.com/O/R", "https://GitHub.com:443/O/R", "git@github.com-work:O/R.git", "gh:O/R", "ssh://git@gh/O/R"])
    assert.deepEqual(hostedRepoOf(url, noSignIn, run), onGitHub("github.com", "o/r"), url);
});

test("hostedRepoOf takes a host gh is signed in to for GitHub, directly or through an SSH alias of it", () => {
  const run = sshConfig({ work: "ghe.example.com" });
  for (const url of ["https://GHE.example.com/O/R.git", "git@ghe.example.com:O/R.git", "ssh://git@ghe.example.com:22/O/R", "work:O/R"])
    assert.deepEqual(hostedRepoOf(url, signedIn("ghe.example.com"), run), onGitHub("ghe.example.com", "o/r"), url);
  const moved = sshConfig({ "ghe.example.com": "10.0.0.1" });
  assert.deepEqual(hostedRepoOf("git@ghe.example.com:o/r", signedIn("ghe.example.com"), moved), onGitHub("ghe.example.com", "o/r"), "the address's own host counts before what ssh dials");
  assert.equal(hostedRepoOf("https://ghe.example.com:8443/o/r", signedIn("ghe.example.com"), run).github, false, "a web address's port names another server");
});

test("hostedRepoOf names any other host, and takes it for GitHub on no evidence", () => {
  const run = sshConfig({ gh: "github.com", work: "gitlab.com" });
  for (const [url, host] of [["git@gitlab.com:acme/app.git", "gitlab.com"], ["https://github.example.com/acme/app", "github.example.com"],
    ["ssh://git@ghe:22/acme/app", "ghe"], ["work:acme/app", "gitlab.com"], ["https://gh/acme/app", "gh"]])
    assert.deepEqual(hostedRepoOf(url, signedIn("ghe.example.com"), run), { host, name: "acme/app", github: false }, url);
  assert.equal(hostedRepoOf("git@work:acme/app", noSignIn, () => ({ status: null, error: new Error("no ssh") })).github, false);
  for (const url of ["", "/srv/git/r.git"]) assert.equal(hostedRepoOf(url, noSignIn, run), null, url);
  assert.equal(repoFromRemoteUrl("git@gitlab.com:acme/app.git"), "acme/app", "the redaction screen still reads every host");
});
