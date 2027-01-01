// What a driver's recorded end means for whoever acts next, with no import at all, so the hooks
// module (hooks/devcycle-mod.mjs), which runs without Node, judges a result by the rule every script
// uses; src/execute/drive-result.mjs re-exports it beside the readers that need the filesystem.
export const RESULT_REL = ".devcycle/drive-result.json";
export const STOP_REQUEST_REL = ".devcycle/drive-stop-request";
// The ends a restart retries as they are: none of them needs a person.
export const RESUMABLE = new Set(["interrupted", "failed", "wait-cap", "crashed"]);
// A run that ends this many times in a row without progress fails the same way every time.
const NO_PROGRESS_LIMIT = 2;

export const resumableKey = (result) => (result.outcome === "budget" ? result.reason : result.outcome);

// `answer-gate` must never depend on the stage: hooks/lib/drive-start.mjs asks that alone, always with `execution`.
export function nextFor(result, stage) {
  if (result.outcome === "complete" || result.outcome === "left-execution") {
    // The cycle was rewound to execution since: that run's end no longer describes it.
    if (stage === "execution") return { next: "none" };
    // A run ends complete at the branch review. A later stage means an older driver ran on past it, or a session
    // moved the cycle since: either way that stage is resumed.
    return { next: result.outcome === "complete" && stage === "branch-review" ? "branch-review" : "resume-stage" };
  }
  const key = resumableKey(result);
  if (RESUMABLE.has(key))
    return result.noProgressEnds >= NO_PROGRESS_LIMIT ? { next: "answer-gate", reason: "no-progress" } : { next: "restart" };
  if (result.outcome === "gate-stop") return { next: "answer-gate" };
  // stalled, environment, stopped, the budget/max-usd only an older driver wrote — and an outcome this reader does not know.
  return { next: "answer-gate", reason: key ?? null };
}
