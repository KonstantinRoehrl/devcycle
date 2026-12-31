#!/usr/bin/env node
// The on-device stage's launch, ready poll and teardown (references/checklist.md § Launch contract).
// Every process it starts is recorded under .devcycle/, so a later session can stop what an
// earlier one left running.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { atomicWrite } from "./atomic-write.mjs";
import { parseFlags, requireCount } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { now } from "./stamp.mjs";
import { verifyWalkMark } from "../src/core/pure/devcycle-paths.mjs";
import { hashSession } from "../src/core/run-store.mjs";
import platform from "../workflows/lib/platform.js";
import { readJson } from "../src/core/json-file.mjs";

const { isWindows, processStartTime, shCommand, signalTree, startTimeMatches, toPosixPath, treeAlive, treeTarget } = platform;

const RECORD = ".devcycle/on-device-launch.json";
const STOP_GRACE_MS = 5000;
const KILL_SETTLE_MS = 1000;
const URL_ATTEMPT_MS = 2000;
const DEFAULT_TIMEOUT_S = 60;

const recordPath = (dir) => join(dir, RECORD);

export function readRecord(dir) {
  const path = recordPath(dir);
  if (!existsSync(path)) return { processes: [] };
  const record = readJson(path);
  if (!Array.isArray(record?.processes))
    throw new Error(`${RECORD} has no processes list — check nothing it started is still running, then delete it`);
  return record;
}

// A record from before targets were recorded reads as a POSIX group off Windows. On Windows its group
// cannot be named, and stop never calls a group it cannot see gone.
const targetOf = (p, os) =>
  p.target ?? (isWindows(os) ? { kind: "msys", pid: p.pid, pgid: null } : { kind: "posix", pid: p.pid, pgid: p.pid });

export function startProcess({ cmd, dir }) {
  const record = readRecord(dir);
  const stuck = record.processes.filter((p) => p.left);
  if (stuck.length > 0)
    throw new Error(`an earlier stop could not stop ${stuck.map((p) => `pid ${p.pid}`).join(", ")}: run on-device-launch.mjs stop and follow what it says, then start again`);
  mkdirSync(join(dir, ".devcycle"), { recursive: true });
  const number = record.processes.length + 1;
  const log = `.devcycle/on-device-launch-${number}.log`;
  const exit = `.devcycle/on-device-launch-${number}.exit`;
  rmSync(join(dir, exit), { force: true });
  const fd = openSync(join(dir, log), "w");
  let child;
  try {
    // detached keeps the launch alive after this CLI exits, which on Windows an attached child would not
    // (Node puts it in a kill-on-close job), and makes the outer shell a process-group leader off
    // Windows, so stopAll's group signal also reaches whatever the launch command forks (a dev server
    // under npm, say). The outer shell runs the command in an inner shell and writes its exit status
    // to the exit file: waitReady needs that to tell a crash from a launcher that exited 0 after
    // handing the app to something else.
    const sh = shCommand('sh -c "$0"; echo $? > "$1"');
    child = spawn(sh.file, [...sh.args, cmd, toPosixPath(join(dir, exit))], {
      cwd: dir,
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
  } finally {
    closeSync(fd);
  }
  // A spawn that fails emits "error" on a later tick; the missing pid below is what reports it.
  child.once("error", () => {});
  if (!child.pid) throw new Error(`could not start sh -c ${JSON.stringify(cmd)}`);
  child.unref();
  let target;
  try {
    target = treeTarget(child, { viaMsysSh: true });
  } catch (err) {
    try { child.kill("SIGKILL"); } catch { /* already gone */ }
    throw err;
  }
  record.processes.push({ pid: child.pid, cmd, log, exit, startedAt: now(), fingerprint: processStartTime(child.pid), target });
  atomicWrite(recordPath(dir), JSON.stringify(record, null, 2) + "\n");
  return { pid: child.pid, log };
}

const logText = (dir, { log }) => {
  const path = join(dir, log);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

const lastLogLines = (dir, processes, count = 5) =>
  processes.flatMap((p) => logText(dir, p).split("\n").filter((l) => l.trim())).slice(-count).join(" | ") ||
  "no log output";

async function urlAnswers(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(URL_ATTEMPT_MS) });
    await res.body?.cancel();
    return `${url} answered ${res.status}`;
  } catch {
    return null;
  }
}

function logMatches(dir, processes, pattern) {
  const hit = processes.find((p) => pattern.test(logText(dir, p)));
  return hit ? `${hit.log} matched /${pattern.source}/` : null;
}

const sendSignal = (pid, signal) => process.kill(pid, signal);

// A target that answers with anything but ESRCH is still there: EPERM is what macOS returns for a
// moment while a group dies.
function probe(target, kill) {
  try {
    kill(target, 0);
    return true;
  } catch (err) {
    return err.code !== "ESRCH";
  }
}

// The launch's exit status, or null when it left none: the leader was killed before it could write
// one, or the record predates exit files.
function exitStatus(dir, { exit }) {
  const path = exit && join(dir, exit);
  return path && existsSync(path) ? Number(readFileSync(path, "utf8").trim()) : null;
}

// A launch that ended with a failure, or with no status at all. One that exited 0 may have handed
// the app to another process, so only waiting tells whether it came up.
// A group it cannot see is not a crash, so the poll waits for its timeout.
const crashed = (dir, p) => treeAlive(targetOf(p, {}), {}) === false && exitStatus(dir, p) !== 0;

export async function waitReady({ dir, url, logMatch, timeoutMs = DEFAULT_TIMEOUT_S * 1000, intervalMs = 500 }) {
  if (!url === !logMatch) throw new Error("pass exactly one of url and logMatch");
  const pattern = logMatch ? new RegExp(logMatch) : null;
  const started = Date.now();
  for (;;) {
    const { processes } = readRecord(dir);
    // A crashed launch fails fast, and an answer then comes from something the launch did not start.
    if (processes.length > 0 && processes.every((p) => crashed(dir, p)))
      return { ready: false, waitedMs: Date.now() - started, detail: `the launched process exited — ${lastLogLines(dir, processes)}` };
    const detail = url ? await urlAnswers(url) : logMatches(dir, processes, pattern);
    const waitedMs = Date.now() - started;
    if (detail) return { ready: true, waitedMs, detail };
    if (waitedMs >= timeoutMs) return { ready: false, waitedMs, detail: lastLogLines(dir, processes) };
    await sleep(intervalMs);
  }
}

function classify(p, { fingerprint, leaderAlive, layer }) {
  const target = targetOf(p, layer);
  let mismatched = false;
  if (leaderAlive(p.pid)) {
    const current = fingerprint(p.pid);
    const recorded = p.fingerprint ?? null;
    if (startTimeMatches(current, recorded, { whenUnknown: false })) return { action: "signal", target };
    if (current === null || recorded === null) return { action: "leave", reason: "unconfirmed" };
    // The pid now belongs to another process, so the launch's leader is gone. POSIX never reuses a
    // pid while its group has a member, so that group is gone too.
    mismatched = true;
    if (target.kind === "posix") return { action: "drop", mismatched };
  }
  const alive = treeAlive(target, layer);
  if (alive === false) return { action: "drop", mismatched };
  if (alive === null) return { action: "leave", reason: "unknown" };
  // The kernel keeps a live group's pgid reserved, so a POSIX group's remnants (a server the launch
  // backgrounded) are still the launch's. Cygwin's create_cygwin_pid checks only live pids, so an MSYS
  // group whose leader is gone may hold someone else's processes: the user decides.
  return target.kind === "posix" ? { action: "signal", target } : { action: "leave", reason: "leaderless", pgid: target.pgid };
}

const leftDetail = (p, { reason, pgid, err }) => ({
  unconfirmed: `cannot confirm it is the process the launch started, so it was not signalled: check what runs as ${p.pid}; once nothing the launch started runs, delete ${RECORD}`,
  unknown: "cannot tell whether what it started still runs, so it stays recorded: stop anything it started yourself, then run stop again",
  leaderless: `its shell has exited, and Git for Windows may have given its process group ${pgid} to another process, so the group was not signalled: if ps -l in Git Bash still shows the launch's processes in group ${pgid}, run kill -- -${pgid}, then run stop again`,
  failed: `could not signal its process group (${err?.code ?? "the kill failed"}): stop it yourself, then run stop again`,
  survived: "its process group still runs after SIGKILL: stop it yourself, then run stop again",
})[reason];

// kill, fingerprint, leaderAlive and os are injectable so a test can stage a dying group, a reused pid and
// either platform's tools. An entry stop cannot end stays in the record marked left, and none of those is
// signalled unless the launch's own process is confirmed.
export async function stopAll(dir, { kill = sendSignal, fingerprint = (pid) => processStartTime(pid), leaderAlive = (pid) => probe(pid, kill), os = {} } = {}) {
  const layer = { ...os, kill };
  const record = readRecord(dir);
  const result = { stopped: 0, alreadyGone: 0, mismatched: [], left: [] };
  const kept = [];
  const leave = (p, why) => {
    kept.push({ ...p, left: why.reason });
    result.left.push({ pid: p.pid, reason: why.reason, detail: leftDetail(p, why) });
  };
  const toSignal = [];
  for (const p of record.processes) {
    const c = classify(p, { fingerprint, leaderAlive, layer });
    if (c.action === "leave") leave(p, c);
    else if (c.action === "signal") toSignal.push({ p, target: c.target });
    else {
      result.alreadyGone++;
      if (c.mismatched) result.mismatched.push(p.pid);
    }
  }
  const sent = [];
  for (const s of toSignal) {
    try {
      if (signalTree(s.target, "SIGTERM", layer) === "gone") result.alreadyGone++;
      else sent.push(s);
    } catch (err) {
      leave(s.p, { reason: "failed", err });
    }
  }
  const running = (s) => treeAlive(s.target, layer) !== false;
  for (const deadline = Date.now() + STOP_GRACE_MS; sent.some((s) => treeAlive(s.target, layer) === true) && Date.now() < deadline; ) await sleep(100);
  // Each group was seen led by the launch's own confirmed process moments ago, in this call, so even an
  // MSYS group whose leader died of the SIGTERM is still the launch's: its pgid could only be reused
  // after Cygwin's pid counter wraps.
  const stubborn = sent.filter(running);
  for (const s of stubborn) {
    try { signalTree(s.target, "SIGKILL", layer); } catch { /* judged below */ }
  }
  for (const deadline = Date.now() + KILL_SETTLE_MS; stubborn.some(running) && Date.now() < deadline; ) await sleep(100);
  for (const s of sent) {
    if (running(s)) leave(s.p, { reason: "survived" });
    else result.stopped++;
  }
  for (const { pid, exit } of record.processes) {
    if (exit && !kept.some((k) => k.pid === pid)) rmSync(join(dir, exit), { force: true });
  }
  if (kept.length) atomicWrite(recordPath(dir), JSON.stringify({ ...record, processes: kept }, null, 2) + "\n");
  else rmSync(recordPath(dir), { force: true });
  return result;
}

async function stopReport(dir) {
  const { stopped, mismatched, left } = await stopAll(dir);
  const lines = [];
  if (stopped > 0) lines.push(`stopped ${stopped} process(es)`);
  else if (left.length === 0) lines.push("nothing to stop");
  for (const pid of mismatched) lines.push(`left ${pid} alone: it is not the process the launch started`);
  for (const { pid, detail } of left) lines.push(`left ${pid}: ${detail}`);
  return { code: left.length ? 1 : 0, out: lines.join("\n") };
}

const USAGE =
  "usage: on-device-launch.mjs start --cmd '<command>' [--dir <repo root>] | " +
  "ready (--url <url> | --log-match <regex>) [--timeout <seconds>] [--dir <repo root>] | stop [--dir <repo root>] | " +
  "walk [--dir <repo root>] | walk-end [--dir <repo root>]";
const FLAGS = {
  start: { "--cmd": "value", "--dir": "value" },
  ready: { "--url": "value", "--log-match": "value", "--timeout": "value", "--dir": "value" },
  stop: { "--dir": "value" },
  walk: { "--dir": "value" },
  "walk-end": { "--dir": "value" },
};

// A standalone verify walk's mark, which hooks/lib/verify-walk.mjs reads for the browser guard. One
// file per session: a session's walk neither overwrites nor removes another's.
const walkMark = (dir, sessionId) => join(dir, ".devcycle", verifyWalkMark(hashSession(sessionId)));

function markWalk(dir, sessionId) {
  const path = walkMark(dir, sessionId);
  mkdirSync(dirname(path), { recursive: true });
  atomicWrite(path, JSON.stringify({ startedAt: now() }) + "\n");
}

const clearWalk = (dir, sessionId) => rmSync(walkMark(dir, sessionId), { force: true });

async function main(argv) {
  const [sub, ...rest] = argv;
  if (!Object.hasOwn(FLAGS, sub)) throw new Error(`unknown subcommand ${JSON.stringify(sub ?? "")}`);
  const { flags } = parseFlags(rest, FLAGS[sub], { requireValues: "nonEmpty" });
  const dir = resolve(flags["--dir"] ?? process.cwd());
  if (sub === "start") {
    if (!flags["--cmd"]) throw new Error("start needs --cmd '<the checklist's Launch: command>'");
    const { pid, log } = startProcess({ cmd: flags["--cmd"], dir });
    return { out: `started ${pid} (log: ${log})` };
  }
  if (sub === "ready") {
    const url = flags["--url"];
    const logMatch = flags["--log-match"];
    if (!url === !logMatch) throw new Error("ready needs exactly one of --url and --log-match (the checklist's Ready: check)");
    const seconds = requireCount(flags, "--timeout", { noun: "a whole number of seconds" }) ?? DEFAULT_TIMEOUT_S;
    const r = await waitReady({ dir, url, logMatch, timeoutMs: seconds * 1000 });
    const waited = Math.round(r.waitedMs / 1000);
    if (r.ready) return { out: `ready (${r.detail}, ${waited}s)` };
    return { code: 1, err: `on-device-launch: not ready after ${waited}s — ${r.detail}; start the app yourself or fix Launch:` };
  }
  if (sub === "walk" || sub === "walk-end") {
    const sessionId = process.env.CLAUDE_CODE_SESSION_ID;
    if (!sessionId) throw new Error(`${sub} needs CLAUDE_CODE_SESSION_ID, which Claude Code sets for the commands a session runs`);
    if (sub === "walk") {
      markWalk(dir, sessionId);
      return { out: "marked this session's on-device walk" };
    }
    clearWalk(dir, sessionId);
    return { out: "removed this session's on-device walk mark" };
  }
  return stopReport(dir);
}

if (isMain(import.meta.url, process.argv[1])) {
  main(process.argv.slice(2)).then(
    ({ code = 0, out, err }) => {
      if (out) console.log(out);
      if (err) console.error(err);
      process.exitCode = code;
    },
    (e) => {
      console.error(`on-device-launch: ${e.message}`);
      console.error(`on-device-launch: ${USAGE}`);
      process.exitCode = 1;
    }
  );
}
