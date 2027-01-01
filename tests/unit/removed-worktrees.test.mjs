import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { removedWorktrees } from "../../scripts/removed-worktrees.mjs";
import { gitToplevel, worktreeRoots } from "../../src/core/git-identity.mjs";
import { hashSession, recordPath } from "../../src/core/run-store.mjs";
import { recordWorktrees, recordedWorktrees } from "../../src/core/worktree-record.mjs";
import platform from "../../workflows/lib/platform.js";
import { gitInit, makeRepo, sh } from "./helpers.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/dream.mjs", import.meta.url));

// A repo in a folder of its own, beside which its worktrees and other projects can sit.
function setup() {
  process.env.DEVCYCLE_RUNS_DIR = makeTempDir("removed-runs-");
  const main = realpathSync(makeRepo());
  return { main, place: realpathSync(makeTempDir("removed-place-")), projectsDir: makeTempDir("removed-projects-") };
}

// A session that started in `cwd`, in the folder Claude Code names after `folder`.
function session(s, cwd, id, folder = cwd) {
  const dir = join(s.projectsDir, platform.projectSlug(folder));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`),
    `${JSON.stringify({ type: "summary" })}\n${JSON.stringify({ cwd, timestamp: "2026-08-10T00:00:00Z", type: "user", message: { role: "user", content: "hi" } })}\n`);
  return dir;
}

// What a cycle of `checkout`'s repository leaves in its run records for these sessions.
function ranIn(checkout, ...ids) {
  const file = recordPath(gitToplevel(checkout), "0".repeat(16));
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, ids.map((id) => `${JSON.stringify({ kind: "session", runId: "0".repeat(16), sessionHash: hashSession(id) })}\n`).join(""));
}

const find = (s) => removedWorktrees({ checkout: s.main, liveRoots: worktreeRoots(s.main), projectsDir: s.projectsDir });

function dream(s, cwd, flag) {
  const r = spawnSync(process.execPath, [SCRIPT, flag], { encoding: "utf8", cwd, env: { ...process.env, CLAUDE_DREAM_PROJECTS: s.projectsDir } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

// The sessions a plan made in `cwd` mines, and which lookup found them.
function planned(s, cwd) {
  const m = JSON.parse(dream(s, cwd, "--plan"));
  return { ids: m.sessions.map((x) => x.id).sort(), resolution: m.corpusResolution };
}

// The transcript of an implementer that session `id`, kept in `folder`, dispatched.
function dispatched(folder, id) {
  const agents = join(folder, id, "subagents");
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, "agent-a1.meta.json"), JSON.stringify({ agentType: "devcycle:implementer", description: "Implement Task 1" }));
  writeFileSync(join(agents, "agent-a1.jsonl"), `${JSON.stringify({ type: "assistant", message: { model: "claude-sonnet-5", usage: { input_tokens: 1, output_tokens: 1 } } })}\n`);
}

test("a removed worktree's sessions stay in the plan, and another repo's similar path stays out (#890)", () => {
  const s = setup();
  const [wt, other] = ["wt-a", "wt-a-other"].map((name) => join(s.place, name));
  sh("git", ["worktree", "add", "-q", "-b", "topic", wt], { cwd: s.main });
  session(s, s.main, "in-main");
  session(s, wt, "in-worktree");
  session(s, other, "in-other");
  const plan = () => {
    const r = spawnSync(process.execPath, [SCRIPT, "--plan"], { encoding: "utf8", cwd: s.main, env: { ...process.env, CLAUDE_DREAM_PROJECTS: s.projectsDir } });
    assert.equal(r.status, 0, r.stderr);
    const m = JSON.parse(r.stdout);
    return { ids: m.sessions.map((x) => x.id).sort(), resolution: m.corpusResolution, removed: m.removedWorktrees };
  };
  assert.deepEqual(plan(), { ids: ["in-main", "in-worktree"], resolution: "primary", removed: { folders: 0, leftOut: { folders: 1, sessions: 1 } } });
  sh("git", ["worktree", "remove", "--force", wt], { cwd: s.main });
  assert.deepEqual(plan(), { ids: ["in-main", "in-worktree"], resolution: "primary", removed: { folders: 1, leftOut: { folders: 1, sessions: 1 } } });
});

test("a worktree removed before it was recorded is found by its sessions' run records, and its path is given back", () => {
  const s = setup();
  const gone = join(s.place, "gone");
  const dir = session(s, gone, "ran");
  session(s, gone, "no-cycle");
  session(s, join(s.place, "stranger"), "foreign");
  ranIn(s.main, "ran");
  assert.deepEqual(find(s), { folders: [dir], paths: [gone], leftOut: { folders: 1, sessions: 1 } });
});

test("a plan records the worktrees it found, so a later one needs no run record", () => {
  const s = setup();
  const gone = join(s.place, "gone");
  session(s, s.main, "in-main");
  session(s, gone, "ran");
  ranIn(s.main, "ran");
  const r = spawnSync(process.execPath, [SCRIPT, "--plan"], { encoding: "utf8", cwd: s.main, env: { ...process.env, CLAUDE_DREAM_PROJECTS: s.projectsDir } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(recordedWorktrees(s.main), [gone]);
});

test("the routing advisories count a removed worktree's dispatches", () => {
  const s = setup();
  const gone = join(s.place, "gone");
  session(s, s.main, "in-main");
  dispatched(session(s, gone, "ran"), "ran");
  recordWorktrees(s.main, [gone]);
  assert.match(dream(s, s.main, "--routing-advisories"), /^Implementer transcripts found: 1 /m);
});

test("a folder is not taken when its path now belongs to another repo, whatever names it", () => {
  const s = setup();
  const other = realpathSync(makeRepo());
  session(s, other, "ran");
  ranIn(s.main, "ran");
  assert.deepEqual(find(s).folders, []);
  recordWorktrees(s.main, [other]);
  assert.deepEqual(find(s).folders, []);
});

test("a plain folder at a removed worktree's path is taken only when the worktree record holds it", () => {
  const s = setup();
  const leftover = join(s.place, "leftover");
  mkdirSync(leftover);
  const dir = session(s, leftover, "ran");
  session(s, leftover, "private-notes");
  ranIn(s.main, "ran");
  assert.deepEqual(find(s), { folders: [], paths: [], leftOut: { folders: 0, sessions: 0 } });
  recordWorktrees(s.main, [leftover]);
  assert.deepEqual(find(s), { folders: [dir], paths: [leftover], leftOut: { folders: 0, sessions: 0 } });
});

test("a plain folder that holds the checkout is no worktree of it, since other projects sit there too", () => {
  const s = setup();
  session(s, dirname(s.main), "ran");
  ranIn(s.main, "ran");
  recordWorktrees(s.main, [dirname(s.main)]);
  assert.deepEqual(find(s).folders, []);
});

test("a recorded folder goes to another repo once that repo's run records claim as many of its sessions", () => {
  const s = setup();
  const other = realpathSync(makeRepo());
  const reused = join(s.place, "reused");
  recordWorktrees(s.main, [reused]);
  const dir = session(s, reused, "ours-1");
  for (const id of ["theirs-1", "theirs-2"]) session(s, reused, id);
  assert.deepEqual(find(s).folders, [dir]);
  ranIn(s.main, "ours-1");
  assert.deepEqual(find(s).folders, [dir]);
  ranIn(other, "theirs-1");
  assert.deepEqual(find(s), { folders: [], paths: [], leftOut: { folders: 1, sessions: 3 } });
});

test("a recorded folder stays while our run records claim more of its sessions than another repo's do", () => {
  const s = setup();
  const other = realpathSync(makeRepo());
  const reused = join(s.place, "reused");
  recordWorktrees(s.main, [reused]);
  const dir = session(s, reused, "ours-1");
  for (const id of ["ours-2", "theirs-1"]) session(s, reused, id);
  ranIn(s.main, "ours-1", "ours-2");
  ranIn(other, "theirs-1");
  assert.deepEqual(find(s).folders, [dir]);
  session(s, reused, "theirs-2");
  ranIn(other, "theirs-2");
  assert.deepEqual(find(s).folders, []);
});

test("a recorded folder another repo's worktree record names too is kept out until our run records claim one of its sessions", () => {
  const s = setup();
  const other = realpathSync(makeRepo());
  recordWorktrees(s.main, [join(s.place, "app-v2")]);
  const dir = session(s, join(s.place, "app_v2"), "one");
  recordWorktrees(other, [join(s.place, "unrelated")]);
  assert.deepEqual(find(s).folders, [dir]);
  recordWorktrees(other, [join(s.place, "app_v2")]);
  assert.deepEqual(find(s).folders, []);
  ranIn(s.main, "one");
  assert.deepEqual(find(s).folders, [dir]);
});

test("a folder two repos' run records name goes to the one that names more of its sessions, and to none on a tie", () => {
  const s = setup();
  const other = { ...s, main: realpathSync(makeRepo()) };
  const dir = session(s, join(s.place, "gone"), "one");
  session(s, join(s.place, "gone"), "two");
  ranIn(s.main, "one");
  ranIn(other.main, "two");
  assert.deepEqual([find(s).folders, find(other).folders], [[], []]);
  ranIn(s.main, "two");
  assert.deepEqual([find(s).folders, find(other).folders], [[dir], []]);
});

test("a folder is never named after a session that started elsewhere", () => {
  const s = setup();
  session(s, s.main, "moved", join(s.place, "gone"));
  ranIn(s.main, "moved");
  assert.deepEqual(find(s), { folders: [], paths: [], leftOut: { folders: 0, sessions: 0 } });
});

test("a project beside the main checkout is not counted as left out", () => {
  const s = setup();
  session(s, join(dirname(s.main), "unrelated-project"), "u");
  session(s, join(s.main, "packages", "a"), "in-subfolder");
  assert.deepEqual(find(s).leftOut, { folders: 1, sessions: 1 });
});

test("the folder of a worktree no session ran in is no place to look for others, such as the temp folder of a proof", () => {
  const s = setup();
  sh("git", ["worktree", "add", "-q", "--detach", join(s.place, "proof")], { cwd: s.main });
  session(s, join(s.place, "someone-elses"), "x");
  assert.deepEqual(find(s).leftOut, { folders: 0, sessions: 0 });
});

test("a removed worktree's sessions do not hide that the live checkout's own were not found", () => {
  const s = setup();
  const gone = join(s.place, "gone");
  recordWorktrees(s.main, [gone]);
  session(s, gone, "in-gone");
  session(s, s.main, "in-moved", "/moved/main");
  const r = spawnSync(process.execPath, [SCRIPT, "--plan"], { encoding: "utf8", cwd: s.main, env: { ...process.env, CLAUDE_DREAM_PROJECTS: s.projectsDir } });
  assert.equal(r.status, 0, r.stderr);
  const m = JSON.parse(r.stdout);
  assert.equal(m.corpusResolution, "fallback");
  assert.deepEqual(m.sessions.map((x) => x.id).sort(), ["in-gone", "in-moved"]);
});

// A superproject with two submodules. Git keeps both under its `.git/modules`, so their run records are one.
function submodules() {
  const s = setup();
  const superproject = realpathSync(makeRepo());
  const [one, two] = ["one", "two"].map((name) => {
    sh("git", ["-c", "protocol.file.allow=always", "submodule", "add", "-q", s.main, name], { cwd: superproject });
    return join(superproject, name);
  });
  return { ...s, main: one, sibling: two };
}

test("in a submodule, a sibling submodule's folder is not taken, and the submodule's own worktree record is read", () => {
  const s = submodules();
  const own = session(s, s.main, "ours");
  session(s, s.sibling, "theirs");
  ranIn(s.main, "ours", "theirs");
  assert.deepEqual(find(s).folders, [own]);
  const gone = join(s.place, "gone");
  const recorded = session(s, gone, "in-gone");
  recordWorktrees(s.main, [gone]);
  assert.deepEqual(find(s).folders.sort(), [own, recorded].sort());
});

test("a plan made in a submodule mines the sessions of its checkout, which git does not list, and no sibling's", () => {
  const s = submodules();
  session(s, s.main, "ours");
  session(s, s.sibling, "theirs");
  assert.deepEqual(planned(s, s.main), { ids: ["ours"], resolution: "primary" });
  const linked = join(s.place, "linked");
  sh("git", ["worktree", "add", "-q", "-b", "topic", linked], { cwd: s.main });
  session(s, linked, "in-linked");
  for (const cwd of [s.main, linked]) assert.deepEqual(planned(s, cwd), { ids: ["in-linked", "ours"], resolution: "primary" });
});

test("the routing advisories made in a submodule count the dispatches of its own checkout", () => {
  const s = submodules();
  dispatched(session(s, s.main, "ours"), "ours");
  assert.match(dream(s, s.main, "--routing-advisories"), /^Implementer transcripts found: 1 /m);
});

test("a plan made in a checkout whose git directory is elsewhere mines that checkout's sessions", () => {
  const s = setup();
  const [apart, linked] = ["apart", "linked"].map((name) => join(s.place, name));
  mkdirSync(apart);
  gitInit(apart, [`--separate-git-dir=${join(s.place, "store")}`]);
  sh("git", ["commit", "--allow-empty", "-qm", "c"], { cwd: apart });
  sh("git", ["worktree", "add", "-q", "-b", "topic", linked], { cwd: apart });
  session(s, apart, "ours");
  session(s, linked, "in-linked");
  assert.deepEqual(planned(s, apart), { ids: ["in-linked", "ours"], resolution: "primary" });
});

test("the folder holding a bare repository is no checkout of it, so a plan leaves its sessions out", () => {
  const s = setup();
  const [bare, linked] = ["repo.git", "linked"].map((name) => join(s.place, name));
  sh("git", ["clone", "-q", "--bare", s.main, bare]);
  sh("git", ["worktree", "add", "-q", linked, "main"], { cwd: bare });
  session(s, s.place, "beside-it");
  session(s, linked, "in-linked");
  assert.deepEqual(planned(s, linked), { ids: ["in-linked"], resolution: "primary" });
});

test("a plan made in a submodule reads the memory store of the submodule's checkout", () => {
  const s = submodules();
  const config = makeTempDir("removed-config-");
  const memory = join(config, "projects", platform.projectSlug(s.main), "memory");
  mkdirSync(memory, { recursive: true });
  writeFileSync(join(memory, "a.md"), "a\n");
  const r = spawnSync(process.execPath, [SCRIPT, "--plan"], { encoding: "utf8", cwd: s.main,
    env: { ...process.env, CLAUDE_DREAM_PROJECTS: s.projectsDir, CLAUDE_CONFIG_DIR: config } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).memory?.files, ["a.md"]);
});

test("a plan made in a submodule lists the archives of the submodule's checkout, a linked worktree's copy there", () => {
  const s = submodules();
  const linked = join(s.place, "linked");
  sh("git", ["worktree", "add", "-q", "-b", "topic", linked], { cwd: s.main });
  const archive = (checkout, name, ledger) => {
    mkdirSync(join(checkout, ".devcycle", name), { recursive: true });
    writeFileSync(join(checkout, ".devcycle", name, "ledger.md"), ledger);
  };
  archive(s.main, "archive-2026-08-02-x", "main\n");
  archive(linked, "archive-2026-08-02-y", "main\n");
  archive(linked, "archive-2026-08-03-x", "linked\n");
  for (const cwd of [s.main, linked]) {
    const r = spawnSync(process.execPath, [SCRIPT, "--plan"], { encoding: "utf8", cwd, env: { ...process.env, CLAUDE_DREAM_PROJECTS: s.projectsDir } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).archives.map((a) => [a.date, platform.projectSlug(a.checkout)]),
      [["2026-08-03", platform.projectSlug(linked)], ["2026-08-02", platform.projectSlug(s.main)]]);
  }
});
