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
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { REPORT_NAME, loadTriageReport, renderDelta } from "./issue-triage-data.mjs";
import { createTriageGit } from "./issue-triage-git.mjs";

export { readTriageData, renderDelta } from "./issue-triage-data.mjs";

const POINTER = ".devcycle/issue-triage.json";
const SCAN_DIRS = ["docs/audits", "docs/triage", "docs/reports", "docs", "reports"];

function readConfig(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8")) ?? {};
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
  const rel = relative(root, path);
  if (rel === "") return ".";
  return rel.startsWith("..") || isAbsolute(rel) ? path : rel;
}

// A pointer is the first of --config, the main checkout's and this checkout's, so a linked worktree
// sees the pointer `remember` wrote in the main checkout.
function findPointer({ cwd, config, main, checkout }) {
  const candidates = [
    ...(config === null ? [] : [{ path: resolve(cwd, config), root: checkout, source: "pointer:config" }]),
    { path: join(main, POINTER), root: main, source: "pointer:main" },
    { path: join(checkout, POINTER), root: checkout, source: "pointer:local" },
  ];
  const found = candidates.find((c) => existsSync(c.path));
  return found && { ...found, data: readConfig(found.path) };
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
  const pointer = findPointer({ cwd, config, main, checkout });
  let reportDir = null;
  let source = "none";
  if (pointer?.data.reportDir) {
    reportDir = resolve(pointer.root, pointer.data.reportDir);
    source = pointer.source;
  } else {
    reportDir = scanForReports(main === checkout ? [main] : [main, checkout]);
    if (reportDir) source = "scan";
  }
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
  return join(dir, `${date}-issue-triage${n === 1 ? "" : `-${n}`}.md`) + "\n";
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
  let base = requireValue(flags, "--base");
  if (base === undefined) {
    const { checkout } = resolvePrevious({ cwd, git });
    if (checkout.base === null) throw new Error(`no comparison base: ${checkout.reason}`);
    base = checkout.base;
  }
  const added = git.treeAdd(base);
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

const VERBS = { previous, next, remember, delta, tree };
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
