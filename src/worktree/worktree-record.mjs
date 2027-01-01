// What open-worktree set up, kept in the worktree's own git folder: git status never lists it, `git worktree move`
// keeps it and `git worktree remove` takes it along. close-worktrees reads it to tell which copies changed since.
import { join } from "node:path";
import { gitOutput } from "../core/git.mjs";
import { readJsonObject } from "../core/json-file.mjs";
import { atomicWrite } from "../../scripts/atomic-write.mjs";

const RECORD_NAME = "devcycle-open-worktree.json";
export const RECORD_VERSION = 1;

export const recordPath = (worktree) =>
  join(gitOutput(["-C", worktree, "rev-parse", "--absolute-git-dir"], { stdio: ["ignore", "pipe", "pipe"] }).trim(), RECORD_NAME);

// Null where the worktree has no record, or one that cannot be read: what was copied is then not known.
export const readRecord = (worktree) => readJsonObject(recordPath(worktree));

export const writeRecord = (worktree, record) =>
  atomicWrite(recordPath(worktree), `${JSON.stringify({ version: RECORD_VERSION, ...record }, null, 2)}\n`);
