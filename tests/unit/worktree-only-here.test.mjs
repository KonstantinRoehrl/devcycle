import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, writeInto } from "./helpers.mjs";
import { fixture } from "./close-worktrees-fixture.mjs";
import { diskState } from "../../src/worktree/worktree-state.mjs";
import { mainSince, onlyHere } from "../../src/worktree/worktree-only-here.mjs";
import { hashFile } from "../../src/worktree/worktree-copy.mjs";
import { writeRecord } from "../../src/worktree/worktree-record.mjs";

const collect = (f, name = "a") => onlyHere({ source: f.repo, worktree: f.at(name), disk: diskState(f.at(name)) });
const paths = (list) => list.map((x) => x.path).sort();

test("changed and untracked files are saved whatever their folder is called, ignored ones by kind", () => {
  const f = fixture();
  writeInto(f.repo, "vendor/lib.txt", "v1");
  commitAll(f.repo, "vendor");
  f.git(f.repo, "push", "-q", "origin", "dev");
  f.add("a");
  const d = f.at("a");
  writeInto(d, "vendor/lib.txt", "v2");
  writeInto(d, "dist/new.txt", "untracked");
  writeInto(d, "build/out.txt", "ignored");
  writeInto(d, "node_modules/x/index.js", "ignored");
  writeInto(d, "notes/plan.md", "mine");
  writeInto(d, ".devcycle/build/log.txt", "evidence");
  writeInto(d, ".devcycle/tmp/scratch.txt", "scratch");
  const only = collect(f);
  assert.deepEqual(paths(only.files), [".devcycle/build/log.txt", "dist/new.txt", "notes/plan.md", "vendor/lib.txt"]);
  assert.deepEqual(paths(only.leftOut), [".devcycle/tmp", "build", "node_modules"]);
  assert.ok(only.leftOut.every((l) => l.why && l.bytes > 0));
  assert.equal(only.bytes, only.files.reduce((n, x) => n + x.bytes, 0));
  assert.deepEqual([...only.unread].sort(), paths(only.files), "learn reads none of the saved files, ignored ones neither");
  assert.deepEqual(only.largest.map((l) => l.path).sort(), [".devcycle/build", "dist", "notes"]);
});

test("a file the main checkout has too is not saved, one that differs is named", () => {
  const f = fixture();
  f.add("a");
  for (const [file, main, here] of [["notes/same.md", "s", "s"], ["notes/other.md", "1", "2"]]) { writeInto(f.repo, file, main); writeInto(f.at("a"), file, here); }
  const only = collect(f);
  assert.deepEqual([paths(only.files), only.differs], [["notes/other.md"], ["notes/other.md"]]);
});

test("a copy that changed is judged by what the main checkout's file did since", () => {
  const f = fixture();
  f.add("a");
  const copied = [];
  for (const n of ["kept", "back", "both", "gone", "stale"]) {
    writeInto(f.repo, `notes/${n}.md`, "v1");
    const at = writeInto(f.at("a"), `notes/${n}.md`, "v1");
    copied.push({ path: `notes/${n}.md`, bytes: 2, sha256: hashFile(at) });
  }
  writeRecord(f.at("a"), { source: f.repo, copied });
  for (const n of ["back", "both", "gone"]) writeInto(f.at("a"), `notes/${n}.md`, "edited");
  for (const n of ["both", "stale"]) writeInto(f.repo, `notes/${n}.md`, "main moved on");
  rmSync(join(f.repo, "notes/gone.md"));
  const only = collect(f);
  assert.deepEqual(only.changedCopies.map((c) => [c.path, c.main]).sort(), [["notes/back.md", "unchanged"], ["notes/both.md", "changed"], ["notes/gone.md", "gone"]]);
  assert.deepEqual(paths(only.files), ["notes/back.md", "notes/both.md", "notes/gone.md", "notes/stale.md"]);
  assert.deepEqual(only.differs, ["notes/stale.md"]);
});

test("an unchanged copy is left out only while the main checkout still holds it, and a lost credential is asked about", () => {
  const f = fixture();
  f.add("a");
  const copied = ["notes/held.md", "notes/.env"].map((path) => {
    writeInto(f.repo, path, "v1");
    return { path, bytes: 2, sha256: hashFile(writeInto(f.at("a"), path, "v1")) };
  });
  writeRecord(f.at("a"), { source: f.repo, copied });
  rmSync(join(f.repo, "notes/.env"));
  const only = collect(f);
  assert.deepEqual([paths(only.files), only.credentials, only.unread, only.changedCopies], [["notes/.env"], ["notes/.env"], ["notes/.env"], []]);
  assert.deepEqual(only.leftOut.map((l) => l.path), ["notes/held.md"]);
});

// A folder link: a junction on Windows, which needs no right that a plain symlink does.
const linkFolder = (target, at) => symlinkSync(target, at, "junction");

test("a main checkout path that resolves into the worktree is no copy the main checkout holds", () => {
  const f = fixture();
  f.add("a");
  const d = f.at("a");
  writeInto(d, "notes/plan.md", "mine");
  const copy = { path: "notes/conf.md", bytes: 2, sha256: hashFile(writeInto(d, "notes/conf.md", "v1")) };
  writeRecord(d, { source: f.repo, copied: [copy] });
  linkFolder(join(d, "notes"), join(f.repo, "notes"));
  const only = collect(f);
  assert.deepEqual([paths(only.files), only.differs, only.leftOut], [["notes/conf.md", "notes/plan.md"], [], []]);
  assert.equal(mainSince(f.repo, d, copy), "gone");
});

test("files behind a folder link that leads out of the worktree are not its own", () => {
  const f = fixture();
  writeInto(f.repo, "data/k.txt", "committed");
  commitAll(f.repo, "data");
  f.git(f.repo, "push", "-q", "origin", "dev");
  f.add("a");
  const outside = makeTempDir("devcycle-close-outside-");
  writeInto(outside, "k.txt", "someone else's");
  unlinkSync(join(f.at("a"), "data/k.txt"));
  rmSync(join(f.at("a"), "data"), { recursive: true });
  linkFolder(outside, join(f.at("a"), "data"));
  assert.deepEqual(paths(collect(f).files).filter((path) => path.startsWith("data/")), []);
});

test("files the main checkout holds too are listed by folder, with their number and size", () => {
  const f = fixture();
  f.add("a");
  for (const path of ["notes/a.md", "notes/b.md", "notes/deep/c.md", "build.log", "notes-2/only.md"]) {
    for (const root of [f.repo, f.at("a")]) writeInto(root, path, "same");
  }
  writeInto(f.repo, ".git/info/exclude", "build.log\nnotes-2/\n");
  const only = collect(f);
  assert.deepEqual(only.files, []);
  assert.deepEqual(only.leftOut.map(({ path, bytes, files }) => [path, bytes, files]).sort(),
    [["build.log", 4, undefined], ["notes", 12, 3], ["notes-2/only.md", 4, undefined]]);
  assert.equal(new Set(only.leftOut.map((l) => l.why)).size, 1);
});

test("a changed copy in a folder that is otherwise left out is still saved", () => {
  const f = fixture();
  f.add("a");
  writeInto(f.repo, "build/local.cfg", "v1");
  const at = writeInto(f.at("a"), "build/local.cfg", "v1");
  writeRecord(f.at("a"), { source: f.repo, copied: [{ path: "build/local.cfg", bytes: 2, sha256: hashFile(at) }] });
  writeInto(f.at("a"), "build/local.cfg", "edited");
  assert.deepEqual(paths(collect(f).files), ["build/local.cfg"]);
});

test("cycle archives and the open ledger are kept apart from the archive, a ledger already archived is not taken twice", () => {
  const f = fixture();
  f.add("a");
  const d = f.at("a");
  writeInto(d, ".devcycle/archive-2026-12-30-feat-a/ledger.md", "old\n");
  writeInto(d, ".devcycle/ledger.md", "new\n");
  writeInto(d, ".devcycle/reports/task-1.md", "r");
  const open = collect(f);
  assert.deepEqual(open.folders, ["archive-2026-12-30-feat-a"]);
  assert.deepEqual([...open.records].sort(), [".devcycle/ledger.md", ".devcycle/reports/task-1.md"]);
  assert.deepEqual(open.files, []);
  writeInto(d, ".devcycle/ledger.md", "old\n");
  const done = collect(f);
  assert.deepEqual([done.records, done.files], [[".devcycle/reports/task-1.md"], []]);
  writeInto(d, ".devcycle/archive-2026-12-30-feat-a/reports/task-1.md", "r");
  assert.deepEqual([collect(f).records, collect(f).files], [[], []]);
});

test("what would be saved counts the cycle archives and records that are copied", () => {
  const f = fixture();
  f.add("a");
  const d = f.at("a");
  writeInto(d, "notes/plan.md", "12");
  writeInto(d, ".devcycle/ledger.md", "123");
  writeInto(d, ".devcycle/evidence/1-after.txt", "x".repeat(100));
  writeInto(d, ".devcycle/archive-2026-12-30-feat-a/evidence/1.txt", "x".repeat(40));
  const only = collect(f);
  assert.equal(only.bytes, 145);
  assert.deepEqual(only.largest, [{ path: ".devcycle/evidence", bytes: 100 }, { path: ".devcycle/archive-2026-12-30-feat-a", bytes: 40 }, { path: ".devcycle", bytes: 3 }]);
});

test("credential files are named, also behind a link, unless the main checkout has the same", () => {
  const f = fixture();
  f.add("a");
  writeInto(f.repo, "notes/.env", "A=1");
  writeInto(f.at("a"), "notes/.env", "A=1");
  writeInto(f.at("a"), "notes/id_rsa", "key");
  let linked = true;
  try {
    symlinkSync("id_rsa", join(f.at("a"), "notes/link"));
  } catch (error) {
    if (error.code !== "EPERM") throw error;
    linked = false;
  }
  assert.deepEqual([...collect(f).credentials].sort(), linked ? ["notes/id_rsa", "notes/link"] : ["notes/id_rsa"]);
});
