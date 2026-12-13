#!/usr/bin/env node
// What a session watching an unattended driver reads: one status report, a stream of the log lines
// worth relaying, or a wait for the run's end. What a run's state means is classifyDrive's alone
// (scripts/drive-result.mjs); this file only reads the log beside it.
import { existsSync, readFileSync } from "node:fs";
import { constants } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseFlags, requireCount, requireValue } from "./cli-flags.mjs";
import { advisorUseOfRun, CONSULTATION_LINE } from "./advisor-use.mjs";
import { fileSize, readFrom } from "./byte-tail.mjs";
import { cappedTasks, classifyDrive, LOG_REL, readDriveResult } from "./drive-result.mjs";
import { PROGRESS_REL, WAIT_KIND } from "./drive-progress.mjs";
import { CACHE_LIFETIME_MS, cacheWindow, registerWatcher, sessionTranscript, unregisterWatcher } from "./drive-watcher.mjs";
import { isMain } from "./is-main.mjs";
import { field } from "./md-field.mjs";
import { runRows } from "./run-record.mjs";
import { GATE_EVENT, GATE_RED_OPENING, isRejection, rejectedRound } from "./task-ledger.mjs";

export const LOG_TAIL_LINES = 40;
export const WATCH_LEVELS = ["end", "wave", "all"];
// Ample for LOG_TAIL_LINES driver lines; a longer run of raw stderr is cut rather than read whole.
const TAIL_BYTES = 64 * 1024;
const DRIVER_PREFIX = /^\[drive [^\]]*\] /;
const ERROR_PREFIX = "drive-execution: ";
const LEDGER_LINE = /^session \d+ · \d+ tool calls · task=(\S+) event=(\S+)(?: round=(\d+))? outcome=(.*)$/;
const REPORTED_EVENTS = new Set(["committed", "review-verdict", "user-decision", GATE_EVENT]);
// An unkeyed line carries no round=, so its review round is its `round N` outcome.
const REVIEW_ROUND = /^round (\d+)$/;
const USAGE =
  "drive-watch: usage: drive-watch.mjs (--status | --follow [--since <bytes>] [--level <end|wave|all>] | --wait) --state <path>";

// Room for one 30 s poll, the session's turn to take the keep-alive, and clock skew.
export const KEEPALIVE_MARGIN_MS = 180_000;

const rootOf = (statePath) => dirname(dirname(resolve(statePath)));
const logOf = (statePath) => join(rootOf(statePath), LOG_REL);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function driverMessage(rawLine) {
  const prefix = rawLine.match(DRIVER_PREFIX);
  return prefix ? rawLine.slice(prefix[0].length) : null;
}

const isMilestone = (message) => /^session \d+ starts — /.test(message) || /^wave \d+ of \d+ complete$/.test(message) ||
  message.startsWith("wait: ") || message.startsWith("stopped for you — ");

// `end` relays only the driver's own errors (follow adds the end line), `wave` adds the run's
// milestones, and `all` adds each task's outcomes and each advisor consultation.
export function reportedLine(rawLine, level = "all") {
  if (rawLine.startsWith(ERROR_PREFIX)) return rawLine;
  const message = level === "end" ? null : driverMessage(rawLine);
  if (message === null) return null;
  if (isMilestone(message)) return message;
  if (level === "all" && CONSULTATION_LINE.test(message)) return message;
  const entry = level === "all" && message.match(LEDGER_LINE);
  return entry && (REPORTED_EVENTS.has(entry[2]) || entry[4].startsWith("rejected (intake bounce)")) ? message : null;
}

// One follow's memory: a repeated `wait:` line is printed once, and at `all` a review round's
// rejection is printed once, save a red green gate, which is always news; a task's accepted verdict
// is held and its commit line says how many review rounds this follow saw. A follow that joined
// after the task's round 1 cannot count them, so its commit line carries no count.
export function createRelay(level = "all") {
  if (!WATCH_LEVELS.includes(level))
    throw new Error(`unknown watch level ${JSON.stringify(level)}: expected one of ${WATCH_LEVELS.join(", ")}`);
  let lastWait = null;
  const rounds = new Map();
  const rejected = new Set();
  const batched = (message) => {
    const entry = message.match(LEDGER_LINE);
    if (!entry) return message;
    const [, task, event, round, outcome] = entry;
    if (event === "review-verdict" && outcome.startsWith("accepted")) return null;
    const rejection = event === "review-verdict" && isRejection(outcome) ? rejectedRound(task, round) : null;
    if (rejected.has(rejection) && !outcome.startsWith(GATE_RED_OPENING)) return null;
    if (rejection) rejected.add(rejection);
    if (event !== "committed") return message;
    const seen = rounds.get(task);
    rounds.delete(task);
    if (!seen?.fromFirst) return `task ${task} committed`;
    return `task ${task} committed (${seen.highest} review round${seen.highest === 1 ? "" : "s"})`;
  };
  const countRound = (rawLine) => {
    const entry = driverMessage(rawLine)?.match(LEDGER_LINE);
    const round = entry?.[2] === "review-round" && Number(entry[3] ?? entry[4].match(REVIEW_ROUND)?.[1]);
    if (!round) return;
    const seen = rounds.get(entry[1]) ?? { fromFirst: false, highest: 0 };
    rounds.set(entry[1], { fromFirst: seen.fromFirst || round === 1, highest: Math.max(seen.highest, round) });
  };
  return {
    push(rawLine) {
      if (level === "all") countRound(rawLine);
      const message = reportedLine(rawLine, level);
      if (message === null) return null;
      if (message.startsWith("wait: ")) {
        if (message === lastWait) return null;
        lastWait = message;
      }
      return level === "all" ? batched(message) : message;
    },
  };
}

function logTail(path) {
  const start = Math.max(fileSize(path) - TAIL_BYTES, 0);
  const lines = readFrom(path, start).toString("utf8").split("\n");
  // A read that starts mid-file starts mid-line, and the text after the last newline is "".
  if (start > 0) lines.shift();
  if (lines.at(-1) === "") lines.pop();
  return lines.slice(-LOG_TAIL_LINES);
}

const withTail = (run, statePath) => ({ ...run, logTail: logTail(logOf(statePath)), capped: cappedTasks(statePath) });

// The running driver's total from the progress file, which counts the running session too; otherwise
// the finished sessions of the run the state file names. Absent when no session of it passed an advisor.
function advisorOf(statePath, running) {
  const progress = running ? readProgress(statePath) : null;
  // An earlier driver's file stays until the new one's first write. Only the running driver's file
  // carries the start stamp that its result file holds.
  let total = progress?.startedAt && progress.startedAt === readDriveResult(rootOf(statePath))?.startedAt ? progress.advisor : null;
  if (!total) {
    total = advisorUseOfRun(runRows(rootOf(statePath), field(readFileSync(statePath, "utf8"), "run")));
    if (!total.passed) return {};
  }
  const { calls, costUsd, unmeasured, countUnknown } = total;
  return { advisor: { calls, costUsd, unmeasured, countUnknown } };
}

export function statusReport({ statePath }) {
  const run = classifyDrive({ statePath });
  return { ...withTail(run, statePath), ...advisorOf(statePath, run.running) };
}

export async function follow({ statePath, since = null, pollMs = 2000, level = "all", write = (s) => process.stdout.write(s) }) {
  const path = logOf(statePath);
  const relay = createRelay(level);
  let offset = since ?? fileSize(path);
  const drain = () => {
    if (fileSize(path) < offset) offset = 0;
    const bytes = readFrom(path, offset);
    let start = 0;
    for (let nl = bytes.indexOf(0x0a); nl !== -1; nl = bytes.indexOf(0x0a, start)) {
      const message = relay.push(bytes.toString("utf8", start, nl));
      start = nl + 1;
      if (message !== null) write(`${message} @${offset + start}\n`);
    }
    // A partial last line stays unread until its newline arrives.
    offset += start;
  };
  for (;;) {
    // Judged before the read: the driver writes its last line before it releases the lock.
    const run = classifyDrive({ statePath });
    drain();
    if (!run.running) {
      write(`drive ended: ${run.outcome ?? "none"} — ${run.reason ?? "none"} → next: ${run.next}\n`);
      return;
    }
    await sleep(pollMs);
  }
}

export function progressLine(progress) {
  if (!(progress?.total > 0)) return "running";
  const tasks = `${progress.committed}/${progress.total} tasks committed`;
  return progress.currentWave === null ? tasks : `wave ${progress.currentWave}, ${tasks}`;
}

function readProgress(statePath) {
  try {
    return JSON.parse(readFileSync(join(rootOf(statePath), PROGRESS_REL), "utf8"));
  } catch {
    return null;
  }
}

// The session's 1-hour prompt cache is kept warm only while it still holds: a 5-minute cache is too short to
// outlast a poll, an expired one would pay the full write, and a usage-limit wait shares the session's limit.
export function keepAliveDue({ statePath, sessionId, env = process.env, nowMs = Date.now() }) {
  const window = cacheWindow(sessionTranscript(sessionId, env));
  if (window?.lifetimeMs !== CACHE_LIFETIME_MS.oneHour) return null;
  const expiry = window.anchorMs + window.lifetimeMs;
  if (nowMs >= expiry || nowMs < expiry - KEEPALIVE_MARGIN_MS) return null;
  const progress = readProgress(statePath);
  if (progress?.state === "waiting" && progress.waitKind === WAIT_KIND.usageLimit) return null;
  return { deadline: new Date(expiry).toISOString(), progress: progressLine(progress) };
}

// The end is judged first on every poll, so a run that ended returns its end result even when a keep-alive is due.
async function pollForEnd(statePath, pollMs, keepAlive = () => null) {
  for (;;) {
    const run = classifyDrive({ statePath });
    if (!run.running) return withTail(run, statePath);
    const due = keepAlive();
    if (due) return { keepalive: true, running: true, progress: due.progress, deadline: due.deadline };
    await sleep(pollMs);
  }
}

const WAIT_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

// The registration only feeds the band's display, so a write that cannot land never costs the run's result.
const bestEffort = (action) => {
  try {
    action();
  } catch {
    // the band shows no watcher; the wait is unaffected
  }
};

// The waiting session is the driver session the band shows.
export async function waitForEnd({ statePath, pollMs = 30_000, env = process.env, now = Date.now }) {
  const sessionId = env.CLAUDE_CODE_SESSION_ID;
  if (!sessionId) return pollForEnd(statePath, pollMs);
  const handlers = WAIT_SIGNALS.map((signal) => {
    const handler = () => {
      bestEffort(() => unregisterWatcher({ statePath }));
      process.exit(128 + constants.signals[signal]);
    };
    process.once(signal, handler);
    return [signal, handler];
  });
  bestEffort(() => registerWatcher({ statePath, sessionId }));
  const keepAlive = () => {
    try {
      return keepAliveDue({ statePath, sessionId, env, nowMs: now() });
    } catch {
      return null;
    }
  };
  try {
    return await pollForEnd(statePath, pollMs, keepAlive);
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler);
    bestEffort(() => unregisterWatcher({ statePath }));
  }
}

const KNOWN_FLAGS = {
  "--status": "none", "--follow": "none", "--wait": "none", "--since": "value", "--level": "value", "--state": "value",
};
const MODES = ["--status", "--follow", "--wait"];

function parseArgs(argv) {
  const { flags } = parseFlags(argv, KNOWN_FLAGS);
  const modes = MODES.filter((m) => m in flags);
  if (modes.length !== 1) throw new Error("exactly one of --status, --follow or --wait is required");
  const statePath = requireValue(flags, "--state");
  if (!statePath) throw new Error("--state <path to .devcycle/state.md> is required");
  if (!existsSync(statePath)) throw new Error(`no state file at ${statePath}`);
  const since = requireCount(flags, "--since", { min: 0, noun: "a byte offset" });
  if (since !== undefined && modes[0] !== "--follow") throw new Error("--since applies to --follow only");
  const level = requireValue(flags, "--level", `one of ${WATCH_LEVELS.join(" | ")}`);
  if (level !== undefined && modes[0] !== "--follow") throw new Error("--level applies to --follow only");
  if (level !== undefined && !WATCH_LEVELS.includes(level))
    throw new Error(`--level requires one of ${WATCH_LEVELS.join(" | ")}, got ${JSON.stringify(level)}`);
  return { mode: modes[0], statePath, since: since ?? null, level: level ?? "all" };
}

async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(`drive-watch: ${err.message}`);
    console.error(USAGE);
    return 2;
  }
  const { mode, statePath, since, level } = args;
  const pollMs = Number(process.env.DEVCYCLE_DRIVE_POLL_MS) || undefined;
  if (mode === "--follow") await follow({ statePath, since, pollMs, level });
  else console.log(JSON.stringify(mode === "--wait" ? await waitForEnd({ statePath, pollMs }) : statusReport({ statePath })));
  return 0;
}

if (isMain(import.meta.url, process.argv[1]))
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
