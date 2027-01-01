// Copies a checkout's declared local files into a worktree of the same repo: never over a file that is there,
// never through a link, and with a named reason for each one left out.
import { createHash } from "node:crypto";
import { closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readSync, readlinkSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { gitIn } from "../core/git.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { looksLikeCredential } from "./credential-names.mjs";

const CHUNK = 1024 * 1024;
const LIST_BUFFER = 1024 * 1024 * 1024;
const UNOPENED = /^warning: could not open directory '([\s\S]*?\/)': (.+)$/gm;

const insideOf = (base, path) => {
  const rel = relative(base, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

// git does the matching, so hidden files and odd names are neither missed nor split. It lists a checkout inside
// this one as its folder, with a trailing slash. Past a folder it cannot open it still exits 0 and only warns, in
// the user's language unless told otherwise. Which of those folders a line reaches is not worked out (`local/`
// matches at any depth), so each is named wherever some line declares anything.
export function matchingFiles(source, patterns) {
  const file = join(makeTempDir("devcycle-include-"), "patterns");
  writeFileSync(file, `${patterns.join("\n")}\n`);
  const result = gitIn(source, ["ls-files", "--others", "--ignored", `--exclude-from=${file}`, "-z"],
    { maxBuffer: LIST_BUFFER, env: { ...process.env, LC_ALL: "C" } });
  if (result.status !== 0) throw new Error(`git could not list the declared files: ${result.stderr?.trim() || result.error?.message}`);
  process.stderr.write(result.stderr);
  const listed = result.stdout.split("\0").filter(Boolean);
  const declares = patterns.some((p) => p.trim() && !/^[!#]/.test(p));
  const unopened = [...(declares ? result.stderr.matchAll(UNOPENED) : [])]
    .map(([, path, why]) => ({ path, reason: `git could not open this folder (${why}), so no declared file in it could be copied` }));
  return { files: listed.filter((p) => !p.endsWith("/")), checkouts: listed.filter((p) => p.endsWith("/")), unopened };
}

// Where `target` lies within the checkout `source`, or null where it does not. A link may spell the checkout through
// another linked folder, so the folders on the way to the target are resolved, outermost first: a link the target
// itself names inside the checkout stays the one it points at.
function placeInside(source, target) {
  const named = [source, realpathSync(source)].find((b) => insideOf(b, target));
  if (named) return relative(named, target);
  const root = realpathSync.native(source);
  const way = [target];
  while (dirname(way[0]) !== way[0]) way.unshift(dirname(way[0]));
  for (const at of way) {
    if (!existsSync(at)) break;
    const real = realpathSync.native(at);
    if (insideOf(root, real)) return relative(root, join(real, relative(at, target)));
  }
  return null;
}

// Where a link of `source` must point from the same place in `worktree`: one into the checkout stays inside the
// worktree, one out of it keeps its target, made absolute because the worktree lies elsewhere. A relative link
// that leaves the checkout and comes back by its folder name would lead back into `source`, so it is not kept.
export function retargetLink(source, worktree, file) {
  const link = readlinkSync(file);
  const target = resolve(dirname(file), link);
  const place = placeInside(source, target);
  if (place === null) return { target, outside: true };
  const inside = join(worktree, place);
  const kept = !isAbsolute(link) && resolve(dirname(join(worktree, relative(source, file))), link) === inside;
  return { target: kept ? link : inside, outside: false };
}

export function hashFile(path) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(CHUNK);
  const fd = openSync(path, "r");
  try {
    for (let read; (read = readSync(fd, buffer, 0, CHUNK, null)) > 0; ) hash.update(buffer.subarray(0, read));
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

const present = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

function leavesWorktree(worktree, path) {
  let parent = dirname(path);
  while (!existsSync(parent)) parent = dirname(parent);
  return !insideOf(realpathSync(worktree), realpathSync(parent));
}

function copyOne(source, worktree, path, symlink) {
  const from = join(source, path);
  const to = join(worktree, path);
  const stat = lstatSync(from);
  if (!stat.isSymbolicLink()) {
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    return { path, bytes: lstatSync(to).size, sha256: hashFile(to) };
  }
  const { target } = retargetLink(source, worktree, from);
  mkdirSync(dirname(to), { recursive: true });
  symlink(target, to, statSync(from, { throwIfNoEntry: false })?.isDirectory() ? "junction" : "file");
  return { path, link: target };
}

// The entry for what is already at `path` in the worktree, where it is what a copy would have made; null where it
// differs, as a copy that was cut short does.
function arrivedCopy(source, worktree, path) {
  const from = join(source, path);
  const to = join(worktree, path);
  const there = lstatSync(to);
  if (lstatSync(from).isSymbolicLink()) {
    const { target } = retargetLink(source, worktree, from);
    const same = there.isSymbolicLink() && resolve(dirname(to), readlinkSync(to)) === resolve(dirname(to), target);
    return same ? { path, link: target } : null;
  }
  if (!there.isFile() || there.size !== statSync(from).size) return null;
  const sha256 = hashFile(to);
  return sha256 === hashFile(from) ? { path, bytes: there.size, sha256 } : null;
}

// A link counts by its own name and by its target's. A file that is not there has only its name.
export function holdsCredential(source, path) {
  if (looksLikeCredential(path)) return true;
  const file = join(source, path);
  return Boolean(lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) && looksLikeCredential(readlinkSync(file));
}

export function copyFiles({ source, worktree, files, approved = [], symlink = symlinkSync }) {
  const result = { copied: [], skipped: [], needsApproval: [], failed: [] };
  const allowed = new Set(approved);
  // What git checked out in the worktree is the branch's own file, whatever the source holds under that name.
  let tracked;
  const checkedOut = (path) => (tracked ??= new Set(gitIn(worktree, ["ls-files", "-z"], { maxBuffer: LIST_BUFFER }).stdout?.split("\0"))).has(path);
  for (const path of files) {
    try {
      if (present(join(worktree, path))) {
        if (checkedOut(path) || leavesWorktree(worktree, join(worktree, path))) result.skipped.push({ path, reason: "already in the worktree" });
        else {
          const arrived = arrivedCopy(source, worktree, path);
          if (arrived) result.copied.push(arrived);
          else result.failed.push({ path, reason: "what is in the worktree differs from the main checkout and was left as it is; if it is a copy that was cut short, delete it there and run `create --resume`" });
        }
      } else if (!allowed.has(path) && holdsCredential(source, path)) result.needsApproval.push(path);
      else if (leavesWorktree(worktree, join(worktree, path))) result.skipped.push({ path, reason: "its folder leads out of the worktree through a link" });
      else result.copied.push(copyOne(source, worktree, path, symlink));
    } catch (error) {
      result.failed.push({ path, reason: error.message });
    }
  }
  return result;
}
