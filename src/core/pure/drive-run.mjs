// How a run of the unattended driver reads to whoever watches it. The driver writes the band's progress
// file and hooks/devcycle-mod.mjs, which runs without Node, draws it.

// The `state` of the progress file.
export const RUN_STATE = Object.freeze({ running: "running", waiting: "waiting", stopped: "stopped", ended: "ended" });

// How often the driver rewrites the file while nothing is logged, and how old a live run's file may get
// before the band calls the driver silent.
export const HEARTBEAT_MS = 30_000;
export const SILENT_AFTER_MS = 120_000;

// The role whose dispatch a task's step is: the beat's health lags the ledger by up to one heartbeat, so a
// task that moved on keeps the last beat's role until the step, not the health, says the dispatch has ended.
export const STEP_ROLE = Object.freeze({ implementing: "implementer", fixing: "implementer", reviewing: "reviewer" });

// Why a driven session stops for the user, in the order src/execute/drive-signal.mjs lists them.
export const STOP_REASONS = Object.freeze(["needs-user", "knob-drift", "foreign-state", "resume-check", "branch", "depth-at-start", "scope-change", "no-driver", "not-opted-in", "cycle-format", "plugin-updated"]);
// The stops continue's own gates compute and answer on the very call that reads the driver's result,
// so a driver that stopped on one needs no question of its own.
export const SETTLED_STOP_REASONS = Object.freeze(["knob-drift", "foreign-state", "resume-check", "branch", "depth-at-start", "no-driver", "not-opted-in"]);
