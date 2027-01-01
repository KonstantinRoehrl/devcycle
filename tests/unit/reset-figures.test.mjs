import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { repoSlug } from "../../src/core/run-store.mjs";
import { MIN_ROWS, fallbackFigures, fallbackTurns } from "../../src/measure/reset-rule.mjs";
import { expectedTurns, readRepoRows, sessionFigures } from "../../src/measure/reset-figures.mjs";

const OPUS = "claude-opus-5-5"; // cacheRead $0.2 per million
const SONNET = "claude-sonnet-5-5"; // cacheRead $0.1 per million
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
const start = (stage, startUpUSD, restartDepth, model = OPUS) => ({ kind: "reset-cost", stage, startUpUSD, restartDepth, model });
let sessions = 0;
const end = (stage, closeOutUSD, model = OPUS, sessionHash = `s${++sessions}`) => ({ kind: "session-end", sessionHash, stage, closeOutUSD, model });
const times = (n, make) => Array.from({ length: n }, (_, i) => make(i));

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
  const unpriced = [...times(MIN_ROWS, () => start("planning", 1, 90_000, "claude-zephyr-9")), ...times(MIN_ROWS, () => end("planning", 0.2))];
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

test("expectedTurns: four sessions use the fallback figure, five the measured median", () => {
  const worked = (turns, sessionHash = `s${++sessions}`, endedStage = "planning") => ({ kind: "session-end", sessionHash, stage: "execution", endedStage, turns });
  const four = [10, 20, 30, 40].map((n) => worked(n));
  const others = [end("planning", 0.1), worked(900, "other", "finish"), { ...worked(900), kind: "agent-cost" }];
  assert.deepEqual(expectedTurns([...four, ...others], "planning"), { nextTurns: fallbackTurns("planning"), nextTurnsSource: "fallback" });
  assert.deepEqual(expectedTurns([...four, ...others, worked(50)], "planning"), { nextTurns: 30, nextTurnsSource: "measured" });
});

test("expectedTurns: a session's last counted row stands, and a later row without turns does not replace it", () => {
  const row = (sessionHash, extra) => ({ kind: "session-end", sessionHash, stage: "execution", ...extra });
  const rows = ["a", "b", "c", "d", "e"].flatMap((s) => [
    row(s, { endedStage: "execution", turns: 5 }), row(s, { endedStage: "execution", turns: 12 }), row(s, { rule: "table" }),
  ]);
  assert.deepEqual(expectedTurns(rows, "execution"), { nextTurns: 12, nextTurnsSource: "measured" });
});
