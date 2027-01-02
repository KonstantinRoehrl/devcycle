// Which other worktrees of the repo work on files an item names: by what they changed and by what their record says
// they were opened for.
import { realpathSync } from "node:fs";
import { gitIn, gitOutput } from "../core/git.mjs";
import { worktrees } from "../core/git-identity.mjs";
import { contentLanded } from "../../scripts/branch-landed.mjs";
import { readRecord } from "./worktree-record.mjs";

const QUIET = { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 };
const names = (dir, args) => gitOutput(["-C", dir, ...args], QUIET).split("\0").filter(Boolean);

export const normalPath = (path) => path.trim().replaceAll("\\", "/").replace(/^(\.\/)+/, "").replace(/\/+$/, "");
const covers = (a, b) => a === b || b.startsWith(`${a}/`);

// Whether HEAD's reflog in this worktree holds a commit that was made in it, which no merge, reset or checkout leaves.
export const commitMadeHere = (dir) =>
  /^(commit|cherry-pick|revert|am)\b/m.test(gitOutput(["-C", dir, "reflog", "show", "--format=%gs", "HEAD"], QUIET));

// A merge or a fast-forward leaves HEAD inside the base, as does a branch that was only moved onto a newer base: the
// reflog tells whether a commit was made here. One that was reset back to where it started is not landed work.
function mergedInto(dir, mergeBase, start) {
  const head = gitOutput(["-C", dir, "rev-parse", "HEAD"], QUIET).trim();
  return head === mergeBase && head !== start && commitMadeHere(dir);
}

// What one worktree works on. Landed work counts no longer, only what is uncommitted then does. A squash merge leaves
// no trace in history, so it is recognised by content.
function worksOn(dir, base, local) {
  const record = readRecord(dir);
  const mergeBase = gitOutput(["-C", dir, "merge-base", base, "HEAD"], QUIET).trim();
  const landed = mergedInto(dir, mergeBase, record?.base?.sha) || contentLanded({ root: dir, mergeBase, base, ref: "HEAD" }) === true;
  const open = [...names(dir, ["diff", "--name-only", "--no-renames", "-z", "HEAD"]), ...names(dir, ["ls-files", "--others", "--exclude-standard", "-z"]).filter((p) => !local.has(p))];
  const committed = landed ? [] : names(dir, ["diff", "--name-only", "--no-renames", "-z", mergeBase, "HEAD"]);
  return { item: record?.item ?? null, changed: [...new Set([...committed, ...open])], named: landed ? [] : (record?.paths ?? []) };
}

// `local` are the repo's declared local files: every checkout has its copy, so an untracked one is nobody's work.
export function findOverlaps({ source, base, paths, except, local }) {
  const declared = new Set(local);
  const wanted = paths.map(normalPath).filter(Boolean);
  const overlaps = [];
  const unread = [];
  for (const { path, branch } of worktrees(source)) {
    // A bare repo is listed among its worktrees and holds no files.
    if (realpathSync(path) === realpathSync(except) || gitIn(path, ["rev-parse", "--is-bare-repository"]).stdout?.trim() === "true") continue;
    try {
      const { item, changed, named } = worksOn(path, base, declared);
      const files = [...new Set([...changed, ...named])].filter((f) => wanted.some((w) => covers(w, f) || covers(f, w))).sort();
      if (files.length) overlaps.push({ worktree: path, branch, item, files });
    } catch (error) {
      unread.push({ worktree: path, reason: error.message });
    }
  }
  return { overlaps, unread };
}
