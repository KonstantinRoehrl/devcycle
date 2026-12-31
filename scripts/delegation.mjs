// Reading the state file's `- delegated:` row (#722), by which a request hands triage and the spec,
// never the plan, to the agent for one cycle. This module owns reading that row only:
// references/resume.md § The state file owns its shape and references/delegated-approval.md what a
// delegation allows. Library, no CLI.
import { field } from "../src/core/pure/md-field-core.mjs";

const STANDING = /^triage, brainstorm — ".+"$/;
const WITHDRAWN = /^withdrawn \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** "standing", "withdrawn" or "malformed"; null when the state file has no `delegated:` row. */
export function delegationOf(stateText) {
  const row = field(stateText, "delegated");
  if (row === null) return null;
  if (STANDING.test(row)) return "standing";
  return WITHDRAWN.test(row) ? "withdrawn" : "malformed";
}

/** Why this cycle may not take the short path, or null. A malformed row refuses like a standing one. */
export function shortPathRefusal(stateText) {
  const delegation = delegationOf(stateText);
  if (delegation === null || delegation === "withdrawn") return null;
  return "a delegated cycle takes no short path, which has no plan gate for the user — set size: none and run the normal stages";
}
