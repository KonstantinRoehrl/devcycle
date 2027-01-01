// Which linked worktrees a repository has had, so that what was written for one can still be found after
// git forgot it. The record sits beside the repository's run records, one JSON object per line; its
// extension keeps every reader of run records (*.jsonl) away from it, since unlike them it holds host
// paths and must never be published. `checkout` is any checkout of the
// repository: each call maps it to the main one, which the record is filed under.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitToplevel } from "./git-identity.mjs";
import { allRecords } from "./jsonl.mjs";
import { runsDirForRepo } from "./run-store.mjs";

const recordFile = (runsDir) => join(runsDir, "worktrees.ndjson");

// The paths the record in one repository's run records folder holds; none when there is no record.
export const recordedWorktreesIn = (runsDir) => allRecords(recordFile(runsDir)).map((row) => row.path);
export const recordedWorktrees = (checkout, run) => recordedWorktreesIn(runsDirForRepo(gitToplevel(checkout, run)));

// Adds the paths the record does not hold yet; the main checkout is no linked worktree and is left out.
// It appends and never rewrites: two sessions may record at once, and a path written twice is harmless.
export function recordWorktrees(checkout, paths, run) {
  const main = gitToplevel(checkout, run);
  const runsDir = runsDirForRepo(main);
  const file = recordFile(runsDir);
  const known = new Set([main, ...recordedWorktreesIn(runsDir)]);
  const added = [...new Set(paths)].filter((path) => !known.has(path));
  if (!added.length) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, added.map((path) => `${JSON.stringify({ path })}\n`).join(""));
}
