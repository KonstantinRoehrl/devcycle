import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, statSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { GIT_IDENT, writeInto } from "./helpers.mjs";
import { checkpoint, fixture, session } from "./close-worktrees-fixture.mjs";
import { discardArchive, forgetWorktree, removeLinkRemains } from "../../src/worktree/worktree-close.mjs";
import { hashFile } from "../../src/worktree/worktree-copy.mjs";
import { writeRecord } from "../../src/worktree/worktree-record.mjs";
import { recordedWorktrees } from "../../src/core/worktree-record.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";

const there = (p) => existsSync(p);
const records = (f) => (there(join(f.repo, ".devcycle")) ? readdirSync(join(f.repo, ".devcycle")).filter((n) => /archive/.test(n)) : []);
const tarOf = (f) => join(f.repo, ".devcycle", records(f).find((n) => n.endsWith(".tar.gz")) ?? "no-archive.tar.gz");
const about = (f) => JSON.parse(readFileSync(tarOf(f).replace(/\.tar\.gz$/, ".json"), "utf8"));

function listed(f) {
  const out = makeTempDir("devcycle-close-listed-");
  const run = spawnSync("tar", ["-x", "-z", "-f", "-"], { cwd: out, input: readFileSync(tarOf(f)) });
  assert.equal(run.status, 0, String(run.stderr));
  return Object.fromEntries(readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => join(e.parentPath ?? e.path, e.name)).map((p) => [relative(out, p).replaceAll("\\", "/"), readFileSync(p, "utf8")]));
}

const refused = async (promise, pattern) => {
  let refusal;
  await assert.rejects(promise, (error) => {
    assert.match(error.message, pattern);
    refusal = error;
    return true;
  });
  return refusal;
};

// A worktree with files open-worktree copied in and that were edited since; the main checkout still has what was
// copied.
function edited(...paths) {
  const f = fixture();
  const d = f.ready("a");
  const copied = paths.map((path) => { writeInto(f.repo, path, "v1"); return { path, bytes: 2, sha256: hashFile(writeInto(d, path, "v1")) }; });
  writeRecord(d, { source: f.repo, copied });
  for (const path of paths) writeInto(d, path, "v2");
  return { f, d, main: () => paths.map((path) => readFileSync(join(f.repo, path), "utf8")) };
}

// Takes the write permission off a folder for the length of the test. False where the system writes there anyway,
// as it does on Windows and for a superuser.
function closeForWriting(t, folder) {
  chmodSync(folder, 0o555);
  t.after(() => existsSync(folder) && chmodSync(folder, 0o755));
  try {
    writeFileSync(join(folder, "probe"), "x");
    return false;
  } catch {
    return true;
  }
}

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
  // git prints forward slashes on Windows too, so a path it named is resolved before it is compared.
  assert.deepEqual([resolve(sidecar.worktree), sidecar.commit, sidecar.pullRequest, sidecar.leftOut.map((l) => l.path)], [d, head, 7, ["node_modules"]]);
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
  assert.equal(plan.archives.every((a) => resolve(a.checkout) === f.repo), true);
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

test("what tar reads as a folder is archived without what is in it", async () => {
  const f = fixture();
  const d = f.ready("a");
  writeInto(d, "notes/a.md", "a");
  let archived;
  const run = (command, args, options) => {
    if (args.includes("-c")) {
      rmSync(join(d, "notes/a.md"));
      writeInto(d, "notes/a.md/inner.txt", "behind it");
    }
    const done = spawnSync(command, args, options);
    if (args.includes("-c")) archived = spawnSync("tar", ["-t", "-z", "-f", "-"], { input: readFileSync(tarOf(f)), encoding: "utf8" }).stdout;
    return done;
  };
  await refused(f.close("a", {}, { run }), /archive/);
  assert.deepEqual(archived.split(/\r?\n/).filter(Boolean), ["./notes/a.md/"]);
  assert.ok(there(d));
});

test("a file that appears or changes, or a session that starts, after the save stops the removal", async () => {
  const late = {
    appears: (f, d) => writeInto(d, "notes/late.md", "late"),
    changes: (f, d) => writeInto(d, "notes/a.md", "longer than before"),
    commits: (f, d) => f.git(d, ...GIT_IDENT, "commit", "-q", "--allow-empty", "-m", "late"),
    session: (f, d) => f.set({ sessions: [{ cwd: d, kind: "interactive", status: "busy" }] }),
    unknown: (f) => f.set({ sessions: [{}] }),
    locks: (f, d) => f.git(f.repo, "worktree", "lock", d),
  };
  for (const [name, act] of Object.entries(late)) {
    const f = fixture();
    const d = f.ready("a");
    writeInto(d, "notes/a.md", "a");
    writeInto(d, ".devcycle/ledger.md", "x\n");
    const { details } = await refused(f.close("a", {}, { beforeRemoval: () => act(f, d) }), /changed|session|locked/);
    assert.ok(there(d), name);
    assert.deepEqual([records(f), details.saved], [[], undefined], `${name}: no save is left behind`);
  }
});

test("a save stays where a saved file has left the worktree since", async () => {
  const f = fixture();
  const d = f.ready("a");
  writeInto(d, "notes/a.md", "a");
  const { details } = await refused(f.close("a", {}, { beforeRemoval: () => rmSync(join(d, "notes/a.md")) }), /changed/);
  assert.equal(details.saved.archive, tarOf(f));
  assert.deepEqual(listed(f), { "notes/a.md": "a" });
});

test("where running sessions were never known, the second yes closes the worktree", async () => {
  const f = fixture({ claude: false });
  const d = f.ready("a");
  writeInto(d, "notes/a.md", "a");
  await refused(f.close("a"), /second yes/);
  await f.close("a", { confirmed: true });
  assert.equal(there(d), false);
  assert.deepEqual(listed(f), { "notes/a.md": "a" });
});

test("a session that shows up where they were not known stops the removal", async () => {
  const f = fixture({ sessions: [{}] });
  const d = f.ready("a");
  writeInto(d, "notes/a.md", "a");
  const beforeRemoval = () => f.set({ sessions: [{ cwd: d }] });
  await refused(f.close("a", { confirmed: true }, { beforeRemoval }), /session started/);
  assert.ok(there(d));
  assert.deepEqual(records(f), []);
});

test("a folder git could not empty is named before anything is saved or removed", async (t) => {
  const f = fixture();
  const d = f.ready("a");
  writeInto(d, "notes/a.md", "a");
  writeInto(d, "node_modules/mod/x.js", "x");
  if (!closeForWriting(t, join(d, "node_modules", "mod"))) return t.skip("the system writes there anyway");
  await refused(f.close("a"), /node_modules\/mod/);
  assert.equal(there(join(d, "base.txt")), true);
  assert.deepEqual([records(f), (await f.one("a")).name], [[], "a"]);
});

test("a folder git fails to delete after all is reported as it is left, and the save stays", async (t) => {
  const f = fixture();
  const d = f.ready("a");
  writeInto(d, "notes/a.md", "a");
  writeInto(d, "node_modules/mod/x.js", "x");
  const folder = join(d, "node_modules", "mod");
  if (!closeForWriting(t, folder)) return t.skip("the system writes there anyway");
  // Writable until the checks are over, so that only git meets it.
  chmodSync(folder, 0o755);
  const beforeRemoval = () => chmodSync(folder, 0o555);
  const { details } = await refused(f.close("a", {}, { beforeRemoval }), /dropped its record.*by hand/s);
  assert.equal(details.saved.archive, tarOf(f));
  assert.deepEqual(listed(f), { "notes/a.md": "a" });
});

test("a main checkout .devcycle that leads into the worktree is no place to save to", async () => {
  const f = fixture();
  const d = f.ready("a");
  writeInto(d, "notes/a.md", "a");
  mkdirSync(join(d, "build", "records"), { recursive: true });
  symlinkSync(join(d, "build", "records"), join(f.repo, ".devcycle"), "junction");
  await refused(f.close("a"), /\.devcycle/);
  assert.ok(there(d));
  assert.deepEqual(readdirSync(join(d, "build", "records")), []);
});

test("a cycle archive in the main checkout that leads into the worktree is no copy of it", async () => {
  const f = fixture();
  const d = f.ready("a");
  const name = "archive-2026-12-30-linked";
  writeInto(d, `.devcycle/${name}/ledger.md`, "x\n");
  mkdirSync(join(f.repo, ".devcycle"));
  symlinkSync(join(d, ".devcycle", name), join(f.repo, ".devcycle", name), "junction");
  await f.close("a");
  assert.equal(readFileSync(join(f.repo, ".devcycle", `${name}-2`, "ledger.md"), "utf8"), "x\n");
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
  await f.close("a", { credentials: "leave", credentialsShown: ["notes/.env"] });
  assert.equal(there(tarOf(f)), false);
});

test("an answer about credentials covers only the files the user was shown", async () => {
  const f = fixture();
  const d = f.ready("a");
  writeInto(d, "notes/.env", "A=1");
  const credentialsShown = (await f.one("a")).only.credentials;
  writeInto(d, "notes/prod.env", "B=2");
  writeInto(d, "notes/id_rsa", "key");
  for (const answers of [{ credentials: "leave" }, { credentials: "save" }, { credentials: "leave", credentialsShown }, { leaveOut: ["notes"], credentialsShown }]) {
    const { message, details } = await refused(f.close("a", answers), /notes\/prod\.env/);
    assert.match(message, /notes\/id_rsa/);
    assert.deepEqual([...details.now.only.credentials].sort(), ["notes/.env", "notes/id_rsa", "notes/prod.env"]);
  }
  assert.ok(there(d));
  assert.deepEqual(records(f), []);
  await f.close("a", { credentials: "leave", credentialsShown: [...credentialsShown, "notes/prod.env", "notes/id_rsa"] });
  assert.equal(there(d), false);
});

test("leaving the credentials and putting a changed one back are separate answers", async () => {
  const { f, d, main } = edited("notes/.env");
  const done = await f.close("a", { credentials: "leave", credentialsShown: ["notes/.env"], copyBack: ["notes/.env"] });
  assert.deepEqual([main(), there(d), there(tarOf(f)), done.copiedBack], [["v2"], false, false, ["notes/.env"]]);
});

test("nothing is put back where the close is refused for another reason", async () => {
  const late = {
    session: (f, d) => f.set({ sessions: [{ cwd: d }] }),
    "main changed": (f) => writeInto(f.repo, "notes/two.md", "moved on"),
  };
  for (const [name, act] of Object.entries(late)) {
    const { f, d, main } = edited("notes/one.md", "notes/two.md");
    const copyBack = ["notes/one.md", "notes/two.md"];
    await refused(f.close("a", { copyBack }, { beforeRemoval: () => act(f, d) }), /session|notes\/two\.md changed/);
    assert.equal(main()[0], "v1", name);
    assert.ok(there(d), name);
  }
});

test("a refusal after a file was put back says which", async () => {
  const { f, d, main } = edited("notes/one.md");
  const beforeRemoval = () => f.git(f.repo, "worktree", "lock", d);
  const { message, details } = await refused(f.close("a", { copyBack: ["notes/one.md"] }, { beforeRemoval }), /locked/);
  assert.match(message, /put back into the main checkout: notes\/one\.md/);
  assert.deepEqual([details.copiedBack, main(), records(f)], [["notes/one.md"], ["v2"], []]);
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

test("without an answer to put it back, a changed copy stays out of the main checkout", async () => {
  for (const [answers, expected] of [[{}, ["v1", "v1"]], [{ copyBack: [] }, ["v1", "v1"]], [{ copyBack: ["notes/one.md"] }, ["v2", "v1"]]]) {
    const { f, main } = edited("notes/one.md", "notes/two.md");
    const done = await f.close("a", answers);
    assert.deepEqual([main(), done.copiedBack], [expected, answers.copyBack ?? []]);
  }
});

test("a merged branch others build on, or one another worktree holds, is not deleted", async () => {
  const mergedAt = (f, branch, path) => f.set({ prs: { [branch]: [{ number: 7, state: "MERGED", headRefOid: f.git(path, "rev-parse", "HEAD"), baseRefName: "dev" }] } });
  const cases = {
    "an integration branch": ["others build on it", "dev", (f) => {
      f.git(f.repo, "checkout", "-q", "-b", "feat/elsewhere");
      f.git(f.repo, "worktree", "add", "-q", f.at("a"), "dev");
      mergedAt(f, "dev", f.at("a"));
    }],
    "the declared base": ["others build on it", "feat/a", (f) => f.ready("a"), { setup: { base: "feat/a", location: "../wt" } }],
    "held by a second worktree": ["another worktree holds it", "feat/a", (f) => {
      f.ready("a");
      f.git(f.repo, "worktree", "add", "-q", "--force", f.at("b"), "feat/a");
    }],
  };
  for (const [name, [kept, branch, arrange, options]] of Object.entries(cases)) {
    const f = fixture(options);
    arrange(f);
    const commit = f.git(f.at("a"), "rev-parse", "HEAD");
    const done = await f.close("a", { confirmed: true });
    assert.deepEqual(done.branch, { name: branch, deleted: false, commit, kept }, name);
    assert.equal(f.git(f.repo, "rev-parse", branch), commit, name);
  }
});

test("a branch that moved since it was shown is not deleted", async () => {
  const f = fixture();
  const d = f.ready("a");
  const moved = f.git(f.repo, "rev-parse", "dev");
  // The worktree stays on the commit that was shown while its branch goes elsewhere.
  const beforeRemoval = () => {
    f.git(d, "checkout", "-q", "--detach");
    f.git(f.repo, "branch", "-q", "--force", "feat/a", moved);
  };
  const done = await f.close("a", {}, { beforeRemoval });
  assert.deepEqual([done.branch.deleted, done.branch.kept], [false, "it moved since it was shown"]);
  assert.equal(f.git(f.repo, "rev-parse", "feat/a"), moved);
});

test("a temporary checkout is not closed, also when asked by its path", async () => {
  const f = fixture();
  const d = f.ready("a");
  // The folder around it counts as a tool's only for the close, so what was shown is otherwise still true.
  await refused(f.close("a", {}, { tempRoots: [join(f.home, "wt")] }), /temporary checkout/);
  assert.ok(there(d));
  assert.deepEqual(records(f), []);
});

test("the archive and its description are readable only by the user", { skip: process.platform === "win32" && "POSIX only: Windows keeps no file mode that says who may read" }, async (t) => {
  const usual = process.umask(0o022);
  t.after(() => process.umask(usual));
  const f = fixture();
  writeInto(f.ready("a"), "notes/.env", "A=1");
  const { saved } = await f.close("a", { credentials: "save", credentialsShown: ["notes/.env"] });
  for (const file of [saved.archive, saved.archive.replace(/\.tar\.gz$/, ".json")]) assert.equal(statSync(file).mode & 0o777, 0o600, file);
});

test("a declared done check has to be answered, and a failed one needs the second yes", async () => {
  const f = fixture({ setup: { base: "dev", location: "../wt", done: ["npm", "test"] } });
  const d = f.ready("a");
  await refused(f.close("a"), /done check/);
  await refused(f.close("a", { doneCheck: "failed" }), /second yes/);
  await f.close("a", { doneCheck: "passed" });
  assert.equal(there(d), false);
});

test("a link is listed beside the archive, not in it, and its target stays", async () => {
  const f = fixture();
  const d = f.ready("a");
  const target = join(f.home, "outside");
  writeInto(target, "keep.txt", "keep");
  mkdirSync(join(d, "notes"), { recursive: true });
  symlinkSync(target, join(d, "notes", "out"), "junction");
  const link = readlinkSync(join(d, "notes", "out"));
  const done = await f.close("a");
  assert.equal(done.saved.links, 1);
  assert.deepEqual([there(d), there(join(target, "keep.txt"))], [false, true]);
  assert.deepEqual([listed(f), about(f).links], [{}, [{ path: "notes/out", target: link }]]);
});

test("a folder link git does not ignore is listed, and its target stays", async () => {
  const f = fixture();
  const d = f.ready("a");
  const target = join(f.home, "outside");
  writeInto(target, "keep.txt", "keep");
  symlinkSync(target, join(d, "loose"), "junction");
  const link = readlinkSync(join(d, "loose"));
  await f.close("a", { confirmed: true });
  assert.deepEqual([there(d), there(join(target, "keep.txt"))], [false, true]);
  assert.deepEqual(about(f).links, [{ path: "loose", target: link }]);
});

test("a link whose target is not UTF-8 text cannot be written down, so the worktree stays", { skip: process.platform === "win32" }, async () => {
  const f = fixture();
  const d = f.ready("a");
  mkdirSync(join(d, "notes"), { recursive: true });
  symlinkSync(Buffer.from([0x63, 0x61, 0x66, 0xe9]), join(d, "notes", "latin1"));
  await refused(f.close("a"), /notes\/latin1 is not UTF-8/);
  assert.deepEqual([there(d), records(f)], [true, []]);
});

test("what git leaves of a removed worktree is cleared where it is only links and empty folders", () => {
  const home = makeTempDir("devcycle-close-remains-");
  writeInto(home, "outside/keep.txt", "keep");
  const linked = (name) => {
    mkdirSync(join(home, name, "ign", "deep"), { recursive: true });
    symlinkSync(join(home, "outside"), join(home, name, "ign", "deep", "j"), "junction");
    return join(home, name);
  };
  const empty = linked("a");
  const full = linked("b");
  writeInto(full, "ign/other.txt", "other");
  for (const path of [empty, full]) removeLinkRemains(path);
  assert.deepEqual([there(empty), there(join(full, "ign", "other.txt")), there(join(full, "ign", "deep"))], [false, true, false]);
  assert.equal(there(join(home, "outside", "keep.txt")), true);
});

test("forgetting one record leaves the others, and commits only it holds need the second yes", async () => {
  const f = fixture();
  for (const n of ["x", "y"]) f.git(f.repo, "worktree", "add", "-q", "--detach", f.at(n));
  f.git(f.at("x"), ...GIT_IDENT, "commit", "-q", "--allow-empty", "-m", "stranded");
  await refused(forgetWorktree({ cwd: f.repo, path: f.at("x") }), /folder is there/);
  for (const n of ["x", "y"]) renameSync(f.at(n), join(f.home, `moved-${n}`));
  await refused(forgetWorktree({ cwd: f.repo, path: f.at("x") }), /second yes/);
  await forgetWorktree({ cwd: f.repo, path: f.at("x"), confirmed: true });
  assert.deepEqual((await f.scan()).gone.map((g) => resolve(g.path)), [f.at("y")]);
  assert.deepEqual(recordedWorktrees(f.repo).map((path) => resolve(path)), [f.at("x")], "recorded for learn");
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
