import { test } from "node:test";
import assert from "node:assert/strict";
import { REPORT_NAME, reportDay, readTriageData, normaliseTriageData, loadTriageReport, clusterAnchors, renderDelta, normaliseAnchor, anchorChanged } from "../../scripts/issue-triage-data.mjs";

const block = (data) => "# Triage\n\nprose\n\n```issue-triage-data\n" + JSON.stringify(data, null, 2) + "\n```\n";
const v1 = {
  version: 1, repo: "o/r", branch: "dev", commit: "abc1234", total: 3, fetched: 3, roadmap: "none",
  issues: [
    { number: 419, title: "launch", impact: "high", severity: "medium", cluster: 2, fixedBy: null },
    { number: 420, title: "probe", impact: "low", severity: "low", cluster: 32, fixedBy: "e8ab1c6", tracked: true },
    { number: 421, title: "loose", impact: "low", severity: "low", cluster: null, fixedBy: null },
  ],
  clusters: [
    { id: 2, title: "launch fixes", issues: [419] },
    { id: "C3", title: "launch docs", issues: [419] },
    { id: 32, title: "probe", issues: [420] },
  ],
};
const v2 = {
  version: 2, generatedAt: "2026-11-28T18:00:00Z", repo: "o/r", branch: "dev", commit: "abc1234", base: "origin/dev", behind: 0,
  total: 2, fetched: 2, roadmap: "none", nextCluster: 33,
  issues: [
    { number: 419, title: "launch", updatedAt: "2026-11-27T10:00:00Z", impact: "high", severity: "medium", clusters: ["C2", "C3"], fixedBy: null, outcome: "open", seenFixes: [] },
    { number: 478, title: "hygiene", updatedAt: "2026-11-26T09:00:00Z", impact: "medium", severity: "low", clusters: ["C3"], fixedBy: "e8ab1c6", outcome: "partial", seenFixes: ["e8ab1c6"], tracked: true },
  ],
  fragments: [
    { id: "419.1", issue: 419, kind: "bug", claim: "launch races", anchors: ["scripts/on-device-launch.mjs"], verdict: "verified", commit: "abc1234", fixedBy: null },
    { id: "419.2", issue: 419, kind: "refactor", claim: "docs drift", anchors: ["scripts/on-device-launch.mjs", "docs/on-device.md"], verdict: "unverified", commit: "abc1234", fixedBy: null },
    { id: "478.1", issue: 478, kind: "feature", claim: "sweep D", anchors: ["scripts/maintain.mjs"], verdict: "verified", commit: "abc1234", fixedBy: null },
  ],
  clusters: [
    { id: "C2", title: "Launch fixes", fragments: ["419.1"], issues: [419], dependsOn: [], status: "open", summary: "fix the race", task: "Fix the launch race" },
    { id: "C3", title: "Docs and sweep", fragments: ["419.2", "478.1"], issues: [419, 478], dependsOn: ["C2"], status: "open", summary: "docs", task: "Update the docs" },
  ],
};

test("reportDay reads the day from a report file name, and REPORT_NAME is the one pattern", () => {
  assert.equal(reportDay("docs/audits/2026-11-28-issue-triage-2.md"), "2026-11-28");
  assert.equal(reportDay("2026-11-01-issue-triage.md"), "2026-11-01");
  assert.equal(reportDay("notes.md"), null);
  assert.equal(reportDay(null), null);
  assert.match("2026-11-22-issue-triage-10.md", REPORT_NAME);
  assert.doesNotMatch("2026-11-22-repo-maintenance.md", REPORT_NAME);
});

test("readTriageData accepts version 1 and 2, the last block wins, anything else is null", () => {
  assert.equal(readTriageData(block(v1)).version, 1);
  assert.equal(readTriageData(block(v2)).version, 2);
  assert.equal(readTriageData(block(v1) + block(v2)).version, 2);
  assert.equal(readTriageData(block({ ...v2, version: 3 })), null);
  assert.equal(readTriageData(block({ ...v2, issues: "x" })), null);
  assert.equal(readTriageData("```issue-triage-data\nnot json\n```\n"), null);
  assert.equal(readTriageData("# no block\n"), null);
});

test("a version 1 block normalises to the version 2 shape, with ids as C<n> and membership unioned", () => {
  const d = normaliseTriageData(v1, { fileName: "2026-11-01-issue-triage.md" });
  assert.equal(d.version, 1);
  assert.equal(d.reportDay, "2026-11-01");
  assert.equal(d.generatedAt, null);
  assert.equal(d.base, null);
  assert.equal(d.behind, null);
  assert.equal(d.nextCluster, 33);
  assert.deepEqual(d.fragments, []);
  assert.deepEqual(d.clusters.map((c) => c.id), ["C2", "C3", "C32"]);
  assert.deepEqual(d.clusters[0], { id: "C2", title: "launch fixes", fragments: null, issues: [419], dependsOn: [], status: "open", summary: null, task: null });
  const [a, b, c] = d.issues;
  assert.deepEqual(a, { number: 419, title: "launch", updatedAt: null, impact: "high", severity: "medium", clusters: ["C2", "C3"], fixedBy: null, outcome: "open", seenFixes: [] });
  assert.deepEqual([b.clusters, b.outcome, b.tracked], [["C32"], "fixed", true]);
  assert.deepEqual([c.clusters, Object.hasOwn(c, "tracked")], [[], false]);
});

test("a version 1 block with no clusters starts ids at 1, and a non-matching file name has no day", () => {
  const d = normaliseTriageData({ ...v1, clusters: [], issues: [v1.issues[2]] }, { fileName: "notes.md" });
  assert.equal(d.nextCluster, 1);
  assert.equal(d.reportDay, null);
});

test("a version 2 block keeps its fields and takes its day from generatedAt", () => {
  const d = normaliseTriageData(v2, { fileName: "notes.md" });
  assert.equal(d.reportDay, "2026-11-28");
  assert.equal(d.base, "origin/dev");
  assert.equal(d.nextCluster, 33);
  assert.deepEqual(d.issues[1].seenFixes, ["e8ab1c6"]);
  assert.equal(d.issues[1].outcome, "partial");
  assert.deepEqual(d.clusters[1].dependsOn, ["C2"]);
  assert.deepEqual(d.clusters[1].fragments, ["419.2", "478.1"]);
  assert.equal(d.fragments.length, 3);
  assert.equal(normaliseTriageData(null), null);
});

test("loadTriageReport reads and normalises in one call", () => {
  assert.equal(loadTriageReport(block(v1), "2026-11-01-issue-triage.md").clusters[0].id, "C2");
  assert.equal(loadTriageReport("# prose only\n", "x.md"), null);
});

test("clusterAnchors is the sorted union of a cluster's fragment anchors", () => {
  const d = normaliseTriageData(v2);
  assert.deepEqual(clusterAnchors(d, "C3"), ["docs/on-device.md", "scripts/maintain.mjs", "scripts/on-device-launch.mjs"]);
  assert.deepEqual(clusterAnchors(d, "C2"), ["scripts/on-device-launch.mjs"]);
  assert.deepEqual(clusterAnchors(d, "C9"), []);
  assert.deepEqual(clusterAnchors(normaliseTriageData(v1), "C2"), []);
});

test("renderDelta moved here unchanged: same sections on normalised version 1 data", () => {
  const prev = normaliseTriageData(v1, { fileName: "2026-11-01-issue-triage.md" });
  const curr = normaliseTriageData({ ...v1, issues: [v1.issues[0], v1.issues[2]], clusters: [v1.clusters[0]] });
  const out = renderDelta("2026-11-01-issue-triage.md", prev, curr);
  assert.match(out, /^## Delta since 2026-11-01-issue-triage\.md\n/);
  assert.match(out, /### Closed \(1\)\n- #420 probe\n/);
  assert.match(out, /### Clusters finished \(1\)\n- C32 probe\n/);
});

test("a version 2 delta lists clusters that turned done, not clusters that merely left", () => {
  const prev = normaliseTriageData(v2);
  const doneC2 = { ...v2, clusters: [{ ...v2.clusters[0], status: "done" }, v2.clusters[1]] };
  assert.match(renderDelta("p.md", prev, normaliseTriageData(doneC2)), /### Clusters finished \(1\)\n- C2 Launch fixes\n/);
  const stillDone = normaliseTriageData(doneC2);
  assert.match(renderDelta("p.md", stillDone, stillDone), /### Clusters finished \(0\)\n- none\n/);
  const emptied = renderDelta("p.md", prev, normaliseTriageData({ ...v2, issues: [], clusters: [], fragments: [] }));
  assert.match(emptied, /### Closed \(2\)\n- #419 launch\n- #478 hygiene\n/);
  assert.match(emptied, /### Clusters finished \(0\)\n- none\n/);
});

test("Now fixed lists newly fixed and newly partial issues, and not an unchanged one", () => {
  const prev = normaliseTriageData({ ...v2, issues: [v2.issues[0], { ...v2.issues[1], fixedBy: null, outcome: "open", seenFixes: [] }] });
  const curr = normaliseTriageData({ ...v2, issues: [{ ...v2.issues[0], fixedBy: "f00d123", outcome: "fixed" }, v2.issues[1]] });
  assert.match(renderDelta("p.md", prev, curr), /### Now fixed \(2\)\n- #419 launch — fixed by f00d123\n- #478 hygiene — partially fixed by e8ab1c6\n/);
  const same = normaliseTriageData(v2);
  assert.match(renderDelta("p.md", same, same), /### Now fixed \(0\)\n- none\n/);
});

test("a delta from a version 1 previous to a version 2 current keeps the all-issues-gone rule", () => {
  const prev = normaliseTriageData(v1, { fileName: "2026-11-01-issue-triage.md" });
  const out = renderDelta("2026-11-01-issue-triage.md", prev, normaliseTriageData(v2));
  assert.match(out, /### New \(1\)\n- #478 hygiene\n/);
  assert.match(out, /### Closed \(2\)\n- #420 probe\n- #421 loose\n/);
  assert.match(out, /### Clusters finished \(1\)\n- C32 probe\n/);
  assert.match(out, /### Now fixed \(1\)\n- #478 hygiene — partially fixed by e8ab1c6\n/);
});

test("normaliseAnchor reduces every spelling of a repo path to the path itself", () => {
  const spellings = {
    "scripts/a.mjs": "scripts/a.mjs",
    "scripts/a.mjs:42": "scripts/a.mjs",
    "scripts/a.mjs:42:7": "scripts/a.mjs",
    "scripts/a.mjs:42-50": "scripts/a.mjs",
    "./scripts/a.mjs": "scripts/a.mjs",
    "scripts/a.mjs#L4": "scripts/a.mjs",
    "scripts/a.mjs#L4-L9": "scripts/a.mjs",
    "scripts/": "scripts/",
    "`scripts/a.mjs`": "scripts/a.mjs",
  };
  for (const [anchor, path] of Object.entries(spellings)) assert.equal(normaliseAnchor(anchor), path, anchor);
  for (const unusable of ["", "  ", ".", "./"]) assert.equal(normaliseAnchor(unusable), null, JSON.stringify(unusable));
});

test("anchorChanged matches a file by equality or by a directory anchor that holds it, and nothing looser", () => {
  const changed = new Set(["scripts/a.mjs", "docs/x/y.md"]);
  for (const anchor of ["scripts/a.mjs:3", "./scripts/a.mjs", "scripts/a.mjs#L2", "scripts/", "scripts", "docs/x", "docs/"]) assert.equal(anchorChanged(anchor, changed), true, anchor);
  for (const anchor of ["scripts/a.mj", "script", "scripts/a.mjs/deeper", "docs/xy", "other/a.mjs", ""]) assert.equal(anchorChanged(anchor, changed), false, anchor);
  assert.equal(anchorChanged("scripts/a.mjs", ["scripts/a.mjs"]), true, "a plain array of paths works too");
});
