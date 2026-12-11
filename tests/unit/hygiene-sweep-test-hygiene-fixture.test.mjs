import "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { finalizeSweep, runSweep } from "../../scripts/hygiene-sweep.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";

// The acceptance repo: one obsolete, one legacy, one redundant, one hollow and one disabled test, and a test
// of a live but rarely used function that must stay unflagged. No dead-code tool applies; the dead side of the
// obsolete link comes in as an extra candidate, the shape dead-export-check.mjs --json prints.
const FIXTURES = fileURLToPath(new URL("../fixtures/maintain/", import.meta.url));
const TREE = JSON.parse(readFileSync(join(FIXTURES, "test-hygiene-repo.json"), "utf8"));
const GONE_LINE = TREE["scripts/math.mjs"].split("\n").indexOf("export function gone() {") + 1;
const EXTRA = [{ kind: "test-only-code", file: "scripts/math.mjs", line: GONE_LINE, symbol: "gone", detail: "dead-export-check: imported only by tests" }];
const KINDS = ["obsolete-test", "legacy-test", "redundant-test", "hollow-test", "disabled-test"];

// Runs one sweep over the written tree and hands the result to `inspect`; the scratch directory is gone afterwards.
// `options` replaces the tree, the extra candidates and the tool runner; the default runner finds no tool installed.
function withSweep(inspect, { tree = TREE, extraCandidates = EXTRA, onPath = () => false, runTool = () => ({ status: 127, stdout: "", stderr: "", error: "no tools here" }) } = {}) {
  const root = makeTempDir("test-hygiene-fixture-");
  try {
    const repo = join(root, "repo");
    for (const [rel, body] of Object.entries(tree)) {
      mkdirSync(dirname(join(repo, rel)), { recursive: true });
      writeFileSync(join(repo, rel), body);
    }
    const outDir = join(root, "out");
    const result = runSweep({ repoRoot: repo, outDir, files: Object.keys(tree), churn: new Map(), onPath, runTool,
      extraCandidates, extraSource: "dead-exports.json" });
    return inspect({ ...result, repo, outDir });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the fixture repo reports each test-hygiene kind once, on the expected test", () => {
  withSweep(({ candidates }) => {
    const mine = candidates.filter((c) => c.sweep === "test-hygiene");
    assert.deepEqual(mine.map((c) => [c.kind, c.symbol]).sort(), [
      ["disabled-test", "skipped"], ["hollow-test", "hollow"], ["legacy-test", "plus"], ["obsolete-test", "gone"], ["redundant-test", "adds small"],
    ]);
    assert.deepEqual(KINDS.map((k) => mine.filter((c) => c.kind === k).length), [1, 1, 1, 1, 1]);
  });
});

test("the test of a live but rarely used function is never flagged", () => {
  withSweep(({ candidates }) => {
    assert.deepEqual(candidates.filter((c) => c.symbol === "rare"), []);
  });
});

test("the obsolete test is linked to its dead subject, and finalize renders the link on both sides", () => {
  withSweep(({ candidates, repo, outDir }) => {
    const extra = candidates.find((c) => c.source === "extra:dead-exports.json");
    const obsolete = candidates.find((c) => c.kind === "obsolete-test");
    assert.deepEqual(obsolete.links, [extra.id]);
    const verdicts = candidates.filter((c) => !c.cleared).map((c) => ({ candidateId: c.id, outcome: "verified", note: `confirmed ${c.kind}` }));
    const { sections, counts } = finalizeSweep({ outDir, verdicts, repoRoot: repo, previousCounts: null });
    assert.match(sections["test-hygiene"], /subject reported dead: `scripts\/math\.mjs`/);
    assert.match(sections["dead-code"], /tests that go with it: tests\/math\.test\.mjs#gone/);
    for (const kind of KINDS) assert.equal(counts.sweeps["test-hygiene"].categories[kind].verified, 1, kind);
  });
});

const HOLLOW_OBSOLETE = {
  "src/dead.mjs": "export function deadFn() {\n  return 1;\n}\n",
  "tests/dead.test.mjs": 'import { test } from "node:test";\nimport { deadFn } from "../src/dead.mjs";\n\ntest("calls it", () => {\n  deadFn();\n});\n',
};
const DEAD_FN = [{ kind: "test-only-code", file: "src/dead.mjs", line: 1, symbol: "deadFn", detail: "dead-export-check: imported only by tests" }];

test("a test that is both hollow and obsolete keeps both candidates, each with its own id", () => {
  withSweep(({ candidates }) => {
    const mine = candidates.filter((c) => c.sweep === "test-hygiene");
    assert.deepEqual(mine.map((c) => c.kind).sort(), ["hollow-test", "obsolete-test"]);
    const extra = candidates.find((c) => c.source === "extra:dead-exports.json");
    assert.deepEqual(mine.find((c) => c.kind === "obsolete-test").links, [extra.id]);
    assert.equal(new Set(candidates.map((c) => c.id)).size, candidates.length);
  }, { tree: HOLLOW_OBSOLETE, extraCandidates: DEAD_FN });
});

test("the obsolete kind is not full when only the stack-less static-assets scanner could have found dead code", () => {
  withSweep(({ coverage }) => {
    assert.ok(coverage.fullKinds.includes("dead-code"), "static-assets ran, so dead-code is full");
    assert.ok(!coverage.fullKinds.includes("obsolete-test"), "no source of symbol-level dead code applied");
  }, { tree: HOLLOW_OBSOLETE, extraCandidates: DEAD_FN });
});

const okRun = (stdout = "", status = 0) => ({ status, stdout, stderr: "", error: null });

// A tool that reports only unused locals or private members, or only what nothing at all uses, never sees an exported
// symbol that only tests call, so "no obsolete tests" claimed on its run alone would be vacuous.
const LOCALS_ONLY_REPOS = [
  ["vulture", { "pyproject.toml": "", "app.py": "def f():\n    return 1\n", "tests/test_app.py": "from app import f\n\n\ndef test_f():\n    assert f() == 1\n" },
    ({ argv }) => (argv.includes("--version") ? okRun("vulture 2.16\n") : okRun())],
  ["staticcheck", { "go.mod": "module m\n", "m.go": "package m\n\nfunc F() int { return 1 }\n", "m_test.go": "package m\n\nimport \"testing\"\n\nfunc TestF(t *testing.T) {\n\tif F() != 1 {\n\t\tt.Fatal()\n\t}\n}\n" },
    () => okRun()],
];

for (const [id, tree, runTool] of LOCALS_ONLY_REPOS) {
  test(`the obsolete kind is not full when only ${id}, a tool that cannot see an exported symbol only tests call, ran in full`, () => {
    withSweep(({ coverage }) => {
      assert.equal(coverage.rows.find((r) => r.source === id).status, "ran");
      assert.ok(coverage.fullKinds.includes("dead-code"), "the tool ran in full, so dead-code is full");
      assert.ok(!coverage.fullKinds.includes("obsolete-test"));
    }, { tree, extraCandidates: [], onPath: () => true, runTool });
  });
}

test("the obsolete kind is full once knip, a symbol-level tool, ran in full, and not when it failed", () => {
  const tree = { "package.json": "{}", "node_modules/dep/index.js": "", "app.mjs": "export function f() {\n  return 1;\n}\n",
    "app.test.mjs": 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { f } from "./app.mjs";\n\ntest("f", () => {\n  assert.equal(f(), 1);\n});\n' };
  const knip = (stdout) => ({ argv }) => (argv.some((a) => a.startsWith("knip@")) ? okRun(stdout) : okRun());
  withSweep(({ coverage }) => {
    assert.equal(coverage.rows.find((r) => r.source === "knip").status, "ran");
    assert.ok(coverage.fullKinds.includes("obsolete-test"));
  }, { tree, extraCandidates: [], onPath: () => true, runTool: knip('{"issues":[]}') });
  withSweep(({ coverage }) => {
    assert.equal(coverage.rows.find((r) => r.source === "knip").status, "failed");
    assert.ok(!coverage.fullKinds.includes("obsolete-test"));
  }, { tree, extraCandidates: [], onPath: () => true, runTool: knip("not json") });
});
