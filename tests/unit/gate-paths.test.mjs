// src/execute/gate-paths.mjs: the paths a gate command names that a task has and a base lacks. The commit
// gate's use of it is held by tests/unit/task-commit.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { commitPaths, missingGatePaths } from "../../src/execute/gate-paths.mjs";
import { commitAll, makeRepo, writeInto } from "./helpers.mjs";

const missing = (cmd, files, base = ["tests", "tests/old.mjs"], held) => missingGatePaths(cmd, { files, base, ...(held && { held }) });

test("missingGatePaths returns each path the task's Files hold and the base lacks, once", () => {
  assert.deepEqual(missing("node --test tests/new.mjs tests/old.mjs && node tests/new.mjs", new Set(["tests/new.mjs", "tests/old.mjs"])), ["tests/new.mjs"]);
  assert.deepEqual(missing("node tests/typo.mjs", ["tests/new.mjs"]), [], "a missing path no task holds");
  assert.deepEqual(missing("node tests/old.mjs", ["tests/old.mjs"]), [], "a path the base has");
});

test("missingGatePaths reads a directory above a file, a wildcard, a selector, a flag's value and a directory flag", () => {
  const files = ["web/spec/a.test.mjs"];
  for (const [cmd, path] of [
    ["node --test web/spec/", "web/spec"],
    ["node --test 'web/spec/*.test.mjs'", "web/spec/*.test.mjs"],
    ["pytest web/spec/a.test.mjs::case", "web/spec/a.test.mjs"],
    ["run --file=web/spec/a.test.mjs:12", "web/spec/a.test.mjs"],
    ["cd web && node spec/a.test.mjs", "web/spec/a.test.mjs"],
    ["npm --prefix web test spec/a.test.mjs", "web/spec/a.test.mjs"],
  ]) assert.ok(missing(cmd, files).includes(path), cmd);
  assert.deepEqual(missing("node --test 'tests/*.mjs'", ["tests/new.mjs"]), [], "a wildcard that matches something on the base");
});

test("missingGatePaths with spelledAsPathOnly reads no command word as a path, and leaves the default as it was", () => {
  const files = ["test/a.test.js", "build/out.js", "lint/rules.js", "web/test/a.mjs", "web/spec/a.test.mjs", "check.mjs"];
  const strict = (cmd) => missingGatePaths(cmd, { files, base: [], spelledAsPathOnly: true });
  for (const cmd of ["npm test", "npm run build", "npm run lint", "cargo test", "go build ./...", "NODE_ENV=test make build"])
    assert.deepEqual(strict(cmd), [], cmd);
  for (const [cmd, paths] of [
    ["cd web && npm test", ["web"]],
    ["npm --prefix web test spec/a.test.mjs", ["web", "web/spec/a.test.mjs"]],
    ["node check.mjs", ["check.mjs"]],
    ["node --test test/", ["test"]],
    ["run --file=web/test/a.mjs:3", ["web/test/a.mjs"]],
  ]) assert.deepEqual(strict(cmd), paths, cmd);
  assert.deepEqual(missing("npm test", files, []), ["test"], "the commit gate reads every word as before");
});

test("missingGatePaths with spelledAsPathOnly reads a directory flag's value under each directory the command enters", () => {
  const files = ["web/client/package.json", "web/sub/Makefile"];
  for (const [cmd, path] of [["cd web && npm --prefix client test", "web/client"], ["cd web && make -C sub", "web/sub"]])
    assert.deepEqual(missingGatePaths(cmd, { files, base: ["web"], spelledAsPathOnly: true }), [path], cmd);
});

test("missingGatePaths counts what the task's commit holds beside its Files", () => {
  assert.deepEqual(missing("node gen/out.mjs", [], ["tests"], ["gen", "gen/out.mjs"]), ["gen/out.mjs"]);
});

test("commitPaths lists a commit's files and directories, and throws on a commit git does not know", () => {
  const repo = makeRepo();
  writeInto(repo, "a/b c.txt", "x\n");
  commitAll(repo, "files");
  const paths = commitPaths(repo, "HEAD");
  assert.ok(paths.includes("a") && paths.includes("a/b c.txt"), paths.join());
  assert.throws(() => commitPaths(repo, "0000000000000000000000000000000000000000"), /git ls-tree failed/);
});
