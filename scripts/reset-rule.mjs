// The one reset rule sessions and subagents ask: keep going while the extra cache-read cost carried past
// the depth a fresh replacement would restart at is under the cost of a reset, reset once it reaches it,
// never continue past the ceiling. The greedy TCP-acknowledgment rule, 2-competitive with no forecast
// (docs/audits/2026-12-03-context-reset-research.md § 1). No Node import: the hooks module asks it too.
import { CEILING, budgetBand, canonicalModelId, wholePercent } from "./depth-bands.mjs";
import { PLANNING_DEFAULT_MODELS, cacheReadDollars, priceFor } from "./pricing.mjs";

// Where scripts/reset-figures.mjs writes the subagent figures the hooks module reads.
export const FIGURES_FILE = ".devcycle/reset-figures.json";

// Fewer measured rows than this and a figure is the fallback below.
export const MIN_ROWS = 5;

// The depth audit's figures (docs/audits/2026-12-02-context-depth-bands.md, M1 after its fixes), priced on
// the session and implementer default models (assumption: the audit names no model per figure).
export const FALLBACK_FIGURES = Object.freeze({
  model: PLANNING_DEFAULT_MODELS.session,
  resetCost: Object.freeze({ planning: 1.98, execution: 0.61, other: 0.72 }),
  restartDepth: 95_407,
  subagent: Object.freeze({ model: PLANNING_DEFAULT_MODELS.implementer, resetCost: 0.445 }),
});

// Exact prices only: an inferred price would present a guessed cost as a measured one.
const priceOf = (model) => (typeof model === "string" && model !== "" ? priceFor(canonicalModelId(model)) : null);
// cacheReadDollars answers per million tokens.
const readPerToken = (price) => cacheReadDollars(1, price) / 1e6;

export function scaleResetCost(usd, fromModel, toModel) {
  const from = priceOf(fromModel);
  const to = priceOf(toModel);
  if (typeof usd !== "number" || !from || !to) return null;
  return (usd * readPerToken(to)) / readPerToken(from);
}

export function carriedCost(depths, restartDepth, model) {
  const price = priceOf(model);
  if (!price) return null;
  let tokens = 0;
  for (const depth of depths) tokens += Math.max(0, depth - restartDepth);
  return tokens * readPerToken(price);
}

export function fallbackFigures({ role, stage, model }) {
  if (role === "subagent") {
    const { model: from, resetCost } = FALLBACK_FIGURES.subagent;
    return { resetCost: scaleResetCost(resetCost, from, model), resetCostSource: "fallback", restartDepth: null };
  }
  const key = stage === "planning" || stage === "execution" ? stage : "other";
  return {
    resetCost: scaleResetCost(FALLBACK_FIGURES.resetCost[key], FALLBACK_FIGURES.model, model),
    resetCostSource: "fallback",
    restartDepth: FALLBACK_FIGURES.restartDepth,
  };
}

const BAND_ACTION = Object.freeze({ "hard-stop": "reset", "over-budget": "reset-at-boundary", ok: "continue" });

// The same inputs give the same answer whoever asks: a session and a subagent differ only in the figures.
export function resetAnswer({ depths, restartDepth, resetCost, resetCostSource, model, window }) {
  const depth = depths?.length ? depths.at(-1) : null;
  const known = Number.isFinite(window) && window > 0;
  const carried = depths?.length && Number.isFinite(restartDepth) ? carriedCost(depths, restartDepth, model) : null;
  const answer = (action, rule, reason) => ({
    action, rule, reason, carried, resetCost: resetCost ?? null, resetCostSource: resetCostSource ?? null,
    depth, window: known ? window : null, ceilingDepth: known ? Math.floor(CEILING * window) : null,
  });
  if (depth === null) return answer("unknown", "fallback", "no measured request");
  if (!known) return answer("unknown", "fallback", "window unknown");
  if (depth >= CEILING * window) return answer("reset", "ceiling", `depth at or past the ${wholePercent(CEILING)}% ceiling`);
  const missing = !Number.isFinite(restartDepth) ? "restart depth unknown"
    : carried === null ? `no price for ${model}`
    : typeof resetCost !== "number" ? "reset cost unknown" : null;
  if (missing) {
    const band = budgetBand(depth, window);
    return answer(BAND_ACTION[band], "fallback", `${missing}; ${band} band`);
  }
  return carried >= resetCost
    ? answer("reset", "cost", "carried cost reached the reset cost")
    : answer("continue", "cost", "carried cost under the reset cost");
}
