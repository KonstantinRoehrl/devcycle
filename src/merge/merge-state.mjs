// What is left to do in this repo for a merged pull request: its base, its branch here and on the
// remote, and the cycle that built it. Nothing here writes. "Uncommitted" means a change to a tracked
// file: git refuses to overwrite an untracked one, and an ignored one only where it is told to, as every
// merge and switch here tells it.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isProtectedBranch } from "../../scripts/branch-names.mjs";
import { effectiveGitPolicy } from "../../scripts/git-policy.mjs";
import { mainCheckout, worktrees } from "../core/git-identity.mjs";
import { gitIn } from "../core/git.mjs";
import { STATE_FILE } from "../core/pure/devcycle-paths.mjs";
import { recordedValue, stateWord } from "../core/pure/state-field.mjs";
import { quoted } from "./declared-steps.mjs";
import { gh } from "./github.mjs";
import { repoOf } from "./pull-request.mjs";

const done = (more) => ({ status: "done", ...more });
const todo = (more) => ({ status: "todo", ...more });
const ask = (more) => ({ status: "ask", ...more });
const blocked = (reason, more) => ({ status: "blocked", reason, ...more });

export const commitOf = (checkout, ref) => gitIn(checkout, ["rev-parse", "--verify", "--quiet", ref]).stdout.trim() || null;
// False also where git cannot tell, which every caller reads as the reason to leave a branch alone.
export const isAncestor = (checkout, older, newer) => gitIn(checkout, ["merge-base", "--is-ancestor", older, newer]).status === 0;
// For a line the user pastes: cmd.exe knows only double quotes, so they stay where no shell reads inside them.
const pasted = (word) => (/["$`!]/.test(word) ? quoted(word) : `"${word}"`);
const uncommitted = (checkout) => {
  const status = gitIn(checkout, ["status", "--porcelain", "--untracked-files=no"]);
  return status.status !== 0 || status.stdout.trim() !== "";
};

// A rebase or a bisect detaches HEAD, so `git worktree list` no longer names the branches it will write back.
const WRITTEN_BACK = ["rebase-merge/head-name", "rebase-apply/head-name", "rebase-merge/update-refs", "BISECT_START"];

function writesBack(worktree, branch) {
  const paths = gitIn(worktree, ["rev-parse", "--path-format=absolute", ...WRITTEN_BACK.flatMap((file) => ["--git-path", file])]);
  return paths.stdout.split(/\r?\n/).some((path) => existsSync(path)
    && readFileSync(path, "utf8").split(/\r?\n/).some((line) => line.replace(/^refs\/heads\//, "") === branch));
}

function holders(checkout, branch) {
  const listed = worktrees(checkout);
  const holding = listed.filter((w) => w.branch === branch).map((w) => resolve(w.path));
  const stopped = listed.find((w) => writesBack(w.path, branch));
  return {
    stopped: stopped && resolve(stopped.path),
    here: holding.includes(resolve(checkout)),
    elsewhere: holding.find((path) => path !== resolve(checkout)),
  };
}

const inProgress = (branch, worktree) => `a rebase or a bisect of ${branch} is in progress in ${worktree}`;

// "" where origin has no such branch, null where it cannot be asked.
export function tipOnOrigin(checkout, branch) {
  const listed = gitIn(checkout, ["ls-remote", "origin", `refs/heads/${branch}`], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  return listed.status === 0 ? listed.stdout.split("\t")[0].trim() : null;
}

export function baseState(checkout, pull) {
  const tip = commitOf(checkout, `refs/heads/${pull.base}`);
  if (!tip) return done();
  const upstream = `refs/remotes/origin/${pull.base}`;
  if (!commitOf(checkout, upstream)) return blocked(`origin/${pull.base} is not known here; the branch may be deleted on origin`, { tip });
  if (isAncestor(checkout, upstream, tip)) return done({ tip });
  if (!isAncestor(checkout, tip, upstream))
    return blocked(`${pull.base} has commits of its own and has diverged from origin/${pull.base}`, { tip });
  const more = { tip, holdsMerge: isAncestor(checkout, pull.mergeCommit, tip) };
  const { stopped, here, elsewhere } = holders(checkout, pull.base);
  if (stopped) return blocked(inProgress(pull.base, stopped), { ...more, worktree: stopped });
  if (elsewhere)
    return blocked(`another worktree holds ${pull.base}: ${elsewhere}`,
      { ...more, worktree: elsewhere, command: `git -C ${pasted(elsewhere)} merge --ff-only --no-overwrite-ignore ${pasted(`origin/${pull.base}`)}` });
  if (here && uncommitted(checkout)) return blocked("this checkout has an uncommitted change", more);
  return todo(more);
}

export function localBranchState(checkout, pull) {
  const tip = commitOf(checkout, `refs/heads/${pull.head}`);
  if (!tip) return done();
  if (isProtectedBranch(checkout, pull.head)) return blocked(`${pull.head} is an integration or default branch`, { tip });
  if (tip !== pull.headOid) return blocked(`${pull.head} is not at the pull request's last commit`, { tip });
  const { stopped, here, elsewhere } = holders(checkout, pull.head);
  if (stopped) return blocked(inProgress(pull.head, stopped), { tip, worktree: stopped });
  if (elsewhere) return blocked(`a worktree holds ${pull.head}: ${elsewhere}`, { tip, worktree: elsewhere });
  if (!here) return todo({ tip });
  if (resolve(mainCheckout(checkout)) !== resolve(checkout))
    return blocked(`this worktree holds ${pull.head}`, { tip, worktree: checkout });
  if (uncommitted(checkout)) return blocked("this checkout has an uncommitted change", { tip });
  if (![`refs/heads/${pull.base}`, `refs/remotes/origin/${pull.base}`].some((ref) => commitOf(checkout, ref)))
    return blocked(`this checkout stands on ${pull.head}, and there is no ${pull.base} to switch to; switch away first`, { tip });
  return ask({ tip });
}

export function remoteBranchState(checkout, pull, { gitPolicy } = {}) {
  if (pull.crossRepository) return blocked("the branch belongs to a fork");
  const tip = tipOnOrigin(checkout, pull.head);
  if (tip === null) return blocked("the remote cannot be read");
  if (!tip) return done();
  if (isProtectedBranch(checkout, pull.head)) return blocked(`${pull.head} is an integration or default branch`, { tip });
  if (tip !== pull.headOid) return blocked(`the branch on the remote has a commit the pull request lacks`, { tip });
  // GitHub closes an open pull request when the branch it is based on, or comes from, is deleted.
  const open = new Set();
  for (const side of ["--base", "--head"]) {
    const listed = gh(checkout, ["pr", "list", "--state", "open", side, pull.head, "--json", "number,isCrossRepository", "--repo", repoOf(checkout).full]);
    if (!listed.ok) return blocked(listed.reason, { tip });
    // A fork's branch of this name is another branch.
    for (const row of JSON.parse(listed.text)) if (side === "--base" || !row.isCrossRepository) open.add(`#${row.number}`);
  }
  if (open.size) return blocked(`${[...open].join(", ")} is still open on this branch`, { tip });
  const policy = effectiveGitPolicy({ configured: gitPolicy, branch: pull.head, repoRoot: checkout });
  if (policy.effective === "local-commits-only") return blocked("the git policy keeps pushes out of this repo", { tip });
  return ask({ tip });
}

export function cycleState(checkout, pull) {
  const file = join(checkout, ".devcycle", STATE_FILE);
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  if (recordedValue(text, "branch") !== pull.head) return null;
  if (stateWord(text, "stage") === "done") return done();
  const tip = commitOf(checkout, `refs/heads/${pull.head}`);
  if (tip && !commitOf(checkout, `${pull.headOid}^{commit}`))
    return blocked(`the pull request's last commit is not here, so ${pull.head} cannot be compared with it`, { tip });
  if (tip && !isAncestor(checkout, tip, pull.headOid)) return blocked(`${pull.head} has a commit the pull request lacks`, { tip });
  return todo();
}
