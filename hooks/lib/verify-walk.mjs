// The marks of standalone /devcycle:verify walkthroughs, which have no state file to tell the
// browser guard they are running. One file per session, named by its hash: a session's walk neither
// overwrites nor removes another's, a crashed run's mark never binds another session, and none binds
// after a /clear, which mints a fresh session id.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { atomicWrite } from "../../scripts/atomic-write.mjs";
import { now } from "../../scripts/stamp.mjs";
import { findDevcycleFile } from "./find-state-file.mjs";

export const WALK_TTL_MS = 4 * 60 * 60 * 1000;

const MARKS = "verify-walk";
const markName = (hash) => `${MARKS}/${hash}.json`;

// run-record.mjs is loaded only where a mark is named: the guard imports this module on calls that
// find neither a cycle nor a mark.
const ownMarkName = (sessionId) =>
  markName(createRequire(import.meta.url)("../../scripts/run-record.mjs").hashSession(sessionId));

export function markWalk(dir, sessionId) {
  const path = join(dir, ".devcycle", ownMarkName(sessionId));
  mkdirSync(dirname(path), { recursive: true });
  atomicWrite(path, JSON.stringify({ startedAt: now() }) + "\n");
}

export function clearWalk(dir, sessionId) {
  rmSync(join(dir, ".devcycle", ownMarkName(sessionId)), { force: true });
}

export async function walkIsLive(start, sessionId) {
  if (typeof sessionId !== "string" || !sessionId) return false;
  try {
    if (!findDevcycleFile(start, MARKS)) return false;
    const { hashSession } = await import("../../scripts/run-record.mjs");
    const path = findDevcycleFile(start, markName(hashSession(sessionId)));
    if (!path) return false;
    const { startedAt } = JSON.parse(readFileSync(path, "utf8"));
    return Date.now() - Date.parse(startedAt) < WALK_TTL_MS;
  } catch {
    return false;
  }
}
