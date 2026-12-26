// scripts/task-commit.mjs on a task that declares its output untracked (#711): what it checks in place of
// a commit, and what it records. Every case builds a throwaway repo and an isolated run record.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { makeRepo, commitAll, gitInit, writeInto, sh } from "./helpers.mjs";

const GATE = "npm test";
const SCRIPT = fileURLToPath(new URL("../../scripts/task-commit.mjs", import.meta.url));
const RUN = "0123456789abcdef";
const PLAN = [
  "# Plan", "",
  "### Task 1: verdict", "", "**Files:**", "- Create: `notes/verdict.md`", "",
  "**Evidence:** convention (`npm test`)", "**Untracked output:** `notes/verdict.md`", "",
  "### Task 2: sibling", "", "**Files:**", "- Modify: src/b.txt", "", "**Evidence:** red-green", "",
].join("\n");
// Node cannot set a file's ctime, so a test puts the dispatch before or after an edit by its stamp.
const LONG_AGO = "2026-01-01T00:00:00Z";
const AHEAD = "2999-01-01T00:00:00Z";

function fixture({ dispatched = LONG_AGO, plan = PLAN } = {}) {
  const dir = makeRepo();
  sh("git", ["config", "user.name", "devcycle-test"], { cwd: dir });
  sh("git", ["config", "user.email", "test@devcycle.invalid"], { cwd: dir });
  writeInto(dir, ".gitignore", ".devcycle/\nnotes/\n");
  writeInto(dir, "docs/plan.md", plan);
  for (const name of ["a", "b"]) writeInto(dir, `src/${name}.txt`, "seed\n");
  commitAll(dir, "chore: seed");
  const cut = sh("git", ["rev-parse", "--short", "HEAD"], { cwd: dir }).trim();
  sh("git", ["checkout", "-q", "-b", "feat/topic"], { cwd: dir });
  writeInto(dir, ".devcycle/state.md", `# devcycle state\n- stage: execution\n- branch: feat/topic (cut from main at ${cut})\n- run: ${RUN}\n`);
  writeInto(dir, ".devcycle/ledger.md", [
    "Plan: `docs/plan.md`", "",
    ...(dispatched === null ? [] : [`- [${dispatched}] task=1 event=dispatched outcome=model x ref=none key=1/dispatched/0/0`]),
    "- [2026-01-01T00:00:01Z] task=1 event=review-round outcome=round 1 ref=none key=1/review-round/1/0",
    "- [2026-01-01T00:00:02Z] task=1 event=review-verdict outcome=accepted ref=.devcycle/findings/1-round-1.md key=1/review-verdict/1/0", "",
  ].join("\n"));
  writeInto(dir, "notes/verdict.md", "It holds.\n");
  const runsDir = makeTempDir("untracked-runs-");
  const home = makeTempDir("untracked-home-");
  return { dir, runsDir, home };
}

function commitTask(fx) {
  const env = { ...process.env, DEVCYCLE_RUNS_DIR: fx.runsDir, CLAUDE_DOCTOR_PROJECTS: fx.home, HOME: fx.home };
  delete env.CLAUDE_CODE_SESSION_ID;
  const r = spawnSync(process.execPath, [SCRIPT, "--run", RUN, "--task", "1", "--plan", "docs/plan.md",
    "--test-cmd", GATE, "--subject", "docs: record the verdict"], { cwd: fx.dir, encoding: "utf8", env });
  assert.equal(r.status, 0, `${r.stderr}${r.stdout}`);
  return JSON.parse(r.stdout);
}
const head = (fx) => sh("git", ["rev-parse", "HEAD"], { cwd: fx.dir }).trim();
const ledger = (fx) => readFileSync(join(fx.dir, ".devcycle/ledger.md"), "utf8");
const committedLines = (fx) => ledger(fx).split("\n").filter((l) => l.includes("task=1 event=committed"));

// The refusal every failed check shares: its reason, and nothing recorded or committed.
function refuses(fx, reason) {
  const [before, sha] = [ledger(fx), head(fx)];
  const out = commitTask(fx);
  assert.equal(out.action, "output-check-failed", JSON.stringify(out));
  assert.match(out.reason, reason);
  assert.deepEqual([out.appended, ledger(fx), head(fx)], [[], before, sha]);
}

test("a declared task is recorded as done with no commit, no gate and no run-record row", () => {
  const fx = fixture();
  const sha = head(fx);
  const out = commitTask(fx);
  assert.deepEqual([out.action, out.output, out.appended], ["recorded", "notes/verdict.md", ["1/committed/0/0"]], JSON.stringify(out));
  assert.equal("gate" in out, false, "no gate result is claimed");
  assert.equal(head(fx), sha);
  assert.equal(existsSync(join(fx.dir, ".devcycle/evidence/1-gate.txt")), false);
  assert.deepEqual(readdirSync(fx.runsDir), [], "no commit row and no gate-pass-clean event");
  assert.equal(committedLines(fx).length, 1);
  assert.match(committedLines(fx)[0], /outcome=no commit \(untracked output\) ref=notes\/verdict\.md key=1\/committed\/0\/0$/);
});

test("a repeat call adds nothing and checks nothing again", () => {
  const fx = fixture();
  commitTask(fx);
  writeInto(fx.dir, "src/a.txt", "a later edit\n");
  rmSync(join(fx.dir, "notes/verdict.md"));
  const again = commitTask(fx);
  assert.deepEqual([again.action, again.appended], ["recorded", []]);
  assert.equal(committedLines(fx).length, 1);
});

test("a declared output that is missing, empty, a directory or no longer ignored stops the task", () => {
  const missing = fixture();
  rmSync(join(missing.dir, "notes/verdict.md"));
  refuses(missing, /^the declared output notes\/verdict\.md does not exist$/);
  writeInto(missing.dir, "notes/verdict.md/inner.md", "x\n");
  refuses(missing, /is not a regular file$/);
  const empty = fixture();
  writeInto(empty.dir, "notes/verdict.md", "");
  refuses(empty, /is empty$/);
  const unignored = fixture({ dispatched: AHEAD });
  writeInto(unignored.dir, ".gitignore", ".devcycle/\n");
  refuses(unignored, /is not ignored by git$/);
});

test("a declared output git cannot check stops the task with a reason that names it", () => {
  const planFor = (path) => PLAN.replaceAll("notes/verdict.md", path);
  const inSubmodule = fixture({ plan: planFor("sub/verdict.md") });
  mkdirSync(join(inSubmodule.dir, "sub"));
  sh("git", ["update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`], { cwd: inSubmodule.dir });
  sh("git", ["commit", "-q", "-m", "chore: add sub"], { cwd: inSubmodule.dir });
  writeInto(inSubmodule.dir, "sub/verdict.md", "It holds.\n");
  refuses(inSubmodule, /^git cannot check whether the declared output sub\/verdict\.md is ignored/);
  // Git may read through a Windows junction, and then answers that the path is not ignored.
  const linked = fixture({ plan: planFor("linked/verdict.md") });
  symlinkSync(join(linked.dir, "notes"), join(linked.dir, "linked"), "junction");
  refuses(linked, /linked\/verdict\.md is (ignored|not ignored by git)/);
});

test("a tracked file changed since the task started stops it and is named, until it is put back", () => {
  const fx = fixture();
  writeInto(fx.dir, "src/a.txt", "stray\n");
  refuses(fx, /^tracked files changed since the task started: src\/a\.txt$/);
  sh("git", ["checkout", "--", "src/a.txt"], { cwd: fx.dir });
  assert.equal(commitTask(fx).action, "recorded");
});

test("a tracked file's deletion stops the task, whenever it happened", () => {
  const fx = fixture({ dispatched: AHEAD });
  rmSync(join(fx.dir, "src/a.txt"));
  refuses(fx, /started: src\/a\.txt$/);
});

test("an edit from before the task started does not stop it", () => {
  const fx = fixture({ dispatched: AHEAD });
  writeInto(fx.dir, "src/a.txt", "the user's own\n");
  assert.equal(commitTask(fx).action, "recorded");
});

test("the first dispatch dates the task, not a later one", () => {
  const fx = fixture();
  writeInto(fx.dir, "src/a.txt", "stray\n");
  appendFileSync(join(fx.dir, ".devcycle/ledger.md"), `- [${AHEAD}] task=1 event=dispatched outcome=model x ref=none key=1/dispatched/0/1\n`);
  refuses(fx, /^tracked files changed since the task started: src\/a\.txt$/);
});

test("with no dispatch in the ledger every tracked change counts", () => {
  const fx = fixture({ dispatched: null });
  assert.doesNotMatch(ledger(fx), /event=dispatched/);
  writeInto(fx.dir, "src/a.txt", "stray\n");
  refuses(fx, /^tracked files changed since the task started: src\/a\.txt$/);
});

test("an unfinished sibling's file does not stop the task, and a finished one's does", () => {
  const fx = fixture();
  writeInto(fx.dir, "src/b.txt", "sibling at work\n");
  assert.equal(commitTask(fx).action, "recorded");
  const after = fixture();
  appendFileSync(join(after.dir, ".devcycle/ledger.md"), "- [2026-01-01T00:00:03Z] task=2 event=committed outcome=green gate passed ref=abc1234 key=2/committed/0/0\n");
  writeInto(after.dir, "src/b.txt", "edited after it finished\n");
  refuses(after, /started: src\/b\.txt$/);
});

test("a sibling's directory entry and its ./ path cover its files, and no others", () => {
  const fx = fixture({ plan: PLAN.replace("- Modify: src/b.txt", "- Create: `src/gen/`\n- Modify: `./src/b.txt`") });
  writeInto(fx.dir, "src/gen/x.txt", "sibling at work\n");
  sh("git", ["add", "-N", "src/gen/x.txt"], { cwd: fx.dir });
  writeInto(fx.dir, "src/b.txt", "sibling at work\n");
  writeInto(fx.dir, "src/a.txt", "stray\n");
  refuses(fx, /^tracked files changed since the task started: src\/a\.txt$/);
  sh("git", ["checkout", "--", "src/a.txt"], { cwd: fx.dir });
  assert.equal(commitTask(fx).action, "recorded");
});

// A submodule at vendor/lib holding one committed file in a nested directory; nothing is cloned.
function addSubmodule(fx) {
  writeInto(fx.dir, "vendor/lib/src/x.txt", "seed\n");
  const lib = join(fx.dir, "vendor/lib");
  gitInit(lib);
  commitAll(lib, "chore: seed");
  const sha = sh("git", ["rev-parse", "HEAD"], { cwd: lib }).trim();
  sh("git", ["update-index", "--add", "--cacheinfo", `160000,${sha},vendor/lib`], { cwd: fx.dir });
  sh("git", ["commit", "-q", "-m", "chore: add lib"], { cwd: fx.dir });
}

test("a changed submodule stops the task and is named, whatever its directory's time", () => {
  const fx = fixture({ dispatched: AHEAD });
  addSubmodule(fx);
  writeInto(fx.dir, "vendor/lib/src/x.txt", "edited in place\n");
  refuses(fx, /^submodules with uncommitted or out-of-date content, which must be clean: vendor\/lib$/);
  writeInto(fx.dir, "vendor/lib/src/x.txt", "seed\n");
  assert.equal(commitTask(fx).action, "recorded");
});

test("a repository set to ignore submodule changes does not hide one", () => {
  const byConfig = fixture();
  addSubmodule(byConfig);
  sh("git", ["config", "diff.ignoreSubmodules", "all"], { cwd: byConfig.dir });
  const byGitmodules = fixture();
  addSubmodule(byGitmodules);
  writeInto(byGitmodules.dir, ".gitmodules", '[submodule "lib"]\n\tpath = vendor/lib\n\turl = ./vendor/lib\n\tignore = all\n');
  sh("git", ["add", ".gitmodules"], { cwd: byGitmodules.dir });
  sh("git", ["commit", "-q", "-m", "chore: ignore lib changes"], { cwd: byGitmodules.dir });
  for (const fx of [byConfig, byGitmodules]) {
    writeInto(fx.dir, "vendor/lib/src/x.txt", "edited in place\n");
    refuses(fx, /^submodules with uncommitted or out-of-date content, which must be clean: vendor\/lib$/);
  }
});

test("a changed tracked file and a changed submodule are each named for what they are", () => {
  const fx = fixture();
  addSubmodule(fx);
  writeInto(fx.dir, "vendor/lib/src/x.txt", "edited in place\n");
  writeInto(fx.dir, "src/a.txt", "stray\n");
  refuses(fx, /^tracked files changed since the task started: src\/a\.txt; submodules with uncommitted or out-of-date content, which must be clean: vendor\/lib$/);
});

test("a changed submodule an unfinished sibling lists does not stop the task", () => {
  const fx = fixture({ plan: PLAN.replace("- Modify: src/b.txt", "- Modify: `vendor/lib`") });
  addSubmodule(fx);
  writeInto(fx.dir, "vendor/lib/src/x.txt", "sibling at work\n");
  assert.equal(commitTask(fx).action, "recorded");
});

test("without the declaration the same task still stops with nothing to commit", () => {
  const fx = fixture({ plan: PLAN.replace("**Untracked output:** `notes/verdict.md`\n", "") });
  const before = ledger(fx);
  assert.equal(commitTask(fx).action, "nothing-to-commit");
  assert.equal(ledger(fx), before);
});
