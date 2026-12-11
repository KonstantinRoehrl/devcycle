import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { finalizeSweep, runSweep } from "../../scripts/hygiene-sweep.mjs";
import { loadRegistry } from "../../scripts/hygiene-registry.mjs";

const FILES = ["src/a.mjs", "tests/a.test.mjs"];
const SOURCES = { "src/a.mjs": "export function gone() {}\n", "tests/a.test.mjs": "import { gone } from '../src/a.mjs';\n" };

function registry() {
  const reg = structuredClone(loadRegistry());
  reg.tools = [];
  reg.scanners = { "stub-tests": { sweep: "test-hygiene", kinds: ["obsolete-test"], stacks: null } };
  return reg;
}

// Links every obsolete candidate to the extra candidates it sees in ctx.toolCandidates.
const stubTests = {
  id: "stub-tests",
  scan: ({ toolCandidates }) => {
    const dead = toolCandidates.filter((c) => c.file === "src/a.mjs");
    return dead.length ? [{ kind: "obsolete-test", file: "tests/a.test.mjs", line: 1, symbol: "uses gone", detail: "subject dead", links: dead.map((c) => c.id) }] : [];
  },
};

function sweep(extraCandidates) {
  const outDir = makeTempDir("hyg-links-");
  const repoRoot = makeTempDir("hyg-links-repo-");
  for (const [f, text] of Object.entries(SOURCES)) {
    mkdirSync(dirname(join(repoRoot, f)), { recursive: true });
    writeFileSync(join(repoRoot, f), text);
  }
  const result = runSweep({ repoRoot, outDir, registry: registry(), files: FILES, churn: new Map(), scanners: [stubTests],
    extraCandidates, extraSource: "dead.json" });
  return { outDir, repoRoot, result };
}

const EXTRA = [{ kind: "test-only-code", file: "src/a.mjs", line: 1, symbol: "gone", detail: "dead-export-check: imported only by tests" }];

test("extra candidates reach the scanners with ids, and get a coverage row of their own", () => {
  const { result } = sweep(EXTRA);
  const extra = result.candidates.find((c) => c.source === "extra:dead.json");
  assert.equal(extra.sweep, "dead-code");
  const obsolete = result.candidates.find((c) => c.kind === "obsolete-test");
  assert.deepEqual(obsolete.links, [extra.id]);
  const row = result.coverage.rows.find((r) => r.source === "extra:dead.json");
  assert.deepEqual({ method: row.method, status: row.status, kinds: row.kinds }, { method: "extra", status: "ran", kinds: ["test-only-code"] });
});

test("extra candidates never make a kind full on their own, and obsolete-test needs dead-code full", () => {
  const { result } = sweep(EXTRA);
  assert.ok(!result.coverage.fullKinds.includes("test-only-code"));
  assert.ok(!result.coverage.fullKinds.includes("obsolete-test"), "dead-code is not full, so obsolete-test cannot be");
});

test("an extra candidate of a kind outside the dead-code sweep is refused", () => {
  assert.throws(() => sweep([{ kind: "hollow-test", file: "src/a.mjs", line: 1, symbol: "x", detail: "" }]),
    /extra candidate 0: kind must be one of/);
});

test("finalize renders the link on both sides, and clears the linking candidate with its subject", () => {
  const { outDir, repoRoot, result } = sweep(EXTRA);
  const extra = result.candidates.find((c) => c.source === "extra:dead.json");
  const obsolete = result.candidates.find((c) => c.kind === "obsolete-test");
  const verify = (outcome) => [{ candidateId: extra.id, outcome, note: outcome === "cleared" ? "public entry point" : "no importer found" },
    { candidateId: obsolete.id, outcome: "verified", note: "imports only gone" }];
  const live = finalizeSweep({ outDir, verdicts: verify("verified"), repoRoot, registry: registry(), previousCounts: null });
  assert.match(live.sections["test-hygiene"], /subject reported dead: `src\/a\.mjs`/);
  assert.match(live.sections["dead-code"], /tests that go with it: tests\/a\.test\.mjs#uses gone/);
  const gone = finalizeSweep({ outDir, verdicts: verify("cleared"), repoRoot, registry: registry(), previousCounts: null });
  assert.equal(gone.counts.sweeps["test-hygiene"].categories["obsolete-test"].cleared, 1);
  assert.doesNotMatch(gone.sections["test-hygiene"], /uses gone/);
  assert.match(gone.sections["test-hygiene"], /subject cleared: public entry point 1/);
});
