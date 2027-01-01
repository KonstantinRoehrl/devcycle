// The transcript folders of worktrees git no longer lists. Claude Code keeps a session under a folder named
// after the directory it started in, and that folder outlives the worktree. Two things say such a folder is
// this repository's: the worktree record names its path, or this repository's run records hold the hash of
// one of its sessions. Another repository's records can overrule either. File names answer all of it; one
// transcript per newly found folder is opened, up to its first `cwd`, because the folder name does not give
// the path back.
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import platform from "../workflows/lib/platform.js";
import { gitToplevel, mainCheckout } from "../src/core/git-identity.mjs";
import { eachRecord } from "../src/core/jsonl.mjs";
import { hashSession, runsDirForRepo, runsRoot, sessionHashesIn } from "../src/core/run-store.mjs";
import { recordedWorktrees, recordedWorktreesIn } from "../src/core/worktree-record.mjs";

const TRANSCRIPT = ".jsonl";

const foldersIn = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
};

const sessionsIn = (dir) => readdirSync(dir, { withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith(TRANSCRIPT)).map((e) => basename(e.name, TRANSCRIPT));

function firstCwd(file) {
  let cwd = null;
  eachRecord(file, (row) => {
    if (!row.cwd) return true;
    cwd = row.cwd;
    return false;
  });
  return cwd;
}

// The path a folder is named after, from the first of these sessions that started there.
function folderPath(dir, sessions) {
  for (const session of sessions) {
    const cwd = firstCwd(join(dir, `${session}${TRANSCRIPT}`));
    if (cwd && platform.projectSlug(cwd) === basename(dir)) return cwd;
  }
  return null;
}

/**
 * @param {{ checkout: string, liveRoots: string[], projectsDir: string, run?: Function }} opts `liveRoots`: every
 *   worktree path git lists now, whose folders the caller reads itself
 * @returns {{ folders: string[], paths: string[], leftOut: { folders: number, sessions: number } }} `folders`:
 *   this repository's other transcript folders; `paths`: what they are named after, where that is no checkout any more;
 *   `leftOut`: folders named like this repository's worktrees that nothing proves to be its own
 */
export function removedWorktrees({ checkout, liveRoots, projectsDir, run }) {
  // Records are filed under the first; a folder is judged by the second.
  const store = runsDirForRepo(gitToplevel(checkout, run));
  const main = mainCheckout(checkout, run);
  const live = new Set(liveRoots.map(platform.projectSlug));
  const recorded = new Map(recordedWorktrees(checkout, run).map((path) => [platform.projectSlug(path), path]));
  const own = sessionHashesIn(store);
  // Git may resolve the path to this repository, to another one, or to none: a removed worktree can leave
  // a plain folder behind, for which mainCheckout answers the path itself.
  const repoOf = (path) => {
    if (!existsSync(path)) return null;
    const top = mainCheckout(path, run);
    return top === path && !existsSync(join(path, ".git")) ? null : top;
  };

  const holdsMain = (path) => {
    const inside = relative(path, main);
    return !inside.startsWith("..") && !isAbsolute(inside);
  };

  // One folder name can stand for another repository's directory too: a path used again, or two paths that
  // differ only in punctuation. Its run records win when they name at least as many of the sessions as ours,
  // since one stray row of ours proves little; its worktree record wins when ours name none. The other
  // repositories' records are read only once a folder needs the answer.
  let others = null;
  const belongsElsewhere = (name, sessions, ours) => {
    others ??= foldersIn(runsRoot()).map((repo) => join(runsRoot(), repo))
      .filter((dir) => dir !== store)
      .map((dir) => ({ hashes: sessionHashesIn(dir), listed: new Set(recordedWorktreesIn(dir).map(platform.projectSlug)) }));
    return others.some(({ hashes, listed }) => {
      const theirs = sessions.filter((s) => hashes.has(hashSession(s))).length;
      return (theirs > 0 && theirs >= ours) || (!ours && listed.has(name));
    });
  };

  const folders = [], paths = [], unproven = [];
  const names = foldersIn(projectsDir);
  for (const name of names) {
    if (live.has(name)) continue;
    const dir = join(projectsDir, name);
    const sessions = sessionsIn(dir);
    if (!sessions.length) continue;
    const claimed = sessions.filter((s) => own.has(hashSession(s)));
    const path = recorded.get(name) ?? folderPath(dir, claimed);
    const repo = path && repoOf(path);
    // A plain folder that still exists may be any project's; only git having listed it makes it a worktree.
    const ownPath = path && (repo === null ? (recorded.has(name) || !existsSync(path)) && !holdsMain(path) : repo === main);
    if (!ownPath || belongsElsewhere(name, sessions, claimed.length)) {
      unproven.push({ name, sessions: sessions.length });
      continue;
    }
    folders.push(dir);
    if (repo === null) paths.push(path);
  }

  // Where this repository's worktrees live: inside the main checkout, and in every folder that held one a
  // session ran in, which leaves out the temp folder of a proof. The folder the main checkout itself sits
  // in is none of these, since every other project sits there too.
  const places = [...liveRoots, ...recorded.values(), ...paths]
    .filter((path) => names.includes(platform.projectSlug(path))).map(dirname).filter((dir) => dir !== dirname(main));
  const prefixes = [main, ...places].map((dir) => `${platform.projectSlug(dir)}-`);
  const alike = unproven.filter(({ name }) => prefixes.some((prefix) => name.startsWith(prefix)));
  return { folders, paths, leftOut: { folders: alike.length, sessions: alike.reduce((n, f) => n + f.sessions, 0) } };
}
