import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, renameSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { GIT_IDENT, commitAll, gitInit, makeFakeBin, sh, writeInto } from "./helpers.mjs";
import { checkpoint, fixture, session } from "./close-worktrees-fixture.mjs";
import { scanWorktrees } from "../../src/worktree/worktree-scan.mjs";
import { acquireDriveLock } from "../../src/execute/drive-lock.mjs";

const merged = (f, name, over = {}) => ({ [`feat/${name}`]: [{ number: 7, state: "MERGED", headRefOid: f.git(f.at(name), "rev-parse", "HEAD"), baseRefName: "dev", ...over }] });
const why = (w) => w.reasons.join("; ");

test("a squash-merged branch is ready, also after its remote branch was deleted", async () => {
  const f = fixture();
  f.add("a", { commit: true, push: true });
  f.set({ prs: merged(f, "a") });
  f.git(f.repo, "push", "-q", "origin", "--delete", "feat/a");
  const w = await f.one("a");
  assert.equal(w.verdict, "ready");
  assert.match(why(w), /#7 .*dev/);
  assert.deepEqual(w.losses, []);
  assert.ok(w.bytes > 0);
});

test("an open pull request, commits after the merge and no pull request are not ready, each with its reason", async () => {
  const f = fixture();
  for (const n of ["open", "past", "none", "pushed"]) f.add(n, { commit: true, push: n !== "none" });
  const prs = { ...merged(f, "open", { state: "OPEN" }), ...merged(f, "past") };
  writeInto(f.at("past"), "later.txt", "x");
  f.git(f.at("past"), "add", "-A");
  f.git(f.at("past"), ...GIT_IDENT, "commit", "-qm", "later");
  f.set({ prs });
  const [open, past, none, pushed] = [await f.one("open"), await f.one("past"), await f.one("none"), await f.one("pushed")];
  for (const w of [open, past, none, pushed]) assert.equal(w.verdict, "not-ready", w.name);
  assert.match(why(open), /#7 is open/);
  assert.match(why(past), /1 commit after #7/);
  assert.match(why(none), /no pull request.*1 .*no remote/);
  assert.equal(none.losses.length, 1);
  assert.match(pushed.reasons.join(), /no pull request/);
  assert.deepEqual(pushed.losses, []);
});

test("without an answer from gh nothing with commits is ready, and a fresh worktree still reads not started", async () => {
  const f = fixture({ gh: false });
  f.add("done", { commit: true, push: true });
  f.add("fresh");
  assert.match(why(await f.one("done")), /pull request .*not known/);
  assert.equal((await f.one("done")).verdict, "not-ready");
  assert.equal((await f.one("fresh")).verdict, "not-started");
});

test("a commit that reached the base by a plain merge is no fresh worktree", async () => {
  const f = fixture();
  f.add("m", { commit: true });
  f.git(f.at("m"), "push", "-q", "origin", "HEAD:dev");
  f.git(f.repo, "fetch", "-q");
  const w = await f.one("m");
  assert.equal(w.verdict, "not-ready");
  assert.match(why(w), /no merged pull request/);
});

test("a branch merged by a merge commit at its pull request's head is ready", async () => {
  const f = fixture();
  f.add("m", { commit: true, push: true });
  f.set({ prs: merged(f, "m") });
  f.git(f.repo, ...GIT_IDENT, "merge", "-q", "--no-ff", "-m", "merge feat/m", "feat/m");
  f.git(f.repo, "push", "-q", "origin", "dev");
  const w = await f.one("m");
  assert.deepEqual([w.verdict, w.losses], ["ready", []]);
  assert.match(why(w), /#7 was merged into dev/);
});

test("work on disk outranks a merged pull request", async () => {
  const f = fixture();
  const clone = (d) => { const n = join(d, "notes", "scratch"); f.git(d, "clone", "-q", "-b", "dev", join(f.home, "remote.git"), n); return n; };
  const cases = {
    changed: (d) => writeInto(d, "base.txt", "edit"),
    untracked: (d) => { f.git(f.repo, "config", "status.showUntrackedFiles", "no"); writeInto(d, "new.txt", "n"); },
    hidden: (d) => { f.git(d, "update-index", "--skip-worktree", "base.txt"); writeInto(d, "base.txt", "local"); },
    assumed: (d) => { f.git(d, "update-index", "--assume-unchanged", "base.txt"); writeInto(d, "base.txt", "local"); },
    rebase: (d) => mkdirSync(join(f.git(d, "rev-parse", "--absolute-git-dir"), "rebase-merge")),
    nested: (d) => { const n = join(d, "notes", "scratch"); mkdirSync(n, { recursive: true }); gitInit(n); f.git(n, ...GIT_IDENT, "commit", "-q", "--allow-empty", "-m", "only here"); },
    unpushed: (d) => f.git(clone(d), ...GIT_IDENT, "commit", "-q", "--allow-empty", "-m", "only here"),
    stashed: (d) => { const n = clone(d); writeInto(n, "base.txt", "set aside"); f.git(n, ...GIT_IDENT, "stash", "push", "-q"); },
  };
  for (const name of Object.keys(cases)) f.add(name, { commit: true, push: true });
  f.set({ prs: Object.assign({}, ...Object.keys(cases).map((n) => merged(f, n))) });
  for (const [name, act] of Object.entries(cases)) act(f.at(name));
  const expected = { changed: /1 uncommitted/, untracked: /1 untracked/, hidden: /1 uncommitted/, assumed: /1 uncommitted/, rebase: /rebase/, nested: /notes\/scratch.*no remote/, unpushed: /notes\/scratch is a git checkout with work of its own: it has commits on no remote$/, stashed: /notes\/scratch is a git checkout with work of its own: it has a stash$/ };
  for (const [name, reason] of Object.entries(expected)) {
    const w = await f.one(name);
    assert.equal(w.verdict, "not-ready", name);
    assert.match(why(w), reason, name);
    assert.ok(w.losses.length > 0, name);
  }
  assert.deepEqual([(await f.one("changed")).needsForce, (await f.one("nested")).needsForce], [true, false]);
});

test("a file a sparse checkout left out is no edit", async () => {
  const f = fixture();
  f.add("s", { commit: true, push: true });
  f.set({ prs: merged(f, "s") });
  f.git(f.at("s"), "update-index", "--skip-worktree", "base.txt");
  renameSync(join(f.at("s"), "base.txt"), join(f.home, "moved.txt"));
  assert.equal((await f.one("s")).verdict, "ready");
});

test("main, current, locked, in use, driven and holding another worktree are blocked", async () => {
  const f = fixture();
  const names = ["here", "locked", "used", "driven", "outer"];
  for (const n of names) f.add(n, { commit: true, push: true });
  f.git(f.repo, "worktree", "lock", "--reason", "on a stick", f.at("locked"));
  f.git(f.repo, "worktree", "add", "-q", "--detach", join(f.at("outer"), "notes", "inner"));
  const driven = join(f.at("driven"), ".devcycle");
  assert.equal(acquireDriveLock(f.at("driven"), { statePath: join(driven, "state.md"), logPath: join(driven, "drive.log") }).ok, true);
  f.set({ prs: Object.assign({}, ...names.map((n) => merged(f, n))), sessions: [{ cwd: join(f.at("used"), "src"), kind: "interactive", status: "idle" }] });
  const { worktrees } = await f.scan(f.at("here"));
  const by = (n) => worktrees.find((w) => w.name === n);
  for (const n of ["repo", ...names]) assert.equal(by(n)?.verdict, "blocked", n);
  assert.match(why(by("locked")), /on a stick/);
  assert.match(why(by("used")), /session/);
  assert.match(why(by("driven")), /unattended devcycle run/);
});

test("a submodule keeps a merged worktree from reading ready, also after it was taken out again", async () => {
  const f = fixture();
  const lib = join(f.home, "lib");
  writeInto(lib, "s.txt", "s\n");
  gitInit(lib, ["-b", "main"]);
  commitAll(lib, "lib");
  f.git(f.repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "lib");
  f.git(f.repo, ...GIT_IDENT, "commit", "-qm", "add lib");
  f.git(f.repo, "push", "-q", "origin", "dev");
  const d = f.ready("a");
  const seen = async () => {
    const w = await f.one("a");
    return [w.verdict, w.needsForce, w.reasons];
  };
  assert.deepEqual(await seen(), ["not-ready", true, ["it has submodules"]], "never checked out");
  f.git(d, "-c", "protocol.file.allow=always", "submodule", "update", "-q", "--init");
  assert.deepEqual(await seen(), ["not-ready", true, ["it has submodules"]], "checked out and clean");
  f.git(d, "submodule", "deinit", "-q", "-f", "lib");
  const w = await f.one("a");
  assert.match(why(w), /lib is a git checkout with work of its own: it is not checked out, .*keeps a repository/);
  assert.match(w.losses.join("\n"), /^submodule lib: it is not checked out/m);
});

test("a folder whose name only starts like a worktree's is not inside it, and unknown sessions are never ready", async () => {
  const f = fixture();
  f.add("a", { commit: true, push: true });
  f.set({ prs: merged(f, "a"), sessions: [{ cwd: `${f.at("a")}-other`, kind: "interactive", status: "busy" }] });
  assert.equal((await f.one("a")).verdict, "ready");
  const blind = fixture({ claude: false });
  blind.add("a", { commit: true, push: true });
  blind.set({ prs: merged(blind, "a") });
  assert.match(why(await blind.one("a")), /sessions .*not known/);
});

test("a rename, a checkout behind a left-out folder and an unreadable state block the ready verdict", async () => {
  const f = fixture();
  for (const n of ["renamed", "cached", "broken"]) f.add(n, { commit: true, push: true });
  f.set({ prs: Object.assign({}, ...["renamed", "cached", "broken"].map((n) => merged(f, n))) });
  f.git(f.at("renamed"), "mv", "base.txt", "moved.txt");
  const inner = join(f.at("cached"), "build", "tool");
  mkdirSync(inner, { recursive: true });
  gitInit(inner);
  writeInto(inner, "work.txt", "only here");
  writeInto(f.git(f.at("broken"), "rev-parse", "--absolute-git-dir"), "index", "no index");
  assert.match(why(await f.one("renamed")), /1 uncommitted/);
  assert.match(why(await f.one("cached")), /build\/tool .*changed or untracked/);
  const broken = await f.one("broken");
  assert.equal(broken.verdict, "not-ready");
  assert.match(why(broken), /cannot be read/);
});

test("a worktree on an integration branch and a detached one are not ready", async () => {
  const f = fixture();
  f.git(f.repo, "checkout", "-q", "-b", "feat/elsewhere");
  f.git(f.repo, "worktree", "add", "-q", f.at("dev"), "dev");
  f.git(f.repo, "worktree", "add", "-q", "--detach", f.at("loose"));
  assert.match(why(await f.one("dev")), /dev is a branch others build on/);
  assert.match(why(await f.one("loose")), /no branch/);
});

test("a bare repository has no main checkout among its worktrees", async () => {
  const f = fixture();
  const bare = join(f.home, "bare.git");
  sh("git", ["clone", "-q", "--bare", join(f.home, "remote.git"), bare]);
  f.git(bare, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
  f.git(bare, "fetch", "-q");
  f.git(bare, "worktree", "add", "-q", "-b", "feat/one", f.at("one"), "dev");
  f.git(bare, "worktree", "add", "-q", "-b", "feat/two", f.at("two"), "dev");
  const { worktrees } = await f.scan(f.at("one"));
  assert.deepEqual(worktrees.map((w) => [w.name, w.verdict]).sort(), [["one", "blocked"], ["two", "not-started"]]);
  assert.doesNotMatch(why(worktrees.find((w) => w.name === "one")), /main checkout/);
});

test("temporary checkouts are summed up, and a record whose folder is gone names the commits only it holds", async () => {
  const f = fixture();
  f.git(f.repo, "worktree", "add", "-q", "--detach", join(f.home, "tmp", "proof"));
  f.git(f.repo, "worktree", "add", "-q", "--detach", f.at("gone"));
  f.git(f.at("gone"), ...GIT_IDENT, "commit", "-q", "--allow-empty", "-m", "stranded");
  renameSync(f.at("gone"), join(f.home, "elsewhere"));
  const board = await f.scan();
  assert.equal(board.temporary.count, 1);
  assert.equal(board.worktrees.some((w) => w.name === "proof" || w.name === "gone"), false);
  // git prints forward slashes on Windows too, and the folder is gone, so there is no real path to ask for.
  assert.deepEqual(board.gone.map((g) => [resolve(g.path), g.stranded.length]), [[f.at("gone"), 1]]);
});

test("a row says what only that worktree holds and whether learn has read it, and saved archives are counted", async () => {
  const f = fixture();
  f.add("a", { commit: true, push: true });
  f.add("held", { commit: true, push: true });
  f.git(f.repo, "worktree", "lock", f.at("held"));
  f.set({ prs: merged(f, "a") });
  writeInto(f.at("a"), "notes/plan.md", "mine");
  session(f, "a", "s1", "2026-12-28T10:00:00Z");
  writeInto(f.repo, ".devcycle/worktree-archive-2026-12-25-a.tar.gz", "x");
  writeInto(f.repo, ".devcycle/worktree-archive-2026-12-24-b.tar.gz", "yy");
  const board = await f.scan();
  const row = (n) => board.worktrees.find((w) => w.name === n);
  assert.deepEqual([row("a").verdict, row("a").learned.state, row("a").learned.sessions], ["ready", "not known", 1]);
  assert.ok(row("a").only.bytes > 0);
  assert.deepEqual([row("a").only.files, row("a").only.records, row("a").only.unread], [undefined, undefined, undefined]);
  assert.equal(row("held").only, undefined);
  assert.deepEqual([board.archives.count, board.archives.bytes, board.archives.offered], [2, 3, []]);
});

test("the item is what open-worktree recorded, else the cycle's request, and the fingerprint follows the files", async () => {
  const f = fixture();
  f.add("a");
  writeInto(f.at("a"), ".devcycle/state.md", "# devcycle state\n- stage: execution\n- request: #12: make it blue\n");
  const before = await f.one("a");
  assert.deepEqual([before.item, before.stage], ["#12: make it blue", "execution"]);
  writeInto(f.at("a"), "new.txt", "1");
  const after = await f.one("a");
  assert.notEqual(after.fingerprint, before.fingerprint);
  writeInto(f.at("a"), "new.txt", "22");
  assert.notEqual((await f.one("a")).fingerprint, after.fingerprint);
});

test("two records whose folders are gone do not count each other as holding a commit", async () => {
  const f = fixture();
  f.git(f.repo, "worktree", "add", "-q", "--detach", f.at("x"));
  f.git(f.at("x"), ...GIT_IDENT, "commit", "-q", "--allow-empty", "-m", "on both");
  f.git(f.repo, "worktree", "add", "-q", "--detach", f.at("y"), f.git(f.at("x"), "rev-parse", "HEAD"));
  for (const name of ["x", "y"]) renameSync(f.at(name), join(f.home, `moved-${name}`));
  const board = await f.scan();
  assert.deepEqual(board.gone.map((g) => g.stranded.map((c) => c.subject)), [["on both"], ["on both"]]);
});

test("no worktree is read while a gh call is still out, so none can run out of time behind that reading", async () => {
  const f = fixture();
  for (const name of ["a", "slow"]) f.add(name, { commit: true, push: true });
  // The slow answer comes with a new file in the other worktree, which a reading that waited for it has to see.
  const bin = makeFakeBin("gh", `if (process.argv.includes("feat/slow")) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
  require("node:fs").writeFileSync(${JSON.stringify(join(f.at("a"), "late.txt"))}, "x");
}
process.stdout.write("[]");`);
  const env = { ...f.env, PATH: `${bin}${delimiter}${f.env.PATH}` };
  const { worktrees } = await scanWorktrees({ cwd: f.repo, env, tempRoots: [join(f.home, "tmp")] });
  assert.match(why(worktrees.find((w) => w.name === "a")), /1 untracked file/);
});

test("an offered archive's unread files are counted by top folder, and its description names each", async () => {
  const f = fixture();
  const saved = (name, unread) => {
    writeInto(f.repo, `.devcycle/worktree-archive-2026-12-25-${name}.tar.gz`, "x");
    writeInto(f.repo, `.devcycle/worktree-archive-2026-12-25-${name}.json`, JSON.stringify({ savedAt: "2026-12-25T10:00:00.000Z", unread }));
  };
  saved("a", ["notes/one.md", "notes/deep/two.md", "build/only.txt", "new.txt"]);
  saved("b", []);
  checkpoint(f, "2026-12-26T10:00:00.000Z");
  const [a, b] = (await f.scan()).archives.offered;
  assert.deepEqual(a.unread, {
    files: 4,
    why: "learn never reads them and they exist nowhere else",
    folders: [{ path: "notes", files: 2 }, { path: "build/only.txt", files: 1 }, { path: "new.txt", files: 1 }],
    list: join(f.repo, ".devcycle", "worktree-archive-2026-12-25-a.json"),
  });
  assert.equal(b.unread, null);
});
