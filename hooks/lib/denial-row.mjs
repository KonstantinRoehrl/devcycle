// Writes the guard-denial run-record row of a command hooks/block-destructive-git.mjs denied (#742): the rule,
// who ran it and the git subcommand, never the command text. Only a session that joined the run writes one, and
// every failure is silent: the verdict is already printed and is the same with or without the row.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { AGENT_TYPE_CHARS, clean, runContext, sessionJoined } from "./run-context.mjs";

const RUN_RECORD = fileURLToPath(new URL("../../scripts/run-record.mjs", import.meta.url));
// The row schema's shape for a subcommand: any other word may be the shell's or the command's own text.
const SUBCOMMAND = /^[a-z]+(-[a-z]+)*$/;

export function recordDenial({ rule, subcommand, agentType, sessionId, cwd }) {
  try {
    if (!sessionId) return;
    const context = runContext(cwd);
    if (!context || !sessionJoined(context, sessionId)) return;
    spawnSync(process.execPath, [RUN_RECORD, "append", "--run", context.run, "--kind", "guard-denial", "--stage", context.stage,
      "--rule", rule, "--agentType", clean(agentType, AGENT_TYPE_CHARS, 80) || "null",
      "--subcommand", SUBCOMMAND.test(subcommand ?? "") ? subcommand : "null"],
    { cwd: context.repoRoot, stdio: "ignore", timeout: 2000 });
  } catch { /* the row is lost, the denial stands */ }
}
