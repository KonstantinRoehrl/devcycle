#!/usr/bin/env node
// Stop hook: blocks a walked session's stop when it ended its turn at a `Continue` handoff boundary
// without running the `--pending` mark, and tells it to start the next stage (the rule lives in
// hooks/lib/missed-proceed.mjs). One block suffices: the platform sets `stop_hook_active` on every stop
// after the first block, so the guard holds exactly once and a user who wanted the stop gets it on the
// next end of turn (docs/platform-notes.md § (o) measured that on SubagentStop). A driven session holds the drive token and is
// hooks/dispatch-sensor.mjs's to hold, and a subagent's stop is not this guard's. Fails open like
// hooks/dispatch-sensor.mjs: malformed input, an absent cycle or any error exits 0 with no stdout.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { missedProceedReason } from "./lib/missed-proceed.mjs";
import { runContext, sessionJoined } from "./lib/run-context.mjs";
import { hashSession, runRows } from "../scripts/run-record.mjs";
import { stopWindowOpen } from "../scripts/stop-files.mjs";

function readInput() {
  const o = JSON.parse(readFileSync(0, "utf8") || "{}");
  return o && typeof o === "object" && !Array.isArray(o) ? o : null;
}

function main() {
  const input = readInput();
  if (!input || input.hook_event_name !== "Stop" || input.agent_id || input.stop_hook_active === true) return;
  if (process.env.DEVCYCLE_DRIVE_TOKEN) return;
  if (typeof input.session_id !== "string" || !input.session_id) return;
  const context = runContext(typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd());
  if (!context || !sessionJoined(context, input.session_id)) return;
  const stateText = readFileSync(context.stateFile, "utf8");
  if (stopWindowOpen(dirname(context.stateFile), stateText) !== false) return;
  const hash = hashSession(input.session_id);
  const sessionEnds = runRows(context.repoRoot, context.run).filter((r) => r.kind === "session-end" && r.sessionHash === hash);
  const reason = missedProceedReason({ stateText, sessionEnds });
  if (reason) process.stdout.write(JSON.stringify({ decision: "block", reason }) + "\n");
}

try { main(); } catch { /* fail open: no output is an allow */ }
process.exit(0);
