import { test } from "node:test";
import assert from "node:assert/strict";
import { testHygiene } from "../../scripts/hygiene-scanners-tests.mjs";
import { ROWS } from "./test-hygiene-fixture.mjs";

const NOW = Date.parse("2026-12-11T00:00:00Z");
const DAY = 86_400_000;
const scan = (files, { blame = () => null } = {}) =>
  testHygiene.scan({ files: Object.keys(files), read: (f) => files[f] ?? null, blame, now: NOW, config: {}, toolCandidates: [], repoRoot: "/nowhere" });
const brief = (found) => found.map((c) => [c.kind, c.file, c.symbol]);
const NODE_HEAD = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\n';

test("each framework fixture yields one disabled and one hollow candidate", () => {
  const found = scan(Object.fromEntries(ROWS.map((r) => [r.file, r.text])));
  for (const row of ROWS) {
    const mine = found.filter((c) => c.file === row.file);
    assert.deepEqual(mine.map((c) => [c.kind, c.symbol]).sort(),
      [["disabled-test", row.names[0]], ["hollow-test", row.names[1]]], row.id);
  }
});

test("a disabled candidate clusters per file and carries its age and reason", () => {
  const files = { "tests/a.test.mjs": NODE_HEAD + 'test("old", { skip: "flaky" }, () => {\n  assert.ok(1);\n});\n' };
  const [c] = scan(files, { blame: () => [{ line: 3, time: NOW - 40 * DAY }] });
  assert.deepEqual([c.kind, c.line, c.clusterKey, c.anchor], ["disabled-test", 3, "tests/a.test.mjs", "disabled tests/a.test.mjs"]);
  assert.deepEqual(c.evidence, ["age: 40 days", "reason: flaky"]);
  const [unknown] = scan({ "tests/b.test.mjs": NODE_HEAD + 'test.skip("x", () => {\n  assert.ok(1);\n});\n' });
  assert.deepEqual(unknown.evidence, ["age: unknown", "reason: none given"]);
});

test("a conditional skip is noisy and names its condition", () => {
  const vitest = 'import { expect, test } from "vitest";\ntest.skipIf(process.env.CI)("x", () => {\n  expect(1).toBe(1);\n});\n';
  const go = 'package pkg\n\nimport "testing"\n\nfunc TestSlow(t *testing.T) {\n\tif testing.Short() {\n\t\tt.Skip("slow")\n\t}\n\tif Add(1, 2) != 3 {\n\t\tt.Error("bad")\n\t}\n}\n';
  const found = scan({ "src/a.test.ts": vitest, "pkg/slow_test.go": go });
  assert.deepEqual(found.map((c) => [c.file, c.noisy, c.evidence[1]]).sort(), [
    ["pkg/slow_test.go", true, "reason: conditional: testing.Short()"],
    ["src/a.test.ts", true, "reason: conditional: process.env.CI"],
  ]);
});

test("focus and todo markers are disabled where the framework makes them so, and only there", () => {
  const jest = 'test.only("solo", () => {\n  expect(1).toBe(1);\n});\ntest.todo("later");\n';
  const node = NODE_HEAD + 'test.only("solo", () => {\n  assert.ok(1);\n});\ntest.todo("later", () => {\n  assert.ok(1);\n});\n';
  const found = scan({ "src/a.test.js": jest, "tests/n.test.mjs": node });
  assert.deepEqual(found.map((c) => [c.file, c.symbol, c.evidence[1]]), [
    ["src/a.test.js", "solo", "reason: focus: the other tests in this file do not run"],
    ["src/a.test.js", "later", "reason: todo: no body"],
  ]);
});

test("expected-failure markers are not disabled tests", () => {
  const jest = 'test.failing("known bug", () => {\n  expect(1).toBe(2);\n});\n';
  const py = 'import pytest\n\n@pytest.mark.xfail(reason="bug")\ndef test_bug():\n    assert 1 == 2\n';
  assert.deepEqual(scan({ "src/a.test.js": jest, "tests/test_bug.py": py }), []);
});

test("hollow: mock-only and tautological assertions", () => {
  const jest = 'import { run } from "./run";\ntest("mocked", () => {\n  const fn = jest.fn();\n  run(fn);\n  expect(fn).toHaveBeenCalled();\n});\n';
  const node = NODE_HEAD + 'test("same", () => {\n  assert.equal(1, 1);\n  assert.ok(true);\n});\n';
  const found = scan({ "src/run.test.js": jest, "tests/t.test.mjs": node });
  assert.deepEqual(found.map((c) => [c.symbol, c.detail]), [
    ["mocked", "only mock-interaction assertions"],
    ["same", "only tautological assertions"],
  ]);
});

test("an unknown assertion helper makes a hollow candidate suspect, and an asserting local helper is an assertion", () => {
  const unknown = NODE_HEAD + 'import { expectValid } from "./helpers.mjs";\ntest("via helper", () => {\n  expectValid(2);\n});\n';
  const local = NODE_HEAD + 'function positive(v) {\n  assert.ok(v > 0);\n}\ntest("via local", () => {\n  positive(2);\n});\n';
  const [c, ...rest] = scan({ "tests/u.test.mjs": unknown, "tests/l.test.mjs": local });
  assert.deepEqual(rest, []);
  assert.deepEqual([c.symbol, c.noisy, c.detail], ["via helper", true, "no assertion; assertion helper not recognized"]);
});

test("fixture paths and non-test files are out of scope", () => {
  const hollow = NODE_HEAD + 'test("h", () => {\n  1 + 1;\n});\n';
  assert.deepEqual(brief(scan({ "tests/fixtures/repo/a.test.mjs": hollow, "src/a.mjs": hollow, "tests/a.test.mjs": hollow })),
    [["hollow-test", "tests/a.test.mjs", "h"]]);
});
