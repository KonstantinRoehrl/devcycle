import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { writeInto } from "./helpers.mjs";
import { KNOBS, THRESHOLDS, cutMetrics, chooseStrategy, parseCut, sizeWarnings } from "../../src/plan/plan-strategy.mjs";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../src/plan/plan-strategy.mjs", import.meta.url));
const task = (num, wave, { deps = [], files = [`f${num}.mjs`, `t${num}.mjs`, `g${num}.mjs`], produces = 2, lines = 100, ...flags } = {}) =>
  ({ num, wave, deps, files, produces, lines, ...flags });
// Tasks numbered consecutively, `sizes[i]` of them in wave i + 1; each later-wave task depends on the first task of the wave before.
function wideCut(sizes) {
  const cut = [];
  let num = 0;
  let previousFirst = null;
  sizes.forEach((size, i) => {
    const first = num + 1;
    for (let j = 0; j < size; j++) cut.push(task(++num, i + 1, { deps: i === 0 ? [] : [previousFirst] }));
    previousFirst = first;
  });
  return cut;
}

test("cutMetrics reports task count, weight and wave count", () => {
  const cut = [
    task(1, 1, { files: ["a"], produces: 1 }), task(2, 1, { files: ["b"], produces: 1 }),
    task(3, 2, { deps: [1], files: ["c"], produces: 0 }), task(4, 2, { files: ["a"], produces: 1 }),
  ];
  assert.deepEqual(cutMetrics(cut), { n: 4, e: 7, waves: 2 });
});

test("auto keeps a cut of 12 tasks or fewer inline, and a light cut of up to 25", () => {
  assert.equal(chooseStrategy(wideCut([12])).strategy, "inline");
  const light = Array.from({ length: 20 }, (_, i) => task(i + 1, 1, { files: [`l${i}`], produces: 0 }));
  const r = chooseStrategy(light);
  assert.deepEqual([r.strategy, r.metrics.e], ["inline", 20]);
});

test("auto checkpoints every cut above the inline range, however wide or loosely coupled", () => {
  for (const sizes of [Array(14).fill(1), [3, 3, 3, 3, 3], [9, 6], [10, 4]])
    assert.equal(chooseStrategy(wideCut(sizes)).strategy, "checkpointed", `waves of ${sizes}`);
});

test("auto suggests splitting a cut above 25 tasks", () => {
  assert.equal(chooseStrategy(wideCut([13, 13])).strategy, "split");
});

test("a knob forces its arm, and a removed arm is no knob value", () => {
  const big = wideCut([3, 3, 3, 3, 3]);
  assert.deepEqual(KNOBS, ["auto", "inline", "checkpointed"]);
  assert.equal(chooseStrategy(big, "inline").strategy, "inline");
  assert.equal(chooseStrategy(wideCut([2]), "checkpointed").strategy, "checkpointed");
  assert.throws(() => chooseStrategy(big, "grouped"), /unknown planningStrategy "grouped", expected one of auto, inline, checkpointed$/);
});

test("the thresholds are pinned", () => {
  assert.deepEqual(THRESHOLDS, { inlineMaxTasks: 12, inlineMaxWeight: 30, splitAboveTasks: 25 });
});

test("est is the projected planning USD, and a split has no estimate", () => {
  const r = chooseStrategy(wideCut([12]));
  assert.equal(r.est, r.projection.usd);
  assert.equal(r.projection.segments, 1);
  const split = chooseStrategy(wideCut([13, 13]));
  assert.deepEqual([split.est, split.projection], [null, null]);
});

test("parseCut accepts a well-formed cut and names every defect", () => {
  assert.deepEqual(parseCut(JSON.stringify(wideCut([2, 1]))).errors, []);
  const bad = parseCut(JSON.stringify([task(1, 1), task(1, 1), task(2, 0), task(3, 1, { deps: [9] }), task(4, 1, { deps: [3] }), { num: 5 }]));
  assert.deepEqual(bad.errors, [
    "task 1 appears twice",
    "task 2: wave must be a positive integer",
    "task 5: needs wave, deps, files and produces",
    "task 3: depends on Task 9, which the cut does not hold",
    "task 4: depends on Task 3, which is not in an earlier wave",
  ]);
  assert.deepEqual(parseCut("not json").errors, ["the cut is not valid JSON"]);
  assert.deepEqual(parseCut("{}").errors, ["the cut must be a JSON array of tasks"]);
});

test("the CLI prints the decision as JSON and refuses a malformed cut", () => {
  const dir = makeTempDir("plan-strategy-");
  const good = writeInto(dir, "cut.json", JSON.stringify(wideCut([9, 6])));
  const ok = spawnSync("node", [SCRIPT, good, "--planningStrategy", "auto"], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  const out = JSON.parse(ok.stdout);
  assert.deepEqual(Object.keys(out), ["strategy", "est", "projection", "reason", "metrics", "warnings"]);
  assert.deepEqual([out.strategy, out.projection.segments, out.projection.calibrated], ["checkpointed", 2, false]);
  const bad = spawnSync("node", [SCRIPT, writeInto(dir, "bad.json", "{}")], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /plan-strategy: the cut must be a JSON array of tasks/);
});

test("the CLI runs a value an older version offered as auto, without a warning", () => {
  const cut = writeInto(makeTempDir("plan-strategy-"), "cut.json", JSON.stringify(wideCut([9, 6])));
  const run = (value) => spawnSync("node", [SCRIPT, cut, "--planningStrategy", value, "--sessionModel", "claude-opus-5-6"], { encoding: "utf8" });
  const auto = run("auto");
  for (const retired of ["grouped", "status-quo"]) {
    const r = run(retired);
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, auto.stdout, ""], retired);
  }
});

test("the CLI prices the session on --sessionModel, and falls back with a warning on an id it cannot price", () => {
  const dir = makeTempDir("plan-strategy-");
  const cut = writeInto(dir, "cut.json", JSON.stringify(wideCut([3])));
  const run = (...extra) => {
    const r = spawnSync("node", [SCRIPT, cut, "--planningStrategy", "inline", ...extra], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const base = run();
  assert.deepEqual(base.warnings, ["no --sessionModel given; priced the session as claude-opus-5-6"]);
  const sonnet = run("--sessionModel", "claude-sonnet-5-5");
  assert.ok(sonnet.est < base.est, `${sonnet.est} vs ${base.est}`);
  assert.deepEqual(sonnet.warnings, []);
  const unknown = run("--sessionModel", "claude-nope-9");
  assert.equal(unknown.est, base.est, "the default session model prices it");
  assert.equal(unknown.warnings.length, 1);
  assert.match(unknown.warnings[0], /claude-nope-9/);
});

test("the CLI prices a host-wrapped --sessionModel id like its bare id, and warns only on an id still unpriced after canonicalizing", () => {
  const dir = makeTempDir("plan-strategy-");
  const cut = writeInto(dir, "cut.json", JSON.stringify(wideCut([3])));
  const run = (...extra) => {
    const r = spawnSync("node", [SCRIPT, cut, "--planningStrategy", "inline", ...extra], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const base = run();
  const bare = run("--sessionModel", "claude-sonnet-5-5");
  assert.ok(bare.est < base.est, "the bare id must price below the default, or the wrapped checks pass vacuously");
  for (const wrapped of ["claude-sonnet-5-5[1m]", "eu.anthropic.claude-sonnet-5-5-v1:0"]) {
    const out = run("--sessionModel", wrapped);
    assert.equal(out.est, bare.est, wrapped);
    assert.equal(out.projection.usd, bare.projection.usd, wrapped);
    assert.deepEqual(out.warnings, [], wrapped);
  }
  const unknown = run("--sessionModel", "claude-nope-9[1m]");
  assert.equal(unknown.est, base.est, "the default session model prices it");
  assert.equal(unknown.projection.usd, base.projection.usd);
  assert.equal(unknown.warnings.length, 1);
  assert.match(unknown.warnings[0], /claude-nope-9\[1m\]/, "names the id as given");
  assert.match(unknown.warnings[0], /claude-nope-9\b(?!\[)/, "names the canonical form when canonicalizing changed it");
});

test("the CLI prices a dated snapshot --sessionModel as its undated priced id, and keeps a dated id the table prices as given", () => {
  const dir = makeTempDir("plan-strategy-");
  const cut = writeInto(dir, "cut.json", JSON.stringify(wideCut([3])));
  const run = (...extra) => {
    const r = spawnSync("node", [SCRIPT, cut, "--planningStrategy", "inline", ...extra], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const base = run();
  const bare = run("--sessionModel", "claude-sonnet-5-5");
  assert.ok(bare.est < base.est, "the bare id must price below the default, or the dated check passes vacuously");
  for (const dated of ["claude-sonnet-5-5-20251101", "claude-sonnet-5-5-20251101[1m]"]) {
    const out = run("--sessionModel", dated);
    assert.equal(out.est, bare.est, dated);
    assert.equal(out.projection.usd, bare.projection.usd, dated);
    assert.deepEqual(out.warnings, [], dated);
  }
  const haiku = run("--sessionModel", "claude-haiku-4-5-20251001");
  assert.ok(haiku.est < bare.est, "a dated id the table prices keeps its own price");
  assert.deepEqual(haiku.warnings, []);
  const unknownDated = run("--sessionModel", "claude-nope-9-20251101");
  assert.equal(unknownDated.est, base.est, "the default session model prices it");
  assert.equal(unknownDated.warnings.length, 1);
  assert.match(unknownDated.warnings[0], /claude-nope-9-20251101/);
});

test("the CLI warns about a cut task above the size bound or with no line estimate, and keeps the strategy", () => {
  const dir = makeTempDir("plan-strategy-");
  const run = (cut) => {
    const r = spawnSync("node", [SCRIPT, writeInto(dir, "cut.json", JSON.stringify(cut)), "--sessionModel", "claude-sonnet-5-5"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const sized = run([task(1, 1, { lines: 500 }), task(2, 1), task(3, 1), task(4, 1)]);
  assert.deepEqual(sized.warnings, []);
  const out = run([task(1, 1, { lines: 501 }), task(2, 1, { lines: 900 }), task(3, 1, { lines: null }), task(4, 1, { lines: 0 })]);
  assert.equal(out.warnings.length, 2);
  assert.match(out.warnings[0], /^above the 500-line bound: Task 1 \(501\), Task 2 \(900\); split where/);
  assert.match(out.warnings[1], /^no estimated lines: Task 3, Task 4; add "lines" to the cut$/);
  assert.deepEqual({ ...out, warnings: [] }, sized);
});

test("a task above the bound that gives its reason in the cut is not warned about; a blank reason still is", () => {
  assert.deepEqual(sizeWarnings([task(1, 1, { lines: 900, sizeReason: "one rename across many files" })]), []);
  const [warning, ...rest] = sizeWarnings([task(1, 1, { lines: 900, sizeReason: "  " }), task(2, 1, { lines: 640, sizeReason: "one rename" })]);
  assert.deepEqual(rest, []);
  assert.match(warning, /^above the 500-line bound: Task 1 \(900\);/);
});

test("the CLI exits 2 on a usage error and 1 on an unreadable cut", () => {
  const dir = makeTempDir("plan-strategy-");
  const good = writeInto(dir, "cut.json", JSON.stringify(wideCut([3])));
  const noPath = spawnSync("node", [SCRIPT], { encoding: "utf8" });
  assert.equal(noPath.status, 2);
  const badKnob = spawnSync("node", [SCRIPT, good, "--planningStrategy", "nope"], { encoding: "utf8" });
  assert.equal(badKnob.status, 2);
  assert.match(badKnob.stderr, /plan-strategy: unknown planningStrategy "nope"/);
  const missing = spawnSync("node", [SCRIPT, `${dir}/absent.json`], { encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /plan-strategy: cannot read/);
});
