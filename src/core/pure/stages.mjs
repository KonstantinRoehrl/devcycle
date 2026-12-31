// Devcycle's stage names. RECORD_STAGES is the one written list and every other group derives from it.
// Node-free, so the hooks module applies the same lists. scripts/validate.mjs check 45 holds
// commands/cycle.md's enum and the run-record schema's enums to these groups.
const without = (list, ...names) => Object.freeze(list.filter((stage) => !names.includes(stage)));
const withDone = (list) => Object.freeze([...list, "done"]);

// What a run's `stage` row or a lesson can name, in the run-record schema's order. `sweep` stays: no
// cycle enters it any more, but old records still name it.
export const RECORD_STAGES = Object.freeze([
  "scoping", "audit", "diagnosis", "brainstorm", "planning", "execution",
  "branch-review", "on-device", "fast-path", "sweep", "receiving-review", "finish", "maintain",
]);

// The state file's `stage:` values, as commands/cycle.md lists them: resume-check.mjs.
export const CYCLE_STAGES = withDone(without(RECORD_STAGES, "sweep", "maintain"));

// What a `session` row can name.
export const SESSION_STAGES = withDone(RECORD_STAGES);

// What makes a state file an active run (run-scope.mjs), what the schema's other stage rows can name,
// and the stages perf-passes.mjs reports.
export const ACTIVE_STAGES = without(RECORD_STAGES, "receiving-review");

// What a `session-end` row can name.
export const SESSION_END_STAGES = withDone(ACTIVE_STAGES);

// Where a cycle can start: a `triage` row's `entryStage`.
export const ENTRY_STAGES = without(ACTIVE_STAGES, "execution", "branch-review", "on-device", "finish", "maintain");

// plan-check.mjs records a gate run in these.
export const PLAN_GATE_STAGES = without(ACTIVE_STAGES, "sweep");

// The stages before there is implementation work: plan-bench-pass.mjs.
export const PLANNING_STAGES = without(ENTRY_STAGES, "fast-path", "sweep");

// The commit sensor records workload in these (hooks/workload-sensor.mjs).
export const COMMIT_STAGES = without(ACTIVE_STAGES, ...PLANNING_STAGES, "sweep", "maintain");

// A short-path run in any of these has left the short path (cycle-bench.mjs). scoping, audit and
// diagnosis are not listed: the state file can name one of them while triage is still asking which path
// to take.
export const OFF_SHORT_PATH_STAGES = without(RECORD_STAGES,
  "scoping", "audit", "diagnosis", "fast-path", "sweep", "receiving-review", "finish", "maintain");
