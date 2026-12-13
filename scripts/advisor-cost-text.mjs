// Owns every rendering of an advisor cost. Imports nothing: the hooks module's import closure may include it.

export function advisorCostText({ costUsd, unmeasured }, form = "run") {
  // With sessions unmeasured, a zero sum is no measurement; with none, it is a real zero.
  if (costUsd === null || (unmeasured > 0 && costUsd === 0)) return "cost unknown";
  const dollars = `$${costUsd.toFixed(2)}`;
  if (unmeasured === 0) return dollars;
  if (form === "band") return `≥ ${dollars}`;
  if (form === "session") return `at least ${dollars}`;
  return `at least ${dollars} (${unmeasured} session${unmeasured === 1 ? "" : "s"} unmeasured)`;
}

export function advisorBandSegment({ alias, calls, costUsd, unmeasured, countUnknown }) {
  return `advisor ${alias ? `${alias} ` : ""}${countUnknown ? "≥" : ""}${calls}× ${advisorCostText({ costUsd, unmeasured }, "band")}`;
}
