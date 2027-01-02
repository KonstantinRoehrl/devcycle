// The files of a checkout that git does not hold: untracked and ignored ones, each listed or left out by its
// kind with the reason and its size.
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gitIn } from "../core/git.mjs";
import { LIST_BUFFER, UNOPENED } from "./worktree-copy.mjs";
import { INSTALLED, TOOL_STATE } from "./worktree-setup.mjs";

// Tool folders by name, but what they hold is a record of the work.
const RECORD_FOLDERS = new Set([".devcycle", ".superpowers"]);
const TEMPORARY = ".devcycle/tmp";
const A_CHECKOUT = "a git checkout of its own";

// The bytes of a file, or of everything below a folder. Links are not followed, and what cannot be read counts
// as nothing.
export function diskBytes(path) {
  try {
    const stat = lstatSync(path);
    if (!stat.isDirectory()) return stat.size;
    return readdirSync(path).reduce((sum, name) => sum + diskBytes(join(path, name)), 0);
  } catch {
    return 0;
  }
}

// lstat, or undefined where nothing is at the path, also where a folder above it has become a file.
export function statOf(path) {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch (error) {
    if (error.code === "ENOTDIR") return undefined;
    throw error;
  }
}

// git exits 0 past a folder it cannot open and only warns, in the user's language unless told otherwise.
function listed(dir, { flags = [], env = process.env }, ...args) {
  const run = gitIn(dir, [...flags, "ls-files", "-z", "--others", "--exclude-standard", ...args], { maxBuffer: LIST_BUFFER, env: { ...env, LC_ALL: "C" } });
  if (run.status !== 0) throw new Error(`git could not list the files: ${run.stderr?.trim() || run.error?.message}`);
  return {
    paths: run.stdout.split("\0").filter(Boolean).map((path) => path.replace(/\/$/, "")),
    unopened: [...run.stderr.matchAll(UNOPENED)].map(([, path]) => path.slice(0, -1)),
  };
}

const isCheckout = (path) => existsSync(join(path, ".git"));

// Why an ignored folder is left out, or null where it is not.
function leftOutAs(parts) {
  if (parts.join("/") === TEMPORARY) return "temporary by its name";
  const name = parts.at(-1);
  if (INSTALLED.has(name)) return "installed packages, which can be installed again";
  const inRecords = parts.some((part) => RECORD_FOLDERS.has(part));
  return !inRecords && TOOL_STATE.has(name) ? "build output or a tool's cache, which can be made again" : null;
}

// Installed packages and temporary files can hold checkouts by the hundred; none of them is anyone's work.
const searched = (parts) => parts.join("/") !== TEMPORARY && !INSTALLED.has(parts.at(-1));

// `unreadable` are the paths nothing is known about, which a removal would take along unseen. `how` holds the
// flags and the environment git is run with.
export function looseFiles(dir, how = {}) {
  const result = { files: [], leftOut: [], checkouts: [], unreadable: [] };
  const seen = new Set();

  const leaveOut = (path, why) => result.leftOut.push({ path, why, bytes: diskBytes(join(dir, path)) });
  const unreadable = (path, why) => {
    if (result.unreadable.includes(path)) return;
    result.unreadable.push(path);
    result.leftOut.push({ path, why: `cannot be read (${why})`, bytes: 0 });
  };

  function add(path, kind, stat) {
    if (stat.isFile() || stat.isSymbolicLink()) result.files.push({ path, kind, bytes: stat.size, mtimeMs: stat.mtimeMs });
    else result.leftOut.push({ path, why: "not a regular file", bytes: 0 });
  }

  // Below a folder that is left out, only checkouts are looked for.
  function search(path) {
    let entries;
    try {
      entries = readdirSync(join(dir, path), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const below = `${path}/${entry.name}`;
      if (isCheckout(join(dir, below))) result.checkouts.push(below);
      else if (searched(below.split("/"))) search(below);
    }
  }

  function walk(path, kind) {
    if (seen.has(path)) return;
    seen.add(path);
    try {
      const stat = lstatSync(join(dir, path));
      if (!stat.isDirectory()) return add(path, kind, stat);
      if (isCheckout(join(dir, path))) {
        result.checkouts.push(path);
        return leaveOut(path, A_CHECKOUT);
      }
      const parts = path.split("/");
      const why = kind === "ignored" ? leftOutAs(parts) : null;
      if (why === null) {
        for (const name of readdirSync(join(dir, path))) walk(`${path}/${name}`, kind);
        return;
      }
      leaveOut(path, why);
      if (searched(parts)) search(path);
    } catch (error) {
      unreadable(path, error.code ?? error.message);
    }
  }

  // git lists an ignored file on its own even where a folder above it is one that is left out.
  function ignored(path) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      const folder = parts.slice(0, i);
      const why = leftOutAs(folder);
      if (why === null) continue;
      const at = folder.join("/");
      if (!seen.has(at)) {
        seen.add(at);
        leaveOut(at, why);
        if (searched(folder)) search(at);
      }
      return;
    }
    walk(path, "ignored");
  }

  // Git for Windows reads through a junction and lists what lies behind it; the worktree holds the junction.
  const linked = new Map();
  const isLink = (folder) => {
    if (!linked.has(folder)) linked.set(folder, Boolean(statOf(join(dir, folder))?.isSymbolicLink()));
    return linked.get(folder);
  };
  function held(path) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      const folder = parts.slice(0, i).join("/");
      if (isLink(folder)) return folder;
    }
    return path;
  }

  // Untracked files come first and one by one, so that no folder name ever decides about one of them.
  const untracked = listed(dir, how);
  for (const path of untracked.paths) walk(held(path), "untracked");
  const rest = listed(dir, how, "--ignored", "--directory");
  for (const path of rest.paths) ignored(held(path));
  for (const path of [...untracked.unopened, ...rest.unopened]) unreadable(path, "git could not open it");
  return result;
}
