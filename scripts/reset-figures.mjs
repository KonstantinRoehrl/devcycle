// Turns this repository's run records into the reset figures scripts/reset-rule.mjs prices with,
// falling back to that module's labelled figures below MIN_ROWS.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitToplevel } from "./git-identity.mjs";
import { readJournal } from "./journal.mjs";
import { FIGURES_FILE, MIN_ROWS, fallbackFigures, scaleResetCost } from "./reset-rule.mjs";
import { now } from "./stamp.mjs";

export function readRepoRows(cwd) {
  try {
    return readJournal(gitToplevel(cwd)).lines;
  } catch {
    // No rows makes every figure the fallback, which labels itself.
    return [];
  }
}

// Not scripts/doctor.mjs's: it imports scripts/depth-probe.mjs, which imports this module.
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// The rows whose dollar figure can be priced on `model`, each with that figure scaled to it.
const priced = (rows, figure, rowModel, model) => rows.flatMap((row) => {
  const usd = scaleResetCost(row[figure], row[rowModel], model);
  return usd === null ? [] : [{ row, usd }];
});

// A session records every distinct ending; the last one written at a stage is the one that closed it there.
export const lastSessionEnds = (rows) => [...new Map(
  rows.filter((r) => r?.kind === "session-end").map((r) => [`${r.sessionHash}\0${r.stage}`, r]),
).values()];

export function sessionFigures(rows, { stage, model }) {
  const of = (list) => list.filter((r) => r?.stage === stage);
  const startUps = priced(of(rows.filter((r) => r?.kind === "reset-cost")), "startUpUSD", "model", model);
  const closeOuts = priced(of(lastSessionEnds(rows)), "closeOutUSD", "model", model);
  if (startUps.length < MIN_ROWS || closeOuts.length < MIN_ROWS) return fallbackFigures({ role: "session", stage, model });
  return {
    resetCost: median(startUps.map((p) => p.usd)) + median(closeOuts.map((p) => p.usd)),
    resetCostSource: "measured",
    restartDepth: median(startUps.map((p) => p.row.restartDepth)),
  };
}

export function subagentFigures(rows, { model }) {
  const traces = rows.filter((r) => r?.kind === "agent-trace" && r.agentType === "devcycle:implementer");
  const costs = priced(traces, "costBeforeFirstEdit", "resolvedModel", model);
  if (costs.length < MIN_ROWS) {
    const { restartDepth, ...figures } = fallbackFigures({ role: "subagent", model });
    return figures;
  }
  return { resetCost: median(costs.map((p) => p.usd)), resetCostSource: "measured" };
}

export function writeResetFigures(root, { model }) {
  const path = join(root, FIGURES_FILE);
  const figures = { implementer: { ...subagentFigures(readRepoRows(root), { model }), model }, writtenAt: now() };
  writeFileSync(path, `${JSON.stringify(figures, null, 2)}\n`);
  return path;
}
