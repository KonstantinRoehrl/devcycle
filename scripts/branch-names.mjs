// The branches cycle work is never committed to directly. references/branch.md § Committing owns the
// integration-branch list and how the default branch resolves; this is their one runtime spelling,
// which prose cannot hand a script or a hook.
import { spawnSync } from "node:child_process";
import { resolveCommits } from "./resolve-commits.mjs";

export const INTEGRATION_BRANCHES = ["dev", "develop", "development", "integration"];
export const USUAL_DEFAULT_BRANCHES = ["main", "master"];
// No branch name holds these, and behind `refs/heads/` git would read them as an expression on another one.
const REVISION_SYNTAX = /[\^~:]|@\{/;

// § Resolving the default branch, with git's own `init.defaultBranch` in place of its `gh` step: a
// resume never waits on the network. origin/HEAD names one branch; without it, every local branch
// that may be the default is returned, so an unresolved default protects each candidate instead of
// guessing one. Empty when no candidate exists.
export function defaultBranches(cwd) {
  const git = (...args) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true });
  const remoteHead = git("symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD");
  if (remoteHead.status === 0 && remoteHead.stdout.trim()) return [remoteHead.stdout.trim().replace(/^origin\//, "")];
  const configured = git("config", "--get", "init.defaultBranch").stdout.trim();
  const candidates = [...new Set([configured, ...USUAL_DEFAULT_BRANCHES])]
    .filter((name) => name && !REVISION_SYNTAX.test(name));
  // git resolves each name rather than this comparing it with listed ref names: letter case then
  // follows the disk, and a ref to a missing object does not count.
  const commits = resolveCommits(candidates.map((name) => `refs/heads/${name}`), { cwd });
  return candidates.filter((_, index) => commits[index]);
}

// `main` and `master` are protected beside a default of another name too. They are not added to
// defaultBranches, whose empty result says the default cannot be resolved. A caller that has just asked
// defaultBranches about `cwd` passes its answer as `defaults`.
export function isProtectedBranch(cwd, name, defaults) {
  if (INTEGRATION_BRANCHES.includes(name)) return true;
  return USUAL_DEFAULT_BRANCHES.includes(name) || (defaults ?? defaultBranches(cwd)).includes(name);
}
