// The issue triager's git and GitHub module: it owns every `git` and `gh` call the triager makes,
// each degrading to a named reason instead of throwing, so a caller reports what it could not
// learn rather than guessing. scripts/issue-triage.mjs is its CLI. Every `gh` call is a read.
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { gitToplevel } from "./git-identity.mjs";

const TREE_DIR = ".devcycle/issue-triage/base";
const CLOSED_LIMIT = 1000;
const firstLine = (text) => String(text ?? "").split("\n").map((l) => l.trim()).find(Boolean);

export function createTriageGit({ cwd = process.cwd(), env = process.env, run = spawnSync } = {}) {
  // A runner that throws is treated as one that could not start the command.
  const exec = (cmd, args, options = {}) => {
    try {
      return run(cmd, args, { cwd, env, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...options }) ?? { status: null };
    } catch (error) {
      return { status: null, error };
    }
  };
  const call = (cmd, label, args) => {
    const result = exec(cmd, args);
    if (result.status === 0) return { ok: true, out: String(result.stdout ?? "") };
    return { ok: false, reason: `${label}: ${firstLine(result.stderr) ?? result.error?.code ?? `exit ${result.status}`}` };
  };
  const git = (verb, args) => call("git", `git ${verb}`, args);

  const roots = () => {
    const main = gitToplevel(cwd, (cmd, args, options) => exec(cmd, args, options));
    const top = git("rev-parse", ["rev-parse", "--show-toplevel"]);
    return { main, checkout: top.ok && top.out.trim() ? top.out.trim() : cwd };
  };

  const currentBranch = () => {
    const out = git("branch", ["branch", "--show-current"]);
    return out.ok && out.out.trim() ? out.out.trim() : null;
  };

  const head = () => {
    const out = git("rev-parse", ["rev-parse", "--short", "HEAD"]);
    return out.ok && out.out.trim() ? out.out.trim() : null;
  };

  const comparisonBase = (branches) => {
    const candidates = [...new Set(branches.filter(Boolean))];
    for (const branch of candidates) {
      if (git("rev-parse", ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]).ok) return { base: `origin/${branch}` };
    }
    const fallback = git("symbolic-ref", ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
    if (fallback.ok && fallback.out.trim()) return { base: fallback.out.trim() };
    const missing = candidates.map((b) => `origin/${b}`).join(" or ");
    return { base: null, reason: candidates.length ? `no ${missing} and no origin/HEAD` : "no origin/HEAD" };
  };

  const behind = (base, from = "HEAD") => {
    const out = git("rev-list", ["rev-list", "--count", `${from}..${base}`]);
    const count = out.ok ? Number.parseInt(out.out, 10) : Number.NaN;
    if (Number.isInteger(count)) return { behind: count };
    return { behind: null, reason: out.ok ? "git rev-list: unreadable count" : out.reason };
  };

  const changedFiles = (from, to) => {
    const out = git("diff", ["diff", "--name-only", "--no-renames", from, to]);
    return out.ok ? { files: out.out.split("\n").filter(Boolean) } : { files: null, reason: out.reason };
  };

  const closedSince = (repo, day) => {
    const out = call("gh", "gh issue list", ["issue", "list", "--repo", repo, "--state", "closed", "--search", `closed:>=${day}`, "--limit", String(CLOSED_LIMIT), "--json", "number"]);
    if (!out.ok) return { numbers: null, reason: out.reason };
    try {
      const numbers = JSON.parse(out.out).map((entry) => entry.number).sort((a, b) => a - b);
      return { numbers, capped: numbers.length >= CLOSED_LIMIT };
    } catch {
      return { numbers: null, reason: "gh issue list: unreadable output" };
    }
  };

  const treePath = () => join(roots().checkout, TREE_DIR);
  const dropWorktree = (path) => git("worktree remove", ["worktree", "remove", "--force", path]);
  const prune = () => git("worktree prune", ["worktree", "prune"]);

  const treeAdd = (base) => {
    const path = treePath();
    dropWorktree(path);
    try {
      if (existsSync(path)) rmSync(path, { recursive: true, force: true });
    } catch {
      /* the add below reports a path it still cannot use */
    }
    prune();
    const added = git("worktree add", ["worktree", "add", "--detach", path, base]);
    return added.ok ? { path } : { path: null, reason: added.reason };
  };

  const treeRemove = () => {
    const path = treePath();
    if (!existsSync(path)) return { removed: false };
    const removed = dropWorktree(path);
    if (!removed.ok) return { removed: null, reason: removed.reason };
    prune();
    return { removed: true };
  };

  const subjectLog = (base) => {
    const out = git("log", ["log", base, "--format=%h%x09%s"]);
    if (!out.ok) return { commits: null, reason: out.reason };
    const commits = out.out.split("\n").filter(Boolean).map((line) => {
      const tab = line.indexOf("\t");
      return { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
    });
    return { commits };
  };

  const treePaths = (ref) => {
    const out = git("ls-tree", ["ls-tree", "-r", "--name-only", ref]);
    return out.ok ? { paths: new Set(out.out.split("\n").filter(Boolean)) } : { paths: null, reason: out.reason };
  };

  const isAncestor = (a, b) => {
    const { status } = exec("git", ["merge-base", "--is-ancestor", a, b]);
    return status === 0 ? true : status === 1 ? false : null;
  };

  return { roots, currentBranch, head, comparisonBase, behind, changedFiles, subjectLog, treePaths, isAncestor, closedSince, treePath, treeAdd, treeRemove };
}
