#!/usr/bin/env node
// PreToolUse hook on Agent: a hand-written task dispatch skips what src/execute/task-dispatch.mjs does (the
// saved brief, the ledger line, the routed model), so at execution a session joined to the run sends an
// implementer or task reviewer only from a prepared brief, on the model routed for it. Covered: those two
// agent types, and any other whose prompt names a brief. Outside that scope every call is allowed,
// malformed input and any error included, as hooks/stop-guard.mjs does, because a broken guard must
// never brick a session. Inside it, what cannot be read counts as no record. The libraries load only
// once a call gets that far, so an ordinary one stays cheap.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { agentTypeOfRole, roleOfAgentType } from "../src/execute/agent-role.mjs";
import { findStateFile } from "./lib/find-state-file.mjs";
import { activeRun } from "../src/core/pure/run-scope.mjs";

// The call this guard decides on, or null for one outside its scope.
async function coveredCall(input) {
  if (input.tool_name !== "Agent") return null;
  const { subagent_type: type, prompt, model } = input.tool_input ?? {};
  const role = roleOfAgentType(type);
  if (!role && !(typeof prompt === "string" && prompt.includes(".devcycle/briefs/"))) return null;
  const { session_id: sessionId, cwd } = input;
  if (typeof sessionId !== "string" || !sessionId) return null;
  const stateFile = findStateFile(typeof cwd === "string" && cwd ? cwd : process.cwd());
  if (!stateFile) return null;
  const scope = activeRun(readFileSync(stateFile, "utf8"));
  if (scope?.stage !== "execution") return null;
  const root = dirname(dirname(stateFile));
  const { sessionJoined } = await import("./lib/run-context.mjs");
  return sessionJoined({ ...scope, repoRoot: root }, sessionId) ? { root, sessionId, role, prompt, model } : null;
}

async function denialReason({ root, sessionId, role, prompt, model }) {
  const { briefedDispatch } = await import("../src/execute/dispatch-health.mjs");
  const { ownScript } = await import("../scripts/own-script.mjs");
  const prepare = (task, briefRole) => `${ownScript("src/execute/task-dispatch.mjs")} --run <run id> --task ${task} --role ${briefRole}`;
  const { briefs, brief, record } = briefedDispatch(root, prompt, { sessionId, role });
  if (!briefs.length) {
    if (!role) return null;
    return `devcycle: this dispatch names no ${role} brief. Prepare it with \`${prepare("<id>", role)}${role === "reviewer" ? " --round <n>" : ""}\` ` +
      `(the brief text on stdin${role === "implementer" ? "; a fix pass adds --round <n>" : ""}), then dispatch again with the brief path it prints in the prompt.`;
  }
  if (!brief) {
    const [first] = briefs;
    // Round 0 is an implementer's first pass, which takes no flag; a reviewer's rounds start at 1.
    const round = first.round || first.role === "reviewer" ? String(first.round || "<n>") : "";
    const unopened = `devcycle: ${first.path} has no open dispatch record of this session`;
    // Another agent type may only be reading the brief, so it is never offered the re-attempt, which would
    // record its task as dispatched again.
    if (!role)
      return `${unopened}, and a prompt that names a brief counts as a dispatch of it. If this call only reads or mentions the brief, ` +
        `leave its path out of the prompt and send it again, preparing nothing. If it is meant to do task ${first.task}'s ${first.role} work ` +
        `and that task is still open, send it as \`${agentTypeOfRole(first.role)}\` with the brief path that ` +
        `\`${prepare(first.task, first.role)}${round && ` --round ${round}`}\` prints (brief text on stdin).`;
    return `${unopened}, and one preparation covers one agent. ` +
      `For a brief that was already used, run \`${prepare(first.task, first.role)} --reattempt\`; for one never prepared, ` +
      `run it without --reattempt${round && `, with --round ${round}`} and the brief text on stdin. Then dispatch again.`;
  }
  if (!record.routing) return null;
  const routed = record.routing.dispatchModel || null;
  const asked = model || null;
  if (routed === asked) return null;
  return `devcycle: task ${brief.task}'s ${brief.role} is routed to ${routed ? `model ${routed}` : "the session's own model"}, but the call names ${asked ?? "no model"}. ` +
    `Send the same call ${routed ? `with model "${routed}"` : "without a model"}.`;
}

let call = null;
try {
  call = await coveredCall(JSON.parse(readFileSync(0, "utf8") || "{}"));
} catch { /* outside the scope: fail open */ }

let reason = null;
if (call) {
  try {
    reason = await denialReason(call);
  } catch (err) {
    reason = `devcycle: this dispatch could not be checked against the records task-dispatch.mjs writes (${err.message}). ` +
      "Prepare it with task-dispatch.mjs and dispatch with the brief path it prints.";
  }
}
if (reason)
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  }));
process.exit(0);
