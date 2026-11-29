import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { sh, writeInto, cleanEnv, behindClone } from "./helpers.mjs";
import { runShow } from "../../scripts/issue-triage.mjs";
import { normaliseAnchor } from "../../scripts/issue-triage-data.mjs";
import { createTriageGit } from "../../scripts/issue-triage-git.mjs";

const SCRIPT = join(process.cwd(), "scripts/issue-triage.mjs");
const block = (data) => "# Triage\n\nprose\n\n```issue-triage-data\n" + JSON.stringify(data, null, 2) + "\n```\n";
const v2 = {
  version: 2, generatedAt: "2026-11-28T18:00:00Z", repo: "o/r", branch: "dev", commit: "abc1234", base: "origin/dev", behind: 0,
  total: 2, fetched: 2, roadmap: "none", nextCluster: 6,
  issues: [
    { number: 419, title: "launch", updatedAt: "2026-11-27T10:00:00Z", impact: "high", severity: "medium", clusters: ["C2", "C3"], fixedBy: null, outcome: "open", seenFixes: [] },
    { number: 478, title: "hygiene", updatedAt: "2026-11-26T09:00:00Z", impact: "medium", severity: "low", clusters: ["C3"], fixedBy: "e8ab1c6", outcome: "partial", seenFixes: ["e8ab1c6"] },
  ],
  fragments: [
    { id: "419.1", issue: 419, kind: "bug", claim: "launch races", anchors: ["scripts/on-device-launch.mjs"], verdict: "verified", commit: "abc1234", fixedBy: null },
    { id: "419.2", issue: 419, kind: "refactor", claim: "docs drift", anchors: ["scripts/on-device-launch.mjs", "docs/on-device.md"], verdict: "unverified", commit: "abc1234", fixedBy: null },
    { id: "478.1", issue: 478, kind: "feature", claim: "sweep D", anchors: ["scripts/maintain.mjs"], verdict: "verified", commit: "abc1234", fixedBy: null },
  ],
  clusters: [
    { id: "C2", title: "Launch fixes", fragments: ["419.1"], issues: [419], dependsOn: [], status: "open", summary: "fix the race", task: "Fix the launch race" },
    { id: "C3", title: "Docs and sweep", fragments: ["419.2", "478.1"], issues: [419, 478], dependsOn: ["C2"], status: "open", summary: "docs", task: "Update the docs" },
    { id: "C5", title: "Old work", fragments: [], issues: [], dependsOn: [], status: "done", summary: "s", task: "t" },
  ],
};
const v1 = {
  version: 1, repo: "o/r", branch: "dev", commit: "abc1234", total: 1, fetched: 1, roadmap: "none",
  issues: [{ number: 419, title: "launch", impact: "high", severity: "medium", cluster: 2, fixedBy: null }],
  clusters: [{ id: 2, title: "launch fixes", issues: [419] }],
};
function fakeGit(over = {}) {
  const calls = [];
  const methods = {
    roots: () => ({ main: "/nowhere", checkout: "/nowhere" }),
    currentBranch: () => null,
    comparisonBase: (branches) => ({ base: `origin/${branches.find(Boolean)}` }),
    behind: () => ({ behind: 3 }),
    changedFiles: () => ({ files: ["scripts/on-device-launch.mjs", "README.md"] }),
    closedSince: () => ({ numbers: [5, 419], capped: false }),
    ...over,
  };
  const git = Object.fromEntries(Object.entries(methods).map(([k, f]) => [k, (...a) => { calls.push(k); return f(...a); }]));
  return { git, calls };
}
function reportAt(data, name = "2026-11-28-issue-triage.md") {
  const dir = makeTempDir("triage-show-");
  writeFileSync(join(dir, name), block(data));
  return { dir, path: join(dir, name) };
}

test("show lists the open clusters under a staleness header, and writes nothing", () => {
  const { dir, path } = reportAt(v2);
  const before = readdirSync(dir);
  const { git, calls } = fakeGit();
  assert.equal(runShow(["--report", path], { cwd: dir, git }), [
    "report abc1234 is 3 commits behind origin/dev",
    "closed since: #419",
    "",
    "C2 Launch fixes — issues #419",
    "C3 Docs and sweep — issues #419, #478 — depends on C2",
    "done: C5",
    "",
  ].join("\n"));
  assert.deepEqual(readdirSync(dir), before);
  assert.equal(calls.filter((c) => c === "closedSince").length, 1);
});

test("show C<n> prints the task text, dependencies, outcomes, changed anchors and overlap", () => {
  const { dir, path } = reportAt(v2);
  const out = runShow(["c3", "--report", path], { cwd: dir, git: fakeGit().git });
  assert.equal(out.split("\n\n")[1], [
    "C3 Docs and sweep",
    "depends on: C2",
    "issues: #419 open, #478 partial",
    "summary: docs",
    "task text:",
    "Update the docs",
    "anchors changed since abc1234: scripts/on-device-launch.mjs",
    "shares files with C2: scripts/on-device-launch.mjs",
    "",
  ].join("\n"));
  assert.match(runShow(["C2", "--report", path], { cwd: dir, git: fakeGit().git }), /\ndepends on: none\n[\s\S]*\nshares files with C3: scripts\/on-device-launch\.mjs\n$/);
});

test("a version 1 report answers a lookup with the task text and anchors reported absent", () => {
  const { dir, path } = reportAt(v1, "2026-11-01-issue-triage.md");
  const out = runShow(["C2", "--report", path], { cwd: dir, git: fakeGit().git });
  assert.match(out, /\ntask text: absent \(version 1 report\)\n/);
  assert.match(out, /\nanchors changed since abc1234: unavailable \(version 1 report\)\n/);
  assert.match(out, /\nsummary: absent\n/);
  assert.match(out, /\nshares files with: none\n$/);
  assert.throws(() => runShow(["C2", "--kickoff", "--report", path], { cwd: dir, git: fakeGit().git }), /C2 has no task text \(version 1 report\)/);
});

test("each header part degrades to a named reason", () => {
  const { dir, path } = reportAt(v2);
  const out = runShow(["--report", path], { cwd: dir, git: fakeGit({
    behind: () => ({ behind: null, reason: "git rev-list: bad revision" }),
    closedSince: () => ({ numbers: null, reason: "gh issue list: HTTP 401" }),
  }).git });
  assert.match(out, /^report abc1234: behind unavailable \(git rev-list: bad revision\)\nclosed since: unavailable \(gh issue list: HTTP 401\)\n\n/);
  const nobase = runShow(["--report", path], { cwd: dir, git: fakeGit({
    comparisonBase: () => ({ base: null, reason: "no origin/dev and no origin/HEAD" }),
    behind: () => ({ behind: 1 }),
    closedSince: () => ({ numbers: Array.from({ length: 1000 }, (_, i) => i + 1), capped: true }),
  }).git });
  assert.match(nobase, /^report abc1234: behind unavailable \(no origin\/dev and no origin\/HEAD\)\nclosed since: #419, #478 \(capped at 1000, may be incomplete\)\n/);
  const undated = reportAt({ ...v1, repo: "o/r" }, "notes.md");
  assert.match(runShow(["--report", undated.path], { cwd: undated.dir, git: fakeGit().git }), /\nclosed since: unavailable \(report has no date\)\n/);
  const norepo = reportAt({ ...v2, repo: null });
  const counted = fakeGit();
  assert.match(runShow(["--report", norepo.path], { cwd: norepo.dir, git: counted.git }), /\nclosed since: unavailable \(report has no repo\)\n/);
  assert.equal(counted.calls.includes("closedSince"), false);
});

test("--kickoff prints the prefixed task and a worktree name, with no git or gh call", () => {
  const { dir, path } = reportAt(v2);
  const { git, calls } = fakeGit();
  assert.equal(runShow(["C3", "--kickoff", "--report", path], { cwd: dir, git }), "/devcycle:cycle Update the docs\nworktree: triage-c3-docs-and-sweep\n");
  assert.deepEqual(calls, []);
  const long = reportAt({ ...v2, clusters: [{ ...v2.clusters[0], id: "C14", title: "Fix: the on-device launcher's race, and its many follow-ups!" }] });
  assert.equal(runShow(["C14", "--kickoff", "--report", long.path], { cwd: long.dir, git }).split("\n")[1], "worktree: triage-c14-fix-the-on-device-launcher-s-race-and-it");
});

test("show names what it cannot find", () => {
  const { dir, path } = reportAt(v2);
  const { git } = fakeGit();
  assert.throws(() => runShow(["C9", "--report", path], { cwd: dir, git }), /^Error: no cluster C9 in 2026-11-28-issue-triage\.md$/);
  assert.throws(() => runShow(["--kickoff", "--report", path], { cwd: dir, git }), /--kickoff needs a cluster id/);
  const empty = makeTempDir("triage-show-");
  assert.throws(() => runShow([], { cwd: empty, git: fakeGit({ roots: () => ({ main: empty, checkout: empty }) }).git }), /no triage report found; pass --report <path>/);
  writeFileSync(join(empty, "x.md"), "# prose only\n");
  assert.throws(() => runShow(["--report", join(empty, "x.md")], { cwd: empty, git }), /x\.md has no readable issue-triage-data block/);
});

test("show against a real repo makes exactly one gh call and counts the behind commits", () => {
  const { clone } = behindClone();
  const commit = sh("git", ["-C", clone, "rev-parse", "--short", "HEAD"], { env: cleanEnv() }).trim();
  const report = { ...v2, branch: "main", commit, issues: [{ ...v2.issues[0], number: 7, clusters: ["C1"] }], fragments: [{ ...v2.fragments[0], issue: 7, anchors: ["scripts/b.mjs"] }],
    clusters: [{ id: "C1", title: "B", fragments: ["419.1"], issues: [7], dependsOn: [], status: "open", summary: "s", task: "t" }] };
  writeInto(clone, "notes/2026-11-28-issue-triage.md", block(report));
  const gh = [];
  const run = (cmd, args, opts) => cmd === "gh" ? (gh.push(args), { status: 0, stdout: JSON.stringify([{ number: 7 }]), stderr: "" }) : spawnSync(cmd, args, opts);
  const git = createTriageGit({ cwd: clone, env: cleanEnv(), run });
  const out = runShow(["C1", "--report", "notes/2026-11-28-issue-triage.md"], { cwd: clone, git });
  assert.match(out, new RegExp(`^report ${commit} is 1 commit behind origin/main\nclosed since: #7\n`));
  assert.match(out, new RegExp(`\nanchors changed since ${commit}: scripts/b\\.mjs\n`));
  assert.equal(gh.length, 1);
});

test("the CLI wires show and lists it among the verbs", () => {
  const { dir, path } = reportAt(v2);
  const kick = spawnSync(process.execPath, [SCRIPT, "show", "C2", "--kickoff", "--report", path], { cwd: dir, encoding: "utf8", env: cleanEnv() });
  assert.equal(kick.status, 0, kick.stderr);
  assert.equal(kick.stdout, "/devcycle:cycle Fix the launch race\nworktree: triage-c2-launch-fixes\n");
  const bad = spawnSync(process.execPath, [SCRIPT, "close"], { cwd: dir, encoding: "utf8", env: cleanEnv() });
  assert.match(bad.stderr, /\| show\b/);
});

test("the anchors-changed line reads every anchor spelling through the shared normaliser", () => {
  const shown = {
    "scripts/on-device-launch.mjs:42": "scripts/on-device-launch.mjs",
    "./scripts/on-device-launch.mjs": "scripts/on-device-launch.mjs",
    "scripts/on-device-launch.mjs#L4": "scripts/on-device-launch.mjs",
    "scripts/": "scripts/",
    "docs/": "none",
  };
  for (const [anchor, line] of Object.entries(shown)) {
    const { dir, path } = reportAt({ ...v2, fragments: v2.fragments.map((f) => (f.id === "419.1" ? { ...f, anchors: [anchor] } : f)) });
    const out = runShow(["C2", "--report", path], { cwd: dir, git: fakeGit().git });
    assert.ok(out.split("\n").includes(`anchors changed since abc1234: ${line}`), `${anchor}: ${out}`);
    if (line !== "none") assert.equal(normaliseAnchor(anchor), line, "the line is the shared export's reading");
  }
});
