#!/usr/bin/env node
// Runs the risk scan on a change, decides whether to ask the risk-lens question (a matched signal asks, nothing else does), and records the reply in the decision record. Its `scan` subcommand runs the scan alone, adds the change's package roots, and writes no record.
// playbooks/reviewing-code.md § 3 owns when it runs; this file owns the risk-line forms, the decision record, the risk scan, the package rule, the lens-plan rule (`select`'s `lensPlan`) and .claude/devcycle-risk.json's format.
// scripts/risk-signals.mjs holds the built-in signal data.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { atomicWrite } from "./atomic-write.mjs";
import { parseFlags } from "./cli-flags.mjs";
import { isExcluded } from "./generated-paths.mjs";
import { isMain } from "./is-main.mjs";
import { BUILTIN_SIGNALS } from "./risk-signals.mjs";
import { RUN_ID } from "../src/core/pure/run-id.mjs";

export { isExcluded } from "./generated-paths.mjs";
// git accepts these in a ref name and a shell does not (references/branch.md § Deriving a branch's
// file set); refused here too, so a name this script accepts is one a playbook can quote safely.
const SHELL_UNSAFE = /[$`'"\\;&|<>\n]/;

const run = (args, cwd, options = {}) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", ...options });

function git(args, cwd, options = {}) {
  const r = run(args, cwd, options);
  if (r.error || r.status !== 0) {
    const why = r.error?.message ?? ((r.stderr ?? "").trim() || `exit ${r.status}`);
    throw new Error(`git ${args.join(" ")} failed (${why})`);
  }
  return r.stdout;
}

const isValidRefName = (name, cwd) => !SHELL_UNSAFE.test(name) && run(["check-ref-format", "--allow-onelevel", name], cwd).status === 0;

// Spelled the way this clone resolves it: the bare name, else origin/<name>.
export function resolveRef(name, cwd) {
  if (!isValidRefName(name, cwd)) throw new Error(`"${name}" is not a valid ref name`);
  for (const spelling of [name, `origin/${name}`])
    if (run(["rev-parse", "--verify", "--quiet", `${spelling}^{commit}`], cwd).status === 0) return spelling;
  throw new Error(`neither "${name}" nor "origin/${name}" resolves in this clone — fetch it, or name a ref that exists`);
}

export const RISK_FILE = ".claude/devcycle-risk.json";
export const MAX_SIGNAL_PATHS = 3;
export class RiskFileError extends Error {}

// The patch is read hunk by hunk, so a removed line that itself starts with "-- " is content, never
// a header. The prefixes are passed explicitly because a user's diff.noprefix would drop them. git ends
// a header line with a TAB when the path contains a space, so the lookup drops one trailing TAB. A path
// git still quotes (a tab, a newline, a double quote) keeps its path signals but not its line signals.
export function rangeChanges({ base, branch, cwd = process.cwd() }) {
  const from = resolveRef(base, cwd);
  const to = resolveRef(branch, cwd);
  return diffChanges(git(["merge-base", from, to], cwd).trim(), to, cwd);
}

// Diffs the merge base against `to`, or against the working tree (staged and unstaged) when `to` is omitted.
function diffChanges(mergeBase, to, cwd) {
  const ends = to ? [mergeBase, to] : [mergeBase];
  const files = new Map();
  const fields = git(["diff", "--name-status", "-z", "-M", ...ends], cwd).split("\0");
  for (let i = 0; i < fields.length; i++) {
    const code = fields[i];
    if (!code) continue;
    const renamed = code.startsWith("R") || code.startsWith("C");
    const path = fields[i + (renamed ? 2 : 1)];
    i += renamed ? 2 : 1;
    if (!isExcluded(path)) files.set(path, { path, status: renamed ? "R" : code[0], added: [], removed: [] });
  }
  const patch = git(["-c", "core.quotePath=false", "diff", "-U0", "--no-color", "--no-ext-diff", "-M",
    "--src-prefix=a/", "--dst-prefix=b/", ...ends], cwd, { maxBuffer: Infinity });
  const headerPath = (line) => line.slice(6).replace(/\t$/, "");
  let current = null, oldPath = null, inHeader = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) { current = null; oldPath = null; inHeader = true; continue; }
    if (inHeader) {
      if (line.startsWith("--- ")) oldPath = line === "--- /dev/null" ? null : headerPath(line);
      else if (line.startsWith("+++ ")) current = files.get(line === "+++ /dev/null" ? oldPath : headerPath(line)) ?? null;
      else if (line.startsWith("@@")) inHeader = false;
      continue;
    }
    if (!current || line.startsWith("@@")) continue;
    if (line.startsWith("+")) current.added.push(line.slice(1));
    else if (line.startsWith("-")) current.removed.push(line.slice(1));
  }
  return [...files.values()];
}

export function pathChanges({ paths, cwd = process.cwd() }) {
  const tracked = git(["ls-files", "-z", "--", ...paths], cwd).split("\0").filter(Boolean);
  if (!tracked.length) throw new Error(`no tracked file under ${paths.join(", ")}`);
  return tracked.filter((p) => !isExcluded(p)).map((p) => {
    const text = readFileSync(path.join(cwd, p), "utf8");
    return { path: p, status: "M", added: text.includes("\0") ? [] : text.replace(/\n$/, "").split("\n"), removed: [] };
  });
}

// The merge base against the working tree: staged, unstaged and untracked (not ignored) files all count.
export function worktreeChanges({ base, cwd = process.cwd(), lstat = lstatSync }) {
  const mergeBase = git(["merge-base", resolveRef(base, cwd), "HEAD"], cwd).trim();
  const files = diffChanges(mergeBase, null, cwd);
  // From the toplevel, git lists every untracked path repo-relative; a directory or nested repo it lists (`dir/`) is skipped, and a symlink is kept by path alone.
  const root = toplevel(cwd);
  for (const p of git(["ls-files", "--others", "--exclude-standard", "-z"], root).split("\0").filter(Boolean)) {
    if (isExcluded(p) || p.endsWith("/")) continue;
    let stat;
    try {
      stat = lstat(path.join(root, p));
    } catch (error) {
      if (error.code === "ENOENT") continue; // deleted between git's listing and this stat
      throw error;
    }
    if (stat.isDirectory()) continue;
    if (!stat.isFile()) {
      files.push({ path: p, status: "A", added: [], removed: [] }); // a symlink still counts by its path, and is never followed
      continue;
    }
    const text = readFileSync(path.join(root, p), "utf8");
    files.push({ path: p, status: "A", added: text.includes("\0") || !text ? [] : text.replace(/\n$/, "").split("\n"), removed: [] });
  }
  return files;
}

// This file's own list, deliberately separate from scripts/risk-signals.mjs's dependency-manifest glob, which also names lockfile-like inputs (requirements*.txt) that are not package roots.
const PACKAGE_MANIFESTS = Object.freeze(["package.json", "pyproject.toml", "setup.py", "Cargo.toml", "go.mod", "Gemfile", "composer.json", "pom.xml", "build.gradle", "build.gradle.kts", "Package.swift", "pubspec.yaml", "mix.exs", "*.csproj"]);

export const isPackageManifest = (name) => PACKAGE_MANIFESTS.some((m) => (m.startsWith("*.") ? name.endsWith(m.slice(1)) : name === m));

const holdsManifest = (dir) => {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return false;
  }
  return names.some(isPackageManifest);
};

// A file's package root is the nearest ancestor directory holding a manifest, checked on disk under `root`; the repo root counts as one.
export function packageRoots(files, root) {
  const roots = new Set();
  for (const file of files) {
    let dir = path.posix.dirname(file);
    while (dir !== "." && !holdsManifest(path.join(root, dir))) dir = path.posix.dirname(dir);
    roots.add(dir);
  }
  return [...roots].sort();
}

export function loadRepoRisk(root) {
  const file = path.join(root, RISK_FILE);
  if (!existsSync(file)) return { signals: [], quiet: new Map() };
  const bad = (why) => { throw new RiskFileError(`${RISK_FILE}: ${why}`); };
  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    bad(`does not parse (${e.message})`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) bad("must be a JSON object");
  for (const key of Object.keys(data)) if (!["paths", "content", "quiet"].includes(key)) bad(`unknown key "${key}"`);
  const list = (key) => (Array.isArray(data[key] ?? []) ? data[key] ?? [] : bad(`"${key}" must be an array`));
  const text = (value, where) => (typeof value === "string" && value.trim() ? value : bad(`${where} must be a non-empty string`));
  const signals = [];
  list("paths").forEach((e, i) => {
    const glob = text(e?.glob, `paths[${i}].glob`);
    const label = text(e.label, `paths[${i}].label`);
    signals.push({ id: `repo:${label}`, label, matchers: [{ on: "path", glob }] });
  });
  list("content").forEach((e, i) => {
    const source = text(e?.pattern, `content[${i}].pattern`);
    const label = text(e.label, `content[${i}].label`);
    let pattern;
    try {
      pattern = new RegExp(source);
    } catch (err) {
      bad(`content[${i}].pattern is not a valid regular expression (${err.message})`);
    }
    signals.push({ id: `repo:${label}`, label, matchers: [{ on: "added", pattern }] });
  });
  const builtIn = BUILTIN_SIGNALS.map((s) => s.id);
  const quiet = new Map();
  list("quiet").forEach((e, i) => {
    const id = text(e?.signal, `quiet[${i}].signal`);
    if (!builtIn.includes(id)) bad(`quiet[${i}].signal "${id}" is not a built-in signal (${builtIn.join(", ")})`);
    quiet.set(id, text(e.reason, `quiet[${i}].reason`));
  });
  return { signals, quiet };
}

const countMatches = (lines, pattern) => lines.filter((l) => pattern.test(l)).length;

function hits(m, file) {
  if (m.glob && !path.matchesGlob(file.path, m.glob)) return false;
  if (m.notGlob && path.matchesGlob(file.path, m.notGlob)) return false;
  if (m.on === "path") return !m.deleted || file.status === "D";
  if (m.on === "added") return countMatches(file.added, m.pattern) > 0;
  if (m.on === "removed") return countMatches(file.removed, m.pattern) > 0;
  if (m.on === "gained") return countMatches(file.added, m.pattern) > countMatches(file.removed, m.pattern);
  if (m.on === "lost") return countMatches(file.removed, m.pattern) > countMatches(file.added, m.pattern);
  throw new Error(`unknown matcher kind ${JSON.stringify(m.on)}`);
}

export function matchSignals(files, { signals = BUILTIN_SIGNALS, quiet = new Map() } = {}) {
  const matched = [], quieted = [];
  for (const signal of signals) {
    const paths = files.filter((f) => signal.matchers.some((m) => hits(m, f))).map((f) => f.path);
    if (!paths.length) continue;
    const hit = { id: signal.id, label: signal.label, paths: paths.slice(0, MAX_SIGNAL_PATHS) };
    if (quiet.has(signal.id)) quieted.push({ ...hit, reason: quiet.get(signal.id) });
    else matched.push(hit);
  }
  return { matched, quieted };
}

export function scanRisk({ scope, base, branch, paths, cwd = process.cwd() }) {
  if (typeof path.matchesGlob !== "function") throw new Error("this Node has no path.matchesGlob, which the risk scan needs");
  const repo = loadRepoRisk(git(["rev-parse", "--show-toplevel"], cwd).trim());
  const files = scope === "branch" ? rangeChanges({ base, branch, cwd })
    : scope === "worktree" ? worktreeChanges({ base, cwd }) : pathChanges({ paths, cwd });
  return { ...matchSignals(files, { signals: [...BUILTIN_SIGNALS, ...repo.signals], quiet: repo.quiet }), files };
}

// A design value (assumption) until tuned against recorded single-review costs.
export const SMALL_DIFF_LINES = 400;

// The lens-plan rule: one combined-charter reviewer replaces the per-lens reviewers only for a small, one-package
// diff that a completed scan found no risk signal in.
export function lensPlanFor({ verdict, scanned, matched, files, root, force }) {
  if (force === "full" || verdict !== "single" || !scanned || matched.length) return "full";
  const changed = files.reduce((sum, f) => sum + f.added.length + f.removed.length, 0);
  return changed <= SMALL_DIFF_LINES && packageRoots(files.map((f) => f.path), root).length === 1 ? "combined" : "full";
}

const SCOPES = ["branch", "files", "repo"];
const CALLERS = ["cycle", "standalone"];
const RISK_ANSWERS = ["added", "added-driven", "skipped"];
// The upper bound of playbooks/reviewing-code.md § 2's 2–5 lens charters.
const MAX_LENSES = 5;
export const DECISION_FILES = Object.freeze({ cycle: ".devcycle/review/decision.json", standalone: ".devcycle/review/standalone-decision.json" });

const labelsOf = (hits) => hits.map((h) => h.label).join(", ");
const quietedNote = (quieted) => (quieted.length ? `quieted: ${quieted.map((h) => `${h.label} — ${h.reason}`).join("; ")}` : null);

const ANSWERED_LINES = {
  added: (labels, lenses) => `Risk: ${labels} → lenses added: ${lenses.join(", ")}`,
  "added-driven": (labels, lenses) => `Risk: ${labels} → lenses added (driven): ${lenses.join(", ")}`,
  skipped: (labels) => `Risk: ${labels} → lenses skipped`,
};

export function decide({ scope, signals = { matched: [], quieted: [] }, scanError = null, answer = null, lenses = [] }) {
  if (scope === "repo") return { verdict: "single", riskLine: "Risk: whole-repo scope, not scanned", riskLenses: "none", note: null };
  if (scanError) return { verdict: "single", riskLine: `Risk: scan failed (${scanError})`, riskLenses: "none", note: null };
  const note = quietedNote(signals.quieted);
  if (!signals.matched.length) return { verdict: "single", riskLine: "Risk: no signal", riskLenses: "none", note };
  if (!answer) return { verdict: "ask-lenses", riskLine: null, riskLenses: null, note };
  return { verdict: "single", riskLine: ANSWERED_LINES[answer](labelsOf(signals.matched), lenses), riskLenses: answer, note };
}

const toplevel = (cwd) => git(["rev-parse", "--show-toplevel"], cwd).trim();
const recordFile = (cwd, caller) => path.join(toplevel(cwd), DECISION_FILES[caller]);

function writeRecord(cwd, caller, record) {
  const file = recordFile(cwd, caller);
  mkdirSync(path.dirname(file), { recursive: true });
  atomicWrite(file, JSON.stringify(record, null, 2) + "\n");
}

// A missing or unreadable record is no record: the caller's remedy is the same, running select again.
function readRecord(cwd, caller) {
  try {
    return JSON.parse(readFileSync(recordFile(cwd, caller), "utf8"));
  } catch {
    return null;
  }
}

const USAGE = "run review-risk.mjs select|answer|scan — see playbooks/reviewing-code.md § 3";
class UsageError extends Error {}
const usage = (message) => { throw new UsageError(message); };
const oneOf = (flags, name, allowed, hint = "") => allowed.includes(flags[name])
  ? flags[name] : usage(`${name} must be one of ${allowed.join(", ")}, got ${JSON.stringify(flags[name] ?? null)}${hint}`);

const unquietedSignals = (signals) => signals.filter((h) => !h.quieted).map(({ id, label, paths }) => ({ id, label, paths }));

function select(flags, cwd) {
  const scope = oneOf(flags, "--scope", SCOPES);
  const caller = oneOf(flags, "--caller", CALLERS);
  const runId = flags["--run"] ?? null;
  if (caller === "cycle" && !RUN_ID.test(runId ?? "")) usage("--caller cycle needs --run <the state file's run: id>");
  const { "--base": base, "--branch": branch } = flags;
  const paths = flags["--paths"] ?? [];
  if (scope === "branch" && (!base || !branch)) usage("branch scope needs --base and --branch");
  if (scope === "files" && !paths.length) usage("files scope needs at least one --paths");
  if ("--lenses" in flags && !(Number.isInteger(Number(flags["--lenses"])) && Number(flags["--lenses"]) > 0))
    usage(`--lenses must be a positive integer, got ${JSON.stringify(flags["--lenses"])}`);
  if (scope === "branch")
    for (const name of [base, branch]) if (!isValidRefName(name, cwd)) usage(`"${name}" is not a valid ref name`);
  const force = "--lensPlan" in flags ? oneOf(flags, "--lensPlan", ["full"]) : null;
  const riskAnswer = "--riskAnswer" in flags ? oneOf(flags, "--riskAnswer", ["skipped"]) : null;
  let signals = { matched: [], quieted: [], files: [] }, scanError = null;
  if (scope !== "repo") {
    try {
      signals = scanRisk({ scope, base, branch, paths, cwd });
    } catch (e) {
      scanError = e.message;
    }
  }
  const prior = caller === "cycle" ? readRecord(cwd, caller) : null;
  const reused = prior?.run === runId && RISK_ANSWERS.includes(prior.riskLenses) ? prior : null;
  const given = reused?.riskLenses ?? riskAnswer;
  const decision = decide({ scope, signals, scanError, answer: given, lenses: (reused?.addedLenses ?? []).map((l) => l.key) });
  const addedLenses = reused && decision.riskLenses === given ? reused.addedLenses : [];
  writeRecord(cwd, caller, {
    version: 2, caller, run: caller === "cycle" ? runId : null, scope, verdict: decision.verdict, engine: "single",
    riskLenses: decision.riskLenses, addedLenses,
    signals: [...signals.matched.map((h) => ({ ...h, quieted: false, reason: null })), ...signals.quieted.map((h) => ({ ...h, quieted: true }))],
    riskLine: decision.riskLine, at: new Date().toISOString(),
  });
  const lensPlan = lensPlanFor({ verdict: decision.verdict, scanned: scope !== "repo" && !scanError,
    matched: signals.matched, files: signals.files, root: toplevel(cwd), force });
  const lensRoom = "--lenses" in flags ? Math.max(0, MAX_LENSES - Number(flags["--lenses"])) : null;
  return { ...decision, addedLenses, lensPlan, signals: signals.matched, quieted: signals.quieted, lensRoom, recordPath: DECISION_FILES[caller] };
}

// `--lens key=charter`: the record keeps each charter so a later round or a resumed one can seed the lens again.
function parseAddedLens(value) {
  const at = value.indexOf("=");
  if (at < 1 || at === value.length - 1) usage(`--lens must be <key>=<charter>, got ${JSON.stringify(value)}`);
  return { key: value.slice(0, at), charter: value.slice(at + 1) };
}

// Records the reply to the open risk-lens question that `select` left in the decision record.
function answer(flags, cwd) {
  const caller = oneOf(flags, "--caller", CALLERS);
  const riskLenses = oneOf(flags, "--riskLenses", RISK_ANSWERS);
  const lenses = (flags["--lens"] ?? []).map(parseAddedLens);
  if (riskLenses === "skipped" && lenses.length) usage("--riskLenses skipped takes no --lens");
  if (riskLenses !== "skipped" && !lenses.length) usage(`--riskLenses ${riskLenses} needs at least one --lens <key>=<charter>`);
  const record = readRecord(cwd, caller)
    ?? usage(`no ${caller} decision record at ${DECISION_FILES[caller]} — run select first`);
  if (record.verdict !== "ask-lenses" || record.riskLenses !== null)
    usage(`the ${caller} decision record holds no open risk-lens question — run select again`);
  const { riskLine } = decide({ scope: record.scope, signals: { matched: unquietedSignals(record.signals), quieted: [] }, answer: riskLenses, lenses: lenses.map((l) => l.key) });
  writeRecord(cwd, caller, { ...record, verdict: "single", riskLenses, addedLenses: lenses, riskLine, at: new Date().toISOString() });
  return { riskLenses, addedLenses: lenses, riskLine, recordPath: DECISION_FILES[caller] };
}

// The routine tier's risk scan: reads the change and writes no decision record.
function scan(flags, cwd) {
  const base = flags["--base"] ?? usage("scan needs --base");
  if (!isValidRefName(base, cwd)) usage(`"${base}" is not a valid ref name`);
  const { matched, quieted, files } = flags["--worktree"]
    ? scanRisk({ scope: "worktree", base, cwd })
    : scanRisk({ scope: "branch", base, branch: "HEAD", cwd });
  return { signals: matched, quieted, packages: packageRoots(files.map((f) => f.path), toplevel(cwd)) };
}

const FLAGS = {
  "--scope": "value", "--caller": "value", "--run": "value", "--base": "value", "--branch": "value", "--paths": "repeat",
  "--lenses": "value", "--worktree": "none", "--lensPlan": "value", "--riskAnswer": "value", "--riskLenses": "value", "--lens": "repeat",
};

function main(argv) {
  try {
    const { flags, positionals } = parseFlags(argv, FLAGS, { allowPositionals: true, requireValues: "nonEmpty" });
    const [sub] = positionals;
    const commands = { select, answer, scan };
    if (!commands[sub]) usage(`unknown subcommand ${JSON.stringify(sub ?? null)} — ${USAGE}`);
    console.log(JSON.stringify(commands[sub](flags, process.cwd())));
  } catch (e) {
    fail(e instanceof UsageError ? e.message : `${e.message} — ${USAGE}`);
  }
}

function fail(message) {
  console.error(`review-risk: ${message}`);
  process.exitCode = 1;
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
