// The writes after-merge makes itself. Each works out the state again and acts only on the one it was
// asked about, and changes nothing once that work is done. The script deletes branches itself, where
// hooks/block-destructive-git.mjs does not look, so the check against the pull request's last commit is
// what keeps a commit from being lost.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withFooter } from "../../scripts/pr-review-post.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { gitIn } from "../core/git.mjs";
import { gh } from "./github.mjs";
import { baseState, localBranchState, remoteBranchState } from "./merge-state.mjs";
import { commentNaming, defaultBranchOf, issueReport, namesPull, repoOf } from "./pull-request.mjs";

const unchanged = { ok: true, changed: false };
const changed = (more) => ({ ok: true, changed: true, ...more });
const refused = (reason) => ({ ok: false, reason });
const lastLine = (text) => text.trim().split(/\r?\n/).pop();

// Git indents the files that are in a switch's or a merge's way, and ends on a bare "Aborting".
const said = (stderr) => (/^\t/m.test(stderr) ? stderr.trim().split(/\r?\n\s*/).join(" ") : lastLine(stderr));

function git(checkout, args, env) {
  const r = gitIn(checkout, args, env ? { env: { ...process.env, ...env } } : undefined);
  return r.status === 0 ? null : refused(said(r.stderr) || `git ${args[0]} failed`);
}

const hasBranch = (checkout, name) => gitIn(checkout, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]).status === 0;

// Null to go on; otherwise the answer for a state this action does not act on.
function stop(state, wanted, otherwise) {
  if (state.status === "done") return unchanged;
  return state.status === wanted ? null : refused(state.reason ?? otherwise);
}

export function updateBase({ checkout, pull }) {
  const state = baseState(checkout, pull);
  const answer = stop(state, "todo", `${pull.base} cannot be updated from here`);
  if (answer) return answer;
  const here = gitIn(checkout, ["branch", "--show-current"]).stdout.trim() === pull.base;
  return git(checkout, here ? ["merge", "--ff-only", "--no-overwrite-ignore", `origin/${pull.base}`] : ["fetch", "origin", `${pull.base}:${pull.base}`]) ?? changed();
}

export function switchToBase({ checkout, pull }) {
  const answer = stop(localBranchState(checkout, pull), "ask", `this checkout does not stand on ${pull.head}`);
  if (answer) return answer;
  const to = hasBranch(checkout, pull.base) ? [pull.base] : ["--track", "-c", pull.base, `origin/${pull.base}`];
  return git(checkout, ["switch", "--no-overwrite-ignore", ...to]) ?? changed();
}

function deleteLocal(checkout, pull) {
  const answer = stop(localBranchState(checkout, pull), "todo", `this checkout stands on ${pull.head}`);
  if (answer) return answer;
  // With the old commit named, git refuses when the branch moved in the meantime.
  const failed = git(checkout, ["update-ref", "-d", `refs/heads/${pull.head}`, pull.headOid]);
  if (failed) return failed;
  gitIn(checkout, ["config", "--remove-section", `branch.${pull.head}`]);
  return changed({ commit: pull.headOid });
}

function deleteRemote(checkout, pull, gitPolicy) {
  const answer = stop(remoteBranchState(checkout, pull, { gitPolicy }), "ask", `${pull.head} cannot be deleted on the remote`);
  if (answer) return answer;
  const ref = `refs/heads/${pull.head}`;
  return git(checkout, ["push", `--force-with-lease=${ref}:${pull.headOid}`, "origin", `:${ref}`], { GIT_TERMINAL_PROMPT: "0" })
    ?? changed({ commit: pull.headOid });
}

export function deleteBranch({ checkout, pull, where, gitPolicy }) {
  if (where === "local") return deleteLocal(checkout, pull);
  if (where === "remote") return deleteRemote(checkout, pull, gitPolicy);
  return refused("--where must be local or remote");
}

export function comment({ checkout, pull, issue, bodyFile }) {
  const text = readFileSync(bodyFile, "utf8");
  if (!namesPull(text, pull.number)) return refused(`the comment does not name #${pull.number}`);
  const named = defaultBranchOf(checkout);
  if (!named.name) return refused(named.reason);
  const row = issueReport({ checkout, pull, defaultBranch: named.name }).find((each) => each.number === issue);
  if (!row) return refused(`#${pull.number} names no issue #${issue}`);
  if (row.standing === "unknown") return refused(row.reason);
  const existing = commentNaming({ checkout, pull, issue });
  if (existing.reason) return refused(existing.reason);
  if (existing.url) return { ...unchanged, url: existing.url };
  const { host, full } = repoOf(checkout);
  const login = gh(checkout, ["api", "user", "--jq", ".login", "--hostname", host]);
  if (!login.ok || !login.text.trim()) return refused(login.reason ?? "gh names no login");
  const file = join(makeTempDir("after-merge-comment-"), "body.md");
  writeFileSync(file, withFooter(text, login.text.trim()));
  const posted = gh(checkout, ["issue", "comment", String(issue), "--repo", full, "--body-file", file]);
  return posted.ok ? changed({ url: posted.text.trim() }) : refused(posted.reason);
}
