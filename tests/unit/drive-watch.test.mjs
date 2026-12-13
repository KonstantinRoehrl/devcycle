import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DRIVE_LOCK_REL } from "../../scripts/drive-lock.mjs";
import { RESULT_REL } from "../../scripts/drive-result.mjs";
import { WATCHER_FILE } from "../../scripts/drive-watcher.mjs";
import { processStartTime } from "../../scripts/file-lock.mjs";
import { createRelay, follow, LOG_TAIL_LINES, progressLine, reportedLine, statusReport, waitForEnd, WATCH_LEVELS } from "../../scripts/drive-watch.mjs";
import { gitToplevel, repoSlug } from "../../scripts/run-record.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { makeRepo, slowTier, writeInto } from "./helpers.mjs";

const WATCH = fileURLToPath(new URL("../../scripts/drive-watch.mjs", import.meta.url));
const DRIVER = fileURLToPath(new URL("../../scripts/drive-execution.mjs", import.meta.url));
const STAMP = "[drive 2026-10-13T00:00:00Z] ";
const RESULT = { code: 0, outcome: "complete", reason: null, task: null, detail: "", startedAt: "2026-10-13T00:00:00Z",
  endedAt: "2026-10-13T01:00:00Z", progressed: true, noProgressEnds: 0 };

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const bytes = (text) => Buffer.byteLength(text);

function makeCycle(stage = "execution") {
  const root = makeRepo();
  const statePath = writeInto(root, ".devcycle/state.md", `# devcycle state\n- stage: ${stage}\n- run: 0123456789abcdef\n`);
  const logPath = writeInto(root, ".devcycle/drive.log", "");
  return { root, statePath, logPath };
}

const setStage = (c, stage) => writeFileSync(c.statePath, `# devcycle state\n- stage: ${stage}\n- run: 0123456789abcdef\n`);
const writeLock = (root, fields) =>
  writeInto(root, DRIVE_LOCK_REL, JSON.stringify({ hostname: hostname(), state: ".devcycle/state.md", log: ".devcycle/drive.log", ...fields }));
const liveLock = (root) => writeLock(root, { pid: process.pid, startTime: processStartTime(process.pid) });
const releaseLock = (root) => rmSync(join(root, DRIVE_LOCK_REL), { force: true });
const writeResult = (root, fields = {}) => writeInto(root, RESULT_REL, JSON.stringify({ ...RESULT, ...fields }));

function deadPid() {
  const r = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  return Number(r.stdout);
}

async function waitFor(predicate, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for drive-watch");
    await pause(20);
  }
}

test("reportedLine reports session starts, task outcomes, wave ends, waits, stops and driver errors, and nothing else", slowTier(), () => {
  const reported = [
    "session 1 starts — wave 1, model claude-sonnet-5-5",
    "session 1 · 12 tool calls · task=1 event=committed outcome=ok",
    "session 1 · 14 tool calls · task=2 event=review-verdict outcome=approved",
    "session 2 · 3 tool calls · task=drive event=user-decision outcome=keep going",
    "session 2 · 5 tool calls · task=3 event=intake outcome=rejected (intake bounce)",
    "session 2 · 9 tool calls · task=1 event=gate outcome=held (environmental: red on base, exit 1)",
    "wave 1 of 3 complete",
    "wait: usage limit until its reset — resuming at 2026-10-13T05:01:00.000Z",
    "wait: transient failure (api-error), attempt 2 — resuming at 2026-10-13T05:03:00.000Z",
    "wait: silent session — resuming at 2026-10-13T05:05:00.000Z",
    "stopped for you — needs-user: which branch?",
  ];
  for (const message of reported) assert.equal(reportedLine(STAMP + message), message);
  const raw = "drive-execution: the plan docs/plan.md cannot be read";
  assert.equal(reportedLine(raw), raw);
  const quiet = [
    "session 1 · 2 tool calls · task=1 event=dispatched outcome=ok",
    "session 1 · 4 tool calls · task=1 event=review-round outcome=1",
    "session 1 · 6 tool calls · task=1 event=report-received outcome=ok",
    "session 1 ended — handoff; ledger +2, commits +1, $0.25",
    "execution is complete — the branch is ready for branch review",
  ];
  for (const message of quiet) assert.equal(reportedLine(STAMP + message), null, message);
  assert.equal(reportedLine("node:internal/process: some raw stderr"), null);
  assert.equal(reportedLine(""), null);
});

test("reportedLine relays by level: end only the driver's errors, wave the run's milestones, all each task's outcomes too", slowTier(), () => {
  const error = "drive-execution: the plan docs/plan.md cannot be read";
  const milestones = [
    "session 2 starts — wave 1, model claude-sonnet-5-5, effort high",
    "wave 1 of 3 complete",
    "wait: silent session — resuming at 2026-10-13T05:05:00.000Z",
    "stopped for you — needs-user: which branch?",
  ];
  const outcomes = [
    "session 1 · 12 tool calls · task=1 event=committed outcome=green gate passed",
    "session 1 · 14 tool calls · task=2 event=review-verdict outcome=rejected",
    "session 2 · 3 tool calls · task=drive event=user-decision outcome=keep going",
    "session 2 · 5 tool calls · task=3 event=report-received outcome=rejected (intake bounce)",
  ];
  assert.deepEqual(WATCH_LEVELS, ["end", "wave", "all"]);
  for (const level of WATCH_LEVELS) assert.equal(reportedLine(error, level), error, level);
  for (const message of [...milestones, ...outcomes]) assert.equal(reportedLine(STAMP + message, "end"), null, message);
  for (const message of milestones) assert.equal(reportedLine(STAMP + message, "wave"), message);
  for (const message of outcomes) assert.equal(reportedLine(STAMP + message, "wave"), null, message);
  for (const message of [...milestones, ...outcomes]) assert.equal(reportedLine(STAMP + message, "all"), message);
});

test("createRelay at all folds a task's accepted verdict into its commit line, counting the review rounds it saw", slowTier(), () => {
  const relay = createRelay("all");
  const lines = [
    "session 1 · 4 tool calls · task=1 event=review-round outcome=round 1",
    "session 1 · 6 tool calls · task=1 event=review-verdict outcome=rejected",
    "session 1 · 8 tool calls · task=1 event=review-round outcome=round 2",
    "session 1 · 9 tool calls · task=1 event=review-verdict outcome=accepted",
    "session 1 · 9 tool calls · task=2 event=review-round outcome=round 1",
    "session 1 · 10 tool calls · task=2 event=review-verdict outcome=accepted",
    "session 1 · 11 tool calls · task=2 event=committed outcome=green gate passed",
    "session 1 · 12 tool calls · task=1 event=committed outcome=green gate passed",
    "session 2 · 2 tool calls · task=3 event=review-round outcome=round 2",
    "session 2 · 3 tool calls · task=3 event=review-verdict outcome=accepted",
    "session 2 · 4 tool calls · task=3 event=committed outcome=green gate passed",
    "session 2 · 5 tool calls · task=4 event=report-received outcome=rejected (intake bounce)",
    "session 2 · 6 tool calls · task=drive event=user-decision outcome=keep going",
  ];
  assert.deepEqual(lines.map((message) => relay.push(STAMP + message)), [
    null,
    "session 1 · 6 tool calls · task=1 event=review-verdict outcome=rejected",
    null,
    null,
    null,
    null,
    "task 2 committed (1 review round)",
    "task 1 committed (2 review rounds)",
    null,
    null,
    "task 3 committed",
    "session 2 · 5 tool calls · task=4 event=report-received outcome=rejected (intake bounce)",
    "session 2 · 6 tool calls · task=drive event=user-decision outcome=keep going",
  ]);
  for (const level of ["end", "wave"]) {
    const filtered = createRelay(level);
    assert.deepEqual(lines.map((message) => filtered.push(STAMP + message)), lines.map(() => null), level);
  }
  assert.throws(() => createRelay("loud"), /unknown watch level "loud": expected one of end, wave, all/);
});

test("createRelay counts review rounds from a keyed line's round=, whatever its outcome says", slowTier(), () => {
  const relay = createRelay("all");
  const lines = [
    "session 1 · 4 tool calls · task=1 event=review-round round=1 outcome=model fast (auto: lines=40, files=2)",
    "session 1 · 6 tool calls · task=1 event=review-verdict round=1 outcome=rejected",
    "session 1 · 8 tool calls · task=1 event=review-round round=2 outcome=model session (auto: escalated on lines=401)",
    "session 1 · 9 tool calls · task=1 event=review-verdict round=2 outcome=accepted",
    "session 1 · 11 tool calls · task=1 event=committed round=2 outcome=green gate passed",
    "session 1 · 12 tool calls · task=2 event=review-round outcome=round 1",
    "session 1 · 13 tool calls · task=2 event=committed outcome=green gate passed",
  ];
  assert.deepEqual(lines.map((message) => relay.push(STAMP + message)), [
    null,
    "session 1 · 6 tool calls · task=1 event=review-verdict round=1 outcome=rejected",
    null,
    null,
    "task 1 committed (2 review rounds)",
    null,
    "task 2 committed (1 review round)",
  ]);
  const bounce = "session 1 · 6 tool calls · task=3 event=report-received round=0 outcome=rejected (intake bounce)";
  assert.equal(reportedLine(STAMP + bounce), bounce);
});

test("createRelay prints one findings rejection per task's review round, every red green gate and every findings file with no verdict", slowTier(), () => {
  const relay = createRelay("all");
  const verdict = (task, round, outcome) => `session 1 · 6 tool calls · task=${task} event=review-verdict round=${round} outcome=${outcome}`;
  const cases = [
    [verdict(1, 1, "rejected (missing findings file)"), true],
    [verdict(1, 1, "rejected (blocking 1)"), true],
    [verdict(1, 1, "rejected (blocking 2)"), false],
    [verdict(1, 1, "rejected (green gate: exit 1)"), true],
    [verdict(1, 1, "rejected (blocking 2)"), false],
    [verdict(2, 1, "rejected (blocking 1)"), true],
    [verdict(1, 2, "rejected (green gate: exit 1)"), true],
    [verdict(1, 2, "rejected (blocking 1)"), false],
    [verdict(3, 0, "rejected (green gate: exit 1)"), true],
    [verdict(3, 0, "rejected (green gate: exit 1)"), true],
  ];
  assert.deepEqual(cases.map(([message]) => relay.push(STAMP + message)), cases.map(([message, printed]) => (printed ? message : null)));
});

test("createRelay prints a wait: line only when it differs from the last one it printed", slowTier(), () => {
  const usage = "wait: usage limit until its reset — resuming at 2026-10-13T05:01:00.000Z";
  const transient = "wait: transient failure (api-error), attempt 2 — resuming at 2026-10-13T05:03:00.000Z";
  const start = "session 3 starts — wave 2, model m";
  for (const level of ["wave", "all"]) {
    const relay = createRelay(level);
    const printed = [usage, usage, start, usage, transient, usage].map((message) => relay.push(STAMP + message));
    assert.deepEqual(printed, [usage, null, start, null, transient, usage], level);
  }
  assert.equal(createRelay("end").push(STAMP + usage), null);
});

test("statusReport is the classifier's verdict plus the log's last LOG_TAIL_LINES lines", () => {
  const c = makeCycle("branch-review");
  writeResult(c.root);
  const lines = Array.from({ length: LOG_TAIL_LINES + 5 }, (_, i) => `${STAMP}line ${i}`);
  writeFileSync(c.logPath, lines.join("\n") + "\n");
  const report = statusReport({ statePath: c.statePath });
  assert.equal(report.running, false);
  assert.equal(report.outcome, "complete");
  assert.equal(report.next, "branch-review");
  assert.deepEqual(report.logTail, lines.slice(-LOG_TAIL_LINES));
  rmSync(c.logPath);
  assert.deepEqual(statusReport({ statePath: c.statePath }).logTail, [], "a missing log is an empty tail, not an error");
});

test("follow writes each reported line with the byte offset it ends at, holds back a partial line, and ends with the verdict", async () => {
  const c = makeCycle();
  const before = `${STAMP}session 0 starts — wave 1, model m\n`;
  writeFileSync(c.logPath, before);
  liveLock(c.root);
  const out = [];
  const following = follow({ statePath: c.statePath, pollMs: 20, write: (s) => out.push(s) });
  const lines = [
    `${STAMP}session 1 starts — wave 1, model claude-sonnet-5-5\n`,
    `${STAMP}session 1 · 2 tool calls · task=1 event=dispatched outcome=ok\n`,
    `${STAMP}session 1 · 9 tool calls · task=1 event=committed outcome=ok\n`,
  ];
  for (const l of lines) {
    appendFileSync(c.logPath, l);
    await pause(40);
  }
  appendFileSync(c.logPath, `${STAMP}wave 1 of 2 com`);
  await pause(80);
  assert.ok(!out.some((s) => s.startsWith("wave 1")), "a line was reported before its newline arrived");
  appendFileSync(c.logPath, "plete\n");
  await pause(40);
  setStage(c, "branch-review");
  writeResult(c.root);
  releaseLock(c.root);
  await following;
  const ends = [];
  let offset = bytes(before);
  for (const l of [...lines, `${STAMP}wave 1 of 2 complete\n`]) ends.push((offset += bytes(l)));
  assert.deepEqual(out, [
    `session 1 starts — wave 1, model claude-sonnet-5-5 @${ends[0]}\n`,
    `task 1 committed @${ends[2]}\n`,
    `wave 1 of 2 complete @${ends[3]}\n`,
    "drive ended: complete — none → next: branch-review\n",
  ]);
});

test("follow --since resumes after the last reported line without loss or repeat, and restarts at 0 on a shorter log", async () => {
  const c = makeCycle("branch-review");
  writeResult(c.root);
  writeFileSync(c.logPath, [
    `${STAMP}session 1 starts — wave 1, model m`,
    `${STAMP}session 1 · 9 tool calls · task=1 event=committed outcome=ok`,
    `${STAMP}wave 1 of 1 complete`,
  ].join("\n") + "\n");
  const run = async (since) => {
    const out = [];
    await follow({ statePath: c.statePath, since, pollMs: 20, write: (s) => out.push(s) });
    return out;
  };
  const all = await run(0);
  assert.equal(all.length, 4, all.join(""));
  const resumeAt = Number(all[0].match(/ @(\d+)\n$/)[1]);
  assert.deepEqual(await run(resumeAt), all.slice(1));
  assert.deepEqual(await run(bytes(all.join("")) * 10), all, "a log shorter than --since was not read from 0");
});

test("follow relays at the level it is given, every printed line keeping its @offset tail", async () => {
  const c = makeCycle("branch-review");
  writeResult(c.root);
  const lines = [
    `${STAMP}session 1 starts — wave 1, model m`,
    `${STAMP}session 1 · 4 tool calls · task=1 event=review-round outcome=round 1`,
    `${STAMP}session 1 · 6 tool calls · task=1 event=review-verdict outcome=accepted`,
    `${STAMP}session 1 · 9 tool calls · task=1 event=committed outcome=green gate passed`,
    `${STAMP}wave 1 of 1 complete`,
    "drive-execution: the plan docs/plan.md cannot be read",
  ];
  writeFileSync(c.logPath, lines.join("\n") + "\n");
  let offset = 0;
  const ends = lines.map((l) => (offset += bytes(l) + 1));
  const run = async (level) => {
    const out = [];
    await follow({ statePath: c.statePath, since: 0, pollMs: 20, level, write: (s) => out.push(s) });
    return out;
  };
  const error = `drive-execution: the plan docs/plan.md cannot be read @${ends[5]}\n`;
  const ended = "drive ended: complete — none → next: branch-review\n";
  assert.deepEqual(await run("end"), [error, ended]);
  assert.deepEqual(await run("wave"), [`session 1 starts — wave 1, model m @${ends[0]}\n`, `wave 1 of 1 complete @${ends[4]}\n`, error, ended]);
  assert.deepEqual(await run("all"), [
    `session 1 starts — wave 1, model m @${ends[0]}\n`,
    `task 1 committed (1 review round) @${ends[3]}\n`,
    `wave 1 of 1 complete @${ends[4]}\n`,
    error,
    ended,
  ]);
  await assert.rejects(run("loud"), /unknown watch level "loud"/);
});

test("follow prints the end line at once when no driver runs, or when the lock names a dead pid", async () => {
  const c = makeCycle();
  const out = [];
  await follow({ statePath: c.statePath, pollMs: 60_000, write: (s) => out.push(s) });
  assert.deepEqual(out, ["drive ended: none — none → next: none\n"]);
  writeLock(c.root, { pid: deadPid(), startTime: "Thu Jan  1 00:00:00 1970" });
  const crashed = [];
  await follow({ statePath: c.statePath, pollMs: 60_000, write: (s) => crashed.push(s) });
  assert.match(crashed.join(""), /^drive ended: crashed — \S+ → next: restart\n$/);
});

test("waitForEnd resolves only once the lock is released or its pid is dead", async () => {
  const c = makeCycle();
  liveLock(c.root);
  let settled = false;
  const waiting = waitForEnd({ statePath: c.statePath, pollMs: 20 }).then((r) => {
    settled = true;
    return r;
  });
  await pause(150);
  assert.equal(settled, false, "waitForEnd returned while the driver's lock was live");
  writeResult(c.root, { code: 4, outcome: "gate-stop", reason: "needs-user", task: "2", detail: "which branch?" });
  releaseLock(c.root);
  const report = await waiting;
  assert.equal(report.running, false);
  assert.equal(report.outcome, "gate-stop");
  assert.equal(report.next, "answer-gate");
  assert.ok(Array.isArray(report.logTail));

  const dead = makeCycle();
  writeLock(dead.root, { pid: deadPid(), startTime: "Thu Jan  1 00:00:00 1970" });
  const crashed = await waitForEnd({ statePath: dead.statePath, pollMs: 20 });
  assert.equal(crashed.outcome, "crashed");
  assert.equal(crashed.next, "restart");
});

const POLL_ENV = { ...process.env, DEVCYCLE_DRIVE_POLL_MS: "20" };
const runSync = (args) => spawnSync(process.execPath, [WATCH, ...args], { env: POLL_ENV, encoding: "utf8" });

test("the CLI refuses a usage error with exit 2", () => {
  const c = makeCycle();
  const bad = [
    [], ["--status"], ["--status", "--wait", "--state", c.statePath], ["--follow", "--since", "-1", "--state", c.statePath],
    ["--status", "--since", "0", "--state", c.statePath], ["--status", "--state", c.statePath, "--bogus"],
    ["--status", "--state", join(c.root, "nowhere", "state.md")], ["--status", "--state"],
    ["--status", "--level", "end", "--state", c.statePath], ["--follow", "--level", "loud", "--state", c.statePath],
    ["--follow", "--level", "--state", c.statePath],
  ];
  for (const args of bad) assert.equal(runSync(args).status, 2, `expected a usage error for ${JSON.stringify(args)}`);
});

test("the CLI's --status and --wait print the report as JSON, and --follow streams until the driver ends", async () => {
  const c = makeCycle();
  for (const mode of ["--status", "--wait"]) {
    const r = runSync([mode, "--state", c.statePath]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^\{/, `${mode} printed no JSON`);
    const report = JSON.parse(r.stdout);
    assert.equal(report.running, false);
    assert.equal(report.next, "none");
    assert.deepEqual(report.logTail, []);
  }
  liveLock(c.root);
  const child = spawn(process.execPath, [WATCH, "--follow", "--since", "0", "--state", c.statePath], { env: POLL_ENV });
  try {
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    const closed = new Promise((done) => child.on("close", (code) => done(code)));
    appendFileSync(c.logPath, `${STAMP}session 1 starts — wave 1, model m\n`);
    await waitFor(() => out.includes("session 1 starts"));
    releaseLock(c.root);
    assert.equal(await closed, 0);
    assert.match(out, /^session 1 starts — wave 1, model m @\d+\ndrive ended: none — none → next: none\n$/);
  } finally {
    child.kill("SIGKILL");
  }
});

test("the CLI's --follow --level end relays only the end line, and --level wave the session start too", () => {
  const c = makeCycle();
  writeFileSync(c.logPath, `${STAMP}session 1 starts — wave 1, model m\n`);
  const atEnd = runSync(["--follow", "--since", "0", "--level", "end", "--state", c.statePath]);
  assert.equal(atEnd.status, 0, atEnd.stderr);
  assert.equal(atEnd.stdout, "drive ended: none — none → next: none\n");
  const atWave = runSync(["--follow", "--since", "0", "--level", "wave", "--state", c.statePath]);
  assert.equal(atWave.status, 0, atWave.stderr);
  assert.match(atWave.stdout, /^session 1 starts — wave 1, model m @\d+\ndrive ended: none — none → next: none\n$/);
});

test("drive-execution.mjs forwards --status, --wait and --follow to drive-watch, and refuses a misuse with exit 2", () => {
  const root = makeRepo();
  const statePath = writeInto(root, ".devcycle/state.md", "# devcycle state\n- stage: execution\n- run: 0123456789abcdef\n");
  const run = (args) => spawnSync(process.execPath, [DRIVER, ...args], { env: { ...process.env, DEVCYCLE_DRIVE_POLL_MS: "20" }, encoding: "utf8" });
  for (const mode of ["--status", "--wait"]) {
    const r = run([mode, "--state", statePath]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^\{/, `${mode} printed no JSON`);
    assert.equal(JSON.parse(r.stdout).next, "none");
  }
  const followed = run(["--follow", "--since", "0", "--state", statePath]);
  assert.equal(followed.status, 0, followed.stderr);
  assert.equal(followed.stdout, "drive ended: none — none → next: none\n");
  for (const args of [["--status"], ["--status", "--wait", "--state", statePath], ["--status", "--since", "0", "--state", statePath]])
    assert.equal(run(args).status, 2, `expected a usage error for ${JSON.stringify(args)}`);
});

test("drive-execution.mjs forwards --level to the follow, and refuses it without --follow or outside end | wave | all", () => {
  const root = makeRepo();
  const statePath = writeInto(root, ".devcycle/state.md", "# devcycle state\n- stage: execution\n- run: 0123456789abcdef\n");
  writeInto(root, ".devcycle/drive.log", `${STAMP}session 1 starts — wave 1, model m, effort high, plugins devcycle,superpowers, mcp none\n`);
  const run = (args) => spawnSync(process.execPath, [DRIVER, ...args], { env: { ...process.env, DEVCYCLE_DRIVE_POLL_MS: "20" }, encoding: "utf8" });
  const ended = "drive ended: none — none → next: none\n";
  const atEnd = run(["--follow", "--since", "0", "--level", "end", "--state", statePath]);
  assert.equal(atEnd.status, 0, atEnd.stderr);
  assert.equal(atEnd.stdout, ended, "--level end relayed a session start");
  const atWave = run(["--follow", "--since", "0", "--level", "wave", "--state", statePath]);
  assert.equal(atWave.status, 0, atWave.stderr);
  assert.match(atWave.stdout, /^session 1 starts — wave 1, model m, effort high, plugins devcycle,superpowers, mcp none @\d+\ndrive ended: /);
  for (const args of [["--status", "--level", "end", "--state", statePath], ["--follow", "--level", "loud", "--state", statePath], ["--follow", "--level", "--state", statePath]])
    assert.equal(run(args).status, 2, `expected a usage error for ${JSON.stringify(args)}`);
});

const WITHOUT_SESSION = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "CLAUDE_CODE_SESSION_ID"));
const watcherFile = (c) => join(c.root, ".devcycle", WATCHER_FILE);

test("waitForEnd registers its caller's session beside the state file while it waits, and removes it when the run ends", async () => {
  const c = makeCycle();
  liveLock(c.root);
  const waiting = waitForEnd({ statePath: c.statePath, pollMs: 20, env: { ...process.env, CLAUDE_CODE_SESSION_ID: "watch-1" } });
  await pause(100);
  assert.deepEqual(JSON.parse(readFileSync(watcherFile(c), "utf8")).watchers.map((w) => [w.sessionId, w.pid]), [["watch-1", process.pid]]);
  writeResult(c.root);
  releaseLock(c.root);
  await waiting;
  assert.equal(existsSync(watcherFile(c)), false);
});

// A band's registration only feeds a display, so a write that cannot land never costs the run's result.
test("waitForEnd still reports the run's end when the watcher registration cannot be written", { skip: process.getuid?.() === 0 }, async () => {
  const c = makeCycle();
  const devcycle = join(c.root, ".devcycle");
  const unregistered = await waitForEnd({ statePath: c.statePath, pollMs: 20, env: WITHOUT_SESSION });
  chmodSync(devcycle, 0o555);
  try {
    const registered = await waitForEnd({ statePath: c.statePath, pollMs: 20, env: { ...process.env, CLAUDE_CODE_SESSION_ID: "watch-denied" } });
    assert.deepEqual(registered, unregistered);
  } finally {
    chmodSync(devcycle, 0o755);
  }
});

test("waitForEnd with no session id registers nothing", async () => {
  const c = makeCycle();
  liveLock(c.root);
  const waiting = waitForEnd({ statePath: c.statePath, pollMs: 20, env: WITHOUT_SESSION });
  await pause(100);
  assert.equal(existsSync(watcherFile(c)), false);
  writeResult(c.root);
  releaseLock(c.root);
  await waiting;
});

for (const [name, script] of [["drive-watch.mjs", WATCH], ["drive-execution.mjs", DRIVER]])
  test(`${name} --wait removes its registration on SIGTERM and exits 143`, { skip: process.platform === "win32" && "POSIX only: a SIGTERM handler runs; on Windows child.kill() ends a process without running its signal handlers", ...slowTier() }, async () => {
    const c = makeCycle();
    liveLock(c.root);
    const child = spawn(process.execPath, [script, "--wait", "--state", c.statePath], { env: { ...POLL_ENV, CLAUDE_CODE_SESSION_ID: "watch-1" } });
    const exited = new Promise((done) => child.on("exit", (code, signal) => done({ code, signal })));
    await waitFor(() => existsSync(watcherFile(c)));
    child.kill("SIGTERM");
    assert.deepEqual(await exited, { code: 143, signal: null });
    assert.equal(existsSync(watcherFile(c)), false);
    releaseLock(c.root);
  });

test("statusReport and --wait name the run's capped tasks beside the verdict", async () => {
  const c = makeCycle("branch-review");
  writeResult(c.root);
  assert.deepEqual(statusReport({ statePath: c.statePath }).capped, []);
  writeInto(c.root, ".devcycle/ledger.md", "Plan: `docs/plan.md`\n\n" +
    "- [2026-11-29T10:00:00Z] task=2 event=dispatched outcome=model session:claude-opus-5-5 (auto: escalated on files=9, capped: fable not approved) ref=.devcycle/briefs/2-implementer.md key=2/dispatched/0/0\n");
  assert.deepEqual(statusReport({ statePath: c.statePath }).capped, ["2"]);
  assert.deepEqual((await waitForEnd({ statePath: c.statePath, pollMs: 20, env: {} })).capped, ["2"]);
});

test("an advisor consultation line is relayed at all, and at no lower level", slowTier(), () => {
  const raw = `${STAMP}session 2 · advisor opus consulted (1) · reviewed · task=3`;
  assert.equal(reportedLine(raw, "all"), "session 2 · advisor opus consulted (1) · reviewed · task=3");
  assert.equal(reportedLine(raw, "wave"), null);
  assert.equal(reportedLine(raw, "end"), null);
  assert.equal(createRelay("all").push(raw), "session 2 · advisor opus consulted (1) · reviewed · task=3");
  assert.equal(reportedLine(`${STAMP}session 2 ended — handoff; ledger +1, commits +0; advisor opus: 1 consultation, $0.10`, "all"), null);
});

test("statusReport carries the run's advisor total and cost when an advisor was passed, and nothing otherwise", () => {
  const c = makeCycle("execution");
  const runs = makeTempDir("drive-watch-runs-");
  const prior = process.env.DEVCYCLE_RUNS_DIR;
  process.env.DEVCYCLE_RUNS_DIR = runs;
  try {
    assert.equal("advisor" in statusReport({ statePath: c.statePath }), false, "no record");
    const record = join(runs, repoSlug(gitToplevel(c.root)), "0123456789abcdef.jsonl");
    mkdirSync(dirname(record), { recursive: true });
    writeFileSync(record, [{ kind: "drive", sessionHash: "a" }].map((x) => JSON.stringify(x)).join("\n") + "\n");
    assert.equal("advisor" in statusReport({ statePath: c.statePath }), false, "no session passed an advisor");
    writeFileSync(record, [{ kind: "drive", advisorCalls: 2, advisorCostUsd: 0.25 }, { kind: "drive", advisorCalls: 1, advisorCostUsd: 0.5 }]
      .map((x) => JSON.stringify(x)).join("\n") + "\n");
    assert.deepEqual(statusReport({ statePath: c.statePath }).advisor, { calls: 3, costUsd: 0.75, unmeasured: 0, countUnknown: false });
  } finally {
    if (prior === undefined) delete process.env.DEVCYCLE_RUNS_DIR;
    else process.env.DEVCYCLE_RUNS_DIR = prior;
  }
});

test("statusReport prefers the progress file's live advisor total, and falls back to the run record without one", () => {
  const c = makeCycle("execution");
  liveLock(c.root);
  writeResult(c.root, { outcome: "crashed" });
  const runs = makeTempDir("drive-watch-runs-");
  const prior = process.env.DEVCYCLE_RUNS_DIR;
  process.env.DEVCYCLE_RUNS_DIR = runs;
  try {
    const record = join(runs, repoSlug(gitToplevel(c.root)), "0123456789abcdef.jsonl");
    mkdirSync(dirname(record), { recursive: true });
    writeFileSync(record, [{ kind: "drive", advisorCalls: 9, advisorCostUsd: 0 }].map((x) => JSON.stringify(x)).join("\n") + "\n");
    assert.deepEqual(statusReport({ statePath: c.statePath }).advisor, { calls: 9, costUsd: 0, unmeasured: 1, countUnknown: false },
      "a pre-fix $0 row is an unmeasured session");
    const progress = join(c.root, ".devcycle", "drive-progress.json");
    writeFileSync(progress, JSON.stringify({ v: 2, state: "running", startedAt: RESULT.startedAt, advisor: { alias: "opus", calls: 10, costUsd: 0.4, unmeasured: 1, countUnknown: false } }) + "\n");
    assert.deepEqual(statusReport({ statePath: c.statePath }).advisor, { calls: 10, costUsd: 0.4, unmeasured: 1, countUnknown: false },
      "the running session's consultation is in the live total");
    writeFileSync(progress, JSON.stringify({ v: 2, state: "running" }) + "\n");
    assert.equal(statusReport({ statePath: c.statePath }).advisor.calls, 9, "a progress file without an advisor total falls back to the record");
    writeFileSync(progress, "{ not json");
    assert.equal(statusReport({ statePath: c.statePath }).advisor.calls, 9, "an unreadable progress file falls back too");
  } finally {
    if (prior === undefined) delete process.env.DEVCYCLE_RUNS_DIR;
    else process.env.DEVCYCLE_RUNS_DIR = prior;
  }
});

test("statusReport ignores a progress file's advisor total unless the live driver wrote it", () => {
  const c = makeCycle("execution");
  const runs = makeTempDir("drive-watch-runs-");
  const prior = process.env.DEVCYCLE_RUNS_DIR;
  process.env.DEVCYCLE_RUNS_DIR = runs;
  try {
    const record = join(runs, repoSlug(gitToplevel(c.root)), "0123456789abcdef.jsonl");
    mkdirSync(dirname(record), { recursive: true });
    writeFileSync(record, JSON.stringify({ kind: "drive", advisorCalls: 2, advisorCostUsd: 0.25 }) + "\n");
    const recorded = { calls: 2, costUsd: 0.25, unmeasured: 0, countUnknown: false };
    const leftover = { alias: "opus", calls: 7, costUsd: 3.5, unmeasured: 0, countUnknown: false };
    writeInto(c.root, ".devcycle/drive-progress.json", JSON.stringify({ v: 2, state: "running", startedAt: RESULT.startedAt, advisor: leftover }));
    const advisor = () => statusReport({ statePath: c.statePath }).advisor;

    assert.deepEqual(advisor(), recorded, "no driver is running");
    writeResult(c.root, { outcome: "crashed" });
    writeLock(c.root, { pid: deadPid(), startTime: "Thu Jan  1 00:00:00 1970" });
    assert.deepEqual(advisor(), recorded, "the driver that wrote the file was killed");
    liveLock(c.root);
    writeResult(c.root, { outcome: "crashed", startedAt: "2026-10-14T00:00:00Z" });
    assert.deepEqual(advisor(), recorded, "an earlier run's file under a newly started driver");
    rmSync(join(c.root, RESULT_REL));
    assert.deepEqual(advisor(), recorded, "a starting driver that has not recorded its run yet");
  } finally {
    if (prior === undefined) delete process.env.DEVCYCLE_RUNS_DIR;
    else process.env.DEVCYCLE_RUNS_DIR = prior;
  }
});

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const ONE_HOUR_WRITE = { ephemeral_1h_input_tokens: 900, ephemeral_5m_input_tokens: 0 };
const FIVE_MINUTE_WRITE = { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 900 };
const NO_WRITE = { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 };
const asked = (ms) => ({ type: "user", timestamp: iso(ms), message: { role: "user", content: "go" } });
const answered = (ms, id, written = ONE_HOUR_WRITE) => ({ type: "assistant", timestamp: iso(ms),
  message: { id, role: "assistant", model: "claude-opus-5-5", content: [], usage: { input_tokens: 1, cache_creation: written } } });
// A session whose last request was sent at `sentMs`, its transcript in a throwaway Claude config dir.
function watchingSession(sessionId, records) {
  const config = makeTempDir("drive-watch-config-");
  mkdirSync(join(config, "projects", "-w"), { recursive: true });
  writeFileSync(join(config, "projects", "-w", `${sessionId}.jsonl`), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return { ...WITHOUT_SESSION, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_SESSION_ID: sessionId };
}
const dueSession = (sessionId, sentMs = NOW - HOUR + 2 * 60_000) => watchingSession(sessionId, [asked(sentMs - 1000), answered(sentMs, "msg_a")]);
const writeProgressFile = (c, fields) => writeInto(c.root, ".devcycle/drive-progress.json", typeof fields === "string" ? fields : JSON.stringify({ v: 2, ...fields }));

// The wait's first result within `ms`, or "no return"; the run is ended afterwards either way, so no wait outlives its test.
async function firstReturn(c, opts, ms = 2000) {
  try {
    return await Promise.race([waitForEnd({ statePath: c.statePath, pollMs: 20, now: () => NOW, ...opts }), pause(ms).then(() => "no return")]);
  } finally {
    writeResult(c.root);
    releaseLock(c.root);
  }
}

test("progressLine names the wave and the committed count, drops the wave once every task is committed, and says running without a plan", slowTier(), () => {
  assert.equal(progressLine({ currentWave: 2, committed: 3, total: 7 }), "wave 2, 3/7 tasks committed");
  assert.equal(progressLine({ currentWave: null, committed: 7, total: 7 }), "7/7 tasks committed");
  assert.equal(progressLine({ currentWave: null, committed: 0, total: 0 }), "running");
  assert.equal(progressLine(null), "running");
});

test("waitForEnd returns a keep-alive within one poll once the session's 1-hour cache nears expiry, and releases its registration", async () => {
  const c = makeCycle();
  liveLock(c.root);
  writeProgressFile(c, { state: "running", currentWave: 2, committed: 3, total: 7 });
  const sent = NOW - HOUR + 2 * 60_000;
  const kept = await firstReturn(c, { env: dueSession("keep-1", sent) });
  assert.deepEqual(kept, { keepalive: true, running: true, progress: "wave 2, 3/7 tasks committed", deadline: iso(sent + HOUR) });
  assert.deepEqual(Object.keys(kept), ["keepalive", "running", "progress", "deadline"]);
  assert.equal(existsSync(watcherFile(c)), false, "the registration is released on a keep-alive return too");

  const unreadable = makeCycle();
  liveLock(unreadable.root);
  writeProgressFile(unreadable, "{not json");
  assert.equal((await firstReturn(unreadable, { env: dueSession("keep-2") })).progress, "running", "an unreadable progress file");
});

test("the run's end wins over a due keep-alive", async () => {
  const c = makeCycle();
  writeResult(c.root, { code: 0, outcome: "complete" });
  const ended = await firstReturn(c, { env: dueSession("keep-3") });
  assert.equal(ended.keepalive, undefined);
  assert.equal(ended.running, false);
  assert.equal(ended.outcome, "complete");
});

test("no keep-alive under a 5-minute cache, an expired or not-yet-due one, a newer turn, no session id or transcript, or a usage-limit wait", async () => {
  const cases = [
    ["5-minute cache", watchingSession("keep-5m", [asked(NOW - 4 * 60_000 - 1000), answered(NOW - 4 * 60_000, "msg_a", FIVE_MINUTE_WRITE)])],
    ["already expired", dueSession("keep-cold", NOW - HOUR - 60_000)],
    ["not yet due", dueSession("keep-early", NOW - 30 * 60_000)],
    ["a newer turn moved the deadline", watchingSession("keep-newer", [
      asked(NOW - HOUR + 60_000), answered(NOW - HOUR + 2 * 60_000, "msg_a"),
      asked(NOW - 10 * 60_000), answered(NOW - 10 * 60_000 + 2000, "msg_b", NO_WRITE),
    ])],
    ["no session id", (({ CLAUDE_CODE_SESSION_ID: _id, ...env }) => env)(dueSession("keep-anon"))],
    ["no transcript", { ...dueSession("keep-other"), CLAUDE_CODE_SESSION_ID: "keep-missing" }],
  ];
  for (const [label, env] of cases) {
    const c = makeCycle();
    liveLock(c.root);
    assert.equal(await firstReturn(c, { env }, 200), "no return", label);
  }
  const limited = makeCycle();
  liveLock(limited.root);
  writeProgressFile(limited, { state: "waiting", waitKind: "usage-limit", currentWave: 1, committed: 0, total: 2 });
  assert.equal(await firstReturn(limited, { env: dueSession("keep-limit") }, 200), "no return", "a usage-limit wait");
  const backoff = makeCycle();
  liveLock(backoff.root);
  writeProgressFile(backoff, { state: "waiting", waitKind: "backoff", currentWave: 1, committed: 0, total: 2 });
  assert.equal((await firstReturn(backoff, { env: dueSession("keep-backoff") })).keepalive, true, "another kind of wait still keeps the cache warm");
});

test("the driver's --wait forwards a keep-alive as one JSON line and exits 0", () => {
  const c = makeCycle();
  liveLock(c.root);
  const sent = Date.now() - HOUR + 60_000;
  const env = { ...dueSession("keep-cli", sent), DEVCYCLE_DRIVE_POLL_MS: "20" };
  const r = spawnSync(process.execPath, [DRIVER, "--wait", "--state", c.statePath], { env, encoding: "utf8", timeout: 5000 });
  releaseLock(c.root);
  assert.equal(r.status, 0, r.stderr || "the wait did not return");
  assert.deepEqual(JSON.parse(r.stdout), { keepalive: true, running: true, progress: "running", deadline: iso(sent + HOUR) });
});
