import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { BAR, FIXTURE_PATH, evaluateRule, judgeEmptySet, loadFixture } from "../../scripts/routing-bar.mjs";
import { loadPolicy } from "../../scripts/model-policy.mjs";
import { fileURLToPath } from "node:url";
import "./helpers.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/routing-bar.mjs", import.meta.url));
const rows = loadFixture(FIXTURE_PATH);
const rule = (id, when, kind = "start") => ({ id, kind, reason: id, evaluation: "test", when });
const DEPS = rule("dependency declared", [{ fact: "deps", op: "==", value: true }]);
const FILES = rule("more than 5 files", [{ fact: "files", op: ">", value: 5 }]);
const near = (x, y) => Math.abs(x - y) < 1e-9;

// Forty cycles of ten fast-tier tasks: one flagged task per cycle, failing in three cycles of four; one unflagged failure per cycle.
const synthetic = [];
for (let cycle = 1; cycle <= 40; cycle++)
  for (let i = 0; i < 10; i++)
    synthetic.push({ cycle, repo: 1, month: "2026-12", family: "sonnet", files: i === 0 ? 9 : 2, f1: 0, f3: 0,
      f2: i === 0 ? (cycle % 4 ? 1 : 0) : i === 1 ? 1 : 0 });
const WIDE = (kind) => rule("wide", [{ fact: "files", op: ">", value: 8 }], kind);

test("the bar is the one the 2026-12-04 decision froze", () => {
  assert.deepEqual(BAR, { minRiskRatio: 2, minLowerBound: 1.5, maxFlaggedShare: 0.2,
    heldOut: { flagged: 200, unflagged: 200, flaggedFailures: 30 }, resamples: 2000, seed: 533 });
});

test("the fixture loads one typed row per first-round task", () => {
  assert.equal(rows.length, 1463);
  assert.equal(rows.filter((r) => r.family === loadPolicy().fastFamily).length, 970);
  assert.equal(typeof rows[0].deps, "boolean");
  for (const key of ["cycle", "files", "newFiles", "depCount", "steps", "f1", "f2", "f3"]) assert.equal(typeof rows[0][key], "number", key);
  assert.equal(rows[0].ceilingFamily, null);
});

test("the shipped rule set is empty and meets the empty-set clause; a non-empty set does not", () => {
  assert.deepEqual(judgeEmptySet(loadPolicy().qualifiedRules), { pass: true, claim: "no pre-dispatch fact moves a task off rung 1 or above the session" });
  assert.deepEqual(judgeEmptySet([DEPS]), { pass: false, claim: "the rule set is not empty: each rule is judged by the bar" });
});

test("each removed signal fails the effect clauses on the fit-only rows, by its effect figures", () => {
  for (const r of [DEPS, FILES]) {
    const v = evaluateRule(r, rows);
    assert.equal(v.fastTier, 970, r.id);
    assert.equal(v.clauses.effect.pass, false, r.id);
    assert.ok(v.riskRatio < BAR.minRiskRatio, `${r.id}: risk ratio ${v.riskRatio}`);
    assert.ok(v.flaggedShare > BAR.maxFlaggedShare, `${r.id}: flagged share ${v.flaggedShare}`);
    assert.ok(v.clauses.effect.failed.some((f) => f.startsWith("risk ratio ")), r.id);
    assert.ok(v.clauses.effect.failed.some((f) => f.startsWith("flagged share ")), r.id);
    assert.match(v.verdict, /^fails the effect clauses: /);
    assert.equal(v.interval.length, 2);
    for (const key of ["riskRatioRepoMonth", "f1RiskRatio", "f3RiskRatio", "randomRiskRatio"]) assert.equal(typeof v[key], "number", `${r.id} ${key}`);
  }
});

test("a rule with a real effect meets the effect clauses and still not the held-out sample clause", () => {
  const v = evaluateRule(WIDE("start"), synthetic);
  assert.deepEqual([v.fastTier, v.flagged, v.unflagged, v.flaggedShare, v.flaggedFailures], [400, 40, 360, 0.1, 30]);
  assert.ok(near(v.riskRatio, 6.75), String(v.riskRatio));
  assert.ok(v.interval[0] > BAR.minLowerBound && v.interval[0] <= v.riskRatio && v.interval[1] >= v.riskRatio, String(v.interval));
  assert.deepEqual(v.clauses.effect, { pass: true, failed: [] });
  assert.equal(v.clauses.sample.pass, false);
  assert.equal(v.clauses.randomised.pass, true);
  assert.equal(v.verdict, "meets the effect clauses; the held-out sample clause is unmet");
  assert.deepEqual(evaluateRule(WIDE("start"), synthetic).interval, v.interval, "the seed makes the interval reproducible");
  assert.equal(evaluateRule(WIDE("list"), synthetic).clauses.randomised.pass, false);
});

test("the CLI judges one rule, or the shipped set", () => {
  const cli = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  const shipped = cli(["--shipped"]);
  assert.equal(shipped.status, 0, shipped.stderr);
  assert.deepEqual(JSON.parse(shipped.stdout), { emptySet: judgeEmptySet([]), rules: [] });
  const one = cli(["--rule", JSON.stringify(DEPS)]);
  assert.equal(one.status, 0, one.stderr);
  assert.match(JSON.parse(one.stdout).verdict, /^fails the effect clauses/);
  const bad = cli(["--rule", "{not json"]);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^routing-bar: /);
});
