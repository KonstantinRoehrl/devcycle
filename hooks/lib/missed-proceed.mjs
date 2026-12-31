// Owns the missed-proceed rule: a walked session that ended its turn at a `Continue` handoff boundary
// without running the `--pending` mark has not started the next stage, and hooks/proceed-guard.mjs
// sends it back to work with the reason this module returns. A `/devcycle:stop` mark is also a
// `Continue` ending, so the rule and the `stopped:` row exclude it: a stopped cycle must stay stopped.
import { field } from "../../src/core/pure/md-field-core.mjs";
import { parseHandoff } from "../../scripts/handoff-mark.mjs";

const reasonFor = (stage) => `This boundary's context action was Continue, so no clear is needed. Run node "\${CLAUDE_PLUGIN_ROOT}/scripts/handoff-mark.mjs" --state .devcycle/state.md --pending and start ${stage} now. If the user asked you to stop here, end your turn again.`;

// `sessionEnds` is this session's `session-end` run-record rows in file order; only the last one says
// how the boundary the session just stopped at was classified.
export function missedProceedReason({ stateText, sessionEnds }) {
  const { state, stamp } = parseHandoff(field(stateText, "handoff"));
  const stage = field(stateText, "stage");
  if (state !== "ready" || stamp === null || !stage || stage === "done") return null;
  if (field(stateText, "stopped") !== null) return null;
  const last = sessionEnds.at(-1);
  if (!last || last.action !== "continue" || last.rule === "stopped" || last.stage !== stage || last.ts < stamp) return null;
  return reasonFor(stage);
}
