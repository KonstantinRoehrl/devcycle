// What one worktree holds and what is known about it, and from both the verdict whether it can be removed.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { gitIn, gitOutput } from "../core/git.mjs";
import { field } from "../core/pure/md-field-core.mjs";
import { STATE_REL } from "../core/pure/devcycle-paths.mjs";
import { recordedValue } from "../core/pure/state-field.mjs";
import { readLiveDriveLock } from "../execute/drive-lock.mjs";
import { isProtectedBranch } from "../../scripts/branch-names.mjs";
import { looseFiles } from "./worktree-files.mjs";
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
const STATUS = ["--no-optional-locks", "status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=none"];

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

export function within(folder, path) {
  const rel = relative(folder, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function statusOf(dir) {
  const entries = split(git(dir, STATUS));
  const changed = [];
  const untracked = [];
  for (let i = 0; i < entries.length; i += 1) {
    const code = entries[i].slice(0, 2);
    const path = entries[i].slice(3);
    if (code === "??") untracked.push(path);
    else changed.push(path);
    // A rename or copy is followed by the name it had before.
    if (/[RC]/.test(code)) i += 1;
  }
  return { changed, untracked };
}

// Edits in files git was told not to report (assume-unchanged, skip-worktree). Their content is hashed and
// compared with the index: git's own comparison goes by file times, which the flags exist to ignore.
function hiddenEdits(dir) {
  const flagged = split(git(dir, ["ls-files", "-v", "-z"]))
    .map((entry) => ({ tag: entry[0], path: entry.slice(2) }))
    .filter(({ tag }) => tag !== tag.toUpperCase() || tag === "S");
  if (!flagged.length) return [];
  const staged = new Map(split(git(dir, ["ls-files", "--stage", "-z"])).map((entry) => {
    const [mode, blob] = entry.split(" ");
    return [entry.slice(entry.indexOf("\t") + 1), { mode, blob }];
  }));
  const edited = new Set();
  const files = [];
  for (const { tag, path } of flagged) {
    const { mode, blob } = staged.get(path);
    if (mode === "160000") continue;
    const stat = lstatSync(join(dir, path), { throwIfNoEntry: false });
    // A sparse checkout marks what it leaves out, and a file that is not there is no edit of it.
    if (!stat) {
      if (tag.toUpperCase() !== "S") edited.add(path);
    } else if (mode === "120000" && stat.isSymbolicLink()) {
      if (git(dir, ["cat-file", "blob", blob]) !== readlinkSync(join(dir, path))) edited.add(path);
    } else if (mode !== "120000" && stat.isFile() && !/^"|\n/.test(path)) files.push({ path, blob });
    // Another kind of entry, or a name that cannot be handed to git one per line.
    else edited.add(path);
  }
  if (files.length) {
    const input = files.map((f) => `${f.path}\n`).join("");
    const hashes = git(dir, ["hash-object", "--stdin-paths"], { input, stdio: ["pipe", "pipe", "pipe"] }).split("\n");
    files.forEach((file, i) => {
      if (hashes[i] !== file.blob) edited.add(file.path);
    });
  }
  return [...edited];
}

// Why removing `dir`, a checkout inside a worktree, would lose something, or null where it would not.
function workOf(dir) {
  try {
    // A `.git` that is no repository makes git answer for the folder around it.
    if (realOf(git(dir, ["rev-parse", "--show-toplevel"]).trim()) !== realOf(dir)) return "it cannot be read";
    const { changed, untracked } = statusOf(dir);
    if (changed.length || untracked.length || hiddenEdits(dir).length) return "it has changed or untracked files";
    const [gitDir, common] = git(dir, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]).split("\n");
    // A linked worktree of another repository leaves its commits with that repository.
    if (gitDir !== common) return null;
    if (!git(dir, ["remote"]).trim()) return "it has no remote";
    const head = succeeds(dir, ["rev-parse", "--verify", "-q", "HEAD"]) ? ["HEAD"] : [];
    if (git(dir, ["rev-list", "--count", ...head, "--branches", "--tags", "--not", "--remotes"]).trim() !== "0") return "it has commits on no remote";
    return succeeds(dir, ["rev-parse", "--verify", "-q", "refs/stash"]) ? "it has a stash" : null;
  } catch {
    return "it cannot be read";
  }
}

function submodulesOf(dir, gitDir) {
  const links = split(git(dir, ["ls-files", "--stage", "-z"])).filter((entry) => entry.startsWith("160000 "));
  return [...new Set(links.map((entry) => entry.slice(entry.indexOf("\t") + 1)))].map((path) => {
    if (existsSync(join(dir, path, ".git"))) return { path, work: workOf(join(dir, path)) };
    // A submodule that was taken out again leaves its repository behind, which goes with the worktree.
    const kept = existsSync(join(gitDir, "modules"));
    return { path, work: kept ? "it is not checked out, and the worktree's git folder keeps a repository that may hold commits" : null };
  });
}

export function diskState(dir) {
  const gitDir = git(dir, ["rev-parse", "--absolute-git-dir"]).trim();
  const operation = Object.entries(OPERATIONS).find(([file]) => existsSync(join(gitDir, file)))?.[1] ?? null;
  const loose = looseFiles(dir);
  return {
    ...statusOf(dir),
    hidden: hiddenEdits(dir),
    operation,
    submodules: submodulesOf(dir, gitDir),
    nested: loose.checkouts.map((path) => ({ path, work: workOf(join(dir, path)) })),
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
  const log = (...held) => split(git(dir, ["log", "-z", "--format=%h %s", "HEAD", "--not", ...held, ...(base ? [base] : [])]));
  return { offRemote: log("--remotes"), unheld: branch ? [] : log("--branches", "--tags", "--remotes") };
}

function lossesOf(disk, commits, mergedAtHead) {
  const quoted = (line) => `commit ${line.slice(0, line.indexOf(" "))} "${line.slice(line.indexOf(" ") + 1)}"`;
  const unheld = new Set(commits.unheld);
  const work = (kind, list) => list.filter((entry) => entry.work).map((entry) => `${kind} ${entry.path}: ${entry.work}`);
  return [
    ...disk.changed.map((path) => `uncommitted: ${path}`),
    ...disk.hidden.map((path) => `uncommitted, and git was told not to report it: ${path}`),
    ...disk.untracked.map((path) => `untracked: ${path}`),
    ...(mergedAtHead ? [] : commits.offRemote.filter((line) => !unheld.has(line)).map((line) => `${quoted(line)}, on no remote`)),
    ...commits.unheld.map((line) => `${quoted(line)}, held by no branch`),
    ...(disk.operation ? [`${disk.operation} in progress`] : []),
    ...disk.loose.unreadable.map((path) => `whatever ${path} holds, since it cannot be read`),
    ...work("submodule", disk.submodules),
    ...work("checkout", disk.nested),
  ];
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
  if (disk.submodules.length) reasons.push("it has submodules");
  for (const path of disk.loose.unreadable) reasons.push(`${path} cannot be read`);
  for (const { path, work } of [...disk.submodules, ...disk.nested]) {
    if (work) reasons.push(`${path} is a git checkout with work of its own: ${work}`);
  }
  if (!branch) reasons.push("no branch is checked out in it (detached HEAD)");
  else if (branch === setup?.base || isProtectedBranch(source, branch)) reasons.push(`${branch} is a branch others build on`);
  if (sessions === null) reasons.push("running sessions are not known (`claude agents` did not answer)");
  return reasons;
}

// Why a worktree stays that has nothing open on disk, no pull request merged at HEAD and a commit made in it.
function unfinished({ dir, prs, head, base, commits }) {
  if (prs === null) return ["the pull request state is not known (`gh` did not answer)"];
  const reasons = prs.filter((p) => p.state === "OPEN").map((p) => `pull request #${p.number} is open`);
  const merged = prs.find((p) => p.state === "MERGED");
  if (merged) {
    const after = merged.headOid && succeeds(dir, ["merge-base", "--is-ancestor", merged.headOid, head])
      ? Number(git(dir, ["rev-list", "--count", `${merged.headOid}..${head}`]).trim())
      : null;
    reasons.push(after ? `${count(after, "commit")} after #${merged.number} was merged` : `pull request #${merged.number} was merged at another commit`);
  }
  if (reasons.length) return reasons;
  const closed = prs.find((p) => p.state === "CLOSED");
  if (closed) return [`pull request #${closed.number} was closed without merging`];
  if (base && succeeds(dir, ["merge-base", "--is-ancestor", head, base])) return [`its commits are part of ${base}, and no merged pull request names them`];
  return [commits.offRemote.length ? `no pull request; ${count(commits.offRemote.length, "commit is", "commits are")} on no remote` : "no pull request"];
}

function itemOf(path, record, branch) {
  const state = tryRead(() => readFileSync(join(path, STATE_REL), "utf8"), "");
  return { item: record?.item ?? (field(state, "request") || branch), stage: recordedValue(state, "stage") };
}

function fingerprintOf(path, facts, disk) {
  const files = disk ? [...disk.changed, ...disk.hidden, ...disk.untracked].map((file) => {
    const stat = lstatSync(join(path, file), { throwIfNoEntry: false });
    return [file, stat?.size ?? null, stat?.mtimeMs ?? null];
  }) : [];
  return createHash("sha256").update(JSON.stringify([...facts, files])).digest("hex").slice(0, 16);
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
      disk = diskState(entry.path);
      const { setup } = readSetup(source);
      const base = baseOf(source, entry.path, record, setup);
      const commits = head ? loseableCommits(entry.path, branch, base) : { offRemote: [], unheld: [] };
      losses = lossesOf(disk, commits, atHead !== null);
      const open = onDisk({ disk, branch, source, setup, sessions });
      if (open.length) [verdict, reasons] = ["not-ready", open];
      else if (atHead) [verdict, reasons] = ["ready", [`pull request #${atHead.number} was merged into ${atHead.base} at this commit`]];
      else if (base && succeeds(entry.path, ["merge-base", "--is-ancestor", "HEAD", base]) && !commitMadeHere(entry.path)) {
        [verdict, reasons] = ["not-started", [`no commit was made here yet; it is part of ${base}`]];
      } else [verdict, reasons] = ["not-ready", unfinished({ dir: entry.path, prs, head, base, commits })];
    } catch (error) {
      [verdict, reasons] = ["not-ready", [`its state cannot be read: ${error.message.trim()}`]];
      losses = ["whatever it holds, since its state cannot be read"];
    }
  }
  return {
    path: entry.path, name: basename(entry.path), branch, head,
    ...itemOf(entry.path, record, branch),
    verdict, reasons, losses,
    pullRequest: shown ? { number: shown.number, state: shown.state, base: shown.base } : null,
    pullRequestKnown: prs !== null,
    merged: atHead !== null,
    needsForce: Boolean(disk && (disk.changed.length || disk.untracked.length || disk.submodules.length)),
    fingerprint: fingerprintOf(entry.path, [head, branch, verdict, reasons, losses], disk),
    disk,
  };
}
