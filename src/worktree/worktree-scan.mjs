// Every worktree of a repository at once: one row with its verdict for each that can be offered, the temporary
// ones summed up, and the records whose folder is gone.
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { gitIn, gitOutput } from "../core/git.mjs";
import { worktrees } from "../core/git-identity.mjs";
import { liveSessions } from "../core/claude/sessions.mjs";
import { pullRequestsOf } from "../../scripts/branch-landed.mjs";
import { diskBytes } from "./worktree-files.mjs";
import { inspectWorktree, realOf, within } from "./worktree-state.mjs";
import { readSetup, sourceCheckout } from "./worktree-setup.mjs";

// The commits only the record of a folder that is gone still holds.
function stranded(source, entry, all) {
  if (entry.branch || !entry.head) return [];
  const others = all.filter((other) => other !== entry && other.head).map((other) => other.head);
  const log = gitIn(source, ["log", "--format=%h%x09%s", entry.head, "--not", "--branches", "--tags", "--remotes", ...others]);
  if (log.status !== 0) return [{ commit: entry.head, subject: "cannot be read" }];
  return log.stdout.split("\n").filter(Boolean).map((line) => {
    const [commit, ...subject] = line.split("\t");
    return { commit, subject: subject.join("\t") };
  });
}

// `env` reaches `gh` and `claude`; `tempRoots` are the folders whose checkouts are a tool's and never offered.
export async function scanWorktrees({ cwd = process.cwd(), env = process.env, tempRoots = [tmpdir(), "/tmp"] } = {}) {
  const source = sourceCheckout(cwd);
  const current = realOf(gitOutput(["-C", cwd, "rev-parse", "--show-toplevel"]).trim());
  const all = worktrees(source, undefined, () => true);
  // A bare repository is listed among its worktrees and holds no files.
  const checkouts = all.filter((w) => w.head || w.branch);
  const temporaryRoots = tempRoots.map(realOf);
  const isTemporary = (path) => path !== current && path !== realOf(source) && temporaryRoots.some((root) => within(root, path));
  const there = checkouts.filter((w) => existsSync(w.path));
  const temporary = there.filter((w) => isTemporary(realOf(w.path)));
  const sessions = liveSessions({ env });
  const rows = await Promise.all(there.filter((w) => !temporary.includes(w)).map(async (entry) => {
    const pullRequests = entry.branch ? pullRequestsOf(source, entry.branch, { env }) : [];
    const row = await inspectWorktree({ source, entry, all, current, sessions, pullRequests });
    return { ...row, bytes: diskBytes(entry.path) };
  }));
  const { setup } = readSetup(source);
  return {
    source,
    worktrees: rows,
    temporary: { count: temporary.length, bytes: temporary.reduce((sum, w) => sum + diskBytes(w.path), 0), paths: temporary.map((w) => w.path) },
    gone: checkouts.filter((w) => !existsSync(w.path)).map((w) => ({ path: w.path, branch: w.branch, locked: w.locked, stranded: stranded(source, w, all) })),
    doneCheck: setup?.done.length ? setup.done : null,
    recordsIgnored: gitIn(source, ["check-ignore", "-q", "--no-index", ".devcycle/worktree-archive"]).status === 0,
  };
}
