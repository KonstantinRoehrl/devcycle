// What exists only in one worktree and has to be saved before it goes: its files, the cycle records learn reads
// and what is left out, each with the reason.
import { existsSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { perTaskFiles } from "../core/ledger.mjs";
import { CYCLE_ARCHIVE_RE, LEDGER_REL } from "../core/pure/devcycle-paths.mjs";
import { hashFile, holdsCredential, retargetLink, within } from "./worktree-copy.mjs";
import { diskBytes, statOf } from "./worktree-files.mjs";
import { readRecord } from "./worktree-record.mjs";
import { realOf } from "./worktree-state.mjs";

const SAME_AS_MAIN = "the main checkout has the same file";
const ARCHIVED = "a cycle archive already holds it";
const LARGEST = 3;

const targetOf = (file, link = readlinkSync(file)) => resolve(dirname(file), link);
const sameBytes = (a, b) => statOf(a)?.size === statOf(b)?.size && readFileSync(a).equals(readFileSync(b));

// Whether the folder `file` lies in is the worktree's once every link on the way is followed.
const inWorktree = (worktree, file) => within(realOf(worktree), realOf(dirname(file)));

// The main checkout's entry at `path`, or undefined where it has none of its own: through a folder that links
// into the worktree it would show the worktree's file, which goes with the worktree.
function mainStat(source, worktree, path) {
  const main = join(source, path);
  return inWorktree(worktree, main) ? undefined : statOf(main);
}

function sameAsMain(source, worktree, path, stat) {
  const main = join(source, path);
  const there = mainStat(source, worktree, path);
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
  const there = mainStat(source, worktree, copy.path);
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
  return readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory() && CYCLE_ARCHIVE_RE.test(e.name))
    .map((e) => ({ name: e.name, path: join(folder, e.name) })).sort((a, b) => a.name.localeCompare(b.name));
}

// The ledger and its per-task files go into a cycle archive of their own. What an archive that holds this same
// ledger holds too is left out.
function cycleRecords(source, worktree, archives) {
  const ledger = join(worktree, LEDGER_REL);
  const open = [...(existsSync(ledger) ? [LEDGER_REL] : []), ...perTaskFiles(worktree).map((rel) => `.devcycle/${rel.replaceAll("\\", "/")}`)];
  const inArchive = (folder, path) => join(folder, path.slice(".devcycle/".length));
  const holds = (folder, path) => existsSync(inArchive(folder, path)) && sameBytes(inArchive(folder, path), join(worktree, path));
  const holders = existsSync(ledger) ? [...archives, ...cycleArchives(source)].filter((a) => holds(a.path, LEDGER_REL)) : [];
  const held = new Set(open.filter((path) => holders.some((a) => holds(a.path, path))));
  return { records: open.filter((path) => !held.has(path)), held: [...held] };
}

const folderOf = (path, depth) => posix.dirname(path).split("/").slice(0, depth).join("/");
const total = (entries) => entries.reduce((sum, e) => sum + e.bytes, 0);

// Files left out for the same reason are listed once for their top folder, with their number and size: a line for
// each would bury the rest of the board.
function byFolder(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = JSON.stringify([entry.why, folderOf(entry.path, 1)]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return [...groups.values()].map((group) => (group.length === 1
    ? group[0]
    : { path: folderOf(group[0].path, 1), why: group[0].why, bytes: total(group), files: group.length }));
}

function largestFolders(entries) {
  const totals = new Map();
  for (const { folder, bytes } of entries) {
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

  const result = { files: [], records, folders: archives.map((a) => a.name), credentials: [], changedCopies: [], differs: [] };
  const twins = [];
  const leaveOut = (path, why, stat) => twins.push({ path, why, bytes: stat.size });
  for (const path of held) leaveOut(path, ARCHIVED, statOf(join(worktree, path)));

  // A changed copy is saved also where its folder is one that is otherwise left out.
  for (const path of new Set([...uncommitted, ...disk.loose.files.map((f) => f.path), ...copies.keys()])) {
    const file = join(worktree, path);
    const stat = statOf(file);
    // A deleted file has nothing to save, and a folder here is a checkout, judged on its own.
    if (!stat || !(stat.isFile() || stat.isSymbolicLink()) || elsewhere.has(path) || inArchive(path)) continue;
    // Behind a folder link that leads out, the file is not the worktree's; the link is listed on its own.
    if (!inWorktree(worktree, file)) continue;
    const copy = copies.get(path);
    if ((copy || ignored.has(path)) && sameAsMain(source, worktree, path, stat)) {
      leaveOut(path, SAME_AS_MAIN, stat);
      continue;
    }
    if (copy && !asCopied(file, stat, copy)) result.changedCopies.push({ path, main: mainSince(source, worktree, copy) });
    else if ((copy || ignored.has(path)) && mainStat(source, worktree, path)) result.differs.push(path);
    if (holdsCredential(worktree, path)) result.credentials.push(path);
    result.files.push({ path, bytes: stat.size, mtimeMs: stat.mtimeMs });
  }
  // The plain folders count too: they are saved like the rest.
  const sized = [
    ...[...result.files, ...records.map((path) => ({ path, bytes: statOf(join(worktree, path)).size }))]
      .map(({ path, bytes }) => ({ folder: folderOf(path, 2), bytes })),
    ...archives.map(({ name, path }) => ({ folder: `.devcycle/${name}`, bytes: diskBytes(path) })),
  ];
  // Learn reads only the plain folders, so it never reads a file that goes into the archive.
  const unread = result.files.map((f) => f.path);
  return { ...result, leftOut: [...disk.loose.leftOut, ...byFolder(twins)], unread, bytes: total(sized), largest: largestFolders(sized) };
}
