// The Claude Code sessions running on this machine, as `claude agents --json` lists them.
import { spawnSync } from "node:child_process";
import platform from "../../../workflows/lib/platform.js";

// The command only reads local state; the limit ends a CLI that hangs.
const TIMEOUT_MS = 10_000;

// Null when the command cannot answer, or lists a session without a folder: which folders are in use is then
// not known.
export function liveSessions({ env = process.env, timeout = TIMEOUT_MS } = {}) {
  const spec = platform.spawnSpec("claude", ["agents", "--json"], { env });
  const run = spawnSync(spec.file, spec.args, { encoding: "utf8", timeout, env, ...spec.options, windowsHide: true });
  if (run.error || run.status !== 0) return null;
  try {
    const rows = JSON.parse(run.stdout);
    if (!Array.isArray(rows) || !rows.every((row) => typeof row?.cwd === "string" && row.cwd !== "")) return null;
    return rows.map((row) => ({ cwd: row.cwd, kind: row.kind ?? null, status: row.status ?? row.state ?? null }));
  } catch {
    return null;
  }
}
