// Every worktree of a repository at once: one row with its verdict for each that can be offered, the temporary
// ones summed up, and the records whose folder is gone.
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { gitIn, gitOutput } from "../core/git.mjs";
import { worktrees } from "../core/git-identity.mjs";
import { liveSessions } from "../core/claude/sessions.mjs";
import { pullRequestsOf } from "../../scripts/branch-landed.mjs";
import { diskBytes } from "./worktree-files.mjs";
import { learnedState, savedArchives, sidecarOf } from "./worktree-learned.mjs";
import { onlyHere } from "./worktree-only-here.mjs";
import { heldByRecord, inspectWorktree, realOf, within } from "./worktree-state.mjs";
import { readSetup, sourceCheckout } from "./worktree-setup.mjs";

// The commits only a detached HEAD of a folder that is gone holds. Another such folder's HEAD is no holder: its
// record can be cleared as well.
function headOnly(source, entry, all) {
  if (entry.branch || !entry.head) return [];
  const others = all.filter((other) => other !== entry && other.head && existsSync(other.path)).map((other) => other.head);
  const log = gitIn(source, ["log", "--format=%h%x09%s", entry.head, "--not", "--branches", "--tags", "--remotes", ...others]);
  if (log.status !== 0) return [{ commit: entry.head, subject: "cannot be read" }];
  return log.stdout.split("\n").filter(Boolean).map((line) => {
    const [commit, ...subject] = line.split("\t");
    return { commit, subject: subject.join("\t") };
  });
}

// The commits only the record of a folder that is gone still holds.
export const stranded = (source, entry, all) => [...headOnly(source, entry, all), ...heldByRecord(source, entry.path)];

// What the board shows of what would be saved; the file lists stay with the call that saves them.
function shownOnly(source, { path, disk }) {
  try {
    const { files, records, unread, ...shown } = onlyHere({ source, worktree: path, disk });
    return shown;
  } catch (error) {
    return { error: error.message };
  }
}

// An archive's unread files can run to thousands, so they are counted by top folder; its description names each.
function unreadInShort({ file, unread }) {
  if (!unread.length) return null;
  const folders = new Map();
  for (const path of unread) {
    const [top] = path.split("/");
    folders.set(top, [...(folders.get(top) ?? []), path]);
  }
  return {
    files: unread.length,
    why: "learn never reads them and they exist nowhere else",
    folders: [...folders].map(([top, paths]) => (paths.length === 1 ? { path: paths[0], files: 1 } : { path: top, files: paths.length })),
    list: sidecarOf(file),
  };
}

// What every worktree of the repo containing `cwd` is judged against. `env` reaches `gh` and `claude`;
// `tempRoots` are the folders whose checkouts are a tool's and never offered.
export function repoContext({ cwd = process.cwd(), env = process.env, tempRoots = [tmpdir(), "/tmp"] } = {}) {
  const source = sourceCheckout(cwd);
  const current = realOf(gitOutput(["-C", cwd, "rev-parse", "--show-toplevel"]).trim());
  const temporaryRoots = tempRoots.map(realOf);
  const isTemporary = (path) => path !== current && path !== realOf(source) && temporaryRoots.some((root) => within(root, path));
  return { source, current, isTemporary, all: worktrees(source, undefined, () => true), sessions: liveSessions({ env }) };
}

const askGh = (source, entry, env) => (entry.branch ? pullRequestsOf(source, entry.branch, { env }) : []);

export function inspectEntry({ source, all, current, sessions }, entry, env, pullRequests = askGh(source, entry, env)) {
  return inspectWorktree({ source, entry, all, current, sessions, pullRequests });
}

export async function scanWorktrees({ cwd = process.cwd(), env = process.env, tempRoots } = {}) {
  const repo = repoContext({ cwd, env, tempRoots });
  const { source, all } = repo;
  // A bare repository is listed among its worktrees and holds no files.
  const checkouts = all.filter((w) => w.head || w.branch);
  const there = checkouts.filter((w) => existsSync(w.path));
  const temporary = there.filter((w) => repo.isTemporary(realOf(w.path)));
  const offered = there.filter((w) => !temporary.includes(w));
  // Every answer of `gh` is in before the first worktree is read: the reading holds the event loop, and a call
  // whose time runs out behind it is dropped, answered or not.
  const answers = await Promise.all(offered.map((entry) => askGh(source, entry, env)));
  const rows = await Promise.all(offered
    .map(async (entry, i) => ({ ...await inspectEntry(repo, entry, env, answers[i]), bytes: diskBytes(entry.path) })));
  const { setup } = readSetup(source);
  const learned = learnedState({ source, paths: rows.map((row) => row.path), env });
  const archives = savedArchives({ source });
  return {
    source,
    worktrees: rows.map((row) => ({ ...row, learned: learned.get(row.path), ...(row.disk ? { only: shownOnly(source, row) } : {}) })),
    archives: {
      count: archives.length,
      bytes: archives.reduce((sum, a) => sum + a.bytes, 0),
      offered: archives.filter((a) => a.learned).map((a) => ({ file: a.file, bytes: a.bytes, unread: unreadInShort(a) })),
    },
    temporary: { count: temporary.length, bytes: temporary.reduce((sum, w) => sum + diskBytes(w.path), 0), paths: temporary.map((w) => w.path) },
    gone: checkouts.filter((w) => !existsSync(w.path)).map((w) => ({ path: w.path, branch: w.branch, locked: w.locked, stranded: stranded(source, w, all) })),
    doneCheck: setup?.done.length ? setup.done : null,
    recordsIgnored: gitIn(source, ["check-ignore", "-q", "--no-index", ".devcycle/worktree-archive"]).status === 0,
  };
}
