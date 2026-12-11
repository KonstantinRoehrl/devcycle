import { test } from "node:test";
import assert from "node:assert/strict";
// The scanner imports SOURCE_EXTENSIONS from the module that lists it in SCANNERS; loading that module first is the only order that resolves the cycle.
import "../../scripts/hygiene-scanners.mjs";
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

const HOLLOW_VIA_HELPER = NODE_HEAD + 'import { runCase } from "./helpers.mjs";\n\ntest("via imported helper", () => {\n  runCase(live(1));\n});\n';
const ASSERTING_HELPER = 'import assert from "node:assert/strict";\n\nexport function runCase(v) {\n  assert.equal(v, 1);\n}\n';

test("a test calling a helper imported from a test-side module is a noisy hollow candidate, tracked or not", () => {
  for (const extra of [{ "tests/helpers.mjs": ASSERTING_HELPER }, { "tests/helpers.mjs": "export function runCase(v) {\n  return v;\n}\n" }, {}]) {
    const [c, ...rest] = scan({ "tests/h.test.mjs": HOLLOW_VIA_HELPER, ...extra });
    assert.deepEqual(rest, []);
    assert.deepEqual([c.kind, c.symbol, c.noisy, c.detail], ["hollow-test", "via imported helper", true, "no assertion; assertion helper not recognized"], JSON.stringify(extra));
  }
});

test("a test calling an imported source function whose own body asserts is a noisy hollow candidate, and one whose body does not is plainly hollow", () => {
  const test = NODE_HEAD + 'import { runCase } from "../src/lib.mjs";\n\ntest("via source helper", () => {\n  runCase(1);\n});\n';
  const [asserting] = scan({ "tests/s.test.mjs": test, "src/lib.mjs": ASSERTING_HELPER });
  assert.deepEqual([asserting.noisy, asserting.detail], [true, "no assertion; assertion helper not recognized"]);
  const [plain] = scan({ "tests/s.test.mjs": test, "src/lib.mjs": "export function runCase(v) {\n  return v;\n}\n" });
  assert.deepEqual([plain.noisy, plain.detail], [undefined, "no assertion"]);
});

test("a named import from node:assert and a supertest expect chain are assertions", () => {
  const named = 'import { test } from "node:test";\nimport { strictEqual, ok as truthy } from "node:assert/strict";\nimport { add } from "../src/add.mjs";\n\n'
    + 'test("named", () => {\n  strictEqual(add(1, 2), 3);\n});\n\ntest("aliased", () => {\n  truthy(add(1, 2));\n});\n';
  const supertest = 'import request from "supertest";\nimport { app } from "./app";\n\ntest("serves", async () => {\n  await request(app)\n    .get("/")\n    .expect(200);\n});\n';
  assert.deepEqual(scan({ "tests/n.test.mjs": named, "src/app.test.js": supertest }), []);
});

test("equal operands that call something are a determinism check, not a tautology", () => {
  const same = NODE_HEAD + 'import { hash } from "../src/hash.mjs";\n\ntest("deterministic", () => {\n  assert.equal(hash(1).digest, hash(1).digest);\n});\n\n'
    + 'test("constant", () => {\n  assert.equal(1, 1);\n});\n';
  assert.deepEqual(scan({ "tests/d.test.mjs": same }).map((c) => [c.symbol, c.detail]), [["constant", "only tautological assertions"]]);
});

test("fixture paths and non-test files are out of scope", () => {
  const hollow = NODE_HEAD + 'test("h", () => {\n  1 + 1;\n});\n';
  assert.deepEqual(brief(scan({ "tests/fixtures/repo/a.test.mjs": hollow, "src/a.mjs": hollow, "tests/a.test.mjs": hollow })),
    [["hollow-test", "tests/a.test.mjs", "h"]]);
});

const scanWith = (files, toolCandidates) =>
  testHygiene.scan({ files: Object.keys(files), read: (f) => files[f] ?? null, blame: () => null, now: NOW, config: {}, toolCandidates, repoRoot: "/nowhere" });

const MATH = {
  "src/math.mjs": "export function add(a, b) {\n  return a + b;\n}\nexport function gone() {\n  return 0;\n}\n/** @deprecated use add */\nexport function plus(a, b) {\n  return a + b;\n}\n"
    + "/** @deprecated use add */\nexport function sum(a, b) {\n  return a + b;\n}\nexport const LIMIT = 5;\n",
  "src/app.mjs": 'import { add, sum } from "./math.mjs";\nconsole.log(add(1, 2), sum(1, 2));\n',
  "tests/math.test.mjs": NODE_HEAD + 'import { LIMIT, add, gone, plus, sum } from "../src/math.mjs";\n\n'
    + 'test("adds small", () => {\n  const n = add(1, 2);\n  assert.equal(n, 3);\n});\n\n'
    + 'test("adds", () => {\n  const total = add(1, 2);\n  assert.equal(total, 3);\n  assert.equal(add(2, 2), 4);\n});\n\n'
    + 'test("gone", () => {\n  assert.equal(gone(), 0);\n});\n\n'
    + 'test("plus", () => {\n  assert.equal(plus(1, 1), 2);\n});\n\n'
    + 'test("sum", () => {\n  assert.equal(sum(1, 1), 2);\n});\n\n'
    + 'test("limit", () => {\n  assert.equal(LIMIT, 5);\n});\n',
};
const GONE = { id: "knip:src/math.mjs:4:gone", kind: "dead-code", file: "src/math.mjs", line: 4, symbol: "gone", noisy: false };

test("redundant, obsolete, legacy and restated-constant tests, and nothing for a live deprecated subject", () => {
  const found = scanWith(MATH, [GONE]);
  assert.deepEqual(found.map((c) => [c.kind, c.symbol]), [
    ["redundant-test", "adds small"], ["obsolete-test", "gone"], ["legacy-test", "plus"], ["hollow-test", "limit"],
  ]);
  const [redundant, obsolete, legacy, hollow] = found;
  assert.deepEqual(redundant.evidence, ["superset: tests/math.test.mjs#adds (line 10)"]);
  assert.equal(redundant.anchor, "redundant tests/math.test.mjs#adds small");
  assert.deepEqual([obsolete.links, obsolete.noisy], [[GONE.id], false]);
  assert.deepEqual([legacy.anchor, legacy.detail], ["legacy src/math.mjs#plus", "plus in src/math.mjs is deprecated and only tests use it"]);
  assert.equal(hollow.detail, "only restates constants of the subject module");
});

test("an obsolete test inherits its subject's noise, and a spawned dead script makes its tests obsolete", () => {
  const [noisy] = scanWith(MATH, [{ ...GONE, noisy: true }]).filter((c) => c.kind === "obsolete-test");
  assert.equal(noisy.noisy, true);
  const spawned = NODE_HEAD + 'import { spawnSync } from "node:child_process";\n\ntest("runs", () => {\n  assert.equal(spawnSync("node", ["scripts/run.mjs"]).status, 0);\n});\n';
  const dead = { id: "knip:scripts/run.mjs:0:", kind: "dead-code", file: "scripts/run.mjs", line: null, symbol: null, noisy: false };
  const found = scanWith({ "scripts/run.mjs": "console.log(1);\n", "tests/run.test.mjs": spawned }, [dead]);
  assert.deepEqual(found.map((c) => [c.kind, c.symbol, c.links]), [["obsolete-test", "runs", [dead.id]]]);
});

test("a test with no subject is never redundant, obsolete or legacy", () => {
  const files = { "tests/none.test.mjs": NODE_HEAD + 'test("a", () => {\n  assert.ok(1);\n});\n\ntest("b", () => {\n  assert.ok(1);\n  assert.ok(2);\n});\n' };
  assert.deepEqual(scanWith(files, [GONE]), []);
});

test("a python test calling a helper imported from a sibling test module is a noisy hollow candidate", () => {
  const py = "from .helpers import run_case\nfrom app.add import add\n\n\ndef test_via_helper():\n    run_case(add(1, 2))\n";
  const [c, ...rest] = scan({ "tests/test_h.py": py, "tests/helpers.py": "def run_case(v):\n    assert v == 3\n", "app/add.py": "def add(a, b):\n    return a + b\n" });
  assert.deepEqual(rest, []);
  assert.deepEqual([c.symbol, c.noisy, c.detail], ["test_via_helper", true, "no assertion; assertion helper not recognized"]);
});
