#!/usr/bin/env node
// PreToolUse hook (#84): the coordinator must never drive the browser directly. While a devcycle
// cycle is active above the call's cwd, or this session runs /devcycle:verify, browser MCP tools
// are allowed only inside the on-device-driver subagent: every other origin — main thread or any
// other subagent — is denied, forcing dispatch to on-device-driver. Outside both, the call is left
// to the normal permission flow. Plugin hooks fire in subagents
// too, so origin is read from the hook input's agent_type. It is absent on the main thread unless
// the session was started with `--agent`, which fills it with that agent's type
// (docs/platform-notes.md § (f)), so a main thread started as on-device-driver is allowed.
// The origin read below is total: malformed JSON, a body that doesn't parse to a plain object
// (e.g. `null`, an array, a bare number), and an `agent_type` that isn't a string are all shapes
// that carry no origin the allowlist could hold, so every one of them falls through to the same
// empty-string agentType a main-thread call without `--agent` produces — never an uncaught throw.
import { readFileSync } from "node:fs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { findStateFile } from "./lib/find-state-file.mjs";
import { isPlainObject } from "../src/core/pure/plain-object.mjs";

let input = {};
try {
  const parsed = JSON.parse(readFileSync(0, "utf8") || "{}");
  if (isPlainObject(parsed)) input = parsed;
} catch { /* malformed stdin → treat as main thread */ }

const rawAgentType = input.agent_type;
const agentType = typeof rawAgentType === "string" ? rawAgentType.trim() : "";

// Renders whatever agent_type actually arrived, unambiguous between "absent", "empty string",
// and "present but not a spelling the allowlist holds" — so a deny reason names the origin the
// harness reported instead of leaving a spelling mismatch indistinguishable from an ordinary
// main-thread denial.
// The render is wrapped and bounded rather than a bare JSON.stringify: no real trigger is known
// (a value from JSON.parse carries no throwing getter, no BigInt, no cycle, and V8 does not
// stack-overflow at a depth a successful parse can itself reach), but the render sits on the
// deny path, and any render failure escaping uncaught would exit non-zero with empty stdout —
// exactly the fail-open a PreToolUse harness reads as "no decision", the same class ba99a9c
// closed for `null` and non-string shapes one line earlier. Catching here makes that structurally
// impossible regardless of how the value's shape changes; the length cap keeps an unbounded
// harness-supplied value out of the message on its own merits.
const MAX_AGENT_TYPE_RENDER = 200;
const bounded = (s) => (s.length > MAX_AGENT_TYPE_RENDER ? `${s.slice(0, MAX_AGENT_TYPE_RENDER)}…` : s);
const describeAgentType = (value) => {
  try {
    if (value === undefined) return "(absent)";
    if (typeof value === "string") return value.trim() === "" ? "(empty)" : bounded(JSON.stringify(value));
    return `(non-string: ${bounded(JSON.stringify(value))})`;
  } catch {
    return "(unrenderable)";
  }
};

// The harness passes the PLUGIN-NAMESPACED agent type, not the bare frontmatter name. Observed
// 2026-08-20 over this repo's own transcripts, where the same `agentType` field this hook's input
// is built from appears only ever namespaced for a plugin-provided agent:
//   grep -roh '"agentType":"[^"]*"' ~/.claude/projects/<this repo's transcript dir>
//   → devcycle:implementer (449), devcycle:task-reviewer (342), devcycle:red-team-reviewer (23)
// Recorded with its provenance in docs/platform-notes.md § (e). Both spellings are pinned rather
// than a `<plugin>:` prefix being stripped: stripping would also admit a different plugin's agent
// that happens to be named on-device-driver, widening a guard whose only job is to narrow.
// tests/unit/golden-path.test.mjs ties these two literals to agents/on-device-driver.md's `name:`
// and the plugin's own name, so a rename on either side fails the suite instead of disarming this.
const ALLOWED_AGENT_TYPES = ["on-device-driver", "devcycle:on-device-driver"];

const allow = () => process.exit(0); // no output = defer to normal permission flow
const deny = (reason) => {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  }));
  process.exit(0);
};

if (ALLOWED_AGENT_TYPES.includes(agentType)) allow();

const activeStage = (start) => {
  try {
    const stateFile = findStateFile(start);
    const stage = stateFile && field(readFileSync(stateFile, "utf8"), "stage");
    return stage && stage !== "done" ? stage : null;
  } catch {
    return null; // an unreadable state file counts as no cycle
  }
};
const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
const stage = activeStage(cwd);
if (!stage) {
  const { walkIsLive } = await import("./lib/verify-walk.mjs");
  if (!(await walkIsLive(cwd, input.session_id))) allow();
}
const why = stage ? `a devcycle cycle is active (stage: ${bounded(stage)})` : "/devcycle:verify is running";
deny(
  `devcycle: ${why}, so the coordinator must not drive the browser directly. Dispatch the on-device-driver ` +
  "subagent (devcycle:verify's on-device stage) for any mcp__claude-in-chrome__* call. " +
  `(agent_type seen: ${describeAgentType(rawAgentType)})`,
);
