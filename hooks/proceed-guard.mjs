#!/usr/bin/env node
// Stop hook: blocks a walked session's stop when it ended its turn at a `Continue` handoff boundary
// without running the `--pending` mark, and tells it to start the next stage (the rule lives in
// hooks/lib/missed-proceed.mjs). One block suffices: the platform sets `stop_hook_active` on every stop
// after the first block, so the guard holds exactly once and a user who wanted the stop gets it on the
// next end of turn (docs/platform-notes.md § (o) measured that on SubagentStop). A driven session holds the drive token and is
// hooks/dispatch-sensor.mjs's to hold, and a subagent's stop is not this guard's. Fails open like
// hooks/dispatch-sensor.mjs: malformed input, an absent cycle or any error exits 0 with no stdout.
// The libraries load only once a cycle is in reach, so that a stop outside one stays cheap.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { findStateFile } from "./lib/find-state-file.mjs";
import { activeRun } from "../src/core/pure/run-scope.mjs";
import { isPlainObject } from "../src/core/pure/plain-object.mjs";

function readInput() {
  const o = JSON.parse(readFileSync(0, "utf8") || "{}");
  return isPlainObject(o) ? o : null;
}

async function main() {
  const input = readInput();
  if (!input || input.hook_event_name !== "Stop" || input.agent_id || input.stop_hook_active === true) return;
  if (process.env.DEVCYCLE_DRIVE_TOKEN) return;
  if (typeof input.session_id !== "string" || !input.session_id) return;
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  const stateFile = findStateFile(cwd);
  if (!stateFile || !activeRun(readFileSync(stateFile, "utf8"))) return;
  const { runContext, sessionJoined } = await import("./lib/run-context.mjs");
  const context = runContext(cwd);
  if (!context || !sessionJoined(context, input.session_id)) return;
  const [{ missedProceedReason }, { hashSession, runRows }, { stopWindowOpen }] = await Promise.all([
    import("./lib/missed-proceed.mjs"), import("../src/core/run-store.mjs"), import("../scripts/stop-files.mjs"),
  ]);
  const stateText = readFileSync(context.stateFile, "utf8");
  if (stopWindowOpen(dirname(context.stateFile), stateText) !== false) return;
  const hash = hashSession(input.session_id);
  const sessionEnds = runRows(context.repoRoot, context.run).filter((r) => r.kind === "session-end" && r.sessionHash === hash);
  const reason = missedProceedReason({ stateText, sessionEnds });
  if (reason) process.stdout.write(JSON.stringify({ decision: "block", reason }) + "\n");
}

try { await main(); } catch { /* fail open: no output is an allow */ }
process.exit(0);
