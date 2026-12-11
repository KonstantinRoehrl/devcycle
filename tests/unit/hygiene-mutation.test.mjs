import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { mutmutBlind, strykerBlind } from "../../scripts/hygiene-mutation.mjs";
import { ADAPTERS } from "../../scripts/hygiene-adapters.mjs";
import { loadRegistry, validateRegistry } from "../../scripts/hygiene-registry.mjs";
import { selectTools } from "../../scripts/hygiene-sweep.mjs";

const OUTPUTS = new URL("../fixtures/maintain/sweep-tool-outputs/", import.meta.url);
const recorded = (name) => readFileSync(new URL(name, OUTPUTS), "utf8");
const tool = (id) => loadRegistry().tools.find((t) => t.id === id);

const mutant = (id, status, coveredBy) => ({ id, status, coveredBy, location: { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } } });
const REPORT = {
  projectRoot: "/scratch/copy",
  files: { "src/a.js": { mutants: [mutant("1", "Survived", ["t1", "t2"]), mutant("2", "Killed", ["t2", "t3"]), mutant("3", "Survived", ["t1"]), mutant("4", "Timeout", ["t4"])] } },
  testFiles: { "/scratch/copy/src/a.test.js": { tests: [
    { id: "t1", name: "blind", location: { start: { line: 3 } } }, { id: "t2", name: "shares a kill", location: { start: { line: 6 } } },
    { id: "t3", name: "kills", location: { start: { line: 9 } } }, { id: "t4", name: "times out", location: { start: { line: 12 } } },
    { id: "t5", name: "covers nothing", location: { start: { line: 15 } } }] } },
};

test("strykerBlind returns the tests whose every covered mutant survived", () => {
  assert.deepEqual(strykerBlind(REPORT), [{ file: "src/a.test.js", test: "blind", line: 3, covered: 2, survived: 2 }]);
});

test("mutmutBlind joins mutants to tests through their function", () => {
  const metas = [{ exit_code_by_key: { "calc.x_add__mutmut_1": 1, "calc.x_add__mutmut_2": 0, "calc.x_is_adult__mutmut_1": 0, "calc.x_is_adult__mutmut_2": 0, "calc.x_slow__mutmut_1": 36 } }];
  const stats = { tests_by_mangled_function_name: {
    "calc.x_add": ["tests/test_calc.py::test_adds"],
    "calc.x_is_adult": ["tests/test_calc.py::test_checks_age", "tests/test_calc.py::TestAge::test_nested"],
    "calc.x_slow": ["tests/test_calc.py::test_slow"],
  } };
  assert.deepEqual(mutmutBlind({ metas, stats }), [
    { file: "tests/test_calc.py", test: "TestAge::test_nested", line: null, covered: 2, survived: 2 },
    { file: "tests/test_calc.py", test: "test_checks_age", line: null, covered: 2, survived: 2 },
  ]);
});

test("the recorded runs find the fixture's asserting-nothing tests and only those", () => {
  assert.deepEqual(strykerBlind(JSON.parse(recorded("stryker-vitest.json"))).map((b) => [b.file, b.test]), [["src/calc.test.js", "checks age"]]);
  const blind = mutmutBlind({ metas: [JSON.parse(recorded("mutmut-calc.py.meta"))], stats: JSON.parse(recorded("mutmut-stats.json")) });
  assert.deepEqual(blind.map((b) => [b.file, b.test]), [["tests/test_calc.py", "test_checks_age"]]);
});

test("the adapters read the reports under the scratch directory, and say so when one is missing", () => {
  const scratch = makeTempDir("hyg-mutation-");
  const ctx = (id) => ({ tool: tool(id), mode: "mutation", repoRoot: "/scratch/copy", files: [], scratch });
  assert.deepEqual(ADAPTERS.stryker.normalize([], ctx("stryker")).ok, false);
  assert.match(ADAPTERS.stryker.normalize([], ctx("stryker")).note, /^stryker report missing or unreadable: /);
  assert.match(ADAPTERS.mutmut.normalize([], ctx("mutmut")).note, /^mutmut stats missing or unreadable: /);
  writeFileSync(join(scratch, "mutation.json"), recorded("stryker-vitest.json"));
  const [s] = ADAPTERS.stryker.normalize([], ctx("stryker")).candidates;
  assert.deepEqual([s.kind, s.file, s.symbol, s.clusterKey, s.anchor], ["mutation-blind-test", "src/calc.test.js", "checks age", "src/calc.test.js", "mutation-blind src/calc.test.js"]);
  assert.match(s.detail, /^covers \d+ mutants and every one survived$/);
  mkdirSync(join(scratch, "mutants"), { recursive: true });
  writeFileSync(join(scratch, "mutants", "mutmut-stats.json"), recorded("mutmut-stats.json"));
  assert.equal(ADAPTERS.mutmut.normalize([], ctx("mutmut")).note, "mutmut wrote no .meta files; a src/__init__.py layout fails this way");
  cpSync(new URL("mutmut-calc.py.meta", OUTPUTS), join(scratch, "mutants", "calc.py.meta"));
  const [m] = ADAPTERS.mutmut.normalize([], ctx("mutmut")).candidates;
  assert.deepEqual([m.file, m.symbol], ["tests/test_calc.py", "test_checks_age"]);
  assert.match(m.detail, /^reaches \d+ mutants and every one survived \(function-level\)$/);
});

test("the mutation tools are registered, valid, and run never selects them", () => {
  const reg = loadRegistry();
  assert.deepEqual(validateRegistry(reg), []);
  assert.deepEqual([tool("stryker").version, tool("mutmut").version], ["10.1.1", "3.10.0"]);
  const pick = (stacks, files, rootPackage) => Object.fromEntries(selectTools(reg, { stacks, files, consent: { executing: true, coverage: true }, rootPackage })
    .filter((s) => ["stryker", "mutmut"].includes(s.tool.id)).map((s) => [s.tool.id, s.status]));
  assert.deepEqual(pick(["js-ts", "python"], ["package.json", "pyproject.toml"], { devDependencies: { vitest: "4.0.0" } }),
    { stryker: "needs-consent", mutmut: "needs-consent" });
  assert.equal(pick(["js-ts"], ["package.json"], { devDependencies: {} }).stryker, "not-applicable", "node:test projects are not covered");
});
