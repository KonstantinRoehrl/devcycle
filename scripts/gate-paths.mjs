// Answers one question about a gate command: which paths it names that a commit does not hold yet. A
// red gate says nothing about a commit that lacks a file the command runs. The commit gate
// (scripts/task-commit.mjs) asks it of a task commit's parent, and scripts/base-proof.mjs of the
// untouched base.
// It owns too which of a task's Files the work tree has changed (`changedTaskFiles`): what the task's
// commit takes, and what scripts/early-proof.mjs snapshots to prove ahead of that commit.
import { posix } from "node:path";
import { gitOut } from "./commit-proof.mjs";

// The directory a `cd`, `--prefix`, `-C`, `--cwd` or `--dir` gives, quoted or bare.
const GATE_DIRECTORY = /(?:(?:^|[;&|(])\s*cd\s+|(?:^|\s)(?:--prefix|-C|--cwd|--dir)(?:\s+|=))("[^"]*"|'[^']*'|[^\s;&|()'"]+)/g;

// A word no subcommand or script name is written like (`npm test`, `cargo build`).
const PATH_SPELLING = /[./]/;

// What a gate command may name: each of its words — split at blanks, quotes and shell operators,
// without a `--flag=` or `VAR=` opening or a `::test` or `:line` selector, a Go `dir/...` pattern
// read as its directory — read from the root and from each such directory, one at a time, never
// chained. A Python dotted module name (`tests.test_new`) is not read as a path. With
// `spelledAsPathOnly`, a word counts only when it is written as a path, or is a directory such a flag or
// a `cd` gives.
function gatePaths(testCmd, spelledAsPathOnly) {
  const words = testCmd.split(/[\s;&|()<>'"`]+/).map((w) => w.replace(/^[^=]*=/, "").replace(/(::.*|(:\d+)+)$/, "")).filter(Boolean);
  const directories = [...testCmd.matchAll(GATE_DIRECTORY)].map((m) => m[1].replace(/^["']|["']$/g, ""));
  const read = spelledAsPathOnly ? [...directories, ...words.filter((w) => PATH_SPELLING.test(w))] : words;
  const under = (base) => (w) => posix.join(base, w).replace(/\/+$/, "").replace(/\/\.\.\.$/, "");
  return ["", ...directories].flatMap((base) => read.map(under(base)));
}

// A path with every directory above it, as `ls-tree -t` lists a commit's.
const withDirectories = (path) => path.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));

// Every file and directory `commit` holds.
export const commitPaths = (root, commit) =>
  gitOut(root, ["ls-tree", "-r", "-t", "-z", "--name-only", commit]).split("\0").filter(Boolean);

// The files and directories the gate command names that the task has — in `held`, or in or above an
// entry of its `files` though never written — and `base` lacks, each once. A wildcard is lacking when
// it matches nothing there. The base proof passes `spelledAsPathOnly` for a path that excuses a red;
// where a path it finds keeps the red — the commit gate, and the base proof's look for a later task's
// path — every word is read.
export function missingGatePaths(gateCmd, { files, held = [], base, spelledAsPathOnly = false }) {
  const own = [...held, ...[...files].flatMap(withDirectories)];
  const holds = (paths, name) => (/[*?]/.test(name) ? paths.some((p) => posix.matchesGlob(p, name)) : paths.includes(name));
  return [...new Set(gatePaths(gateCmd, spelledAsPathOnly))].filter((name) => holds(own, name) && !holds(base, name));
}

// The task's changed Files the commit names, and those `git add` must take: all but a path already
// gone from the index — a staged deletion, a staged rename's source — which `git add` refuses as
// matching nothing. A path new to the index and since deleted from the work tree — added, renamed or
// copied, then removed — is no change against HEAD: `git add` drops it from the index, after which
// git knows it nowhere and a commit naming it fails. `-z` keeps paths verbatim; a rename's or copy's
// source path follows its entry as a field of its own. Either status column may carry the R — X for a
// staged rename, Y for a work-tree one `git add -N <new>` made visible — and a renamed-away Files path
// is a deletion the commit takes. A plain status may rewrite the shared index; `optionalLocks: false`
// leaves it as it was.
export function changedTaskFiles(cwd, files, { optionalLocks = true } = {}) {
  const locks = optionalLocks ? [] : ["--no-optional-locks"];
  const status = ["--literal-pathspecs", ...locks, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ...files];
  const fields = gitOut(cwd, status).split("\0");
  const changed = [];
  const toAdd = [];
  const take = (path, { add = true, commit = true } = {}) => {
    if (!files.has(path)) return;
    if (commit) changed.push(path);
    if (add) toAdd.push(path);
  };
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry) continue;
    const [x, y] = entry;
    take(entry.slice(3), { add: x !== "D", commit: !(/[ARC]/.test(x) && y === "D") });
    if (!/[RC]/.test(x + y)) continue;
    const source = fields[++i];
    if (y === "R") take(source);
    else if (x === "R") take(source, { add: false });
  }
  return { changed, toAdd };
}
