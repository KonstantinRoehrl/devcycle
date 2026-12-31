// Whether a standalone /devcycle:verify walkthrough is running, which has no state file to tell the
// browser guard so. scripts/on-device-launch.mjs marks each session's walk in a file of its own, named
// by the session's hash: a crashed run's mark never binds another session, and none binds after a
// /clear, which mints a fresh session id.
import { VERIFY_WALKS, verifyWalkMark } from "../../src/core/pure/devcycle-paths.mjs";
import { findDevcycleFile } from "./find-state-file.mjs";

export const WALK_TTL_MS = 4 * 60 * 60 * 1000;

export async function walkIsLive(start, sessionId) {
  if (typeof sessionId !== "string" || !sessionId) return false;
  try {
    if (!findDevcycleFile(start, VERIFY_WALKS)) return false;
    // Loaded only where a mark exists: the guard asks this on calls that find neither a cycle nor a mark.
    const { hashSession } = await import("../../src/core/run-store.mjs");
    const path = findDevcycleFile(start, verifyWalkMark(hashSession(sessionId)));
    if (!path) return false;
    const { readJson } = await import("../../src/core/json-file.mjs");
    const { startedAt } = readJson(path);
    return Date.now() - Date.parse(startedAt) < WALK_TTL_MS;
  } catch {
    return false;
  }
}
