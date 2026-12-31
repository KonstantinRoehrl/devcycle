import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import childProcess, { spawn, spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { deadPid, HANG_MS } from "./helpers.mjs";
import { LockTimeoutError, lstartFromTicks, processStartTime, isLiveHolder, startedAsRecorded, withFileLock } from "../../scripts/file-lock.mjs";

const LOCK_MODULE = new URL("../../scripts/file-lock.mjs", import.meta.url).href;
const ATOMIC_MODULE = new URL("../../scripts/atomic-write.mjs", import.meta.url).href;

// A pid that was alive a moment ago and is not now. Only the start-time test needs one; every other
// test takes deadPid, which no process can be given.
const exitedPid = () => spawnSync(process.execPath, ["-e", "0"]).pid;

// Windows hands a freed pid to a new process quickly, so one exited pid can be live again by the time
// it is read; a reading that is never null across several fresh exited pids is the bug.
test("processStartTime: a live pid has a start time, a finished one has none", () => {
  assert.match(processStartTime(process.pid) ?? "", /\d{4}/);
  const readings = [];
  for (let attempt = 0; attempt < 5 && readings.at(-1) !== null; attempt++) readings.push(processStartTime(exitedPid()));
  assert.equal(readings.at(-1), null, `every exited pid read a start time: ${readings.join(", ")}`);
});

test("deadPid names no process", () => {
  assert.equal(isLiveHolder({ pid: deadPid(), startTime: null }), false);
  assert.equal(processStartTime(deadPid()), null);
});

test("processStartTime: one process reads the same start time whatever the caller's timezone and locale", () => {
  const probe = `import { processStartTime } from ${JSON.stringify(LOCK_MODULE)};
    process.stdout.write(processStartTime(${process.pid}) ?? "");`;
  const env = { ...process.env, TZ: "Pacific/Kiritimati", LC_ALL: "de_DE.UTF-8", LANG: "de_DE.UTF-8" };
  const other = spawnSync(process.execPath, ["--input-type=module", "-e", probe], { env, encoding: "utf8" });
  assert.equal(other.stdout, processStartTime(process.pid));
});

test("isLiveHolder: the same pid with a different start time is a reused pid, not the holder", () => {
  assert.equal(isLiveHolder({ pid: process.pid, startTime: processStartTime(process.pid) }), true);
  assert.equal(isLiveHolder({ pid: process.pid, startTime: "Mon Jan  1 00:00:00 1990" }), false);
  assert.equal(isLiveHolder({ pid: deadPid(), startTime: "Mon Jan  1 00:00:00 1990" }), false);
});

// `ps -o lstart` derives a start time from the boot time, which a clock step shifts; a reading a
// second or two off is still the same process, a larger gap is another one.
test("isLiveHolder: a start time within two seconds of the recorded one is the same process", () => {
  const lstart = (ms) => {
    const [day, date, mon, year, time] = new Date(ms).toUTCString().replace(",", "").split(" ").filter(Boolean);
    return `${day} ${mon} ${String(Number(date)).padStart(2)} ${time} ${year}`;
  };
  const started = Date.parse(`${processStartTime(process.pid)} UTC`);
  assert.equal(lstart(started), processStartTime(process.pid), "the test's lstart format drifted from ps's");
  assert.equal(isLiveHolder({ pid: process.pid, startTime: lstart(started + 1000) }), true);
  assert.equal(isLiveHolder({ pid: process.pid, startTime: lstart(started - 2000) }), true);
  assert.equal(isLiveHolder({ pid: process.pid, startTime: lstart(started + 5000) }), false);
  assert.equal(isLiveHolder({ pid: process.pid, startTime: "not a date" }), false);
});

test("lstartFromTicks prints a .NET UTC tick count the way ps -o lstart= prints it under LC_ALL=C TZ=UTC", () => {
  assert.equal(lstartFromTicks("639296411612124206"), "Sat Nov  7 09:39:21 2026");
  assert.equal(lstartFromTicks("639305535090000000"), "Tue Nov 17 23:05:09 2026");
});

test("startedAsRecorded: no recorded start is the holder; equal or within two seconds is the same process", () => {
  assert.equal(startedAsRecorded("Sat Nov  7 09:39:21 2026", null), true);
  assert.equal(startedAsRecorded("Sat Nov  7 09:39:21 2026", "Sat Nov  7 09:39:21 2026"), true);
  assert.equal(startedAsRecorded("Sat Nov  7 09:39:21 2026", "Sat Nov  7 09:39:23 2026"), true);
  assert.equal(startedAsRecorded("Sat Nov  7 09:39:21 2026", "Sat Nov  7 09:39:26 2026"), false);
  assert.equal(startedAsRecorded("Sat Nov  7 09:39:21 2026", "not a date"), false);
});

// A fresh process, because a process's own start is cached after the first read and the parent has
// read its own already.
test("on Windows a PowerShell that cannot run leaves no start time, so a live pid reads as live and only a gone pid as dead", { skip: process.platform !== "win32" && "Windows only" }, () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore", windowsHide: true });
  try {
    const probe = `import { processStartTime, isLiveHolder } from ${JSON.stringify(LOCK_MODULE)};
      process.stdout.write(JSON.stringify({
        own: processStartTime(process.pid),
        live: isLiveHolder({ pid: ${child.pid}, startTime: "Mon Jan  1 00:00:00 1990" }),
        gone: isLiveHolder({ pid: ${deadPid()}, startTime: null }),
      }));`;
    const env = { ...process.env, DEVCYCLE_POWERSHELL: join(makeTempDir("file-lock-no-powershell-"), "powershell.exe") };
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", probe], { env, encoding: "utf8", windowsHide: true });
    assert.deepEqual(JSON.parse(r.stdout), { own: null, live: true, gone: false }, r.stderr);
  } finally {
    child.kill();
  }
});

test("withFileLock: holds <target>.lock naming this process while fn runs, returns fn's value, removes it after", () => {
  const target = join(makeTempDir("file-lock-"), "ledger.md");
  const seen = withFileLock(target, () => JSON.parse(readFileSync(`${target}.lock`, "utf8")));
  assert.equal(seen.pid, process.pid);
  assert.equal(seen.startTime, processStartTime(process.pid));
  assert.equal(typeof seen.hostname, "string");
  assert.equal(existsSync(`${target}.lock`), false);
});

test("withFileLock: a throwing fn still releases the lock and the error propagates", () => {
  const target = join(makeTempDir("file-lock-"), "ledger.md");
  assert.throws(() => withFileLock(target, () => { throw new Error("boom"); }), /boom/);
  assert.equal(existsSync(`${target}.lock`), false);
});

test("withFileLock: a lock left by a dead process is reclaimed", () => {
  const target = join(makeTempDir("file-lock-"), "ledger.md");
  writeFileSync(`${target}.lock`, JSON.stringify({ pid: deadPid(), startTime: "Mon Jan  1 00:00:00 1990", hostname: "h" }));
  assert.equal(withFileLock(target, () => "ran", { timeoutMs: HANG_MS }), "ran");
  assert.equal(existsSync(`${target}.lock`), false);
});

test("withFileLock: a live holder is waited on until the timeout, then refused", () => {
  const target = join(makeTempDir("file-lock-"), "ledger.md");
  const live = { pid: process.pid, startTime: processStartTime(process.pid), hostname: "h" };
  writeFileSync(`${target}.lock`, JSON.stringify(live));
  assert.throws(() => withFileLock(target, () => "ran", { timeoutMs: 150, pollMs: 10 }),
    /^Error: file-lock: timed out waiting for .*ledger\.md\.lock$/);
  assert.deepEqual(JSON.parse(readFileSync(`${target}.lock`, "utf8")), live, "a live holder's lock is never removed");
});

test("withFileLock: a timeout is a LockTimeoutError naming its lock; an error fn throws is not", () => {
  const target = join(makeTempDir("file-lock-"), "ledger.md");
  writeFileSync(`${target}.lock`, JSON.stringify({ pid: process.pid, startTime: processStartTime(process.pid), hostname: "h" }));
  assert.throws(() => withFileLock(target, () => "ran", { timeoutMs: 50, pollMs: 10 }),
    (err) => err instanceof LockTimeoutError && err.lockPath === `${target}.lock`);
  const other = join(makeTempDir("file-lock-"), "other.md");
  assert.throws(() => withFileLock(other, () => { throw new Error("boom"); }), (err) => !(err instanceof LockTimeoutError));
});

test("withFileLock: concurrent read-modify-write cycles in separate processes lose no line", async () => {
  const target = join(makeTempDir("file-lock-"), "ledger.md");
  writeFileSync(target, "");
  const worker = (id) => `
    import { readFileSync } from "node:fs";
    import { withFileLock } from ${JSON.stringify(LOCK_MODULE)};
    import { atomicWrite } from ${JSON.stringify(ATOMIC_MODULE)};
    for (let i = 0; i < 25; i++)
      withFileLock(${JSON.stringify(target)}, () =>
        atomicWrite(${JSON.stringify(target)}, readFileSync(${JSON.stringify(target)}, "utf8") + "w${id} " + i + "\\n"));`;
  await Promise.all([1, 2, 3, 4].map((id) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", worker(id)], { stdio: ["ignore", "ignore", "inherit"] });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`worker ${id} exited ${code}`))));
  })));
  const lines = readFileSync(target, "utf8").trim().split("\n");
  assert.equal(lines.length, 100);
  assert.equal(new Set(lines).size, 100);
});

// A holder that releases and exits leaves a waiter's reading of it out of date: the next holder's
// lock is already at the path by the time `ps` (kill(pid, 0) on Windows) says the old one is gone.
test("withFileLock: a lock taken over while its old holder is judged dead is not removed", () => {
  const target = join(makeTempDir("file-lock-"), "ledger.md");
  const lock = `${target}.lock`;
  const dead = deadPid();
  const next = JSON.stringify({ pid: process.pid, startTime: processStartTime(process.pid), hostname: "h" });
  writeFileSync(lock, JSON.stringify({ pid: dead, startTime: "Mon Jan  1 00:00:00 1990", hostname: "h" }));
  const realSpawnSync = childProcess.spawnSync;
  childProcess.spawnSync = (cmd, args, opts) => {
    if (args.includes(String(dead))) writeFileSync(lock, next);
    return realSpawnSync(cmd, args, opts);
  };
  syncBuiltinESMExports();
  // Windows asks kill(pid, 0) whether the old holder is gone, and runs nothing for a dead pid.
  const realKill = process.kill;
  process.kill = (pid, signal) => {
    if (pid === dead) writeFileSync(lock, next);
    return realKill.call(process, pid, signal);
  };
  try {
    assert.throws(() => withFileLock(target, () => "ran", { timeoutMs: 150, pollMs: 10 }), LockTimeoutError);
  } finally {
    childProcess.spawnSync = realSpawnSync;
    syncBuiltinESMExports();
    process.kill = realKill;
  }
  assert.equal(readFileSync(lock, "utf8"), next);
  assert.equal(existsSync(`${lock}.reclaim`), false);
});

test("withFileLock: a reclaim guard left by a crash stops blocking once it is older than the timeout", () => {
  const target = join(makeTempDir("file-lock-"), "ledger.md");
  const lock = `${target}.lock`;
  writeFileSync(lock, JSON.stringify({ pid: deadPid(), startTime: "Mon Jan  1 00:00:00 1990", hostname: "h" }));
  writeFileSync(`${lock}.reclaim`, "");
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(`${lock}.reclaim`, old, old);
  assert.equal(withFileLock(target, () => "ran", { timeoutMs: HANG_MS, pollMs: 10 }), "ran");
  assert.equal(existsSync(`${lock}.reclaim`), false);
});

test("withFileLock: a fresh reclaim guard leaves a stale lock alone until the wait times out", () => {
  const target = join(makeTempDir("file-lock-"), "ledger.md");
  const lock = `${target}.lock`;
  writeFileSync(lock, JSON.stringify({ pid: deadPid(), startTime: "Mon Jan  1 00:00:00 1990", hostname: "h" }));
  writeFileSync(`${lock}.reclaim`, "");
  // Dated ahead, so a scheduler pause between writing the guard and the wait's start cannot age it
  // past the 100 ms timeout before the wait gives up.
  const ahead = Date.now() / 1000 + 60;
  utimesSync(`${lock}.reclaim`, ahead, ahead);
  assert.throws(() => withFileLock(target, () => "ran", { timeoutMs: 100, pollMs: 10 }), LockTimeoutError);
  assert.equal(existsSync(lock), true);
});

test("isLiveHolder: a holder is not called dead when ps cannot run or its own start time went unrecorded", { skip: process.platform === "win32" && "POSIX only: Windows reads start times through PowerShell, which the PATH does not hide; the Windows case is the test above" }, () => {
  const dead = { pid: deadPid(), startTime: "Mon Jan  1 00:00:00 1990" };
  assert.equal(isLiveHolder({ pid: process.pid, startTime: null }), true);
  assert.equal(isLiveHolder({ ...dead, startTime: null }), false);
  const path = process.env.PATH;
  process.env.PATH = "";
  try {
    assert.equal(isLiveHolder(dead), true);
  } finally {
    process.env.PATH = path;
  }
});
