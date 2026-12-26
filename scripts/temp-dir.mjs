// #257: a mkdtempSync fixture used to outlive the process that made it. On a machine whose
// tmpdir() is not cleared per run — Claude Code's sandboxed bash maps /tmp to a root that
// survives until reboot — that accumulated ~60GB/day of dead fixtures.
//
// The owner of a temp directory's lifetime is this module, not the call site: creation
// registers the directory, and one exit handler removes every registered directory when the
// process ends. Both the test suite and the scripts use it, which is why it lives under
// scripts/ rather than tests/ — tests/ is not importable from production code.
//
// #740: a process ended by a signal runs no exit handler. Each process therefore also records its
// directories under OWNERS in the temp root, and the first call in a later process removes those whose
// owner is gone, however it ended. Signal handlers are not the answer: Node runs one only when the
// event loop turns, so a script or test file made of spawnSync calls would ignore Ctrl-C and SIGTERM.
//
// What this does NOT cover: a directory whose owner ran in another Linux pid namespace or on another
// host sharing the temp root. Its pid says nothing here, so it is left alone.
import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, join } from "node:path";
import platform from "../workflows/lib/platform.js";

export const OWNERS = "devcycle-temp-owners";
const RECORD_NAME = /^([0-9a-f]{12})-(\d+)-/;

const pending = [];
// This process's record per temp root, null where none can be kept. TMPDIR may change while it runs.
const records = new Map();
let armed = false;

function pidScope() {
  let scope = "one pid space";
  try {
    scope = `${hostname()} ${readlinkSync("/proc/self/ns/pid")}`;
  } catch {
    // Not Linux: pids have no namespaces, and the temp root is this machine's own.
  }
  return createHash("sha256").update(scope).digest("hex").slice(0, 12);
}

// The temp root may be shared by several users, so a record is trusted only in a folder this user
// owns, and only for names directly under the root: it can never point a removal anywhere else.
function ownersFolder(root) {
  const folder = join(root, OWNERS);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const stat = lstatSync(folder);
  return stat.isDirectory() && (!process.getuid || stat.uid === process.getuid()) ? folder : null;
}

// Returns whether the path is gone. A failure is deliberately swallowed: an exception thrown from an exit
// handler changes the process's exit status, so one undeletable fixture would turn a passing test run
// red — a worse failure than the leak this module exists to prevent.
function tryRemove(path) {
  try {
    rmSync(path, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

const isDirectChild = (name) => name !== "" && name === basename(name) && ![".", "..", OWNERS].includes(name);

function sweepDeadOwners(root, folder, scope) {
  for (const entry of readdirSync(folder)) {
    const [, entryScope, pid] = entry.match(RECORD_NAME) ?? [];
    if (entryScope !== scope || platform.pidExists(Number(pid))) continue;
    const file = join(folder, entry);
    let names;
    try {
      names = readFileSync(file, "utf8").split("\n").filter(isDirectChild);
    } catch {
      continue; // another process swept it first
    }
    // A record with a directory still standing stays, so a later sweep tries again.
    if (names.map((name) => tryRemove(join(root, name))).every(Boolean)) tryRemove(file);
  }
}

// Removes what dead owners left under `root`, and answers where this process's record goes, or null where
// none can be kept. A failure costs only the later cleanup, never the caller: for a caller that has just
// ended an owner and will not wait for a later process's first call.
export function sweepTempDirs(root = tmpdir()) {
  try {
    const folder = ownersFolder(root);
    if (!folder) return null;
    const scope = pidScope();
    sweepDeadOwners(root, folder, scope);
    return { folder, scope };
  } catch {
    return null;
  }
}

// Sweeps `root` on the first call for it. With no record the exit handler still covers this process.
function recordFor(root) {
  if (!records.has(root)) {
    const swept = sweepTempDirs(root);
    // The random tail keeps worker threads, which share a pid, on records of their own.
    records.set(root, swept && join(swept.folder, `${swept.scope}-${process.pid}-${Math.random().toString(36).slice(2)}`));
  }
  return records.get(root);
}

function record(root, dir) {
  const file = recordFor(root);
  if (!file) return;
  try {
    appendFileSync(file, `${basename(dir)}\n`);
  } catch {
    // As above.
  }
}

function removeAll() {
  while (pending.length > 0) tryRemove(pending.pop());
  for (const file of records.values()) if (file) tryRemove(file);
}

// Creates a temp directory under tmpdir() and returns its absolute path. This module removes it when the
// process exits or, if it is killed, at a later process's first call, so no caller is ever required to
// remove it. A caller MAY remove it earlier — idempotently, `rmSync(dir, { recursive: true, force: true })`,
// which makes the exit handler's second removal a no-op — and the suites do, because eager removal is what
// bounds peak temp usage during a run while the exit handler covers the paths that never reach their finally.
export function makeTempDir(prefix) {
  if (!armed) {
    // Armed once, not per call: tests/unit/doctor.test.mjs alone makes 30 of these, and one
    // listener each would trip Node's max-listeners warning on every run.
    process.on("exit", removeAll);
    armed = true;
  }
  // The canonical path, not the 8.3 short form (`RUNNER~1`) a Windows runner's tmpdir() can hold: git
  // and the platform layer report the long one, so a fixture path compared with either never matches.
  const root = tmpdir();
  const dir = realpathSync.native(mkdtempSync(join(root, prefix)));
  pending.push(dir);
  record(root, dir);
  return dir;
}
