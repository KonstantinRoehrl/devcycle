import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { GIT_IDENT, commitAll, gitInit, writeInto } from "./helpers.mjs";
import { fixture } from "./close-worktrees-fixture.mjs";
import { forgetWorktree } from "../../src/worktree/worktree-close.mjs";

const ALLOW_FILE = ["-c", "protocol.file.allow=always"];
const commit = (f, dir, message, ...more) => f.git(dir, ...GIT_IDENT, "commit", "-q", "-m", message, ...more);
const emptyCommit = (f, dir, message) => commit(f, dir, message, "--allow-empty");
const merged = (f, name) => ({ [`feat/${name}`]: [{ number: 7, state: "MERGED", headRefOid: f.git(f.at(name), "rev-parse", "HEAD"), baseRefName: "dev" }] });

// A clone of the fixture's remote under the worktree's ignored notes/, as a scratch checkout would lie there.
function clone(f, worktree, path = "notes/tool") {
  const at = join(worktree, path);
  f.git(worktree, "clone", "-q", "-b", "dev", join(f.home, "remote.git"), at);
  return at;
}

// A submodule `lib` on dev that ignores its .env; `initialise` checks it out in a worktree.
function withSubmodule(f) {
  const remote = join(f.home, "lib.git");
  const seed = join(f.home, "seed");
  mkdirSync(remote);
  gitInit(remote, ["--bare"]);
  writeInto(seed, ".gitignore", ".env\nnode_modules/\n");
  writeInto(seed, "s.txt", "s\n");
  gitInit(seed, ["-b", "main"]);
  commitAll(seed, "seed");
  f.git(seed, "push", "-q", remote, "main");
  f.git(remote, "symbolic-ref", "HEAD", "refs/heads/main");
  f.git(f.repo, ...ALLOW_FILE, "submodule", "add", "-q", remote, "lib");
  commit(f, f.repo, "lib");
  f.git(f.repo, "push", "-q", "origin", "dev");
  return (worktree) => {
    f.git(worktree, ...ALLOW_FILE, "submodule", "update", "-q", "--init");
    return join(worktree, "lib");
  };
}

// One of each thing a checkout can lose.
function fill(f, dir, tracked) {
  emptyCommit(f, dir, "only here");
  f.git(dir, "checkout", "-q", "--detach");
  emptyCommit(f, dir, "only in the reflog");
  f.git(dir, "checkout", "-q", "-");
  writeInto(dir, tracked, "set aside\n");
  f.git(dir, ...GIT_IDENT, "stash", "push", "-q", "-m", "kept aside");
  writeInto(dir, tracked, "edited\n");
  writeInto(dir, "first.txt", "1");
  writeInto(dir, "second.txt", "2");
}

test("everything a nested checkout or submodule would lose is named, not only the first problem", async () => {
  const f = fixture();
  const initialise = withSubmodule(f);
  const d = f.ready("a");
  fill(f, initialise(d), "s.txt");
  fill(f, clone(f, d), "base.txt");
  const w = await f.one("a");
  const losses = w.losses.join("\n");
  for (const [path, tracked] of [["lib", "s.txt"], ["notes/tool", "base.txt"]]) {
    for (const what of [tracked, "first.txt", "second.txt", "only here", "only in the reflog", "kept aside"]) {
      assert.ok(w.losses.some((line) => line.includes(` ${path}: `) && line.includes(what)), `${path} does not name ${what}:\n${losses}`);
    }
  }
});

test("a further change in an already dirty nested checkout changes the fingerprint and stops the removal", async () => {
  const f = fixture();
  const d = f.ready("a");
  const tool = clone(f, d);
  writeInto(tool, "new.txt", "1");
  const first = (await f.one("a")).fingerprint;
  writeInto(tool, "new.txt", "22");
  const second = (await f.one("a")).fingerprint;
  assert.notEqual(second, first, "the untracked file grew");
  emptyCommit(f, tool, "one");
  const third = (await f.one("a")).fingerprint;
  assert.notEqual(third, second, "a first commit");
  emptyCommit(f, tool, "two");
  assert.notEqual((await f.one("a")).fingerprint, third, "a second commit");
  await assert.rejects(f.close("a", { confirmed: true }, { beforeRemoval: () => emptyCommit(f, tool, "late") }), /changed/);
  assert.ok(existsSync(d));
});

test("files git ignores in a submodule or a nested checkout are saved, credentials among them asked about", async () => {
  const f = fixture();
  const initialise = withSubmodule(f);
  const d = f.ready("a");
  writeInto(initialise(d), ".env", "SUB=1");
  writeInto(d, "lib/node_modules/x.js", "installed");
  const tool = clone(f, d);
  writeInto(tool, ".git/info/exclude", "local.env\ndeeper/\n");
  writeInto(tool, "local.env", "TOOL=1");
  const inner = clone(f, tool, "deeper/inner");
  writeInto(inner, ".git/info/exclude", "plan.md\n");
  writeInto(inner, "plan.md", "inner");
  await assert.rejects(f.close("a", { confirmed: true }), (error) => {
    assert.match(error.message, /credentials.*lib\/\.env/);
    assert.match(error.message, /notes\/tool\/local\.env/);
    return true;
  });
  const done = await f.close("a", { confirmed: true, credentials: "save", credentialsShown: ["lib/.env", "notes/tool/local.env"] });
  const listed = spawnSync("tar", ["-t", "-z", "-f", "-"], { input: readFileSync(done.saved.archive), encoding: "utf8" });
  assert.deepEqual(listed.stdout.split(/\r?\n/).filter(Boolean).map((name) => name.replace(/^\.\//, "")).sort(),
    ["lib/.env", "notes/tool/deeper/inner/plan.md", "notes/tool/local.env"]);
});

// A repository found in a worktree whose config runs a command for the file monitor and for both kinds of filter.
function booby(f, dir, tracked, marker) {
  const note = (what) => `echo ${what} >> '${marker.replaceAll("\\", "/")}'`;
  const gitDir = f.git(dir, "rev-parse", "--absolute-git-dir");
  const [cleaned, processed] = tracked;
  writeInto(gitDir, "info/attributes", `${cleaned} filter=one\n${processed} filter=two\n`);
  f.git(dir, "config", "filter.one.clean", `${note("clean")}; cat`);
  f.git(dir, "config", "filter.one.required", "true");
  f.git(dir, "config", "filter.two.process", `${note("process")}; false`);
  f.git(dir, "config", "core.fsmonitor", `${note("fsmonitor")}; false`);
  // A new time with the same content makes git read the file again, through its filter.
  return () => {
    rmSync(marker, { force: true });
    for (const file of tracked) utimesSync(join(dir, file), new Date("2020-01-01"), new Date("2020-01-01"));
  };
}

test("a scan runs no command that a repository inside a worktree names", async () => {
  const f = fixture();
  const initialise = withSubmodule(f);
  const d = f.ready("a");
  const found = { submodule: [initialise(d), ["s.txt", ".gitignore"]], clone: [clone(f, d), ["base.txt", ".gitignore"]] };
  for (const [name, [dir, tracked]] of Object.entries(found)) {
    const marker = join(f.home, `${name}-ran`);
    const arm = booby(f, dir, tracked, marker);
    arm();
    spawnSync("git", ["-C", dir, "status", "--porcelain"]);
    assert.ok(existsSync(marker), `${name}: the fixture's commands do not run at all`);
    arm();
    await f.scan();
    assert.equal(existsSync(marker) ? readFileSync(marker, "utf8") : "", "", name);
  }
});

test("a scan fetches nothing that a nested checkout's config asks for", async () => {
  const f = fixture();
  const d = f.ready("a");
  const tool = clone(f, d);
  const marker = join(f.home, "fetch-ran");
  writeInto(tool, "staged.txt", "s");
  f.git(tool, "add", "staged.txt");
  const tree = f.git(tool, "rev-parse", "HEAD^{tree}");
  // A clone from a folder holds the remote's objects loose or packed; unpacked, one of them can be taken away.
  const packs = join(tool, ".git", "objects", "pack");
  for (const name of existsSync(packs) ? readdirSync(packs).filter((n) => n.endsWith(".pack")) : []) {
    const pack = readFileSync(join(packs, name));
    for (const file of readdirSync(packs)) rmSync(join(packs, file), { force: true });
    assert.equal(spawnSync("git", ["-C", tool, "unpack-objects", "-q"], { input: pack }).status, 0);
  }
  const object = join(tool, ".git", "objects", tree.slice(0, 2), tree.slice(2));
  chmodSync(object, 0o644);
  rmSync(object);
  for (const [key, value] of [["core.repositoryformatversion", "1"], ["extensions.partialClone", "origin"], ["remote.origin.promisor", "true"],
    ["remote.origin.uploadpack", `echo fetch >> '${marker.replaceAll("\\", "/")}'; false`]]) f.git(tool, "config", key, value);
  spawnSync("git", ["-C", tool, "status", "--porcelain"]);
  assert.ok(existsSync(marker), "the fixture's command does not run at all");
  rmSync(marker);
  const w = await f.one("a");
  assert.equal(existsSync(marker), false);
  assert.match(w.losses.join("\n"), /notes\/tool: .*cannot be read/);
});

test("a scan verifies no signature with a program that a nested checkout names", { skip: process.platform === "win32" && "POSIX only: Windows runs no shell script as a program" }, async () => {
  const f = fixture();
  const d = f.ready("a");
  const tool = clone(f, d);
  const marker = join(f.home, "gpg-ran");
  const program = writeInto(f.home, "gpg.sh", `#!/bin/sh\necho gpg >> '${marker}'\nexit 1\n`);
  chmodSync(program, 0o755);
  const [tree, parent] = [f.git(tool, "rev-parse", "HEAD^{tree}"), f.git(tool, "rev-parse", "HEAD")];
  const signed = join(f.home, "signed");
  writeFileSync(signed, `tree ${tree}\nparent ${parent}\nauthor t <t@t> 1 +0000\ncommitter t <t@t> 1 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n\nsigned\n`);
  f.git(tool, "update-ref", "HEAD", f.git(tool, "hash-object", "-t", "commit", "-w", signed));
  f.git(tool, "config", "gpg.program", program);
  f.git(tool, "config", "log.showSignature", "true");
  f.git(tool, "log", "-1");
  assert.ok(existsSync(marker), "the fixture's program does not run at all");
  rmSync(marker);
  const w = await f.one("a");
  assert.equal(existsSync(marker), false);
  assert.match(w.losses.join("\n"), /"signed"/);
});

test("a tracked folder that became a file fails neither the board nor the close", async () => {
  const f = fixture();
  writeInto(f.repo, "data/k.txt", "k");
  commitAll(f.repo, "data");
  f.git(f.repo, "push", "-q", "origin", "dev");
  const d = f.ready("a");
  f.add("b");
  rmSync(join(d, "data"), { recursive: true });
  writeInto(d, "data", "now a file");
  const { worktrees } = await f.scan();
  const row = worktrees.find((w) => w.name === "a");
  assert.equal(row.verdict, "not-ready");
  assert.match(row.losses.join("\n"), /data\/k\.txt/);
  assert.equal(row.only.error, undefined);
  await f.close("a", { confirmed: true });
  assert.equal(existsSync(d), false);
});

test("the pull request and unpushed commits are reasons beside the ones found on disk", async () => {
  const f = fixture();
  f.add("open", { commit: true, push: true });
  f.add("local", { commit: true });
  f.set({ prs: { "feat/open": [{ number: 9, state: "OPEN", headRefOid: f.git(f.at("open"), "rev-parse", "HEAD"), baseRefName: "dev" }] } });
  for (const name of ["open", "local"]) writeInto(f.at(name), "new.txt", "n");
  const open = (await f.one("open")).reasons.join("; ");
  assert.match(open, /1 untracked file.*#9 is open/);
  const local = (await f.one("local")).reasons.join("; ");
  assert.match(local, /1 untracked file.*no pull request; 1 commit is on no remote/);
  f.set({ prs: { "feat/local": [{ number: 11, state: "OPEN", headRefOid: "0000000", baseRefName: "dev" }] } });
  assert.match((await f.one("local")).reasons.join("; "), /#11 is open.*1 commit is on no remote/);
  f.add("fresh");
  writeInto(f.at("fresh"), "new.txt", "n");
  assert.deepEqual((await f.one("fresh")).reasons, ["1 untracked file"]);
});

const strandedIn = (row) => (row.stranded ?? []).map((c) => c.subject).sort();
// A commit that is made and taken back again: only reflogs hold it afterwards.
const takenBack = (f, dir, message) => {
  emptyCommit(f, dir, message);
  const hash = f.git(dir, "rev-parse", "--short", "HEAD");
  f.git(dir, "reset", "-q", "--hard", "HEAD~1");
  return hash;
};

test("a commit only a reflog holds, deleted by the removal, is named and leaves the worktree ready", async () => {
  const f = fixture();
  const amended = f.add("amended", { commit: true });
  commit(f, amended, "amended again", "--allow-empty", "--amend");
  f.git(amended, "push", "-q", "origin", "feat/amended");
  f.set({ prs: merged(f, "amended") });
  const first = await f.one("amended");
  assert.deepEqual([first.verdict, strandedIn(first)], ["ready", ["amended"]]);

  const d = f.ready("a");
  const hash = takenBack(f, d, "taken back");
  const row = await f.one("a");
  assert.deepEqual([row.verdict, row.stranded], ["ready", [{ commit: hash, subject: "taken back" }]]);
  assert.match(row.losses.join("\n"), /^commit \w+ "taken back", held only by a reflog or ref that the removal deletes$/m);
  const done = await f.close("a");
  assert.equal(existsSync(d), false);
  assert.equal(done.branch.deleted, true);
  assert.deepEqual(done.stranded, [{ commit: hash, subject: "taken back" }]);
});

test("the reflog of the branch the removal deletes holds nothing back, one of a branch that stays does", async () => {
  const f = fixture();
  // Committed to and reset while no worktree had the branch: only the branch's reflog ever held it.
  f.git(f.repo, "branch", "--no-track", "feat/early", "origin/dev");
  const early = f.git(f.repo, ...GIT_IDENT, "commit-tree", "-p", "origin/dev", "-m", "before the worktree", "origin/dev^{tree}");
  f.git(f.repo, "update-ref", "refs/heads/feat/early", early);
  f.git(f.repo, "update-ref", "refs/heads/feat/early", "origin/dev");
  f.git(f.repo, "worktree", "add", "-q", f.at("early"), "feat/early");
  writeInto(f.at("early"), "early.txt", "x");
  f.git(f.at("early"), "add", "-A");
  commit(f, f.at("early"), "early");
  f.git(f.at("early"), "push", "-q", "origin", "feat/early");
  // Amended after it was pushed: the remote-tracking reflog outlives the removal and holds the old commit.
  const forced = f.add("forced", { commit: true, push: true });
  commit(f, forced, "forced again", "--allow-empty", "--amend");
  f.git(forced, "push", "-q", "-f", "origin", "feat/forced");
  f.set({ prs: { ...merged(f, "early"), ...merged(f, "forced") } });
  assert.deepEqual(strandedIn(await f.one("early")), ["before the worktree"]);
  assert.deepEqual(strandedIn(await f.one("forced")), []);
  // Without a merged pull request the branch stays, and its reflog with it.
  const kept = f.add("kept", { commit: true, push: true });
  takenBack(f, kept, "still in the branch's reflog");
  assert.deepEqual(strandedIn(await f.one("kept")), []);
});

test("the copies an aborted rebase leaves behind are named and leave a merged worktree ready", async () => {
  const f = fixture();
  const d = f.add("r");
  for (const [file, text] of [["one.txt", "one"], ["base.txt", "mine"]]) {
    writeInto(d, file, text);
    f.git(d, "add", "-A");
    commit(f, d, text);
  }
  f.git(d, "push", "-q", "origin", "feat/r");
  writeInto(f.repo, "base.txt", "theirs");
  commitAll(f.repo, "theirs");
  f.set({ prs: merged(f, "r") });
  assert.equal(spawnSync("git", ["-C", d, ...GIT_IDENT, "rebase", "dev"]).status, 1);
  f.git(d, "rebase", "--abort");
  const row = await f.one("r");
  assert.deepEqual([row.verdict, strandedIn(row)], ["ready", ["one"]]);
});

test("a commit only a reflog inside a nested checkout or submodule holds is named, and a nested one stays ready", async () => {
  const f = fixture();
  const initialise = withSubmodule(f);
  const d = f.ready("a");
  const tool = clone(f, d);
  takenBack(f, tool, "reset in the clone");
  f.git(tool, "branch", "gone");
  f.git(tool, "checkout", "-q", "gone");
  takenBack(f, tool, "reset on another branch");
  f.git(tool, "checkout", "-q", "dev");
  f.git(tool, "branch", "-q", "-D", "gone");
  takenBack(f, initialise(d), "reset in the submodule");
  const row = await f.one("a");
  assert.deepEqual(strandedIn(row),
    ["reset in the clone (in checkout notes/tool)", "reset in the submodule (in submodule lib)", "reset on another branch (in checkout notes/tool)"]);
  assert.match(row.losses.join("\n"), /^checkout notes\/tool: commit \w+ "reset in the clone", held only by its reflog$/m);
  assert.deepEqual(row.reasons.filter((reason) => reason.startsWith("notes/tool")), []);

  const other = fixture();
  const clean = other.ready("a");
  const scratch = clone(other, clean);
  takenBack(other, scratch, "reset in the clone");
  // An older stash is held by the stash's reflog alone; it is named as a stash and not as commits beside it.
  for (const message of ["older", "newer"]) {
    writeInto(scratch, "base.txt", message);
    writeInto(scratch, "extra.txt", message);
    other.git(scratch, ...GIT_IDENT, "stash", "push", "-q", "-u", "-m", message);
  }
  const ready = await other.one("a");
  assert.deepEqual(strandedIn(ready), ["reset in the clone (in checkout notes/tool)"]);
  assert.deepEqual([ready.verdict, ready.reasons.at(-1)], ["not-ready", "notes/tool is a git checkout with work of its own: it has a stash"]);
});

test("a submodule repository left behind inside a nested checkout has its commits named too", async () => {
  const f = fixture();
  const initialise = withSubmodule(f);
  const d = f.ready("a");
  const tool = clone(f, d);
  takenBack(f, initialise(tool), "reset and then taken out");
  f.git(tool, "submodule", "deinit", "-q", "-f", "lib");
  const row = await f.one("a");
  assert.deepEqual(strandedIn(row), ["reset and then taken out (in submodule notes/tool/lib)"]);
  assert.match(row.losses.join("\n"), /^submodule notes\/tool\/lib: commit \w+ "reset and then taken out", held only by its reflog$/m);
});

test("a commit only a ref of the worktree itself holds is named", async () => {
  const f = fixture();
  const d = f.ready("a");
  emptyCommit(f, d, "kept by an own ref");
  f.git(d, "update-ref", "refs/worktree/keep", "HEAD");
  f.git(d, "reset", "-q", "--hard", "HEAD~1");
  f.git(d, "reflog", "expire", "--expire=now", "--all");
  const row = await f.one("a");
  assert.deepEqual([row.verdict, strandedIn(row)], ["ready", ["kept by an own ref"]]);
});

test("a commit only the worktree's reflog holds is named, also one made after the save", async () => {
  const f = fixture();
  const detour = (dir) => {
    f.git(dir, "checkout", "-q", "--detach");
    emptyCommit(f, dir, "only in the reflog");
    f.git(dir, "checkout", "-q", "-");
  };
  const late = f.ready("late");
  await assert.rejects(f.close("late", {}, { beforeRemoval: () => detour(late) }), /changed/);
  assert.ok(existsSync(late));
  detour(f.ready("a"));
  const w = await f.one("a");
  assert.equal(w.verdict, "ready");
  assert.deepEqual(strandedIn(w), ["only in the reflog"]);
});

test("a submodule that was removed leaves its repository behind: it needs the second yes, names its commits and closes", async () => {
  const f = fixture();
  const initialise = withSubmodule(f);
  const removed = (name, act = () => {}) => {
    const d = f.add(name);
    act(initialise(d), d);
    f.git(d, "rm", "-q", "-f", "lib");
    commit(f, d, "without lib");
    f.git(d, "push", "-q", "origin", `feat/${name}`);
    return d;
  };
  const held = removed("held", (lib) => {
    emptyCommit(f, lib, "only in the submodule");
    takenBack(f, lib, "reset in the submodule");
  });
  const clean = removed("clean");
  f.set({ prs: { ...merged(f, "held"), ...merged(f, "clean") } });
  const row = await f.one("held");
  assert.deepEqual([row.verdict, row.needsForce], ["not-ready", true]);
  assert.match(row.losses.join("\n"), /^submodule lib: commit \w+ "only in the submodule", on no remote$/m);
  assert.match(row.losses.join("\n"), /^submodule lib: commit \w+ "reset in the submodule", held only by its reflog$/m);
  assert.deepEqual(strandedIn(row), ["reset in the submodule (in submodule lib)"]);
  await assert.rejects(f.close("held"), /second yes/);
  await f.close("held", { confirmed: true });
  assert.equal(existsSync(held), false);
  const empty = await f.one("clean");
  assert.deepEqual([empty.verdict, empty.needsForce, empty.reasons], ["not-ready", true, ["its git folder still keeps submodule repositories"]]);
  await f.close("clean", { confirmed: true });
  assert.equal(existsSync(clean), false);
});

// A worktree with the submodule checked out whose folder is then removed by hand; `act` works in it first.
function gone(f, initialise, name, act = () => {}) {
  const path = f.add(name);
  act(initialise(path), path);
  rmSync(path, { recursive: true, force: true });
  return path;
}

// Upstream replaces the last commit of `branch`: a clone holds the one from before in its reflogs alone.
const rewrite = (f, writer, remote, branch, message) => {
  commit(f, writer, message, "--allow-empty", "--amend");
  f.git(writer, "push", "-q", "-f", remote, `HEAD:${branch}`);
};
// A second clone of the fixture's remote, from which `topic` is pushed.
function topicWriter(f) {
  const writer = join(f.home, "writer");
  f.git(f.home, "clone", "-q", "-b", "dev", join(f.home, "remote.git"), writer);
  emptyCommit(f, writer, "theirs, as cloned");
  f.git(writer, "push", "-q", "origin", "HEAD:topic");
  return writer;
}

test("commits a nested checkout or submodule only ever fetched are not named, one dropped before pushing is", async () => {
  const f = fixture();
  const initialise = withSubmodule(f);
  const writer = topicWriter(f);
  // A commit behind the one the worktree names, for upstream to replace while every clone still gets that one.
  emptyCommit(f, join(f.home, "seed"), "theirs, on top");
  f.git(join(f.home, "seed"), "push", "-q", join(f.home, "lib.git"), "HEAD:main");
  // The submodule's `main` follows upstream through two rewrites, then returns to the commit the worktree names.
  const followLib = (lib, d) => {
    for (const message of ["theirs, in the submodule", "theirs, in the submodule again"]) {
      rewrite(f, join(f.home, "seed"), join(f.home, "lib.git"), "main", message);
      f.git(lib, "fetch", "-q");
      f.git(lib, "checkout", "-q", "-B", "main", "origin/main");
    }
    f.git(d, "submodule", "update", "-q");
  };
  const followed = gone(f, initialise, "followed", followLib);
  const dropped = gone(f, initialise, "dropped", (lib, d) => {
    followLib(lib, d);
    takenBack(f, lib, "mine, in a gone submodule");
  });

  const d = f.ready("a");
  const tool = clone(f, d);
  f.git(tool, "checkout", "-q", "topic");
  followLib(initialise(d), d);
  // The first of these is what the clone was made with: no reflog names it but as what a fetch moved away from.
  for (const message of ["theirs, fetched later", "theirs, as it is now"]) {
    rewrite(f, writer, "origin", "topic", message);
    f.git(tool, "fetch", "-q");
    f.git(tool, "reset", "-q", "--hard", "origin/topic");
  }
  const clean = await f.one("a");
  assert.deepEqual(strandedIn(clean), []);
  const board = await f.scan();
  const heldBy = (path) => board.gone.find((g) => resolve(g.path) === path).stranded.map((c) => c.subject);
  assert.deepEqual(heldBy(followed), []);
  assert.deepEqual(heldBy(dropped), ["mine, in a gone submodule (in submodule lib)"]);
  assert.deepEqual((await forgetWorktree({ cwd: f.repo, path: followed })).stranded, []);
  await assert.rejects(forgetWorktree({ cwd: f.repo, path: dropped }), /mine, in a gone submodule.*second yes/);

  takenBack(f, tool, "mine, in the clone");
  takenBack(f, join(d, "lib"), "mine, in the submodule");
  assert.deepEqual(strandedIn(await f.one("a")), ["mine, in the clone (in checkout notes/tool)", "mine, in the submodule (in submodule lib)"]);
});

test("a fetched commit that a remote-tracking reflog of the main repository keeps is not named for a worktree", async () => {
  const f = fixture();
  const writer = topicWriter(f);
  // As a clone leaves it: the remote-tracking branch has no reflog entry for the commit it starts at.
  f.git(f.repo, "-c", "core.logAllRefUpdates=false", "fetch", "-q");
  const follow = (name, act = () => {}) => {
    const d = f.add(name);
    f.git(d, "checkout", "-q", "--detach", "origin/topic");
    act(d);
    f.git(d, "checkout", "-q", "-");
    return d;
  };
  const here = follow("here", (d) => takenBack(f, d, "mine"));
  const followed = follow("followed");
  rmSync(followed, { recursive: true, force: true });
  rewrite(f, writer, "origin", "topic", "theirs, as it is now");
  f.git(f.repo, "fetch", "-q");
  f.set({ prs: merged(f, "here") });

  assert.deepEqual(strandedIn(await f.one("here")), ["mine"]);
  assert.ok(existsSync(here));
  assert.deepEqual((await forgetWorktree({ cwd: f.repo, path: followed })).stranded, []);
});

test("a record whose folder is gone names what only its git folder holds, and clearing it needs the second yes", async () => {
  const f = fixture();
  const initialise = withSubmodule(f);
  const clean = gone(f, initialise, "clean");
  const own = gone(f, initialise, "own", (lib, d) => {
    f.git(d, "checkout", "-q", "--detach");
    emptyCommit(f, d, "record reflog");
    f.git(d, "checkout", "-q", "-");
    f.git(d, "checkout", "-q", "--detach");
    emptyCommit(f, d, "record ref");
    f.git(d, "update-ref", "refs/worktree/keep", "HEAD");
    f.git(d, "checkout", "-q", "-");
  });
  const sub = gone(f, initialise, "sub", (lib) => {
    emptyCommit(f, lib, "submodule commit");
    writeInto(lib, "s.txt", "set aside\n");
    f.git(lib, ...GIT_IDENT, "stash", "push", "-q", "-m", "submodule stash");
    f.git(lib, ...ALLOW_FILE, "submodule", "add", "-q", join(f.home, "lib.git"), "deep/inner");
    emptyCommit(f, join(lib, "deep/inner"), "inner commit");
  });
  const broken = gone(f, initialise, "broken", (lib) => emptyCommit(f, lib, "unreachable"));
  writeInto(join(f.repo, ".git", "worktrees", "broken", "modules", "lib"), "HEAD", "no ref\n");

  const board = await f.scan();
  // git prints forward slashes on Windows too, so a path it named is resolved before it is compared.
  const row = (path) => board.gone.find((g) => resolve(g.path) === path);
  const held = (path) => row(path).stranded.map((c) => c.subject).sort();
  assert.deepEqual(held(clean), []);
  assert.deepEqual(held(own), ["record ref", "record reflog"]);
  const subjects = held(sub).join("\n");
  for (const what of [/^submodule commit \(in submodule lib\)$/m, /submodule stash \(in submodule lib\)$/m, /^inner commit \(in submodule lib\/deep\/inner\)$/m]) assert.match(subjects, what);
  assert.deepEqual(row(broken).stranded, [{ commit: "submodule lib", subject: "cannot be read" }]);
  await assert.rejects(forgetWorktree({ cwd: f.repo, path: sub }), /submodule commit.*second yes/);
  const done = await forgetWorktree({ cwd: f.repo, path: clean });
  assert.deepEqual([resolve(done.forgotten), done.stranded], [clean, []]);
});
