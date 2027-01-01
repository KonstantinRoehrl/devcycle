// Creates a worktree for one item at the integration branch as the remote has it now, and fills it with the repo's
// declared local files. Nothing here overwrites a file or removes a worktree or branch.
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { gitIn, gitOutput } from "../core/git.mjs";
import { copyFiles, matchingFiles } from "./worktree-copy.mjs";
import { findOverlaps, normalPath } from "./worktree-overlap.mjs";
import { readRecord, recordPath, writeRecord } from "./worktree-record.mjs";
import { readSetup, remoteOf, worktreeFolder } from "./worktree-setup.mjs";

const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
// git must fail rather than wait for a password nobody is asked for.
const network = () => ({ env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

const reasonOf = (result) => (result.stderr ?? "").trim() || result.error?.message || `git exit ${result.status}`;
function git(source, args, what, options) {
  const result = gitIn(source, args, options);
  if (result.status !== 0) throw new Error(`${what}: ${reasonOf(result)}`);
  return result.stdout.trim();
}
const hasRef = (source, ref) => gitIn(source, ["show-ref", "--verify", "--quiet", ref]).status === 0;
const isTopFolder = (dir) => existsSync(dir) && realpathSync(gitIn(dir, ["rev-parse", "--show-toplevel"]).stdout.trim() || "/") === realpathSync(dir);

function requireSetup(source) {
  const found = readSetup(source);
  if (!found.setup) throw new Error("this repo has no worktree setup yet: run the first-run questions, then `setup`");
  return found;
}

// The record of a worktree this skill opened from `source`, or null for whatever else is at `path`.
function ownRecord(source, path) {
  const record = isTopFolder(path) ? readRecord(path) : null;
  return record?.source === source ? record : null;
}

function refuseTaken(source, remote, branch, path) {
  if (lstatSync(path, { throwIfNoEntry: false })) {
    // A create that was cut short gives no reason of its own, so the rerun has to name the way on. A request for
    // another branch is not that rerun, and a resume would hand it a worktree that is another item's.
    const record = ownRecord(source, path);
    const resume = record?.complete === false && record.branch === branch ? ` and is not complete: run \`create --resume ${path}\`` : "";
    throw new Error(`${path} exists already${resume}`);
  }
  if (hasRef(source, `refs/heads/${branch}`)) throw new Error(`branch ${branch} exists already`);
  // git keeps a branch as a path, so `a` and `a/b` cannot both be. It would say so only once the worktree is there.
  const beside = git(source, ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"], "cannot list the branches")
    .split("\n").find((other) => other.startsWith(`${branch}/`) || branch.startsWith(`${other}/`));
  if (beside) throw new Error(`branch ${branch} cannot be made beside the branch ${beside}`);
  if (!remote) return;
  const listed = gitIn(source, ["ls-remote", "--exit-code", "--heads", remote, `refs/heads/${branch}`], network());
  if (listed.status === 0) throw new Error(`branch ${branch} exists already on ${remote}`);
  if (listed.status !== 2) throw new Error(`cannot ask ${remote} about branch ${branch}: ${reasonOf(listed)}`);
}

// The commit the worktree starts at. An old copy of the base is never used in place of a failed fetch.
function freshBase(source, remote, base) {
  if (!remote) return { ref: base, sha: git(source, ["rev-parse", "--verify", `refs/heads/${base}^{commit}`], `no local branch ${base}`), fetched: false };
  const ref = `refs/remotes/${remote}/${base}`;
  git(source, ["fetch", "--quiet", remote, `+refs/heads/${base}:${ref}`], `cannot fetch ${base} from ${remote}`, network());
  return { ref: `${remote}/${base}`, sha: git(source, ["rev-parse", "--verify", `${ref}^{commit}`], `no ${remote}/${base}`), fetched: true };
}

function fill({ source, worktree, setup, patterns, record }) {
  const { files, checkouts, unopened } = matchingFiles(source, patterns);
  const mine = new Set(record.copied.map((c) => c.path));
  const result = copyFiles({ source, worktree, files: files.filter((f) => !mine.has(f)), approved: setup.credentials });
  const skipped = [...result.skipped, ...checkouts.map((path) => ({ path, reason: "it is a checkout of its own" }))];
  const failed = [...result.failed, ...unopened];
  const filled = { ...record, copied: [...record.copied, ...result.copied], skipped, needsApproval: result.needsApproval, failed,
    complete: !result.needsApproval.length && !failed.length };
  writeRecord(worktree, filled);
  return { record: filled, local: files };
}

function report({ source, worktree, setup, record, local }) {
  const { overlaps, unread } = findOverlaps({ source, base: record.base.sha, paths: record.paths, except: worktree, local });
  return {
    path: worktree, branch: record.branch, base: record.base, complete: record.complete,
    copied: { files: record.copied.length, bytes: record.copied.reduce((sum, c) => sum + (c.bytes ?? 0), 0) },
    skipped: record.skipped, needsApproval: record.needsApproval, failed: record.failed,
    install: setup.install, overlaps, unread, record: recordPath(worktree),
  };
}

export function createWorktree({ source, name, branch, item, paths = [], now = new Date() }) {
  const { setup, patterns } = requireSetup(source);
  if (!PLAIN_NAME.test(name)) throw new Error(`"${name}" is not a plain folder name`);
  // git expands `@{-1}` to the branch left last, which is a name nobody typed.
  if (git(source, ["check-ref-format", "--branch", branch], `"${branch}" is not a branch name`) !== branch) throw new Error(`"${branch}" is not a branch name`);
  git(source, ["check-ref-format", "--branch", setup.base], `"${setup.base}" is not a branch name`);
  const remote = remoteOf(source);
  const worktree = join(worktreeFolder(source, setup.location), name);
  refuseTaken(source, remote, branch, worktree);
  const base = freshBase(source, remote, setup.base);
  // `git worktree add -b` keeps the branch it made when the folder or the checkout then fails. The worktree is
  // therefore added without one, and the branch is made once it is there.
  const added = gitIn(source, ["worktree", "add", "--quiet", "--detach", worktree, base.sha]);
  // A failing post-checkout hook turns the exit status red after the worktree is there.
  if (added.status !== 0 && !isTopFolder(worktree)) throw new Error(`git could not create the worktree: ${reasonOf(added)}`);
  const unfinished = `the worktree is at ${worktree} without a branch, as git could not make ${branch}`;
  git(source, ["branch", "--quiet", "--no-track", branch, base.sha], unfinished);
  git(worktree, ["symbolic-ref", "HEAD", `refs/heads/${branch}`], unfinished);
  const opened = { createdAt: now.toISOString(), item, paths: paths.map(normalPath).filter(Boolean), branch, base, source, complete: false, copied: [] };
  // Recorded before the first copy, so that one cut short can be resumed.
  writeRecord(worktree, opened);
  if (added.status !== 0)
    throw new Error(`the worktree is at ${worktree}, but git reported: ${reasonOf(added)}. Run \`create --resume ${worktree}\` to copy the files`);
  return report({ source, worktree, setup, ...fill({ source, worktree, setup, patterns, record: opened }) });
}

// Copies what a worktree of this skill still lacks, such as a credential file approved since.
export function resumeWorktree({ source, worktree }) {
  const { setup, patterns } = requireSetup(source);
  const before = ownRecord(source, worktree);
  if (!before) throw new Error(`${worktree} was not opened from ${source} by this skill`);
  return report({ source, worktree, setup, ...fill({ source, worktree, setup, patterns, record: before }) });
}
