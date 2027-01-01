// src/execute/early-proof.mjs — one gate run started before its commit exists. Every case builds a throwaway
// repo and ends its proof, so no detached process outlives the suite.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { closeSync,existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import platform from "../../workflows/lib/platform.js";
import { EARLY_QUEUE_FILE, EARLY_RUN_FILE, cancelEarlyProof, endEarlyRun, readRun, startEarlyProof, startNextEarlyProof, takeEarlyProof } from "../../src/execute/early-proof.mjs";
import { processStartTime } from "../../scripts/file-lock.mjs";
import { sleepSync } from "../../scripts/sleep.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, deadPid, HANG_MS, makeRepo, sh, writeInto } from "./helpers.mjs";

const FILES = new Set(["src/a.txt", "src/new.txt"]);
const READ = "cat src/a.txt src/b.txt";

function fixture(t) {
  const dir = makeRepo();
  sh("git", ["config", "user.name", "devcycle-test"], { cwd: dir });
  sh("git", ["config", "user.email", "test@devcycle.invalid"], { cwd: dir });
  writeInto(dir, ".gitignore", ".devcycle/\n");
  writeInto(dir, "src/a.txt", "a0\n");
  writeInto(dir, "src/b.txt", "b0\n");
  commitAll(dir, "chore: seed");
  writeInto(dir, ".devcycle/ledger.md", "Plan: `docs/plan.md`\n");
  const out = makeTempDir("early-proof-out-");
  t.after(() => {
    cancelEarlyProof(dir);
    rmSync(dir, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  });
  return { dir, out };
}
const git = ({ dir }, ...args) => sh("git", args, { cwd: dir }).trim();
const start = ({ dir }, over = {}) =>
  startEarlyProof({ root: dir, ledger: join(dir, ".devcycle/ledger.md"), task: "1", files: FILES, gate: READ, proofPaths: [], ...over });
const land = (fx, ...paths) => {
  git(fx, "add", "--", ...paths);
  git(fx, "commit", "--quiet", "-m", "feat: the real commit", "--", ...paths);
  return git(fx, "rev-parse", "HEAD");
};
const taking = ({ dir }, sha, over = {}) => takeEarlyProof(dir, { task: "1", sha, gate: READ, proofPaths: [], ...over });
const take = (fx, sha, over) => taking(fx, sha, over).early;
const runFile = ({ dir }) => join(dir, EARLY_RUN_FILE);
const waitFor = (ready, what) => {
  for (const end = Date.now() + 60_000; !ready(); sleepSync(50)) assert.ok(Date.now() < end, `${what} never happened`);
};
const worktrees = (fx) => git(fx, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length;

test("it proves a snapshot of the task's files and hands the run to the commit with the same content", (t) => {
  const fx = fixture(t);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  writeInto(fx.dir, "src/new.txt", "new\n");
  writeInto(fx.dir, "src/b.txt", "a sibling's edit\n");
  const shared = () => [readFileSync(join(fx.dir, ".git/index")).toString("hex"), git(fx, "for-each-ref"), git(fx, "rev-parse", "HEAD")];
  const before = shared();
  const started = start(fx, { gate: "cat src/a.txt src/new.txt src/b.txt" });
  assert.equal(started.started, true, JSON.stringify(started));
  assert.deepEqual(shared(), before, "the shared index, the refs and HEAD stay as they were");
  const sha = land(fx, "src/a.txt", "src/new.txt");
  const taken = take(fx, sha, { gate: "cat src/a.txt src/new.txt src/b.txt" });
  assert.deepEqual([taken.run.status, taken.run.output], [0, "a1\nnew\nb0\n"]);
  assert.deepEqual(taken.proof, { sha, tree: git(fx, "rev-parse", "HEAD^{tree}"), parent: git(fx, "rev-parse", "HEAD~1") });
  assert.equal(taken.earlySha, started.sha);
  assert.notEqual(started.sha, sha);
  assert.equal(git(fx, "log", "-1", "--format=%s", started.sha), "chore: early gate proof");
  assert.match(readFileSync(join(fx.dir, ".devcycle/evidence/1-early-gate.txt"), "utf8"), new RegExp(`\\n# devcycle-proof: sha=${started.sha} `));
  assert.equal(existsSync(runFile(fx)), false, "a taken proof is spent");
  assert.equal(worktrees(fx), 1);
});

test("nothing starts without a gate or a change, or while a commit proof runs", (t) => {
  const fx = fixture(t);
  assert.match(start(fx).reason, /no changed files/);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  assert.match(start(fx, { gate: null }).reason, /no gate/);
  const lock = join(fx.dir, ".devcycle/task-commit.lock");
  writeFileSync(lock, JSON.stringify({ pid: process.pid, startTime: processStartTime(process.pid), hostname: "h" }));
  assert.match(start(fx).reason, /commit proof/);
  rmSync(lock);
  assert.equal(existsSync(runFile(fx)), false);
});

test("another task's proof that can still be used is left alone; one the branch has moved past is replaced", (t) => {
  const fx = fixture(t);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  writeInto(fx.dir, "src/b.txt", "b1\n");
  const first = start(fx);
  assert.equal(first.started, true);
  const second = () => start(fx, { task: "2", files: new Set(["src/b.txt"]) });
  assert.match(second().reason, /task 1/, "alive or finished, it waits for its own commit");
  waitFor(() => existsSync(join(fx.dir, ".devcycle/evidence/1-early-gate.txt")), "the early capture");
  assert.match(second().reason, /task 1/);
  land(fx, "src/a.txt");
  assert.equal(second().started, true);
});

test("a different tree, parent, gate or proof path is never reused, the proof is dropped, and the reason says which", (t) => {
  const cases = {
    "content-changed": (fx) => { writeInto(fx.dir, "src/a.txt", "a2\n"); return taking(fx, land(fx, "src/a.txt")); },
    overtaken: (fx) => { git(fx, "commit", "--quiet", "--allow-empty", "-m", "chore: a sibling"); return taking(fx, land(fx, "src/a.txt")); },
    "gate-changed": (fx) => taking(fx, land(fx, "src/a.txt"), { gate: "true" }),
    "gate-changed, by its proof paths": (fx) => taking(fx, land(fx, "src/a.txt"), { proofPaths: [{ mode: "link", glob: "dist" }] }),
    "gate-changed, before a moved parent": (fx) => {
      git(fx, "commit", "--quiet", "--allow-empty", "-m", "chore: a sibling");
      return taking(fx, land(fx, "src/a.txt"), { gate: "true" });
    },
    "run-lost, before a moved parent": (fx) => {
      waitFor(() => /"result"/.test(readFileSync(runFile(fx), "utf8")), "the early result");
      const { result: _result, ...unfinished } = JSON.parse(readFileSync(runFile(fx), "utf8"));
      writeFileSync(runFile(fx), JSON.stringify({ ...unfinished, pid: deadPid() }));
      git(fx, "commit", "--quiet", "--allow-empty", "-m", "chore: a sibling");
      return taking(fx, land(fx, "src/a.txt"));
    },
    "not-queued": (fx) => taking(fx, land(fx, "src/a.txt"), { task: "2" }),
  };
  for (const [name, run] of Object.entries(cases)) {
    const fx = fixture(t);
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(start(fx).started, true, name);
    assert.deepEqual(run(fx), { early: null, freshReason: name.split(",")[0] }, name);
    assert.equal(existsSync(runFile(fx)), false, name);
  }
});

test("a running proof is waited for, a red one is handed over as a run, a dead one is nothing", (t) => {
  const fx = fixture(t);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  const slowRed = "sleep 1; exit 3";
  assert.equal(start(fx, { gate: slowRed }).started, true);
  const sha = land(fx, "src/a.txt");
  assert.equal(take(fx, sha, { gate: slowRed }).run.status, 3);
  writeInto(fx.dir, "src/a.txt", "a2\n");
  assert.equal(start(fx).started, true);
  waitFor(() => /"result"/.test(readFileSync(runFile(fx), "utf8")), "the early result");
  const { result: _result, ...unfinished } = JSON.parse(readFileSync(runFile(fx), "utf8"));
  writeFileSync(runFile(fx), JSON.stringify({ ...unfinished, pid: deadPid() }));
  assert.equal(take(fx, land(fx, "src/a.txt")), null);
  assert.equal(existsSync(runFile(fx)), false);
});

test("cancel ends the whole process tree and leaves no worktree; another task's name cancels nothing", (t) => {
  const fx = fixture(t);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  const pidFile = join(fx.out, "pid");
  assert.equal(start(fx, { gate: `echo $$ > '${pidFile}'; while :; do sleep 0.1; done` }).started, true);
  waitFor(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n"), "the gate's start");
  assert.equal(worktrees(fx), 2);
  assert.equal(cancelEarlyProof(fx.dir, { task: "2" }), false);
  assert.equal(cancelEarlyProof(fx.dir, { task: "1" }), true);
  if (!platform.isWindows()) {
    const pid = Number(readFileSync(pidFile, "utf8"));
    waitFor(() => gone(pid), "the gate shell's end");
  }
  assert.equal(worktrees(fx), 1);
  assert.equal(existsSync(runFile(fx)), false);
  assert.equal(cancelEarlyProof(fx.dir), false, "nothing is left to cancel");
});

const SCRIPT = fileURLToPath(new URL("../../src/execute/early-proof.mjs", import.meta.url));
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };
const writeRun = (fx, run) => {
  mkdirSync(dirname(runFile(fx)), { recursive: true });
  writeFileSync(runFile(fx), JSON.stringify(run));
  return JSON.stringify(run);
};
// Stands a shell script in for one command on PATH until the test ends.
function shim(t, fx, name, body) {
  const bin = join(fx.out, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => { process.env.PATH = path; });
}
// A process that is nobody's child here, so its end is seen at once. It outlasts HANG_MS, so a wait on it shows.
const stranger = () => Number(spawnSync(process.execPath, ["-e",
  "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { detached: true, stdio: 'ignore' }); c.unref(); process.stdout.write(String(c.pid));",
], { encoding: "utf8" }).stdout);

test("a run that outlives its cancel writes nothing under a later run's file, even on the same snapshot", (t) => {
  const fx = fixture(t);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  const [going, go] = [join(fx.out, "going"), join(fx.out, "go")];
  const held = `: > '${going}'; n=0; while [ ! -e '${go}' ] && [ $n -lt 600 ]; do sleep 0.1; n=$((n+1)); done`;
  assert.equal(start(fx, { gate: held }).started, true);
  waitFor(() => existsSync(going), "the gate's start");
  const old = JSON.parse(readFileSync(runFile(fx), "utf8"));
  // Two starts within one second make the same snapshot commit, so only the run's own name tells them apart.
  const later = writeRun(fx, { root: fx.dir, task: "1", sha: old.sha, tree: old.tree, parent: old.parent, gate: "true", proofPaths: [], id: "later" });
  writeFileSync(go, "");
  waitFor(() => gone(old.pid), "the old run's end");
  assert.equal(readFileSync(runFile(fx), "utf8"), later);
  assert.equal(existsSync(join(fx.dir, ".devcycle/evidence/1-early-gate.txt")), false);
  assert.equal(worktrees(fx), 1);
});

test("a run or a launch whose run file is gone or is another run's ends without touching it", (t) => {
  const fx = fixture(t);
  const script = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", timeout: HANG_MS });
  mkdirSync(dirname(runFile(fx)), { recursive: true });
  const orphan = script(runFile(fx), "mine");
  assert.deepEqual([orphan.status, orphan.stderr], [0, ""]);
  const other = writeRun(fx, { id: "other" });
  script("--launch", runFile(fx), "mine");
  assert.equal(readFileSync(runFile(fx), "utf8"), other);
});

test("a cancel that overlaps a new start leaves the new run's file and worktree", { skip: platform.isWindows() }, (t) => {
  const fx = fixture(t);
  const [stopped, next, laterFile] = [makeTempDir("devcycle-proof-"), makeTempDir("devcycle-proof-"), join(fx.out, "later.json")];
  const later = JSON.stringify({ id: "later", task: "2", dir: next });
  writeFileSync(laterFile, later);
  writeRun(fx, { id: "first", task: "1", dir: stopped, pid: 999999999, startTime: "Thu Jan  1 00:00:00 1970" });
  const ps = sh("sh", ["-c", "command -v ps"]).trim();
  // The later start lands while cancel asks about the first run's process.
  shim(t, fx, "ps", `case "$*" in *" 999999999") cp '${laterFile}' '${runFile(fx)}'; exit 1;; esac\nexec '${ps}' "$@"`);
  assert.equal(cancelEarlyProof(fx.dir), true);
  assert.equal(existsSync(runFile(fx)) && readFileSync(runFile(fx), "utf8"), later);
  assert.deepEqual([existsSync(stopped), existsSync(next)], [false, true]);
});

test("a run recorded without a start time is neither waited for nor signalled", (t) => {
  const fx = fixture(t);
  const sha = git(fx, "rev-parse", "HEAD");
  const unnamed = (pid) => writeRun(fx, {
    id: "x", task: "1", tree: git(fx, "rev-parse", "HEAD^{tree}"), parent: git(fx, "rev-parse", "HEAD~1"), gate: READ, proofPaths: [],
    pid, startTime: null, target: platform.treeTarget({ pid }),
  });
  const waited = stranger();
  t.after(() => { try { process.kill(waited, "SIGKILL"); } catch { /* already gone */ } });
  unnamed(waited);
  assert.equal(take(fx, sha), null);
  assert.equal(gone(waited), false, "take returned while the process still ran");
  const spared = stranger();
  t.after(() => { try { process.kill(spared, "SIGKILL"); } catch { /* already gone */ } });
  unnamed(spared);
  assert.equal(cancelEarlyProof(fx.dir), true);
  assert.equal(gone(spared), false, "cancel signalled nothing");
  for (const pid of [waited, spared]) process.kill(pid, "SIGKILL");
});

test("a run whose start time cannot be read is not started", { skip: platform.isWindows() }, (t) => {
  const fx = fixture(t);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  shim(t, fx, "ps", "exit 1");
  const started = start(fx);
  assert.equal(started.started, false, JSON.stringify(started));
  assert.match(started.reason, /could not be started/);
  assert.equal(existsSync(runFile(fx)), false);
  assert.equal(worktrees(fx), 1);
});

// takeEarlyProof in a process of its own: one that can be killed mid-wait, or timed out if it never returns.
const TAKE = `import { takeEarlyProof } from ${JSON.stringify(new URL("../../src/execute/early-proof.mjs", import.meta.url).href)};
const [root, facts] = process.argv.slice(1);
process.stdout.write(JSON.stringify(takeEarlyProof(root, JSON.parse(facts))));`;
const takeArgs = (fx, sha, gate) => ["--input-type=module", "-e", TAKE, fx.dir, JSON.stringify({ task: "1", sha, gate, proofPaths: [] })];
// Starts a taker and kills it once it says it waits — or after `bound`, should it never say so — and
// returns what it wrote to stderr.
async function killedTaker(fx, sha, gate) {
  const log = join(fx.out, "taker.log");
  const fd = openSync(log, "w");
  const child = spawn(process.execPath, takeArgs(fx, sha, gate), { stdio: ["ignore", "ignore", fd] });
  closeSync(fd);
  const exited = new Promise((done) => child.once("exit", done));
  for (const bound = Date.now() + 30_000; !/waiting/.test(readFileSync(log, "utf8")) && Date.now() < bound;) sleepSync(50);
  child.kill("SIGKILL");
  await exited;
  return readFileSync(log, "utf8");
}

test("a hung run whose waiting taker is gone is cancelled by the next one, not waited on again", async (t) => {
  const fx = fixture(t);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  const hung = "while :; do sleep 0.1; done";
  assert.equal(start(fx, { gate: hung }).started, true);
  const sha = land(fx, "src/a.txt");
  const said = await killedTaker(fx, sha, hung);
  assert.ok(existsSync(runFile(fx)), "the run outlives the taker that was killed");
  const retry = spawnSync(process.execPath, takeArgs(fx, sha, hung), { encoding: "utf8", timeout: HANG_MS });
  assert.deepEqual([retry.status, retry.stdout], [0, JSON.stringify({ early: null, freshReason: "run-lost" })], "the retry gave up on the hung run");
  assert.equal(existsSync(runFile(fx)), false);
  assert.equal(worktrees(fx), 1);
  assert.match(said, /^.*waiting.*\n$/, "a taker says in one line that it waits");
});

test("a finished run is still reused after the taker that waited on it was killed", async (t) => {
  const fx = fixture(t);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  const go = join(fx.out, "go");
  const held = `n=0; while [ ! -e '${go}' ] && [ $n -lt 600 ]; do sleep 0.1; n=$((n+1)); done`;
  assert.equal(start(fx, { gate: held }).started, true);
  const sha = land(fx, "src/a.txt");
  await killedTaker(fx, sha, held);
  writeFileSync(go, "");
  waitFor(() => /"result"/.test(readFileSync(runFile(fx), "utf8")), "the early result");
  assert.equal(take(fx, sha, { gate: held }).run.status, 0);
});

test("cancel leaves no temp directory of the run it stops", (t) => {
  const temp = makeTempDir("early-proof-tmp-");
  const saved = ["TMPDIR", "TEMP", "TMP"].map((name) => [name, process.env[name]]);
  for (const [name] of saved) process.env[name] = temp;
  t.after(() => {
    for (const [name, value] of saved) value === undefined ? delete process.env[name] : (process.env[name] = value);
  });
  const fx = fixture(t);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  const going = join(fx.out, "going");
  assert.equal(start(fx, { gate: `: > '${going}'; while :; do sleep 0.1; done` }).started, true);
  waitFor(() => existsSync(going), "the gate's start");
  const left = () => readdirSync(temp).filter((name) => /^devcycle-(run|proof|early-index)-/.test(name));
  assert.ok(left().some((name) => name.startsWith("devcycle-run-")), "the running gate holds its output directory");
  assert.equal(cancelEarlyProof(fx.dir), true);
  assert.deepEqual(left(), []);
});

test("cancel removes no directory but a proof worktree directly under the temp root", (t) => {
  const fx = fixture(t);
  const nested = join(fx.out, "devcycle-proof-nested");
  const foreign = makeTempDir("early-proof-foreign-");
  t.after(() => rmSync(foreign, { recursive: true, force: true }));
  for (const dir of [nested, foreign]) {
    writeInto(dir, "keep", "keep\n");
    writeRun(fx, { id: "x", task: "1", dir, pid: 999999999, startTime: "Thu Jan  1 00:00:00 1970" });
    assert.equal(cancelEarlyProof(fx.dir), true);
    assert.equal(existsSync(join(dir, "keep")), true, dir);
    assert.equal(existsSync(runFile(fx)), false);
  }
});

// Task 1 owns src/a.txt, task 2 src/b.txt, task 3 src/new.txt; all three are changed.
const OWNS = { 1: ["src/a.txt"], 2: ["src/b.txt"], 3: ["src/new.txt"] };
function waveFixture(t) {
  const fx = fixture(t);
  for (const [path, text] of [["src/a.txt", "a1\n"], ["src/b.txt", "b1\n"], ["src/new.txt", "n1\n"]]) writeInto(fx.dir, path, text);
  return fx;
}
const report = (fx, task, over = {}) => start(fx, { task, files: new Set(OWNS[task]), ...over });
const next = ({ dir }, over = {}) => startNextEarlyProof({ root: dir, ledger: join(dir, ".devcycle/ledger.md"), ...over });
const waiting = ({ dir }) => (existsSync(join(dir, EARLY_QUEUE_FILE)) ? JSON.parse(readFileSync(join(dir, EARLY_QUEUE_FILE), "utf8")).entries.map((e) => e.task) : []);
const runOf = (fx) => (existsSync(runFile(fx)) ? JSON.parse(readFileSync(runFile(fx), "utf8")).task : null);

test("a task refused while another's run waits gets its run on the new HEAD once that task has landed", (t) => {
  const fx = waveFixture(t);
  assert.equal(report(fx, "1").started, true);
  const refused = report(fx, "2");
  assert.deepEqual([refused.started, refused.queued], [false, true]);
  assert.match(refused.reason, /task 1/);
  assert.equal(take(fx, land(fx, "src/a.txt")).run.status, 0);
  cancelEarlyProof(fx.dir, { task: "1" });
  const started = next(fx);
  assert.deepEqual([started.started, started.task], [true, "2"], JSON.stringify(started));
  assert.equal(git(fx, "rev-parse", `${started.sha}~1`), git(fx, "rev-parse", "HEAD"));
  assert.equal(take(fx, land(fx, "src/b.txt"), { task: "2" }).run.output, "a1\nb1\n");
});

test("a task whose run another commit overtook keeps its place and gets a new run", (t) => {
  const fx = waveFixture(t);
  assert.equal(report(fx, "1").started, true);
  assert.equal(report(fx, "2").queued, true);
  assert.equal(take(fx, land(fx, "src/b.txt"), { task: "2" }), null);
  assert.deepEqual([runOf(fx), waiting(fx)], [null, ["1", "2"]]);
  cancelEarlyProof(fx.dir, { task: "2" });
  assert.equal(next(fx).task, "1");
  assert.equal(take(fx, land(fx, "src/a.txt")).run.output, "a1\nb1\n");
});

test("a task refused while a commit proof runs is on the list and starts afterwards", (t) => {
  const fx = waveFixture(t);
  const lock = join(fx.dir, ".devcycle/task-commit.lock");
  writeFileSync(lock, JSON.stringify({ pid: process.pid, startTime: processStartTime(process.pid), hostname: "h" }));
  const refused = report(fx, "1");
  assert.deepEqual([refused.started, refused.queued, refused.reason], [false, true, "a commit proof is running"]);
  assert.equal(runOf(fx), null);
  rmSync(lock);
  assert.equal(next(fx).task, "1");
});

test("the same report again keeps the task's place and its run; a later round goes to the end", (t) => {
  const fx = waveFixture(t);
  for (const task of ["1", "2", "3"]) report(fx, task);
  const { id } = JSON.parse(readFileSync(runFile(fx), "utf8"));
  const again = report(fx, "1");
  assert.deepEqual([again.started, again.queued], [false, true]);
  assert.match(again.reason, /already started/);
  assert.equal(JSON.parse(readFileSync(runFile(fx), "utf8")).id, id);
  assert.deepEqual(waiting(fx), ["1", "2", "3"]);
  const later = report(fx, "1", { round: 1 });
  assert.deepEqual([later.started, later.queued, runOf(fx)], [false, true, "2"], "its old run is ended and the next task goes first");
  assert.match(later.reason, /task 2 goes first/);
  assert.deepEqual(waiting(fx), ["2", "3", "1"]);
});

test("a run that died or could not run holds up no other task and is not started again", (t) => {
  for (const broken of [{ pid: deadPid() }, { result: { unrunnable: true } }]) {
    const fx = waveFixture(t);
    report(fx, "1");
    report(fx, "2");
    waitFor(() => /"result"/.test(readFileSync(runFile(fx), "utf8")), "the early result");
    const { result: _result, ...unfinished } = JSON.parse(readFileSync(runFile(fx), "utf8"));
    writeFileSync(runFile(fx), JSON.stringify({ ...unfinished, ...broken }));
    assert.equal(next(fx).task, "2", JSON.stringify(broken));
    cancelEarlyProof(fx.dir, { task: "2" });
    assert.deepEqual([next(fx).started, waiting(fx)], [false, ["1"]]);
  }
});

test("a run that died is not started again once something else has ended it", (t) => {
  const enders = {
    "another task's commit": (fx) => take(fx, land(fx, "src/b.txt"), { task: "2" }),
    "a narrowed gate": (fx) => endEarlyRun(fx.dir),
  };
  for (const [name, end] of Object.entries(enders)) {
    const fx = waveFixture(t);
    report(fx, "1");
    report(fx, "2");
    waitFor(() => /"result"/.test(readFileSync(runFile(fx), "utf8")), "the early result");
    const { result: _result, ...unfinished } = JSON.parse(readFileSync(runFile(fx), "utf8"));
    writeFileSync(runFile(fx), JSON.stringify({ ...unfinished, pid: deadPid() }));
    end(fx);
    cancelEarlyProof(fx.dir, { task: "2" });
    assert.deepEqual([next(fx).started, waiting(fx)], [false, ["1"]], name);
  }
});

// Runs `step` in a shell just before git writes the snapshot commit.
function beforeSnapshotCommit(t, fx, step) {
  const real = sh("sh", ["-c", "command -v git"]).trim();
  shim(t, fx, "git", `case " $* " in *" commit-tree "*) ${step};; esac\nexec '${real}' "$@"`);
}

test("a task cancelled while its snapshot is being made gets no run", { skip: platform.isWindows() }, (t) => {
  const fx = fixture(t);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  const cancel = join(fx.out, "cancel.mjs");
  writeFileSync(cancel, `import { cancelEarlyProof } from ${JSON.stringify(new URL("../../src/execute/early-proof.mjs", import.meta.url).href)};
cancelEarlyProof(${JSON.stringify(fx.dir)}, { task: "1" });`);
  beforeSnapshotCommit(t, fx, `'${process.execPath}' '${cancel}'`);
  const started = start(fx);
  assert.deepEqual([started.started, started.queued, runOf(fx), waiting(fx)], [false, undefined, null, []], JSON.stringify(started));
});

test("a task dropped because its snapshot failed is not answered as queued", { skip: platform.isWindows() }, (t) => {
  const fx = fixture(t);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  beforeSnapshotCommit(t, fx, "echo 'no room' >&2; exit 1");
  const started = start(fx);
  assert.match(started.reason, /no room/);
  assert.deepEqual([started.started, started.queued, waiting(fx)], [false, undefined, []]);
});

test("a task with no changes left is dropped and the next one is tried", (t) => {
  const fx = waveFixture(t);
  for (const task of ["1", "2", "3"]) report(fx, task);
  writeInto(fx.dir, "src/b.txt", "b0\n");
  take(fx, land(fx, "src/a.txt"));
  cancelEarlyProof(fx.dir, { task: "1" });
  assert.equal(next(fx).task, "3");
  assert.deepEqual(waiting(fx), ["3"]);
});

test("the list of another cycle is never used", (t) => {
  const fx = waveFixture(t);
  report(fx, "1", { run: "aaaaaaaaaaaaaaaa" });
  report(fx, "2", { run: "aaaaaaaaaaaaaaaa" });
  cancelEarlyProof(fx.dir, { task: "1" });
  assert.equal(next(fx, { run: "bbbbbbbbbbbbbbbb" }).started, false);
  report(fx, "3", { run: "bbbbbbbbbbbbbbbb" });
  assert.deepEqual(waiting(fx), ["3"]);
});

test("a cancel without a task empties the list too", (t) => {
  const fx = waveFixture(t);
  report(fx, "1");
  report(fx, "2");
  assert.equal(cancelEarlyProof(fx.dir), true);
  assert.deepEqual([runOf(fx), existsSync(join(fx.dir, EARLY_QUEUE_FILE))], [null, false]);
});

const NEXT = `import { startNextEarlyProof } from ${JSON.stringify(new URL("../../src/execute/early-proof.mjs", import.meta.url).href)};
const root = process.argv[1];
process.stdout.write(JSON.stringify(startNextEarlyProof({ root, ledger: root + "/.devcycle/ledger.md" })));`;

test("two starts at the same time make one run", async (t) => {
  const fx = waveFixture(t);
  const lock = join(fx.dir, ".devcycle/task-commit.lock");
  writeFileSync(lock, JSON.stringify({ pid: process.pid, startTime: processStartTime(process.pid), hostname: "h" }));
  const runs = join(fx.out, "runs");
  report(fx, "1", { gate: `echo run >> '${runs}'; sleep 1` });
  rmSync(lock);
  const outs = await Promise.all([1, 2, 3].map(() => new Promise((done) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", NEXT, fx.dir], { stdio: ["ignore", "pipe", "inherit"] });
    let text = "";
    child.stdout.on("data", (d) => { text += d; });
    child.once("close", () => done(JSON.parse(text)));
  })));
  assert.equal(outs.filter((o) => o.started).length, 1, JSON.stringify(outs));
  waitFor(() => /"result"/.test(readFileSync(runFile(fx), "utf8")), "the early result");
  assert.equal(readFileSync(runs, "utf8"), "run\n");
});

test("a task on the list with no run is waiting, one whose run another commit ended is overtaken, and a new run clears that", (t) => {
  const fx = waveFixture(t);
  report(fx, "1");
  report(fx, "2");
  assert.deepEqual(taking(fx, land(fx, "src/b.txt"), { task: "2" }), { early: null, freshReason: "waiting" });
  cancelEarlyProof(fx.dir, { task: "2" });
  const sha = land(fx, "src/a.txt");
  assert.equal(taking(fx, sha).freshReason, "overtaken");
  git(fx, "reset", "--quiet", "--mixed", "HEAD~1");
  assert.equal(next(fx).task, "1");
  writeInto(fx.dir, "src/a.txt", "a2\n");
  const changed = land(fx, "src/a.txt");
  assert.equal(taking(fx, changed).freshReason, "content-changed");
  assert.equal(taking(fx, changed).freshReason, "content-changed", "a commit called again still knows why");
});

// A run killed between creating its lock file and writing it leaves an empty lock, which holds up every
// access until it is stale. It cannot be in that gap while its killer holds the lock.
test("a run is killed only while the killer holds the run file's lock", (t) => {
  const fx = fixture(t);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  const going = join(fx.out, "going");
  assert.equal(start(fx, { gate: `: > '${going}'; while :; do sleep 0.1; done` }).started, true);
  waitFor(() => existsSync(going), "the gate's start");
  const holders = [];
  const { signalTree } = platform;
  platform.signalTree = (...args) => {
    holders.push(readRun(`${runFile(fx)}.lock`)?.pid);
    return signalTree(...args);
  };
  t.after(() => { platform.signalTree = signalTree; });
  assert.equal(cancelEarlyProof(fx.dir), true);
  assert.deepEqual(holders, [process.pid]);
});

// Fails every rewrite and removal of the waiting list while `act` runs, as a full disk would.
function whileListWritesFail(act) {
  const real = { renameSync: fs.renameSync, rmSync: fs.rmSync };
  const failing = (name, at) => (...args) => {
    if (String(args[at]).endsWith("early-gate.queue.json")) throw new Error("no room to write the list");
    return real[name](...args);
  };
  Object.assign(fs, { renameSync: failing("renameSync", 1), rmSync: failing("rmSync", 0) });
  syncBuiltinESMExports();
  try {
    return act();
  } finally {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  }
}

test("a run is still ended and cleaned up when the waiting list cannot be written", (t) => {
  const fx = waveFixture(t);
  const going = join(fx.out, "going");
  report(fx, "1", { gate: `: > '${going}'; while :; do sleep 0.1; done` });
  report(fx, "2");
  waitFor(() => existsSync(going), "the gate's start");
  whileListWritesFail(() => assert.doesNotThrow(() => cancelEarlyProof(fx.dir, { task: "1" })));
  assert.deepEqual([runOf(fx), worktrees(fx)], [null, 1]);
});

test("a run that starts is kept when its mark cannot be written", (t) => {
  const fx = waveFixture(t);
  const lock = join(fx.dir, ".devcycle/task-commit.lock");
  writeFileSync(lock, JSON.stringify({ pid: process.pid, startTime: processStartTime(process.pid), hostname: "h" }));
  report(fx, "1");
  rmSync(lock);
  const started = whileListWritesFail(() => next(fx));
  assert.deepEqual([started.started, started.task, runOf(fx)], [true, "1", "1"], JSON.stringify(started));
});
