// src/core/run-store.mjs: where a repository's run records live, and how one run's rows are read.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { hashSession, recordPath, repoSlug, runRows, runsDirForRepo, runsRoot } from "../../src/core/run-store.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";

const RUN = "00000000000000a1";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

function withRunsDir(value, fn) {
  const saved = process.env.DEVCYCLE_RUNS_DIR;
  if (value === undefined) delete process.env.DEVCYCLE_RUNS_DIR;
  else process.env.DEVCYCLE_RUNS_DIR = value;
  try { return fn(); } finally {
    if (saved === undefined) delete process.env.DEVCYCLE_RUNS_DIR;
    else process.env.DEVCYCLE_RUNS_DIR = saved;
  }
}

test("run records live under DEVCYCLE_RUNS_DIR, else the home folder, in a folder named by the repo and its path", () => {
  withRunsDir(undefined, () => assert.equal(runsRoot(), join(homedir(), ".claude", "devcycle", "runs")));
  const slug = `my-repo-${sha256("/work/my repo").slice(0, 8)}`;
  assert.equal(repoSlug("/work/my repo"), slug);
  assert.equal(repoSlug("/"), `repo-${sha256("/").slice(0, 8)}`);
  withRunsDir("/runs", () => {
    assert.equal(runsDirForRepo("/work/my repo"), join("/runs", slug));
    assert.equal(recordPath("/work/my repo", RUN), join("/runs", slug, `${RUN}.jsonl`));
  });
  assert.equal(hashSession("s1"), sha256("s1"));
});

test("runRows keeps every row it can read, and a run with no id or no readable file has none", () => {
  const root = makeTempDir("run-store-");
  withRunsDir(makeTempDir("run-store-runs-"), () => {
    const path = recordPath(root, RUN);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '{"kind":"run"}\n{torn\nnull\n7\n{"kind":"stage"}');
    assert.deepEqual(runRows(root, RUN).map((row) => row.kind), ["run", "stage"]);
    mkdirSync(recordPath(root, "00000000000000a2"));
    writeFileSync(recordPath(root, null), '{"kind":"run"}'); // what a missing id would name, so reading it shows
    for (const run of ["00000000000000a2", "00000000000000a3", null]) assert.deepEqual(runRows(root, run), [], String(run));
  });
});
