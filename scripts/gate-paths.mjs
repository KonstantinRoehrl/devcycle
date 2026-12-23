// Answers one question about a gate command: which paths it names that a commit does not hold yet. A
// red gate says nothing about a commit that lacks a file the command runs. The commit gate
// (scripts/task-commit.mjs) asks it of a task commit's parent, and scripts/base-proof.mjs of the
// untouched base.
import { posix } from "node:path";
import { gitOut } from "./commit-proof.mjs";

// The directory a `cd`, `--prefix`, `-C`, `--cwd` or `--dir` gives, quoted or bare.
const GATE_DIRECTORY = /(?:(?:^|[;&|(])\s*cd\s+|(?:^|\s)(?:--prefix|-C|--cwd|--dir)(?:\s+|=))("[^"]*"|'[^']*'|[^\s;&|()'"]+)/g;

// What a gate command may name: each of its words — split at blanks, quotes and shell operators,
// without a `--flag=` or `VAR=` opening or a `::test` or `:line` selector, a Go `dir/...` pattern
// read as its directory — read from the root and from each such directory, one at a time, never
// chained. A Python dotted module name (`tests.test_new`) is not read as a path.
function gatePaths(testCmd) {
  const words = testCmd.split(/[\s;&|()<>'"`]+/).map((w) => w.replace(/^[^=]*=/, "").replace(/(::.*|(:\d+)+)$/, "")).filter(Boolean);
  const bases = ["", ...[...testCmd.matchAll(GATE_DIRECTORY)].map((m) => m[1].replace(/^["']|["']$/g, ""))];
  return bases.flatMap((base) => words.map((w) => posix.join(base, w).replace(/\/+$/, "").replace(/\/\.\.\.$/, "")));
}

// A path with every directory above it, as `ls-tree -t` lists a commit's.
const withDirectories = (path) => path.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));

// Every file and directory `commit` holds.
export const commitPaths = (root, commit) =>
  gitOut(root, ["ls-tree", "-r", "-t", "-z", "--name-only", commit]).split("\0").filter(Boolean);

// The files and directories the gate command names that the task has — in `held`, or in or above an
// entry of its `files` though never written — and `base` lacks, each once. A wildcard is lacking when
// it matches nothing there.
export function missingGatePaths(gateCmd, { files, held = [], base }) {
  const own = [...held, ...[...files].flatMap(withDirectories)];
  const holds = (paths, name) => (/[*?]/.test(name) ? paths.some((p) => posix.matchesGlob(p, name)) : paths.includes(name));
  return [...new Set(gatePaths(gateCmd))].filter((name) => holds(own, name) && !holds(base, name));
}
