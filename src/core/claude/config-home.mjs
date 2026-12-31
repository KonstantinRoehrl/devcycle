// Claude Code's configuration directory: CLAUDE_CONFIG_DIR when set, ~/.claude otherwise.
import { homedir } from "node:os";
import { join } from "node:path";

export function claudeConfigHome(env = process.env) {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
}
