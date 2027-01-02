// Closes one picked worktree: checks it still is what was shown, saves what exists only there, looks again and
// removes it. Also clears the record of a folder that is gone, and deletes a saved archive learn has read.
import { spawnSync } from "node:child_process";
import { accessSync, constants, copyFileSync, existsSync, lstatSync, readdirSync, renameSync, rmdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { gitIn } from "../core/git.mjs";
import { worktrees } from "../core/git-identity.mjs";
import { liveSessions } from "../core/claude/sessions.mjs";
import { isPlainObject } from "../core/pure/plain-object.mjs";
import { recordWorktrees } from "../core/worktree-record.mjs";
import { retargetLink } from "./worktree-copy.mjs";
import { statOf } from "./worktree-files.mjs";
import { savedArchives, sidecarOf } from "./worktree-learned.mjs";
import { mainSince, onlyHere } from "./worktree-only-here.mjs";
import { normalPath } from "./worktree-overlap.mjs";
import { readRecord } from "./worktree-record.mjs";
import { discardSave, saveWorktree } from "./worktree-save.mjs";
import { inspectEntry, repoContext, stranded } from "./worktree-scan.mjs";
import { readSetup, sourceCheckout } from "./worktree-setup.mjs";
import { branchKept, diskState, realOf, statsOf, within } from "./worktree-state.mjs";

const texts = (value) => Array.isArray(value) && value.every((v) => typeof v === "string" && v !== "");
const ANSWERS = {
  path: [(v) => typeof v === "string" && v !== "", "a worktree's path"],
  fingerprint: [(v) => typeof v === "string" && v !== "", "the fingerprint the scan showed"],
  confirmed: [(v) => v === undefined || typeof v === "boolean", "true or false"],
  doneCheck: [(v) => v === undefined || v === "passed" || v === "failed", '"passed" or "failed"'],
  leaveOut: [(v) => v === undefined || texts(v), "a list of paths"],
  copyBack: [(v) => v === undefined || texts(v), "a list of paths"],
  credentials: [(v) => v === undefined || v === "save" || v === "leave", '"save" or "leave"'],
  credentialsShown: [(v) => v === undefined || texts(v), "a list of paths"],
};

// A refusal with more to tell than its reason: the facts as they are now, or what was saved before it stopped.
const refusal = (reason, details) => Object.assign(new Error(reason), { details });

function checkAnswers(answers) {
  if (!isPlainObject(answers)) throw new Error("the answers must be a JSON object");
  const unknown = Object.keys(answers).filter((key) => !Object.hasOwn(ANSWERS, key));
  if (unknown.length) throw new Error(`unknown answer: ${unknown.join(", ")}`);
  for (const [key, [valid, shape]] of Object.entries(ANSWERS)) if (!valid(answers[key])) throw new Error(`"${key}" must be ${shape}`);
}

// git's record of the worktree at `path`; a bare repository is listed and is none.
const locate = (all, path) => all.find((w) => (w.head || w.branch) && realOf(w.path) === realOf(path));
// Every record git has, those whose folder is gone included.
const allRecords = (source) => worktrees(source, undefined, () => true);

// A row as a refusal hands it back, without what only this file works with.
const shownRow = ({ disk, merged, ...row }) => row;

// The folders whose entries git could not delete. git drops its record of a worktree even then, which would leave
// a folder that nothing lists, so this is looked for before anything happens. Links are not followed, as git does
// not, and nothing below a named folder is named again.
function undeletable(worktree) {
  const found = [];
  const name = (folder) => relative(worktree, folder).replaceAll("\\", "/") || worktree;
  const writable = (folder) => {
    try {
      accessSync(folder, constants.W_OK | constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  const look = (folder) => {
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      found.push(name(folder));
      return;
    }
    if (entries.length && !writable(folder)) found.push(name(folder));
    else for (const entry of entries) if (entry.isDirectory()) look(join(folder, entry.name));
  };
  // The worktree's own folder is an entry of the one around it.
  if (writable(dirname(worktree))) look(worktree);
  else found.push(dirname(worktree));
  return found;
}

// The files to save, less what the user leaves out, and the changed copies to put back.
function chosen(only, answers) {
  const changed = new Set(only.changedCopies.map((c) => c.path));
  let files = only.files;
  const leftOut = [...only.leftOut];
  const leave = (matches, why) => {
    leftOut.push(...matches.map(({ path, bytes }) => ({ path, why, bytes })));
    const gone = new Set(matches);
    files = files.filter((f) => !gone.has(f));
  };
  for (const entry of answers.leaveOut ?? []) {
    const name = normalPath(entry);
    const matches = files.filter((f) => (f.path === name || f.path.startsWith(`${name}/`)) && !changed.has(f.path));
    if (!matches.length) throw new Error(`nothing that can be left out is at ${entry}`);
    leave(matches, "left out on your answer");
  }
  const credentials = files.filter((f) => only.credentials.includes(f.path));
  if (credentials.length && !answers.credentials) {
    throw new Error(`these files hold credentials and need an answer, save or leave: ${credentials.map((f) => f.path).join(", ")}`);
  }
  if (answers.credentials === "leave") leave(credentials, "credentials, left out on your answer");
  const kept = new Set(files.map((f) => f.path));
  const copyBack = (answers.copyBack ?? []).map(normalPath);
  // Asked of every changed copy: one whose credentials are left out of the archive can still be put back.
  const refused = copyBack.filter((path) => !only.changedCopies.some((c) => c.path === path && c.main === "unchanged"));
  if (refused.length) throw new Error(`cannot be put back, since it is no changed copy of a file the main checkout has left as it was: ${refused.join(", ")}`);
  return { files, leftOut, copyBack, unread: only.unread.filter((path) => kept.has(path) && !copyBack.includes(path)) };
}

// An answer about credentials covers the files the board listed and no others. The fingerprint does not show that
// one has appeared since, as git ignores it.
function checkShown(row, only, shown = []) {
  const known = new Set(shown.map(normalPath));
  const unshown = only.credentials.filter((path) => !known.has(path));
  if (!unshown.length) return;
  const now = { ...shownRow(row), only: { credentials: only.credentials } };
  throw refusal(`you were not shown these files that hold credentials, so nothing was done: ${unshown.join(", ")}`, { now });
}

// Through a file beside the target, so that the main checkout never holds half of one.
function putBack(source, worktree, copy) {
  const from = join(worktree, copy.path);
  const to = join(source, copy.path);
  const beside = `${to}.devcycle-put-back`;
  rmSync(beside, { force: true });
  if (lstatSync(from).isSymbolicLink()) symlinkSync(retargetLink(worktree, source, from).target, beside);
  else copyFileSync(from, beside);
  renameSync(beside, to);
}

// Everything of a worktree's files whose change since the save would mean something is lost.
const shapeOf = (root, disk) => JSON.stringify([
  disk.changed, disk.untracked, disk.hidden, disk.operation, disk.onlyHeld, disk.modules, disk.submodules, disk.nested,
  disk.loose.files.map((f) => [f.path, f.bytes, f.mtimeMs]),
  statsOf(root, [...disk.changed, ...disk.hidden, ...disk.untracked]),
]);

// Throws where anything moved since `before` was taken; gh is not asked again. `sessionsKnown` says whether the
// running sessions were known at the first look: where they were not, the second yes has accepted that.
function lookAgain({ path, head, goes, before, files, sessionsKnown, env }) {
  if (gitIn(path, ["rev-parse", "HEAD"]).stdout?.trim() !== head) throw new Error("its commit changed after it was saved");
  const resized = statsOf(path, files.map((f) => f.path)).some(([, size, mtimeMs], i) => size !== files[i].bytes || mtimeMs !== files[i].mtimeMs);
  if (resized || shapeOf(path, diskState(path, goes)) !== before) throw new Error("its files changed after they were saved");
  const sessions = liveSessions({ env });
  if (sessions === null && sessionsKnown) throw new Error("whether a session is running there is no longer known");
  if (sessions?.some((s) => within(realOf(path), realOf(s.cwd)))) throw new Error("a Claude Code session started there");
}

// Git for Windows leaves each junction, and the folders above it, where they are and still reports success. A
// link is unlinked and never followed, and a folder that then holds nothing goes too. Anything else stays.
export function removeLinkRemains(path) {
  const stat = statOf(path);
  if (stat?.isSymbolicLink()) unlinkSync(path);
  if (!stat?.isDirectory()) return;
  for (const name of readdirSync(path)) removeLinkRemains(join(path, name));
  if (!readdirSync(path).length) rmdirSync(path);
}

// What is left of a removed worktree's folder, as the report names it; nothing where all of it is gone.
function leftOf(path) {
  try {
    removeLinkRemains(path);
  } catch {
    // git has removed the worktree; what cannot be cleared after it is named, not a refusal.
  }
  return statOf(path) ? { leftBehind: path } : {};
}

// git refuses before it deletes anything, and then keeps its record. Once it has started, it drops the record also
// where it fails, and what is left of the folder is no worktree any more.
function removeWorktree(source, path, force) {
  const removed = gitIn(source, ["worktree", "remove", ...force, path]);
  if (removed.status === 0) return;
  const why = removed.stderr?.trim() || removed.error?.message;
  if (locate(allRecords(source), path)) throw new Error(`git did not remove it: ${why}`);
  const left = existsSync(path) ? `what is left at ${path} is no worktree any more and has to be deleted by hand` : "the folder is gone";
  throw new Error(`git dropped its record of the worktree and then failed, so ${left}: ${why}`);
}

// What a close that stops has to say and keep. The save adds nothing while the worktree still has all of it, and
// would pile up with each retry; where anything has left, it may be the only copy.
function stopped({ error, source, path, held, saved, copiedBack }) {
  const needed = !locate(allRecords(source), path) || held.some((file) => !statOf(join(path, file)));
  if (!needed) discardSave(saved);
  const back = copiedBack.length ? `; already put back into the main checkout: ${copiedBack.join(", ")}` : "";
  return refusal(`${error.message}${back}`, { ...(needed ? { saved } : {}), ...(copiedBack.length ? { copiedBack } : {}) });
}

function dropBranch({ source, row, setup }) {
  const branch = { name: row.branch, deleted: false, commit: row.head };
  const keep = (kept) => ({ ...branch, kept });
  const why = branchKept(source, { branch: row.branch, merged: row.merged, setup, held: worktrees(source).some((w) => w.branch === row.branch) });
  if (why) return keep(why);
  if (gitIn(source, ["rev-parse", "--verify", "-q", `refs/heads/${row.branch}`]).stdout?.trim() !== row.head) return keep("it moved since it was shown");
  const done = gitIn(source, ["branch", "-D", row.branch]);
  return done.status === 0 ? { ...branch, deleted: true } : keep(done.stderr.trim());
}

// `beforeRemoval` is the tests' way into the gap between the save and the second look; `run` starts tar.
export async function closeWorktree({ cwd = process.cwd(), answers, env = process.env, tempRoots, now = () => new Date(), run = spawnSync, beforeRemoval = () => {} }) {
  checkAnswers(answers);
  const repo = repoContext({ cwd, env, tempRoots });
  const { source } = repo;
  const entry = locate(repo.all, resolve(cwd, answers.path));
  if (!entry) throw new Error(`git lists no worktree at ${answers.path}`);
  if (!existsSync(entry.path)) throw new Error(`the folder of ${entry.path} is gone; \`forget\` clears its record`);
  if (repo.isTemporary(realOf(entry.path))) throw new Error(`${entry.path} is a temporary checkout of a tool, which is not closed here`);

  const row = await inspectEntry(repo, entry, env);
  const why = row.reasons.join("; ");
  if (row.fingerprint !== answers.fingerprint) throw refusal("what you were shown no longer holds, so nothing was done", { now: shownRow(row) });
  if (row.verdict === "blocked") throw new Error(`it cannot be removed: ${why}`);
  const { setup } = readSetup(source);
  const ready = row.verdict === "ready";
  const accepted = answers.confirmed === true;
  if (ready && setup?.done.length && !answers.doneCheck) throw new Error("the done check has not been answered");
  if (answers.doneCheck === "failed" && !accepted) throw new Error("its done check failed, so removing it needs the second yes");
  if (!ready && !accepted) throw new Error(`removing it needs the second yes: ${why}`);
  if (!row.disk) throw new Error(`nothing in it can be saved: ${why}`);
  // No second yes covers this: nobody can say what would be lost.
  if (row.disk.loose.unreadable.length) throw new Error(`it holds what cannot be read and so cannot be saved: ${row.disk.loose.unreadable.join(", ")}`);

  const stuck = undeletable(entry.path);
  if (stuck.length) {
    throw new Error(`git could not delete all of it, so nothing was done, since you have no permission to delete what is in ${stuck.join(", ")}`);
  }

  const before = shapeOf(entry.path, row.disk);
  const only = onlyHere({ source, worktree: entry.path, disk: row.disk });
  const { files, leftOut, copyBack, unread } = chosen(only, answers);
  checkShown(row, only, answers.credentialsShown);
  const saved = saveWorktree({ source, worktree: entry.path, facts: row, only: { ...only, files, leftOut, unread }, now, run });
  const copiedBack = [];
  let remains;
  try {
    // Before the removal: afterwards git no longer names it, and learn would lose its sessions.
    recordWorktrees(source, [entry.path]);
    await beforeRemoval();
    lookAgain({ path: entry.path, head: row.head, goes: row.disk.goes, before, files, sessionsKnown: repo.sessions !== null, env });
    // Put back only now, when nothing of ours can refuse any more, and each judged before the first is written.
    const copies = readRecord(entry.path)?.copied ?? [];
    const back = copyBack.map((path) => copies.find((c) => c.path === path));
    const moved = back.filter((copy) => mainSince(source, entry.path, copy) !== "unchanged").map((copy) => copy.path);
    if (moved.length) throw new Error(`${moved.join(", ")} changed in the main checkout, so nothing was put back`);
    for (const copy of back) {
      putBack(source, entry.path, copy);
      copiedBack.push(copy.path);
    }
    // At most one --force, and only for what the second yes named; a lock still holds against one.
    const force = row.needsForce && accepted ? ["--force"] : [];
    removeWorktree(source, entry.path, force);
    remains = leftOf(entry.path);
  } catch (error) {
    const held = [...files.map((f) => f.path), ...only.records, ...only.folders.map((name) => `.devcycle/${name}`)];
    throw stopped({ error, source, path: entry.path, held, saved, copiedBack });
  }
  return { removed: entry.path, ...remains, saved, copiedBack, leftOut, stranded: row.stranded, branch: dropBranch({ source, row, setup }) };
}

// Clears the record of one worktree whose folder is gone. `git worktree prune` would clear all of them.
export async function forgetWorktree({ cwd = process.cwd(), path, confirmed = false }) {
  const source = sourceCheckout(cwd);
  const all = allRecords(source);
  const entry = locate(all, resolve(cwd, path));
  if (!entry) throw new Error(`git lists no worktree at ${path}`);
  if (existsSync(entry.path)) throw new Error("its folder is there; it is closed, not forgotten");
  if (entry.locked !== null) throw new Error(`git has it locked${entry.locked ? `: ${entry.locked}` : ""}`);
  const commits = stranded(source, entry, all);
  if (commits.length && !confirmed) {
    throw new Error(`only this record holds ${commits.map((c) => `${c.commit} "${c.subject}"`).join(", ")}, so clearing it needs the second yes`);
  }
  recordWorktrees(source, [entry.path]);
  const removed = gitIn(source, ["worktree", "remove", entry.path]);
  if (removed.status !== 0) throw new Error(`git did not clear the record: ${removed.stderr?.trim() || removed.error?.message}`);
  return { forgotten: entry.path, stranded: commits };
}

export async function discardArchive({ cwd = process.cwd(), file }) {
  const wanted = realOf(resolve(cwd, file));
  const archive = savedArchives({ source: sourceCheckout(cwd) }).find((a) => realOf(a.file) === wanted);
  if (!archive) throw new Error(`no saved archive at ${file}`);
  if (!archive.learned) throw new Error("no learn run has started since it was saved, so it stays");
  rmSync(archive.file);
  rmSync(sidecarOf(archive.file), { force: true });
  return { discarded: archive.file, bytes: archive.bytes };
}
