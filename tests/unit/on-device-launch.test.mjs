import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFile, spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { deadPid, HANG_MS } from "./helpers.mjs";
import platform from "../../workflows/lib/platform.js";
import { readRecord, startProcess, stopAll, waitReady } from "../../scripts/on-device-launch.mjs";

const { processStartTime } = platform;
const WINDOWS = process.platform === "win32";
// On Windows a record names its MSYS group, or stop cannot tell the group is gone; no process leads this one.
const emptyGroup = (pid) => (WINDOWS ? { kind: "msys", pid, pgid: 2147483000 } : undefined);
const SCRIPT = join(process.cwd(), "scripts/on-device-launch.mjs");
const RECORD = ".devcycle/on-device-launch.json";
// Async on purpose: a spawnSync would block this process's event loop, and with it the in-test
// HTTP server the CLI's ready poll is asking.
const run = (args) =>
  new Promise((resolve) =>
    execFile(process.execPath, [SCRIPT, ...args], { encoding: "utf8" }, (err, stdout, stderr) =>
      resolve({ status: err ? err.code : 0, stdout, stderr })));
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const gone = async (pid) => {
  for (let i = 0; i < HANG_MS / 100 && alive(pid); i++) await sleep(100);
  return !alive(pid);
};
const listen = (handler) =>
  new Promise((resolve) => { const s = createServer(handler); s.listen(0, "127.0.0.1", () => resolve(s)); });
const shut = (server) => { server.closeAllConnections(); server.close(); };
const closedPort = async () => {
  const s = await listen(() => {});
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
};
const readPidFile = async (path) => {
  for (let i = 0; i < HANG_MS / 50 && !(existsSync(path) && readFileSync(path, "utf8").trim()); i++) await sleep(50);
  return Number(readFileSync(path, "utf8"));
};

test("readRecord reads an absent record as no processes", () => {
  assert.deepEqual(readRecord(makeTempDir("on-device-launch-")), { processes: [] });
});

test("startProcess records a detached process group, and stopAll stops all of it and removes the record", async () => {
  const dir = makeTempDir("on-device-launch-");
  const cmd = "sleep 300 & { cat /proc/$!/winpid 2>/dev/null || echo $!; } > child.pid; wait";
  let grandchild;
  try {
    const { pid, log } = startProcess({ cmd, dir });
    assert.equal(log, ".devcycle/on-device-launch-1.log");
    assert.ok(existsSync(join(dir, log)), "the log file is created at start");
    const [entry] = readRecord(dir).processes;
    assert.deepEqual({ pid: entry.pid, cmd: entry.cmd, log: entry.log }, { pid, cmd, log });
    assert.match(entry.startedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.equal(entry.fingerprint, processStartTime(pid), "the record carries the process's start-time fingerprint");
    assert.ok(entry.fingerprint, "the fingerprint is not empty");
    assert.equal(entry.target.kind, WINDOWS ? "msys" : "posix");
    grandchild = await readPidFile(join(dir, "child.pid"));
    assert.deepEqual(await stopAll(dir), { stopped: 1, alreadyGone: 0, mismatched: [], left: [] });
    assert.ok(await gone(pid), "the launched shell outlived stop");
    assert.ok(await gone(grandchild), "a process the launch command started outlived stop — the whole group must be signalled");
    assert.equal(existsSync(join(dir, RECORD)), false, "stop removes the record");
  } finally {
    // A stop that misses the group still removes the record, so a second stopAll cannot reach a survivor.
    if (grandchild) try { process.kill(grandchild, "SIGKILL"); } catch { /* already gone */ }
    await stopAll(dir);
  }
});

test("waitReady with logMatch is ready once any recorded log matches, and each start gets its own log", async () => {
  const dir = makeTempDir("on-device-launch-");
  try {
    startProcess({ cmd: "sleep 300", dir });
    const { log } = startProcess({ cmd: "echo 'Local: http://localhost:5173/'; sleep 300", dir });
    assert.equal(log, ".devcycle/on-device-launch-2.log");
    const r = await waitReady({ dir, logMatch: "Local:\\s+http", timeoutMs: HANG_MS, intervalMs: 50 });
    assert.equal(r.ready, true);
    assert.match(r.detail, /on-device-launch-2\.log matched/);
    assert.deepEqual(await stopAll(dir), { stopped: 2, alreadyGone: 0, mismatched: [], left: [] });
  } finally {
    await stopAll(dir);
  }
});

test("waitReady with url counts any HTTP response, a 500 included, as up", async () => {
  const server = await listen((req, res) => { res.statusCode = 500; res.end("boom"); });
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const r = await waitReady({ dir: makeTempDir("on-device-launch-"), url, timeoutMs: HANG_MS, intervalMs: 50 });
    assert.equal(r.ready, true);
    assert.equal(r.detail, `${url} answered 500`);
  } finally {
    shut(server);
  }
});

test("waitReady gives up after its timeout and reports the last log lines", async () => {
  const dir = makeTempDir("on-device-launch-");
  try {
    startProcess({ cmd: "echo 'Error: port 5173 is already in use'; sleep 30", dir });
    const r = await waitReady({ dir, url: `http://127.0.0.1:${await closedPort()}/`, timeoutMs: 300, intervalMs: 50 });
    assert.equal(r.ready, false);
    assert.ok(r.waitedMs >= 300, `waited only ${r.waitedMs} ms`);
    assert.match(r.detail, /port 5173 is already in use/);
  } finally {
    await stopAll(dir);
  }
});

test("waitReady refuses both or neither of url and logMatch", async () => {
  const dir = makeTempDir("on-device-launch-");
  await assert.rejects(waitReady({ dir }), /exactly one of url and logMatch/);
  await assert.rejects(waitReady({ dir, url: "http://127.0.0.1:1/", logMatch: "x" }), /exactly one of url and logMatch/);
});

test("stopAll counts a recorded process that already exited as gone, and removes the record", async () => {
  const dir = makeTempDir("on-device-launch-");
  const pid = deadPid();
  mkdirSync(join(dir, ".devcycle"));
  writeFileSync(join(dir, RECORD), JSON.stringify({
    processes: [{ pid, cmd: "true", log: ".devcycle/on-device-launch-1.log", startedAt: "2026-10-24T00:00:00Z", target: emptyGroup(pid) }],
  }));
  assert.deepEqual(await stopAll(dir), { stopped: 0, alreadyGone: 1, mismatched: [], left: [] });
  assert.equal(existsSync(join(dir, RECORD)), false);
});

const writeRecord = (dir, processes) => {
  mkdirSync(join(dir, ".devcycle"), { recursive: true });
  writeFileSync(join(dir, RECORD), JSON.stringify({ processes }));
};
const errno = (code) => Object.assign(new Error(code), { code });
const FINGERPRINT = "Sat Oct 24 10:00:00 2026";

test("stopAll reads EPERM while a group is dying as still exiting, not as a failure", async () => {
  const dir = makeTempDir("on-device-launch-");
  writeRecord(dir, [{ pid: 424242, cmd: "x", log: ".devcycle/on-device-launch-1.log", startedAt: "2026-10-24T00:00:00Z", fingerprint: FINGERPRINT }]);
  const sent = [];
  let probes = 0;
  const kill = (target, signal) => {
    sent.push(signal);
    if (signal !== 0) return;
    if (++probes === 1) throw errno("EPERM");
    throw errno("ESRCH");
  };
  assert.deepEqual(await stopAll(dir, { kill, fingerprint: () => FINGERPRINT, leaderAlive: () => true, os: { platform: "linux" } }), { stopped: 1, alreadyGone: 0, mismatched: [], left: [] });
  assert.equal(sent[0], "SIGTERM");
  assert.ok(probes >= 2, "the EPERM probe was followed by another one");
  assert.ok(!sent.includes("SIGKILL"), "the group left on its own, so nothing was force-killed");
  assert.equal(existsSync(join(dir, RECORD)), false);
});

test("stopAll leaves alone a live process whose start time is not the recorded one, and says it is a mismatch", async () => {
  const dir = makeTempDir("on-device-launch-");
  const stranger = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore", windowsHide: true });
  try {
    writeRecord(dir, [{ pid: stranger.pid, cmd: "x", log: ".devcycle/on-device-launch-1.log", startedAt: "2026-10-24T00:00:00Z", fingerprint: "Thu Jan  1 00:00:00 1970", target: emptyGroup(stranger.pid) }]);
    assert.deepEqual(await stopAll(dir), { stopped: 0, alreadyGone: 1, mismatched: [stranger.pid], left: [] });
    assert.ok(alive(stranger.pid), "a process that is not the recorded one must not be signalled");
    assert.equal(existsSync(join(dir, RECORD)), false);
  } finally {
    try { process.kill(stranger.pid, "SIGKILL"); } catch { /* already gone */ }
  }
});

test("stopAll never signals blind: a live leader whose start time cannot be read is left as unconfirmed", async () => {
  const dir = makeTempDir("on-device-launch-");
  writeRecord(dir, [{ pid: 424242, cmd: "x", log: ".devcycle/on-device-launch-1.log", startedAt: "2026-10-24T00:00:00Z", fingerprint: FINGERPRINT }]);
  const sent = [];
  const kill = (target, signal) => { sent.push(signal); };
  const result = await stopAll(dir, { kill, fingerprint: () => null, leaderAlive: () => true, os: { platform: "linux" } });
  assert.deepEqual({ ...result, left: result.left.map(({ pid, reason }) => ({ pid, reason })) },
    { stopped: 0, alreadyGone: 0, mismatched: [], left: [{ pid: 424242, reason: "unconfirmed" }] });
  assert.deepEqual(sent, [], "nothing was signalled");
  assert.ok(existsSync(join(dir, RECORD)), "the record keeps the entry");
});

test("stopAll leaves a live leader whose record has no fingerprint (an older record) as unconfirmed", async () => {
  const dir = makeTempDir("on-device-launch-");
  writeRecord(dir, [{ pid: 424242, cmd: "x", log: ".devcycle/on-device-launch-1.log", startedAt: "2026-10-24T00:00:00Z" }]);
  const sent = [];
  const kill = (target, signal) => { sent.push(signal); };
  const result = await stopAll(dir, { kill, fingerprint: () => FINGERPRINT, leaderAlive: () => true, os: { platform: "linux" } });
  assert.deepEqual({ ...result, left: result.left.map(({ pid, reason }) => ({ pid, reason })) },
    { stopped: 0, alreadyGone: 0, mismatched: [], left: [{ pid: 424242, reason: "unconfirmed" }] });
  assert.deepEqual(sent, [], "nothing was signalled");
  assert.ok(existsSync(join(dir, RECORD)), "the record keeps the entry");
});

test("stopAll signals the group of a recorded leader that is gone but whose group still runs, and says nothing about a reused pid", async () => {
  const dir = makeTempDir("on-device-launch-");
  writeRecord(dir, [{ pid: 424242, cmd: "x", log: ".devcycle/on-device-launch-1.log", startedAt: "2026-10-24T00:00:00Z" }]);
  const sent = [];
  let groupUp = true;
  const kill = (target, signal) => {
    sent.push([target, signal]);
    if (!groupUp) throw errno("ESRCH");
    if (signal === "SIGTERM") groupUp = false;
  };
  assert.deepEqual(
    await stopAll(dir, { kill, fingerprint: () => null, leaderAlive: () => false, os: { platform: "linux" } }),
    { stopped: 1, alreadyGone: 0, mismatched: [], left: [] });
  assert.deepEqual(sent.find(([, signal]) => signal === "SIGTERM"), [-424242, "SIGTERM"]);
});

test("stopAll stops what a launch left running after its shell leader exited (a backgrounded server)", {
  skip: WINDOWS && "POSIX only: a group whose leader has exited is signalled only where the kernel never reuses a live group's pgid; the Windows test below pins the refusal",
}, async () => {
  const dir = makeTempDir("on-device-launch-");
  let sleeper;
  try {
    const { pid } = startProcess({ cmd: "sleep 300 & { cat /proc/$!/winpid 2>/dev/null || echo $!; } > child.pid", dir });
    sleeper = await readPidFile(join(dir, "child.pid"));
    assert.ok(await gone(pid), "the launch leader should have exited");
    assert.ok(alive(sleeper), "the backgrounded process is still running");
    assert.deepEqual(await stopAll(dir), { stopped: 1, alreadyGone: 0, mismatched: [], left: [] });
    assert.ok(await gone(sleeper), "stop abandoned a process the launch left running");
  } finally {
    if (sleeper) try { process.kill(sleeper, "SIGKILL"); } catch { /* already gone */ }
  }
});

test("stopAll does not mention a recorded pid that is simply gone", async () => {
  const dir = makeTempDir("on-device-launch-");
  writeRecord(dir, [{ pid: 424242, cmd: "x", log: ".devcycle/on-device-launch-1.log", startedAt: "2026-10-24T00:00:00Z", fingerprint: FINGERPRINT }]);
  const kill = () => { throw errno("ESRCH"); };
  assert.deepEqual(await stopAll(dir, { kill, fingerprint: () => null, os: { platform: "linux" } }), { stopped: 0, alreadyGone: 1, mismatched: [], left: [] });
});

test("waitReady fails at once when the launched process exited, even if another server answers the url", async () => {
  const dir = makeTempDir("on-device-launch-");
  const server = await listen((req, res) => res.end("the older server"));
  try {
    const { pid } = startProcess({ cmd: "echo 'Error: listen EADDRINUSE :::5173'; exit 1", dir });
    assert.ok(await gone(pid));
    const r = await waitReady({ dir, url: `http://127.0.0.1:${server.address().port}/`, timeoutMs: HANG_MS, intervalMs: 50 });
    assert.equal(r.ready, false);
    assert.ok(r.waitedMs < HANG_MS, `took ${r.waitedMs} ms`);
    assert.match(r.detail, /launched process exited/);
    assert.match(r.detail, /EADDRINUSE/);
  } finally {
    shut(server);
  }
});

test("waitReady fails fast with the log tail when the launched process crashes before it is ready", async () => {
  const dir = makeTempDir("on-device-launch-");
  startProcess({ cmd: "echo 'TypeError: cannot read config'; exit 3", dir });
  const r = await waitReady({ dir, url: `http://127.0.0.1:${await closedPort()}/`, timeoutMs: HANG_MS, intervalMs: 50 });
  assert.equal(r.ready, false);
  assert.ok(r.waitedMs < HANG_MS, `took ${r.waitedMs} ms of a ${HANG_MS} ms timeout`);
  assert.match(r.detail, /launched process exited — TypeError: cannot read config/);
});

test("processStartTime reads the same start time whatever TZ the session runs in", () => {
  const savedTz = process.env.TZ;
  try {
    process.env.TZ = "Pacific/Auckland";
    const auckland = processStartTime(process.pid);
    process.env.TZ = "America/Los_Angeles";
    assert.ok(auckland);
    assert.equal(processStartTime(process.pid), auckland);
  } finally {
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
  }
});

test("stopAll matches a start time to the second, tolerates a 1s drift and rejects an hour's difference", async () => {
  for (const [current, ours] of [
    ["Sat Oct 24 10:00:01 2026", true],
    ["Sat Oct 24 09:59:59 2026", true],
    ["Sat Oct 24 11:00:00 2026", false],
  ]) {
    const dir = makeTempDir("on-device-launch-");
    writeRecord(dir, [{ pid: 424242, cmd: "x", log: ".devcycle/on-device-launch-1.log", startedAt: "2026-10-24T00:00:00Z", fingerprint: FINGERPRINT }]);
    let termSent = false;
    const kill = (target, signal) => {
      if (termSent) throw errno("ESRCH");
      if (signal === "SIGTERM") termSent = true;
    };
    const result = await stopAll(dir, { kill, fingerprint: () => current, leaderAlive: () => true, os: { platform: "linux" } });
    assert.deepEqual(result, ours ? { stopped: 1, alreadyGone: 0, mismatched: [], left: [] } : { stopped: 0, alreadyGone: 1, mismatched: [424242], left: [] }, current);
  }
});

test("waitReady keeps polling after a launcher that exited 0 handed off, and is ready once the url answers", async () => {
  const dir = makeTempDir("on-device-launch-");
  const port = await closedPort();
  let server;
  const later = setTimeout(async () => {
    server = createServer((req, res) => res.end("up"));
    server.listen(port, "127.0.0.1");
  }, 600);
  try {
    const { pid } = startProcess({ cmd: "exit 0", dir });
    assert.ok(await gone(pid));
    const r = await waitReady({ dir, url: `http://127.0.0.1:${port}/`, timeoutMs: HANG_MS, intervalMs: 50 });
    assert.equal(r.ready, true, r.detail);
    assert.ok(server, `reported ready after ${r.waitedMs} ms, before the app was up`);
  } finally {
    clearTimeout(later);
    if (server) shut(server);
    await stopAll(dir);
  }
});

test("waitReady keeps polling after a hand-off until its timeout when nothing ever answers", async () => {
  const dir = makeTempDir("on-device-launch-");
  try {
    const { pid } = startProcess({ cmd: "echo handed off; exit 0", dir });
    assert.ok(await gone(pid));
    const r = await waitReady({ dir, url: `http://127.0.0.1:${await closedPort()}/`, timeoutMs: 400, intervalMs: 50 });
    assert.equal(r.ready, false);
    assert.ok(r.waitedMs >= 400, `gave up after ${r.waitedMs} ms of a 400 ms timeout`);
    assert.equal(r.detail, "handed off");
  } finally {
    await stopAll(dir);
  }
});

test("waitReady fails at once, with the log tail, when the launcher exited non-zero", async () => {
  const dir = makeTempDir("on-device-launch-");
  try {
    const { pid } = startProcess({ cmd: "echo 'Error: missing env'; exit 3", dir });
    assert.ok(await gone(pid));
    const r = await waitReady({ dir, url: `http://127.0.0.1:${await closedPort()}/`, timeoutMs: HANG_MS, intervalMs: 50 });
    assert.equal(r.ready, false);
    assert.ok(r.waitedMs < HANG_MS, `took ${r.waitedMs} ms of a ${HANG_MS} ms timeout`);
    assert.match(r.detail, /launched process exited — Error: missing env/);
  } finally {
    await stopAll(dir);
  }
});

test("waitReady fails at once when the launch leader is gone and left no exit status (killed by a signal)", async () => {
  const dir = makeTempDir("on-device-launch-");
  const pid = deadPid();
  writeRecord(dir, [{ pid, cmd: "x", log: ".devcycle/on-device-launch-1.log", exit: ".devcycle/on-device-launch-1.exit", startedAt: "2026-10-24T00:00:00Z", target: emptyGroup(pid) }]);
  const r = await waitReady({ dir, url: `http://127.0.0.1:${await closedPort()}/`, timeoutMs: HANG_MS, intervalMs: 50 });
  assert.equal(r.ready, false);
  assert.ok(r.waitedMs < HANG_MS, `took ${r.waitedMs} ms of a ${HANG_MS} ms timeout`);
  assert.match(r.detail, /launched process exited — no log output/);
});

test("stopAll removes a launch's exit-status file with the record, and keeps the log", async () => {
  const dir = makeTempDir("on-device-launch-");
  const { pid, log } = startProcess({ cmd: "echo hi", dir });
  assert.ok(await gone(pid));
  const [{ exit }] = readRecord(dir).processes;
  assert.ok(exit, "the record names the exit-status file");
  assert.equal(readFileSync(join(dir, exit), "utf8").trim(), "0");
  await stopAll(dir);
  assert.equal(existsSync(join(dir, exit)), false);
  assert.ok(existsSync(join(dir, log)), "the log stays");
});

test("the CLI starts, reports readiness and stops; a second stop has nothing to stop", async () => {
  const dir = makeTempDir("on-device-launch-");
  const server = await listen((req, res) => res.end("ok"));
  try {
    const start = await run(["start", "--cmd", "sleep 300", "--dir", dir]);
    assert.equal(start.status, 0, start.stderr);
    assert.match(start.stdout, /^started \d+ \(log: \.devcycle\/on-device-launch-1\.log\)\n$/);
    const url = `http://127.0.0.1:${server.address().port}/`;
    const ready = await run(["ready", "--url", url, "--dir", dir]);
    assert.equal(ready.status, 0, ready.stderr);
    assert.match(ready.stdout, /^ready \(http:\/\/127\.0\.0\.1:\d+\/ answered 200, \d+s\)\n$/);
    const stop = await run(["stop", "--dir", dir]);
    assert.deepEqual([stop.status, stop.stdout], [0, "stopped 1 process(es)\n"]);
    const again = await run(["stop", "--dir", dir]);
    assert.deepEqual([again.status, again.stdout], [0, "nothing to stop\n"]);
  } finally {
    await stopAll(dir);
    shut(server);
  }
});

test("the CLI's stop names a recorded pid it left alone because it is not the process the launch started", async () => {
  const dir = makeTempDir("on-device-launch-");
  const stranger = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore", windowsHide: true });
  try {
    writeRecord(dir, [{ pid: stranger.pid, cmd: "x", log: ".devcycle/on-device-launch-1.log", startedAt: "2026-10-24T00:00:00Z", fingerprint: "Thu Jan  1 00:00:00 1970", target: emptyGroup(stranger.pid) }]);
    const stop = await run(["stop", "--dir", dir]);
    assert.deepEqual([stop.status, stop.stdout], [0, `nothing to stop\nleft ${stranger.pid} alone: it is not the process the launch started\n`]);
    assert.ok(alive(stranger.pid));
  } finally {
    try { process.kill(stranger.pid, "SIGKILL"); } catch { /* already gone */ }
  }
});

test("the CLI's ready exits 1 and says what to do when the app never comes up", async () => {
  const dir = makeTempDir("on-device-launch-");
  const r = await run(["ready", "--url", `http://127.0.0.1:${await closedPort()}/`, "--timeout", "1", "--dir", dir]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^on-device-launch: not ready after \d+s — no log output; start the app yourself or fix Launch:\n$/);
});

test("the CLI refuses an unknown subcommand, a start without --cmd, a ready without exactly one check, and an unknown flag", async () => {
  const dir = makeTempDir("on-device-launch-");
  for (const [args, message] of [
    [["launch"], /unknown subcommand "launch"/],
    [["start", "--dir", dir], /start needs --cmd/],
    [["ready", "--dir", dir], /ready needs exactly one of --url and --log-match/],
    [["stop", "--dir", dir, "--force"], /unrecognised flag --force/],
  ]) {
    const r = await run(args);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, message);
    assert.match(r.stderr, /usage: on-device-launch\.mjs start --cmd/);
  }
});

const MSYS_HEADER = "      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND\n";
const msysRow = (pid, pgid, winpid) => `${String(pid).padStart(9)}       1 ${String(pgid).padStart(7)} ${String(winpid).padStart(10)}  ?         197615 16:12:32 /usr/bin/sleep`;
// Git for Windows' ps and kill, faked so the MSYS branch runs on any OS.
function fakeMsys({ rows = () => [], psFails = false } = {}) {
  const calls = [];
  const spawnSync = (file, args) => {
    calls.push([file, ...args]);
    if (file === "PS") return psFails ? { status: 1, stdout: "", stderr: "ps: broken" } : { status: 0, stdout: MSYS_HEADER + rows().join("\n") + "\n", stderr: "" };
    if (file === "KILL") return { status: 0, stdout: "", stderr: "" };
    throw new Error(`unexpected spawn of ${file}`);
  };
  return { calls, os: { platform: "win32", spawnSync, tool: (name) => name.toUpperCase(), waitMs: 100 } };
}
const entry = (extra = {}) => ({ pid: 424242, cmd: "x", log: ".devcycle/on-device-launch-1.log", startedAt: "2026-10-24T00:00:00Z", fingerprint: FINGERPRINT, ...extra });

test("stopAll keeps an entry it could not stop, marked left, and start refuses until a stop ends it", async () => {
  const dir = makeTempDir("on-device-launch-");
  writeRecord(dir, [entry()]);
  const result = await stopAll(dir, { kill: () => {}, fingerprint: () => null, leaderAlive: () => true, os: { platform: "linux" } });
  assert.deepEqual({ ...result, left: result.left.map(({ pid, reason }) => ({ pid, reason })) },
    { stopped: 0, alreadyGone: 0, mismatched: [], left: [{ pid: 424242, reason: "unconfirmed" }] });
  assert.match(result.left[0].detail, /^cannot confirm it is the process the launch started, so it was not signalled: check what runs as 424242; once nothing the launch started runs, delete \.devcycle\/on-device-launch\.json$/);
  assert.equal(readRecord(dir).processes[0].left, "unconfirmed", "the record keeps the entry, marked left");
  assert.throws(() => startProcess({ cmd: "true", dir }), /an earlier stop could not stop pid 424242: run on-device-launch\.mjs stop and follow what it says, then start again/);
  const again = await stopAll(dir, { kill: () => { throw errno("ESRCH"); }, fingerprint: () => null, leaderAlive: () => false, os: { platform: "linux" } });
  assert.deepEqual(again, { stopped: 0, alreadyGone: 1, mismatched: [], left: [] });
  assert.equal(existsSync(join(dir, RECORD)), false, "a later stop that finds it gone drops it");
});

test("stopAll never signals an MSYS group whose leader is gone, and names the kill for the user", async () => {
  const dir = makeTempDir("on-device-launch-");
  writeRecord(dir, [entry({ pid: 4242, target: { kind: "msys", pid: 4242, pgid: 700 } })]);
  const msys = fakeMsys({ rows: () => [msysRow(701, 700, 5000)] });
  const result = await stopAll(dir, { kill: () => {}, fingerprint: () => FINGERPRINT, leaderAlive: () => false, os: msys.os });
  assert.deepEqual(result.left.map(({ pid, reason }) => [pid, reason]), [[4242, "leaderless"]]);
  assert.match(result.left[0].detail, /Git for Windows may have given its process group 700 to another process, so the group was not signalled: .*run kill -- -700, then run stop again$/);
  assert.deepEqual(msys.calls.filter(([file]) => file === "KILL"), [], "nothing was signalled");
  assert.equal(readRecord(dir).processes[0].left, "leaderless");
});

test("stopAll never counts a group it cannot see as gone: a failed listing, or an old Windows record with no target", async () => {
  const dir = makeTempDir("on-device-launch-");
  writeRecord(dir, [entry({ pid: 4242, target: { kind: "msys", pid: 4242, pgid: 700 } })]);
  const broken = await stopAll(dir, { kill: () => {}, fingerprint: () => FINGERPRINT, leaderAlive: () => false, os: fakeMsys({ psFails: true }).os });
  assert.deepEqual(broken.left.map(({ reason }) => reason), ["unknown"]);
  const old = makeTempDir("on-device-launch-");
  writeRecord(old, [entry({ pid: 4243, fingerprint: null })]);
  const legacy = await stopAll(old, { kill: () => { throw errno("ESRCH"); }, fingerprint: () => null, leaderAlive: () => false, os: fakeMsys().os });
  assert.deepEqual(legacy.left.map(({ pid, reason }) => [pid, reason]), [[4243, "unknown"]], "on Windows an untargeted record's group cannot be named, so it is never gone");
});

test("stopAll leaves an entry whose group refuses the signal, and says why without a machine path", async () => {
  const dir = makeTempDir("on-device-launch-");
  writeRecord(dir, [entry()]);
  const kill = (target, signal) => { if (signal === "SIGTERM") throw errno("EPERM"); };
  const result = await stopAll(dir, { kill, fingerprint: () => FINGERPRINT, leaderAlive: () => true, os: { platform: "linux" } });
  assert.deepEqual(result.left, [{ pid: 424242, reason: "failed", detail: "could not signal its process group (EPERM): stop it yourself, then run stop again" }]);
  assert.ok(existsSync(join(dir, RECORD)), "the record stays so the user can see what was left");
});

test("stopAll stops an MSYS group whose leader is alive and confirmed, through Git for Windows' kill", async () => {
  const dir = makeTempDir("on-device-launch-");
  writeRecord(dir, [entry({ pid: 4242, target: { kind: "msys", pid: 4242, pgid: 700 } })]);
  let up = true;
  const msys = fakeMsys({ rows: () => (up ? [msysRow(700, 700, 4242)] : []) });
  const spawnSync = (file, args) => { const r = msys.os.spawnSync(file, args); if (file === "KILL") up = false; return r; };
  const result = await stopAll(dir, { kill: () => {}, fingerprint: () => FINGERPRINT, leaderAlive: () => true, os: { ...msys.os, spawnSync } });
  assert.deepEqual(result, { stopped: 1, alreadyGone: 0, mismatched: [], left: [] });
  assert.deepEqual(msys.calls.find(([file]) => file === "KILL"), ["KILL", "-TERM", "--", "-700"]);
  assert.equal(existsSync(join(dir, RECORD)), false);
});

test("the CLI's stop exits 1 and names each pid it could not stop", async () => {
  const dir = makeTempDir("on-device-launch-");
  const stranger = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore", windowsHide: true });
  try {
    writeRecord(dir, [entry({ pid: stranger.pid, fingerprint: undefined })]);
    const stop = await run(["stop", "--dir", dir]);
    assert.deepEqual([stop.status, stop.stdout],
      [1, `left ${stranger.pid}: cannot confirm it is the process the launch started, so it was not signalled: check what runs as ${stranger.pid}; once nothing the launch started runs, delete .devcycle/on-device-launch.json\n`]);
    assert.ok(alive(stranger.pid));
  } finally {
    try { process.kill(stranger.pid, "SIGKILL"); } catch { /* already gone */ }
  }
});

test("on Windows a launch whose shell exited is left for the user, with the MSYS kill to run", { skip: !WINDOWS && "Windows only: MSYS process groups" }, async () => {
  const dir = makeTempDir("on-device-launch-");
  let sleeper;
  try {
    const { pid } = startProcess({ cmd: "sleep 300 & { cat /proc/$!/winpid 2>/dev/null || echo $!; } > child.pid", dir });
    sleeper = Number(await readPidFile(join(dir, "child.pid")));
    assert.ok(await gone(pid), "the launch leader should have exited");
    const { pgid } = readRecord(dir).processes[0].target;
    const result = await stopAll(dir);
    assert.deepEqual(result.left.map(({ reason }) => reason), ["leaderless"]);
    assert.match(result.left[0].detail, new RegExp(`run kill -- -${pgid}, then run stop again$`));
    assert.ok(alive(sleeper), "a leaderless MSYS group must not be signalled");
  } finally {
    if (sleeper) try { process.kill(sleeper, "SIGKILL"); } catch { /* already gone */ }
  }
});

const session = (sub, dir, id) =>
  spawnSync(process.execPath, [SCRIPT, sub, "--dir", dir], { encoding: "utf8", env: { ...process.env, CLAUDE_CODE_SESSION_ID: id } });
const marks = (dir) => {
  const path = join(dir, ".devcycle/verify-walk");
  return existsSync(path) ? readdirSync(path).map((name) => join(path, name)) : [];
};

test("walk marks each session apart without keeping its raw id, stop keeps the marks and walk-end removes only its own", () => {
  const dir = makeTempDir("on-device-launch-");
  const marked = session("walk", dir, "raw-session-a");
  assert.equal(marked.status, 0, marked.stderr);
  assert.equal(marked.stdout.trim(), "marked this session's on-device walk");
  assert.equal(marks(dir).length, 1);
  const [own] = marks(dir);
  assert.equal(session("walk", dir, "raw-session-b").status, 0);
  assert.equal(marks(dir).length, 2, "a second session's walk must not overwrite the first mark");
  for (const path of marks(dir)) assert.ok(!`${path}${readFileSync(path, "utf8")}`.includes("raw-session"), path);
  assert.equal(session("stop", dir, "raw-session-a").stdout.trim(), "nothing to stop");
  assert.equal(marks(dir).length, 2, "stop also restarts the app mid-walk, so it must keep the marks");
  assert.equal(session("walk-end", dir, "raw-session-b").status, 0);
  assert.deepEqual(marks(dir), [own]);
  for (const sub of ["walk", "walk-end"]) {
    const unnamed = session(sub, dir, "");
    assert.equal(unnamed.status, 1, sub);
    assert.match(unnamed.stderr, /CLAUDE_CODE_SESSION_ID/);
  }
});

test("walk-end removes its session's mark and stops no process recorded in that checkout", async () => {
  const dir = makeTempDir("on-device-launch-");
  try {
    const { pid } = startProcess({ cmd: "sleep 30", dir });
    assert.equal(session("walk-end", dir, "s1").status, 0, "walk-end with no mark is not an error");
    assert.equal(session("walk", dir, "s1").status, 0);
    const ended = session("walk-end", dir, "s1");
    assert.deepEqual([ended.status, ended.stdout], [0, "removed this session's on-device walk mark\n"], ended.stderr);
    assert.deepEqual(marks(dir), []);
    assert.ok(alive(pid), "another run's launch must keep running");
    assert.deepEqual(readRecord(dir).processes.map((p) => p.pid), [pid]);
  } finally {
    await stopAll(dir);
  }
});
