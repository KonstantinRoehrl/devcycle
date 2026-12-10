// One owner for cross-process mutual exclusion on a file. atomicWrite (scripts/atomic-write.mjs)
// makes a single write atomic, but two concurrent read-check-append cycles on the ledger or a run
// record still interleave and can lose or duplicate a line; holding `<file>.lock` across the whole
// cycle closes that. The lock records its holder's pid and process start time, so a lock left by a
// killed process — or by a dead pid the OS has since reused — is recognised as stale and reclaimed.
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import platform from "../workflows/lib/platform.js";
import { sleepSync } from "./sleep.mjs";

// Re-exported so the lock's importers keep one place to ask about a process: the layer owns how a start
// time is read and compared (workflows/lib/platform.js).
export const { processStartTime, lstartFromTicks } = platform;

export const startedAsRecorded = (started, recorded) => platform.startTimeMatches(started, recorded, { whenUnknown: true });

export const isLiveHolder = (holder) => platform.holderAlive(holder.pid, holder.startTime);

// A timed-out wait, told apart from any error the locked function throws, and from another lock's
// timeout, by the lock path it carries.
export class LockTimeoutError extends Error {
  constructor(lockPath) {
    super(`file-lock: timed out waiting for ${lockPath}`);
    this.lockPath = lockPath;
  }
}

const unlinkIfPresent = (path) => {
  try {
    unlinkSync(path);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
};

const ageMs = (path) => {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};

// A lock that does not parse is a holder caught between creating the file and writing it; it is
// waited on like a live one, unless it is older than the whole timeout — then its writer died in
// that gap and nothing else will ever remove it.
function isStale(lockPath, lockText, timeoutMs) {
  try {
    return !isLiveHolder(JSON.parse(lockText));
  } catch {
    return ageMs(lockPath) > timeoutMs;
  }
}

const readLock = (lockPath) => {
  try {
    return readFileSync(lockPath, "utf8");
  } catch {
    return null;
  }
};

// Windows refuses to create a file that another process has pending delete with EPERM (or a
// transient EBUSY/EACCES) rather than EEXIST, so there those codes mean the file is still held.
const WINDOWS_HELD_CODES = new Set(["EEXIST", "EPERM", "EBUSY", "EACCES"]);
const heldByAnother = (err) => (platform.isWindows() ? WINDOWS_HELD_CODES.has(err.code) : err.code === "EEXIST");

// Removes a dead holder's lock, one reclaimer at a time. A dead holder cannot release, so under the
// guard its file stays put once it has been read again after the judgement; a different file by then
// means the holder released and another process took the lock. A crash inside the guard leaves it
// behind, which is why an old one is cleared; that needs a crash first, and is accepted.
function reclaimIfStale(lockPath, timeoutMs) {
  const guard = `${lockPath}.reclaim`;
  try {
    closeSync(openSync(guard, "wx"));
  } catch (err) {
    if (!heldByAnother(err)) throw err;
    if (ageMs(guard) > timeoutMs) unlinkIfPresent(guard);
    return false;
  }
  try {
    const lockText = readLock(lockPath);
    if (lockText === null || !isStale(lockPath, lockText, timeoutMs) || readLock(lockPath) !== lockText) return false;
    unlinkIfPresent(lockPath);
    return true;
  } finally {
    unlinkIfPresent(guard);
  }
}

export function withFileLock(target, fn, { timeoutMs = 10000, pollMs = 25 } = {}) {
  const lockPath = `${target}.lock`;
  const deadline = Date.now() + timeoutMs;
  // A Windows start-time read is a PowerShell launch (~300 ms, seconds on a loaded machine); it is
  // cached, so taking it before the lock keeps it out of the time every waiter spends blocked.
  if (platform.isWindows()) processStartTime(process.pid);
  let fd;
  for (;;) {
    try {
      fd = openSync(lockPath, "wx");
      break;
    } catch (err) {
      if (!heldByAnother(err)) throw err;
    }
    if (reclaimIfStale(lockPath, timeoutMs)) continue;
    if (Date.now() >= deadline) throw new LockTimeoutError(lockPath);
    sleepSync(pollMs);
  }
  try {
    try {
      writeSync(fd, JSON.stringify({ pid: process.pid, startTime: processStartTime(process.pid), hostname: hostname() }));
    } finally {
      closeSync(fd);
    }
    return fn();
  } finally {
    unlinkIfPresent(lockPath);
  }
}
