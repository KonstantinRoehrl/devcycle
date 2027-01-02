// The planning cost model (spec §7). It prices the segments a planning strategy drafts in from a
// fitted profile, and spends nothing: a projection is arithmetic over a task cut, never a run.
// src/plan/plan-strategy.mjs projects each decision with it; src/plan/plan-bench.mjs takes its
// per-task rates from it.
import { CACHE_WRITE_5M_MULTIPLIER, PLANNING_DEFAULT_MODELS, cacheReadDollars, priceFor } from "../core/pure/pricing.mjs";

// Input-token model of one drafting segment: a shared prefix and the pack, plus a base and a
// per-weight share for each task drafted in it.
export const PROFILE = Object.freeze({
  sharedPrefixTokens: 20000,
  packTokens: 8000,
  taskBaseTokens: 12000,
  tokensPerWeight: 4000,
});

// How drafting one task splits into turns (t), tool-result tokens (r) and output tokens (o): the
// medians `cost-model-fit.mjs --runs .devcycle/plan-bench/passes` printed on 2026-11-20 over 14
// drafter dispatches, an arm since removed. The session drafting inline is priced on the same shape.
export const DRAFT_SHAPE = Object.freeze({ t: 30.5, r: 26177, o: 36901 });

// USD per planned task. inline is the median of `cost-model-fit.mjs --rates .devcycle/plan-bench/passes`
// over every scored replay (n = 5), printed on 2026-11-22. It is a per-task figure across small, medium
// and one large entry, so a single large cut can sit far from it, and across three plugin vintages
// (phase1-baseline and phase2a ran before the context pack and contract-only plans; the phase3 passes
// alone would put `inline` near 0.71). checkpointed has one replay and keeps its assumed rate (#442's
// 0.32.x upper end) until a second one measures it. Execution is $2.5 (the observed Phase 1 medium
// baseline, about $5.5 for about 2 tasks).
export const PLANNING_RATES = Object.freeze({ inline: 0.97, checkpointed: 1.4 });
export const EXECUTION_RATE = 2.5;

// A pass entry is { id, errorPct }: the projection's error against what that benchmark pass spent.
export const CALIBRATION = Object.freeze({ passes: Object.freeze([]), maxErrorPct: 35 });

export const taskWeight = (task) => (task.files.length + task.produces) * (task.codePinned ? 2 : 1);

export const taskTokens = (task) => PROFILE.taskBaseTokens + PROFILE.tokensPerWeight * taskWeight(task);

export function isCalibrated(calibration = CALIBRATION) {
  return calibration.passes.filter((pass) => Math.abs(pass.errorPct) <= calibration.maxErrorPct).length >= 2;
}

// F is the fresh prefix, S the shared pack, R the tool results and O the output: each is written
// to the cache once, then T turns re-read the prefix, the pack and, on average, half of R and O.
// A segment's sums do not say how long each request's prompt was, so a model with a long-prompt tier is
// priced at its lower one.
export function segmentCost({ F, S, R, O, T }, price) {
  return (
    (price.in * CACHE_WRITE_5M_MULTIPLIER * (F + S + R + O) +
      cacheReadDollars(T * (F + S + (R + O) / 2), price) +
      price.out * O) /
    1e6
  );
}

const cents = (n) => Math.round(n * 100) / 100;

const draftSegment = (tasks) => {
  const { r, o, t } = DRAFT_SHAPE;
  const sum = tasks.reduce((total, task) => total + taskTokens(task), 0);
  const O = Math.round((sum * o) / (r + o));
  return { F: PROFILE.sharedPrefixTokens, S: PROFILE.packTokens, R: sum - O, O, T: t * tasks.length };
};

// `inline` drafts the whole cut in one segment and `checkpointed` one per wave, each in the session
// itself, so `sessionModel` prices both. A `split` drafts nothing and has no projection.
export function projectPlanning(strategy, cut, sessionModel = PLANNING_DEFAULT_MODELS.session) {
  if (strategy !== "inline" && strategy !== "checkpointed") return null;
  const waves = [...new Set(cut.map((task) => task.wave))].sort((a, b) => a - b);
  const segments = strategy === "inline"
    ? [draftSegment(cut)]
    : waves.map((wave) => draftSegment(cut.filter((task) => task.wave === wave)));
  const price = priceFor(sessionModel);
  return {
    segments: segments.length,
    tokens: segments.reduce((total, { F, S, R, O }) => total + F + S + R + O, 0),
    usd: cents(segments.reduce((total, segment) => total + segmentCost(segment, price), 0)),
    calibrated: isCalibrated(),
  };
}
