// What one worktree holds and what is known about it, and from both the verdict whether it can be removed.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { gitIn, gitOutput, porcelainEntries } from "../core/git.mjs";
import { field } from "../core/pure/md-field-core.mjs";
import { STATE_REL } from "../core/pure/devcycle-paths.mjs";
import { recordedValue } from "../core/pure/state-field.mjs";
import { readLiveDriveLock } from "../execute/drive-lock.mjs";
import { isProtectedBranch } from "../../scripts/branch-names.mjs";
import { within } from "./worktree-copy.mjs";
import { looseFiles, statOf } from "./worktree-files.mjs";
import { commitMadeHere } from "./worktree-overlap.mjs";
import { readRecord } from "./worktree-record.mjs";
import { readSetup, remoteOf, suggestBase } from "./worktree-setup.mjs";

const QUIET = { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1024 * 1024 * 1024 };
const OPERATIONS = {
  "rebase-merge": "a rebase",
  "rebase-apply": "a rebase or a patch series",
  MERGE_HEAD: "a merge",
  CHERRY_PICK_HEAD: "a cherry-pick",
  REVERT_HEAD: "a revert",
  sequencer: "a series of cherry-picks or reverts",
  BISECT_LOG: "a bisect",
};
// A submodule's own state is read in it: asked from above, git would run there under the submodule's config.
const STATUS = ["--no-optional-locks", "status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=dirty"];

const git = (dir, args, options) => gitOutput(["-C", dir, ...args], { ...QUIET, ...options });
const split = (out) => out.split("\0").filter(Boolean);
const succeeds = (dir, args) => gitIn(dir, args).status === 0;
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// For what only describes a worktree: a file that cannot be read leaves it undescribed.
const tryRead = (read, otherwise = null) => {
  try {
    return read();
  } catch {
    return otherwise;
  }
};

// The real path, also of a folder that is not there: a session may name one.
export function realOf(path) {
  try {
    return realpathSync.native(path);
  } catch {
    const full = resolve(path);
    return dirname(full) === full ? full : join(realOf(dirname(full)), basename(full));
  }
}

export { within };

// git in the checkout at `dir`: what it prints, and through `succeeds` whether a command does. `flags` stand
// before every command and `env` replaces the environment.
function reader(dir, { flags = [], env } = {}) {
  const read = (args, options) => git(dir, [...flags, ...args], { env, ...options });
  read.succeeds = (args) => gitIn(dir, [...flags, ...args], { env }).status === 0;
  return read;
}

// How git reads a checkout found inside a worktree. Its config may name commands to run and a place to fetch
// from, and reading it must do neither. Throws where that cannot be promised.
function guardOf(dir, at = []) {
  const run = gitIn(dir, [...at, "config", "--show-scope", "--includes", "--name-only", "-z", "--get-regexp", "^filter\\."]);
  // 1 says that there is none.
  if (run.status !== 0 && run.status !== 1) throw new Error(`git could not read its config: ${run.stderr?.trim() || run.error?.message}`);
  const listed = split(run.stdout);
  const filters = new Set();
  for (let i = 0; i < listed.length; i += 2) {
    const [scope, key] = [listed[i], listed[i + 1]];
    if (scope === "local" || scope === "worktree") filters.add(key.slice("filter.".length, key.lastIndexOf(".")));
  }
  if ([...filters].some((name) => name.includes("="))) throw new Error("the name of one of its filters cannot be overridden");
  const settings = ["core.fsmonitor=false", "core.hooksPath=/dev/null", "log.showSignature=false",
    ...[...filters].flatMap((name) => ["clean=", "smudge=", "process=", "required=false"].map((set) => `filter.${name}.${set}`))];
  return {
    flags: settings.flatMap((setting) => ["-c", setting]),
    // No protocol has this name, so no object that is missing is fetched from anywhere.
    env: { ...process.env, GIT_ALLOW_PROTOCOL: "none", GIT_NO_LAZY_FETCH: "1" },
  };
}

// Each path's size and time, for telling later that it changed.
export const statsOf = (root, paths) => paths.map((path) => {
  const stat = statOf(join(root, path));
  return [path, stat?.size ?? null, stat?.mtimeMs ?? null];
});

function statusOf(git) {
  const changed = [];
  const untracked = [];
  for (const { code, path } of porcelainEntries(git(STATUS))) (code === "??" ? untracked : changed).push(path);
  return { changed, untracked };
}

// Edits in files git was told not to report (assume-unchanged, skip-worktree). Their content is hashed and
// compared with the index: git's own comparison goes by file times, which the flags exist to ignore.
function hiddenEdits(dir, git) {
  const flagged = split(git(["ls-files", "-v", "-z"]))
    .map((entry) => ({ tag: entry[0], path: entry.slice(2) }))
    .filter(({ tag }) => tag !== tag.toUpperCase() || tag === "S");
  if (!flagged.length) return [];
  const staged = new Map(split(git(["ls-files", "--stage", "-z"])).map((entry) => {
    const [mode, blob] = entry.split(" ");
    return [entry.slice(entry.indexOf("\t") + 1), { mode, blob }];
  }));
  const edited = new Set();
  const files = [];
  for (const { tag, path } of flagged) {
    const { mode, blob } = staged.get(path);
    if (mode === "160000") continue;
    const stat = statOf(join(dir, path));
    // A sparse checkout marks what it leaves out, and a file that is not there is no edit of it.
    if (!stat) {
      if (tag.toUpperCase() !== "S") edited.add(path);
    } else if (mode === "120000" && stat.isSymbolicLink()) {
      if (git(["cat-file", "blob", blob]) !== readlinkSync(join(dir, path))) edited.add(path);
    } else if (mode !== "120000" && stat.isFile() && !/^"|\n/.test(path)) files.push({ path, blob });
    // Another kind of entry, or a name that cannot be handed to git one per line.
    else edited.add(path);
  }
  if (files.length) {
    const input = files.map((f) => `${f.path}\n`).join("");
    const hashes = git(["hash-object", "--stdin-paths"], { input, stdio: ["pipe", "pipe", "pipe"] }).split("\n");
    files.forEach((file, i) => {
      if (hashes[i] !== file.blob) edited.add(file.path);
    });
  }
  return [...edited];
}

const editLines = ({ changed, hidden, untracked }) => [
  ...changed.map((path) => `uncommitted: ${path}`),
  ...hidden.map((path) => `uncommitted, and git was told not to report it: ${path}`),
  ...untracked.map((path) => `untracked: ${path}`),
];

const commitsIn = (git, args, options) => split(git(["log", "-z", "--no-show-signature", "--format=%h %s", ...args], options));
const commitOf = (line) => ({ commit: line.slice(0, line.indexOf(" ")), subject: line.slice(line.indexOf(" ") + 1) });
const commitLine = (line) => `commit ${commitOf(line).commit} "${commitOf(line).subject}"`;

const linesOf = (out) => out.split("\n").filter(Boolean);
const reflogEntries = (git, ...refs) => linesOf(git(["log", "-g", "--no-show-signature", "--format=%H", ...refs]));
// Everything the remote-tracking reflogs name, all of which was on a remote. `log -g` does not print what an entry
// moved away from, and of a commit a clone started with there may be nothing else, so the logs are read too.
function fromRemotes(git) {
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
  const movedFrom = linesOf(git(["for-each-ref", "--format=%(refname)", "refs/remotes"]))
    .flatMap((ref) => linesOf(tryRead(() => readFileSync(join(common, "logs", ref), "utf8"), "")))
    .map((line) => line.slice(0, line.indexOf(" ")))
    .filter((commit) => !/^0+$/.test(commit));
  return [...new Set([...reflogEntries(git, "--remotes"), ...movedFrom])];
}
// As `commitsIn`, with more revisions than a command line takes. Of those to leave out, one may have been pruned.
const leftOut = (commits) => commits.map((commit) => `^${commit}`);
const commitsFrom = (git, revisions, args) =>
  commitsIn(git, ["--ignore-missing", "--stdin", ...args], { input: revisions.join("\n"), stdio: ["pipe", "pipe", "pipe"] });
// The refs a linked worktree has for itself, which go with it.
const OWN_REFS = ["refs/worktree", "refs/bisect", "refs/rewritten"];

// The commits only a linked worktree holds, through what its removal deletes: its HEAD reflog, the reflog of
// `goes`, the branch deleted with it, and its own refs. A ref that stays holds a commit, and so does the reflog of
// another branch or of a remote-tracking one.
function onlyHeldHere(git, goes = null) {
  const held = [];
  const going = git.succeeds(["rev-parse", "--verify", "-q", "HEAD"])
    ? [...reflogEntries(git, "HEAD"), ...(goes ? reflogEntries(git, `refs/heads/${goes}`) : [])]
    : [];
  // With no commit named, git would start at HEAD.
  if (going.length) {
    const staying = [...reflogEntries(git, ...(goes ? [`--exclude=${goes}`] : []), "--branches"), ...fromRemotes(git)];
    const args = ["--not", ...OWN_REFS.map((ref) => `--exclude=${ref}/*`), "--all"];
    held.push(...commitsFrom(git, [...going, ...leftOut(staying)], args));
  }
  const own = linesOf(git(["for-each-ref", "--format=%(objectname)", ...OWN_REFS]));
  // HEAD's own commits are judged apart, by the caller.
  if (own.length) held.push(...commitsIn(git, [...own, "--not", "--branches", "--tags", "--remotes", "HEAD"]));
  return [...new Set(held)];
}

const operationIn = (gitDir) => Object.entries(OPERATIONS).find(([file]) => existsSync(join(gitDir, file)))?.[1] ?? null;

// The commits and the stash of a repository that goes with its folder: what each kind is, what is held of it and
// how each one reads as a line. A `note` is named and does not count as work of the checkout.
function historyIn(git) {
  const remote = git(["remote"]).trim() !== "";
  const head = git.succeeds(["rev-parse", "--verify", "-q", "HEAD"]) ? ["HEAD"] : [];
  // With no commit at all, git would have nowhere to start.
  const any = head.length || git(["for-each-ref", "--count=1", "refs/heads", "refs/tags"]).trim();
  const unpushed = any ? commitsIn(git, [...head, "--branches", "--tags", "--not", "--remotes"]) : [];
  const stashLog = (format) => linesOf(git(["log", "-g", "--no-show-signature", `--format=${format}`, "refs/stash"]));
  const stashed = git.succeeds(["rev-parse", "--verify", "-q", "refs/stash"]);
  // The commits a stash is made of are no ref's either, and are named as the stash.
  const ofStashes = new Set(stashed ? stashLog("%h %p").flatMap((line) => line.split(" ").filter((_, i) => i !== 1)) : []);
  // Every reflog goes with the folder, so only a ref keeps a commit. One that was on a remote was never only here.
  const dropped = any ? commitsFrom(git, leftOut(fromRemotes(git)), ["--reflog", "--not", "--all"]) : [];
  const reflogged = dropped.filter((line) => !ofStashes.has(commitOf(line).commit));
  return [
    { what: remote ? "commits on no remote" : "no remote", held: unpushed, line: (c) => `${commitLine(c)}, on no remote`, always: !remote },
    { held: reflogged, line: (c) => `${commitLine(c)}, held only by its reflog`, note: true },
    { what: "a stash", held: stashed ? stashLog("%h %gs") : [], line: (c) => `stash "${commitOf(c).subject}"` },
  ];
}

// What goes with a checkout or repository, from what was found in it: `work` says in short what keeps it from
// reading ready, or is null, `lost` names each thing and `stranded` the commits of its notes.
function lossOf(found) {
  const kept = found.filter(({ held, always }) => always || held.length);
  const work = kept.filter(({ note }) => !note).map(({ what }) => what);
  return {
    work: work.length ? `it has ${work.join(", ")}` : null,
    lost: kept.flatMap(({ held, line }) => held.map(line)),
    stranded: kept.filter(({ note }) => note).flatMap(({ held }) => held.map(commitOf)),
  };
}

const UNREAD = { work: "it cannot be read", lost: ["whatever it holds, since it cannot be read"], stranded: [] };
const named = (commits, where) => commits.map(({ commit, subject }) => ({ commit, subject: `${subject} (in ${where})` }));

// What removing `dir`, a checkout inside a worktree, would lose, with the size and time of each edited file.
function workOf(dir) {
  const unread = { ...UNREAD, files: [], unread: true };
  try {
    const git = reader(dir, guardOf(dir));
    // A `.git` that is no repository makes git answer for the folder around it.
    if (realOf(git(["rev-parse", "--show-toplevel"]).trim()) !== realOf(dir)) return unread;
    const edits = { ...statusOf(git), hidden: hiddenEdits(dir, git) };
    const [gitDir, common] = git(["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]).split("\n");
    const operation = operationIn(gitDir);
    const asIs = (line) => line;
    const found = [
      { what: "changed or untracked files", held: editLines(edits), line: asIs },
      { what: `${operation} in progress`, held: operation ? [`${operation} in progress`] : [], line: asIs },
      // A linked worktree of another repository leaves its commits with that repository.
      ...(gitDir === common ? historyIn(git) : []),
    ];
    return { ...lossOf(found), files: statsOf(dir, [...edits.changed, ...edits.hidden, ...edits.untracked]) };
  } catch {
    return unread;
  }
}

const gitlinks = (git) => [...new Set(split(git(["ls-files", "--stage", "-z"]))
  .filter((entry) => entry.startsWith("160000 "))
  .map((entry) => entry.slice(entry.indexOf("\t") + 1)))];

// A submodule that was taken out again leaves its repository behind, which goes with the worktree.
const notCheckedOut = (gitDir) => ({
  work: existsSync(join(gitDir, "modules")) ? "it is not checked out, and the worktree's git folder keeps a repository that may hold commits" : null,
  lost: [],
  stranded: [],
  files: [],
});

// Every submodule and every checkout git does not hold, at any depth below `root`, and every submodule repository
// none of them was read from, each with what would be lost in it. What git ignores in one that can be read is saved
// like the worktree's own, so it joins `loose`.
function checkoutsIn(root, rootGitDir, loose) {
  const submodules = [];
  const nested = [];
  const seen = new Set();
  const read = new Set();
  // The git folders that go with the worktree, each with the path its submodules are named under.
  const owners = [["", rootGitDir]];

  // `at` is empty for the worktree itself, otherwise the path of a checkout in it with a slash behind.
  function look(at, gitDir, git, checkouts) {
    for (const link of gitlinks(git)) {
      const path = `${at}${link}`;
      if (existsSync(join(root, path, ".git"))) enter(submodules, path);
      else submodules.push({ path, ...notCheckedOut(gitDir) });
    }
    for (const path of checkouts) enter(nested, `${at}${path}`);
  }

  function enter(list, path) {
    if (seen.has(path)) return;
    seen.add(path);
    const dir = join(root, path);
    const state = workOf(dir);
    list.push({ path, ...state });
    if (state.unread) return;
    const guard = guardOf(dir);
    const git = reader(dir, guard);
    const inner = looseFiles(dir, guard);
    const below = (entry) => ({ ...entry, path: `${path}/${entry.path}` });
    loose.files.push(...inner.files.filter((file) => file.kind === "ignored").map(below));
    loose.leftOut.push(...inner.leftOut.map(below));
    loose.unreadable.push(...inner.unreadable.map((file) => `${path}/${file}`));
    const gitDir = git(["rev-parse", "--absolute-git-dir"]).trim();
    read.add(realOf(gitDir));
    if (within(realOf(dir), realOf(gitDir))) owners.push([`${path}/`, gitDir]);
    look(`${path}/`, gitDir, git, inner.checkouts);
  }

  look("", rootGitDir, reader(root), loose.checkouts);
  // A submodule that was taken out or not checked out again: its repository goes with the git folder it lies in.
  for (const [at, gitDir] of owners) {
    for (const { name, dir } of submoduleRepositories(gitDir)) {
      if (read.has(realOf(dir))) continue;
      read.add(realOf(dir));
      const state = tryRead(() => lossOf(historyOf(dir)), UNREAD);
      if (state.lost.length) submodules.push({ path: `${at}${name}`, repository: true, files: [], ...state });
    }
  }
  return { submodules, nested };
}

// Where git keeps what it knows of a linked worktree, also of one whose folder is gone.
function recordFolder(source, path) {
  const records = join(git(source, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim(), "worktrees");
  const wanted = realOf(join(path, ".git"));
  const folder = readdirSync(records).map((name) => join(records, name))
    .find((dir) => tryRead(() => realOf(resolve(dir, readFileSync(join(dir, "gitdir"), "utf8").trim()))) === wanted);
  if (!folder) throw new Error(`no record names ${path}`);
  return folder;
}

// The repositories a worktree's git folder keeps for its submodules, at any depth. A submodule's name may hold
// slashes, so a folder that is no repository is looked into.
function submoduleRepositories(gitDir) {
  const found = [];
  const look = (folder, prefix) => {
    if (!existsSync(folder)) return;
    for (const entry of readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory())) {
      const dir = join(folder, entry.name);
      const name = `${prefix}${entry.name}`;
      const repository = existsSync(join(dir, "HEAD"));
      if (repository) found.push({ name, dir });
      look(repository ? join(dir, "modules") : dir, `${name}/`);
    }
  };
  look(join(gitDir, "modules"), "");
  return found;
}

// Commits in a record's own git folder that its reflog or a ref of that worktree alone holds.
const ownCommits = (source, folder) =>
  onlyHeldHere(reader(source, { flags: [`--git-dir=${folder}`, `--work-tree=${folder}`] })).map(commitOf);

// What a submodule's repository holds, read with no checkout of it.
function historyOf(dir) {
  // Its config still names a checkout that is gone, so git is given a folder that is there.
  const at = [`--git-dir=${dir}`, `--work-tree=${dir}`];
  const guard = guardOf(dir, at);
  return historyIn(reader(dir, { flags: [...at, ...guard.flags], env: guard.env }));
}

const submoduleCommits = ({ name, dir }) => named(historyOf(dir).flatMap(({ held }) => held.map(commitOf)), `submodule ${name}`);

// What only the record of a worktree whose folder is gone holds beside its HEAD, and goes when the record is
// cleared: commits of its reflog and of its own refs, and the commits and stashes of its submodules.
export function heldByRecord(source, path) {
  const orUnread = (what, read) => tryRead(read) ?? [{ commit: what, subject: "cannot be read" }];
  const folder = tryRead(() => recordFolder(source, path));
  if (!folder) return [{ commit: "its git folder", subject: "cannot be read" }];
  const repositories = tryRead(() => submoduleRepositories(folder));
  return [
    ...orUnread("its git folder", () => ownCommits(source, folder)),
    ...(repositories
      ? repositories.flatMap((repository) => orUnread(`submodule ${repository.name}`, () => submoduleCommits(repository)))
      : [{ commit: "its submodules", subject: "cannot be read" }]),
  ];
}

// `goes` is the branch the removal deletes, whose reflog holds nothing back.
export function diskState(dir, goes = null) {
  const git = reader(dir);
  const gitDir = git(["rev-parse", "--absolute-git-dir"]).trim();
  const loose = looseFiles(dir);
  return {
    ...statusOf(git),
    hidden: hiddenEdits(dir, git),
    operation: operationIn(gitDir),
    goes,
    onlyHeld: onlyHeldHere(git, goes),
    // git refuses to remove a worktree without `--force` while its git folder has this.
    modules: existsSync(join(gitDir, "modules")),
    ...checkoutsIn(dir, gitDir, loose),
    loose,
  };
}

// The commit the worktree's work is measured against, or null where none of the candidates is there.
function baseOf(source, dir, record, setup) {
  const candidates = [record?.base?.ref];
  try {
    const remote = remoteOf(source);
    const name = setup?.base ?? suggestBase(source).value;
    if (name) candidates.push(remote ? `${remote}/${name}` : name);
  } catch {
    // Several remotes and none called origin: only the recorded base can be used.
  }
  return candidates.find((ref) => ref && succeeds(dir, ["rev-parse", "--verify", "-q", `${ref}^{commit}`])) ?? null;
}

// The commits of HEAD that the base and no remote hold, and without a branch those that no ref holds at all.
function loseableCommits(dir, branch, base) {
  const log = (...held) => commitsIn(reader(dir), ["HEAD", "--not", ...held, ...(base ? [base] : [])]);
  return { offRemote: log("--remotes"), unheld: branch ? [] : log("--branches", "--tags", "--remotes") };
}

function lossesOf(disk, commits, mergedAtHead) {
  const unheld = new Set(commits.unheld);
  const work = (kind, list) => list
    .flatMap(({ path, work: short, lost }) => [...(short ? [short] : []), ...lost].map((line) => `${kind} ${path}: ${line}`));
  return [
    ...editLines(disk),
    ...(mergedAtHead ? [] : commits.offRemote.filter((line) => !unheld.has(line)).map((line) => `${commitLine(line)}, on no remote`)),
    ...commits.unheld.map((line) => `${commitLine(line)}, held by no branch`),
    ...disk.onlyHeld.map((line) => `${commitLine(line)}, held only by a reflog or ref that the removal deletes`),
    ...(disk.operation ? [`${disk.operation} in progress`] : []),
    ...disk.loose.unreadable.map((path) => `whatever ${path} holds, since it cannot be read`),
    ...work("submodule", disk.submodules),
    ...work("checkout", disk.nested),
  ];
}

// The commits that only reflogs and refs going with the removal hold. Named, and no reason to keep the worktree.
function strandedBy(disk) {
  const inside = (kind, list) => list.flatMap(({ path, stranded }) => named(stranded, `${kind} ${path}`));
  return [...disk.onlyHeld.map(commitOf), ...inside("submodule", disk.submodules), ...inside("checkout", disk.nested)];
}

// Why the branch outlives the removal of its worktree, or null where it is deleted with it, and its reflog too.
// `held` says whether another worktree has it checked out.
export function branchKept(source, { branch, merged, setup, held }) {
  if (!branch) return "no branch was checked out in it";
  if (!merged) return "not merged: no pull request of it was merged at this commit";
  if (branch === setup?.base || isProtectedBranch(source, branch)) return "others build on it";
  return held ? "another worktree holds it" : null;
}

function inUse({ path, entry, all, current, sessions }) {
  const reasons = [];
  if (entry.path === all[0]?.path) reasons.push("it is the main checkout");
  if (path === current) reasons.push("you are working in it");
  if (entry.locked !== null) reasons.push(`git has it locked${entry.locked ? `: ${entry.locked}` : ""}`);
  for (const session of sessions ?? []) {
    if (within(path, realOf(session.cwd))) reasons.push(`a Claude Code session is running there (${[session.kind, session.status].filter(Boolean).join(", ")})`);
  }
  if (readLiveDriveLock(entry.path)) reasons.push("an unattended devcycle run is working there");
  for (const other of all) {
    const inner = realOf(other.path);
    if (inner !== path && within(path, inner) && existsSync(other.path)) reasons.push(`another worktree lies inside it: ${other.path}`);
  }
  return reasons;
}

function onDisk({ disk, branch, source, setup, sessions }) {
  const reasons = [];
  const uncommitted = new Set([...disk.changed, ...disk.hidden]).size;
  if (uncommitted) reasons.push(count(uncommitted, "uncommitted file"));
  if (disk.untracked.length) reasons.push(count(disk.untracked.length, "untracked file"));
  if (disk.operation) reasons.push(`${disk.operation} is in progress`);
  if (disk.submodules.some(({ repository }) => !repository)) reasons.push("it has submodules");
  else if (disk.modules) reasons.push("its git folder still keeps submodule repositories");
  for (const path of disk.loose.unreadable) reasons.push(`${path} cannot be read`);
  for (const { path, work, repository } of [...disk.submodules, ...disk.nested]) {
    if (work) reasons.push(`${repository ? `the repository of submodule ${path} has` : `${path} is a git checkout with`} work of its own: ${work}`);
  }
  if (!branch) reasons.push("no branch is checked out in it (detached HEAD)");
  else if (branch === setup?.base || isProtectedBranch(source, branch)) reasons.push(`${branch} is a branch others build on`);
  if (sessions === null) reasons.push("running sessions are not known (`claude agents` did not answer)");
  return reasons;
}

// Why a worktree stays that has no pull request merged at HEAD and a commit made in it.
function unfinished({ dir, prs, head, base, commits }) {
  const unpushed = commits.offRemote.length ? `${count(commits.offRemote.length, "commit is", "commits are")} on no remote` : null;
  const also = (reasons) => (unpushed ? [...reasons, unpushed] : reasons);
  if (prs === null) return also(["the pull request state is not known (`gh` did not answer)"]);
  const reasons = prs.filter((p) => p.state === "OPEN").map((p) => `pull request #${p.number} is open`);
  const merged = prs.find((p) => p.state === "MERGED");
  if (merged) {
    const after = merged.headOid && succeeds(dir, ["merge-base", "--is-ancestor", merged.headOid, head])
      ? Number(git(dir, ["rev-list", "--count", `${merged.headOid}..${head}`]).trim())
      : null;
    reasons.push(after ? `${count(after, "commit")} after #${merged.number} was merged` : `pull request #${merged.number} was merged at another commit`);
  }
  if (reasons.length) return also(reasons);
  const closed = prs.find((p) => p.state === "CLOSED");
  if (closed) return also([`pull request #${closed.number} was closed without merging`]);
  if (base && succeeds(dir, ["merge-base", "--is-ancestor", head, base])) return [`its commits are part of ${base}, and no merged pull request names them`];
  return [unpushed ? `no pull request; ${unpushed}` : "no pull request"];
}

function itemOf(path, record, branch) {
  const state = tryRead(() => readFileSync(join(path, STATE_REL), "utf8"), "");
  return { item: record?.item ?? (field(state, "request") || branch), stage: recordedValue(state, "stage") };
}

function fingerprintOf(path, facts, disk) {
  const work = disk ? [disk.submodules, disk.nested, statsOf(path, [...disk.changed, ...disk.hidden, ...disk.untracked])] : [];
  return createHash("sha256").update(JSON.stringify([...facts, ...work])).digest("hex").slice(0, 16);
}

// `all` are git's worktree records, the main checkout or the bare repository first, `entry` the one to judge,
// `current` the real path of the checkout the caller works in,
// `sessions` what liveSessions answered and `pullRequests` the answer, or the promise, of pullRequestsOf for
// the entry's branch. A blocked worktree's files are not read: nothing in them could change the verdict.
export async function inspectWorktree({ source, entry, all, current, sessions, pullRequests }) {
  const prs = await pullRequests;
  const { head, branch } = entry;
  const blocked = inUse({ path: realOf(entry.path), entry, all, current, sessions });
  const record = tryRead(() => readRecord(entry.path));
  const atHead = prs?.find((p) => p.state === "MERGED" && p.headOid === head) ?? null;
  const shown = atHead ?? prs?.[0] ?? null;
  let disk = null;
  let losses = [];
  let verdict = "blocked";
  let reasons = blocked;
  if (!blocked.length) {
    try {
      const { setup } = readSetup(source);
      const held = all.some((other) => other !== entry && other.branch === branch);
      disk = diskState(entry.path, branchKept(source, { branch, merged: atHead !== null, setup, held }) ? null : branch);
      const base = baseOf(source, entry.path, record, setup);
      const commits = head ? loseableCommits(entry.path, branch, base) : { offRemote: [], unheld: [] };
      losses = lossesOf(disk, commits, atHead !== null);
      const open = onDisk({ disk, branch, source, setup, sessions });
      const fresh = !atHead && base && succeeds(entry.path, ["merge-base", "--is-ancestor", "HEAD", base]) && !commitMadeHere(entry.path);
      const pending = atHead || fresh ? [] : unfinished({ dir: entry.path, prs, head, base, commits });
      if (open.length) [verdict, reasons] = ["not-ready", [...open, ...pending]];
      else if (atHead) [verdict, reasons] = ["ready", [`pull request #${atHead.number} was merged into ${atHead.base} at this commit`]];
      else if (fresh) [verdict, reasons] = ["not-started", [`no commit was made here yet; it is part of ${base}`]];
      else [verdict, reasons] = ["not-ready", pending];
    } catch (error) {
      [verdict, reasons] = ["not-ready", [`its state cannot be read: ${error.message.trim()}`]];
      losses = ["whatever it holds, since its state cannot be read"];
    }
  }
  return {
    path: entry.path, name: basename(entry.path), branch, head,
    ...itemOf(entry.path, record, branch),
    verdict, reasons, losses,
    stranded: disk ? strandedBy(disk) : [],
    pullRequest: shown ? { number: shown.number, state: shown.state, base: shown.base } : null,
    pullRequestKnown: prs !== null,
    merged: atHead !== null,
    needsForce: Boolean(disk && (disk.changed.length || disk.untracked.length || disk.submodules.some(({ repository }) => !repository) || disk.modules)),
    fingerprint: fingerprintOf(entry.path, [head, branch, verdict, reasons, losses], disk),
    disk,
  };
}
