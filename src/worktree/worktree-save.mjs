// Saves what exists only in a worktree into the checkout that stays, and proves the save: cycle records as the
// plain folders learn reads, everything else as one archive that is unpacked and compared file by file. A link
// is listed with its target in the description beside the archive: neither tar on Windows can store a junction.
import { spawnSync } from "node:child_process";
import { closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { slugify } from "../../scripts/promotions.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { hashFile } from "./worktree-copy.mjs";
import { ARCHIVE_PREFIX, ARCHIVE_SUFFIX, sidecarOf } from "./worktree-learned.mjs";
import { realOf, within } from "./worktree-state.mjs";

const SIDECAR_VERSION = 1;

// What a path holds, for comparing it with its copy: a file by its content, a link by its target.
function digestOf(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return `link:${readlinkSync(path)}`;
  return stat.isFile() ? hashFile(path) : "neither file nor link";
}

function treeOf(root, folder = "", tree = new Map()) {
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    if (entry.isDirectory()) treeOf(root, path, tree);
    else tree.set(path, digestOf(join(root, path)));
  }
  return tree;
}

const sameTree = (a, b) => a.size === b.size && [...a].every(([path, digest]) => b.get(path) === digest);

// Whether `path` is, once every link is followed, in the worktree and so goes with it.
const goesWith = (worktree, path) => within(realOf(worktree), realOf(path));

// `name` under `parent` holding `tree`, written by `write`, or null where it is there already. A folder of that
// name with other content, or one that is the worktree's own through a link, stays, and the new one takes a number.
function placeFolder({ worktree, parent, name, tree, write, written }) {
  for (let n = 1; ; n += 1) {
    const target = join(parent, n === 1 ? name : `${name}-${n}`);
    if (existsSync(target)) {
      if (!goesWith(worktree, target) && sameTree(treeOf(target), tree)) return null;
      continue;
    }
    written.push(target);
    write(target);
    if (!sameTree(treeOf(target), tree)) throw new Error(`the copy in ${target} differs from the original`);
    return target;
  }
}

function tar(run, args, options, what) {
  const done = run("tar", args, { encoding: "utf8", windowsHide: true, ...options });
  if (done.error || done.status !== 0) throw new Error(`tar could not ${what} the archive: ${done.stderr?.trim() || done.error?.message}`);
}

// Names go in through a list and the archive through the standard streams, so that no path is read as an
// option or, as GNU tar reads `C:`, as another computer. No name is followed into a folder, so one that became
// a folder since it was listed brings nothing along. GNU tar heeds that flag only before the list it is meant for.
function pack({ run, archive, worktree, paths, written }) {
  const list = join(makeTempDir("devcycle-close-list-"), "files");
  writeFileSync(list, paths.map((path) => `./${path}\0`).join(""));
  const out = openSync(archive, "wx", 0o600);
  // Only once it is this call's own file may a failure remove it.
  written.push(archive);
  try {
    tar(run, ["-c", "-z", "-f", "-", "--null", "--no-recursion", "-T", list], { cwd: worktree, env: tarEnv(), stdio: ["ignore", out, "pipe"] }, "write");
  } finally {
    closeSync(out);
  }
}

// macOS tar would otherwise add a second entry for a file's extended attributes.
const tarEnv = () => ({ ...process.env, COPYFILE_DISABLE: "1" });

// How a name is compared with what was unpacked. macOS tar unpacks it in the decomposed Unicode spelling, which
// that file system takes for the composed one. Where a file system keeps both spellings as two names, they are
// compared as they are.
function spelling() {
  const folder = makeTempDir("devcycle-close-spelling-");
  writeFileSync(join(folder, "\u00e9"), "");
  return existsSync(join(folder, "e\u0301")) ? (text) => text.normalize() : (text) => text;
}

function prove({ run, archive, worktree, paths }) {
  const unpacked = makeTempDir("devcycle-close-unpacked-");
  const input = openSync(archive, "r");
  try {
    tar(run, ["-x", "-z", "-f", "-"], { cwd: unpacked, env: tarEnv(), stdio: [input, "ignore", "pipe"] }, "unpack");
  } finally {
    closeSync(input);
  }
  const spelled = spelling();
  const found = new Map([...treeOf(unpacked)].map(([path, digest]) => [spelled(path), digest]));
  if (found.size !== paths.length) throw new Error(`the archive holds ${found.size} entries where ${paths.length} files were saved`);
  for (const path of paths) if (found.get(spelled(path)) !== digestOf(join(worktree, path))) throw new Error(`the archive does not hold ${path} as the worktree does`);
}

function freeName(folder, stem) {
  for (let n = 1; ; n += 1) {
    const archive = join(folder, `${stem}${n === 1 ? "" : `-${n}`}${ARCHIVE_SUFFIX}`);
    if (!existsSync(archive) && !existsSync(sidecarOf(archive))) return archive;
  }
}

// Removes what one save wrote, for a close that stops while the worktree still holds all of it.
export function discardSave({ archive, folders }) {
  for (const path of [...folders, ...(archive ? [archive, sidecarOf(archive)] : [])]) rmSync(path, { recursive: true, force: true });
}

// A target that is not UTF-8 text would be written down wrong, and nothing else keeps it.
function linkTarget(worktree, path) {
  const bytes = readlinkSync(join(worktree, path), "buffer");
  const target = bytes.toString();
  if (!Buffer.from(target).equals(bytes)) throw new Error(`the target of the link ${path} is not UTF-8 text, so it cannot be written down`);
  return target;
}

// `facts` is the worktree's row and `only` what onlyHere listed, less what the user leaves out. A failure
// removes what this call wrote and nothing else. `run` starts tar.
export function saveWorktree({ source, worktree, facts, only, now = () => new Date(), run = spawnSync }) {
  const records = join(source, ".devcycle");
  const date = now().toISOString().slice(0, 10);
  const written = [];
  const folders = [];
  const keep = (folder) => {
    if (folder) folders.push(folder);
  };
  if (goesWith(worktree, records)) throw new Error("the main checkout's .devcycle leads into the worktree, so what is saved there would be removed with it");
  try {
    mkdirSync(records, { recursive: true });
    for (const name of only.folders) {
      const from = join(worktree, ".devcycle", name);
      keep(placeFolder({ worktree, parent: records, name, tree: treeOf(from), written, write: (to) => cpSync(from, to, { recursive: true, verbatimSymlinks: true }) }));
    }
    if (only.records.length) {
      const inside = (path) => path.slice(".devcycle/".length);
      keep(placeFolder({
        worktree, parent: records, name: `archive-${date}-${slugify(facts.branch ?? facts.name)}`, written,
        tree: new Map(only.records.map((path) => [inside(path), digestOf(join(worktree, path))])),
        write: (to) => {
          for (const path of only.records) {
            mkdirSync(dirname(join(to, inside(path))), { recursive: true });
            copyFileSync(join(worktree, path), join(to, inside(path)));
          }
        },
      }));
    }
    const paths = only.files.map((f) => f.path);
    const saved = { archive: null, folders, files: paths.length, bytes: only.files.reduce((sum, f) => sum + f.bytes, 0) };
    for (const folder of folders) {
      for (const path of treeOf(folder).keys()) {
        saved.files += 1;
        saved.bytes += lstatSync(join(folder, path)).size;
      }
    }
    if (!paths.length) return saved;
    const archive = freeName(records, `${ARCHIVE_PREFIX}${date}-${slugify(facts.name)}`);
    const packed = [];
    const links = [];
    for (const path of paths) {
      if (lstatSync(join(worktree, path)).isSymbolicLink()) links.push({ path, target: linkTarget(worktree, path) });
      else packed.push(path);
    }
    pack({ run, archive, worktree, paths: packed, written });
    prove({ run, archive, worktree, paths: packed });
    // Taken after the last file was read: learn may offer the archive once a run starts later than this.
    const about = {
      version: SIDECAR_VERSION, worktree: facts.path, branch: facts.branch, commit: facts.head,
      pullRequest: facts.pullRequest?.number ?? null, savedAt: now().toISOString(), links, leftOut: only.leftOut, unread: only.unread,
    };
    const sidecar = openSync(sidecarOf(archive), "wx", 0o600);
    written.push(sidecarOf(archive));
    try {
      writeFileSync(sidecar, `${JSON.stringify(about, null, 2)}\n`);
    } finally {
      closeSync(sidecar);
    }
    return { ...saved, archive, ...(links.length ? { links: links.length } : {}) };
  } catch (error) {
    for (const path of written.reverse()) rmSync(path, { recursive: true, force: true });
    throw error;
  }
}
