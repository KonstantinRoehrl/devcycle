import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { ciTimes, sumByFile } from "../../scripts/test-times.mjs";
import { makeFakeBin } from "./helpers.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "test-times.mjs");
const done = (file, ms, nesting = 0, type = "test:pass", kind) => ({ type, data: { file, nesting, name: "t", details: { duration_ms: ms, type: kind } } });

// Replaces PATH under whatever case this OS spells it, so only `path` is searched.
function cli(args, path) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT" && !(path !== undefined && key.toUpperCase() === "PATH")));
  if (path !== undefined) env.PATH = path;
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env });
}

test("sumByFile adds top-level tests per file, failures included, slowest file first", () => {
  assert.deepEqual(sumByFile([
    done("a.test.mjs", 10), done("a.test.mjs", 5, 1), done("b.test.mjs", 40, 0, "test:fail"),
    done("a.test.mjs", 20), done("a.test.mjs", 99, 0, "test:pass", "suite"), { type: "test:diagnostic", data: { file: "a.test.mjs" } },
  ]), [{ file: "b.test.mjs", ms: 40, tests: 1 }, { file: "a.test.mjs", ms: 30, tests: 2 }]);
});

test("ciTimes gives the median wait and run time per job and skips a job that never ran", () => {
  const at = (sec) => new Date(Date.parse("2026-12-26T10:00:00Z") + sec * 1000).toISOString();
  const run = (wait, length) => ({ createdAt: at(0), jobs: [{ name: "Unit", startedAt: at(wait), completedAt: at(wait + length) }, { name: "Skipped", startedAt: at(1), completedAt: at(1), conclusion: "skipped" }] });
  assert.deepEqual(ciTimes([run(10, 100), run(30, 300), run(20, 200)]), [{ job: "Unit", waitMs: 20000, runMs: 200000, n: 3 }]);
});

test("ciTimes reads a time GitHub did not record as unknown, never as zero", () => {
  const jobs = [{ name: "Unit", startedAt: "0001-01-01T00:00:00Z", completedAt: "2026-12-26T10:00:00Z", conclusion: "failure" }];
  assert.deepEqual(ciTimes([{ createdAt: "2026-12-26T10:00:00Z", jobs }]), [{ job: "Unit", waitMs: null, runMs: null, n: 1 }]);
});

test("cli suite times real files and names the cores it had", () => {
  const dir = makeTempDir("test-times-");
  writeFileSync(join(dir, "x.test.mjs"), 'import { test } from "node:test";\ntest("one", () => {});\ntest("two", () => {});\n');
  const r = cli(["suite", "--files", join(dir, "*.test.mjs"), "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.files.length, 1);
  assert.equal(out.files[0].tests, 2);
  assert.ok(out.cores >= 1 && out.wallMs > 0 && out.busyShare >= 0);
});

test("cli suite prints the slowest files and exits 1 when a test failed", () => {
  const dir = makeTempDir("test-times-");
  writeFileSync(join(dir, "red.test.mjs"), 'import { test } from "node:test";\ntest("no", () => { throw new Error("no"); });\n');
  const r = cli(["suite", "--files", join(dir, "*.test.mjs")]);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /Failed tests: 1/);
  assert.match(r.stdout, /Summed test time \(s\)/);
  assert.match(r.stdout, /red\.test\.mjs/);
});

test("cli ci merges a Windows shard across trees and heads the wait column by what it measures", () => {
  const view = (tree) => ({ createdAt: "2026-12-26T10:00:00Z", jobs: [{ name: `Windows unit tests (pr, 1/4, tree ${tree})`, startedAt: "2026-12-26T10:01:00Z", completedAt: "2026-12-26T10:03:00Z", conclusion: "success" }] });
  const bin = makeFakeBin("gh", `
const args = process.argv.slice(2);
const views = { 1: ${JSON.stringify(view("a".repeat(40)))}, 2: ${JSON.stringify(view("b".repeat(40)))} };
process.stdout.write(JSON.stringify(args[1] === "list" ? [{ databaseId: 1 }, { databaseId: 2 }] : views[args[2]]));
`);
  const path = `${bin}${delimiter}${process.env.PATH}`;
  const json = cli(["ci", "--runs", "2", "--json"], path);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), { runs: 2, jobs: [{ job: "Windows unit tests (pr, 1/4)", waitMs: 60000, runMs: 120000, n: 2 }] });
  assert.match(cli(["ci"], path).stdout, /run created to job start/);
});

test("cli ci without gh prints why and exits 3", () => {
  const r = cli(["ci"], makeTempDir("test-times-no-gh-"));
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stderr, /GitHub CLI/);
});
