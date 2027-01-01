import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { commitAll, writeInto } from "./helpers.mjs";
import { fixture } from "./close-worktrees-fixture.mjs";
import { diskState } from "../../src/worktree/worktree-state.mjs";
import { onlyHere } from "../../src/worktree/worktree-only-here.mjs";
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
  assert.deepEqual([...only.unread].sort(), ["dist/new.txt", "vendor/lib.txt"]);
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
  assert.deepEqual(paths(only.files), ["notes/back.md", "notes/both.md", "notes/gone.md"]);
  assert.match(only.leftOut.find((l) => l.path === "notes/stale.md").why, /copied/);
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
  assert.deepEqual([done.records, paths(done.files)], [[], [".devcycle/reports/task-1.md"]]);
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
