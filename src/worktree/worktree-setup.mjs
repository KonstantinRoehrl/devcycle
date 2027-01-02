// A repo's worktree setup: what to copy (`.worktreeinclude`, which Claude Code reads too), and the base branch,
// worktree folder, install commands, approved credential files and the check run before a worktree is closed
// (`.claude/devcycle-worktree.json`).
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { gitIn, gitOutput } from "../core/git.mjs";
import { gitToplevel, worktrees } from "../core/git-identity.mjs";
import { readJson } from "../core/json-file.mjs";
import { isPlainObject } from "../core/pure/plain-object.mjs";
import { atomicWrite } from "../../scripts/atomic-write.mjs";
import { INTEGRATION_BRANCHES, defaultBranches } from "../../scripts/branch-names.mjs";
import { looksLikeCredential } from "./credential-names.mjs";
import { holdsCredential, matchingFiles } from "./worktree-copy.mjs";

export const SETUP_FILE = ".claude/devcycle-worktree.json";
export const INCLUDE_FILE = ".worktreeinclude";

const LIST_BUFFER = 1024 * 1024 * 1024;
const text = (value) => typeof value === "string" && value.trim() !== "";
const listOf = (check) => (value) => Array.isArray(value) && value.every(check);
const words = listOf(text);
const KEYS = {
  base: [text, "a branch name"],
  location: [text, "a folder"],
  install: [listOf((c) => Array.isArray(c) && c.length > 0 && c.every(text)), "a list of commands, each a list of words"],
  credentials: [listOf(text), "a list of paths"],
  done: [words, "one command, as a list of words"],
};
const DEFAULTS = { install: [], credentials: [], done: [] };

const INSTALL_BY_LOCKFILE = {
  "package-lock.json": ["npm", "ci"],
  "npm-shrinkwrap.json": ["npm", "ci"],
  "pnpm-lock.yaml": ["pnpm", "install", "--frozen-lockfile"],
  "yarn.lock": ["yarn", "install"],
  "bun.lock": ["bun", "install", "--frozen-lockfile"],
  "bun.lockb": ["bun", "install", "--frozen-lockfile"],
  "uv.lock": ["uv", "sync"],
  "poetry.lock": ["poetry", "install"],
  "Gemfile.lock": ["bundle", "install"],
  "composer.lock": ["composer", "install"],
};
// Packages a package manager put there.
export const INSTALLED = new Set(["node_modules", ".venv", "venv", "vendor"]);
// Installed, rebuilt or owned by a tool: never a file a new worktree lacks.
export const TOOL_STATE = new Set([...INSTALLED, "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox",
  "target", "dist", "build", "out", ".next", ".nuxt", ".turbo", ".gradle", "coverage", ".devcycle", ".superpowers", ".worktrees", ".DS_Store"]);
const TOOL_PATHS = new Set([".claude/worktrees", ".claude/settings.local.json"]);
const DATED = /^\d{4}-\d{2}-\d{2}/;
const DATED_PATTERN = "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*";
const BACKUP = /(\.(bak|orig|old)|~)$/;
const isDated = (name) => DATED.test(name) || BACKUP.test(name);
const IGNORE_FILES = [".gitignore", ".ignore", ".dockerignore", ".worktreeinclude"].map((n) => `:(exclude,glob)**/${n}`);

const toPosix = (path) => path.replaceAll("\\", "/");
const lines = (body) => body.split(/\r?\n/);
const isPattern = (line) => line.trim() !== "" && !line.startsWith("#");

// The checkout whose files are the repo's own: the main one, or the caller's where the repo is bare and has none.
export function sourceCheckout(cwd) {
  const main = gitToplevel(cwd);
  const ask = (dir, ...args) => gitIn(dir, ["rev-parse", ...args]).stdout?.trim();
  const gitFolder = (dir) => ask(dir, "--path-format=absolute", "--git-common-dir");
  // The folder around a bare repo may lie in another repo's checkout.
  if (ask(main, "--is-inside-work-tree") === "true" && gitFolder(main) === gitFolder(cwd)) return main;
  return gitOutput(["-C", cwd, "rev-parse", "--show-toplevel"]).trim();
}

export function remoteOf(source) {
  const remotes = gitOutput(["-C", source, "remote"]).split("\n").filter(Boolean);
  if (remotes.includes("origin")) return "origin";
  if (remotes.length > 1) throw new Error(`no remote is called origin and there are several: ${remotes.join(", ")}`);
  return remotes[0] ?? null;
}

export function checkSetup(data) {
  if (!isPlainObject(data)) throw new Error(`${SETUP_FILE}: must be a JSON object`);
  const setup = { ...DEFAULTS };
  for (const [key, [valid, shape]] of Object.entries(KEYS)) {
    if (key in data) setup[key] = data[key];
    if (!valid(setup[key])) throw new Error(`${SETUP_FILE}: "${key}" must be ${shape}`);
  }
  return { setup, unknown: Object.keys(data).filter((key) => !(key in KEYS)) };
}

// The setup file as it stands, or null where the repo has none.
function storedSetup(source) {
  const file = join(source, SETUP_FILE);
  if (!existsSync(file)) return null;
  try {
    return readJson(file);
  } catch (error) {
    throw new Error(`${SETUP_FILE}: ${error.message}`);
  }
}

// `setup` is null where the repo has no setup file yet.
export function readSetup(source) {
  const include = join(source, INCLUDE_FILE);
  const patterns = existsSync(include) ? lines(readFileSync(include, "utf8")).filter(isPattern) : [];
  const stored = storedSetup(source);
  if (stored === null) return { setup: null, unknown: [], patterns };
  return { ...checkSetup(stored), patterns };
}

// A `!` line has no effect on a folder that another line lists whole: git then never looks inside it again.
export function defeatedExclusions(source, patterns) {
  const final = new Set(matchingFiles(source, patterns).files);
  return patterns.filter((p) => p.startsWith("!")).flatMap((exclusion) => {
    const kept = matchingFiles(source, [exclusion.slice(1)]).files.filter((f) => final.has(f));
    if (!kept.length) return [];
    const blockedBy = patterns.filter((p) => !p.startsWith("!"))
      .filter((p) => { const own = new Set(matchingFiles(source, [p]).files); return kept.some((f) => own.has(f)); });
    return [{ exclusion, blockedBy, files: kept.length }];
  });
}

// The lines that, added to .gitignore, would let the setup file be committed, or null where git does not ignore it.
// git never looks inside a folder that is ignored as such, so that folder has to be let in again first.
function reinclude(source) {
  const ask = (flag, path) => gitIn(source, ["check-ignore", flag, "--no-index", path]);
  if (ask("-q", SETUP_FILE).status !== 0) return null;
  const folder = dirname(SETUP_FILE);
  const [rule] = ask("-v", SETUP_FILE).stdout.split("\t");
  const whole = rule.endsWith("/") || ask("-q", folder).status === 0;
  return [...(whole ? [`!${folder}/`, `${folder}/*`] : []), `!${SETUP_FILE}`];
}

// Answers left out keep what the setup already says, keys this version does not know included; `copy` lines are
// added to the include file, never taken away.
export function applySetup(source, answers, { dryRun = false } = {}) {
  const { copy = [], ...rest } = answers;
  if (!listOf(text)(copy)) throw new Error(`"copy" must be a list of ${INCLUDE_FILE} lines`);
  const unknown = Object.keys(rest).filter((key) => !(key in KEYS));
  if (unknown.length) throw new Error(`unknown answer: ${unknown.join(", ")}`);
  const stored = { ...storedSetup(source), ...rest };
  const { setup } = checkSetup(stored);
  const include = join(source, INCLUDE_FILE);
  const before = existsSync(include) ? readFileSync(include, "utf8") : "";
  const added = copy.filter((line) => !lines(before).includes(line));
  const patterns = [...lines(before).filter(isPattern), ...added];
  const { files, checkouts, unopened } = matchingFiles(source, patterns);
  const sizes = files.map((path) => ({ path, bytes: lstatSync(join(source, path)).size }));
  const report = {
    added, files: sizes, bytes: sizes.reduce((sum, f) => sum + f.bytes, 0), checkouts, unopened,
    needsApproval: files.filter((f) => holdsCredential(source, f) && !setup.credentials.includes(f)),
    defeated: defeatedExclusions(source, patterns), reinclude: reinclude(source), written: [],
  };
  if (dryRun) return report;
  if (added.length) {
    atomicWrite(include, `${before}${before && !before.endsWith("\n") ? "\n" : ""}${added.join("\n")}\n`);
    report.written.push(INCLUDE_FILE);
  }
  mkdirSync(join(source, dirname(SETUP_FILE)), { recursive: true });
  atomicWrite(join(source, SETUP_FILE), `${JSON.stringify({ ...stored, ...setup }, null, 2)}\n`);
  report.written.push(SETUP_FILE);
  return report;
}

export function suggestBase(source) {
  const remote = remoteOf(source);
  const refs = remote ? `refs/remotes/${remote}` : "refs/heads";
  const exists = (name) => gitIn(source, ["show-ref", "--verify", "--quiet", `${refs}/${name}`]).status === 0;
  const integration = INTEGRATION_BRANCHES.find(exists);
  if (integration) return { value: integration, because: `${remote ?? "this repo"} has an integration branch of that name` };
  const fallback = defaultBranches(source)[0] ?? null;
  return { value: fallback, because: fallback ? "it is the default branch" : "no integration or default branch was found" };
}

// Worktrees a tool keeps inside the checkout say nothing about where the person wants theirs.
function suggestLocation(source) {
  const counts = new Map();
  for (const { path } of worktrees(source)) {
    const rel = toPosix(relative(source, path));
    if (rel === "" || /^\.(claude|devcycle)\//.test(rel)) continue;
    const parent = toPosix(relative(source, dirname(path))) || ".";
    counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  const [used] = [...counts].sort((a, b) => b[1] - a[1]);
  if (used) return { value: used[0], because: `${used[1]} worktree(s) of this repo are there` };
  return { value: `../${basename(source)}-worktrees`, because: "the repo has no worktree yet; beside it, its tools do not search them" };
}

// `read`'s answer, or `otherwise` where the system refuses it, such as for a database volume owned by root.
function permitted(read, otherwise) {
  try {
    return read();
  } catch (error) {
    if (error.code !== "EACCES" && error.code !== "EPERM") throw error;
    return otherwise();
  }
}

// A checkout is counted and never walked, the entry itself included. What cannot be read is named, not counted.
function measure(source, entry) {
  const total = { files: 0, bytes: 0, credentials: [], checkouts: 0, unreadable: [] };
  const visit = (rel) => permitted(() => {
    const at = join(source, rel);
    const stat = lstatSync(at);
    if (!stat.isDirectory()) {
      total.files += 1;
      total.bytes += stat.size;
      if (looksLikeCredential(rel)) total.credentials.push(rel);
    } else if (existsSync(join(at, ".git"))) total.checkouts += 1;
    else for (const name of readdirSync(at)) visit(`${rel}/${name}`);
  }, () => total.unreadable.push(rel));
  visit(entry);
  return total;
}

const escapePattern = (path) => path.replace(/[\\*?[\]]/g, "\\$&").replace(/^[!#]/, "\\$&");

function datedChildren(source, folder) {
  const names = permitted(() => readdirSync(join(source, folder)), () => []);
  const dated = names.filter(isDated);
  // Without a slash before its end a line matches that name at any depth.
  if (!dated.length) return { dated, patterns: [`${folder.includes("/") ? "" : "/"}${escapePattern(folder)}/`] };
  const inside = escapePattern(folder);
  const exclusions = new Set(dated.map((n) => (DATED.test(n) ? DATED_PATTERN : `*${BACKUP.exec(n)[0]}`)));
  return { dated, patterns: [`${inside}/*`, ...[...exclusions].map((p) => `!${inside}/${p}`)] };
}

// The tracked files that name any of `names`, which go in on stdin so that a long list fits.
function mentions(source, names) {
  if (!names.length) return [];
  const out = gitIn(source, ["grep", "-l", "-z", "-F", "-f", "-", "--", ".", ...IGNORE_FILES], { input: `${names.join("\n")}\n`, maxBuffer: LIST_BUFFER });
  return out.status === 0 ? out.stdout.split("\0").filter(Boolean) : [];
}

// Loose files of one folder as one candidate; a single one is listed as itself.
function beside(source, group) {
  const inside = (name) => `${group.path}/${name}`;
  if (group.files === 1) {
    const [name] = group.names;
    return { ...group, path: inside(name), patterns: [escapePattern(inside(name))], mentionedBy: mentions(source, [name]) };
  }
  const current = group.names.filter((name) => !isDated(name));
  return { ...group, dated: group.names.filter(isDated), patterns: current.map((name) => escapePattern(inside(name))), mentionedBy: mentions(source, current) };
}

// Every ignored or untracked entry a fresh worktree lacks, as facts. Files that lie beside tracked ones are
// reported once per folder.
function candidates(source) {
  const list = (kind, args) => gitOutput(["-C", source, "ls-files", "-z", "--others", "--exclude-standard", "--directory", ...args], { maxBuffer: LIST_BUFFER })
    .split("\0").filter(Boolean).map((path) => ({ kind, path }));
  const loose = new Map();
  const entries = [];
  for (const { kind, path } of [...list("ignored", ["--ignored"]), ...list("untracked", [])]) {
    const entry = path.replace(/\/$/, "");
    if (TOOL_STATE.has(posix.basename(entry)) || TOOL_PATHS.has(entry)) entries.push({ path: entry, kind, toolState: true });
    else if (path.endsWith("/")) {
      const total = measure(source, entry);
      if (total.files || total.checkouts || total.unreadable.length) entries.push({ path: entry, kind, ...total, ...datedChildren(source, entry), mentionedBy: mentions(source, [entry]) });
    } else if (entry.includes("/")) {
      const key = `${kind} ${posix.dirname(entry)}`;
      if (!loose.has(key)) loose.set(key, { path: posix.dirname(entry), kind, beside: "tracked files", files: 0, bytes: 0, names: [], credentials: [] });
      const group = loose.get(key);
      group.files += 1;
      group.bytes += lstatSync(join(source, entry)).size;
      group.names.push(posix.basename(entry));
      if (looksLikeCredential(entry)) group.credentials.push(entry);
    } else entries.push({ path: entry, kind, files: 1, bytes: lstatSync(join(source, entry)).size, credentials: looksLikeCredential(entry) ? [entry] : [], patterns: [`/${escapePattern(entry)}`], mentionedBy: mentions(source, [entry]) });
  }
  for (const group of loose.values()) entries.push(beside(source, group));
  return entries;
}

export function survey(source) {
  return {
    source, ...readSetup(source),
    suggest: {
      base: suggestBase(source),
      location: suggestLocation(source),
      install: Object.entries(INSTALL_BY_LOCKFILE).filter(([lock]) => existsSync(join(source, lock))).map(([lock, command]) => ({ command, because: lock })),
    },
    candidates: candidates(source),
  };
}

export const worktreeFolder = (source, location) => (isAbsolute(location) ? location : resolve(source, location));
