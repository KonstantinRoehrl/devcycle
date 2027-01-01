import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { main } from "../../scripts/open-worktree.mjs";
import { hashFile } from "../../src/worktree/worktree-copy.mjs";
import { readRecord, recordPath, writeRecord } from "../../src/worktree/worktree-record.mjs";
import { GIT_IDENT, commitAll, makeRepo, repoTemplate, sh, writeInto } from "./helpers.mjs";

const git = (dir, ...args) => sh("git", args, { cwd: dir }).trim();
const DATED = "!graphify-out/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*";

// `repo`, with a `dev` branch and local files, beside the bare `remote.git` it was pushed to. The remote's address and
// the worktree folder are relative, so every copy of the pair works on its own.
const pair = repoTemplate((home) => {
  const repo = join(home, "repo");
  cpSync(makeRepo(), repo, { recursive: true });
  writeInto(repo, ".gitignore", "graphify-out/\n*.local.txt\n.env\n");
  writeInto(repo, "src/a.mjs", "a\n");
  writeInto(repo, "src/b.mjs", "b\n");
  commitAll(repo, "base");
  git(repo, "branch", "dev");
  git(repo, "remote", "add", "origin", "../remote.git");
  git(home, "clone", "-q", "--bare", "repo", "remote.git");
  for (const file of ["graph.json", ".graphify_root", "2026-12-30/graph.json"]) writeInto(repo, `graphify-out/${file}`, file);
  writeInto(repo, "notes/my plan.md", "plan\n");
  writeInto(repo, "scripts/redaction-terms.local.txt", "private\n");
});

function fixture({ setup = {}, include = ["graphify-out/*", DATED, "notes/"] } = {}) {
  const home = realpathSync(pair());
  const repo = join(home, "repo");
  writeInto(repo, ".worktreeinclude", `${include.join("\n")}\n`);
  writeInto(repo, ".claude/devcycle-worktree.json", JSON.stringify({ base: "dev", location: "../wt", ...setup }));
  const open = (name, ...rest) => main(["create", "--name", name, "--branch", `feat/${name}`, "--item", `item ${name}`, ...rest], repo);
  return { home, repo, open, at: (name) => join(home, "wt", name) };
}

// A commit on the remote's dev that the repo has not fetched.
function teammatePushes({ home }, file, text) {
  const clone = join(home, "teammate");
  if (!existsSync(clone)) sh("git", ["clone", "-q", "-b", "dev", join(home, "remote.git"), clone]);
  writeInto(clone, file, text);
  git(clone, "add", "-A");
  git(clone, ...GIT_IDENT, "commit", "-qm", `change ${file}`);
  git(clone, "push", "-q", "origin", "dev");
  return git(clone, "rev-parse", "HEAD");
}

test("the worktree starts at the base as the remote has it now, on a branch that tracks nothing", () => {
  const f = fixture();
  git(f.repo, "config", "branch.autoSetupMerge", "always");
  const sha = teammatePushes(f, "src/new.mjs", "new\n");
  const { code, out } = f.open("one");
  assert.equal(code, 0, out.reason);
  assert.deepEqual([out.path, out.branch, out.base], [f.at("one"), "feat/one", { ref: "origin/dev", sha, fetched: true }]);
  assert.equal(git(out.path, "rev-parse", "HEAD"), sha);
  assert.equal(git(out.path, "for-each-ref", "--format=%(upstream)", "refs/heads/feat/one"), "");
});

test("ignored and untracked declared files arrive, dated folders and undeclared files do not", () => {
  const f = fixture({ setup: { install: [["npm", "ci"]] } });
  const { out } = f.open("one");
  const arrived = (path) => existsSync(join(out.path, path));
  assert.deepEqual(["graphify-out/graph.json", "graphify-out/.graphify_root", "notes/my plan.md"].map(arrived), [true, true, true]);
  assert.deepEqual(["graphify-out/2026-12-30", "scripts/redaction-terms.local.txt", ".devcycle"].map(arrived), [false, false, false]);
  assert.deepEqual([out.copied.files, out.complete, out.install], [3, true, [["npm", "ci"]]]);
  assert.equal(existsSync(join(f.repo, ".devcycle")), false);
});

test("the record holds each copy's hash, stays out of git status and moves with the worktree", () => {
  const f = fixture();
  const { out } = f.open("one", "--paths", "src/a.mjs, ./docs/");
  const record = readRecord(out.path);
  assert.deepEqual([record.version, record.item, record.branch, realpathSync(record.source), record.paths], [1, "item one", "feat/one", f.repo, ["src/a.mjs", "docs"]]);
  assert.equal(record.copied.length, 3);
  for (const { path, sha256 } of record.copied) assert.equal(sha256, hashFile(join(out.path, path)), path);
  assert.equal(out.record, recordPath(out.path));
  assert.doesNotMatch(git(out.path, "status", "--porcelain", "--ignored", "-uall"), /devcycle-open-worktree/);
  git(f.repo, "worktree", "move", out.path, f.at("moved"));
  assert.deepEqual(readRecord(f.at("moved")), record);
});

test("a taken name or branch, here or only on the remote, is refused and nothing changes", () => {
  const f = fixture();
  f.open("one");
  writeInto(f.at("one"), "graphify-out/graph.json", "edited there");
  git(f.repo, "push", "-q", "origin", "dev:refs/heads/feat/remote-only");
  writeInto(f.at("folder"), "mine.txt", "mine\n");
  mkdirSync(f.at("empty"));
  const state = () => [git(f.repo, "worktree", "list"), git(f.repo, "for-each-ref"), readFileSync(join(f.at("one"), "graphify-out/graph.json"), "utf8")];
  const before = state();
  const branch = (name, value) => main(["create", "--name", name, "--branch", value, "--item", "x"], f.repo);
  for (const [result, reason] of [
    [f.open("one"), /exists already/],
    [f.open("folder"), /exists already/],
    [f.open("empty"), /empty exists already$/],
    [branch("two", "feat"), /branch feat cannot be made beside the branch feat\//],
    [branch("two", "feat/one/more"), /branch feat\/one\/more cannot be made beside the branch feat\/one$/],
    [branch("two", "feat/one"), /branch feat\/one exists already$/],
    [f.open("remote-only"), /exists already on origin/],
    [branch("two", "feat/a..b"), /not a branch name/],
    [branch("../two", "feat/two"), /not a plain folder name/],
    [branch("-two", "feat/two"), /not a plain folder name|needs/],
  ]) {
    assert.equal(result.code, 1);
    assert.match(result.out.reason, reason);
  }
  assert.deepEqual(state(), before);
  assert.deepEqual([existsSync(f.at("empty")), existsSync(f.at("two"))], [true, false]);
});

test("a remote that cannot be reached stops before anything is created", () => {
  const f = fixture();
  rmSync(join(f.home, "remote.git"), { recursive: true });
  const { code, out } = f.open("one");
  assert.deepEqual([code, existsSync(f.at("one")), git(f.repo, "branch", "--list", "feat/one")], [1, false, ""]);
  assert.match(out.reason, /cannot ask origin/);
});

test("a base the remote no longer has stops, although an old copy of it is here", () => {
  const f = fixture();
  git(join(f.home, "remote.git"), "update-ref", "-d", "refs/heads/dev");
  assert.match(f.open("one").out.reason, /cannot fetch dev from origin/);
  assert.equal(existsSync(f.at("one")), false);
});

test("a repo without a remote uses its local base and says so", () => {
  const f = fixture();
  git(f.repo, "remote", "remove", "origin");
  const { out } = f.open("one");
  assert.deepEqual(out.base, { ref: "dev", sha: git(f.repo, "rev-parse", "dev"), fetched: false });
});

test("without a setup nothing is created", () => {
  const f = fixture();
  rmSync(join(f.repo, ".claude"), { recursive: true });
  assert.match(f.open("one").out.reason, /no worktree setup yet/);
  assert.equal(existsSync(f.at("one")), false);
});

test("a declared file the base tracks by now keeps the base's content and is named", () => {
  const f = fixture();
  teammatePushes(f, "notes/my plan.md", "the team's plan\n");
  const { out } = f.open("one");
  assert.deepEqual(out.skipped, [{ path: "notes/my plan.md", reason: "already in the worktree" }]);
  assert.equal(readFileSync(join(out.path, "notes/my plan.md"), "utf8"), "the team's plan\n");
});

test("credential files wait for approval and a resume then brings them, touching nothing else", () => {
  const f = fixture({ include: ["graphify-out/graph.json", ".env*", ".certs/"] });
  const secrets = [".certs/server.key", ".config/.env", ".env"];
  const local = [...secrets, ".env.example"];
  for (const file of local) writeInto(f.repo, file, `content of ${file}\n`);
  const { out } = f.open("one");
  const arrived = () => local.map((file) => existsSync(join(out.path, file)));
  assert.deepEqual([out.needsApproval, out.complete, arrived()], [secrets, false, [false, false, false, true]]);
  writeInto(out.path, "graphify-out/graph.json", "edited there");
  writeInto(f.repo, "answers.json", JSON.stringify({ credentials: secrets }));
  assert.equal(main(["setup", "--file", "answers.json"], f.repo).code, 0);
  const resumed = main(["create", "--resume", out.path], f.repo).out;
  assert.deepEqual([resumed.needsApproval, resumed.complete, resumed.copied.files, resumed.skipped], [[], true, 5, []]);
  for (const file of local) assert.equal(readFileSync(join(out.path, file), "utf8"), `content of ${file}\n`, file);
  assert.equal(readFileSync(join(out.path, "graphify-out/graph.json"), "utf8"), "edited there");
});

test("a resume refuses a worktree this skill did not open", () => {
  const f = fixture();
  git(f.repo, "worktree", "add", "-q", "--detach", f.at("by-hand"));
  for (const path of [f.at("by-hand"), f.at("nowhere"), f.repo])
    assert.match(main(["create", "--resume", path], f.repo).out.reason, /was not opened from/);
});

test("an item's paths are compared with what other worktrees changed, left uncommitted or were opened for", () => {
  const f = fixture();
  const change = (name, file) => { writeInto(f.at(name), file, `${name}\n`); return f.at(name); };
  for (const name of ["committed", "uncommitted", "unrelated"]) f.open(name);
  f.open("named", "--paths", "src");
  git(change("committed", "src/a.mjs"), ...GIT_IDENT, "commit", "-qam", "feat: a");
  change("uncommitted", "src/new.mjs");
  change("unrelated", "docs/x.md");
  const { out } = f.open("next", "--paths", "src/a.mjs,src/new.mjs,notes");
  assert.deepEqual(out.overlaps.map(({ worktree, item, files }) => [basename(worktree), item, files]).sort(), [
    ["committed", "item committed", ["src/a.mjs"]],
    ["named", "item named", ["src"]],
    ["uncommitted", "item uncommitted", ["src/new.mjs"]],
  ]);
  assert.deepEqual(out.unread, []);
  const folder = f.open("folder", "--paths", "docs/").out;
  assert.deepEqual(folder.overlaps.map(({ worktree, files }) => [basename(worktree), files]), [["unrelated", ["docs/x.md"]]]);
});

test("work that was squash-merged is no overlap", () => {
  const f = fixture();
  f.open("merged", "--paths", "src/b.mjs");
  writeInto(f.at("merged"), "src/a.mjs", "merged\n");
  git(f.at("merged"), ...GIT_IDENT, "commit", "-qam", "feat: a");
  assert.equal(f.open("before", "--paths", "src/b.mjs").out.overlaps.length, 1);
  git(f.repo, "worktree", "remove", "--force", f.at("before"));
  teammatePushes(f, "src/a.mjs", "merged\n");
  assert.deepEqual(f.open("after", "--paths", "src/a.mjs,src/b.mjs").out.overlaps, []);
});

test("work that landed by a fast-forward or a merge commit is no overlap", () => {
  const f = fixture();
  for (const [name, file] of [["forwarded", "src/a.mjs"], ["merged", "src/b.mjs"]]) {
    f.open(name, "--paths", file);
    writeInto(f.at(name), file, `${name}\n`);
    git(f.at(name), ...GIT_IDENT, "commit", "-qam", `feat: ${name}`);
  }
  git(f.repo, "switch", "-q", "dev");
  git(f.repo, "merge", "-q", "--ff-only", "feat/forwarded");
  git(f.repo, ...GIT_IDENT, "merge", "-q", "--no-ff", "--no-edit", "feat/merged");
  git(f.repo, "push", "-q", "origin", "dev");
  assert.deepEqual(f.open("after", "--paths", "src/a.mjs,src/b.mjs").out.overlaps, []);
});

test("a branch inside the base that holds no commit of its own work still warns", () => {
  const f = fixture();
  f.open("rebased", "--paths", "src/a.mjs");
  teammatePushes(f, "src/new.mjs", "new\n");
  git(f.repo, "fetch", "-q", "origin");
  git(f.at("rebased"), ...GIT_IDENT, "rebase", "-q", "origin/dev");
  f.open("withdrawn", "--paths", "src/a.mjs");
  writeInto(f.at("withdrawn"), "src/b.mjs", "withdrawn\n");
  git(f.at("withdrawn"), ...GIT_IDENT, "commit", "-qam", "feat: b");
  git(f.at("withdrawn"), "reset", "-q", "--hard", "HEAD~1");
  const { out } = f.open("next", "--paths", "src/a.mjs");
  assert.deepEqual(out.overlaps.map(({ worktree }) => basename(worktree)).sort(), ["rebased", "withdrawn"]);
});

test("create works from a linked worktree and says what is missing on its command line", () => {
  const f = fixture();
  const first = f.open("one").out.path;
  const { out } = main(["create", "--name", "two", "--branch", "feat/two", "--item", "two"], first);
  assert.equal(realpathSync(readRecord(out.path).source), f.repo);
  assert.match(main(["create", "--name", "three", "--item", "x"], f.repo).out.reason, /needs --branch/);
});

const posixModes = process.platform === "win32" || process.getuid?.() === 0 ? { skip: "needs a folder this user cannot write to" } : {};

test("a folder that cannot be written stops before the branch is made", posixModes, () => {
  const f = fixture({ setup: { location: "../locked" } });
  mkdirSync(join(f.home, "locked"));
  chmodSync(join(f.home, "locked"), 0o555);
  try {
    assert.match(f.open("one").out.reason, /git could not create the worktree/);
    assert.equal(git(f.repo, "branch", "--list", "feat/one"), "");
  } finally {
    chmodSync(join(f.home, "locked"), 0o755);
  }
});

test("a declared folder git cannot open is named as failed until a resume can read it", posixModes, () => {
  const f = fixture({ include: ["local/"] });
  writeInto(f.repo, "local/plain", "plain\n");
  writeInto(f.repo, "local/pg/data", "data\n");
  chmodSync(join(f.repo, "local/pg"), 0o000);
  const language = process.env.LC_ALL;
  // git translates its warning, which is all that tells of the folder.
  process.env.LC_ALL = "de_DE.UTF-8";
  try {
    const { code, out } = f.open("one");
    assert.deepEqual([code, out.complete, out.copied.files, out.failed.map((x) => x.path)], [0, false, 1, ["local/pg/"]]);
    assert.match(out.failed[0].reason, /could not open this folder \(Permission denied\)/);
    assert.deepEqual([readRecord(out.path).complete, readRecord(out.path).failed], [false, out.failed]);
  } finally {
    if (language === undefined) delete process.env.LC_ALL;
    else process.env.LC_ALL = language;
    chmodSync(join(f.repo, "local/pg"), 0o755);
  }
  const resumed = main(["create", "--resume", f.at("one")], f.repo).out;
  assert.deepEqual([resumed.complete, resumed.failed, resumed.copied.files], [true, [], 2]);
});

test("a folder git cannot open that no line can want anything in leaves the worktree complete", posixModes, () => {
  const f = fixture({ include: ["/notes/", "!pgdata/"] });
  writeInto(f.repo, ".gitignore", "graphify-out/\npgdata/\n");
  writeInto(f.repo, "pgdata/data", "data\n");
  chmodSync(join(f.repo, "pgdata"), 0o000);
  try {
    const { code, out } = f.open("one");
    assert.deepEqual([code, out.complete, out.failed, out.copied.files], [0, true, [], 1]);
  } finally {
    chmodSync(join(f.repo, "pgdata"), 0o755);
  }
});

test("a worktree whose post-checkout hook fails is recorded, so a resume can fill it", posixModes, () => {
  const f = fixture();
  const hook = join(f.repo, ".git/hooks/post-checkout");
  writeFileSync(hook, "#!/bin/sh\nexit 1\n");
  chmodSync(hook, 0o755);
  assert.match(f.open("one").out.reason, /create --resume/);
  assert.equal(main(["create", "--resume", f.at("one")], f.repo).out.complete, true);
});

test("a resume refuses a folder inside a worktree", () => {
  const f = fixture();
  const { out } = f.open("one");
  assert.match(main(["create", "--resume", join(out.path, "src")], f.repo).out.reason, /was not opened from/);
  assert.equal(existsSync(join(out.path, "src", "notes")), false);
});

test("a bare repo among the worktrees is not reported as unreadable", () => {
  const f = fixture();
  const only = join(f.home, "only");
  sh("git", ["worktree", "add", "-q", "--detach", only, "dev"], { cwd: join(f.home, "remote.git") });
  writeInto(only, ".worktreeinclude", "notes/\n");
  writeInto(only, ".claude/devcycle-worktree.json", JSON.stringify({ base: "dev", location: "../wt" }));
  const { out } = main(["create", "--name", "next", "--branch", "feat/next", "--item", "x", "--paths", "src"], only);
  assert.deepEqual([out.ok, out.unread], [true, []]);
});

test("a copy cut short is never reported complete, and a resume records what had arrived", () => {
  const f = fixture();
  const { out } = f.open("one");
  const whole = readRecord(out.path);
  // The state a killed run leaves: the opening record, and one of the files that arrived written only in part.
  writeRecord(out.path, { ...whole, complete: false, copied: [] });
  writeFileSync(join(out.path, "graphify-out/graph.json"), "gra");
  const resumed = main(["create", "--resume", out.path], f.repo).out;
  assert.deepEqual([resumed.complete, resumed.failed.map((x) => x.path)], [false, ["graphify-out/graph.json"]]);
  assert.equal(readFileSync(join(out.path, "graphify-out/graph.json"), "utf8"), "gra");
  assert.deepEqual(readRecord(out.path).copied, whole.copied.filter((c) => c.path !== "graphify-out/graph.json"));
  rmSync(join(out.path, "graphify-out/graph.json"));
  const again = main(["create", "--resume", out.path], f.repo).out;
  assert.deepEqual([again.complete, again.failed, again.copied.files], [true, [], 3]);
});

test("a rerun names the resume only for an unfinished worktree opened from this checkout", () => {
  const f = fixture();
  const { out } = f.open("one");
  const record = readRecord(out.path);
  const refusal = (change) => {
    writeRecord(out.path, { ...record, ...change });
    return f.open("one").out.reason;
  };
  // The state a killed run leaves: the opening record, on the branch it made.
  assert.equal(refusal({ complete: false, copied: [] }), `${out.path} exists already and is not complete: run \`create --resume ${out.path}\``);
  assert.equal(refusal({}), `${out.path} exists already`);
  assert.equal(refusal({ complete: false, source: join(f.home, "other") }), `${out.path} exists already`);
});

test("a request for another branch is not sent into the unfinished worktree that has its folder name", () => {
  const f = fixture({ include: [".env"] });
  writeInto(f.repo, ".env", "secret\n");
  // A declined credential leaves the record not complete for good.
  assert.equal(f.open("one").out.complete, false);
  const { code, out } = main(["create", "--name", "one", "--branch", "feat/other", "--item", "a different item"], f.repo);
  assert.deepEqual([code, out.reason], [1, `${f.at("one")} exists already`]);
  assert.match(f.open("one").out.reason, /create --resume/);
});

test("a registered worktree whose folder is gone refuses the new one without leaving a branch", () => {
  const f = fixture();
  git(f.repo, "worktree", "add", "-q", "--detach", f.at("one"));
  rmSync(f.at("one"), { recursive: true });
  assert.match(f.open("one").out.reason, /git could not create the worktree/);
  assert.equal(git(f.repo, "branch", "--list", "feat/one"), "");
  git(f.repo, "worktree", "prune");
  assert.equal(f.open("one").code, 0);
});

test("a checkout that fails leaves no branch and no folder, so the same request works once repaired", () => {
  const f = fixture();
  teammatePushes(f, ".gitattributes", "*.mjs filter=broken\n");
  git(f.repo, "config", "filter.broken.smudge", "false");
  git(f.repo, "config", "filter.broken.required", "true");
  assert.match(f.open("one").out.reason, /git could not create the worktree/);
  assert.deepEqual([git(f.repo, "branch", "--list", "feat/one"), existsSync(f.at("one"))], ["", false]);
  git(f.repo, "config", "--remove-section", "filter.broken");
  const { code, out } = f.open("one");
  assert.equal(code, 0, out.reason);
  assert.equal(git(out.path, "branch", "--show-current"), "feat/one");
});

test("one file that cannot be copied is named, and the worktree stands as not complete", () => {
  const f = fixture();
  // The base has a file where the declared files need a folder.
  teammatePushes(f, "notes", "a file\n");
  const { code, out } = f.open("one");
  assert.deepEqual([code, out.complete, out.failed.map((x) => x.path), out.copied.files], [0, false, ["notes/my plan.md"], 2]);
  assert.equal(readRecord(out.path).complete, false);
});

test("a checkout inside a declared folder is named as skipped", () => {
  const f = fixture();
  git(f.repo, "worktree", "add", "-q", "--detach", join(f.repo, "graphify-out/wt"));
  const { out } = f.open("one");
  assert.deepEqual(out.skipped, [{ path: "graphify-out/wt/", reason: "it is a checkout of its own" }]);
  assert.equal(existsSync(join(out.path, "graphify-out/wt")), false);
});
