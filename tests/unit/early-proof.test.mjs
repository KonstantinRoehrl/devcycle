// scripts/early-proof.mjs — one gate run started before its commit exists. Every case builds a throwaway
// repo and ends its proof, so no detached process outlives the suite.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import platform from "../../workflows/lib/platform.js";
import { EARLY_RUN_FILE, cancelEarlyProof, startEarlyProof, takeEarlyProof } from "../../scripts/early-proof.mjs";
import { processStartTime } from "../../scripts/file-lock.mjs";
import { sleepSync } from "../../scripts/sleep.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, makeRepo, sh, writeInto } from "./helpers.mjs";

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
const take = ({ dir }, sha, over = {}) => takeEarlyProof(dir, { task: "1", sha, gate: READ, proofPaths: [], ...over });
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

test("a different tree, parent, gate or proof path is never reused, and the proof is dropped", (t) => {
  const cases = {
    tree: (fx) => { writeInto(fx.dir, "src/a.txt", "a2\n"); return take(fx, land(fx, "src/a.txt")); },
    parent: (fx) => { git(fx, "commit", "--quiet", "--allow-empty", "-m", "chore: a sibling"); return take(fx, land(fx, "src/a.txt")); },
    gate: (fx) => take(fx, land(fx, "src/a.txt"), { gate: "true" }),
    paths: (fx) => take(fx, land(fx, "src/a.txt"), { proofPaths: [{ mode: "link", glob: "dist" }] }),
    task: (fx) => take(fx, land(fx, "src/a.txt"), { task: "2" }),
  };
  for (const [name, run] of Object.entries(cases)) {
    const fx = fixture(t);
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(start(fx).started, true, name);
    assert.equal(run(fx), null, name);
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
  writeFileSync(runFile(fx), JSON.stringify({ ...unfinished, pid: spawnSync(process.execPath, ["-e", "0"]).pid }));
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

const SCRIPT = fileURLToPath(new URL("../../scripts/early-proof.mjs", import.meta.url));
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
// A process that is nobody's child here, so its end is seen at once; it ends by itself after 8 s.
const stranger = () => Number(spawnSync(process.execPath, ["-e",
  "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { detached: true, stdio: 'ignore' }); c.unref(); process.stdout.write(String(c.pid));",
], { encoding: "utf8" }).stdout);

test("a run that outlives its cancel writes nothing under a later run's file, even on the same snapshot", (t) => {
  const fx = fixture(t);
  writeInto(fx.dir, "src/a.txt", "a1\n");
  const [going, go] = [join(fx.out, "going"), join(fx.out, "go")];
  const held = `: > '${going}'; n=0; while [ ! -e '${go}' ] && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done`;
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
  const script = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", timeout: 30_000 });
  mkdirSync(dirname(runFile(fx)), { recursive: true });
  const orphan = script(runFile(fx), "mine");
  assert.deepEqual([orphan.status, orphan.stderr], [0, ""]);
  const other = writeRun(fx, { id: "other" });
  script("--launch", runFile(fx), "mine");
  assert.equal(readFileSync(runFile(fx), "utf8"), other);
});

test("a cancel that overlaps a new start leaves the new run's file and worktree", { skip: platform.isWindows() }, (t) => {
  const fx = fixture(t);
  const [stopped, next, laterFile] = [join(fx.out, "stopped"), join(fx.out, "next"), join(fx.out, "later.json")];
  mkdirSync(stopped);
  mkdirSync(next);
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
  unnamed(waited);
  assert.equal(take(fx, sha), null);
  assert.equal(gone(waited), false, "take returned while the process still ran");
  const spared = stranger();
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
