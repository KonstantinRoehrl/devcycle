import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { testHygiene } from "../../scripts/hygiene-scanners-tests.mjs";
import { ROWS } from "./test-hygiene-fixture.mjs";
import "./helpers.mjs";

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
const kindsOf = (found) => found.map((c) => c.kind);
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

const SPAWN_TEST = NODE_HEAD + 'import { spawnSync } from "node:child_process";\n\ntest("runs", () => {\n  assert.equal(spawnSync("node", ["scripts/run.mjs"]).status, 0);\n});\n';
const RUN_DEAD = { id: "knip:scripts/run.mjs:0:", kind: "dead-code", file: "scripts/run.mjs", line: null, symbol: null, noisy: false };
const RUN_FILES = (more = {}) => ({ "scripts/run.mjs": "console.log(1);\n", "tests/run.test.mjs": SPAWN_TEST, ...more });

test("a script a test spawns is live when a source file, a package script or a CI workflow still runs it, whatever the dead-code tool says of the whole file", () => {
  const runners = {
    "a workflow step naming the path": { ".github/workflows/ci.yml": "jobs:\n  b:\n    steps:\n      - run: node scripts/run.mjs\n" },
    "a workflow step naming the basename": { ".github/workflows/ci.yml": "      - run: cd scripts && node run.mjs\n" },
    "a script argument in a source file": { "src/cli.mjs": 'import { spawnSync } from "node:child_process";\nspawnSync("node", ["scripts/run.mjs"]);\n' },
    "an import": { "scripts/main.mjs": 'import "./run.mjs";\n' },
    "an extensionless import": { "scripts/main.mjs": 'import "./run";\n' },
    "a package script": { "package.json": '{"scripts":{"run":"node ./scripts/run.mjs"}}\n' },
    "a CircleCI step": { ".circleci/config.yml": "jobs:\n  build:\n    steps:\n      - run: node scripts/run.mjs\n" },
    "a Jenkinsfile stage": { Jenkinsfile: "pipeline {\n  stages {\n    stage('x') { steps { sh 'node scripts/run.mjs' } }\n  }\n}\n" },
    "a composite action step": { ".github/actions/setup/action.yml": "runs:\n  using: composite\n  steps:\n    - run: node scripts/run.mjs\n      shell: bash\n" },
    "an Azure Pipelines step": { "azure-pipelines.yml": "steps:\n  - script: node scripts/run.mjs\n" },
    "a justfile recipe": { justfile: "check:\n    node scripts/run.mjs\n" },
    "a Dockerfile step": { Dockerfile: "FROM node:22\nRUN node scripts/run.mjs\n" },
    "a Taskfile task": { "Taskfile.yml": "tasks:\n  check:\n    cmds:\n      - node scripts/run.mjs\n" },
    "an extensionless launcher": { "bin/run": "#!/usr/bin/env node\nawait import(\"../scripts/run.mjs\");\n" },
  };
  for (const [name, more] of Object.entries(runners)) assert.deepEqual(kindsOf(scanWith(RUN_FILES(more), [RUN_DEAD])), [], name);
});

test("a script only tests, docs, its own text or a look-alike name mention is still dead, and so is its spawning test", () => {
  const mentions = {
    nothing: {},
    "a doc": { "README.md": "Run node scripts/run.mjs by hand.\n" },
    "another test-side file": { "tests/helper.mjs": 'export const RUN = "scripts/run.mjs";\n' },
    "a text document": { "docs/usage.txt": "Run node scripts/run.mjs by hand.\n" },
    "a vendored script": { "vendor/ci/run.sh": "node scripts/run.mjs\n" },
    "a generated config": { "dist/ci.yml": "      - run: node scripts/run.mjs\n" },
    "its own text": { "scripts/run.mjs": "// scripts/run.mjs\nconsole.log(1);\n" },
    "a look-alike name": { ".github/workflows/ci.yml": "      - run: node scripts/rerun.mjs && node scripts/run.mjs.bak\n" },
  };
  for (const [name, more] of Object.entries(mentions)) assert.deepEqual(kindsOf(scanWith(RUN_FILES(more), [RUN_DEAD])), ["obsolete-test"], name);
});

const UTIL_SRC = "export default function util() {\n  return 1;\n}\n";
const UTIL_TEST = NODE_HEAD + 'import util from "../src/util.mjs";\n\ntest("util", () => {\n  assert.equal(util(), 1);\n});\n';
const UTIL_DEAD = { id: "knip:src/util.mjs:1:default", kind: "dead-code", file: "src/util.mjs", line: 1, symbol: "default", noisy: false };
const UTIL_FILES = (more = {}) => ({ "src/util.mjs": UTIL_SRC, "tests/util.test.mjs": UTIL_TEST, ...more });

test("a default export another module imports is live, in every import shape", () => {
  const importers = {
    "a default import": { "src/cli.mjs": 'import util from "./util.mjs";\nutil();\n' },
    "a default and a named import": { "src/cli.mjs": 'import util, { other } from "./util.mjs";\nutil(other);\n' },
    "a default imported by name": { "src/cli.mjs": 'import { default as util } from "./util.mjs";\nutil();\n' },
    "an extensionless import": { "src/cli.mjs": 'import util from "./util";\nutil();\n' },
    "an import from another directory": { "lib/cli.mjs": 'import util from "../src/util.mjs";\nutil();\n' },
    "an alias import": { "lib/cli.mjs": 'import util from "@/src/util.mjs";\nutil();\n' },
    "a default re-export": { "src/index.mjs": 'export { default } from "./util.mjs";\n' },
    "a renamed default re-export": { "src/index.mjs": 'export { default as util } from "./util.mjs";\n' },
    "a whole-module require": { "src/cli.cjs": 'const util = require("./util.mjs");\nutil();\n' },
    "a dynamic import": { "src/cli.mjs": 'const util = (await import("./util.mjs")).default;\nutil();\n' },
    "a namespace import": { "src/cli.mjs": 'import * as util from "./util.mjs";\nutil.default();\n' },
  };
  for (const [name, more] of Object.entries(importers)) assert.deepEqual(kindsOf(scanWith(UTIL_FILES(more), [UTIL_DEAD])), [], name);
});

test("a default export only tests, named imports or another directory's same-named module reach is still dead", () => {
  const importers = {
    nothing: {},
    "a named import": { "src/cli.mjs": 'import { other } from "./util.mjs";\nother();\n' },
    "another test-side file": { "tests/helper.mjs": 'import util from "../src/util.mjs";\nexport default util;\n' },
    "the same name in another directory": { "lib/cli.mjs": 'import util from "./util.mjs";\nutil();\n' },
    "a look-alike name": { "src/cli.mjs": 'import util from "./util-extra.mjs";\nutil();\n' },
  };
  for (const [name, more] of Object.entries(importers)) assert.deepEqual(kindsOf(scanWith(UTIL_FILES(more), [UTIL_DEAD])), ["obsolete-test"], name);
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

const LIB = "export function helper() {\n  return 1;\n}\nexport function main() {\n  return helper();\n}\n";
const LIB_TEST = NODE_HEAD + 'import { helper } from "../src/lib.mjs";\n\ntest("helper", () => {\n  assert.equal(helper(), 1);\n});\n';
const HELPER = { id: "dead-export-check:src/lib.mjs:1:helper", kind: "test-only-code", file: "src/lib.mjs", line: 1, symbol: "helper", noisy: false };

test("a symbol production code still calls is live, however the checker classed it, and its test is not obsolete", () => {
  const files = { "src/lib.mjs": LIB, "src/cli.mjs": 'import { main } from "./lib.mjs";\nmain();\n', "tests/lib.test.mjs": LIB_TEST };
  assert.deepEqual(scanWith(files, [HELPER]), []);
  const unreferenced = { ...files, "src/lib.mjs": "export function helper() {\n  return 1;\n}\n" };
  assert.deepEqual(kindsOf(scanWith(unreferenced, [HELPER])), ["obsolete-test"]);
});

test("a reference in a test file or in the declaration's own line does not make the subject live", () => {
  const files = { "src/lib.mjs": "export function helper() {\n  return 1;\n}\n", "tests/lib.test.mjs": LIB_TEST, "tests/other.test.mjs": LIB_TEST };
  assert.deepEqual(kindsOf(scanWith(files, [HELPER])), ["obsolete-test", "obsolete-test"]);
});

const DEAD_SRC = "export function deadFn() {\n  return 1;\n}\n";
const DEAD = { id: "knip:src/dead.mjs:1:deadFn", kind: "dead-code", file: "src/dead.mjs", line: 1, symbol: "deadFn", noisy: false };
const LIVE_SRC = "export function f(v) {\n  return v;\n}\n";
const NAMESPACE_BODY = 'test("namespaced", () => {\n  assert.equal(live.f(deadFn()), 1);\n});\n';

test("a test that reaches a module through a namespace, a whole-module require or a dynamic import has no resolved subjects", () => {
  const dead = 'import { deadFn } from "../src/dead.mjs";\n';
  const variants = {
    namespace: dead + 'import * as live from "../src/live.mjs";\n',
    require: dead + 'const live = require("../src/live.cjs");\n',
    dynamic: dead + 'const live = await import("../src/live.mjs");\n',
    destructured: dead + 'const { f } = await import("../src/live.mjs");\n',
    inline: dead + NAMESPACE_BODY.replace("live.f", '(await import("../src/live.mjs")).f'),
  };
  for (const [name, head] of Object.entries(variants)) {
    const body = name === "inline" ? "" : name === "destructured" ? NAMESPACE_BODY.replace("live.f", "f") : NAMESPACE_BODY;
    const files = { "src/dead.mjs": DEAD_SRC, "src/live.mjs": LIVE_SRC, "src/live.cjs": LIVE_SRC, "tests/n.test.mjs": NODE_HEAD + head + "\n" + body };
    assert.deepEqual(scanWith(files, [DEAD]), [], name);
  }
  const plain = { "src/dead.mjs": DEAD_SRC, "tests/n.test.mjs": NODE_HEAD + dead + "\n" + NAMESPACE_BODY.replace("live.f(deadFn())", "deadFn()") };
  assert.deepEqual(kindsOf(scanWith(plain, [DEAD])), ["obsolete-test"], "the same test without the namespace is obsolete");
});

test("a test with an unresolved subject set is never legacy or compared for redundancy", () => {
  const src = "/** @deprecated use add */\nexport function plus(a, b) {\n  return a + b;\n}\n";
  const head = NODE_HEAD + 'import { plus } from "../src/plus.mjs";\nimport * as live from "../src/live.mjs";\n\n';
  const big = 'test("big", () => {\n  const n = live.f(1);\n  assert.equal(n, 1);\n  assert.equal(plus(1, 1), 2);\n  assert.equal(plus(2, 2), 4);\n});\n';
  const small = 'test("small", () => {\n  assert.equal(plus(1, 1), 2);\n});\n';
  const files = { "src/plus.mjs": src, "src/live.mjs": LIVE_SRC, "tests/p.test.mjs": head + big + "\n" + small };
  assert.deepEqual(kindsOf(scanWith(files, [])), ["legacy-test"], "only the test that names plus alone is legacy; big stays unresolved");
  const redundant = { ...files, "src/plus.mjs": "export function plus(a, b) {\n  return a + b;\n}\n" };
  assert.deepEqual(scanWith(redundant, []), [], "an unresolved test is neither the subset nor the superset");
});

const JS_LEGACY = (src) => ({ "src/old.mjs": src, "tests/old.test.mjs": NODE_HEAD + 'import { fresh, old } from "../src/old.mjs";\n\ntest("old", () => {\n  assert.equal(old(), 1);\n});\n\ntest("fresh", () => {\n  assert.equal(fresh(), 2);\n});\n' });
const legacyNames = (files) => scanWith(files, []).filter((c) => c.kind === "legacy-test").map((c) => c.symbol);

test("a deprecation marker counts only for the declaration it sits directly above", () => {
  assert.deepEqual(legacyNames(JS_LEGACY("/** @deprecated */\nexport function old() {\n  return 1;\n}\nexport function fresh() {\n  return 2;\n}\n")), ["old"]);
  assert.deepEqual(legacyNames(JS_LEGACY("/** @deprecated */ export function old() { return 1; }\nexport function fresh() { return 2; }\n")), []);
  assert.deepEqual(legacyNames(JS_LEGACY("/**\n * Old way.\n * @deprecated use fresh\n */\nexport function old() {\n  return 1;\n}\nexport function fresh() {\n  return 2;\n}\n")), ["old"]);
  assert.deepEqual(legacyNames(JS_LEGACY("/** @deprecated */\n\nexport function old() {\n  return 1;\n}\nexport function fresh() {\n  return 2;\n}\n")), [], "a blank line detaches the marker");
  assert.deepEqual(legacyNames(JS_LEGACY("export function old() {\n  return 1;\n}\n// @deprecated\nexport function fresh() {\n  return 2;\n}\n")), ["fresh"]);
});

const PY_LEGACY = (src) => ({ "app/old.py": src, "tests/test_old.py": "from app.old import fresh, old\n\n\ndef test_old():\n    assert old() == 1\n\n\ndef test_fresh():\n    assert fresh() == 2\n" });

test("a python deprecation warning counts only inside the function that raises it, and a decorator only directly above it", () => {
  const warns = 'import warnings\n\n\ndef old():\n    warnings.warn("going away", DeprecationWarning)\n    return 1\n';
  assert.deepEqual(legacyNames(PY_LEGACY(warns + "\n\ndef fresh():\n    return 2\n")), ["test_old"]);
  assert.deepEqual(legacyNames(PY_LEGACY('import warnings\n\n\ndef fresh():\n    return 2\n\n\ndef old():\n    warnings.warn("going away", DeprecationWarning)\n    return 1\n')), ["test_old"]);
  assert.deepEqual(legacyNames(PY_LEGACY("def old():\n    return 1\n\n\ndef fresh():\n    return 2\n")), []);
  assert.deepEqual(legacyNames(PY_LEGACY("@deprecated\ndef old():\n    return 1\n\n\ndef fresh():\n    return 2\n")), ["test_old"]);
  assert.deepEqual(legacyNames(PY_LEGACY("@deprecated\ndef old():\n    return 1\n\ndef fresh():\n    return 2\n")), ["test_old"]);
});

const PY_CLASS = (src) => ({ "app/client.py": "import warnings\n\n\n" + src, "tests/test_client.py": "from app.client import Client\n\n\ndef test_fresh():\n    assert Client().fresh() == 2\n" });
const WARN = '        warnings.warn("going away", DeprecationWarning)\n';

test("a python class is deprecated by its own body, not by one deprecated method", () => {
  const methods = "    def old(self):\n" + WARN + "        return 1\n\n    def fresh(self):\n        return 2\n";
  assert.deepEqual(legacyNames(PY_CLASS("class Client:\n" + methods)), [], "a warning in one method deprecates that method only");
  assert.deepEqual(legacyNames(PY_CLASS("class Client:\n    def fresh(self):\n        return 2\n\n    def old(self):\n" + WARN + "        return 1\n")), [], "whichever method comes last");
  assert.deepEqual(legacyNames(PY_CLASS("class Client:\n    @deprecated(category=DeprecationWarning)\n    def old(self):\n        return 1\n\n    def fresh(self):\n        return 2\n")), [], "a decorator on a method belongs to the method");
  assert.deepEqual(legacyNames(PY_CLASS("class Client:\n    def __init__(self):\n" + WARN + "\n    def fresh(self):\n        return 2\n")), ["test_fresh"], "a constructor warning deprecates the class");
  assert.deepEqual(legacyNames(PY_CLASS("class Client:\n" + WARN.replace("        ", "    ") + "\n    def fresh(self):\n        return 2\n")), ["test_fresh"], "a class-body warning deprecates the class");
  assert.deepEqual(legacyNames(PY_CLASS("@deprecated\nclass Client:\n    def fresh(self):\n        return 2\n")), ["test_fresh"], "a decorator on the class deprecates it");
});

test("a python function is still deprecated by a warning anywhere in its body", () => {
  const files = { "app/client.py": "import warnings\n\n\ndef old():\n    def inner():\n" + WARN + "    return inner\n", "tests/test_old.py": "from app.client import old\n\n\ndef test_old():\n    assert old()\n" };
  assert.deepEqual(legacyNames(files), ["test_old"]);
});

const PAIR_SRC = "export function dead() {\n  return 1;\n}\nexport function used() {\n  return 2;\n}\n";
const PAIR_FILES = (body) => ({ "src/pair.mjs": PAIR_SRC, "src/cli.mjs": 'import { used } from "./pair.mjs";\nused();\n',
  "tests/pair.test.mjs": NODE_HEAD + 'import { dead, used } from "../src/pair.mjs";\n\ntest("pair", () => {\n' + body + "});\n" });
const PAIR_DEAD = [
  { id: "knip:src/pair.mjs:1:dead", kind: "dead-code", file: "src/pair.mjs", line: 1, symbol: "dead", noisy: false },
  { id: "knip:src/pair.mjs:4:used", kind: "test-only-code", file: "src/pair.mjs", line: 4, symbol: "used", noisy: false },
];

test("a test is obsolete only when every subject is dead: one live or unreported subject keeps it", () => {
  const both = PAIR_FILES("  assert.equal(dead(), 1);\n  assert.equal(used(), 2);\n");
  assert.deepEqual(kindsOf(scanWith(both, PAIR_DEAD)), [], "used() is still called by production code");
  assert.deepEqual(kindsOf(scanWith(both, PAIR_DEAD.slice(0, 1))), [], "used() is not reported dead at all");
  const onlyDead = PAIR_FILES("  assert.equal(dead(), 1);\n");
  assert.deepEqual(kindsOf(scanWith(onlyDead, PAIR_DEAD)), ["obsolete-test"], "the same test naming just the dead symbol is obsolete");
});

const MATH_HEAD = NODE_HEAD + 'import { add } from "../src/math.mjs";\n\n';
const MATH_SRC = { "src/math.mjs": "export function add(a, b) {\n  return a + b;\n}\n" };
const redundantNames = (body) => scanWith({ ...MATH_SRC, "tests/m.test.mjs": MATH_HEAD + body }, []).filter((c) => c.kind === "redundant-test").map((c) => c.symbol);

test("a test is redundant only when its assertions are a strict subset of one other test's, on the same subjects", () => {
  const t = (name, ...asserts) => `test("${name}", () => {\n${asserts.map((a) => `  assert.equal(add(${a}), ${a.split(", ").reduce((x, y) => x + Number(y), 0)});\n`).join("")}});\n\n`;
  assert.deepEqual(redundantNames(t("one", "1, 2") + t("two", "1, 2")), [], "equal assertion sets are not redundant");
  assert.deepEqual(redundantNames(t("small", "1, 2", "5, 5") + t("big", "1, 2", "2, 2", "3, 3")), [], "one assertion the other lacks keeps the test");
  assert.deepEqual(redundantNames(t("small", "1, 2") + t("big", "1, 2", "2, 2")), ["small"]);
});

test("a test with one mock-interaction assertion and one real assertion is not hollow", () => {
  const mixed = 'import { run } from "./run";\ntest("mixed", () => {\n  const fn = jest.fn();\n  const out = run(fn);\n  expect(fn).toHaveBeenCalled();\n  expect(out).toBe(3);\n});\n';
  assert.deepEqual(scan({ "src/run.test.js": mixed }), []);
});

test("a test restating only some of its assertions as subject constants is not hollow", () => {
  const files = { ...MATH, "tests/math.test.mjs": NODE_HEAD + 'import { LIMIT, add } from "../src/math.mjs";\n\ntest("limit and add", () => {\n  assert.equal(LIMIT, 5);\n  assert.equal(add(1, 2), 3);\n});\n' };
  assert.deepEqual(scanWith(files, []), []);
});

test("a commented-out assertion does not save a hollow test", () => {
  const files = { "tests/c.test.mjs": NODE_HEAD + 'test("commented", () => {\n  // assert.equal(1 + 1, 3);\n  run();\n});\n' };
  assert.deepEqual(scan(files).map((c) => [c.symbol, c.detail]), [["commented", "no assertion"]]);
});

test("a Go subtest is judged on its own and its parent is not", () => {
  const go = 'package pkg\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) {\n\tt.Run("small", func(t *testing.T) {\n\t\tif Add(1, 2) != 3 {\n\t\t\tt.Error("bad")\n\t\t}\n\t})\n\tt.Run("empty", func(t *testing.T) {\n\t\tAdd(0, 0)\n\t})\n}\n';
  assert.deepEqual(brief(scan({ "pkg/add_test.go": go })), [["hollow-test", "pkg/add_test.go", "empty"]]);
});

test("an xunit Theory is scanned like a Fact: hollow when it asserts nothing, disabled when skipped", () => {
  const cs = 'using Xunit;\n\npublic class T\n{\n    [Theory]\n    [InlineData(1)]\n    public void Param(int x)\n    {\n        Run(x);\n    }\n\n    [Theory(Skip = "flaky")]\n    public void Off(int x)\n    {\n        Assert.Equal(1, x);\n    }\n}\n';
  assert.deepEqual(brief(scan({ "T.Tests/T.cs": cs })), [["hollow-test", "T.Tests/T.cs", "Param"], ["disabled-test", "T.Tests/T.cs", "Off"]]);
});

const SUSPECT = "no assertion; assertion helper not recognized";
const hollowOf = (files) => scan(files).filter((c) => c.kind === "hollow-test");
const CJS_HEAD = 'const { test } = require("node:test");\n';
const ASSERTING_LIB = 'import assert from "node:assert/strict";\n\nexport function runCase(v) {\n  assert.equal(v, 1);\n}\n';
const PLAIN_LIB = "export function runCase(v) {\n  return v;\n}\n";
const viaHelper = (head, importLine, call) => `${head}${importLine}\n\ntest("via helper", () => {\n  ${call}\n});\n`;

// Every way a hollow-looking test can reach a helper whose body asserts, each as [name, files]: the sweep must call the candidate suspected, never verified.
const SUSPECT_SHAPES = {
  "namespace import of a test-side module": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import * as h from "./helpers.mjs";', "h.runCase(1);"), "tests/helpers.mjs": ASSERTING_LIB },
  "namespace import of a source module whose member asserts": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import * as h from "../src/lib.mjs";', "h.runCase(1);"), "src/lib.mjs": ASSERTING_LIB },
  "whole-module require": { "tests/h.test.cjs": viaHelper(CJS_HEAD, 'const h = require("../src/lib.cjs");', "h.runCase(1);"),
    "src/lib.cjs": 'const assert = require("node:assert");\n\nfunction runCase(v) {\n  assert.equal(v, 1);\n}\nmodule.exports = { runCase };\n' },
  "inline require member call": { "tests/h.test.cjs": viaHelper(CJS_HEAD, "", 'require("../src/lib.cjs").runCase(1);'),
    "src/lib.cjs": 'const assert = require("node:assert");\n\nfunction runCase(v) {\n  assert.equal(v, 1);\n}\nmodule.exports = { runCase };\n' },
  "default import of an asserting source function": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import runCase from "../src/lib.mjs";', "runCase(1);"),
    "src/lib.mjs": 'import assert from "node:assert/strict";\n\nexport default function runCase(v) {\n  assert.equal(v, 1);\n}\n' },
  "default import of an anonymous asserting function": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import runCase from "../src/lib.mjs";', "runCase(1);"),
    "src/lib.mjs": 'import assert from "node:assert/strict";\n\nexport default function (v) {\n  assert.equal(v, 1);\n}\n' },
  "named re-export": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { runCase } from "../src/index.mjs";', "runCase(1);"),
    "src/index.mjs": 'export { runCase } from "./lib.mjs";\n', "src/lib.mjs": ASSERTING_LIB },
  "star re-export": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { runCase } from "../src/index.mjs";', "runCase(1);"),
    "src/index.mjs": 'export * from "./lib.mjs";\n', "src/lib.mjs": ASSERTING_LIB },
  "re-export of an import": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { runCase } from "../src/index.mjs";', "runCase(1);"),
    "src/index.mjs": 'import { runCase } from "./lib.mjs";\nexport { runCase };\n', "src/lib.mjs": ASSERTING_LIB },
  "alias specifier resolving to a tracked test-side file": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { runCase } from "@/tests/helpers.mjs";', "runCase(1);"), "tests/helpers.mjs": PLAIN_LIB },
  "alias specifier resolving to a tracked asserting source file": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { runCase } from "@/src/lib.mjs";', "runCase(1);"), "src/lib.mjs": ASSERTING_LIB },
  "package specifier no tracked file backs": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { runCase } from "@acme/testing";', "runCase(1);") },
  "member call through a package import": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import * as kit from "@acme/testing";', "kit.runCase(1);") },
  "python absolute import of a tracked module": { "tests/test_h.py": "from helpers import run_case\n\n\ndef test_via_helper():\n    run_case(1)\n", "helpers.py": "def run_case(v):\n    assert v == 1\n" },
  "python module import called by member": { "tests/test_h.py": "import helpers\n\n\ndef test_via_helper():\n    helpers.run_case(1)\n", "helpers.py": "def run_case(v):\n    assert v == 1\n" },
  "python re-export through a package": { "tests/test_h.py": "from helpers import run_case\n\n\ndef test_via_helper():\n    run_case(1)\n",
    "helpers/__init__.py": "from .impl import run_case\n", "helpers/impl.py": "def run_case(v):\n    assert v == 1\n" },
  "python from-import of a tracked submodule": { "tests/test_h.py": "from pkg import helpers\n\n\ndef test_via_helper():\n    helpers.run_case(1)\n", "pkg/__init__.py": "", "pkg/helpers.py": "def run_case(v):\n    assert v == 1\n" },
  "python aliased from-import of a tracked submodule": { "tests/test_h.py": "from pkg import helpers as h\n\n\ndef test_via_helper():\n    h.run_case(1)\n", "pkg/__init__.py": "", "pkg/helpers.py": "def run_case(v):\n    assert v == 1\n" },
  "python relative from-import of a sibling module": { "tests/test_h.py": "from . import helpers\n\n\ndef test_via_helper():\n    helpers.run_case(1)\n", "tests/__init__.py": "", "tests/helpers.py": "def run_case(v):\n    assert v == 1\n" },
  "python relative from-import of a parent-package source module": { "pkg/tests/test_h.py": "from .. import helpers\n\n\ndef test_via_helper():\n    helpers.run_case(1)\n", "pkg/__init__.py": "", "pkg/helpers.py": "def run_case(v):\n    assert v == 1\n" },
  "namespace re-export": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { h } from "../src/index.mjs";', "h.runCase(1);"),
    "src/index.mjs": 'export * as h from "./lib.mjs";\n', "src/lib.mjs": ASSERTING_LIB },
  "go helper declared in a sibling test file": { "pkg/add_test.go": 'package pkg\n\nimport "testing"\n\nfunc TestVia(t *testing.T) {\n\trunCase(t, 1)\n}\n',
    "pkg/helpers_test.go": 'package pkg\n\nimport "testing"\n\nfunc runCase(t *testing.T, v int) {\n\tt.Helper()\n\tif v != 1 {\n\t\tt.Fatal("bad")\n\t}\n}\n' },
  "java static import of a tracked helper class": { "src/test/java/acme/ViaTest.java": "package acme;\n\nimport static acme.TestHelpers.runCase;\nimport org.junit.Test;\n\npublic class ViaTest {\n    @Test\n    public void viaHelper() {\n        runCase(1);\n    }\n}\n",
    "src/test/java/acme/TestHelpers.java": "package acme;\n\npublic class TestHelpers {\n    public static void runCase(int v) {\n        org.junit.Assert.assertEquals(1, v);\n    }\n}\n" },
  "java static import no tracked file backs": { "src/test/java/acme/ViaTest.java": "package acme;\n\nimport static com.vendor.kit.Cases.runCase;\nimport org.junit.Test;\n\npublic class ViaTest {\n    @Test\n    public void viaHelper() {\n        runCase(1);\n    }\n}\n" },
  "java call through an imported helper class": { "src/test/java/acme/ViaTest.java": "package acme;\n\nimport acme.support.Cases;\nimport org.junit.Test;\n\npublic class ViaTest {\n    @Test\n    public void viaHelper() {\n        Cases.runCase(1);\n    }\n}\n",
    "src/test/java/acme/support/Cases.java": "package acme.support;\n\npublic class Cases {\n    public static void runCase(int v) {\n        org.junit.Assert.assertEquals(1, v);\n    }\n}\n" },
  "rust function used from a test module file": { "tests/it.rs": "mod common;\nuse common::run_case;\n\n#[test]\nfn via_helper() {\n    run_case(1);\n}\n",
    "tests/common/mod.rs": "pub fn run_case(v: i32) {\n    assert_eq!(v, 1);\n}\n" },
  "rust path call through a module": { "tests/it.rs": "mod common;\n\n#[test]\nfn via_helper() {\n    common::run_case(1);\n}\n", "tests/common/mod.rs": "pub fn run_case(v: i32) {\n    assert_eq!(v, 1);\n}\n" },
  "rust function from an external crate": { "tests/it.rs": "use kit::run_case;\n\n#[test]\nfn via_helper() {\n    run_case(1);\n}\n" },
};

test("a hollow-looking test is suspected, never verified, whichever way it reaches a helper whose body it cannot see", () => {
  for (const [name, files] of Object.entries(SUSPECT_SHAPES)) {
    const found = hollowOf(files);
    assert.equal(found.length, 1, `${name}: ${JSON.stringify(found)}`);
    assert.deepEqual([found[0].noisy, found[0].detail], [true, SUSPECT], name);
  }
});

test("a helper whose body is readable and does not assert leaves the candidate verified, through each shape", () => {
  const cases = {
    namespace: { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import * as h from "../src/lib.mjs";', "h.runCase(1);"), "src/lib.mjs": PLAIN_LIB },
    "whole-module require": { "tests/h.test.cjs": viaHelper(CJS_HEAD, 'const h = require("../src/lib.cjs");', "h.runCase(1);"), "src/lib.cjs": "function runCase(v) {\n  return v;\n}\nmodule.exports = { runCase };\n" },
    default: { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import runCase from "../src/lib.mjs";', "runCase(1);"), "src/lib.mjs": "export default function runCase(v) {\n  return v;\n}\n" },
    "re-export": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { runCase } from "../src/index.mjs";', "runCase(1);"), "src/index.mjs": 'export { runCase } from "./lib.mjs";\n', "src/lib.mjs": PLAIN_LIB },
    "python absolute": { "tests/test_h.py": "from helpers import run_case\n\n\ndef test_via_helper():\n    run_case(1)\n", "helpers.py": "def run_case(v):\n    return v\n" },
    "python from-import of a submodule": { "tests/test_h.py": "from pkg import helpers\n\n\ndef test_via_helper():\n    helpers.run_case(1)\n", "pkg/__init__.py": "", "pkg/helpers.py": "def run_case(v):\n    return v\n" },
    "python relative from-import of a submodule": { "pkg/tests/test_h.py": "from .. import helpers\n\n\ndef test_via_helper():\n    helpers.run_case(1)\n", "pkg/__init__.py": "", "pkg/helpers.py": "def run_case(v):\n    return v\n" },
    "namespace re-export": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { h } from "../src/index.mjs";', "h.runCase(1);"), "src/index.mjs": 'export * as h from "./lib.mjs";\n', "src/lib.mjs": PLAIN_LIB },
    "go sibling source": { "pkg/add_test.go": 'package pkg\n\nimport "testing"\n\nfunc TestVia(t *testing.T) {\n\trunCase(1)\n}\n', "pkg/lib.go": "package pkg\n\nfunc runCase(v int) int {\n\treturn v\n}\n" },
    "java static import of a source class": { "src/test/java/acme/ViaTest.java": "package acme;\n\nimport static acme.Lib.runCase;\nimport org.junit.Test;\n\npublic class ViaTest {\n    @Test\n    public void viaHelper() {\n        runCase(1);\n    }\n}\n",
      "src/main/java/acme/Lib.java": "package acme;\n\npublic class Lib {\n    public static int runCase(int v) {\n        return v;\n    }\n}\n" },
    "node builtin namespace": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import * as path from "node:path";', "path.join(\"a\", \"b\");") },
  };
  for (const [name, files] of Object.entries(cases)) {
    const found = hollowOf(files);
    assert.equal(found.length, 1, `${name}: ${JSON.stringify(found)}`);
    assert.deepEqual([found[0].noisy, found[0].detail], [undefined, "no assertion"], name);
  }
});

test("a unit that asserts for real stays unflagged beside a helper call, and a recognised assertion library is no helper", () => {
  const real = viaHelper(NODE_HEAD, 'import { runCase } from "./helpers.mjs";', "assert.equal(1 + 1, 2);\n  runCase(1);");
  const chai = 'import { assert } from "chai";\nimport * as kit from "@acme/testing";\n\ndescribe("c", function () {\n  it("real", function () {\n    assert.equal(kit.value(), 1);\n  });\n});\n';
  const same = 'import { expect } from "@jest/globals";\n\ntest("same", () => {\n  expect(1).toBe(1);\n});\n';
  assert.deepEqual(hollowOf({ "tests/r.test.mjs": real, "tests/helpers.mjs": ASSERTING_LIB, "test/c.spec.js": chai }), []);
  const [tautology] = hollowOf({ "tests/same.test.js": same });
  assert.deepEqual([tautology.noisy, tautology.detail], [undefined, "only tautological assertions"]);
});

// One test per reason: a hollow reason other than "no assertion" is suspected too when the test calls a helper it cannot see.
test("a tautology, a mock interaction or a restated constant is suspected when the test also calls an imported helper", () => {
  const helpers = { "tests/helpers.mjs": ASSERTING_LIB };
  const tautology = viaHelper(NODE_HEAD, 'import { runCase } from "./helpers.mjs";', "assert.ok(true);\n  runCase(1);");
  const mock = 'import { runCase } from "./helpers.mjs";\n\ntest("mocked", () => {\n  const fn = jest.fn();\n  runCase(fn);\n  expect(fn).toHaveBeenCalled();\n});\n';
  const restated = { "src/consts.mjs": "export const LIMIT = 5;\n", "tests/limit.test.mjs": NODE_HEAD + 'import { runCase } from "./helpers.mjs";\nimport { LIMIT } from "../src/consts.mjs";\n\ntest("limit", () => {\n  assert.equal(LIMIT, 5);\n  runCase(LIMIT);\n});\n' };
  const reasons = [
    [{ ...helpers, "tests/t.test.mjs": tautology }, "only tautological assertions"],
    [{ ...helpers, "tests/m.test.js": mock }, "only mock-interaction assertions"],
    [{ ...helpers, ...restated }, "only restates constants of the subject module"],
  ];
  for (const [files, reason] of reasons) {
    const found = hollowOf(files);
    assert.equal(found.length, 1, `${reason}: ${JSON.stringify(found)}`);
    assert.deepEqual([found[0].noisy, found[0].detail], [true, `${reason}; assertion helper not recognized`], reason);
    const without = hollowOf(Object.fromEntries(Object.entries(files).map(([f, t]) => [f, t.replace(/\n {2}runCase\([^)]*\);/, "")])));
    assert.deepEqual([without[0]?.noisy, without[0]?.detail], [undefined, reason], `${reason}: the same test without the helper call is verified`);
  }
});

// Runs every shape and names each one that is not judged as expected, so a failure lists all of them rather than the first.
function judged(shapes, expected) {
  const wrong = [];
  for (const [name, files] of Object.entries(shapes)) {
    const found = hollowOf(files);
    const verdict = found.length === 1 ? [found[0].noisy, found[0].detail] : `${found.length} candidates`;
    if (JSON.stringify(verdict) !== JSON.stringify(expected)) wrong.push(`${name}: ${JSON.stringify(verdict)}`);
  }
  return wrong;
}

const INNER_ASSERTS = 'import assert from "node:assert/strict";\n\nexport function inner(v) {\n  assert.equal(v, 1);\n}\n';
const INNER_PLAIN = "export function inner(v) {\n  return v;\n}\n";
const CJS_INNER_ASSERTS = 'const assert = require("node:assert");\n\nfunction inner(v) {\n  assert.equal(v, 1);\n}\nmodule.exports = { inner };\n';
const CJS_INNER_PLAIN = "function inner(v) {\n  return v;\n}\nmodule.exports = { inner };\n";
const callsOuter = (outerSource, ...more) => ({ "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { outer } from "../src/h.mjs";', "outer(1);"), "src/h.mjs": outerSource, ...Object.assign({}, ...more) });
const GO_TEST = 'package pkg\n\nimport "testing"\n\nfunc TestVia(t *testing.T) {\n\tCALL\n}\n';
const GO_ASSERTS = (name) => `package pkg\n\nimport "testing"\n\nfunc ${name}(t *testing.T, v int) {\n\tt.Helper()\n\tif v != 1 {\n\t\tt.Fatal("bad")\n\t}\n}\n`;
const JAVA_TEST = (imports, call) => `package acme;\n\n${imports}\nimport org.junit.Test;\n\npublic class ViaTest {\n    @Test\n    public void viaHelper() {\n        ${call}\n    }\n}\n`;
const JAVA_CASES = "public class Cases {\n    public static void runCase(int v) {\n        org.junit.Assert.assertEquals(1, v);\n    }\n}\n";
const RUST_HELPERS = "pub fn run_case(v: i32) {\n    assert_eq!(v, 1);\n}\n";
const rustTest = (call) => `#[test]\nfn via_helper() {\n    ${call}\n}\n`;

test("a source helper that only calls into another module is suspected when that module may assert, whatever the call shape", () => {
  const imports = 'import { inner } from "./g.mjs";\n\n';
  const shapes = {
    "named import called": callsOuter(`${imports}export function outer(v) {\n  inner(v);\n}\n`, { "src/g.mjs": INNER_ASSERTS }),
    "namespace import called by member": callsOuter('import * as g from "./g.mjs";\n\nexport function outer(v) {\n  g.inner(v);\n}\n', { "src/g.mjs": INNER_ASSERTS }),
    "default import": callsOuter('import inner from "./g.mjs";\n\nexport function outer(v) {\n  inner(v);\n}\n', { "src/g.mjs": INNER_ASSERTS.replace("export function inner", "export default function inner") }),
    "named import passed by reference": callsOuter(`${imports}export function outer(v) {\n  [v].forEach(inner);\n}\n`, { "src/g.mjs": INNER_ASSERTS }),
    "reached through a local function": callsOuter(`${imports}function step(v) {\n  inner(v);\n}\n\nexport function outer(v) {\n  step(v);\n}\n`, { "src/g.mjs": INNER_ASSERTS }),
    "exported alias of an import": callsOuter(`${imports}export const outer = inner;\n`, { "src/g.mjs": INNER_ASSERTS }),
    "a chain of three modules": callsOuter(`${imports}export function outer(v) {\n  inner(v);\n}\n`,
      { "src/g.mjs": 'import { last } from "./k.mjs";\n\nexport function inner(v) {\n  last(v);\n}\n', "src/k.mjs": INNER_ASSERTS.replace("inner", "last") }),
    "a two-file cycle that also reaches an assertion": callsOuter(`${imports}export function outer(v) {\n  inner(v);\n}\n`,
      { "src/g.mjs": 'import { outer } from "./h.mjs";\nimport { last } from "./k.mjs";\n\nexport function inner(v) {\n  outer(v);\n  last(v);\n}\n', "src/k.mjs": INNER_ASSERTS.replace("inner", "last") }),
    "a callee from a package no tracked file backs": callsOuter('import { z } from "zod";\n\nexport function outer(v) {\n  z(v);\n}\n'),
    "a callee from a test-side module": callsOuter('import { inner } from "./g.test.mjs";\n\nexport function outer(v) {\n  inner(v);\n}\n', { "src/g.test.mjs": INNER_PLAIN }),
    "destructured require": { "tests/h.test.cjs": viaHelper(CJS_HEAD, 'const { outer } = require("../src/h.cjs");', "outer(1);"),
      "src/h.cjs": 'const { inner } = require("./g.cjs");\n\nfunction outer(v) {\n  inner(v);\n}\nmodule.exports = { outer };\n', "src/g.cjs": CJS_INNER_ASSERTS },
    "whole-module require": { "tests/h.test.cjs": viaHelper(CJS_HEAD, 'const { outer } = require("../src/h.cjs");', "outer(1);"),
      "src/h.cjs": 'const g = require("./g.cjs");\n\nfunction outer(v) {\n  g.inner(v);\n}\nmodule.exports = { outer };\n', "src/g.cjs": CJS_INNER_ASSERTS },
    "inline require": { "tests/h.test.cjs": viaHelper(CJS_HEAD, 'const { outer } = require("../src/h.cjs");', "outer(1);"),
      "src/h.cjs": 'function outer(v) {\n  require("./g.cjs").inner(v);\n}\nmodule.exports = { outer };\n', "src/g.cjs": CJS_INNER_ASSERTS },
    "python source helper importing another module": { "tests/test_h.py": "from helpers import run_case\n\n\ndef test_via_helper():\n    run_case(1)\n",
      "helpers.py": "from .checks import check\n\n\ndef run_case(v):\n    check(v)\n", "checks.py": "def check(v):\n    assert v == 1\n" },
    "python source helper using a module by member": { "tests/test_h.py": "from helpers import run_case\n\n\ndef test_via_helper():\n    run_case(1)\n",
      "helpers.py": "import checks\n\n\ndef run_case(v):\n    checks.check(v)\n", "checks.py": "def check(v):\n    assert v == 1\n" },
    "go source function calling a sibling source function": { "pkg/add_test.go": GO_TEST.replace("CALL", "outer(1)"),
      "pkg/lib.go": "package pkg\n\nfunc outer(v int) {\n\tinner(v)\n}\n", "pkg/inner.go": 'package pkg\n\nimport "github.com/stretchr/testify/assert"\n\nfunc inner(v int) {\n\tassert.Equal(nil, 1, v)\n}\n' },
    "test-file helper that calls an imported asserting function": { "tests/h.test.mjs": NODE_HEAD + 'import { inner } from "../src/g.mjs";\n\nfunction run(v) {\n  inner(v);\n}\n\ntest("via local", () => {\n  run(1);\n});\n', "src/g.mjs": INNER_ASSERTS },
  };
  assert.deepEqual(judged(shapes, [true, SUSPECT]), []);
});

test("a source helper whose calls all end in readable bodies that do not assert leaves the candidate verified, and a cycle of them terminates", () => {
  const imports = 'import { inner } from "./g.mjs";\n\n';
  const shapes = {
    "named import called": callsOuter(`${imports}export function outer(v) {\n  inner(v);\n}\n`, { "src/g.mjs": INNER_PLAIN }),
    "chain of three modules": callsOuter(`${imports}export function outer(v) {\n  inner(v);\n}\n`, { "src/g.mjs": 'import { last } from "./k.mjs";\n\nexport function inner(v) {\n  last(v);\n}\n', "src/k.mjs": INNER_PLAIN.replace("inner", "last") }),
    "two-file cycle": callsOuter(`${imports}export function outer(v) {\n  inner(v);\n}\n`, { "src/g.mjs": 'import { outer } from "./h.mjs";\n\nexport function inner(v) {\n  outer(v);\n}\n' }),
    "self-recursive helper": callsOuter("export function outer(v) {\n  return v ? outer(v - 1) : 0;\n}\n"),
    "node builtin and a framework-free utility": callsOuter('import { join } from "node:path";\n\nexport function outer(v) {\n  return join("a", String(v));\n}\n'),
    "passed by reference but readable and plain": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { inner } from "../src/g.mjs";', "[1].forEach(inner);"), "src/g.mjs": INNER_PLAIN },
    "python chain of plain modules": { "tests/test_h.py": "from helpers import run_case\n\n\ndef test_via_helper():\n    run_case(1)\n",
      "helpers.py": "from .checks import check\n\n\ndef run_case(v):\n    check(v)\n", "checks.py": "def check(v):\n    return v\n" },
    "python stdlib call in a source helper": { "tests/test_h.py": "from helpers import run_case\n\n\ndef test_via_helper():\n    run_case(1)\n", "helpers.py": "import os\n\n\ndef run_case(v):\n    os.path.join('a', str(v))\n" },
  };
  assert.deepEqual(judged(shapes, [undefined, "no assertion"]), []);
});

test("an imported helper used other than by a direct call is still a helper the sweep cannot see", () => {
  const lib = { "src/lib.mjs": ASSERTING_LIB };
  const named = (call) => ({ "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { runCase } from "../src/lib.mjs";', call), ...lib });
  const member = (call) => ({ "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import * as h from "../src/lib.mjs";', call), ...lib });
  const shapes = {
    "passed as an argument": named("[1].forEach(runCase);"),
    "assigned to a local then called": named("const r = runCase;\n  r(1);"),
    "member assigned to a local then called": member("const r = h.runCase;\n  r(1);"),
    "bracket member call": member('h["runCase"](1);'),
    "optional member call": member("h?.runCase(1);"),
    "optional bracket member call": member('h?.["runCase"](1);'),
    "computed bracket member call": member("const key = \"runCase\";\n  h[key](1);"),
    "namespace destructured": member("const { runCase } = h;\n  runCase(1);"),
    "namespace passed on whole": member("[h].forEach((m) => m.runCase(1));"),
    "member passed as an argument": member("[1].forEach(h.runCase);"),
    "call with a method of the function": named("runCase.call(null, 1);"),
    "a test-side helper passed by reference": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { runCase } from "./helpers.mjs";', "[1].forEach(runCase);"), "tests/helpers.mjs": ASSERTING_LIB },
    "a package helper passed by reference": { "tests/h.test.mjs": viaHelper(NODE_HEAD, 'import { runCase } from "@acme/testing";', "[1].forEach(runCase);") },
    "python helper passed by reference": { "tests/test_h.py": "from helpers import run_case\n\n\ndef test_via_helper():\n    list(map(run_case, [1]))\n", "helpers.py": "def run_case(v):\n    assert v == 1\n" },
    "python module aliased then called": { "tests/test_h.py": "import helpers\n\n\ndef test_via_helper():\n    h = helpers\n    h.run_case(1)\n", "helpers.py": "def run_case(v):\n    assert v == 1\n" },
  };
  assert.deepEqual(judged(shapes, [true, SUSPECT]), []);
});

test("a Java wildcard import is a helper the sweep cannot see, as is a single-class import no tracked file backs", () => {
  const helperClass = (pkg) => `package ${pkg};\n\n${JAVA_CASES}`;
  const shapes = {
    "wildcard of a tracked package": { "src/test/java/acme/ViaTest.java": JAVA_TEST("import acme.support.*;", "Cases.runCase(1);"), "src/test/java/acme/support/Cases.java": helperClass("acme.support") },
    "wildcard of a package no tracked file backs": { "src/test/java/acme/ViaTest.java": JAVA_TEST("import com.vendor.*;", "Helpers.runCase(1);") },
    "single-class import no tracked file backs": { "src/test/java/acme/ViaTest.java": JAVA_TEST("import com.vendor.Helpers;", "Helpers.runCase(1);") },
    "wildcard of a tracked package, class passed as a method reference": { "src/test/java/acme/ViaTest.java": JAVA_TEST("import acme.support.*;", "java.util.List.of(1).forEach(Cases::runCase);"), "src/test/java/acme/support/Cases.java": helperClass("acme.support") },
  };
  assert.deepEqual(judged(shapes, [true, SUSPECT]), []);
  const verified = {
    "wildcard of a tracked package whose class does not assert": { "src/test/java/acme/ViaTest.java": JAVA_TEST("import acme.support.*;", "Cases.runCase(1);"),
      "src/main/java/acme/support/Cases.java": helperClass("acme.support").replace("org.junit.Assert.assertEquals(1, v);", "return;") },
    "wildcard of the JDK and a test framework": { "src/test/java/acme/ViaTest.java": JAVA_TEST("import java.util.*;\nimport org.junit.*;", "List.of(1);") },
  };
  assert.deepEqual(judged(verified, [undefined, "no assertion"]), []);
});

test("a Rust path through crate, super or self with no use is a helper the sweep cannot see, whether or not its file is tracked", () => {
  const shapes = {};
  for (const root of ["super", "crate", "self"]) {
    shapes[`${root}:: path to a tracked module`] = { "tests/it.rs": rustTest(`${root}::helpers::run_case(1);`), "tests/helpers.rs": RUST_HELPERS };
    shapes[`${root}:: path to a module no tracked file backs`] = { "tests/it.rs": rustTest(`${root}::helpers::run_case(1);`) };
  }
  shapes["super:: path to a function with no module"] = { "tests/it.rs": rustTest("super::run_case(1);") };
  assert.deepEqual(judged(shapes, [true, SUSPECT]), []);
  const verified = {
    "path to a tracked module whose function does not assert": { "tests/it.rs": rustTest("super::helpers::run_case(1);"), "src/helpers.rs": "pub fn run_case(v: i32) -> i32 {\n    v\n}\n" },
    "path to a function of the same file": { "tests/it.rs": `fn run_case(v: i32) -> i32 {\n    v\n}\n\n${rustTest("self::run_case(1);")}` },
    "standard library and associated functions": { "tests/it.rs": rustTest("let v: Vec<i32> = Vec::new();\n    println!(\"{:?}\", std::mem::size_of_val(&v));") },
  };
  assert.deepEqual(judged(verified, [undefined, "no assertion"]), []);
});

test("a Go method declared in a sibling test file and called on a value is a helper the sweep cannot see", () => {
  const shapes = {
    "method called on a composite literal": { "pkg/add_test.go": GO_TEST.replace("CALL", "H{}.runCase(t, 1)"),
      "pkg/helpers_test.go": `${GO_ASSERTS("runCase").replace("func runCase", "func (H) runCase")}\ntype H struct{}\n` },
    "method called on a variable": { "pkg/add_test.go": GO_TEST.replace("CALL", "h := H{}\n\th.runCase(t, 1)"),
      "pkg/helpers_test.go": `${GO_ASSERTS("runCase").replace("func runCase", "func (h *H) runCase")}\ntype H struct{}\n` },
    "method of a generic type": { "pkg/add_test.go": GO_TEST.replace("CALL", "h.runCase(t, 1)"),
      "pkg/helpers_test.go": `${GO_ASSERTS("runCase").replace("func runCase", "func (h H[T]) runCase")}\ntype H[T any] struct{}\n` },
  };
  assert.deepEqual(judged(shapes, [true, SUSPECT]), []);
  const verified = {
    "a method of a sibling source file that does not assert": { "pkg/add_test.go": GO_TEST.replace("CALL", "H{}.runCase(1)"), "pkg/lib.go": "package pkg\n\ntype H struct{}\n\nfunc (H) runCase(v int) int {\n\treturn v\n}\n" },
    "the testing.T methods beside a test-side method of the same name": { "pkg/add_test.go": GO_TEST.replace("CALL", "t.Log(1)\n\tt.Run(\"x\", func(t *testing.T) {})"),
      "pkg/helpers_test.go": 'package pkg\n\nimport "testing"\n\ntype H struct{}\n\nfunc (H) Log(t *testing.T) {\n\tt.Fatal("bad")\n}\n\nfunc (H) Run(t *testing.T) {\n\tt.Fatal("bad")\n}\n' },
  };
  const wrong = judged(verified, [undefined, "no assertion"]);
  assert.deepEqual(wrong.filter((w) => !w.startsWith("the testing.T")), []);
});

test("a call to a built-in or the test framework is no helper, in each language", () => {
  const shapes = {
    "javascript built-ins": { "tests/b.test.mjs": NODE_HEAD + '\ntest("builtins", () => {\n  console.log(JSON.stringify([1].map((x) => Math.max(x, 2))), "a".toUpperCase(), new Map().size);\n});\n' },
    "python built-ins": { "tests/test_b.py": "import os\n\n\ndef test_builtins():\n    print(len([1]), os.path.join('a', 'b'), sorted({1}))\n" },
    "go testing methods": { "pkg/b_test.go": GO_TEST.replace("CALL", 't.Log("x")\n\tt.Helper()\n\tt.Run("sub", func(t *testing.T) {})') },
    "rust macros": { "tests/b.rs": rustTest('println!("{}", format!("{}", 1));\n    let v: Vec<i32> = Vec::new();') },
  };
  const wrong = judged(shapes, [undefined, "no assertion"]);
  assert.deepEqual(wrong.filter((w) => !w.startsWith("go testing methods")), []);
});

test("the scanner module loads on its own", () => {
  const url = new URL("../../scripts/hygiene-scanners-tests.mjs", import.meta.url).href;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(url)})`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
