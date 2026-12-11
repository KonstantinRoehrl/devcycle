import { test } from "node:test";
import assert from "node:assert/strict";
import { FRAMEWORKS, extractTestUnits, isTautology, resolveSubjects } from "../../scripts/hygiene-test-units.mjs";
import { ROWS, SOURCES } from "./test-hygiene-fixture.mjs";

test("every framework row is sourced, and the rows are the pinned set", () => {
  assert.deepEqual(FRAMEWORKS.map((f) => f.id), ROWS.map((r) => r.id));
  for (const f of FRAMEWORKS) assert.ok(f.docs.length > 0 && f.docs.every((u) => u.startsWith("https://")), f.id);
});

for (const row of ROWS) {
  test(`${row.id}: one skipped, one hollow and one asserting test`, () => {
    const units = extractTestUnits(row.file, row.text).filter((u) => u.kind === "test");
    assert.deepEqual(units.map((u) => u.name), row.names);
    assert.ok(units.every((u) => u.framework === row.id), JSON.stringify(units.map((u) => u.framework)));
    const [skipped, hollow, asserts] = units;
    assert.ok(skipped.disabled, "the first test is disabled");
    assert.equal(skipped.disabled.reason, row.reason);
    assert.equal(skipped.disabled.conditional, false);
    assert.equal(hollow.disabled, null);
    assert.deepEqual(hollow.assertions, []);
    assert.equal(asserts.disabled, null);
    assert.ok(asserts.assertions.length > 0, "the asserting test has an assertion");
  });
}

test("a file matching no framework row has no units", () => {
  assert.deepEqual(extractTestUnits("src/add.rb", "def test_x; end\n"), []);
  assert.deepEqual(extractTestUnits("src/Plain.java", "public class Plain { void x() {} }\n"), []);
});

test("a disabled describe is a group unit carrying the marker", () => {
  const units = extractTestUnits("a.test.js", 'describe.skip("later", () => {\n  test("x", () => { expect(1).toBe(1); });\n});\n');
  const group = units.find((u) => u.kind === "group");
  assert.deepEqual([group.name, group.disabled.line], ["later", 1]);
  assert.equal(units.find((u) => u.kind === "test").group, "later");
});

const tree = (files) => ({ files: Object.keys(files), read: (f) => files[f] ?? null });

for (const row of ROWS) {
  test(`${row.id}: every test's subject is the symbol it imports from source`, () => {
    const files = { ...SOURCES, [row.file]: row.text };
    const units = resolveSubjects(row.file, row.text, extractTestUnits(row.file, row.text), tree(files)).filter((u) => u.kind === "test");
    assert.deepEqual(units.map((u) => u.subjects), units.map(() => [row.subject]));
    assert.ok(units.every((u) => u.fileSubjects.length === 0));
  });
}

test("subjects leave out unused imports and helpers from test files", () => {
  const text = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add, unused as u } from "../src/math.mjs";\n'
    + 'import { h } from "./helpers.mjs";\n\ntest("adds", () => {\n  h();\n  assert.equal(add(1, 2), 3);\n});\n';
  const files = { "src/math.mjs": "export function add() {}\nexport const unused = 1;\n", "tests/helpers.mjs": "export function h() {}\n", "tests/m.test.mjs": text };
  const [unit] = resolveSubjects("tests/m.test.mjs", text, extractTestUnits("tests/m.test.mjs", text), tree(files));
  assert.deepEqual(unit.subjects, [{ symbol: "add", file: "src/math.mjs" }]);
});

test("a script the test file spawns is a file-level subject", () => {
  const text = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { spawnSync } from "node:child_process";\nimport { join } from "node:path";\n\n'
    + 'const SCRIPT = join(import.meta.dirname, "..", "scripts", "run.mjs");\n\ntest("runs", () => {\n  assert.equal(spawnSync("node", [SCRIPT]).status, 0);\n});\n';
  const files = { "scripts/run.mjs": "console.log(1);\n", "scripts/other.mjs": "console.log(2);\n", "tests/run.test.mjs": text };
  const [unit] = resolveSubjects("tests/run.test.mjs", text, extractTestUnits("tests/run.test.mjs", text), tree(files));
  assert.deepEqual([unit.subjects, unit.fileSubjects], [[], ["scripts/run.mjs"]]);
});

test("a tautology is identical operands without a call in either", () => {
  for (const line of ["assert.equal(x, x);", "assert.equal(1, 1);", "assert.ok(true);", "expect(a.b).toBe(a.b);", "assert x == x"]) assert.equal(isTautology(line), true, line);
  for (const line of ["assert.equal(f(1), f(1));", "assert.equal(hashTree(d).digest, hashTree(d).digest);", "expect(f()).toBe(f());", "assert f(1) == f(1)", "assert.equal(x, y);"]) assert.equal(isTautology(line), false, line);
  assert.equal(isTautology('assert.equal("a(b", "a(b");'), true);
});

test("a unit that reaches a source module as a namespace, a whole-module require or a dynamic import has an unresolved subject set", () => {
  const head = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/math.mjs";\n';
  const body = (call) => `\ntest("t", () => {\n  assert.equal(${call}, 3);\n});\n\ntest("plain", () => {\n  assert.equal(add(1, 2), 3);\n});\n`;
  const sources = { "src/math.mjs": "export function add() {}\n", "src/live.mjs": "export function f() {}\n", "src/live.cjs": "module.exports = {};\n" };
  const cases = {
    namespace: [head + 'import * as live from "../src/live.mjs";\n' + body("live.f(add(1, 2))")],
    require: [head + 'const live = require("../src/live.cjs");\n' + body("live.f(add(1, 2))")],
    dynamic: [head + 'const live = await import("../src/live.mjs");\n' + body("live.f(add(1, 2))")],
    "destructured dynamic": [head + 'const { f } = await import("../src/live.mjs");\n' + body("f(add(1, 2))")],
    "renamed destructured dynamic": [head + 'const { f: live } = await import("../src/live.mjs");\n' + body("live(add(1, 2))")],
    inline: [head + body('(await import("../src/live.mjs")).f(add(1, 2))')],
    "inline require": [head + body('require("../src/live.cjs").f(add(1, 2))')],
  };
  for (const [name, [text]] of Object.entries(cases)) {
    const file = "tests/u.test.mjs";
    const units = resolveSubjects(file, text, extractTestUnits(file, text), tree({ ...sources, [file]: text })).filter((u) => u.kind === "test");
    assert.deepEqual(units.map((u) => u.unresolved), [true, false], name);
    assert.deepEqual(units[0].subjects, [{ symbol: "add", file: "src/math.mjs" }], `${name}: named subjects are still listed`);
  }
  const unusedLocal = head + 'const { f } = await import("../src/live.mjs");\n' + body("add(1, 2)");
  const unused = resolveSubjects("tests/u.test.mjs", unusedLocal, extractTestUnits("tests/u.test.mjs", unusedLocal), tree({ ...sources, "tests/u.test.mjs": unusedLocal }));
  assert.ok(unused.filter((u) => u.kind === "test").every((u) => u.unresolved === false), "a destructured local the unit never mentions leaves it resolved");
  const text = head + 'import * as path from "node:path";\nconst fs = require("node:fs");\n' + body("path.join(String(add(1, 2)))");
  const units = resolveSubjects("tests/u.test.mjs", text, extractTestUnits("tests/u.test.mjs", text), tree({ ...sources, "tests/u.test.mjs": text }));
  assert.ok(units.filter((u) => u.kind === "test").every((u) => u.unresolved === false), "a namespace of a node builtin is not a source module");
});

const GO_SUBTESTS = 'package pkg\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) {\n\tt.Run("small", func(t *testing.T) {\n\t\tif Add(1, 2) != 3 {\n\t\t\tt.Error("bad")\n\t\t}\n\t})\n\tt.Run("empty", func(t *testing.T) {\n\t\tAdd(0, 0)\n\t})\n}\n';
const spans = (file, text) => extractTestUnits(file, text).map((u) => [u.name, u.line, u.endLine]);

test("a unit reports the first and last line it spans", () => {
  assert.deepEqual(spans("a.test.js", 'test("a", () => {\n  expect(1).toBe(1);\n  expect(2).toBe(2);\n});\ntest("b", () => { expect(1).toBe(1); });\n'), [["a", 1, 4], ["b", 5, 5]]);
  assert.deepEqual(spans("test_a.py", "def test_a():\n    assert 1\n    assert 2\n\n\ndef test_b():\n    assert 1\n"), [["test_a", 1, 3], ["test_b", 6, 7]]);
  assert.deepEqual(spans("add_test.go", GO_SUBTESTS), [["TestAdd", 5, 14], ["small", 6, 10], ["empty", 11, 13]]);
  const skipped = 'import pytest\n\npytestmark = pytest.mark.skip(reason="later")\n\n\ndef test_a():\n    assert 1\n';
  assert.deepEqual(extractTestUnits("test_m.py", skipped).filter((u) => u.kind === "group").map((u) => [u.line, u.endLine]), [[1, 7]], "a module-level group ends on the file's last line, not the empty one after it");
});

test("a t.Run call inside a Go test is a test unit of its own", () => {
  const units = extractTestUnits("add_test.go", GO_SUBTESTS);
  assert.deepEqual(units.map((u) => [u.kind, u.name]), [["test", "TestAdd"], ["test", "small"], ["test", "empty"]]);
  assert.deepEqual(units.map((u) => u.assertions.length > 0), [true, true, false]);
});

test("a commented-out assertion is not an assertion, in each language that has line comments", () => {
  const js = 'test("c", () => {\n  // expect(1).toBe(2);\n  run();\n});\n';
  const py = "def test_c():\n    # assert 1 == 2\n    run()\n";
  const go = 'package pkg\n\nimport "testing"\n\nfunc TestC(t *testing.T) {\n\t// t.Error("bad")\n\trun()\n}\n';
  for (const [file, text] of [["a.test.js", js], ["test_c.py", py], ["c_test.go", go]]) {
    const [unit] = extractTestUnits(file, text).filter((u) => u.kind === "test");
    assert.deepEqual(unit.assertions, [], file);
  }
});

test("an xunit Theory is a test and a skipped Theory is disabled", () => {
  const text = 'using Xunit;\n\npublic class T\n{\n    [Theory]\n    [InlineData(1)]\n    public void Param(int x)\n    {\n        Assert.Equal(1, x);\n    }\n\n'
    + '    [Theory(Skip = "flaky")]\n    public void Off(int x)\n    {\n        Assert.Equal(1, x);\n    }\n}\n';
  const units = extractTestUnits("T.cs", text).filter((u) => u.kind === "test");
  assert.deepEqual(units.map((u) => [u.name, u.framework, u.disabled?.reason ?? null]), [["Param", "xunit", null], ["Off", "xunit", "flaky"]]);
});
