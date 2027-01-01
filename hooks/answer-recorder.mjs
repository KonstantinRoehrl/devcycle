#!/usr/bin/env node
// Two events, one record. PostToolUse(AskUserQuestion): writes the user's answers to
// .devcycle/answers.jsonl and, for a hold's answer, its user-decision ledger line (src/execute/hold-answers.mjs
// owns what counts); observe-only, so any error or malformed input exits 0 with no stdout.
// PreToolUse(Write|Edit): denies a write to that record, which only this hook may make, applies devcycle's
// read-only agents' write limits (hooks/lib/agent-write-limits.mjs), and allows everything else,
// an error included.
import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { ANSWERS_REL } from "../src/core/pure/devcycle-paths.mjs";
import { isPlainObject } from "../src/core/pure/plain-object.mjs";

const DENY_REASON = "devcycle: .devcycle/answers.jsonl is written only by hooks/answer-recorder.mjs, from AskUserQuestion answers";

function deny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  }));
}

async function main() {
  const input = JSON.parse(readFileSync(0, "utf8") || "{}");
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  if (input.hook_event_name === "PostToolUse" && input.tool_name === "AskUserQuestion") {
    const answers = input.tool_response?.answers;
    if (!isPlainObject(answers)) return;
    const [{ runContext }, { recordAnswers }] = await Promise.all([import("./lib/run-context.mjs"), import("../src/execute/hold-answers.mjs")]);
    const context = runContext(cwd);
    if (context) recordAnswers(context.repoRoot, { toolUseId: input.tool_use_id ?? null, answers });
    return;
  }
  if (input.hook_event_name === "PreToolUse" && (input.tool_name === "Write" || input.tool_name === "Edit")) {
    const file = input.tool_input?.file_path;
    if (typeof file !== "string") return;
    const path = resolve(cwd, file);
    if (basename(path) === basename(ANSWERS_REL) && basename(dirname(path)) === ".devcycle") return deny(DENY_REASON);
    const agentType = input.agent_type;
    if (typeof agentType !== "string" || !agentType.startsWith("devcycle:")) return;
    const { writeLimitReason } = await import("./lib/agent-write-limits.mjs");
    const reason = writeLimitReason({ agentType, cwd, path });
    if (reason) deny(reason);
  }
}

try { await main(); } catch { /* observe-only and allow-by-default: any failure is a silent no-op */ }
process.exit(0);
