#!/usr/bin/env node
// Judges a candidate routing rule against the labelled rows and the reliability bar. What the bar
// means is owned by the 2026-12-04 "routing rules must pass a reliability bar" entry in
// docs/decisions/README.md; BAR is that entry in code. Separate module: no other script reads the
// fixture or computes a stratified risk ratio.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { loadPolicy, qualifiedRules } from "./model-policy.mjs";

export const BAR = Object.freeze({
  minRiskRatio: 2, minLowerBound: 1.5, maxFlaggedShare: 0.2,
  heldOut: Object.freeze({ flagged: 200, unflagged: 200, flaggedFailures: 30 }), resamples: 2000, seed: 533,
});

export const FIXTURE_PATH = fileURLToPath(new URL("../tests/fixtures/routing-tasks.csv", import.meta.url));

const NUMBER_COLUMNS = new Set(["cycle", "task", "repo", "files", "newFiles", "depCount", "steps", "f1", "f2", "f3"]);

function typed(column, cell) {
  if (cell === "") return null;
  if (column === "deps") return cell === "1";
  return NUMBER_COLUMNS.has(column) ? Number(cell) : cell;
}

export function loadFixture(path) {
  const [header, ...lines] = readFileSync(path, "utf8").trimEnd().split(/\r?\n/);
  const columns = header.split(",");
  return lines.map((line) => Object.fromEntries(line.split(",").map((cell, i) => [columns[i], typed(columns[i], cell)])));
}

// Seeded so the interval is reproducible from the decision entry alone.
function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// Per stratum: a flagged failures of n1 flagged, c unflagged failures of n0 unflagged.
function contributions(rows, flagged, outcome, stratum) {
  const groups = new Map();
  for (const row of rows) {
    const g = groups.get(stratum(row)) ?? { a: 0, n1: 0, c: 0, n0: 0 };
    if (flagged(row)) { g.n1 += 1; g.a += row[outcome]; } else { g.n0 += 1; g.c += row[outcome]; }
    groups.set(stratum(row), g);
  }
  return [...groups.values()].map(({ a, n1, c, n0 }) => (n1 && n0 ? [(a * n0) / (n1 + n0), (c * n1) / (n1 + n0)] : [0, 0]));
}

// null when neither group failed in any usable stratum; Infinity when only the flagged one did.
function riskRatio(parts) {
  const [num, den] = parts.reduce(([x, y], [a, b]) => [x + a, y + b], [0, 0]);
  return den === 0 ? (num === 0 ? null : Infinity) : num / den;
}

function bootstrapInterval(parts, bar) {
  const rand = mulberry32(bar.seed);
  const draws = [];
  for (let i = 0; i < bar.resamples; i++) {
    const picked = Array.from({ length: parts.length }, () => parts[Math.floor(rand() * parts.length)]);
    draws.push(riskRatio(picked) ?? 0);
  }
  draws.sort((x, y) => x - y);
  return [draws[Math.floor(0.025 * draws.length)], draws[Math.floor(0.975 * draws.length) - 1]];
}

function shuffled(rows, rand) {
  const out = [...rows];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const figure = (x) => (x === null ? "unmeasured" : x.toFixed(2));

// Each test is negated so an unmeasured figure counts as unmet.
function unmetEffects({ ratio, lowerBound, share }, bar) {
  const failed = [];
  if (!(ratio >= bar.minRiskRatio)) failed.push(`risk ratio ${figure(ratio)} < ${bar.minRiskRatio}`);
  if (!(lowerBound > bar.minLowerBound)) failed.push(`lower bound ${figure(lowerBound)} <= ${bar.minLowerBound}`);
  if (!(share <= bar.maxFlaggedShare)) failed.push(`flagged share ${figure(share * 100)}% > ${bar.maxFlaggedShare * 100}%`);
  return failed;
}

export function evaluateRule(rule, rows, bar = BAR) {
  const { fastFamily } = loadPolicy();
  const fast = rows.filter((row) => row.family === fastFamily);
  const matched = new Set(fast.filter((row) => qualifiedRules(row, { qualifiedRules: [rule] }).length > 0));
  const random = new Set(shuffled(fast, mulberry32(bar.seed + 1)).slice(0, matched.size));
  const byCycle = (row) => row.cycle;
  const byRepoMonth = (row) => `${row.repo} ${row.month}`;
  const parts = (outcome, stratum = byCycle, group = matched) => contributions(fast, (row) => group.has(row), outcome, stratum);

  const primary = parts("f2");
  const ratio = riskRatio(primary);
  const interval = bootstrapInterval(primary, bar);
  const flaggedShare = matched.size / fast.length;
  const failed = unmetEffects({ ratio, lowerBound: interval[0], share: flaggedShare }, bar);

  return {
    fastTier: fast.length,
    flagged: matched.size,
    unflagged: fast.length - matched.size,
    flaggedShare,
    flaggedFailures: [...matched].filter((row) => row.f2 === 1).length,
    riskRatio: ratio,
    riskRatioRepoMonth: riskRatio(parts("f2", byRepoMonth)),
    f1RiskRatio: riskRatio(parts("f1")),
    f3RiskRatio: riskRatio(parts("f3")),
    randomRiskRatio: riskRatio(parts("f2", byCycle, random)),
    interval,
    clauses: {
      effect: { pass: failed.length === 0, failed },
      sample: { pass: false, why: "fit-only rows: the held-out sample clause needs cycles started after the rule was committed" },
      randomised: rule.kind === "start"
        ? { pass: true, why: "not required of a start rule" }
        : { pass: false, why: "no randomised comparison exists (#533 non-goal)" },
    },
    verdict: failed.length
      ? `fails the effect clauses: ${failed.join("; ")}`
      : "meets the effect clauses; the held-out sample clause is unmet",
  };
}

export function judgeEmptySet(rules) {
  return rules.length === 0
    ? { pass: true, claim: "no pre-dispatch fact moves a task off rung 1 or above the session" }
    : { pass: false, claim: "the rule set is not empty: each rule is judged by the bar" };
}

const KNOWN_FLAGS = { "--rule": "value", "--shipped": "none", "--fixture": "value" };

function parseRule(raw) {
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(`--rule is not valid JSON: ${e.message}`);
  }
}

function cliJudge(argv) {
  const { flags } = parseFlags(argv, KNOWN_FLAGS);
  const rawRule = requireValue(flags, "--rule", "a rule as JSON");
  if ((rawRule !== undefined) === ("--shipped" in flags)) throw new Error("pass exactly one of --rule or --shipped");
  const rows = loadFixture(requireValue(flags, "--fixture") ?? FIXTURE_PATH);
  if (rawRule !== undefined) return evaluateRule(parseRule(rawRule), rows);
  const rules = loadPolicy().qualifiedRules;
  return { emptySet: judgeEmptySet(rules), rules: rules.map((rule) => evaluateRule(rule, rows)) };
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    console.log(JSON.stringify(cliJudge(process.argv.slice(2))));
  } catch (e) {
    console.error(`routing-bar: ${e.message}`);
    process.exit(2);
  }
}
