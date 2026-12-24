// Holds a pinned model under the orchestrator's ceiling: a set model setting names one model id, and
// a pin that ranks above the session's own model resolves to that model instead.
// scripts/model-policy.mjs owns which model each role gets and calls this file for a set setting;
// references/model-routing.md states the policy in prose.
//
// `model: null` means "dispatch with no model override" — the session tier, which inherits the
// orchestrator's own model and therefore cannot exceed it. Every unresolvable case converges on
// that one form, because it is the only dispatch that cannot break the ceiling invariant.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DEFAULT_TABLE = fileURLToPath(new URL("../references/model-tiers.json", import.meta.url));

export function loadTable(path = DEFAULT_TABLE) {
  return JSON.parse(readFileSync(path, "utf8"));
}

// The pinned id, or null when the value names no single model: empty, `auto`, a literal
// ${user_config...} placeholder, or anything holding a comma or whitespace.
export function parsePin(value) {
  const id = (value ?? "").trim();
  return !id || id === "auto" || id.startsWith("${user_config") || /[,\s]/.test(id) ? null : id;
}

// Rank by family, never by version inside a family: a newer Sonnet does not outrank an older Opus.
export function rank(id, table) {
  for (const entry of table) if (new RegExp(entry.match, "i").test(id)) return entry.rank;
  return null;
}

export function resolveModel({ value, orchestratorId, table }) {
  const pinned = parsePin(value);
  const sessionTier = (outcome) => ({ model: null, outcome });

  if (pinned === null) return sessionTier("model session (auto)");

  const ceiling = rank(orchestratorId, table);
  if (ceiling === null) return sessionTier(`model session (ceiling: ${orchestratorId} unranked)`);

  const pinnedRank = rank(pinned, table);
  if (pinnedRank === null) return sessionTier(`model session (ceiling: ${pinned} unranked)`);
  if (pinnedRank <= ceiling) return { model: pinned, outcome: `model ${pinned} (pinned)` };
  return { model: orchestratorId, outcome: `model ${orchestratorId} (pinned, clamped from ${pinned})` };
}
