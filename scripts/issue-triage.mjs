#!/usr/bin/env node
// Bookkeeping for the issue triager, called only from playbooks/triaging-issues.md: where its
// reports live, which roadmap it cross-checks against, what changed since the last report, and the
// worktree the triager verifies against. Every `git` and `gh` call lives in
// scripts/issue-triage-git.mjs; this script makes none itself and never writes to GitHub. The delta
// is computed from the machine-readable `issue-triage-data` block each report ends in, never from
// the report's prose; reading that block and rendering the delta live in scripts/issue-triage-data.mjs.
//
//   previous [--config <path>]                       -> JSON { reportDir, roadmap, previous, source, checkout }
//   next --dir <report dir> [--date <YYYY-MM-DD>]    -> the path to write, never one already taken
//   remember --report-dir <d> --roadmap <path|none> [--config <path>]
//   delta --previous <file> --current <file>         -> Markdown delta sections
//   tree add [--base <ref>] | tree remove            -> the verify worktree at the comparison base
//   scan --intake <file> [--base <ref>]              -> JSON per issue: commit subjects citing it, body paths the base lacks
//   show [C<n>] [--report <path>] [--kickoff]        -> staleness header, then the open clusters or one cluster
//   carry --intake <file> [--previous <report>] [--base <ref>] [--out <path>] [--generated-at <iso>]
//                                                    -> the draft block: ranks, fragments and clusters carried forward
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import platform from "../workflows/lib/platform.js";
import { isMain } from "./is-main.mjs";
import { REPORT_NAME, anchorChanged, carryForward, clusterAnchors, loadTriageReport, normaliseAnchor, renderDelta } from "./issue-triage-data.mjs";
import { createTriageGit } from "./issue-triage-git.mjs";
import { codeSpans } from "./cross-task-check.mjs";
import { normalizeFileToken } from "../src/execute/task-files.mjs";
import { readJson } from "../src/core/json-file.mjs";

export { readTriageData, renderDelta } from "./issue-triage-data.mjs";

const POINTER = ".devcycle/issue-triage.json";
const SCAN_DIRS = ["docs/audits", "docs/triage", "docs/reports", "docs", "reports"];

function readConfig(path) {
  try {
    return readJson(path) ?? {};
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
}

// The report files in a directory, oldest first: by date, then by suffix as a number.
function reportsIn(dir) {
  const reports = [];
  for (const file of isDir(dir) ? readdirSync(dir) : []) {
    const match = REPORT_NAME.exec(file);
    if (match) reports.push({ file, date: match[1], n: Number(match[2] ?? 1) });
  }
  return reports.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.n - b.n));
}

const isDir = (path) => existsSync(path) && statSync(path).isDirectory();

// The path relative to `root` when it sits under it, the absolute path otherwise.
function under(root, path) {
  const rel = platform.repoPath(root, path);
  if (rel === "") return ".";
  return rel.startsWith("..") || isAbsolute(rel) ? path : rel;
}

// The pointers in order of precedence: --config, the main checkout's and this checkout's, so a linked
// worktree sees the pointer `remember` wrote in the main checkout. Each is read only when reached.
function* pointers({ cwd, config, main, checkout }) {
  const candidates = [
    ...(config === null ? [] : [{ path: resolve(cwd, config), root: checkout, source: "pointer:config" }]),
    { path: join(main, POINTER), root: main, source: "pointer:main" },
    { path: join(checkout, POINTER), root: checkout, source: "pointer:local" },
  ];
  for (const candidate of candidates) if (existsSync(candidate.path)) yield { ...candidate, data: readConfig(candidate.path) };
}

function scanForReports(roots) {
  for (const root of roots) {
    for (const dir of SCAN_DIRS) if (reportsIn(join(root, dir)).length > 0) return join(root, dir);
  }
  return null;
}

function previousBranch(path) {
  try {
    return loadTriageReport(readFileSync(path, "utf8"), basename(path))?.branch ?? null;
  } catch {
    return null;
  }
}

export function resolvePrevious({ cwd, git, config = null }) {
  const { main, checkout } = git.roots();
  let first = null;
  let used = null;
  let reportDir = null;
  let source = "none";
  // A pointer whose report directory is gone (a removed worktree's) is passed over for the next
  // pointer, then the scan; a directory that exists but holds no report yet is kept.
  for (const pointer of pointers({ cwd, config, main, checkout })) {
    first ??= pointer;
    const dir = pointer.data.reportDir ? resolve(pointer.root, pointer.data.reportDir) : null;
    if (dir === null || !isDir(dir)) continue;
    used = pointer;
    reportDir = dir;
    source = pointer.source;
    break;
  }
  if (used === null) {
    reportDir = scanForReports(main === checkout ? [main] : [main, checkout]);
    if (reportDir) source = "scan";
    else if (first?.data.reportDir) {
      reportDir = resolve(first.root, first.data.reportDir);
      source = first.source;
    }
  }
  const pointer = used ?? first;
  const newest = reportDir ? reportsIn(reportDir).pop() : undefined;
  const previousPath = newest ? join(reportDir, newest.file) : null;
  const base = git.comparisonBase([previousPath ? previousBranch(previousPath) : null, git.currentBranch()]);
  return {
    reportDir: reportDir && under(cwd, reportDir),
    roadmap: pointer?.data.roadmap ?? null,
    previous: previousPath && under(cwd, previousPath),
    source,
    checkout: base.base === null ? base : { base: base.base, ...git.behind(base.base) },
  };
}

function previous(argv, { cwd, git }) {
  const { flags } = parseFlags(argv, { "--config": "value" });
  return JSON.stringify(resolvePrevious({ cwd, git, config: requireValue(flags, "--config") ?? null })) + "\n";
}

// One past the newest report already written for the day, so the name never collides with what
// `previous` returns and a same-day rerun keeps the earlier report for the delta.
function next(argv) {
  const { flags } = parseFlags(argv, { "--dir": "value", "--date": "value" });
  const dir = requireValue(flags, "--dir", "a directory");
  if (dir === undefined) throw new Error("next needs --dir");
  const date = requireValue(flags, "--date") ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("--date must be YYYY-MM-DD");
  const today = reportsIn(dir).filter((r) => r.date === date);
  const n = today.length === 0 ? 1 : today[today.length - 1].n + 1;
  return platform.toPosixPath(join(dir, `${date}-issue-triage${n === 1 ? "" : `-${n}`}.md`)) + "\n";
}

function remember(argv, { cwd, git }) {
  const { flags } = parseFlags(argv, { "--report-dir": "value", "--roadmap": "value", "--config": "value" });
  const reportDir = requireValue(flags, "--report-dir", "a directory");
  const roadmap = requireValue(flags, "--roadmap", "a path or none");
  if (reportDir === undefined || roadmap === undefined) throw new Error("remember needs --report-dir and --roadmap");
  const { main, checkout } = git.roots();
  const config = requireValue(flags, "--config");
  const root = config === undefined ? main : checkout;
  const pointer = config === undefined ? join(main, POINTER) : resolve(cwd, config);
  mkdirSync(dirname(pointer), { recursive: true });
  writeFileSync(pointer, JSON.stringify({ reportDir: under(root, resolve(cwd, reportDir)), roadmap }) + "\n");
  return "";
}

function tree(argv, { cwd, git }) {
  const [action, ...rest] = argv;
  if (action === "remove") {
    const removed = git.treeRemove();
    if (removed.removed === null) throw new Error(removed.reason);
    return removed.removed ? `removed ${git.treePath()}\n` : "nothing to remove\n";
  }
  if (action !== "add") throw new Error("tree needs add or remove");
  const { flags } = parseFlags(rest, { "--base": "value" });
  const added = git.treeAdd(requireValue(flags, "--base") ?? defaultBase(cwd, git));
  if (added.path === null) throw new Error(added.reason);
  return added.path + "\n";
}

function delta(argv) {
  const { flags } = parseFlags(argv, { "--previous": "value", "--current": "value" });
  const files = ["--previous", "--current"].map((name) => {
    const file = requireValue(flags, name);
    if (file === undefined) throw new Error(`delta needs ${name}`);
    return file;
  });
  const [prev, curr] = files.map((file) => {
    let text = "";
    try {
      text = readFileSync(file, "utf8");
    } catch {
      /* an unreadable file reports the same named reason as a missing block */
    }
    const data = loadTriageReport(text, basename(file));
    if (!data) throw new Error(`${file} has no readable issue-triage-data block`);
    return data;
  });
  return renderDelta(basename(files[0]), prev, curr);
}

const joined = (items) => items.join(", ");
const asList = (numbers) => joined(numbers.map((n) => `#${n}`));
const byAscending = (a, b) => a - b;

// The anchors of a cluster as repository paths: a `:line` suffix would never match a changed file.
function anchorPaths(data, id) {
  const paths = clusterAnchors(data, id).map(normaliseAnchor).filter(Boolean);
  return [...new Set(paths)].sort();
}

function showHeader(data, git) {
  const base = git.comparisonBase([data.branch]);
  let first = `report ${data.commit}: behind unavailable (${base.reason})`;
  if (base.base !== null && data.commit === null) first = "report: behind unavailable (report has no commit)";
  else if (base.base !== null) {
    const { behind: count, reason } = git.behind(base.base, data.commit);
    first = reason === undefined
      ? `report ${data.commit} is ${count} ${count === 1 ? "commit" : "commits"} behind ${base.base}`
      : `report ${data.commit}: behind unavailable (${reason})`;
  }
  let second = "closed since: unavailable (report has no repo)";
  if (data.repo !== null && data.reportDay === null) second = "closed since: unavailable (report has no date)";
  else if (data.repo !== null) {
    const closed = git.closedSince(data.repo, data.reportDay);
    if (closed.numbers === null) second = `closed since: unavailable (${closed.reason})`;
    else {
      const reported = new Set(data.issues.map((i) => i.number));
      const numbers = closed.numbers.filter((n) => reported.has(n)).sort(byAscending);
      second = `closed since: ${numbers.length ? asList(numbers) : "none"}${closed.capped ? " (capped at 1000, may be incomplete)" : ""}`;
    }
  }
  return `${first}\n${second}\n\n`;
}

function showList(data) {
  const lines = data.clusters
    .filter((c) => c.status === "open")
    .map((c) => `${c.id} ${c.title} — issues ${asList(c.issues)}${c.dependsOn.length ? ` — depends on ${joined(c.dependsOn)}` : ""}`);
  const done = data.clusters.filter((c) => c.status === "done").map((c) => c.id);
  return [...lines, `done: ${done.length ? joined(done) : "none"}`].join("\n") + "\n";
}

function anchorsLine(data, cluster, git) {
  const label = `anchors changed since ${data.commit}`;
  if (data.version === 1) return `${label}: unavailable (version 1 report)`;
  const base = git.comparisonBase([data.branch]);
  if (base.base === null) return `${label}: unavailable (${base.reason})`;
  const changed = git.changedFiles(data.commit, base.base);
  if (changed.files === null) return `${label}: unavailable (${changed.reason})`;
  const hit = anchorPaths(data, cluster.id).filter((path) => anchorChanged(path, changed.files));
  return `${label}: ${hit.length ? joined(hit) : "none"}`;
}

function showCluster(data, cluster, git) {
  const outcomes = [...cluster.issues].sort(byAscending).map((n) => `#${n} ${data.issues.find((i) => i.number === n)?.outcome ?? "unlisted"}`);
  const mine = anchorPaths(data, cluster.id);
  const shared = data.clusters
    .filter((c) => c.status === "open" && c.id !== cluster.id)
    .map((c) => ({ id: c.id, files: anchorPaths(data, c.id).filter((path) => mine.includes(path)) }))
    .filter((c) => c.files.length > 0)
    .map((c) => `shares files with ${c.id}: ${joined(c.files)}`);
  return [
    `${cluster.id} ${cluster.title}`,
    `depends on: ${cluster.dependsOn.length ? joined(cluster.dependsOn) : "none"}`,
    `issues: ${outcomes.length ? joined(outcomes) : "none"}`,
    `summary: ${cluster.summary ?? "absent"}`,
    ...(cluster.task === null ? [`task text: absent${data.version === 1 ? " (version 1 report)" : ""}`] : ["task text:", cluster.task]),
    anchorsLine(data, cluster, git),
    ...(shared.length ? shared : ["shares files with: none"]),
  ].join("\n") + "\n";
}

function kickoff(data, cluster) {
  if (cluster.task === null) throw new Error(`${cluster.id} has no task text${data.version === 1 ? " (version 1 report)" : ""}`);
  const slug = cluster.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return `/devcycle:cycle ${cluster.task}\nworktree: triage-${cluster.id.toLowerCase()}-${slug}\n`;
}

// The lookup a triager run answers from: how stale the report is, then the open clusters or one
// cluster's task, dependencies and file overlap. Writes nothing and makes at most one `gh` call.
export function runShow(args, { cwd, git }) {
  const { flags, positionals } = parseFlags(args, { "--report": "value", "--kickoff": "none" }, { allowPositionals: true });
  const id = positionals[0];
  if (flags["--kickoff"] && id === undefined) throw new Error("--kickoff needs a cluster id");
  const given = requireValue(flags, "--report", "a path");
  const found = given ?? resolvePrevious({ cwd, git }).previous;
  if (found === null) throw new Error("no triage report found; pass --report <path>");
  const path = resolve(cwd, found);
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    /* an unreadable file reports the same named reason as a missing block */
  }
  const data = loadTriageReport(text, basename(path));
  if (!data) throw new Error(`${found} has no readable issue-triage-data block`);
  if (id === undefined) return showHeader(data, git) + showList(data);
  const cluster = data.clusters.find((c) => c.id.toUpperCase() === id.toUpperCase());
  if (!cluster) throw new Error(`no cluster ${id} in ${basename(path)}`);
  return flags["--kickoff"] ? kickoff(data, cluster) : showHeader(data, git) + showCluster(data, cluster, git);
}

const SUBJECT_CITATION = /\(#(\d+)\)/g;
const EXTENSION = /\.[A-Za-z0-9]+$/;

// The repo paths an issue body names in backticks, the same way a plan's file list is read.
function bodyAnchors(body) {
  const anchors = new Set();
  for (const span of codeSpans(body ?? "")) {
    const token = normalizeFileToken("`" + span + "`", { declared: false })?.replace(/^\.\//, "");
    if (token && token.includes("/") && !/\s/.test(token) && EXTENSION.test(token)) anchors.add(token);
  }
  return [...anchors].sort();
}

// Per issue, the base's commit subjects that cite it as `(#n)` and the file paths its body names
// that the base lacks. A subject is a fix candidate; a missing path alone is not, since a body also
// names files it proposes. The body is only matched, never run.
export function scanIssues(issues, commits, paths) {
  const cited = new Map();
  for (const commit of commits) {
    for (const match of commit.subject.matchAll(SUBJECT_CITATION)) {
      const number = Number(match[1]);
      cited.set(number, [...(cited.get(number) ?? []), commit]);
    }
  }
  return issues.map(({ number, body }) => ({
    number,
    subjects: cited.get(number) ?? [],
    missingAnchors: paths === null ? [] : bodyAnchors(body).filter((anchor) => !paths.has(anchor)),
  }));
}

// The base a run compares against: the previous report's branch, else the current one. A caller
// that already holds the previous report passes its branch (null when it has none).
function defaultBase(cwd, git, previousReportBranch) {
  const checkout =
    previousReportBranch === undefined
      ? resolvePrevious({ cwd, git }).checkout
      : git.comparisonBase([previousReportBranch, git.currentBranch()]);
  if (checkout.base === null) throw new Error(`no comparison base: ${checkout.reason}`);
  return checkout.base;
}

function readIntake(flags, verb, cwd) {
  const file = requireValue(flags, "--intake", "a file");
  if (file === undefined) throw new Error(`${verb} needs --intake`);
  let intake;
  try {
    intake = readJson(resolve(cwd, file));
  } catch {
    throw new Error(`${file} is not readable intake JSON`);
  }
  if (!intake?.available) throw new Error(`intake unavailable: ${intake?.reason ?? "no reason given"}`);
  return intake;
}

// The intake's issues scanned against the base's history and tree, shared by `scan` and `carry`.
function scanAt(intake, base, git) {
  const log = git.subjectLog(base);
  if (log.commits === null) throw new Error(log.reason);
  const tree = git.treePaths(base);
  return { results: scanIssues(intake.issues ?? [], log.commits, tree.paths), pathsReason: tree.paths === null ? tree.reason : null };
}

function scan(argv, { cwd, git }) {
  const { flags } = parseFlags(argv, { "--intake": "value", "--base": "value" });
  const intake = readIntake(flags, "scan", cwd);
  const base = requireValue(flags, "--base") ?? defaultBase(cwd, git);
  const { results, pathsReason } = scanAt(intake, base, git);
  return JSON.stringify({ base, pathsReason, issues: results }, null, 2) + "\n";
}

// The files changed between a report's commit and the base, or null when that cannot be known: a
// commit the base no longer descends from (rebase, squash) or a failed diff flags its issues.
function changeWindow(git, base) {
  const memo = new Map();
  return (commit) => {
    if (!memo.has(commit)) {
      const changed = git.isAncestor(commit, base) === true ? git.changedFiles(commit, base).files : null;
      memo.set(commit, changed === null ? null : new Set(changed));
    }
    return memo.get(commit);
  };
}

function carry(argv, { cwd, git }) {
  const { flags } = parseFlags(argv, { "--intake": "value", "--previous": "value", "--base": "value", "--out": "value", "--generated-at": "value" });
  const intake = readIntake(flags, "carry", cwd);
  const given = requireValue(flags, "--previous", "a report");
  let previous = null;
  if (given !== undefined) {
    let text = "";
    try {
      text = readFileSync(resolve(cwd, given), "utf8");
    } catch {
      /* an unreadable file reports the same named reason as a missing block */
    }
    previous = loadTriageReport(text, basename(given));
    if (!previous) throw new Error(`--previous ${given} has no triage data block`);
  }
  const base = requireValue(flags, "--base") ?? defaultBase(cwd, git, previous?.branch ?? null);
  const draft = carryForward({
    previous,
    intake: intake.issues ?? [],
    scan: scanAt(intake, base, git).results,
    changedSince: changeWindow(git, base),
    header: {
      generatedAt: requireValue(flags, "--generated-at") ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      repo: intake.target,
      branch: git.currentBranch(),
      // The base the run verified on, so a rerun diffs from it whatever the checkout sat on.
      commit: git.shortSha(base).sha ?? git.head(),
      base,
      behind: git.behind(base).behind,
      total: intake.counts?.total,
      fetched: intake.counts?.fetched,
      roadmap: previous?.roadmap ?? null,
    },
  });
  const text = JSON.stringify(draft, null, 2) + "\n";
  const out = requireValue(flags, "--out", "a path");
  if (out === undefined) return text;
  mkdirSync(dirname(resolve(cwd, out)), { recursive: true });
  writeFileSync(resolve(cwd, out), text);
  return "";
}

const VERBS = { previous, next, remember, delta, tree, show: runShow, scan, carry };
const SUBCOMMANDS = Object.keys(VERBS).join(" | ");

function main(argv) {
  const [verb, ...rest] = argv;
  try {
    if (!Object.hasOwn(VERBS, verb ?? "")) throw new Error(`unknown subcommand ${verb ?? ""} (${SUBCOMMANDS})`);
    const cwd = process.cwd();
    process.stdout.write(VERBS[verb](rest, { cwd, git: createTriageGit({ cwd }) }));
  } catch (err) {
    process.stderr.write(`issue-triage: ${err.message}\n`);
    process.exitCode = 1;
  }
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
