#!/usr/bin/env node
// The planning-strategy decision table (spec §8). The coordinator writes its task cut as a JSON array,
// runs this script on it, and logs the result as stage-log key `drafting-plan`. THRESHOLDS are initial
// values: the planning benchmark tunes them, and the figures it settles on move here with a
// docs/decisions/README.md entry.
//
// A cut task is { num, wave, deps: number[], files: string[], produces: number, lines?, codePinned?,
// sizeReason? }. `produces` counts the interfaces the task produces; `lines`
// estimates its changed lines, and a task without it, or above the bound with no `sizeReason`, is warned about,
// never refused.
import { readFileSync } from "node:fs";
import { isMain } from "../../scripts/is-main.mjs";
import { parseFlags } from "../../scripts/cli-flags.mjs";
import { projectPlanning, taskWeight } from "./plan-cost.mjs";
import { canonicalModelId } from "../../scripts/depth-bands.mjs";
import { PLANNING_DEFAULT_MODELS, parseModelId, priceFor } from "../../scripts/pricing.mjs";
import { ROSTER, isRetired } from "../../scripts/resolve-knobs.mjs";
import { TASK_LINE_BOUND } from "../../scripts/task-size-check.mjs";

export const THRESHOLDS = Object.freeze({
  inlineMaxTasks: 12,
  inlineMaxWeight: 30,
  splitAboveTasks: 25,
});

const KNOB = ROSTER.find(({ key }) => key === "planningStrategy");
export const KNOBS = Object.freeze([...KNOB.values]);

export function cutMetrics(cut) {
  return {
    n: cut.length,
    e: cut.reduce((sum, task) => sum + taskWeight(task), 0),
    waves: new Set(cut.map((task) => task.wave)).size,
  };
}

// Size warnings at the cut, one line per kind, so a task is split before anything is drafted for it.
export function sizeWarnings(cut) {
  const sized = (task) => Number.isInteger(task.lines) && task.lines > 0;
  const reasoned = (task) => typeof task.sizeReason === "string" && task.sizeReason.trim() !== "";
  const above = cut.filter((task) => sized(task) && task.lines > TASK_LINE_BOUND && !reasoned(task));
  const unsized = cut.filter((task) => !sized(task));
  const warnings = [];
  if (above.length)
    warnings.push(`above the ${TASK_LINE_BOUND}-line bound: ${above.map((task) => `Task ${task.num} (${task.lines})`).join(", ")}; split where a reviewer could reject one part and accept the other, or give the reason as "sizeReason" in the cut`);
  if (unsized.length)
    warnings.push(`no estimated lines: ${unsized.map((task) => `Task ${task.num}`).join(", ")}; add "lines" to the cut`);
  return warnings;
}

export function chooseStrategy(cut, knob = "auto", sessionModel = PLANNING_DEFAULT_MODELS.session) {
  if (!KNOBS.includes(knob)) throw new RangeError(`unknown planningStrategy "${knob}", expected one of ${KNOBS.join(", ")}`);
  const metrics = cutMetrics(cut);
  const decide = (strategy, reason) => {
    const projection = projectPlanning(strategy, cut, sessionModel);
    return { strategy, est: projection ? projection.usd : null, projection, metrics, reason };
  };
  if (knob !== KNOB.fallback) return decide(knob, `the planningStrategy knob forces ${knob} drafting`);
  if (metrics.n > THRESHOLDS.splitAboveTasks) {
    return decide("split", `${metrics.n} tasks is above ${THRESHOLDS.splitAboveTasks}; suggest splitting the spec`);
  }
  if (metrics.n <= THRESHOLDS.inlineMaxTasks || metrics.e <= THRESHOLDS.inlineMaxWeight) {
    return decide("inline", `${metrics.n} tasks of weight ${metrics.e} fit one inline pass`);
  }
  return decide("checkpointed", `${metrics.n} tasks of weight ${metrics.e} are too many for one inline pass`);
}

export function parseCut(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { cut: [], errors: ["the cut is not valid JSON"] };
  }
  if (!Array.isArray(parsed)) return { cut: [], errors: ["the cut must be a JSON array of tasks"] };
  const errors = [];
  const kept = [];
  const seen = new Set();
  parsed.forEach((entry, i) => {
    if (entry === null || typeof entry !== "object" || !Number.isInteger(entry.num)) {
      errors.push(`entry ${i + 1}: needs an integer num`);
      return;
    }
    const label = `task ${entry.num}`;
    if (seen.has(entry.num)) {
      errors.push(`${label} appears twice`);
      return;
    }
    seen.add(entry.num);
    const complete =
      entry.wave !== undefined &&
      Array.isArray(entry.deps) && entry.deps.every(Number.isInteger) &&
      Array.isArray(entry.files) && entry.files.every((file) => typeof file === "string") &&
      Number.isFinite(entry.produces);
    if (!complete) {
      errors.push(`${label}: needs wave, deps, files and produces`);
      return;
    }
    if (!Number.isInteger(entry.wave) || entry.wave < 1) {
      errors.push(`${label}: wave must be a positive integer`);
      return;
    }
    kept.push(entry);
  });
  const waveOf = new Map(kept.map((task) => [task.num, task.wave]));
  for (const task of kept) {
    for (const dep of task.deps) {
      if (!waveOf.has(dep)) errors.push(`task ${task.num}: depends on Task ${dep}, which the cut does not hold`);
      else if (waveOf.get(dep) >= task.wave) errors.push(`task ${task.num}: depends on Task ${dep}, which is not in an earlier wave`);
    }
  }
  return { cut: kept, errors };
}

const USAGE = "usage: plan-strategy.mjs <task-cut.json> [--planningStrategy <value>] [--sessionModel <model id>]";

function usage(message) {
  if (message) console.error(`plan-strategy: ${message}`);
  console.error(USAGE);
  process.exit(2);
}

function main(argv) {
  let parsed;
  try {
    parsed = parseFlags(argv, { "--planningStrategy": "value", "--sessionModel": "value" }, { allowPositionals: true, requireValues: "nonEmpty" });
  } catch (e) {
    usage(e.message);
  }
  const { flags, positionals } = parsed;
  if (positionals.length !== 1) usage();
  const given = flags["--planningStrategy"] ?? KNOB.fallback;
  const knob = isRetired(KNOB, given) ? KNOB.fallback : given;
  if (!KNOBS.includes(knob)) usage(`unknown planningStrategy "${knob}", expected one of ${KNOBS.join(", ")}`);
  let text;
  try {
    text = readFileSync(positionals[0], "utf8");
  } catch (e) {
    console.error(`plan-strategy: cannot read ${positionals[0]}: ${e.code ?? e.message}`);
    process.exit(1);
  }
  const { cut, errors } = parseCut(text);
  if (errors.length) {
    for (const error of errors) console.error(`plan-strategy: ${error}`);
    process.exit(1);
  }
  // The session model prices the drafting. A dated snapshot the table does not hold
  // falls back to its undated id (the grammar's owner is pricing.mjs), and an id neither form prices keeps
  // the default and says so, because a guessed price would be presented as a measured one. An omitted flag
  // says so too: the default is Opus, so a Sonnet session would otherwise be silently overpriced.
  const warnings = sizeWarnings(cut);
  let pricedAs = PLANNING_DEFAULT_MODELS.session;
  const sessionModel = flags["--sessionModel"];
  if (sessionModel === undefined) {
    warnings.push(`no --sessionModel given; priced the session as ${pricedAs}`);
  } else {
    const canonical = canonicalModelId(sessionModel);
    const parsed = parseModelId(canonical);
    const undated = parsed && /-\d{8}$/.test(canonical) ? `claude-${parsed.family}-${parsed.version.join("-")}` : null;
    const priced = [canonical, undated].find((id) => id && priceFor(id));
    if (priced) pricedAs = priced;
    else {
      const named = canonical === sessionModel ? sessionModel : `${sessionModel} (${canonical})`;
      warnings.push(`--sessionModel ${named} has no price in scripts/pricing.mjs; priced the session as ${pricedAs}`);
    }
  }
  const { strategy, est, projection, reason, metrics } = chooseStrategy(cut, knob, pricedAs);
  console.log(JSON.stringify({ strategy, est, projection, reason, metrics, warnings }, null, 2));
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
