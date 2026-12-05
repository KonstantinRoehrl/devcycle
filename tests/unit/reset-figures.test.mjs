import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { repoSlug } from "../../scripts/run-record.mjs";
import { FALLBACK_FIGURES, FIGURES_FILE, MIN_ROWS, fallbackFigures } from "../../scripts/reset-rule.mjs";
import { readRepoRows, sessionFigures, subagentFigures, writeResetFigures } from "../../scripts/reset-figures.mjs";

const OPUS = "claude-opus-5-5"; // cacheRead $0.2 per million
const SONNET = "claude-sonnet-5-5"; // cacheRead $0.1 per million
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
const start = (stage, startUpUSD, restartDepth, model = OPUS) => ({ kind: "reset-cost", stage, startUpUSD, restartDepth, model });
let sessions = 0;
const end = (stage, closeOutUSD, model = OPUS, sessionHash = `s${++sessions}`) => ({ kind: "session-end", sessionHash, stage, closeOutUSD, model });
const trace = (cost, agentType = "devcycle:implementer", resolvedModel = SONNET) =>
  ({ kind: "agent-trace", agentType, resolvedModel, costBeforeFirstEdit: cost });
const times = (n, make) => Array.from({ length: n }, (_, i) => make(i));
// Asked of the owner: its same-model scaling is not bit-exact against FALLBACK_FIGURES.
const subagentFallback = { resetCost: fallbackFigures({ role: "subagent", model: SONNET }).resetCost, resetCostSource: "fallback" };

function withRunsDir(fn) {
  const runs = makeTempDir("reset-figures-runs-");
  const before = process.env.DEVCYCLE_RUNS_DIR;
  process.env.DEVCYCLE_RUNS_DIR = runs;
  try { return fn(runs); } finally {
    if (before === undefined) delete process.env.DEVCYCLE_RUNS_DIR; else process.env.DEVCYCLE_RUNS_DIR = before;
  }
}

test("sessionFigures: medians of this stage's start-ups and close-outs once there are MIN_ROWS of each", () => {
  const rows = [
    ...times(MIN_ROWS, (i) => start("execution", 0.1 * (i + 1), 80_000 + 1_000 * i)),
    ...times(MIN_ROWS, (i) => end("execution", 0.01 * (i + 1))),
    start("planning", 9, 1), end("planning", 9),
  ];
  const f = sessionFigures(rows, { stage: "execution", model: OPUS });
  assert.equal(f.resetCostSource, "measured");
  close(f.resetCost, 0.3 + 0.03);
  assert.equal(f.restartDepth, 82_000);
});

test("sessionFigures: each row is scaled from its own model to the running one", () => {
  const rows = [...times(MIN_ROWS, () => start("planning", 1, 90_000, OPUS)), ...times(MIN_ROWS, () => end("planning", 0.2, SONNET))];
  close(sessionFigures(rows, { stage: "planning", model: SONNET }).resetCost, 0.5 + 0.2);
});

test("sessionFigures: too few rows, or rows that cannot be priced, fall back to the labelled figures", () => {
  const few = [...times(MIN_ROWS - 1, () => start("planning", 1, 90_000)), ...times(MIN_ROWS, () => end("planning", 0.2))];
  assert.deepEqual(sessionFigures(few, { stage: "planning", model: OPUS }), fallbackFigures({ role: "session", stage: "planning", model: OPUS }));
  const unpriced = [...times(MIN_ROWS, () => start("planning", 1, 90_000, "claude-mythos-9")), ...times(MIN_ROWS, () => end("planning", 0.2))];
  assert.equal(sessionFigures(unpriced, { stage: "planning", model: OPUS }).resetCostSource, "fallback");
  const nullCloseOuts = [...times(MIN_ROWS, () => start("planning", 1, 90_000)), ...times(MIN_ROWS, () => end("planning", null))];
  assert.equal(sessionFigures(nullCloseOuts, { stage: "planning", model: OPUS }).resetCostSource, "fallback");
});

test("sessionFigures: a session's several endings at one stage count once, at the last one's close-out", () => {
  const starts = times(MIN_ROWS, () => start("execution", 1, 90_000));
  const others = times(MIN_ROWS - 1, (i) => end("execution", 0.01 * (i + 1)));
  const twice = (first, last) => [end("execution", first, OPUS, "twice"), end("execution", last, OPUS, "twice")];
  const figures = (rows) => sessionFigures(rows, { stage: "execution", model: OPUS });
  close(figures([...starts, ...others, ...twice(9, 0.01 * MIN_ROWS)]).resetCost, 1 + (0.01 * (MIN_ROWS + 1)) / 2);
  assert.equal(figures([...starts, ...others.slice(1), ...twice(9, 9)]).resetCostSource, "fallback");
  assert.equal(figures([...starts, ...others, ...twice(9, null)]).resetCostSource, "fallback");
});

test("subagentFigures: the median implementer cost before its first edit, scaled; other roles and nulls are ignored", () => {
  const rows = [...times(MIN_ROWS, (i) => trace(0.1 * (i + 1))), trace(50, "devcycle:task-reviewer"), trace(null)];
  const f = subagentFigures(rows, { model: OPUS });
  assert.equal(f.resetCostSource, "measured");
  close(f.resetCost, 0.6);
  assert.deepEqual(subagentFigures(rows.slice(1), { model: SONNET }), subagentFallback);
  close(subagentFallback.resetCost, FALLBACK_FIGURES.subagent.resetCost);
});

test("readRepoRows reads every run file of the repository, and a missing store is no rows", () => withRunsDir((runs) => {
  const repo = makeTempDir("reset-figures-repo-");
  assert.deepEqual(readRepoRows(repo), []);
  const slugDir = join(runs, repoSlug(repo));
  mkdirSync(slugDir, { recursive: true });
  writeFileSync(join(slugDir, "a.jsonl"), `${JSON.stringify(start("planning", 1, 2))}\n`);
  writeFileSync(join(slugDir, "b.jsonl"), `${JSON.stringify(end("planning", 3))}\n`);
  assert.deepEqual(readRepoRows(repo).map((r) => r.kind).sort(), ["reset-cost", "session-end"]);
}));

test("readRepoRows keeps every good row beside a damaged line or file, and names each one it skipped", () => withRunsDir((runs) => {
  const repo = makeTempDir("reset-figures-torn-");
  const dir = join(runs, repoSlug(repo));
  mkdirSync(join(dir, "d.jsonl"), { recursive: true }); // a run file that cannot be read
  writeFileSync(join(dir, "a.jsonl"), `${JSON.stringify(start("planning", 1, 2))}\n{not json\n${JSON.stringify(end("planning", 3))}\n`);
  writeFileSync(join(dir, "c.jsonl"), '{"kind":"reset-co');
  const said = [];
  assert.deepEqual(readRepoRows(repo, (message) => said.push(message)).map((r) => r.kind), ["reset-cost", "session-end"]);
  assert.equal(said.length, 1);
  assert.match(said[0], /^reset-figures: skipped 3 .*a\.jsonl:2, c\.jsonl:1, d\.jsonl/);
}));

test("writeResetFigures writes the implementer figures where the hooks module reads them", () => withRunsDir(() => {
  const root = makeTempDir("reset-figures-root-");
  mkdirSync(join(root, ".devcycle"));
  const path = writeResetFigures(root, { model: SONNET });
  assert.equal(path, join(root, FIGURES_FILE));
  const written = JSON.parse(readFileSync(path, "utf8"));
  assert.deepEqual(written.implementer, { ...subagentFallback, model: SONNET });
  assert.ok(!Number.isNaN(Date.parse(written.writtenAt)));
}));
