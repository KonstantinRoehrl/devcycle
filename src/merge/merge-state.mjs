// What is left to do in this repo for a merged pull request: its base, its branch here and on the
// remote, and the cycle that built it. Nothing here writes. "Uncommitted" means a change to a tracked
// file: git itself refuses to overwrite an untracked one.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isProtectedBranch } from "../../scripts/branch-names.mjs";
import { effectiveGitPolicy } from "../../scripts/git-policy.mjs";
import { mainCheckout, worktrees } from "../core/git-identity.mjs";
import { gitIn } from "../core/git.mjs";
import { STATE_FILE } from "../core/pure/devcycle-paths.mjs";
import { recordedValue, stateWord } from "../core/pure/state-field.mjs";
import { readRecord } from "./approvals.mjs";
import { gh } from "./pull-request.mjs";

const done = (more) => ({ status: "done", ...more });
const todo = (more) => ({ status: "todo", ...more });
const ask = (more) => ({ status: "ask", ...more });
const blocked = (reason, more) => ({ status: "blocked", reason, ...more });

const commitOf = (checkout, ref) => gitIn(checkout, ["rev-parse", "--verify", "--quiet", ref]).stdout.trim() || null;
// False also where git cannot tell, which every caller reads as the reason to leave a branch alone.
const isAncestor = (checkout, older, newer) => gitIn(checkout, ["merge-base", "--is-ancestor", older, newer]).status === 0;
const uncommitted = (checkout) => {
  const status = gitIn(checkout, ["status", "--porcelain", "--untracked-files=no"]);
  return status.status !== 0 || status.stdout.trim() !== "";
};

function holders(checkout, branch) {
  const holding = worktrees(checkout).filter((w) => w.branch === branch).map((w) => resolve(w.path));
  return { here: holding.includes(resolve(checkout)), elsewhere: holding.find((path) => path !== resolve(checkout)) };
}

export function baseState(checkout, pull) {
  const tip = commitOf(checkout, `refs/heads/${pull.base}`);
  if (!tip) return done();
  const upstream = `refs/remotes/origin/${pull.base}`;
  if (!commitOf(checkout, upstream)) return blocked(`origin/${pull.base} is not known here`, { tip });
  if (isAncestor(checkout, upstream, tip)) return done({ tip });
  if (!isAncestor(checkout, tip, upstream))
    return blocked(`${pull.base} has commits of its own and has diverged from origin/${pull.base}`, { tip });
  const more = { tip, holdsMerge: isAncestor(checkout, pull.mergeCommit, tip) };
  const { here, elsewhere } = holders(checkout, pull.base);
  if (elsewhere)
    return blocked(`another worktree holds ${pull.base}: ${elsewhere}`,
      { ...more, worktree: elsewhere, command: `git -C "${elsewhere}" merge --ff-only origin/${pull.base}` });
  if (here && uncommitted(checkout)) return blocked("this checkout has an uncommitted change", more);
  return todo(more);
}

export function localBranchState(checkout, pull) {
  const tip = commitOf(checkout, `refs/heads/${pull.head}`);
  if (!tip) return done();
  if (isProtectedBranch(checkout, pull.head)) return blocked(`${pull.head} is an integration or default branch`, { tip });
  if (tip !== pull.headOid) return blocked(`${pull.head} is not at the pull request's last commit`, { tip });
  const { here, elsewhere } = holders(checkout, pull.head);
  if (elsewhere) return blocked(`a worktree holds ${pull.head}: ${elsewhere}`, { tip, worktree: elsewhere });
  if (!here) return todo({ tip });
  if (resolve(mainCheckout(checkout)) !== resolve(checkout))
    return blocked(`this worktree holds ${pull.head}`, { tip, worktree: checkout });
  return uncommitted(checkout) ? blocked("this checkout has an uncommitted change", { tip }) : ask({ tip });
}

export function remoteBranchState(checkout, pull, { gitPolicy } = {}) {
  if (pull.crossRepository) return blocked("the branch belongs to a fork");
  const listed = gitIn(checkout, ["ls-remote", "origin", `refs/heads/${pull.head}`], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  if (listed.status !== 0) return blocked("the remote cannot be read");
  const tip = listed.stdout.split("\t")[0].trim();
  if (!tip) return done();
  if (isProtectedBranch(checkout, pull.head)) return blocked(`${pull.head} is an integration or default branch`, { tip });
  if (tip !== pull.headOid) return blocked(`the branch on the remote has a commit the pull request lacks`, { tip });
  const stacked = gh(checkout, ["pr", "list", "--state", "open", "--base", pull.head, "--json", "number", "--repo", readRecord(checkout).repo]);
  if (!stacked.ok) return blocked(stacked.reason, { tip });
  const open = JSON.parse(stacked.text).map((row) => `#${row.number}`);
  if (open.length) return blocked(`${open.join(", ")} is still open on this branch`, { tip });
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
  if (tip && !isAncestor(checkout, tip, pull.headOid)) return blocked(`${pull.head} has a commit the pull request lacks`, { tip });
  return todo();
}
