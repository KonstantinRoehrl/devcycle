import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, existsSync, readdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { withFileLock } from "../../scripts/file-lock.mjs";
import { sleepSync } from "../../scripts/sleep.mjs";
import { makeRepo, commitAll, writeInto, sh } from "./helpers.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { repoSlug } from "../../src/core/run-store.mjs";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../../hooks/workload-sensor.mjs", import.meta.url));

function stateMd({ stage = "execution", kind = "feature", run = "00000000000000a1", base, from = "main" }) {
  return [
    "# devcycle state", `- stage: ${stage}`, "- root: /x",
    base ? `- branch: topic (cut from ${from} at ${base})` : "- branch: topic", "- request: x",
    `- kind: ${kind}`, "- plan-counts: planned=3 waves=2", `- run: ${run}`,
    "- updated: 2026-08-28T00:00:00Z", "",
  ].join("\n");
}

function callHook(repoRoot, runsDir, extra = {}) {
  return spawnSync("node", [HOOK], {
    input: JSON.stringify({ hook_event_name: "PostToolUse", tool_name: "Bash",
      tool_input: { command: "git commit -m x" }, cwd: repoRoot, ...extra }),
    encoding: "utf8", env: { ...process.env, DEVCYCLE_RUNS_DIR: runsDir },
  });
}

function workloads(runsDir, repoRoot) {
  const dir = join(runsDir, repoSlug(gitToplevel(repoRoot)));
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) =>
    readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
    .filter((o) => o.kind === "workload");
}

function setup(kind = "feature") {
  const repo = makeRepo();
  sh("git", ["checkout", "-q", "-b", "topic"], { cwd: repo });
  const base = spawnSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  const runsDir = makeRepo();
  writeInto(repo, ".devcycle/state.md", stateMd({ base, kind }));
  writeInto(repo, "f.txt", "hello\nworld\n");
  commitAll(repo, "task 1");
  return { repo, runsDir };
}

test("writes a workload after a commit in an active execution cycle", () => {
  const { repo, runsDir } = setup();
  const r = callHook(repo, runsDir);
  assert.strictEqual(r.status, 0);
  const wl = workloads(runsDir, repo);
  assert.strictEqual(wl.length, 1);
  assert.strictEqual(wl[0].requestKind, "feature");
  assert.strictEqual(wl[0].plannedTaskCount, 3);
  assert.ok(wl[0].insertions >= 2);
});

test("writes a workload after a commit made in branch-review (carry-over fix)", () => {
  const { repo, runsDir } = setup();
  // setup() made exactly one commit on top of base, so base is HEAD~1. Rewrite the
  // state file to branch-review — the stage a carry-over fix commits in — keeping that base.
  const base = spawnSync("git", ["-C", repo, "rev-parse", "HEAD~1"], { encoding: "utf8" }).stdout.trim();
  writeInto(repo, ".devcycle/state.md", stateMd({ stage: "branch-review", base }));
  const r = callHook(repo, runsDir);
  assert.strictEqual(r.status, 0);
  const wl = workloads(runsDir, repo);
  assert.strictEqual(wl.length, 1);
  assert.strictEqual(wl[0].requestKind, "feature");
});

test("writes nothing for an audit cycle (GC3)", () => {
  const { repo, runsDir } = setup("audit");
  callHook(repo, runsDir);
  assert.strictEqual(workloads(runsDir, repo).length, 0);
});

test("no-ops when there is no active state file", () => {
  const repo = makeRepo(); const runsDir = makeRepo();
  const r = callHook(repo, runsDir);
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, "");
  assert.strictEqual(workloads(runsDir, repo).length, 0);
});

test("no-ops for a subagent-origin call (agent_type present)", () => {
  const { repo, runsDir } = setup();
  callHook(repo, runsDir, { agent_type: "devcycle:implementer", agent_id: "x1" });
  assert.strictEqual(workloads(runsDir, repo).length, 0);
});

test("writes no phantom zero-diff record before any commit when the recorded base is abbreviated", () => {
  // The real pipeline records an ABBREVIATED base sha (this repo's state.md carries a 7-char
  // sha). A full-string `sha === st.base` compare can never match it, so the phantom-zero guard
  // must normalize the recorded base to a full sha before comparing.
  const repo = makeRepo();
  const full = spawnSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  const base = full.slice(0, 7);
  const runsDir = makeRepo();
  writeInto(repo, ".devcycle/state.md", stateMd({ base }));
  const r = callHook(repo, runsDir);
  assert.strictEqual(r.status, 0);
  assert.strictEqual(workloads(runsDir, repo).length, 0);
});

test("writes a workload after a commit when the recorded base is abbreviated", () => {
  const repo = makeRepo();
  const base = spawnSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim().slice(0, 7);
  sh("git", ["checkout", "-q", "-b", "topic"], { cwd: repo });
  const runsDir = makeRepo();
  writeInto(repo, ".devcycle/state.md", stateMd({ base }));
  writeInto(repo, "f.txt", "hello\nworld\n");
  commitAll(repo, "task 1");
  const r = callHook(repo, runsDir);
  assert.strictEqual(r.status, 0);
  assert.strictEqual(workloads(runsDir, repo).length, 1);
});

test("does not re-write when HEAD and stage are unchanged since the cursor", () => {
  const { repo, runsDir } = setup();
  callHook(repo, runsDir);
  callHook(repo, runsDir);
  assert.strictEqual(workloads(runsDir, repo).length, 1);
});

test("a call that waits while another records this commit does not record it again", async () => {
  const { repo, runsDir } = setup();
  const sha = spawnSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  const cursor = join(repo, ".devcycle", "workload-cursor.json");
  // The input is a file: this process blocks while it holds the lock, so it could not close a pipe.
  writeInto(repo, ".devcycle/input.json", JSON.stringify({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "x" }, cwd: repo }));
  let late;
  withFileLock(cursor, () => {
    const child = spawn(process.execPath, [HOOK], {
      stdio: [openSync(join(repo, ".devcycle", "input.json"), "r"), "ignore", "ignore"],
      env: { ...process.env, DEVCYCLE_RUNS_DIR: runsDir },
    });
    late = new Promise((done) => child.on("close", done));
    sleepSync(1500);
    writeFileSync(cursor, JSON.stringify({ lastHead: sha, lastStage: "execution" }));
  });
  assert.equal(await late, 0);
  assert.deepEqual(workloads(runsDir, repo), []);
});

test("malformed stdin is a silent no-op, exit 0, and writes nothing even in an active cycle", () => {
  const { repo, runsDir } = setup();
  // No JSON cwd survives a parse failure, so the hook would otherwise fall back to the *process's*
  // cwd (QC1/QC2 round-1 fix target) — pin the child's OS-level cwd to the sandboxed active-cycle
  // repo so this proves isolation without depending on, or risking a write into, this real checkout.
  const r = spawnSync("node", [HOOK], { input: "not json", encoding: "utf8", cwd: repo,
    env: { ...process.env, DEVCYCLE_RUNS_DIR: runsDir } });
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, "");
  assert.strictEqual(workloads(runsDir, repo).length, 0);
});

test("derives the base from the default branch's merge-base when the branch line carries no annotation", () => {
  const repo = makeRepo(); const runsDir = makeRepo();
  sh("git", ["checkout", "-q", "-b", "topic"], { cwd: repo });
  writeInto(repo, ".devcycle/state.md", stateMd({ base: null }));
  writeInto(repo, "f.txt", "hello\nworld\n");
  commitAll(repo, "task 1");
  const r = callHook(repo, runsDir);
  assert.strictEqual(r.status, 0);
  const wl = workloads(runsDir, repo);
  assert.strictEqual(wl.length, 1);
  assert.ok(wl[0].insertions >= 2);
  assert.ok(wl[0].filesCreated >= 1, "f.txt (and the untracked state file, which git add -A also stages) count as created");
});

test("without an annotation, HEAD on the default branch itself is a no-op — nothing to measure", () => {
  const repo = makeRepo(); const runsDir = makeRepo();
  writeInto(repo, ".devcycle/state.md", stateMd({ base: null }));
  writeInto(repo, "f.txt", "hello\n");
  commitAll(repo, "on main");
  assert.strictEqual(callHook(repo, runsDir).status, 0);
  assert.strictEqual(workloads(runsDir, repo).length, 0);
});

test("without an annotation, a topic branch at its merge-base is a no-op — no phantom zero-diff record", () => {
  const repo = makeRepo(); const runsDir = makeRepo();
  sh("git", ["checkout", "-q", "-b", "topic"], { cwd: repo });
  writeInto(repo, ".devcycle/state.md", stateMd({ base: null }));
  assert.strictEqual(callHook(repo, runsDir).status, 0);
  assert.strictEqual(workloads(runsDir, repo).length, 0);
});

test("derives the base from the integration branch a topic was cut from, not from the default", () => {
  // `references/branch.md` § "Deriving a branch's file set" → Base takes the merge-base nearest
  // to HEAD, which here is `dev`'s — the topic was cut from it, so no candidate's merge-base is
  // nearer. An integration branch is permanently ahead of the default
  // (squash-merge artifact), so measuring this topic against the default would bill every
  // unreleased integration commit to this cycle instead of the two lines the topic added.
  const repo = makeRepo(); const runsDir = makeRepo();
  sh("git", ["checkout", "-q", "-b", "dev"], { cwd: repo });
  writeInto(repo, "unreleased.txt", "a\nb\nc\n");
  writeInto(repo, ".devcycle/state.md", stateMd({ base: null }));
  commitAll(repo, "unreleased dev work");
  sh("git", ["checkout", "-q", "-b", "topic"], { cwd: repo });
  writeInto(repo, "f.txt", "hello\nworld\n");
  commitAll(repo, "task 1");
  assert.strictEqual(callHook(repo, runsDir).status, 0);
  const wl = workloads(runsDir, repo);
  assert.strictEqual(wl.length, 1);
  // dev..topic is exactly f.txt, added, two lines.
  assert.strictEqual(wl[0].filesChanged, 1);
  assert.strictEqual(wl[0].filesCreated, 1);
  assert.strictEqual(wl[0].insertions, 2);
});

test("derives the base in a clone whose default branch exists only as a remote-tracking ref", () => {
  // A fresh clone with no local branch for the default: `refs/remotes/origin/HEAD` resolves but
  // the bare name it points at does not, so the base must be spelled `origin/<name>`
  // (`references/branch.md` § "Names first: validate, then quote"). Spelling it bare made
  // `git merge-base` fail and the sensor silently record nothing.
  const origin = makeRepo(); const runsDir = makeRepo();
  const repo = join(makeTempDir("devcycle-test-clone-"), "clone");
  sh("git", ["clone", "-q", origin, repo]);
  sh("git", ["checkout", "-q", "-b", "topic"], { cwd: repo });
  sh("git", ["branch", "-q", "-D", "main"], { cwd: repo });
  writeInto(repo, ".devcycle/state.md", stateMd({ base: null }));
  writeInto(repo, "f.txt", "hello\nworld\n");
  commitAll(repo, "task 1");
  assert.strictEqual(callHook(repo, runsDir).status, 0);
  const wl = workloads(runsDir, repo);
  assert.strictEqual(wl.length, 1);
  // origin/main..topic is the state file plus f.txt, both added.
  assert.strictEqual(wl[0].filesChanged, 2);
  assert.strictEqual(wl[0].filesCreated, 2);
});

test("falls back to main when origin/HEAD names a branch this clone cannot resolve", () => {
  // The old `if (!def)` form made the main/master fallback dead code after any successful
  // `symbolic-ref`, so an origin/HEAD pointing at a branch this clone does not carry left the
  // sensor with an unusable base and nothing recorded.
  const repo = makeRepo(); const runsDir = makeRepo();
  sh("git", ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"], { cwd: repo });
  sh("git", ["checkout", "-q", "-b", "topic"], { cwd: repo });
  writeInto(repo, ".devcycle/state.md", stateMd({ base: null }));
  writeInto(repo, "f.txt", "hello\nworld\n");
  commitAll(repo, "task 1");
  assert.strictEqual(callHook(repo, runsDir).status, 0);
  const wl = workloads(runsDir, repo);
  assert.strictEqual(wl.length, 1);
  // main..topic is the state file plus f.txt, both added.
  assert.strictEqual(wl[0].filesChanged, 2);
  assert.strictEqual(wl[0].filesCreated, 2);
});

test("derives the base from the default branch when the topic was cut from it, even beside a diverged integration branch", () => {
  // The mirror of the test above, and the case a fixed candidate order cannot get right: this
  // topic descends from `main`, in a repo that also carries a `dev` that diverged earlier.
  // Preferring `dev` by name measures from the divergence point and bills main's post-divergence
  // release commit to this cycle. Which cut-point a branch descends from is a property of
  // history, so the base is the merge-base NEAREST to HEAD, not the first name that resolves.
  const repo = makeRepo(); const runsDir = makeRepo();
  writeInto(repo, ".devcycle/state.md", stateMd({ base: null }));
  commitAll(repo, "state file on main");
  sh("git", ["checkout", "-q", "-b", "dev"], { cwd: repo });
  writeInto(repo, "unreleased.txt", "a\nb\nc\n");
  commitAll(repo, "unreleased dev work");
  sh("git", ["checkout", "-q", "main"], { cwd: repo });
  writeInto(repo, "released.txt", "x\ny\n");
  commitAll(repo, "release commit on main, after dev diverged");
  sh("git", ["checkout", "-q", "-b", "topic"], { cwd: repo });
  writeInto(repo, "f.txt", "hello\nworld\n");
  commitAll(repo, "task 1");
  assert.strictEqual(callHook(repo, runsDir).status, 0);
  const wl = workloads(runsDir, repo);
  assert.strictEqual(wl.length, 1);
  // main..topic is exactly f.txt, added, two lines. Measuring from merge-base(dev, topic) instead
  // would add released.txt's file and its two lines.
  assert.strictEqual(wl[0].filesChanged, 1);
  assert.strictEqual(wl[0].filesCreated, 1);
  assert.strictEqual(wl[0].insertions, 2);
});

test("without an annotation, HEAD on an integration branch is a no-op — nothing to measure", () => {
  // The default-branch arm of this guard is covered above; this pins the arm the widening added.
  // Nearest-merge-base selection reaches the same no-op independently (HEAD is its own branch's
  // merge-base, so the phantom-zero-diff guard also fires), so what this test pins is the
  // outcome: a commit made while sitting on `dev` records no workload.
  const repo = makeRepo(); const runsDir = makeRepo();
  sh("git", ["checkout", "-q", "-b", "dev"], { cwd: repo });
  writeInto(repo, ".devcycle/state.md", stateMd({ base: null }));
  writeInto(repo, "f.txt", "hello\n");
  commitAll(repo, "on dev");
  assert.strictEqual(callHook(repo, runsDir).status, 0);
  assert.strictEqual(workloads(runsDir, repo).length, 0);
});

// --- the base after a rebase: the branch point nearest to HEAD ---

const git = (repo, ...args) =>
  sh("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo }).trim();
const head = (repo) => git(repo, "rev-parse", "HEAD");
function commitFile(repo, name, lines) {
  writeInto(repo, name, Array.from({ length: lines }, (_, i) => `${name} ${i}\n`).join(""));
  git(repo, "add", name);
  git(repo, "commit", "-q", "-m", `add ${name}`);
}
// A repo on `dev`, cut from main, that ignores the state file, so only the named files are counted.
function devRepo() {
  const repo = makeRepo();
  git(repo, "checkout", "-q", "-b", "dev");
  writeInto(repo, ".gitignore", ".devcycle/\n");
  git(repo, "add", ".gitignore");
  git(repo, "commit", "-q", "-m", "ignore the state directory");
  return { repo, runsDir: makeRepo() };
}
// Runs the sensor and returns [filesChanged, insertions] per workload row.
function measure(repo, runsDir, state) {
  writeInto(repo, ".devcycle/state.md", stateMd(state));
  assert.strictEqual(callHook(repo, runsDir).status, 0);
  return workloads(runsDir, repo).map((w) => [w.filesChanged, w.insertions]);
}

test("after a rebase onto an advanced integration branch the record holds only the branch's own changes", () => {
  const { repo, runsDir } = devRepo();
  const base = head(repo);
  git(repo, "checkout", "-q", "-b", "topic");
  commitFile(repo, "own.txt", 2);
  git(repo, "checkout", "-q", "dev");
  commitFile(repo, "others.txt", 9);
  git(repo, "checkout", "-q", "topic");
  git(repo, "rebase", "-q", "dev");
  assert.deepStrictEqual(measure(repo, runsDir, { base, from: "dev" }), [[1, 2]]);
});

test("a rebase onto the remote copy of the integration branch counts while the local copy is behind", () => {
  const { repo, runsDir } = devRepo();
  const base = head(repo);
  git(repo, "checkout", "-q", "-b", "elsewhere");
  commitFile(repo, "others.txt", 9);
  git(repo, "update-ref", "refs/remotes/origin/dev", "HEAD");
  git(repo, "checkout", "-q", "-b", "topic", "dev");
  commitFile(repo, "own.txt", 2);
  git(repo, "rebase", "-q", "origin/dev");
  assert.deepStrictEqual(measure(repo, runsDir, { base, from: "origin/dev" }), [[1, 2]]);
});

// `topic` is stacked on `parent`, which is cut from dev.
function stackedRepo() {
  const { repo, runsDir } = devRepo();
  git(repo, "checkout", "-q", "-b", "parent");
  commitFile(repo, "parent.txt", 5);
  const base = head(repo);
  git(repo, "checkout", "-q", "-b", "topic");
  commitFile(repo, "own.txt", 2);
  return { repo, runsDir, base };
}

test("a stacked branch does not count its parent's changes", () => {
  const { repo, runsDir, base } = stackedRepo();
  assert.deepStrictEqual(measure(repo, runsDir, { base, from: "parent" }), [[1, 2]]);
});

test("a stacked branch follows its parent when the parent is amended", () => {
  const { repo, runsDir, base } = stackedRepo();
  git(repo, "checkout", "-q", "parent");
  writeInto(repo, "parent.txt", "amended\n");
  git(repo, "commit", "-q", "-a", "--amend", "-m", "parent, amended");
  git(repo, "rebase", "-q", "--onto", "parent", base, "topic");
  assert.deepStrictEqual(measure(repo, runsDir, { base, from: "parent" }), [[1, 2]]);
});

test("a stacked branch moved onto the integration branch after its parent was squash-merged counts only its own changes", () => {
  const { repo, runsDir, base } = stackedRepo();
  git(repo, "checkout", "-q", "dev");
  git(repo, "merge", "-q", "--squash", "parent");
  git(repo, "commit", "-q", "-m", "parent, squashed");
  commitFile(repo, "others.txt", 9);
  git(repo, "rebase", "-q", "--onto", "dev", base, "topic");
  assert.deepStrictEqual(measure(repo, runsDir, { base, from: "parent" }), [[1, 2]]);
});

test("the recorded base is used when no branch gives a branch point", () => {
  const { repo, runsDir } = devRepo();
  git(repo, "checkout", "-q", "-b", "topic");
  git(repo, "branch", "-q", "-D", "dev", "main");
  const base = head(repo);
  commitFile(repo, "own.txt", 2);
  assert.deepStrictEqual(measure(repo, runsDir, { base, from: "gone" }), [[1, 2]]);
});

test("with a recorded base, HEAD on an integration branch records nothing", () => {
  const { repo, runsDir } = devRepo();
  const base = head(repo);
  commitFile(repo, "own.txt", 2);
  assert.deepStrictEqual(measure(repo, runsDir, { base, from: "dev" }), []);
});

test("a topic branch whose commits the integration branch already holds records nothing", () => {
  const { repo, runsDir } = devRepo();
  const base = head(repo);
  git(repo, "checkout", "-q", "-b", "topic");
  commitFile(repo, "own.txt", 2);
  git(repo, "branch", "-q", "-f", "dev", "topic");
  assert.deepStrictEqual(measure(repo, runsDir, { base, from: "dev" }), []);
});

test("a cycle started on a topic branch that already has commits counts only what it added since the recorded base", () => {
  const { repo, runsDir } = devRepo();
  git(repo, "checkout", "-q", "-b", "topic");
  commitFile(repo, "earlier.txt", 400);
  const base = head(repo);
  commitFile(repo, "own.txt", 2);
  assert.deepStrictEqual(measure(repo, runsDir, { base, from: "dev" }), [[1, 2]]);
});

function amendParent(repo) {
  git(repo, "checkout", "-q", "parent");
  writeInto(repo, "parent.txt", "amended\n");
  git(repo, "commit", "-q", "-a", "--amend", "-m", "parent, amended");
}

test("a branch cut from origin/<branch> keeps following that branch after it is amended", () => {
  const { repo, runsDir, base } = stackedRepo();
  amendParent(repo);
  git(repo, "update-ref", "refs/remotes/origin/parent", "HEAD");
  git(repo, "rebase", "-q", "--onto", "parent", base, "topic");
  git(repo, "branch", "-q", "-D", "parent");
  assert.deepStrictEqual(measure(repo, runsDir, { base, from: "origin/parent" }), [[1, 2]]);
});

test("a backticked cut annotation is read like a bare one", () => {
  const { repo, runsDir, base } = stackedRepo();
  assert.deepStrictEqual(measure(repo, runsDir, { base: `\`${base}\``, from: "`parent`" }), [[1, 2]]);
});

test("a stacked branch that merges the integration branch after its parent was squash-merged counts only its own changes", () => {
  // The parent's old tip and the integration branch share no line of history after the squash.
  const { repo, runsDir, base } = stackedRepo();
  git(repo, "checkout", "-q", "dev");
  git(repo, "merge", "-q", "--squash", "parent");
  git(repo, "commit", "-q", "-m", "parent, squashed");
  commitFile(repo, "others.txt", 900);
  git(repo, "checkout", "-q", "topic");
  git(repo, "merge", "-q", "--no-edit", "dev");
  assert.deepStrictEqual(measure(repo, runsDir, { base, from: "parent" }), [[1, 2]]);
});

test("of two unrelated branch points the one with fewer changed lines is taken, whichever is found first", () => {
  // The parent is not merged, so neither point is exact: the recorded base also counts others.txt,
  // and the integration branch point also counts parent.txt.
  const measured = (othersLines) => {
    const { repo, runsDir, base } = stackedRepo();
    git(repo, "checkout", "-q", "dev");
    commitFile(repo, "others.txt", othersLines);
    git(repo, "checkout", "-q", "topic");
    git(repo, "merge", "-q", "--no-edit", "dev");
    return measure(repo, runsDir, { base, from: "parent" });
  };
  assert.deepStrictEqual(measured(1), [[2, 3]]);
  assert.deepStrictEqual(measured(900), [[2, 7]]);
});

test("a default branch named only by init.defaultBranch is shared, so HEAD on it records nothing", () => {
  const repo = makeRepo(); const runsDir = makeRepo();
  git(repo, "config", "init.defaultBranch", "trunk");
  git(repo, "checkout", "-q", "-b", "trunk");
  const base = head(repo);
  commitFile(repo, "own.txt", 2);
  assert.deepStrictEqual(measure(repo, runsDir, { base }), []);
});

test("'nothing to record' is remembered for the same HEAD and stage", () => {
  // A recorded sha the repository no longer holds is an answer too, not a failed call.
  for (const recorded of [null, "deadbeef"]) {
    const { repo, runsDir } = devRepo();
    const base = head(repo);
    git(repo, "checkout", "-q", "-b", "topic");
    commitFile(repo, "own.txt", 2);
    git(repo, "branch", "-q", "-f", "dev", "topic");
    const state = { base: recorded ?? base, from: "dev" };
    assert.deepStrictEqual(measure(repo, runsDir, state), []);
    git(repo, "branch", "-q", "-f", "dev", base); // a second search would now find something
    assert.deepStrictEqual(measure(repo, runsDir, state), [], `recorded ${state.base}: searched again`);
    assert.deepStrictEqual(measure(repo, runsDir, { ...state, stage: "finish" }), [[1, 2]]);
  }
});

test("a failed git call is not remembered as 'nothing to record'", () => {
  const { repo, runsDir } = devRepo();
  const base = head(repo);
  git(repo, "checkout", "-q", "-b", "topic");
  git(repo, "branch", "-q", "-D", "main");
  commitFile(repo, "own.txt", 2);
  // `dev` names a commit the repository does not hold, so its merge-base fails.
  writeInto(repo, ".git/refs/heads/dev", `${"deadbeef".repeat(5)}\n`);
  assert.deepStrictEqual(measure(repo, runsDir, { base: null }), []);
  writeInto(repo, ".git/refs/heads/dev", `${base}\n`);
  assert.deepStrictEqual(measure(repo, runsDir, { base: null }), [[1, 2]]);
});

test("the workload sensor is the one hook no tool call waits for", () => {
  // The guards must answer before the call runs, the leftover sensor prints a report, and the dispatch
  // sensor reads the file the process sensor writes, so only this one may run in the background.
  const { hooks } = JSON.parse(readFileSync(new URL("../../hooks/hooks.json", import.meta.url), "utf8"));
  const background = Object.values(hooks).flat().flatMap((entry) => entry.hooks).filter((hook) => hook.async);
  assert.deepEqual(background.map((hook) => /([\w-]+\.mjs)/.exec(hook.command)[1]), ["workload-sensor.mjs"]);
});

test("a blank stage row is no stage: the text on the next line is not read as its value (#763)", () => {
  const { repo, runsDir } = setup();
  const file = join(repo, ".devcycle/state.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("- stage: execution", "- stage:\nexecution"));
  assert.strictEqual(callHook(repo, runsDir).status, 0);
  assert.deepStrictEqual(workloads(runsDir, repo), []);
});
