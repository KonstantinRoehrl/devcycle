// The severity scale of a finding, most severe first.
export const SEVERITIES = Object.freeze(["critical", "high", "medium", "low"]);

// Lower is more severe; a value off the scale ranks after all of them.
export function severityRank(severity) {
  const rank = SEVERITIES.indexOf(severity);
  return rank === -1 ? SEVERITIES.length : rank;
}

// references/findings.md § Severity: what ranks above medium blocks.
export const blocks = (severity) => severityRank(severity) < severityRank("medium");
