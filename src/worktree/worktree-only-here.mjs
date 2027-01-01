// What exists only in one worktree and has to be saved before it goes: its files, the cycle records learn reads
// and what is left out, each with the reason.
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { perTaskFiles } from "../core/ledger.mjs";
import { LEDGER_FILE, LEDGER_REL } from "../core/pure/devcycle-paths.mjs";
import { hashFile, holdsCredential, retargetLink } from "./worktree-copy.mjs";
import { readRecord } from "./worktree-record.mjs";

const CYCLE_ARCHIVE = /^archive-\d{4}-\d{2}-\d{2}-/;
const SAME_AS_MAIN = "the main checkout has the same file";
const UNCHANGED_COPY = "unchanged since it was copied from the main checkout";
const ARCHIVED = "a cycle archive already holds it";
const LARGEST = 3;

const statOf = (path) => lstatSync(path, { throwIfNoEntry: false });
const targetOf = (file, link = readlinkSync(file)) => resolve(dirname(file), link);
const sameBytes = (a, b) => statOf(a)?.size === statOf(b)?.size && readFileSync(a).equals(readFileSync(b));

function sameAsMain(source, worktree, path, stat) {
  const main = join(source, path);
  const there = statOf(main);
  if (!there) return false;
  const here = join(worktree, path);
  if (stat.isSymbolicLink()) return there.isSymbolicLink() && targetOf(here) === targetOf(here, retargetLink(source, worktree, main).target);
  return there.isFile() && there.size === stat.size && hashFile(main) === hashFile(here);
}

// Whether the file is still what `open-worktree` recorded when it copied it.
function asCopied(file, stat, copy) {
  if (copy.link !== undefined) return stat.isSymbolicLink() && targetOf(file) === targetOf(file, copy.link);
  return stat.isFile() && hashFile(file) === copy.sha256;
}

// What the main checkout's file did since the copy was made from it.
export function mainSince(source, worktree, copy) {
  const main = join(source, copy.path);
  const there = statOf(main);
  if (!there) return "gone";
  if (copy.link !== undefined) {
    const here = join(worktree, copy.path);
    return there.isSymbolicLink() && targetOf(here, retargetLink(source, worktree, main).target) === targetOf(here, copy.link) ? "unchanged" : "changed";
  }
  return there.isFile() && hashFile(main) === copy.sha256 ? "unchanged" : "changed";
}

function cycleArchives(root) {
  const folder = join(root, ".devcycle");
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory() && CYCLE_ARCHIVE.test(e.name))
    .map((e) => ({ name: e.name, path: join(folder, e.name) })).sort((a, b) => a.name.localeCompare(b.name));
}

// The ledger and its per-task files go into a cycle archive of their own where none holds the ledger yet. Where
// one does, each file it holds too is left out, and the rest is saved like any other file.
function cycleRecords(source, worktree, archives) {
  const ledger = join(worktree, LEDGER_REL);
  const open = [...(existsSync(ledger) ? [LEDGER_REL] : []), ...perTaskFiles(worktree).map((rel) => `.devcycle/${rel.replaceAll("\\", "/")}`)];
  const inArchive = (folder, path) => join(folder, path.slice(".devcycle/".length));
  const holder = existsSync(ledger) && [...archives, ...cycleArchives(source)]
    .find(({ path }) => existsSync(join(path, LEDGER_FILE)) && sameBytes(join(path, LEDGER_FILE), ledger));
  if (!holder) return { records: open, held: [] };
  return { records: [], held: open.filter((path) => existsSync(inArchive(holder.path, path)) && sameBytes(inArchive(holder.path, path), join(worktree, path))) };
}

function largestFolders(files) {
  const totals = new Map();
  for (const { path, bytes } of files) {
    const folder = posix.dirname(path).split("/").slice(0, 2).join("/");
    if (folder !== ".") totals.set(folder, (totals.get(folder) ?? 0) + bytes);
  }
  return [...totals].sort((a, b) => b[1] - a[1]).slice(0, LARGEST).map(([path, bytes]) => ({ path, bytes }));
}

// `disk` is diskState's answer for the worktree.
export function onlyHere({ source, worktree, disk }) {
  const copies = new Map((readRecord(worktree)?.copied ?? []).map((copy) => [copy.path, copy]));
  const archives = cycleArchives(worktree);
  const { records, held } = cycleRecords(source, worktree, archives);
  const uncommitted = new Set([...disk.changed, ...disk.hidden, ...disk.untracked]);
  const ignored = new Set(disk.loose.files.filter((f) => f.kind === "ignored").map((f) => f.path));
  const elsewhere = new Set([...records, ...held]);
  const inArchive = (path) => archives.some(({ name }) => path.startsWith(`.devcycle/${name}/`));

  const result = { files: [], records, folders: archives.map((a) => a.name), leftOut: [...disk.loose.leftOut], credentials: [], changedCopies: [], differs: [], unread: [] };
  const leaveOut = (path, why, stat) => result.leftOut.push({ path, why, bytes: stat.size });
  for (const path of held) leaveOut(path, ARCHIVED, statOf(join(worktree, path)));

  // A changed copy is saved also where its folder is one that is otherwise left out.
  for (const path of new Set([...uncommitted, ...disk.loose.files.map((f) => f.path), ...copies.keys()])) {
    const file = join(worktree, path);
    const stat = statOf(file);
    // A deleted file has nothing to save, and a folder here is a checkout, judged on its own.
    if (!stat || !(stat.isFile() || stat.isSymbolicLink()) || elsewhere.has(path) || inArchive(path)) continue;
    const copy = copies.get(path);
    if ((copy || ignored.has(path)) && sameAsMain(source, worktree, path, stat)) {
      leaveOut(path, SAME_AS_MAIN, stat);
      continue;
    }
    if (copy && asCopied(file, stat, copy)) {
      leaveOut(path, UNCHANGED_COPY, stat);
      continue;
    }
    if (copy) result.changedCopies.push({ path, main: mainSince(source, worktree, copy) });
    else if (ignored.has(path) && statOf(join(source, path))) result.differs.push(path);
    const credential = holdsCredential(worktree, path);
    if (credential) result.credentials.push(path);
    if (copy || credential || uncommitted.has(path)) result.unread.push(path);
    result.files.push({ path, bytes: stat.size, mtimeMs: stat.mtimeMs });
  }
  return { ...result, bytes: result.files.reduce((sum, f) => sum + f.bytes, 0), largest: largestFolders(result.files) };
}
