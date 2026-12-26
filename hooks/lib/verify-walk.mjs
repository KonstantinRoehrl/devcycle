// The marker of a standalone /devcycle:verify walkthrough, which has no state file to tell the
// browser guard it is running. It names the session that wrote it, so a crashed run's marker never
// binds another session, and none after a /clear, which mints a fresh session id.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { atomicWrite } from "../../scripts/atomic-write.mjs";
import { now } from "../../scripts/stamp.mjs";
import { findDevcycleFile } from "./find-state-file.mjs";

export const WALK_TTL_MS = 4 * 60 * 60 * 1000;

const MARKER = "verify-walk.json";
const markerPath = (dir) => join(dir, ".devcycle", MARKER);

export function markWalk(dir, sessionId) {
  // run-record.mjs is loaded only where a marker is written or read: the guard imports this module
  // on calls that find neither a cycle nor a marker.
  const { hashSession } = createRequire(import.meta.url)("../../scripts/run-record.mjs");
  const path = markerPath(dir);
  mkdirSync(dirname(path), { recursive: true });
  atomicWrite(path, JSON.stringify({ session: hashSession(sessionId), startedAt: now() }) + "\n");
}

export function clearWalk(dir) {
  rmSync(markerPath(dir), { force: true });
}

export async function walkIsLive(start, sessionId) {
  if (typeof sessionId !== "string" || !sessionId) return false;
  try {
    const path = findDevcycleFile(start, MARKER);
    if (!path) return false;
    const { session, startedAt } = JSON.parse(readFileSync(path, "utf8"));
    const { hashSession } = await import("../../scripts/run-record.mjs");
    return session === hashSession(sessionId) && Date.now() - Date.parse(startedAt) < WALK_TTL_MS;
  } catch {
    return false;
  }
}
