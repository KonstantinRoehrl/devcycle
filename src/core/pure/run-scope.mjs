// Which state file names an active devcycle run: a `run:` id and a stage a session does work in.
// Node-free, so the hooks module applies the same rule in-process that hooks/dispatch-sensor.mjs and
// hooks/mod-sink.mjs apply on disk.
import { field } from "./md-field-core.mjs";
import { RUN_ID } from "./run-id.mjs";
import { ACTIVE_STAGES } from "./stages.mjs";

export function activeRun(stateText) {
  const run = field(stateText, "run");
  const stage = field(stateText, "stage");
  return RUN_ID.test(run ?? "") && ACTIVE_STAGES.includes(stage) ? { run, stage } : null;
}
