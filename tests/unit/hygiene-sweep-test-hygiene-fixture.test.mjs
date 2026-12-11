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
function withSweep(inspect) {
  const root = makeTempDir("test-hygiene-fixture-");
  try {
    const repo = join(root, "repo");
    for (const [rel, body] of Object.entries(TREE)) {
      mkdirSync(dirname(join(repo, rel)), { recursive: true });
      writeFileSync(join(repo, rel), body);
    }
    const outDir = join(root, "out");
    const result = runSweep({ repoRoot: repo, outDir, files: Object.keys(TREE), churn: new Map(), onPath: () => false,
      runTool: () => ({ status: 127, stdout: "", stderr: "", error: "no tools here" }), extraCandidates: EXTRA, extraSource: "dead-exports.json" });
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
