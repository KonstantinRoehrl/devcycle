// The unattended-execution driver's claim on a checkout (spec 4.B.5): .devcycle/drive.lock beside
// the state file names the driver process, the state file it drives, its log and the hash of the
// token it hands its sessions, and the machine, boot and pid namespace it runs in. `toplevel` is
// that checkout's root, the directory holding the state file's .devcycle/. One driver holds it at a
// time; a holder whose process is gone, or whose pid now belongs to a process started at another
// time, is stale and reclaimed. The git guard asks only whether a live driver holds it;
// wave-setup.mjs and task-dispatch.mjs also ask whether the calling session holds its token.
import { linkSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { hostname, uptime } from "node:os";
import platformLayer from "../../workflows/lib/platform.js";
import { isLiveHolder } from "../../scripts/file-lock.mjs";
import { sleepSync } from "../../scripts/sleep.mjs";

const { isWindows, processStartTime, readBootId, readMachineId, POWERSHELL_TIMEOUT_MS } = platformLayer;

export const DRIVE_LOCK_REL = ".devcycle/drive.lock";
// Every look at another starter is a process query, which on Windows may take the whole PowerShell
// limit, so a shorter wait gives up on a starter that is only slow.
const RECLAIM_WAIT_MS = POWERSHELL_TIMEOUT_MS;
const POLL_MS = 10;

const lockPath = (toplevel) => join(toplevel, DRIVE_LOCK_REL);

// The lock is readable by anything in the checkout, so it carries only this hash: holding the token
// itself is what proves a session was started by the driver that holds the lock.
export const driveTokenHash = (token) => createHash("sha256").update(String(token)).digest("hex");

function readRaw(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function parseHolder(raw) {
  try {
    const holder = JSON.parse(raw);
    return Number.isInteger(holder?.pid) && typeof holder.startTime === "string" ? holder : null;
  } catch {
    return null;
  }
}

// Linux only: containers on one kernel share its boot id, and those from one image its machine id,
// but a pid names a process only inside its own pid namespace.
function readPidNamespace() {
  try {
    return readlinkSync("/proc/self/ns/pid");
  } catch {
    return null;
  }
}

// Linux only: when a process started, in clock ticks since boot (proc(5), field 22). `ps` derives its
// start time from the wall clock, so a clock step moves that; nothing moves this.
function startTicks(pid) {
  const stat = readRaw(`/proc/${pid}/stat`);
  // Field 2, the command name, is parenthesised and may itself hold spaces and parentheses.
  return stat?.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
}

// The machine and boot ids are kept only as a hash, like the token.
const hashed = (id) => (id ? createHash("sha256").update(id).digest("hex") : null);
const once = (read) => {
  let value;
  return () => (value === undefined ? (value = read()) : value);
};
const machineId = once(() => hashed(readMachineId()));
const bootId = once(() => hashed(readBootId()));
const pidNamespace = once(readPidNamespace);

const ownIdentity = (startTime) => ({
  pid: process.pid, startTime, hostname: hostname(),
  machine: machineId(), boot: bootId(), pidns: pidNamespace(), ticks: startTicks(process.pid),
});

// The machine id decides when both sides have one; a lock written without it falls back to the
// hostname.
const onThisMachine = (holder) =>
  typeof holder.machine === "string" && machineId() ? holder.machine === machineId() : holder.hostname === hostname();

const startedBeforeThisBoot = (holder) => Date.parse(`${holder.startTime} UTC`) < Date.now() - uptime() * 1000;

// A process this one cannot ask about — on another machine, in another pid namespace, or under
// another boot of this machine id while this boot ran — counts as live: reclaiming its lock is the
// user's call, never a guess. A process that started before this boot cannot have outlived it.
function isLive(holder) {
  if (holder === null) return false;
  if (!onThisMachine(holder)) return true;
  if (typeof holder.boot === "string" && holder.boot !== bootId()) return !startedBeforeThisBoot(holder);
  if (typeof holder.pidns === "string" && holder.pidns !== pidNamespace()) return true;
  if (typeof holder.ticks === "string") return startTicks(holder.pid) === holder.ticks;
  return isLiveHolder(holder);
}

// Creates `path` holding `content` only when nothing is there. Linking a complete temp file into
// place is as exclusive as O_EXCL, and the file never exists empty: an empty lock would read as
// unparsable, so as stale, to a starter racing this one.
function publish(path, content) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, content);
  try {
    linkSync(tmp, path);
    return true;
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    return false;
  } finally {
    rmSync(tmp, { force: true });
  }
}

// Removing a stale lock is check-then-act: a starter that judged it stale a moment ago would unlink
// a lock another starter has published since. So one reclaimer at a time, holding
// `drive.lock.reclaim`, re-reads the lock and removes it only while it is still the stale file it
// judged. Returns true when the caller should try to publish again, false while another starter
// holds the reclaim.
function reclaim(path, staleRaw, self) {
  const mutex = `${path}.reclaim`;
  if (!publish(mutex, JSON.stringify(ownIdentity(self.startTime)) + "\n")) {
    const raw = readRaw(mutex);
    if (raw === null) return true;
    // A reclaimer killed inside these few calls leaves the mutex behind. Clearing it would reopen
    // the race it closes, so this fails closed and names the files instead.
    if (!isLive(parseHolder(raw)))
      throw new Error(`drive-lock: a starter died while reclaiming ${path}; if no driver runs, remove ${mutex} and ${path}`);
    return false;
  }
  try {
    if (readRaw(path) === staleRaw) rmSync(path, { force: true });
  } finally {
    rmSync(mutex, { force: true });
  }
  return true;
}

// Windows reads a start time through PowerShell (workflows/lib/platform.js), which can be missing or
// refuse; then no lock can be taken, so /devcycle:continue and the driver's pre-flight say so before
// a `drive: auto` row is written. Elsewhere the lock itself reports it: a ps that the Bash sandbox
// cannot run says nothing about a driver started outside it.
export function driveLockUnavailable({ platform, startTime = () => processStartTime(process.pid) } = {}) {
  if (!isWindows({ platform }) || startTime() !== null) return null;
  return "Windows PowerShell cannot read this process's start time, so the driver cannot take its lock";
}

export function acquireDriveLock(toplevel, { statePath, logPath, tokenHash = null }) {
  const path = lockPath(toplevel);
  const startTime = processStartTime(process.pid);
  if (startTime === null) throw new Error("drive-lock: cannot read this process's start time");
  const lock = { ...ownIdentity(startTime), state: statePath, log: logPath, tokenHash };
  const content = JSON.stringify(lock) + "\n";
  mkdirSync(dirname(path), { recursive: true });
  const deadline = Date.now() + RECLAIM_WAIT_MS;
  for (;;) {
    // Read before the pass, so a pass whose own process query outlasted the wait is followed by one more.
    const lastTry = Date.now() >= deadline;
    if (publish(path, content)) return { ok: true, lock };
    const raw = readRaw(path);
    if (raw === null) continue; // released between the link and the read
    const holder = parseHolder(raw);
    if (isLive(holder)) return { ok: false, holder };
    if (reclaim(path, raw, lock)) continue;
    if (lastTry) throw new Error(`drive-lock: another starter has been reclaiming ${path} for ${RECLAIM_WAIT_MS} ms`);
    sleepSync(POLL_MS);
  }
}

export function releaseDriveLock(toplevel, lock) {
  const path = lockPath(toplevel);
  const holder = parseHolder(readRaw(path));
  if (holder?.pid === lock.pid && holder.startTime === lock.startTime) rmSync(path, { force: true });
}

export function readLiveDriveLock(toplevel) {
  const holder = parseHolder(readRaw(lockPath(toplevel)));
  return isLive(holder) ? holder : null;
}

// The lock as written, with no judgment of whether its holder still runs: a watcher judges that
// itself (src/execute/drive-result.mjs), without the sysctl and ioreg calls isLive makes.
export function readDriveLockHolder(toplevel) {
  return parseHolder(readRaw(lockPath(toplevel)));
}

const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

// Whether the lock `holder` names the cycle at statePath: `holder.state` resolved against `root`
// and statePath have the same realpath.
export function lockNamesState(root, holder, statePath) {
  return typeof holder?.state === "string" && real(resolve(root, holder.state)) === real(statePath);
}

// Whether `token` is the one the live driver of the cycle at statePath handed its sessions: only a
// session that driver started carries it, so a typed --drive or a walking session never does.
export function holdsDriveToken(toplevel, statePath, token) {
  const holder = readLiveDriveLock(toplevel);
  return Boolean(token && holder && lockNamesState(toplevel, holder, statePath) && holder.tokenHash === driveTokenHash(token));
}
