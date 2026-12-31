// Where a repository's run records live, and how one run's rows are read. They sit outside the
// repository, one JSONL file per run, at <runs root>/<repo slug>/<run id>.jsonl.
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { gitToplevel } from "./git-identity.mjs";
import { allRecords } from "./jsonl.mjs";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

export const runsRoot = () => process.env.DEVCYCLE_RUNS_DIR ?? join(homedir(), ".claude", "devcycle", "runs");

export function repoSlug(toplevel) {
  const sanitized = basename(toplevel)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `${sanitized || "repo"}-${sha256(toplevel).slice(0, 8)}`;
}

export const hashSession = (sessionId) => sha256(sessionId);
export const runsDirForRepo = (toplevel) => join(runsRoot(), repoSlug(toplevel));
export const recordPath = (toplevel, runId) => join(runsDirForRepo(toplevel), `${runId}.jsonl`);

// A run with no id, or a record that cannot be located or read, has no rows; a damaged line is skipped.
export function runRows(root, run) {
  if (!run) return [];
  try {
    return allRecords(recordPath(gitToplevel(root), run));
  } catch {
    return [];
  }
}
