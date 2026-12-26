// scripts/drive-lock.mjs: the driver's claim on a checkout. Each test locks a throwaway directory;
// a "live" holder is this test process itself, alive for the whole test.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { hostname } from "node:os";
import childProcess, { spawn } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { DRIVE_LOCK_REL, acquireDriveLock, driveLockUnavailable, driveTokenHash, holdsDriveToken, lockNamesState, readLiveDriveLock, releaseDriveLock } from "../../scripts/drive-lock.mjs";
import { processStartTime } from "../../scripts/file-lock.mjs";
import { deadPid, slowTier } from "./helpers.mjs";

const DRIVE_LOCK_MODULE = new URL("../../scripts/drive-lock.mjs", import.meta.url).href;
const paths = (dir) => ({ statePath: join(dir, ".devcycle", "state.md"), logPath: join(dir, ".devcycle", "drive.log") });
const lockFile = (dir) => join(dir, DRIVE_LOCK_REL);
function writeLock(dir, holder, path = lockFile(dir)) {
  mkdirSync(join(dir, ".devcycle"), { recursive: true });
  writeFileSync(path, typeof holder === "string" ? holder : JSON.stringify(holder));
}
const EPOCH = "Thu Jan  1 00:00:00 1970";
const staleHolder = () => ({ pid: deadPid(), startTime: EPOCH, hostname: hostname(), state: "s", log: "l" });

test("acquire writes the holder, readLiveDriveLock returns it, release removes it", () => {
  const dir = makeTempDir("drive-lock-");
  const { statePath, logPath } = paths(dir);
  const r = acquireDriveLock(dir, { statePath, logPath });
  assert.equal(r.ok, true);
  assert.deepEqual(r.lock, { pid: process.pid, startTime: processStartTime(process.pid), hostname: hostname(), state: statePath, log: logPath, tokenHash: null,
    machine: r.lock.machine, boot: r.lock.boot, pidns: r.lock.pidns, ticks: r.lock.ticks });
  assert.deepEqual(readLiveDriveLock(dir), r.lock);
  assert.deepEqual(readdirSync(join(dir, ".devcycle")), ["drive.lock"], "the temp file the lock was linked from is gone");
  releaseDriveLock(dir, r.lock);
  assert.equal(existsSync(lockFile(dir)), false);
  assert.equal(readLiveDriveLock(dir), null);
});

test("the lock keeps only the hash of the driver's session token", () => {
  const dir = makeTempDir("drive-lock-");
  const r = acquireDriveLock(dir, { ...paths(dir), tokenHash: driveTokenHash("s3cret") });
  assert.equal(driveTokenHash("s3cret"), createHash("sha256").update("s3cret").digest("hex"));
  assert.equal(readLiveDriveLock(dir).tokenHash, driveTokenHash("s3cret"));
  assert.ok(!JSON.stringify(readLiveDriveLock(dir)).includes("s3cret"));
  releaseDriveLock(dir, r.lock);
});

test("a second acquire while a live holder holds the lock fails and names the holder", () => {
  const dir = makeTempDir("drive-lock-");
  const first = acquireDriveLock(dir, paths(dir));
  const second = acquireDriveLock(dir, paths(dir));
  assert.deepEqual(second, { ok: false, holder: first.lock });
  releaseDriveLock(dir, first.lock);
});

test("a holder whose process is gone is stale: not live, and reclaimed", () => {
  const dir = makeTempDir("drive-lock-");
  writeLock(dir, staleHolder());
  assert.equal(readLiveDriveLock(dir), null);
  const r = acquireDriveLock(dir, paths(dir));
  assert.equal(r.ok, true);
  assert.equal(readLiveDriveLock(dir).pid, process.pid);
  assert.deepEqual(readdirSync(join(dir, ".devcycle")), ["drive.lock"], "the reclaim left its mutex behind");
  releaseDriveLock(dir, r.lock);
});

test("a reused pid with another start time is stale", () => {
  const dir = makeTempDir("drive-lock-");
  writeLock(dir, { pid: process.pid, startTime: EPOCH, hostname: hostname(), state: "s", log: "l" });
  assert.equal(readLiveDriveLock(dir), null);
  const r = acquireDriveLock(dir, paths(dir));
  assert.equal(r.ok, true);
  assert.equal(r.lock.startTime, processStartTime(process.pid));
  releaseDriveLock(dir, r.lock);
});

test("an unreadable lock file is stale; another host's lock counts as live", () => {
  const torn = makeTempDir("drive-lock-");
  writeLock(torn, "{\"pid\":");
  assert.equal(readLiveDriveLock(torn), null);
  const r = acquireDriveLock(torn, paths(torn));
  assert.equal(r.ok, true);
  releaseDriveLock(torn, r.lock);

  const remote = makeTempDir("drive-lock-");
  const holder = { pid: deadPid(), startTime: EPOCH, hostname: "elsewhere.invalid", state: "s", log: "l" };
  writeLock(remote, holder);
  assert.deepEqual(readLiveDriveLock(remote), holder);
  assert.deepEqual(acquireDriveLock(remote, paths(remote)), { ok: false, holder });
});

// macOS renames a host with the network it joins, so a lock a crash left before a reboot can carry
// another hostname than this machine now reports; the machine id it also records does not drift.
test("a dead holder on this machine is stale even after the hostname drifted; another machine's lock stays live", { skip: process.platform === "win32" && "POSIX only: Windows records no machine id or boot id, so its lock is judged by hostname and pid", ...slowTier() }, () => {
  const probe = makeTempDir("drive-lock-");
  const own = acquireDriveLock(probe, paths(probe));
  releaseDriveLock(probe, own.lock);
  assert.match(own.lock.machine ?? "", /^[0-9a-f]{64}$/, "the lock records no machine id");

  const drifted = makeTempDir("drive-lock-");
  writeLock(drifted, { ...staleHolder(), hostname: "renamed.invalid", machine: own.lock.machine });
  assert.equal(readLiveDriveLock(drifted), null);
  const r = acquireDriveLock(drifted, paths(drifted));
  assert.equal(r.ok, true);
  releaseDriveLock(drifted, r.lock);

  const foreign = makeTempDir("drive-lock-");
  const holder = { ...staleHolder(), machine: "f".repeat(64) };
  writeLock(foreign, holder);
  assert.deepEqual(readLiveDriveLock(foreign), holder, "a same-named host with another machine id is another machine");
});

const ownIdentity = () => {
  const probe = makeTempDir("drive-lock-");
  const { lock } = acquireDriveLock(probe, paths(probe));
  releaseDriveLock(probe, lock);
  return lock;
};

// Containers started from one image share its machine id, and every container on a host shares the
// kernel's boot id, but a pid means nothing outside its own pid namespace.
test("a holder in another pid namespace of this machine and boot counts as live, its pid unasked", () => {
  const own = ownIdentity();
  const dir = makeTempDir("drive-lock-");
  const holder = { ...staleHolder(), machine: own.machine, boot: own.boot, pidns: "pid:[1]" };
  writeLock(dir, holder);
  assert.deepEqual(readLiveDriveLock(dir), holder);
  assert.deepEqual(acquireDriveLock(dir, paths(dir)), { ok: false, holder });
});

// Another boot of the same machine id is this machine rebooted since, or a clone of it running
// beside it. Only a process that started before this boot can belong to the former.
test("a lock from another boot of this machine is stale when its process predates this boot, and live otherwise", { skip: process.platform === "win32" && "POSIX only: Windows records no machine id or boot id, so its lock is judged by hostname and pid", ...slowTier() }, () => {
  const own = ownIdentity();
  assert.match(own.boot ?? "", /^[0-9a-f]{64}$/, "the lock records no boot id");
  const rebooted = makeTempDir("drive-lock-");
  writeLock(rebooted, { ...staleHolder(), machine: own.machine, boot: "0".repeat(64) });
  assert.equal(readLiveDriveLock(rebooted), null);
  const r = acquireDriveLock(rebooted, paths(rebooted));
  assert.equal(r.ok, true);
  releaseDriveLock(rebooted, r.lock);

  const clone = makeTempDir("drive-lock-");
  const holder = { ...staleHolder(), startTime: processStartTime(process.pid), machine: own.machine, boot: "0".repeat(64) };
  writeLock(clone, holder);
  assert.deepEqual(readLiveDriveLock(clone), holder, "a process started during this boot, under another boot id, was asked about here");
});

// `ps` derives a Linux process's start from the wall clock, so a clock step moves it by however far
// the clock stepped; the start in clock ticks since boot does not move.
test("on Linux a live holder stays live across a clock step, and a reused pid is still stale", { skip: process.platform !== "linux" && "Linux only", ...slowTier() }, () => {
  const own = ownIdentity();
  const stepped = makeTempDir("drive-lock-");
  writeLock(stepped, { ...own, startTime: EPOCH });
  assert.equal(readLiveDriveLock(stepped)?.pid, process.pid, "a clock step made the live holder read as stale");
  const reused = makeTempDir("drive-lock-");
  writeLock(reused, { ...own, ticks: String(Number(own.ticks) + 1) });
  assert.equal(readLiveDriveLock(reused), null);
});

test("release leaves a lock it does not own", () => {
  const dir = makeTempDir("drive-lock-");
  const r = acquireDriveLock(dir, paths(dir));
  releaseDriveLock(dir, { pid: process.pid, startTime: EPOCH });
  assert.equal(existsSync(lockFile(dir)), true);
  releaseDriveLock(dir, r.lock);
  assert.equal(existsSync(lockFile(dir)), false);
});

test("a reclaim mutex its dead owner left behind fails closed, naming both files, and takes no lock", () => {
  const dir = makeTempDir("drive-lock-");
  writeLock(dir, staleHolder());
  writeLock(dir, { pid: deadPid(), startTime: EPOCH, hostname: hostname() }, `${lockFile(dir)}.reclaim`);
  assert.throws(() => acquireDriveLock(dir, paths(dir)), /a starter died while reclaiming .*drive\.lock; if no driver runs, remove .*drive\.lock\.reclaim/);
  assert.equal(readLiveDriveLock(dir), null);
});

// What this process leaves at the reclaim mutex while `pid` holds it.
const holdReclaim = (dir, pid) => {
  const mutex = `${lockFile(dir)}.reclaim`;
  writeLock(dir, { pid, startTime: processStartTime(pid), hostname: hostname() }, mutex);
  return () => rmSync(mutex, { force: true });
};

test("a starter waits out a reclaim that takes three seconds, then takes the lock", async () => {
  const dir = makeTempDir("drive-lock-");
  writeLock(dir, staleHolder());
  const endReclaim = holdReclaim(dir, process.pid);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { acquireDriveLock } from ${JSON.stringify(DRIVE_LOCK_MODULE)};
    process.stdout.write("started ");
    process.stdout.write(acquireDriveLock(${JSON.stringify(dir)}, { statePath: "s", logPath: "l" }).ok ? "ok" : "held");`],
  { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stdout.once("data", () => setTimeout(endReclaim, 3000));
  await new Promise((resolve) => child.on("close", resolve));
  assert.equal(out, "started ok");
});

test("a starter whose one look at the reclaimer used up the whole wait tries once more", (t) => {
  const dir = makeTempDir("drive-lock-");
  writeLock(dir, staleHolder());
  const endReclaim = holdReclaim(dir, process.ppid);
  const { now } = Date;
  const { spawnSync: run } = childProcess;
  let late = 0;
  t.mock.method(Date, "now", () => now() + late);
  // The look is a process query. This one takes a minute and says nothing, and the reclaim ends meanwhile.
  t.mock.method(childProcess, "spawnSync", (file, args, options) => {
    if (!args.some((arg) => new RegExp(`\\b${process.ppid}\\b`).test(arg))) return run(file, args, options);
    late = 60_000;
    endReclaim();
    return { status: null, stdout: "", stderr: "", error: new Error("ETIMEDOUT") };
  });
  const r = acquireDriveLock(dir, paths(dir));
  assert.equal(r.ok, true);
  assert.equal(late, 60_000, "the reclaimer was never looked at");
  releaseDriveLock(dir, r.lock);
});

test("a starter gives up on a live reclaimer that outlasts the wait, and takes no lock", (t) => {
  const dir = makeTempDir("drive-lock-");
  writeLock(dir, staleHolder());
  const endReclaim = holdReclaim(dir, process.pid);
  const { now } = Date;
  let polls = 0;
  t.mock.method(Date, "now", () => now() + polls * 5_000);
  // Each poll takes five seconds of the mocked clock and none of the real one. The reclaim ends after
  // a hundred, so a lock that never gives up takes it and fails here instead of looping forever.
  t.mock.method(Atomics, "wait", () => {
    if (++polls === 100) endReclaim();
    return "timed-out";
  });
  assert.throws(() => acquireDriveLock(dir, paths(dir)), /another starter has been reclaiming .*drive\.lock for \d+ ms/);
  assert.equal(readLiveDriveLock(dir), null);
});

// Spec § 6 "Second driver … exit 3" must hold when the previous driver died hard and two starters
// race for its stale lock: each starter is a separate process, released by one stdin write so they
// call acquireDriveLock together, and kept alive until every answer is in, so a lock taken in a
// round stays live for the rest of it.
test("starters racing for a stale lock: exactly one takes it, every round", async () => {
  const starter = (dir) => `
    import { acquireDriveLock } from ${JSON.stringify(DRIVE_LOCK_MODULE)};
    process.stdout.write("ready\\n");
    process.stdin.once("data", () => {
      const r = acquireDriveLock(${JSON.stringify(dir)}, { statePath: "s", logPath: "l" });
      process.stdout.write((r.ok ? "ok" : "held") + "\\n");
    });
    process.stdin.on("end", () => process.exit(0));`;
  const lines = (child, count) => new Promise((resolve) => {
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
      if (out.split("\n").length > count) resolve(out.split("\n").slice(0, count));
    });
    child.on("exit", () => resolve(out.split("\n").slice(0, count)));
  });
  for (let round = 0; round < 40; round++) {
    const dir = makeTempDir("drive-lock-race-");
    writeLock(dir, staleHolder());
    const children = [1, 2, 3, 4].map(() =>
      spawn(process.execPath, ["--input-type=module", "-e", starter(dir)], { stdio: ["pipe", "pipe", "inherit"] }));
    const answers = children.map((child) => lines(child, 2));
    await Promise.all(children.map((child) => new Promise((resolve) => child.stdout.once("data", resolve))));
    for (const child of children) child.stdin.write("go\n");
    const results = (await Promise.all(answers)).map((l) => l[1]);
    for (const child of children) child.stdin.end();
    await Promise.all(children.map((child) => new Promise((resolve) => (child.exitCode !== null ? resolve() : child.on("exit", resolve)))));
    assert.equal(results.filter((r) => r === "ok").length, 1, `round ${round}: ${results.join(", ")}`);
    assert.equal(results.filter((r) => r === "held").length, 3, `round ${round}: ${results.join(", ")}`);
  }
});

test("lockNamesState matches the holder's state file by realpath, and nothing without one", () => {
  const dir = makeTempDir("drive-lock-names-");
  mkdirSync(join(dir, ".devcycle"), { recursive: true });
  writeFileSync(join(dir, ".devcycle", "state.md"), "# devcycle state\n");
  const { statePath } = paths(dir);
  assert.equal(lockNamesState(dir, { state: ".devcycle/state.md" }, statePath), true);
  assert.equal(lockNamesState(dir, { state: statePath }, join(dir, ".devcycle", "..", ".devcycle", "state.md")), true);
  assert.equal(lockNamesState(dir, { state: ".devcycle/other.md" }, statePath), false);
  assert.equal(lockNamesState(dir, {}, statePath), false);
  assert.equal(lockNamesState(dir, null, statePath), false);
});

test("holdsDriveToken: only the live lock's token for this state file", () => {
  const dir = makeTempDir("drive-lock-token-");
  const { statePath, logPath } = paths(dir);
  assert.equal(holdsDriveToken(dir, statePath, "t0ken"), false, "no lock");
  const { lock } = acquireDriveLock(dir, { statePath, logPath, tokenHash: driveTokenHash("t0ken") });
  try {
    assert.equal(holdsDriveToken(dir, statePath, "t0ken"), true);
    assert.equal(holdsDriveToken(dir, statePath, "other"), false, "wrong token");
    assert.equal(holdsDriveToken(dir, statePath, undefined), false, "no token");
    assert.equal(holdsDriveToken(dir, join(dir, ".devcycle", "other.md"), "t0ken"), false, "another state file");
  } finally {
    releaseDriveLock(dir, lock);
  }
  writeLock(dir, { ...staleHolder(), state: statePath, tokenHash: driveTokenHash("t0ken") });
  assert.equal(holdsDriveToken(dir, statePath, "t0ken"), false, "a stale lock");
});

test("driveLockUnavailable names the reason on Windows only, and only when the start time cannot be read", slowTier(), () => {
  const reason = "Windows PowerShell cannot read this process's start time, so the driver cannot take its lock";
  assert.equal(driveLockUnavailable({ platform: "win32", startTime: () => null }), reason);
  assert.equal(driveLockUnavailable({ platform: "win32", startTime: () => "Sat Nov  7 09:39:21 2026" }), null);
  assert.equal(driveLockUnavailable({ platform: "linux", startTime: () => null }), null);
  assert.equal(driveLockUnavailable({ platform: "darwin", startTime: () => null }), null);
});
