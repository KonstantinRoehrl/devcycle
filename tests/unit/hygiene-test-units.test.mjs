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

// A tracked-file list whose every array walk is counted, so a test asserts on the work a scan does rather than on elapsed time.
function countedFiles(paths) {
  const files = [...paths];
  const walks = { count: 0 };
  for (const name of ["filter", "find", "findIndex", "some", "every", "includes", "indexOf", "map", "flatMap", "forEach", "reduce"]) {
    const original = Array.prototype[name];
    files[name] = (...args) => { walks.count++; return original.apply(files, args); };
  }
  files[Symbol.iterator] = () => { walks.count++; return Array.prototype[Symbol.iterator].call(files); };
  return { files, walks };
}

const PACKAGES = { js: ["react", "lodash", "zod", "express", "chalk", "yargs", "dayjs", "axios"], py: ["os", "json", "typing", "pathlib", "re", "sys", "numpy", "requests"] };

function scanWalks(lang, testFileCount) {
  const sources = Array.from({ length: 30 }, (_, i) => (lang === "js" ? `src/mod${i}.js` : `src/mod${i}.py`));
  const tests = Array.from({ length: testFileCount }, (_, i) => (lang === "js" ? `tests/t${i}.test.js` : `tests/test_t${i}.py`));
  const texts = Object.fromEntries(tests.map((f) => [f, lang === "js"
    ? `${PACKAGES.js.map((p) => `import ${p} from "${p}";`).join("\n")}\nimport { thing } from "../src/mod1.js";\ntest("t", () => { thing(); });\n`
    : `${PACKAGES.py.map((p) => `import ${p}`).join("\n")}\nfrom ${PACKAGES.py[0]} import path\n\ndef test_t():\n    path()\n`]));
  const { files, walks } = countedFiles([...sources, ...tests]);
  const read = (f) => texts[f] ?? "";
  for (const file of tests) resolveSubjects(file, texts[file], extractTestUnits(file, texts[file]), { files, read });
  return walks.count;
}

for (const lang of ["js", "py"]) {
  test(`${lang}: resolving the same packages in more test files walks the tracked-file list no more often`, () => {
    const few = scanWalks(lang, 2);
    const many = scanWalks(lang, 40);
    assert.ok(many <= few, `${many} walks for 40 test files against ${few} for 2`);
    assert.ok(many < 40, `${many} walks for 40 test files`);
  });
}

test("a specifier resolves to the same helper target as before the lookup, for every shape", () => {
  const pass = "export function helper() { return 1; }\n";
  const asserts = "export function helper() { expect(1).toBe(1); }\n";
  const files = {
    "src/util.js": pass, "src/util.mjs": asserts, "src/bare.js": pass, "src/lib/index.js": asserts,
    "a/pkg/mod.js": pass, "b/pkg/mod.js": asserts, "x/shared/dup.js": asserts, "y/shared/dup.js": pass,
    "tests/helpers/fixture.js": pass, "src/dir/index.ts": pass, "src/dir/index.js": asserts,
  };
  // A call to `helper` is recognised as a possible assertion when its target is a source file that asserts, a test-side module or a package nothing tracked backs.
  const reachable = {
    "./util": false, "./util.js": false, "./util.mjs": true, "./bare": false, "./lib": true, "./lib/index.js": true,
    "./missing": false, "./helpers/fixture": false, "./dir": true,
    "pkg/mod": false, "shared/dup": true, "helpers/fixture": true, "zod": true, "@/util": false, "node:fs": false, "vitest": false,
  };
  for (const [spec, expected] of Object.entries(reachable)) {
    const file = "src/app.test.mjs";
    const text = `import { helper } from "${spec}";\ntest("t", () => { helper(); });\n`;
    const [unit] = resolveSubjects(file, text, extractTestUnits(file, text), tree({ ...files, [file]: text })).filter((u) => u.kind === "test");
    assert.equal(unit.unknownHelpers.includes("helper"), expected, spec);
  }
});

test("a Python module resolves to the same helper target as before the lookup, for every shape", () => {
  const pass = "def helper():\n    return 1\n";
  const asserts = "def helper():\n    assert 1 == 1\n";
  const files = {
    "a/pkg/mod.py": pass, "b/pkg/mod.py": asserts, "x/shared/dup.py": asserts, "y/shared/dup.py": pass, "tests/support.py": pass,
    "src/rel.py": pass, "src/sub/__init__.py": asserts, "src/sub/leaf.py": pass, "src/pk/__init__.py": pass, "src/pk/leaf.py": asserts,
  };
  const reachable = [
    ["pkg.mod", "helper", false], ["shared.dup", "helper", true], ["support", "helper", true], ["os", "path", false], ["json", "dumps", false],
    [".rel", "helper", false], [".sub", "helper", true], [".missing", "helper", false], [".", "rel", false], [".", "missing", false],
    ["pk", "leaf", true], [".pk", "leaf", true],
  ];
  for (const [mod, name, expected] of reachable) {
    const file = "src/test_app.py";
    const text = `from ${mod} import ${name}\n\ndef test_t():\n    ${name}()\n`;
    const [unit] = resolveSubjects(file, text, extractTestUnits(file, text), tree({ ...files, [file]: text })).filter((u) => u.kind === "test");
    assert.equal(unit.unknownHelpers.includes(name), expected, `from ${mod} import ${name}`);
  }
});

test("a tracked file added to the list after a resolution is seen by the next one", () => {
  const file = "src/app.test.js";
  const text = 'import { helper } from "pkg/mod";\ntest("t", () => { helper(); });\n';
  const contents = { [file]: text, "a/pkg/mod.js": "export function helper() { return 1; }\n", "b/pkg/mod.js": "export function helper() { expect(1).toBe(1); }\n" };
  const files = [file];
  const read = (f) => contents[f] ?? null;
  const helperCalled = () => resolveSubjects(file, text, extractTestUnits(file, text), { files, read }).find((u) => u.kind === "test").unknownHelpers.includes("helper");
  assert.equal(helperCalled(), true, "a package nothing tracked backs is unreadable");
  files.push("b/pkg/mod.js");
  assert.equal(helperCalled(), true, "the asserting match is found");
  files.push("a/pkg/mod.js");
  assert.equal(helperCalled(), false, "the earlier path now wins and does not assert");
});

test("a helper reached through a cycle of source modules ends the walk, and each source file is read once however many tests reach it", () => {
  const file = "tests/cycle.test.mjs";
  const body = Array.from({ length: 5 }, (_, i) => `test("t${i}", () => { outer(${i}); });\n`).join("");
  const text = `import { outer } from "../src/a.mjs";\n\n${body}`;
  const contents = {
    [file]: text,
    "src/a.mjs": 'import { b } from "./b.mjs";\n\nexport function outer(v) {\n  b(v);\n}\n',
    "src/b.mjs": 'import { outer } from "./a.mjs";\nimport { leaf } from "./c.mjs";\n\nexport function b(v) {\n  outer(v);\n  leaf(v);\n}\n',
    "src/c.mjs": "export function leaf(v) {\n  expect(v).toBe(1);\n}\n",
  };
  const reads = new Map();
  const read = (f) => { reads.set(f, (reads.get(f) ?? 0) + 1); return contents[f] ?? null; };
  const units = resolveSubjects(file, text, extractTestUnits(file, text), { files: Object.keys(contents), read }).filter((u) => u.kind === "test");
  assert.deepEqual(units.map((u) => u.unknownHelpers), units.map(() => ["outer"]));
  for (const path of ["src/a.mjs", "src/b.mjs", "src/c.mjs"]) assert.equal(reads.get(path), 1, `${path} read ${reads.get(path)} times`);
});

test("an imported helper named other than by a call is a helper the unit uses", () => {
  const file = "tests/ref.test.mjs";
  const contents = { "src/lib.mjs": "export function runCase(v) {\n  expect(v).toBe(1);\n}\n" };
  const helpers = (body) => {
    const text = `import { runCase } from "../src/lib.mjs";\n\ntest("t", () => {\n  ${body}\n});\n`;
    const [unit] = resolveSubjects(file, text, extractTestUnits(file, text), { files: [file, ...Object.keys(contents)], read: (f) => contents[f] ?? null }).filter((u) => u.kind === "test");
    return unit.unknownHelpers;
  };
  for (const use of ["[1].forEach(runCase);", "const r = runCase;\n  r(1);", "runCase.call(null, 1);", "runCase(1);"]) assert.deepEqual(helpers(use), ["runCase"], use);
  for (const none of ['const label = "runCase";', "// runCase is covered elsewhere", "const x = 1;"]) assert.deepEqual(helpers(none), [], none);
});
