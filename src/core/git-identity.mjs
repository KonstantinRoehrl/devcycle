// Git-repo-identity primitives shared by the run-record writer and the learn engine. Kept in its
// own module so reusing gitToplevel does not widen the dream.mjs <-> doctor.mjs <-> promotions.mjs
// dependency web (see promotions.mjs's header on the cycle that web once formed).
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { runGit } from "./git.mjs";

// The launcher taken by default. An injected `run` has spawnSync's signature, so it is handed the command too.
const viaRunner = (_command, args, options) => runGit(args, options);

// Canonicalize a linked worktree to the main checkout that owns the shared .git, so every
// worktree of one repo resolves to one toplevel (issue #104). --git-common-dir's parent is the
// main root and is byte-identical to --show-toplevel on a normal checkout.
export function gitToplevel(cwd, run = viaRunner) {
  const common = run(
    "git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"],
    { encoding: "utf8", windowsHide: true });
  if (common.status === 0 && common.stdout.trim()) return dirname(common.stdout.trim());
  const top = run("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", windowsHide: true });
  return top.status === 0 ? top.stdout.trim() : cwd;
}

// The main working tree as git itself names it, and the shared git directory (`common`, "" outside a
// repository). `checkout` is "" where git names none: for a bare repository, which has none, and from a linked
// worktree unless the shared directory records its checkout, as a submodule's does.
export function mainWorkingTree(cwd, run = viaRunner) {
  const ask = (dir, ...flags) => {
    const out = run("git", ["-C", dir, "rev-parse", "--path-format=absolute", ...flags], { encoding: "utf8", windowsHide: true });
    return out.status === 0 ? out.stdout.trim() : "";
  };
  const [gitDir, common] = ask(cwd, "--git-dir", "--git-common-dir").split(/\r?\n/);
  // The two are one only in the main working tree. A linked one has to ask the shared directory.
  return { checkout: common ? ask(gitDir === common ? cwd : common, "--show-toplevel") : "", common };
}

// The main working tree's checkout, for what belongs to a checkout. gitToplevel names the folder the shared
// git directory sits in, which for a submodule is `<superproject>/.git/modules`, the same for every sibling;
// run records stay filed under that.
export function mainCheckout(cwd, run = viaRunner) {
  const { checkout, common } = mainWorkingTree(cwd, run);
  // Where git names no checkout, the shared directory is taken to sit inside it.
  return checkout || (common ? dirname(common) : gitToplevel(cwd, run));
}

// Every worktree of the repo containing repoRoot whose directory still exists: absolute path,
// checked-out branch (null when detached), HEAD commit (null where there is none), git's lock reason
// (null when unlocked, "" when no reason was given) and whether git marks it prunable. One `git worktree
// list` — never a per-session git call — keeps corpus gathering slug-scoped (spec §10). The
// exists check decides what is listed, since not every git version prints `prunable`. On any git
// failure the result is [].
export function worktrees(repoRoot, run = viaRunner, exists = existsSync) {
  const out = run("git", ["-C", repoRoot, "worktree", "list", "--porcelain"], { encoding: "utf8" });
  if (!out || out.status !== 0 || !out.stdout) return [];
  return out.stdout.split(/\r?\n\s*\r?\n/)
    .map((block) => {
      const lines = block.split(/\r?\n/);
      const path = lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length).trim();
      const ref = lines.find((l) => l.startsWith("branch refs/heads/"));
      const head = lines.find((l) => l.startsWith("HEAD "))?.slice("HEAD ".length).trim();
      const lock = lines.find((l) => l === "locked" || l.startsWith("locked "));
      return {
        path,
        branch: ref ? ref.slice("branch refs/heads/".length).trim() : null,
        head: head && !/^0+$/.test(head) ? head : null,
        locked: lock === undefined ? null : lock.slice("locked ".length).trim(),
        prunable: lines.some((l) => l === "prunable" || l.startsWith("prunable ")),
      };
    })
    .filter((w) => w.path && exists(w.path));
}

// Every live worktree of the repo containing repoRoot, absolute paths. On any git failure the
// result is [repoRoot], i.e. today's single-checkout behavior.
export function worktreeRoots(repoRoot, run = viaRunner, exists = existsSync) {
  const roots = worktrees(repoRoot, run, exists).map((w) => w.path);
  return roots.length ? roots : [repoRoot];
}
