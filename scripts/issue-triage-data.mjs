// The issue triager's data module: it owns the report file-name pattern and the reading,
// normalising and delta of the `issue-triage-data` block each report ends in. It spawns no
// process and never reaches git or GitHub; scripts/issue-triage.mjs is its CLI.
//
// A version 1 block (cluster ids as numbers, no fragments) and a version 2 block both normalise
// to one shape, so every reader past `loadTriageReport` sees a single schema; the delta reads both.
// It also owns the carry: which of the previous report's ranks, fragments and clusters survive into
// the next draft, with `changedSince` as its only window onto the repository, and the reading of a
// fragment's anchors that the carry and `show` share.
import { normalizeFileToken } from "../src/execute/task-files.mjs";
import { SEVERITIES } from "../src/core/pure/severities.mjs";

// A second report on one day is `-2`, a third `-3`: no suffix reads as the first.
export const REPORT_NAME = /^(\d{4}-\d{2}-\d{2})-issue-triage(?:-(\d+))?\.md$/;
const DATA_BLOCK = /```issue-triage-data\n([\s\S]*?)\n```/g;

export function reportDay(fileName) {
  if (fileName === null || fileName === undefined) return null;
  const match = REPORT_NAME.exec(String(fileName).split("/").pop());
  return match ? match[1] : null;
}

// The block's parsed JSON, or null when the text has no block, the block is not JSON, or its
// version is not one this script reads. A report carries one block, last, so the last wins.
export function readTriageData(text) {
  const blocks = [...String(text).matchAll(DATA_BLOCK)];
  if (blocks.length === 0) return null;
  try {
    const data = JSON.parse(blocks[blocks.length - 1][1]);
    return (data?.version === 1 || data?.version === 2) && Array.isArray(data.issues) ? data : null;
  } catch {
    return null;
  }
}

const clusterId = (id) => {
  const text = String(id);
  return /^C\d+$/.test(text) ? text : `C${text}`;
};
const clusterNumber = (id) => Number(id.slice(1));
const byClusterNumber = (a, b) => clusterNumber(a) - clusterNumber(b);
const highestCluster = (clusters) => Math.max(0, ...clusters.map((c) => clusterNumber(c.id)));

function normaliseV1(raw) {
  const clusters = (raw.clusters ?? []).map((c) => ({
    id: clusterId(c.id),
    title: c.title,
    fragments: null,
    issues: c.issues ?? [],
    dependsOn: [],
    status: "open",
    summary: null,
    task: null,
  }));
  const issues = raw.issues.map((i) => {
    const own = i.cluster === null || i.cluster === undefined ? [] : [clusterId(i.cluster)];
    const listed = clusters.filter((c) => c.issues.includes(i.number)).map((c) => c.id);
    const out = {
      number: i.number,
      title: i.title,
      updatedAt: null,
      impact: i.impact,
      severity: i.severity,
      clusters: [...new Set([...own, ...listed])].sort(byClusterNumber),
      fixedBy: i.fixedBy ?? null,
      outcome: i.fixedBy ? "fixed" : "open",
      seenFixes: [],
    };
    if (i.tracked === true) out.tracked = true;
    return out;
  });
  return { clusters, issues, fragments: [], nextCluster: highestCluster(clusters) + 1, generatedAt: null, base: null, behind: null };
}

function normaliseV2(raw) {
  const issues = raw.issues.map((i) => ({
    ...i,
    updatedAt: i.updatedAt ?? null,
    clusters: i.clusters ?? [],
    fixedBy: i.fixedBy ?? null,
    outcome: i.outcome ?? (i.fixedBy ? "fixed" : "open"),
    seenFixes: i.seenFixes ?? [],
  }));
  const clusters = (raw.clusters ?? []).map((c) => ({
    ...c,
    fragments: c.fragments ?? null,
    issues: c.issues ?? [],
    dependsOn: c.dependsOn ?? [],
    status: c.status ?? "open",
    summary: c.summary ?? null,
    task: c.task ?? null,
  }));
  return {
    clusters,
    issues,
    fragments: raw.fragments ?? [],
    nextCluster: raw.nextCluster ?? highestCluster(clusters) + 1,
    generatedAt: raw.generatedAt ?? null,
    base: raw.base ?? null,
    behind: raw.behind ?? null,
  };
}

export function normaliseTriageData(raw, { fileName = null } = {}) {
  if (!raw) return null;
  const body = raw.version === 2 ? normaliseV2(raw) : normaliseV1(raw);
  return {
    version: raw.version,
    generatedAt: body.generatedAt,
    reportDay: body.generatedAt ? body.generatedAt.slice(0, 10) : reportDay(fileName),
    repo: raw.repo,
    branch: raw.branch,
    commit: raw.commit,
    base: body.base,
    behind: body.behind,
    total: raw.total,
    fetched: raw.fetched,
    roadmap: raw.roadmap,
    nextCluster: body.nextCluster,
    issues: body.issues,
    fragments: body.fragments,
    clusters: body.clusters,
  };
}

export const loadTriageReport = (text, fileName) => normaliseTriageData(readTriageData(text), { fileName });

export function clusterAnchors(data, id) {
  const cluster = data.clusters.find((c) => c.id === id);
  if (!cluster?.fragments) return [];
  const wanted = new Set(cluster.fragments);
  const anchors = data.fragments.filter((f) => wanted.has(f.id)).flatMap((f) => f.anchors ?? []);
  return [...new Set(anchors)].sort();
}

const outcomeOf = (i) => i.outcome ?? (i.fixedBy ? "fixed" : "open");
const byNumber = (a, b) => a.number - b.number;
const section = (name, lines) =>
  `### ${name} (${lines.length})\n${lines.length ? lines.join("\n") : "- none"}\n`;

export function renderDelta(previousName, prev, curr) {
  const before = new Map(prev.issues.map((i) => [i.number, i]));
  const now = new Map(curr.issues.map((i) => [i.number, i]));
  const added = curr.issues.filter((i) => !before.has(i.number)).sort(byNumber);
  const closed = prev.issues.filter((i) => !now.has(i.number)).sort(byNumber);
  const reRanked = curr.issues
    .filter((i) => {
      const p = before.get(i.number);
      return p && (p.impact !== i.impact || p.severity !== i.severity);
    })
    .sort(byNumber);
  const finished =
    prev.version === 1
      ? (prev.clusters ?? []).filter((c) => c.issues.length > 0 && c.issues.every((n) => !now.has(n)))
      : (curr.clusters ?? []).filter(
          (c) => c.status === "done" && (prev.clusters ?? []).find((p) => p.id === c.id)?.status !== "done",
        );
  const turned = (outcome) =>
    curr.issues.filter((i) => outcomeOf(i) === outcome && (before.has(i.number) ? outcomeOf(before.get(i.number)) : null) !== outcome);
  const nowFixed = [
    ...turned("fixed").map((i) => ({ number: i.number, line: `- #${i.number} ${i.title} — fixed by ${i.fixedBy}` })),
    ...turned("partial").map((i) => ({ number: i.number, line: `- #${i.number} ${i.title} — partially fixed by ${i.fixedBy}` })),
  ].sort(byNumber);
  return [
    `## Delta since ${previousName}\n`,
    section("New", added.map((i) => `- #${i.number} ${i.title}`)),
    section("Closed", closed.map((i) => `- #${i.number} ${i.title}`)),
    section(
      "Re-ranked",
      reRanked.map((i) => {
        const p = before.get(i.number);
        return `- #${i.number} ${i.title}: impact ${p.impact} → ${i.impact}, severity ${p.severity} → ${i.severity}`;
      }),
    ),
    section("Clusters finished", finished.map((c) => `- ${c.id} ${c.title}`)),
    section("Now fixed", nowFixed.map((f) => f.line)),
  ].join("\n");
}

const LINE_SUFFIX = /(?::\d+){1,2}(?:-\d+)?$|#L\d+(?:-L?\d+)?$/;

// An anchor as the repository path it names: a fragment's anchor is written by hand, so it may carry
// a `./` prefix, a `:line` or `:line:col` suffix or a `#L<n>` suffix, none of which a changed file's
// name has. Null when nothing path-like is left.
export function normaliseAnchor(anchor) {
  const path = normalizeFileToken(String(anchor).trim().replace(LINE_SUFFIX, ""), { trusted: true });
  return path?.replace(/^(?:\.\/)+/, "") || null;
}

// Whether a changed file is the anchor or sits under it, an anchor naming a directory (`scripts/`
// or `scripts`) covering everything beneath it.
export function anchorChanged(anchor, files) {
  const path = normaliseAnchor(anchor);
  if (path === null) return false;
  const directory = path.endsWith("/") ? path : `${path}/`;
  for (const file of files) if (file === path || file.startsWith(directory)) return true;
  return false;
}

const asc = (a, b) => a - b;
const sameSha = (a, b) => a.startsWith(b) || b.startsWith(a);
const IMPACTS = new Set(["high", "medium", "low"]);
const hasRank = (issue) => IMPACTS.has(issue.impact) && SEVERITIES.includes(issue.severity);

// The previous report's rank, fragments and clusters carried over for every issue still open, with
// each issue that needs the triager flagged. Cluster ids never change: a finished one stays as done.
export function carryForward({ previous, intake, scan, changedSince, header }) {
  const open = new Map(intake.map((i) => [i.number, i]));
  const hits = new Map(scan.map((r) => [r.number, r]));
  const before = new Map((previous?.issues ?? []).map((i) => [i.number, i]));
  const prevFragments = previous?.fragments ?? [];
  const fragmentById = new Map(prevFragments.map((f) => [f.id, f]));
  // In doubt, flag: an unknown change set (rebase, squash, failed diff, no commit to diff from) or an
  // anchor naming no path counts as changed.
  const touched = (anchors, commit) => {
    if (anchors.length === 0) return false;
    const changed = commit ? changedSince(commit) : null;
    return changed === null || anchors.some((a) => normaliseAnchor(a) === null || anchorChanged(a, changed));
  };
  const updated = (i, p) =>
    previous.version === 1
      ? !previous.reportDay || !i.updatedAt || i.updatedAt.slice(0, 10) >= previous.reportDay
      : p.updatedAt == null || p.updatedAt !== i.updatedAt;

  const fragments = [];
  const issues = intake.map((i) => {
    const p = before.get(i.number);
    const own = prevFragments.filter((f) => f.issue === i.number);
    const anchors = [...new Set(own.flatMap((f) => f.anchors))];
    const needsRank = !p || !hasRank(p) || updated(i, p) || touched(anchors, previous.commit);
    // A fragment never verified has no commit of its own: it is as old as the report that holds it.
    const carried = needsRank ? [] : own.map((f) => ({ ...f, reverify: touched(f.anchors, f.commit ?? previous.commit) }));
    fragments.push(...carried);
    const seenFixes = p?.seenFixes ?? [];
    const judged = [...seenFixes, ...own.filter((f) => f.verdict === "fixed" && f.fixedBy).map((f) => f.fixedBy)];
    const hit = hits.get(i.number);
    return {
      number: i.number,
      title: i.title,
      updatedAt: i.updatedAt ?? null,
      impact: needsRank ? null : p.impact,
      severity: needsRank ? null : p.severity,
      clusters: [],
      fixedBy: needsRank ? null : p.fixedBy,
      outcome: needsRank ? "open" : p.outcome,
      seenFixes,
      ...(i.tracked === true ? { tracked: true } : {}),
      needsRank,
      needsDecompose: needsRank || carried.length === 0,
      candidates: (hit?.subjects ?? []).filter((s) => !judged.some((j) => sameSha(j, s.sha))),
      missingAnchors: hit?.missingAnchors ?? [],
    };
  });

  const carriedIds = new Set(fragments.map((f) => f.id));
  const clusters = [];
  for (const c of previous?.clusters ?? []) {
    if (c.status === "done") continue;
    if (c.fragments === null) {
      // A version 1 cluster has no fragments: its members are issues, and its prose is rewritten.
      const members = [...new Set([...c.issues, ...previous.issues.filter((i) => i.clusters.includes(c.id)).map((i) => i.number)])].sort(asc);
      const still = members.filter((n) => open.has(n));
      clusters.push(
        members.length > 0 && still.length === 0
          ? { ...c, fragments: [], issues: members, status: "done" }
          : { ...c, fragments: [], issues: still, status: "open", stale: true },
      );
      continue;
    }
    const settled = (id) => {
      const f = fragmentById.get(id);
      return !f || !open.has(f.issue) || f.verdict === "fixed";
    };
    if (c.fragments.length > 0 && c.fragments.every(settled)) {
      clusters.push({ ...c, status: "done" });
      continue;
    }
    const surviving = c.fragments.filter((id) => carriedIds.has(id) && fragmentById.get(id).verdict !== "fixed");
    clusters.push({
      ...c,
      fragments: surviving,
      issues: [...new Set(surviving.map((id) => fragmentById.get(id).issue))].sort(asc),
      status: "open",
      stale: surviving.length < c.fragments.length,
    });
  }
  for (const issue of issues) {
    issue.clusters = clusters
      .filter((c) => c.status !== "done" && c.issues.includes(issue.number))
      .map((c) => c.id)
      .sort(byClusterNumber);
  }

  const { generatedAt, repo, branch, commit, base, behind, total, fetched, roadmap } = header;
  return {
    version: 2, generatedAt, repo, branch, commit, base, behind, total, fetched, roadmap,
    nextCluster: previous?.nextCluster ?? 1,
    issues, fragments, clusters,
  };
}
