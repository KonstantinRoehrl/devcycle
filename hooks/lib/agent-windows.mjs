// The per-run file that carries a subagent's context window from the hooks module to
// hooks/dispatch-sensor.mjs: the SubagentStop input carries no window and the module cannot write
// files, so hooks/mod-sink.mjs appends what the module learned. Apart from run-context.mjs, which
// only reads the state file and the run record.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { eachRecord } from "../../src/core/jsonl.mjs";

export const agentWindowsPath = (devcycleDir, run) => join(devcycleDir, "agent-windows", `${run}.jsonl`);

export function recordAgentWindow(devcycleDir, run, agentId, window) {
  const file = agentWindowsPath(devcycleDir, run);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ agentId, window })}\n`);
}

export function platformWindowFor(devcycleDir, run, agentId) {
  let found = null;
  eachRecord(agentWindowsPath(devcycleDir, run), (line) => {
    if (line?.agentId === agentId && Number.isInteger(line.window) && line.window > 0) found = line.window;
  });
  return found;
}
