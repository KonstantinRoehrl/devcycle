import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { GIT_IDENT, writeInto } from "./helpers.mjs";
import { checkpoint, fixture, session } from "./close-worktrees-fixture.mjs";
import { discardArchive, forgetWorktree } from "../../src/worktree/worktree-close.mjs";
import { hashFile } from "../../src/worktree/worktree-copy.mjs";
import { writeRecord } from "../../src/worktree/worktree-record.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";

const there = (p) => existsSync(p);
const records = (f) => (there(join(f.repo, ".devcycle")) ? readdirSync(join(f.repo, ".devcycle")).filter((n) => /archive/.test(n)) : []);
const tarOf = (f) => join(f.repo, ".devcycle", records(f).find((n) => n.endsWith(".tar.gz")) ?? "no-archive.tar.gz");

function listed(f) {
  const out = makeTempDir("devcycle-close-listed-");
  const run = spawnSync("tar", ["-x", "-z", "-f", "-"], { cwd: out, input: readFileSync(tarOf(f)) });
  assert.equal(run.status, 0, String(run.stderr));
  return Object.fromEntries(readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => join(e.parentPath ?? e.path, e.name)).map((p) => [relative(out, p).replaceAll("\\", "/"), readFileSync(p, "utf8")]));
}

const refused = (promise, pattern) => assert.rejects(promise, (error) => {
  assert.match(error.message, pattern);
  return true;
});

// The same tar call with the names in its list file changed.
function withList(args, change) {
  const list = args[args.indexOf("-T") + 1];
  const names = readFileSync(list, "utf8").split("\0").filter(Boolean);
  writeFileSync(list, change(names).map((n) => `${n}\0`).join(""));
  return args;
}

test("a ready worktree is saved, removed and its branch deleted", async () => {
  const f = fixture();
  const d = f.ready("a");
  const head = f.git(d, "rev-parse", "HEAD");
  writeInto(d, "notes/plan.md", "mine");
  writeInto(d, "notes/-dash.md", "dash");
  writeInto(d, "notes/@at.md", "at");
  writeInto(d, "node_modules/x.js", "installed");
  const done = await f.close("a");
  assert.equal(there(d), false);
  assert.deepEqual(listed(f), { "notes/-dash.md": "dash", "notes/@at.md": "at", "notes/plan.md": "mine" });
  assert.deepEqual(done.branch, { name: "feat/a", deleted: true, commit: head });
  assert.equal(f.git(f.repo, "branch", "--list", "feat/a"), "");
  assert.notEqual(f.git(f.repo, "branch", "--list", "dev"), "");
  const sidecar = JSON.parse(readFileSync(tarOf(f).replace(/\.tar\.gz$/, ".json"), "utf8"));
  assert.deepEqual([sidecar.worktree, sidecar.commit, sidecar.pullRequest, sidecar.leftOut.map((l) => l.path)], [d, head, 7, ["node_modules"]]);
});

test("after removing an unlearned worktree, a learn plan still lists its session and its cycle records", async () => {
  const f = fixture();
  const d = f.ready("a");
  session(f, "a", "s-unlearned", new Date().toISOString());
  writeInto(d, ".devcycle/archive-2026-12-30-feat-a/ledger.md", "finished\n");
  writeInto(d, ".devcycle/ledger.md", "open cycle\n");
  await f.close("a");
  const plan = f.learnPlan();
  assert.deepEqual(plan.sessions.map((s) => s.id), ["s-unlearned"]);
  assert.equal(plan.archives.length, 2);
  assert.equal(plan.archives.every((a) => a.checkout === f.repo), true);
});

test("the report counts the plain folders it wrote beside the archived files", async () => {
  const f = fixture();
  const d = f.ready("a");
  writeInto(d, "notes/plan.md", "12");
  writeInto(d, ".devcycle/ledger.md", "123");
  writeInto(d, ".devcycle/archive-2026-12-30-feat-a/ledger.md", "1234");
  const { saved } = await f.close("a");
  assert.deepEqual([saved.files, saved.bytes, saved.folders.length], [3, 9, 2]);
});

test("a cycle archive already in the main checkout is not copied again, one with other content gets a number", async () => {
  const f = fixture();
  const d = f.ready("a");
  for (const [name, here, main] of [["archive-2026-12-30-same", "x\n", "x\n"], ["archive-2026-12-30-other", "y\n", "z\n"]]) {
    writeInto(d, `.devcycle/${name}/ledger.md`, here);
    writeInto(f.repo, `.devcycle/${name}/ledger.md`, main);
  }
  await f.close("a");
  assert.deepEqual(records(f).sort(), ["archive-2026-12-30-other", "archive-2026-12-30-other-2", "archive-2026-12-30-same"]);
  assert.equal(readFileSync(join(f.repo, ".devcycle/archive-2026-12-30-other/ledger.md"), "utf8"), "z\n");
});

test("a failing, short, longer or altered archive leaves the worktree and nothing half written", async () => {
  const spoil = {
    fails: (real) => (...a) => ({ ...real(...a), status: 1, stderr: "tar: disk full" }),
    short: (real) => (cmd, args, o) => real(cmd, args.includes("-c") ? withList(args, (l) => l.slice(1)) : args, o),
    longer: (real) => (cmd, args, o) => { const r = real(cmd, args, o); if (args.includes("-x")) writeInto(o.cwd, "extra.txt", "x"); return r; },
    altered: (real) => (cmd, args, o) => { const r = real(cmd, args, o); if (args.includes("-x")) writeInto(o.cwd, "notes/b.md", "other"); return r; },
  };
  for (const [name, wrap] of Object.entries(spoil)) {
    const f = fixture();
    const d = f.ready("a");
    writeInto(d, "notes/a.md", "a");
    writeInto(d, "notes/b.md", "b");
    writeInto(d, ".devcycle/archive-2026-12-30-feat-a/ledger.md", "x\n");
    await refused(f.close("a", {}, { run: wrap(spawnSync) }), /archive|disk full/);
    assert.ok(there(d), name);
    assert.deepEqual(records(f), [], name);
  }
});

test("a file that appears or changes, or a session that starts, after the save stops the removal", async () => {
  const late = {
    appears: (f, d) => writeInto(d, "notes/late.md", "late"),
    changes: (f, d) => writeInto(d, "notes/a.md", "longer than before"),
    commits: (f, d) => f.git(d, ...GIT_IDENT, "commit", "-q", "--allow-empty", "-m", "late"),
    session: (f, d) => f.set({ sessions: [{ cwd: d, kind: "interactive", status: "busy" }] }),
  };
  for (const [name, act] of Object.entries(late)) {
    const f = fixture();
    const d = f.ready("a");
    writeInto(d, "notes/a.md", "a");
    await refused(f.close("a", {}, { beforeRemoval: () => act(f, d) }), /changed|session/);
    assert.ok(there(d), name);
    assert.ok(there(tarOf(f)), `${name}: the archive stays`);
  }
});

test("a folder that cannot be read keeps the worktree, also after the second yes", async (t) => {
  const f = fixture();
  const d = f.ready("a");
  const locked = [join(d, "notes", "closed"), join(d, "src", "closed")];
  for (const folder of locked) {
    writeInto(folder, "only-here.txt", "x");
    chmodSync(folder, 0o000);
  }
  t.after(() => locked.forEach((folder) => chmodSync(folder, 0o755)));
  // Windows and a superuser read it anyway, and then there is nothing to show.
  try {
    readdirSync(locked[0]);
    return t.skip("the system lets this folder be read");
  } catch {
    // It cannot be read, which is what the test is about.
  }
  const row = await f.one("a");
  assert.equal(row.verdict, "not-ready");
  assert.match(row.reasons.join("; "), /notes\/closed cannot be read/);
  assert.match(row.reasons.join("; "), /src\/closed cannot be read/);
  await refused(f.close("a", { confirmed: true }), /cannot be read/);
  assert.ok(there(d));
});

test("a changed state, a missing second yes and a blocked worktree are refused", async () => {
  const f = fixture();
  for (const n of ["a", "b", "c"]) f.ready(n);
  f.add("fresh");
  await refused(f.close("a", { fingerprint: "0000000000000000" }), /no longer/);
  writeInto(f.at("b"), "new.txt", "n");
  await refused(f.close("b"), /second yes/);
  await refused(f.close("fresh"), /second yes/);
  f.git(f.repo, "worktree", "lock", f.at("c"));
  await refused(f.close("c", { confirmed: true }), /locked/);
  await refused(f.close("repo", { confirmed: true }), /main checkout/);
  await refused(f.close("a", { confirm: true }), /confirm/);
  for (const n of ["a", "b", "c", "fresh"]) assert.ok(there(f.at(n)), n);
});

test("with the second yes uncommitted work is archived, and an unmerged branch stays", async () => {
  const f = fixture();
  f.add("a", { commit: true });
  writeInto(f.at("a"), "base.txt", "edited");
  writeInto(f.at("a"), "src/new.txt", "new");
  const done = await f.close("a", { confirmed: true });
  assert.equal(there(f.at("a")), false);
  assert.deepEqual(listed(f), { "base.txt": "edited", "src/new.txt": "new" });
  assert.equal(done.branch.deleted, false);
  assert.match(done.branch.kept, /not merged/);
  assert.notEqual(f.git(f.repo, "branch", "--list", "feat/a"), "");
});

test("credentials need an answer, and leaving them keeps them out of the archive", async () => {
  const f = fixture();
  writeInto(f.ready("a"), "notes/.env", "A=1");
  await refused(f.close("a"), /notes\/\.env/);
  await f.close("a", { credentials: "leave" });
  assert.equal(there(tarOf(f)), false);
});

test("what the user leaves out stays out of the archive, and a name that matches nothing is refused", async () => {
  const f = fixture();
  const d = f.ready("a");
  writeInto(d, "notes/big/one.txt", "1");
  writeInto(d, "notes/keep.txt", "2");
  await refused(f.close("a", { leaveOut: ["notes/bgi"] }), /notes\/bgi/);
  await f.close("a", { leaveOut: ["notes/big"] });
  assert.deepEqual(listed(f), { "notes/keep.txt": "2" });
});

test("a changed copy is put back only where asked and the main checkout's file is as it was copied", async () => {
  const f = fixture();
  const d = f.ready("a");
  const copied = ["one", "two"].map((n) => { writeInto(f.repo, `notes/${n}.md`, "v1"); return { path: `notes/${n}.md`, bytes: 2, sha256: hashFile(writeInto(d, `notes/${n}.md`, "v1")) }; });
  writeRecord(d, { source: f.repo, copied });
  for (const n of ["one", "two"]) writeInto(d, `notes/${n}.md`, "v2");
  writeInto(f.repo, "notes/two.md", "moved on");
  await refused(f.close("a", { copyBack: ["notes/two.md"] }), /notes\/two\.md/);
  assert.ok(there(d));
  await f.close("a", { copyBack: ["notes/one.md"] });
  assert.deepEqual(["one", "two"].map((n) => readFileSync(join(f.repo, `notes/${n}.md`), "utf8")), ["v2", "moved on"]);
});

test("a declared done check has to be answered, and a failed one needs the second yes", async () => {
  const f = fixture({ setup: { base: "dev", location: "../wt", done: ["npm", "test"] } });
  const d = f.ready("a");
  await refused(f.close("a"), /done check/);
  await refused(f.close("a", { doneCheck: "failed" }), /second yes/);
  await f.close("a", { doneCheck: "passed" });
  assert.equal(there(d), false);
});

test("a link out of the worktree is removed and its target stays", async () => {
  const f = fixture();
  const d = f.ready("a");
  const target = join(f.home, "outside");
  writeInto(target, "keep.txt", "keep");
  mkdirSync(join(d, "notes"), { recursive: true });
  symlinkSync(target, join(d, "notes", "out"), "junction");
  await f.close("a");
  assert.deepEqual([there(d), there(join(target, "keep.txt"))], [false, true]);
});

test("forgetting one record leaves the others, and commits only it holds need the second yes", async () => {
  const f = fixture();
  for (const n of ["x", "y"]) f.git(f.repo, "worktree", "add", "-q", "--detach", f.at(n));
  f.git(f.at("x"), ...GIT_IDENT, "commit", "-q", "--allow-empty", "-m", "stranded");
  await refused(forgetWorktree({ cwd: f.repo, path: f.at("x") }), /folder is there/);
  for (const n of ["x", "y"]) renameSync(f.at(n), join(f.home, `moved-${n}`));
  await refused(forgetWorktree({ cwd: f.repo, path: f.at("x") }), /second yes/);
  await forgetWorktree({ cwd: f.repo, path: f.at("x"), confirmed: true });
  assert.deepEqual((await f.scan()).gone.map((g) => g.path), [f.at("y")]);
});

test("only an archive learn has read is discarded, with its description", async () => {
  const f = fixture();
  writeInto(f.ready("a"), "notes/a.md", "a");
  await f.close("a");
  const file = tarOf(f);
  assert.ok(statSync(file).size > 0);
  await refused(discardArchive({ cwd: f.repo, file }), /learn/);
  checkpoint(f, new Date(Date.now() + 60_000).toISOString());
  await refused(discardArchive({ cwd: f.repo, file: join(f.repo, "base.txt") }), /no saved archive/);
  await discardArchive({ cwd: f.repo, file });
  assert.deepEqual([there(file), there(file.replace(/\.tar\.gz$/, ".json"))], [false, false]);
});
