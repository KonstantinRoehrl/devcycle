import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { sh, cleanEnv, behindClone, commitAll, writeInto } from "./helpers.mjs";
import { carryForward, normaliseTriageData, renderDelta } from "../../scripts/issue-triage-data.mjs";
import { runShow } from "../../scripts/issue-triage.mjs";
import { createTriageGit } from "../../scripts/issue-triage-git.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/issue-triage.mjs", import.meta.url));
const run = (cwd, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8", env: cleanEnv() });
const block = (data) => "# Triage\n\n```issue-triage-data\n" + JSON.stringify(data, null, 2) + "\n```\n";
const header = { generatedAt: "2026-11-29T08:00:00Z", repo: "o/r", branch: "dev", commit: "d00d001", base: "origin/dev", behind: 0, total: 3, fetched: 3, roadmap: "docs/roadmap.md" };
const nothing = () => new Set();

const raw2 = {
  version: 2, generatedAt: "2026-11-28T18:00:00Z", repo: "o/r", branch: "dev", commit: "c0ffee1", base: "origin/dev", behind: 0,
  total: 4, fetched: 4, roadmap: "docs/roadmap.md", nextCluster: 33,
  issues: [
    { number: 419, title: "launch", updatedAt: "2026-11-27T10:00:00Z", impact: "high", severity: "medium", clusters: ["C2"], fixedBy: null, outcome: "open", seenFixes: [] },
    { number: 478, title: "hygiene", updatedAt: "2026-11-26T09:00:00Z", impact: "medium", severity: "low", clusters: ["C3"], fixedBy: "e8ab1c6", outcome: "partial", seenFixes: ["e8ab1c6"] },
    { number: 500, title: "notes", updatedAt: "2026-11-25T09:00:00Z", impact: "low", severity: "low", clusters: ["C3"], fixedBy: null, outcome: "open", seenFixes: [] },
    { number: 510, title: "old", updatedAt: "2026-11-20T09:00:00Z", impact: "low", severity: "low", clusters: ["C31"], fixedBy: null, outcome: "open", seenFixes: [] },
  ],
  fragments: [
    { id: "419.1", issue: 419, kind: "bug", claim: "launch races", anchors: ["scripts/launch.mjs"], verdict: "verified", commit: "c0ffee1", fixedBy: null },
    { id: "478.1", issue: 478, kind: "feature", claim: "sweep D", anchors: ["scripts/maintain.mjs"], verdict: "verified", commit: "c0ffee1", fixedBy: null },
    { id: "478.2", issue: 478, kind: "feature", claim: "sweep C", anchors: ["scripts/maintain.mjs"], verdict: "fixed", commit: "c0ffee1", fixedBy: "e8ab1c6" },
    { id: "500.1", issue: 500, kind: "refactor", claim: "wording", anchors: [], verdict: "unverified", commit: "c0ffee1", fixedBy: null },
    { id: "510.1", issue: 510, kind: "bug", claim: "old bug", anchors: ["scripts/old.mjs"], verdict: "verified", commit: "c0ffee1", fixedBy: null },
  ],
  clusters: [
    { id: "C2", title: "Launch", fragments: ["419.1"], issues: [419], dependsOn: [], status: "open", summary: "s2", task: "t2" },
    { id: "C3", title: "Hygiene", fragments: ["478.1", "500.1"], issues: [478, 500], dependsOn: ["C2"], status: "open", summary: "s3", task: "t3" },
    { id: "C30", title: "Shipped", fragments: ["499.1"], issues: [499], dependsOn: [], status: "done", summary: "s30", task: "t30" },
    { id: "C31", title: "Old", fragments: ["510.1"], issues: [510], dependsOn: [], status: "open", summary: "s31", task: "t31" },
  ],
};
const prev2 = normaliseTriageData(raw2);
const intakeOf = (over = {}) =>
  [419, 478, 500].map((n) => {
    const p = raw2.issues.find((i) => i.number === n);
    return { number: n, title: p.title, url: "u", body: "", updatedAt: p.updatedAt, tracked: false, ...over[n] };
  });
const carry = (over) => carryForward({ previous: prev2, intake: intakeOf(), scan: [], changedSince: nothing, header, ...over });
const byNumber = (draft) => Object.fromEntries(draft.issues.map((i) => [i.number, i]));

test("only the issue whose updatedAt changed is flagged, and the delta re-ranks no other", () => {
  const draft = carry({ intake: intakeOf({ 419: { updatedAt: "2026-11-29T07:00:00Z" } }) });
  const is = byNumber(draft);
  assert.deepEqual(draft.issues.map((i) => [i.number, i.needsRank]), [[419, true], [478, false], [500, false]]);
  assert.deepEqual([is[419].impact, is[419].severity, is[419].outcome, is[419].needsDecompose], [null, null, "open", true]);
  assert.deepEqual([is[478].impact, is[478].outcome, is[478].fixedBy, is[478].needsDecompose], ["medium", "partial", "e8ab1c6", false]);
  assert.deepEqual(draft.fragments.map((f) => [f.id, f.reverify]), [["478.1", false], ["478.2", false], ["500.1", false]]);
  const ranked = { ...draft, issues: draft.issues.map((i) => (i.number === 419 ? { ...i, impact: "low", severity: "low" } : i)) };
  assert.match(renderDelta("p.md", prev2, ranked), /### Re-ranked \(1\)\n- #419 launch: impact high → low, severity medium → low\n/);
});

test("a finished cluster keeps its id as done, a done one is dropped, and nothing is renumbered", () => {
  const draft = carry();
  assert.deepEqual(draft.clusters.map((c) => [c.id, c.status, c.stale]), [["C2", "open", false], ["C3", "open", false], ["C31", "done", undefined]]);
  const c3 = draft.clusters[1];
  assert.deepEqual([c3.fragments, c3.issues, c3.dependsOn, c3.summary, c3.task], [["478.1", "500.1"], [478, 500], ["C2"], "s3", "t3"]);
  assert.equal(draft.nextCluster, 33);
  assert.deepEqual(draft.issues.map((i) => [i.number, i.clusters]), [[419, ["C2"]], [478, ["C3"]], [500, ["C3"]]]);
  assert.match(renderDelta("p.md", prev2, draft), /### Clusters finished \(1\)\n- C31 Old\n/);
  const flagged = carry({ intake: intakeOf({ 419: { updatedAt: null } }) });
  assert.deepEqual([flagged.clusters[0].stale, flagged.clusters[0].fragments, byNumber(flagged)[419].clusters], [true, [], []]);
});

test("a changed anchor flags its issue, an unknown change set flags every anchored issue, anchor-less issues ride on updatedAt", () => {
  const maintain = byNumber(carry({ changedSince: () => new Set(["scripts/maintain.mjs"]) }));
  assert.deepEqual([maintain[419].needsRank, maintain[478].needsRank, maintain[500].needsRank], [false, true, false]);
  const unknown = byNumber(carry({ changedSince: () => null }));
  assert.deepEqual([unknown[419].needsRank, unknown[478].needsRank, unknown[500].needsRank], [true, true, false]);
  const older = normaliseTriageData({ ...raw2, fragments: raw2.fragments.map((f) => (f.id === "419.1" ? { ...f, commit: "0ld0001" } : f)) });
  const draft = carry({ previous: older, changedSince: (c) => (c === "0ld0001" ? new Set(["scripts/launch.mjs"]) : new Set()) });
  assert.equal(byNumber(draft)[419].needsRank, false);
  assert.deepEqual(draft.fragments.find((f) => f.id === "419.1").reverify, true);
});

test("scan hits become candidates unless already judged, and keep a low-ranked issue's rank", () => {
  const scan = [
    { number: 478, subjects: [{ sha: "e8ab1c6f", subject: "feat: sweep C (#478)" }, { sha: "abc9999", subject: "feat: sweep D (#478)" }], missingAnchors: [] },
    { number: 500, subjects: [{ sha: "1234567", subject: "docs: notes (#500)" }], missingAnchors: ["docs/new.md"] },
  ];
  const is = byNumber(carry({ scan }));
  assert.deepEqual(is[478].candidates, [{ sha: "abc9999", subject: "feat: sweep D (#478)" }]);
  assert.deepEqual([is[500].candidates.map((s) => s.sha), is[500].missingAnchors, is[500].impact, is[500].needsRank], [["1234567"], ["docs/new.md"], "low", false]);
  assert.deepEqual(is[419].candidates, []);
});

test("a first run flags every issue, starts ids at 1 and still attaches candidates", () => {
  const scan = [{ number: 478, subjects: [{ sha: "e8ab1c6", subject: "x (#478)" }], missingAnchors: [] }];
  const draft = carry({ previous: null, scan, changedSince: () => assert.fail("no previous commit to diff") });
  assert.deepEqual(draft.issues.map((i) => [i.needsRank, i.needsDecompose]), [[true, true], [true, true], [true, true]]);
  assert.deepEqual([draft.fragments, draft.clusters, draft.nextCluster], [[], [], 1]);
  assert.deepEqual(byNumber(draft)[478].candidates.map((s) => s.sha), ["e8ab1c6"]);
  assert.deepEqual(Object.keys(draft).slice(0, 11), ["version", "generatedAt", "repo", "branch", "commit", "base", "behind", "total", "fetched", "roadmap", "nextCluster"]);
});

test("a version 1 previous over-flags by day once, and its clusters are carried stale", () => {
  const raw1 = {
    version: 1, repo: "o/r", branch: "dev", commit: "abc1234", total: 2, fetched: 2, roadmap: "none",
    issues: [
      { number: 419, title: "launch", impact: "high", severity: "medium", cluster: 2, fixedBy: null },
      { number: 420, title: "probe", impact: "low", severity: "low", cluster: 32, fixedBy: null },
    ],
    clusters: [{ id: 2, title: "launch fixes", issues: [419] }, { id: 32, title: "probe", issues: [420] }],
  };
  const prev1 = normaliseTriageData(raw1, { fileName: "2026-11-01-issue-triage.md" });
  const intake = [
    { number: 419, title: "launch", url: "u", body: "", updatedAt: "2026-10-31T23:00:00Z", tracked: false },
    { number: 420, title: "probe", url: "u", body: "", updatedAt: "2026-11-01T00:00:01Z", tracked: true },
  ];
  const draft = carry({ previous: prev1, intake });
  const is = byNumber(draft);
  assert.deepEqual([is[419].needsRank, is[419].impact, is[419].needsDecompose], [false, "high", true]);
  assert.deepEqual([is[420].needsRank, is[420].tracked], [true, true]);
  assert.deepEqual(draft.clusters.map((c) => [c.id, c.status, c.stale, c.issues, c.fragments]), [["C2", "open", true, [419], []], ["C32", "open", true, [420], []]]);
  const closed = carry({ previous: prev1, intake: [intake[0]] });
  assert.deepEqual(closed.clusters.map((c) => [c.id, c.status]), [["C2", "open"], ["C32", "done"]]);
  assert.equal(closed.nextCluster, 33);
});

const write = (dir, name, text) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), text);
  return join(dir, name);
};

test("carry reads the previous report, scans and diffs at the base, and writes the draft", () => {
  const { clone } = behindClone();
  const head = sh("git", ["-C", clone, "rev-parse", "--short", "HEAD"], { env: cleanEnv() }).trim();
  const dir = makeTempDir("triage-carry-");
  const intake = write(dir, "intake.json", JSON.stringify({
    available: true, target: "o/r", counts: { total: 2, fetched: 2 },
    issues: [
      { number: 7, title: "a", url: "u", body: "", updatedAt: "2026-11-27T00:00:00Z", tracked: false },
      { number: 8, title: "b", url: "u", body: "", updatedAt: "2026-11-27T00:00:00Z", tracked: false },
    ],
  }));
  const previous = write(dir, "2026-11-28-issue-triage.md", block({
    ...raw2, branch: "main", commit: head, nextCluster: 3,
    issues: [7, 8].map((n) => ({ number: n, title: n === 7 ? "a" : "b", updatedAt: "2026-11-27T00:00:00Z", impact: "low", severity: "low", clusters: [], fixedBy: null, outcome: "open", seenFixes: [] })),
    fragments: [
      { id: "7.1", issue: 7, kind: "bug", claim: "a", anchors: ["scripts/a.mjs"], verdict: "verified", commit: head, fixedBy: null },
      { id: "8.1", issue: 8, kind: "bug", claim: "b", anchors: ["scripts/b.mjs"], verdict: "verified", commit: head, fixedBy: null },
    ],
    clusters: [],
  }));
  const out = join(dir, "draft", "carry.json");
  const res = run(clone, "carry", "--intake", intake, "--previous", previous, "--out", out, "--generated-at", "2026-11-29T08:00:00Z");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "");
  const draft = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual([draft.generatedAt, draft.repo, draft.branch, draft.commit, draft.base, draft.behind, draft.nextCluster], ["2026-11-29T08:00:00Z", "o/r", "main", shortSha(clone, "origin/main"), "origin/main", 1, 3], "the header commit is the base's, not the behind checkout's");
  const is = byNumber(draft);
  assert.deepEqual([is[7].needsRank, is[8].needsRank], [false, true]);
  assert.deepEqual(is[8].candidates.map((s) => s.subject), ["fix: add b (#8)"]);
});

test("carry stops on an unavailable intake or an unreadable previous report, and is a listed verb", () => {
  const { clone } = behindClone();
  const dir = makeTempDir("triage-carry-");
  const off = write(dir, "off.json", JSON.stringify({ available: false, reason: "count-unavailable: x", issues: [] }));
  const down = run(clone, "carry", "--intake", off);
  assert.equal(down.status, 1);
  assert.match(down.stderr, /issue-triage: intake unavailable: count-unavailable: x/);
  const intake = write(dir, "intake.json", JSON.stringify({ available: true, target: "o/r", counts: { total: 0, fetched: 0 }, issues: [] }));
  const prose = write(dir, "notes.md", "# no block\n");
  const bad = run(clone, "carry", "--intake", intake, "--previous", prose);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /--previous .*notes\.md has no triage data block/);
  const first = JSON.parse(run(clone, "carry", "--intake", intake).stdout);
  assert.deepEqual([first.nextCluster, first.roadmap, first.base], [1, null, "origin/main"]);
  assert.match(run(clone, "close").stderr, /\| carry\b/);
});

const ANCHOR_SPELLINGS = ["scripts/a.mjs:42", "scripts/a.mjs:42:7", "./scripts/a.mjs", "scripts/", "scripts", "scripts/a.mjs#L4"];
const anchoredAs = (anchor, commit = "c0ffee1") =>
  normaliseTriageData({ ...raw2, fragments: raw2.fragments.map((f) => (f.id === "419.1" ? { ...f, anchors: [anchor], commit } : f)) });

test("every spelling of an anchor flags its issue when that file changed and reverifies its fragment", () => {
  for (const anchor of ANCHOR_SPELLINGS) {
    const moved = carry({ previous: anchoredAs(anchor), changedSince: () => new Set(["scripts/a.mjs"]) });
    assert.equal(byNumber(moved)[419].needsRank, true, `${anchor} flags the issue`);
    const older = carry({ previous: anchoredAs(anchor, "0ld0001"), changedSince: (c) => (c === "0ld0001" ? new Set(["scripts/a.mjs"]) : new Set()) });
    assert.equal(byNumber(older)[419].needsRank, false, anchor);
    assert.equal(older.fragments.find((f) => f.id === "419.1").reverify, true, `${anchor} reverifies the fragment`);
    const elsewhere = carry({ previous: anchoredAs(anchor), changedSince: () => new Set(["docs/other.md", "scripts-extra/a.mjs"]) });
    assert.equal(byNumber(elsewhere)[419].needsRank, false, `${anchor} ignores other files`);
  }
});

test("an anchor that names no path cannot be proven unchanged, so it flags the issue", () => {
  const flagged = carry({ previous: anchoredAs("./"), changedSince: () => new Set() });
  assert.equal(byNumber(flagged)[419].needsRank, true);
});

test("an unverified fragment with no commit is judged against the report's commit, and flagged only with no baseline at all", () => {
  const unverified = (over) => normaliseTriageData({ ...raw2, ...over, fragments: raw2.fragments.map((f) => (f.id === "500.1" ? { ...f, anchors: ["scripts/notes.mjs"], commit: null } : f)) });
  const asked = [];
  const quiet = carry({ previous: unverified({}), changedSince: (c) => (asked.push(c), new Set()) });
  assert.equal(quiet.fragments.find((f) => f.id === "500.1").reverify, false);
  assert.deepEqual([...new Set(asked)], ["c0ffee1"], "the diff window opens at the report's commit");
  const moved = carry({ previous: unverified({}), changedSince: () => new Set(["scripts/notes.mjs"]) });
  assert.equal(byNumber(moved)[500].needsRank, true);
  const noBaseline = carry({ previous: unverified({ commit: null }), changedSince: () => assert.fail("nothing to diff from") });
  assert.equal(byNumber(noBaseline)[500].needsRank, true);
});

test("an issue whose previous rank is missing or outside the vocabulary is flagged for ranking", () => {
  const unreadable = normaliseTriageData({
    ...raw2,
    issues: raw2.issues.map((i) => (i.number === 419 ? { ...i, impact: undefined } : i.number === 478 ? { ...i, severity: "urgent" } : i.number === 500 ? { ...i, impact: null } : i)),
  });
  const draft = byNumber(carry({ previous: unreadable }));
  assert.deepEqual([draft[419].needsRank, draft[478].needsRank, draft[500].needsRank], [true, true, true]);
  assert.deepEqual([draft[419].impact, draft[478].severity], [null, null]);
  const valid = byNumber(carry({ previous: normaliseTriageData({ ...raw2, issues: raw2.issues.map((i) => (i.number === 500 ? { ...i, severity: "critical" } : i)) }) }));
  assert.equal(valid[500].needsRank, false, "critical is a severity the findings reference defines");
});

test("a commit already judged is skipped whichever record holds it, and a different commit still becomes a candidate", () => {
  const subjects = (...shas) => shas.map((sha) => ({ sha, subject: `x (#n) ${sha}` }));
  // Only the issue's seenFixes holds the sha: no fragment of 500 has a fixedBy.
  const viaSeen = normaliseTriageData({ ...raw2, issues: raw2.issues.map((i) => (i.number === 500 ? { ...i, seenFixes: ["1234567"] } : i)) });
  const seen = byNumber(carry({ previous: viaSeen, scan: [{ number: 500, subjects: subjects("1234567f", "abc9999"), missingAnchors: [] }] }));
  assert.deepEqual(seen[500].candidates.map((s) => s.sha), ["abc9999"]);
  // Only a fragment's fixedBy holds the sha: 478's seenFixes is empty.
  const viaFragment = normaliseTriageData({ ...raw2, issues: raw2.issues.map((i) => (i.number === 478 ? { ...i, seenFixes: [] } : i)) });
  const fragment = byNumber(carry({ previous: viaFragment, scan: [{ number: 478, subjects: subjects("e8ab1c6f", "abc9999"), missingAnchors: [] }] }));
  assert.deepEqual(fragment[478].candidates.map((s) => s.sha), ["abc9999"]);
});

const shortSha = (repo, ref) => sh("git", ["-C", repo, "rev-parse", "--short", ref], { env: cleanEnv() }).trim();
const intakeOfSevenAndEight = (dir) =>
  write(dir, "intake.json", JSON.stringify({
    available: true, target: "o/r", counts: { total: 2, fetched: 2 },
    issues: [7, 8].map((n) => ({ number: n, title: n === 7 ? "a" : "b", url: "u", body: "", updatedAt: "2026-11-27T00:00:00Z", tracked: false })),
  }));
// A previous report on branch main whose two unverified fragments carry no commit of their own.
const reportOfSevenAndEight = (dir, name, commit) =>
  write(dir, name, block({
    ...raw2, branch: "main", commit, nextCluster: 3,
    issues: [7, 8].map((n) => ({ number: n, title: n === 7 ? "a" : "b", updatedAt: "2026-11-27T00:00:00Z", impact: "low", severity: "low", clusters: [], fixedBy: null, outcome: "open", seenFixes: [] })),
    fragments: [
      { id: "7.1", issue: 7, kind: "bug", claim: "a", anchors: ["scripts/a.mjs"], verdict: "unverified", commit: null, fixedBy: null },
      { id: "8.1", issue: 8, kind: "bug", claim: "b", anchors: ["scripts/b.mjs"], verdict: "unverified", commit: null, fixedBy: null },
    ],
    clusters: [],
  }));
const carried = (clone, dir, previous, out) => {
  const res = run(clone, "carry", "--intake", intakeOfSevenAndEight(dir), "--previous", previous, "--out", out, "--generated-at", "2026-11-29T08:00:00Z");
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(readFileSync(out, "utf8"));
};

test("a previous commit the base does not descend from flags every anchored issue", () => {
  const { clone } = behindClone();
  sh("git", ["-C", clone, "checkout", "-q", "-b", "side"], { env: cleanEnv() });
  writeInto(clone, "scripts/side.mjs", "s\n");
  commitAll(clone, "wip: side");
  const side = shortSha(clone, "HEAD");
  sh("git", ["-C", clone, "checkout", "-q", "main"], { env: cleanEnv() });
  const dir = makeTempDir("triage-carry-");
  const diverged = byNumber(carried(clone, dir, reportOfSevenAndEight(dir, "2026-11-27-issue-triage.md", side), join(dir, "diverged.json")));
  assert.deepEqual([diverged[7].needsRank, diverged[8].needsRank], [true, true], "the side commit is in the object store but not under origin/main");
  const ancestor = byNumber(carried(clone, dir, reportOfSevenAndEight(dir, "2026-11-28-issue-triage.md", shortSha(clone, "HEAD")), join(dir, "ancestor.json")));
  assert.deepEqual([ancestor[7].needsRank, ancestor[8].needsRank], [false, true], "an ancestor still diffs: only b.mjs changed");
});

test("the draft records the base it verified on, so a rerun from a diverged checkout flags only the anchors that changed", () => {
  const { origin, clone } = behindClone();
  sh("git", ["-C", clone, "checkout", "-q", "-b", "topic"], { env: cleanEnv() });
  writeInto(clone, "scripts/local.mjs", "l\n");
  commitAll(clone, "wip: local");
  const base = shortSha(clone, "origin/main");
  assert.notEqual(base, shortSha(clone, "HEAD"));
  const dir = makeTempDir("triage-carry-");
  const first = carried(clone, dir, reportOfSevenAndEight(dir, "2026-11-28-issue-triage.md", base), join(dir, "first.json"));
  assert.equal(first.commit, base, "the base's sha, not the checkout's HEAD");
  assert.deepEqual(first.issues.map((i) => i.needsRank), [false, false]);
  writeInto(origin, "scripts/b.mjs", "b2\n");
  commitAll(origin, "fix: change b");
  sh("git", ["-C", clone, "fetch", "-q"], { env: cleanEnv() });
  const rerun = write(dir, "2026-11-29-issue-triage.md", block(first));
  const second = byNumber(carried(clone, dir, rerun, join(dir, "second.json")));
  assert.deepEqual([second[7].needsRank, second[8].needsRank], [false, true]);
  const git = createTriageGit({ cwd: clone, env: cleanEnv(), run: (cmd, args, opts) => (cmd === "gh" ? { status: 1, stdout: "", stderr: "offline" } : spawnSync(cmd, args, opts)) });
  assert.match(runShow(["--report", rerun], { cwd: clone, git }), new RegExp(`^report ${base} is 1 commit behind origin/main\n`));
});
