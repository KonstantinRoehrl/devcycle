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
